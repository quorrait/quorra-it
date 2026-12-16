import { useState } from "react";
import { useData } from "../lib/app";
import type { jsPDF } from "jspdf";
import { Field, Sheet, useToast } from "./ui";
import { hasSupabase, supabase } from "../lib/supabase";
import { invokeEdge } from "../lib/edge";
import { savePdf } from "../lib/pdf";
import { sendDoc } from "../lib/sendDoc";
import { customerDocLink, quoPdfText } from "../lib/quoPdf";
import { quoTextingOn } from "../lib/integrationCard";
import type { BusinessHours } from "../lib/types";
import { draftsToSlots, formatOffer, nextDraft, offerHours, offerLabels, slotNote, slotToDraft, todayKey, validateDrafts, zoneName, type OfferDraft, type OfferSlot } from "../lib/offerSlots";

type Mode = "portal" | "plain" | "pdf";

/** Send a quote or invoice. Step 1: pick Customer Portal, Plain Text or PDF. Step 2: copy, text or email it. Any send marks it as sent and closes. */
export default function SendSheet({ kind = "quote", title, filename, makePdf, to: toAddr, phone, subject, body, portalLink, docTitle, amount, memberSavings, validUntil, hours, durationMin, initialSlots, onSaveSlots, onConfirm, onClose }: {
  kind?: "quote" | "invoice" | "report"; title: string; filename: string; makePdf(): jsPDF | Promise<jsPDF>; to?: string; phone?: string; subject: string; body: string; portalLink?: string;
  docTitle: string; amount?: string; memberSavings?: string; validUntil?: string; confirmLabel?: string;
  hours?: BusinessHours | null; durationMin?: number; initialSlots?: OfferSlot[] | null;
  onSaveSlots?(slots: OfferSlot[]): Promise<void>; onConfirm?(slots?: OfferSlot[]): Promise<void>; onClose(): void;
}) {
  const toast = useToast();
  const { business, allows } = useData();
  const quoOn = quoTextingOn({ allowed: allows("integrations"), connected: business.quo_connected, phone: business.quo_phone_number });
  const canOffer = kind === "quote" && allows("booking");
  const tz = offerHours(hours).tz;
  const [drafts, setDrafts] = useState<OfferDraft[]>(() => canOffer ? (initialSlots ?? []).flatMap((s) => { const d = slotToDraft(s, tz); return d ? [d] : []; }) : []);
  const [mode, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState<"" | "email" | "quo">("");
  const [problem, setProblem] = useState<string | null>(null);
  const noun = kind === "invoice" ? "invoice" : kind === "report" ? "Report Card" : "quote";
  const enc = encodeURIComponent;
  const slots = canOffer ? draftsToSlots(drafts, tz) : [];
  const labels = offerLabels(slots, tz);
  const times = slotNote(labels);
  const plain = `${body}${amount ? `\n\nTotal: ${amount}` : ""}`;
  const portalText = `${subject}${amount ? ` (${amount})` : ""}: ${portalLink ?? ""}`.trim();
  const message = (mode === "portal" ? portalText : mode === "plain" ? plain : `${subject}. PDF attached.`) + times + (mode === "pdf" && labels.length && portalLink ? `\n${portalLink}` : "");
  const pdfLink = customerDocLink(portalLink);
  const quoPdfMessage = pdfLink ? quoPdfText({ kind, title: docTitle, amount, link: pdfLink }) + times : "";

  function ready(): OfferSlot[] | null {
    if (!canOffer) return [];
    const why = validateDrafts(drafts, tz);
    if (why) { setProblem(why); setMode(null); return null; }
    return slots;
  }

  async function commitSlots(saved: OfferSlot[]) {
    if (!canOffer || !onSaveSlots) return;
    if (!saved.length && !(initialSlots && initialSlots.length)) return;
    await onSaveSlots(saved);
  }

  async function sent(what: string, alreadyWent = false) {
    const saved = ready();
    if (!saved) return;
    try {
      if (onConfirm) await onConfirm(saved);
      else await commitSlots(saved);
    } catch (e) {
      if (!alreadyWent) { setProblem(e instanceof Error ? e.message : "Could not save the offered times"); return; }
    }
    toast(onConfirm ? what : what.replace(". Marked as sent", ""));
    onClose();
  }

  async function copy() {
    const saved = ready();
    if (!saved) return;
    try { await commitSlots(saved); } catch (e) { setProblem(e instanceof Error ? e.message : "Could not save the offered times"); return; }
    try {
      if (mode === "pdf") { await savePdf(await makePdf(), filename); return void sent("PDF saved. Marked as sent", true); }
      await navigator.clipboard.writeText(mode === "portal" ? `${portalLink || message}${portalLink ? times : ""}` : message);
      void sent(mode === "portal" ? "Link copied. Marked as sent" : "Copied. Marked as sent", true);
    } catch { toast("Copy failed. Select the text and copy it."); }
  }

  async function email() {
    setProblem(null);
    const saved = ready();
    if (!saved) return;
    if (!toAddr) return setProblem("No email on file for this customer.");
    if (mode === "plain") {
      try { await commitSlots(saved); } catch (e) { setProblem(e instanceof Error ? e.message : "Could not save the offered times"); return; }
      window.location.href = `mailto:${toAddr}?subject=${enc(subject)}&body=${enc(plain + times)}`;
      return void sent("Email opened. Marked as sent", true);
    }
    if (!hasSupabase || !supabase) return toast("Demo mode: nothing is sent.");
    setBusy("email");
    try {
      await commitSlots(saved);
      const withPdf = mode === "pdf";
      const pdf_base64 = withPdf ? (await makePdf()).output("datauristring").split(",")[1] : undefined;
      const { data, error } = await supabase.functions.invoke("send-document", { body: { kind, to: toAddr, phone, link: withPdf && !labels.length ? undefined : portalLink, subject, doc_title: docTitle, amount, member_savings: memberSavings, valid_until: validUntil, offered_times: labels, channels: { email: true, text: false }, pdf_base64, filename } });
      if (error) { let m = error.message; try { const ctx = (error as { context?: Response }).context; if (ctx) m = (await ctx.json()).error ?? m; } catch { /* ignore */ } throw new Error(m); }
      const em = data?.email as { sent: boolean; reason?: string } | undefined;
      if (!em?.sent) throw new Error(em?.reason ?? "Email did not send");
      await sent(`${noun[0].toUpperCase() + noun.slice(1)} emailed. Marked as sent`, true);
    } catch (e) { setProblem(e instanceof Error ? e.message : "Could not send"); } finally { setBusy(""); }
  }

  async function textFromQuo() {
    setProblem(null);
    const saved = ready();
    if (!saved) return;
    if (!phone) return setProblem("No phone on file for this customer.");
    if (!hasSupabase || !supabase) return toast("Demo mode: nothing is sent.");
    if (mode === "pdf" && !pdfLink) return setProblem(`This ${noun} does not have a customer link yet, so it cannot be texted from Quo.`);
    setBusy("quo");
    try {
      await commitSlots(saved);
      const data = await invokeEdge<{ text?: { sent?: boolean; reason?: string } }>("send-document", {
        kind, to: toAddr, phone,
        link: mode === "pdf" ? pdfLink ?? undefined : mode === "portal" ? portalLink : undefined,
        subject, doc_title: docTitle, amount, member_savings: memberSavings, valid_until: validUntil, offered_times: labels,
        channels: { email: false, text: true },
        text_body: mode === "pdf" ? quoPdfMessage : message,
        filename,
      });
      if (!data.text?.sent) throw new Error(data.text?.reason ?? "Text did not send");
      await sent("Text sent from your Quo number. Marked as sent", true);
    } catch (e) { setProblem(e instanceof Error ? e.message : "Could not send"); } finally { setBusy(""); }
  }

  async function textFromPhone() {
    const saved = ready();
    if (!saved) return;
    try { await commitSlots(saved); } catch (e) { setProblem(e instanceof Error ? e.message : "Could not save the offered times"); return; }
    window.location.href = `sms:${phone ?? ""}?&body=${enc(message)}`;
    void sent("Messages opened. Marked as sent", true);
  }

  async function shareOrText() {
    const saved = ready();
    if (!saved) return;
    if (mode === "pdf") {
      try { await commitSlots(saved); } catch (e) { setProblem(e instanceof Error ? e.message : "Could not save the offered times"); return; }
      const r = await sendDoc({ pdf: await makePdf(), filename, channel: "text", to: phone, subject, body: message });
      if (r === "cancelled") return;
      if (r === "downloaded") toast("PDF saved. Attach it to your text.");
      return void sent("Marked as sent", true);
    }
  }

  function addTime() {
    setProblem(null);
    setDrafts((rows) => rows.length >= 5 ? rows : [...rows, nextDraft(hours, durationMin ?? 0, rows)]);
  }

  const modes: { id: Mode; label: string; hint: string }[] = [
    { id: "portal", label: "Customer portal", hint: kind === "report" ? "A link to their page, where this Report Card is listed" : kind === "quote" ? (labels.length ? "A link where they pick one of the times you offered" : "A link where they accept it and pick a time") : "A link where they view it and pay by card" },
    { id: "plain", label: "Plain text", hint: "The details written out in a simple message" },
    { id: "pdf", label: "PDF", hint: "A PDF copy of the document" },
  ];
  const today = todayKey(tz);

  return (
    <Sheet title={title} onClose={onClose}>
      <div className="stack">
        {!mode ? (
          <>
            {canOffer && (
              <div className="stack">
                <div>
                  <div className="bold">Offer specific times</div>
                  <p className="small muted" style={{ margin: "4px 0 0" }}>Optional. The customer picks one of these when they approve, instead of any open day. Leave this blank to let them choose any time. Times are in {zoneName(tz)}.</p>
                </div>
                {drafts.map((d, i) => {
                  const slot = draftsToSlots([d], tz)[0];
                  const label = slot ? formatOffer(slot.start, slot.end, tz) : "";
                  return (
                    <div key={i} className="opt-group">
                      <div className="row between">
                        <b>{label || `Time ${i + 1}`}</b>
                        <button type="button" className="btn sm" onClick={() => setDrafts(drafts.filter((_, j) => j !== i))}>Remove</button>
                      </div>
                      <Field label="Date"><input className="input" type="date" min={today} value={d.date} onChange={(e) => setDrafts(drafts.map((row, j) => j === i ? { ...row, date: e.target.value } : row))} /></Field>
                      <div className="offer-when">
                        <Field label="From"><input className="input" type="time" value={d.start} onChange={(e) => setDrafts(drafts.map((row, j) => j === i ? { ...row, start: e.target.value } : row))} /></Field>
                        <Field label="To"><input className="input" type="time" value={d.end} onChange={(e) => setDrafts(drafts.map((row, j) => j === i ? { ...row, end: e.target.value } : row))} /></Field>
                      </div>
                    </div>
                  );
                })}
                {drafts.length < 5 && <button type="button" className="btn block" onClick={addTime}>Add a time</button>}
              </div>
            )}
            <div className="small muted">How do you want to send this {noun}?</div>
            {problem && <div className="error-banner" style={{ margin: 0 }}>{problem}</div>}
            {modes.map((m) => (
              <button key={m.id} className="send-pick" style={{ textAlign: "left" }} onClick={() => { if (!ready()) return; setMode(m.id); setProblem(null); }}>
                <span><b>{m.label}</b><br /><span className="small muted">{m.hint}</span></span>
              </button>
            ))}
            {onConfirm && <button className="btn block" style={{ background: "#16a34a", color: "#fff", borderColor: "#16a34a" }} onClick={() => void sent("Marked as sent")}>I sent it another way</button>}
          </>
        ) : (
          <>
            <button className="btn" onClick={() => setMode(null)} style={{ alignSelf: "flex-start" }}>Back</button>
            <div className="small muted">{modes.find((m) => m.id === mode)?.label}: {mode === "pdf" ? (quoOn ? "email it, text a link from Quo, or send the file from this phone." : "email it, or save it to share.") : "copy it, text it, or email it."}</div>
            {labels.length > 0 && <div className="small">Pick a time: {labels.join(" · ")}</div>}
            {mode !== "pdf" && <div className="small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word", padding: 10, border: "1px solid var(--line, #ddd)", borderRadius: 8 }}>{message}</div>}
            {mode === "pdf" && quoOn && quoPdfMessage && <div className="small" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", wordBreak: "break-word", padding: 10, border: "1px solid var(--line, #ddd)", borderRadius: 8 }}>{quoPdfMessage}</div>}
            {mode !== "pdf" && quoOn && <div className="small muted">From Quo sends from {business.quo_phone_number}. From my phone uses this phone's own number.</div>}
            {mode !== "pdf" && !quoOn && business.text_number && <div className="small muted">Texting from {business.text_number}: tap Copy, then paste it into your Quo app. "Text from my phone" uses this phone's own number.</div>}
            {mode === "pdf" && quoOn && <div className="small muted">From Quo texts a link to this {noun}. Quo cannot attach the PDF. From my phone sends the file from this phone.</div>}
            {problem && <div className="error-banner" style={{ margin: 0 }}>{problem}</div>}
            <div className="grid2 stack-sm">
              <button className="btn" onClick={() => void copy()}>{mode === "pdf" ? "Download" : mode === "portal" ? "Copy link" : "Copy text"}</button>
              {mode === "pdf"
                ? <button className="btn" onClick={() => void shareOrText()}>{quoOn ? "From my phone" : "Share or text"}</button>
                : <a className="btn" href={`sms:${phone ?? ""}?&body=${enc(message)}`} onClick={(e) => { e.preventDefault(); void textFromPhone(); }}>{quoOn ? "From my phone" : "Text from my phone"}</a>}
            </div>
            {quoOn && <button className="btn primary block" disabled={busy !== ""} onClick={() => void textFromQuo()}>{busy === "quo" ? "Sending..." : "From Quo"}</button>}
            <button className="btn primary block" disabled={busy !== "" || !toAddr} onClick={() => void email()}>{busy === "email" ? "Sending..." : toAddr ? `Email to ${toAddr}` : "No email on file"}</button>
            {onConfirm && <button className="btn block" style={{ background: "#16a34a", color: "#fff", borderColor: "#16a34a" }} onClick={() => void sent("Marked as sent")}>I sent it another way</button>}
          </>
        )}
      </div>
    </Sheet>
  );
}
