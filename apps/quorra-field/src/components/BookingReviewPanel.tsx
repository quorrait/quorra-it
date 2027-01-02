import { useMemo, useState } from "react";
import { useData } from "../lib/app";
import { errMsg } from "../lib/errors";
import { fmtDate, fmtTime, toLocalInput } from "../lib/dates";
import { quoTextingOn } from "../lib/integrationCard";
import {
  canReviewBookings,
  claimLabel,
  defaultDeclineMessage,
  defaultMoveMessage,
  firstName,
  isPendingBooking,
  type BookingDelivery,
} from "../lib/bookingOps";
import { approveBooking, claimBookingOrLead, declineBooking, moveBooking } from "../lib/bookingOpsClient";
import type { Job, Lead } from "../lib/types";
import { Field, Sheet, useToast } from "./ui";

export function NeedsReviewPill({ job }: { job: Pick<Job, "booking_review_status"> }) {
  if (!isPendingBooking(job)) return null;
  return <span className="badge warn">Needs review</span>;
}

export function ClaimControls({
  job,
  lead,
  compact,
}: {
  job?: Job | null;
  lead?: Lead | null;
  compact?: boolean;
}) {
  const { me, refresh } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const row = job ?? lead;
  const claimed = claimLabel(job?.claimed_by ? job : lead);
  if (!row) return null;
  if (claimed) return <div className={`small ${compact ? "" : "muted"}`}>{claimed}</div>;
  return (
    <button
      className={`btn sm${compact ? "" : " primary"}`}
      type="button"
      disabled={busy}
      onClick={(e) => {
        e.stopPropagation();
        setBusy(true);
        void claimBookingOrLead({ jobId: job?.id, leadId: lead?.id, userId: me.id || me.email || "demo", name: me.name })
          .then(() => refresh())
          .then(() => toast("Claimed"))
          .catch((err) => toast(errMsg(err, "Could not claim")))
          .finally(() => setBusy(false));
      }}
    >
      {busy ? "Claiming..." : "Take it"}
    </button>
  );
}

function DeliveryPicker({
  value,
  onChange,
  quoOn,
  quoNumber,
  customerEmail,
  customerPhone,
}: {
  value: BookingDelivery;
  onChange(v: BookingDelivery): void;
  quoOn: boolean;
  quoNumber: string;
  customerEmail: string;
  customerPhone: string;
}) {
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="small bold">How to tell the customer</div>
      <label className="check-row"><input type="radio" name="booking-delivery" checked={value === "none"} onChange={() => onChange("none")} /> Don't send</label>
      <label className="check-row"><input type="radio" name="booking-delivery" checked={value === "email"} disabled={!customerEmail} onChange={() => onChange("email")} /> Send email</label>
      {!customerEmail && <div className="small muted">This customer has no email address.</div>}
      <label className={`check-row${quoOn ? "" : " muted"}`}>
        <input type="radio" name="booking-delivery" checked={value === "quo"} disabled={!quoOn || !customerPhone} onChange={() => onChange("quo")} />
        Text via Quo{quoOn && quoNumber ? ` · ${quoNumber}` : ""}
      </label>
      {!quoOn && <div className="small muted">Connect Quo under Integrations to text from your own number.</div>}
      {quoOn && !customerPhone && <div className="small muted">This customer has no phone number.</div>}
    </div>
  );
}

function MessagePreview({
  message,
  setMessage,
  copied,
  onCopy,
}: {
  message: string;
  setMessage(v: string): void;
  copied: boolean;
  onCopy(): void;
}) {
  return (
    <>
      <Field label="Message">
        <textarea className="textarea" rows={5} value={message} onChange={(e) => setMessage(e.target.value)} />
      </Field>
      <button className="btn" type="button" onClick={onCopy}>{copied ? "Copied" : "Copy text"}</button>
    </>
  );
}

export default function BookingReviewPanel({ job, lead }: { job?: Job | null; lead?: Lead | null }) {
  const { me, business, customerById, refresh, allows } = useData();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const customer = job ? customerById(job.customer_id) : null;
  const quoOn = quoTextingOn({ allowed: allows("integrations"), connected: business.quo_connected, phone: business.quo_phone_number });
  const pending = isPendingBooking(job);
  const review = canReviewBookings(me.role);
  const showClaim = Boolean((job && (pending || job.claimed_by || lead?.claimed_by)) || (lead && (lead.source === "Website form" || lead.source === "Online booking" || lead.claimed_by)));

  const moveDefaults = useMemo(() => {
    if (!job?.start_at) return { start: "", end: "", window: "" };
    return {
      start: toLocalInput(job.start_at),
      end: toLocalInput(job.end_at || job.start_at),
      window: job.arrival_window_end ? toLocalInput(job.arrival_window_end) : "",
    };
  }, [job]);

  const [move, setMove] = useState(moveDefaults);
  const [moveMsg, setMoveMsg] = useState("");
  const [moveDelivery, setMoveDelivery] = useState<BookingDelivery>("none");
  const [declineMsg, setDeclineMsg] = useState("");
  const [declineDelivery, setDeclineDelivery] = useState<BookingDelivery>("none");
  const [copied, setCopied] = useState<"move" | "decline" | null>(null);

  if (!job && !lead) return null;
  if (!pending && !showClaim && !job?.claimed_by && !lead?.claimed_by) return null;

  const openMove = () => {
    const start = job?.start_at ? new Date(job.start_at) : new Date();
    const when = `${fmtDate(start)} · ${fmtTime(start.toISOString())}`;
    setMove(moveDefaults);
    setMoveMsg(defaultMoveMessage({
      first: firstName(customer?.name || lead?.name),
      service: job?.title || lead?.service || "visit",
      business: business.name || "us",
      when,
      phone: business.phone || undefined,
    }));
    setMoveDelivery("none");
    setCopied(null);
    setMoveOpen(true);
  };

  const openDecline = () => {
    setDeclineMsg(defaultDeclineMessage({
      first: firstName(customer?.name || lead?.name),
      service: job?.title || lead?.service || "visit",
      business: business.name || "us",
      phone: business.phone || undefined,
    }));
    setDeclineDelivery("none");
    setCopied(null);
    setDeclineOpen(true);
  };

  const copy = async (text: string, which: "move" | "decline") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(which);
      toast("Copied");
    } catch {
      toast("Copy failed. Select the text and copy it manually.");
    }
  };

  return (
    <div className="card stack booking-review">
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        {pending && <NeedsReviewPill job={job!} />}
        {job?.booking_review_status === "approved" && <span className="badge good">Approved</span>}
        {job?.booking_review_status === "declined" && <span className="badge gray">Declined</span>}
        <ClaimControls job={job} lead={lead} />
      </div>
      {pending && review && job && (
        <div className="job-actions">
          <button className="btn primary" type="button" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              await approveBooking(job.id, me.id || "demo");
              await refresh();
              toast("Booking approved");
            } catch (e) {
              toast(errMsg(e, "Could not approve"));
            } finally {
              setBusy(false);
            }
          }}>Approve</button>
          <button className="btn" type="button" onClick={openMove}>Move</button>
          <button className="btn danger" type="button" onClick={openDecline}>Decline</button>
        </div>
      )}
      {pending && !review && <div className="small muted">An owner, manager, or office login can approve, move, or decline this booking.</div>}

      {moveOpen && job && (
        <Sheet title="Move booking" onClose={() => setMoveOpen(false)}>
          <div className="stack">
            <Field label="Starts"><input className="input" type="datetime-local" value={move.start} onChange={(e) => setMove({ ...move, start: e.target.value })} /></Field>
            <Field label="Ends"><input className="input" type="datetime-local" value={move.end} onChange={(e) => setMove({ ...move, end: e.target.value })} /></Field>
            {job.arrival_window_end && (
              <Field label="Arrival window ends"><input className="input" type="datetime-local" value={move.window} onChange={(e) => setMove({ ...move, window: e.target.value })} /></Field>
            )}
            <MessagePreview message={moveMsg} setMessage={setMoveMsg} copied={copied === "move"} onCopy={() => void copy(moveMsg, "move")} />
            <DeliveryPicker
              value={moveDelivery}
              onChange={setMoveDelivery}
              quoOn={quoOn}
              quoNumber={business.quo_phone_number || ""}
              customerEmail={customer?.email || lead?.email || ""}
              customerPhone={customer?.phone || lead?.phone || ""}
            />
            <button className="btn primary block" disabled={busy} onClick={async () => {
              const s0 = new Date(move.start), e0 = new Date(move.end);
              if (isNaN(s0.getTime()) || isNaN(e0.getTime()) || e0 <= s0) return toast("End must be after the start");
              setBusy(true);
              try {
                await moveBooking({
                  jobId: job.id,
                  start: s0.toISOString(),
                  end: e0.toISOString(),
                  arrival_window_end: move.window ? new Date(move.window).toISOString() : null,
                  delivery: moveDelivery,
                  message: moveMsg,
                });
                await refresh();
                setMoveOpen(false);
                toast(moveDelivery === "none" ? "Booking moved" : moveDelivery === "quo" ? "Booking moved. Customer texted from Quo." : "Booking moved. Customer emailed.");
              } catch (e) {
                toast(errMsg(e, "Could not move this booking"));
              } finally {
                setBusy(false);
              }
            }}>{busy ? "Saving..." : "Save new time"}</button>
          </div>
        </Sheet>
      )}

      {declineOpen && job && (
        <Sheet title="Decline booking" onClose={() => setDeclineOpen(false)}>
          <div className="stack">
            <div className="small muted">Declining frees the time on the calendar. You can copy the message, email it, or text it from Quo.</div>
            <MessagePreview message={declineMsg} setMessage={setDeclineMsg} copied={copied === "decline"} onCopy={() => void copy(declineMsg, "decline")} />
            <DeliveryPicker
              value={declineDelivery}
              onChange={setDeclineDelivery}
              quoOn={quoOn}
              quoNumber={business.quo_phone_number || ""}
              customerEmail={customer?.email || lead?.email || ""}
              customerPhone={customer?.phone || lead?.phone || ""}
            />
            <button className="btn danger block" disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                await declineBooking({ jobId: job.id, userId: me.id || "demo", delivery: declineDelivery, message: declineMsg });
                await refresh();
                setDeclineOpen(false);
                toast("Booking declined");
              } catch (e) {
                toast(errMsg(e, "Could not decline"));
              } finally {
                setBusy(false);
              }
            }}>{busy ? "Declining..." : "Decline booking"}</button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
