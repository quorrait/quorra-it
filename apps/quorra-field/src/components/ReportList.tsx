import { useState } from "react";
import SendSheet from "./SendSheet";
import { useData } from "../lib/app";
import { buildHealthReportPdf } from "../lib/healthReportPdf";
import type { ReportSnapshot } from "../lib/healthReport";
import { openReportPdf } from "../lib/publishReport";
import { portalUrl } from "../lib/publicLinks";
import type { Customer, JobReport } from "../lib/types";

/** Report Cards saved for one job or one customer. Newest first. */
export default function ReportList({ reports, customer, title = "Report Cards", empty }: { reports: JobReport[]; customer?: Customer; title?: string; empty?: string }) {
  const { business } = useData();
  const [sending, setSending] = useState<JobReport | null>(null);
  if (!reports.length) {
    if (!empty) return null;
    return (
      <div className="card stack report-card" id="report-card">
        <div className="card-title" style={{ margin: 0 }}>{title}</div>
        <div className="small muted">{empty}</div>
      </div>
    );
  }
  const ordered = [...reports].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
  return (
    <div className="card stack report-card" id="report-card">
      <div className="card-title" style={{ margin: 0 }}>{title}</div>
      {ordered.map((report) => {
        const snap = report.snapshot as ReportSnapshot | undefined;
        const prior = snap?.prior;
        return (
          <div key={report.id} className="stack" style={{ gap: 6 }}>
            <div className="report-head">
              <div className="bold">{report.title}</div>
              <div className="bold num">{report.score_percent == null ? "—" : `${report.score_percent}%`}</div>
            </div>
            {snap?.summary && <div className="small">{snap.summary}</div>}
            {prior && <div className="small" style={{ color: "var(--brand)" }}>Last year: {prior.score_percent == null ? "not scored" : `${prior.score_percent}%`}</div>}
            {snap?.items?.some((item) => item.changed) && (
              <div className="small">
                {snap.items.filter((item) => item.changed).map((item) => (
                  <div key={item.label}>Changed: {item.label} was {item.prior_result}, now {item.result}</div>
                ))}
              </div>
            )}
            {!!snap?.next_steps?.length && (
              <div className="small">
                <b>Recommended next steps</b>
                {snap.next_steps.map((step) => <div key={step.label}>• {step.label}{step.note ? ` — ${step.note}` : ""}</div>)}
              </div>
            )}
            <div className="report-actions">
              <button className="btn sm" type="button" onClick={() => void openReportPdf(report, business, customer?.name ?? "", customer?.address)}>Open</button>
              <button className="btn sm" type="button" onClick={() => setSending(report)}>Send</button>
            </div>
          </div>
        );
      })}
      {sending && (
        <SendSheet
          kind="report"
          title="Send Report Card"
          filename={`${sending.title}.pdf`}
          docTitle={sending.title}
          amount={sending.score_percent == null ? undefined : `${sending.score_percent}%`}
          subject={`${sending.title} from ${business.name || "us"}`}
          body={`${customer?.name?.split(" ")[0] ?? "Hi"}, here is your ${sending.title}.${sending.score_percent == null ? "" : ` Score: ${sending.score_percent}%.`}`}
          to={customer?.email}
          phone={customer?.phone}
          portalLink={portalUrl(customer?.portal_token) || undefined}
          makePdf={() => buildHealthReportPdf({
            business,
            customerName: customer?.name ?? "",
            address: customer?.address,
            snapshot: sending.snapshot as ReportSnapshot,
          })}
          onClose={() => setSending(null)}
        />
      )}
    </div>
  );
}
