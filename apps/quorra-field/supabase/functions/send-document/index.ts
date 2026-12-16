// Sends a quote or invoice to a customer by email and/or text, as a clean branded message with a link (and an optional PDF).
// Signed-in team members only (leave Verify JWT ON). Secrets: RESEND_API_KEY, FROM_EMAIL; for texts also TWILIO_*.
import { accountOwner, admin, appUrl, assertBilling, handler, HttpError, json, requireUser } from "../_shared/util.ts";
import { assertFeature } from "../_shared/plan.ts";
import { allowedApi, allowedAppUrl } from "../_shared/safeUrl.ts";
import { sendEmail, sendSms } from "../_shared/notify.ts";
import { emailHtml } from "../_shared/emailTemplate.ts";
import { fill, getTpl, getStyle } from "../_shared/templates.ts";

const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

handler(async (req) => {
  if (req.method !== "POST") throw new HttpError(405, "POST only");
  const user = await requireUser(req);
  const b = await req.json().catch(() => null);
  if (!b) throw new HttpError(400, "Invalid request");
  const kind = b.kind === "invoice" ? "invoice" : b.kind === "report" ? "report" : "quote";
  const linkRaw = typeof b.link === "string" ? b.link : "";
  const link = linkRaw && (allowedAppUrl(linkRaw, appUrl()) || allowedApi(linkRaw)) ? linkRaw : "";
  if (linkRaw && !link) throw new HttpError(400, "That link is not allowed");
  const to = clip(b.to, 200).toLowerCase(), phone = clip(b.phone, 40);
  const wantEmail = Boolean(b.channels?.email && to), wantText = Boolean(b.channels?.text && phone);
  if (!wantEmail && !wantText) throw new HttpError(400, "Pick email or text, and make sure the customer has that contact on file");

  const db = admin();
  const owner = await accountOwner(user.id);
  await assertBilling(owner);
  // Only people already in this business's customer list can be messaged through us.
  const { data: custs } = await db.from("customers").select("name,email,phone").eq("owner_id", owner);
  const digits = (s: string) => s.replace(/\D/g, "").slice(-10);
  const cust = (custs ?? []).find((c) => (to && String(c.email ?? "").toLowerCase() === to) || (phone && digits(phone).length >= 7 && digits(String(c.phone ?? "")) === digits(phone)));
  if (!cust) throw new HttpError(403, "That contact is not one of your customers");
  const { data: biz } = await db.from("business").select("name,email,phone,email_templates").eq("owner_id", owner).maybeSingle();
  const bizName = biz?.name || "Your contractor";
  const first = String(cust.name ?? "").split(" ")[0] || "there";
  const title = clip(b.doc_title, 160), amount = clip(b.amount, 40), valid = clip(b.valid_until, 60);
  const savings = /^\u2212\$\d{1,3}(?:,\d{3})*\.\d{2}$/.test(clip(b.member_savings, 40)) ? clip(b.member_savings, 40) : "";
  const times = kind === "quote" && Array.isArray(b.offered_times)
    ? b.offered_times.filter((x: unknown) => typeof x === "string").map((x: string) => clip(x, 80)).filter(Boolean).slice(0, 5)
    : [];
  const timeBlock = times.length ? `Pick a time:\n${times.map((t: string) => `• ${t}`).join("\n")}` : "";
  const noun = kind === "invoice" ? "invoice" : kind === "report" ? "Report Card" : "quote";

  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count, error: capErr } = await db.from("message_log").select("id", { count: "exact", head: true }).eq("owner_id", owner).gte("created_at", since);
  if (capErr) { console.error(capErr); throw new HttpError(500, "Server error"); }
  const sending = (wantEmail ? 1 : 0) + (wantText ? 1 : 0);
  if ((count ?? 0) + sending > 200) throw new HttpError(429, "This account has reached the daily message limit. Try again tomorrow.");

  const out: { email?: unknown; text?: unknown } = {};
  if (wantEmail) {
    const att = typeof b.pdf_base64 === "string" && b.pdf_base64.length > 100 && b.pdf_base64.length < 20_000_000 ? [{ filename: clip(b.filename, 80) || `${noun}.pdf`, content: b.pdf_base64 }] : undefined;
    const report = kind === "report";
    const t = getTpl(biz?.email_templates, kind === "invoice" ? "invoice" : "quote");
    const vars = { customer: first, business: bizName, service: title, date: valid, time: "", address: "", phone: biz?.phone ?? "", total: amount };
    const subject = report ? `${title} from ${bizName}` : fill(t.subject, vars);
    const message = report
      ? `Hi ${first},\n\n${bizName} sent your ${title}.${amount ? ` The score is ${amount}.` : ""}\n\nThe Report Card is attached${link ? `, and it is also on your customer page:\n${link}` : "."}`
      : `${fill(t.message, vars)}${savings ? `\nMember savings: ${savings}` : ""}${timeBlock ? `\n\n${timeBlock}` : ""}${link ? `\n\n${link}` : ""}`;
    out.email = await sendEmail({
      to, replyTo: biz?.email || undefined, fromName: bizName, attachments: att,
      subject,
      text: `${message}\n\n${bizName}${biz?.phone ? `\n${biz.phone}` : ""}`,
      html: emailHtml({
        brand: bizName, style: getStyle(biz?.email_templates), preheader: report ? title : `${kind === "invoice" ? "Invoice" : "Quote"} for ${title}`,
        heading: report ? title : fill(t.heading, vars),
        paragraphs: (report ? message : fill(t.message, vars)).split(/\n{2,}/),
        rows: report
          ? [{ label: "Report Card", value: title }, ...(amount ? [{ label: "Score", value: amount }] : [])]
          : [{ label: kind === "invoice" ? "Invoice for" : "Quote for", value: title }, ...(savings ? [{ label: "Member savings", value: savings, good: true }] : []), ...(amount ? [{ label: kind === "invoice" ? "Balance due" : "Total", value: amount }] : []), ...(valid ? [{ label: kind === "invoice" ? "Due" : "Valid until", value: valid }] : []), ...(times.length ? [{ label: "Pick a time", value: times.join("\n") }] : [])],
        button: link ? { label: report ? "Open Report Card" : kind === "invoice" ? "View and pay invoice" : times.length ? "Pick a time" : "View and accept quote", url: link } : undefined,
        fine: `${att ? "A PDF copy is attached. " : ""}${biz?.phone ? `Questions? Call ${biz.phone} or reply to this email.` : "Questions? Reply to this email."}`,
      }),
    });
  }
  if (wantText) {
    await assertFeature(owner, "integrations");
    // Quo API 2026-03-30 accepts text only, so a PDF is sent as the secure document link in text_body.
    const shown = clip(b.text_body, 1600);
    const smsBody = shown || (kind === "report"
      ? `Hi ${first}, ${bizName} sent your ${title}${amount ? ` (score ${amount})` : ""}${link ? `: ${link}` : "."}`
      : `Hi ${first}, ${bizName} sent your ${noun} for ${title}${amount ? ` (${amount})` : ""}${timeBlock ? `. ${timeBlock.replace(/\n/g, " ")}` : ""}: ${link}`);
    // The person tapped From Quo. Do not fall back to the shared number.
    out.text = await sendSms({ to: phone, body: smsBody, ownerId: owner, route: "quo" });
  }
  const textProvider = wantText ? ((out.text as { provider?: string } | undefined)?.provider ?? "quo") : null;
  const logged = [...(wantEmail ? [{ owner_id: owner, kind: "email", provider: null }] : []), ...(wantText ? [{ owner_id: owner, kind: "text", provider: textProvider }] : [])];
  if (logged.length) await db.from("message_log").insert(logged);
  return json(out);
});
