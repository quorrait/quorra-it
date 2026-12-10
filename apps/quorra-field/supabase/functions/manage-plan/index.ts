// Public: a customer asks for the portal link on file for one contractor.
// They enter an email or a mobile number. A name or address is rejected before any lookup.
// The response is the same whether or not someone matched. Deploy with --no-verify-jwt.
import { publicBrand, publicEmail, publicPhone } from "../_shared/brandAccent.ts";
import { emailHtml } from "../_shared/emailTemplate.ts";
import { clientIp, rateLimit } from "../_shared/limit.ts";
import {
  MANAGE_PLAN_CONTACT_LIMIT,
  MANAGE_PLAN_IP_LIMIT,
  MANAGE_PLAN_MATCH_CAP,
  MANAGE_PLAN_WINDOW_SECONDS,
  contactLimitKey,
  customerMatchesContact,
  emailIsExactIlike,
  parseContact,
  planLinkMessage,
  type PlanContact,
  validLeadKey,
  validPortalSlug,
} from "../_shared/managePlan.ts";
import { sendEmail, sendSms } from "../_shared/notify.ts";
import { featureOn } from "../_shared/plan.ts";
import { quoForSending } from "../_shared/quo.ts";
import { getStyle } from "../_shared/templates.ts";
import { admin, appUrl, handler, HttpError, json } from "../_shared/util.ts";

const PAGE = 500;
const MAX_PAGES = 20;
const TEXT_CAP = 200;

interface Biz {
  owner_id: string;
  name: string | null;
  phone: string | null;
  email: string | null;
  email_templates: unknown;
}

interface MatchRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  portal_token: string | null;
  created_at?: string;
}

function portalLink(token: string | null): string {
  const t = String(token ?? "");
  if (t.length < 16) return "";
  return `${appUrl()}/portal.html?t=${encodeURIComponent(t)}`;
}

async function findMatches(db: ReturnType<typeof admin>, ownerId: string, contact: PlanContact): Promise<MatchRow[]> {
  if (contact.email && emailIsExactIlike(contact.email)) {
    const { data, error } = await db.from("customers")
      .select("id,name,email,phone,portal_token,created_at")
      .eq("owner_id", ownerId)
      .ilike("email", contact.email)
      .order("created_at", { ascending: false })
      .limit(MANAGE_PLAN_MATCH_CAP);
    if (error) throw error;
    return ((data ?? []) as MatchRow[]).filter((row) => customerMatchesContact(row, contact));
  }
  const matches: MatchRow[] = [];
  for (let page = 0; page < MAX_PAGES && matches.length < MANAGE_PLAN_MATCH_CAP; page++) {
    const from = page * PAGE;
    const { data, error } = await db.from("customers")
      .select("id,name,email,phone,portal_token,created_at")
      .eq("owner_id", ownerId)
      .order("created_at", { ascending: false })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as MatchRow[];
    for (const row of rows) {
      if (!customerMatchesContact(row, contact)) continue;
      matches.push(row);
      if (matches.length >= MANAGE_PLAN_MATCH_CAP) break;
    }
    if (rows.length < PAGE) break;
  }
  return matches;
}

async function canText(db: ReturnType<typeof admin>, ownerId: string): Promise<boolean> {
  try {
    if (!(await featureOn(ownerId, "integrations"))) return false;
    const quo = await quoForSending(ownerId);
    if (!quo.ok) return false;
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const { count, error } = await db.from("message_log").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).gte("created_at", since);
    if (error || (count ?? 0) >= TEXT_CAP) return false;
    return true;
  } catch (e) {
    console.error("manage-plan quo", e);
    return false;
  }
}

async function sendPortalEmail(biz: Biz, to: string, first: string, portal: string): Promise<void> {
  const brand = String(biz.name || "Your contractor");
  const text = planLinkMessage({ first, business: brand, portal });
  await sendEmail({
    to,
    replyTo: String(biz.email || "") || undefined,
    fromName: brand,
    subject: "Your link to manage your plan",
    text: `${text}\n\nCanceling is online. You keep the plan until the end of the period you already paid for, and you will not be charged again.\n\n${brand}`,
    html: emailHtml({
      brand,
      style: getStyle(biz.email_templates),
      heading: "Manage your plan",
      paragraphs: [
        `Hi ${first.split(/\s+/)[0] || "there"}, use the button to view your plan, update the card on file, or cancel.`,
        "Canceling is online and does not require a phone call. You keep the plan until the end of the period you already paid for, and you will not be charged again.",
      ],
      button: { label: "Manage or cancel", url: portal },
      fine: biz.phone ? `Questions? Call ${biz.phone} or reply to this email.` : "Questions? Reply to this email.",
    }),
  });
}

async function deliver(db: ReturnType<typeof admin>, biz: Biz, contact: PlanContact, matches: MatchRow[], texting: boolean): Promise<void> {
  const brand = String(biz.name || "Your contractor");
  for (const customer of matches) {
    const portal = portalLink(customer.portal_token);
    if (!portal) continue;
    const first = String(customer.name ?? "").trim().split(/\s+/)[0] || "there";
    try {
      if (contact.phone && texting) {
        const sms = await sendSms({ to: `+1${contact.phone}`, body: planLinkMessage({ first, business: brand, portal }), ownerId: biz.owner_id, route: "quo" });
        if (sms.sent) {
          const { error } = await db.from("message_log").insert({ owner_id: biz.owner_id, kind: "text", provider: "quo" });
          if (error) console.error("manage-plan log", error);
          continue;
        }
      }
      const to = contact.email || String(customer.email ?? "").trim();
      if (!to) continue;
      await sendPortalEmail(biz, to, first, portal);
    } catch (e) {
      console.error("manage-plan send", e);
    }
  }
}

const EMPTY_BRAND = { name: "", logo: null, accent: null, phone: "", email: "" };

/** Public name, logo, accent, and the phone and email already shown to customers. No key, slug, or account id. */
async function brandResponse(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const key = (url.searchParams.get("k") ?? "").trim();
  const slug = validPortalSlug(url.searchParams.get("slug") ?? url.searchParams.get("s") ?? "");
  const byKey = validLeadKey(key);
  if (!byKey && !slug) throw new HttpError(400, "Invalid request");
  const db = admin();
  const query = db.from("business").select("name,phone,email,logo,doc_settings,email_templates,lead_form");
  const { data, error } = byKey
    ? await query.eq("lead_key", key).maybeSingle()
    : await query.eq("portal_slug", slug).maybeSingle();
  if (error) throw error;
  if (!data) return json(EMPTY_BRAND);
  return json({ ...publicBrand(data), phone: publicPhone(data.phone), email: publicEmail(data.email) });
}

handler(async (req) => {
  if (req.method === "GET") return brandResponse(req);
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const body = await req.json().catch(() => ({}));
  const key = typeof body.k === "string" ? body.k.trim() : "";
  const slug = validPortalSlug(typeof body.slug === "string" ? body.slug : typeof body.s === "string" ? body.s : "");
  const byKey = validLeadKey(key);
  if (!byKey && !slug) throw new HttpError(400, "Invalid request");
  await rateLimit("manage-plan-ip", clientIp(req), MANAGE_PLAN_IP_LIMIT, MANAGE_PLAN_WINDOW_SECONDS);
  if (typeof body.hp === "string" && body.hp.trim()) return json({ ok: true });
  const contact = parseContact(typeof body.contact === "string" ? body.contact : "");
  if (!contact.email && !contact.phone) throw new HttpError(400, "Enter an email address or a mobile number.");
  await rateLimit("manage-plan-contact", contactLimitKey(contact), MANAGE_PLAN_CONTACT_LIMIT, MANAGE_PLAN_WINDOW_SECONDS);

  const db = admin();
  const lookup = db.from("business").select("owner_id,name,phone,email,email_templates");
  const { data: biz, error } = byKey
    ? await lookup.eq("lead_key", key).maybeSingle()
    : await lookup.eq("portal_slug", slug).maybeSingle();
  if (error) throw error;
  if (!biz?.owner_id) return json({ ok: true });
  const matches = await findMatches(db, biz.owner_id, contact);
  if (matches.length) {
    const texting = contact.phone ? await canText(db, biz.owner_id) : false;
    await deliver(db, biz as Biz, contact, matches, texting);
  }
  return json({ ok: true });
});
