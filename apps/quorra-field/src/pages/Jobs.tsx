import { useSearchLog } from "../lib/activity";
import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useData } from "../lib/app";
import { fmtDayShort, fmtTime, sameDay } from "../lib/dates";
import { Icon, JobBadge, Spinner } from "../components/ui";
import JobForm from "../components/JobForm";
import MemberMark from "../components/MemberMark";
import { memberBadgeText } from "../lib/memberPriority";
import { ClaimControls, NeedsReviewPill } from "../components/BookingReviewPanel";
import { isPendingBooking } from "../lib/bookingOps";

type Filter = "today" | "upcoming" | "active" | "done" | "all";

export default function Jobs() {
  const { loading, jobs, leads, customerById, jobTypes, memberships, membershipPlans } = useData();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [filter, setFilter] = useState<Filter>("upcoming");
  const [q, setQ] = useState("");
  useSearchLog(q);
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (params.get("new")) setAdding(true);
  }, [params]);

  const now = new Date();
  const shown = useMemo(() => {
    const text = q.trim().toLowerCase();
    const list = jobs.filter((j) => {
      const openVisit = j.unscheduled || !j.start_at;
      const d = j.start_at ? new Date(j.start_at) : null;
      if (filter === "today" && (openVisit || !d || !sameDay(d, now))) return false;
      if (filter === "upcoming" && !(j.status === "scheduled" && (openVisit || (d != null && d.getTime() >= new Date().setHours(0, 0, 0, 0))))) return false;
      if (filter === "active" && j.status !== "in_progress") return false;
      if (filter === "done" && j.status !== "completed") return false;
      if (text) {
        const hay = `${j.title} ${j.address} ${customerById(j.customer_id)?.name ?? ""} ${j.assigned_to}`.toLowerCase();
        if (!hay.includes(text)) return false;
      }
      return true;
    });
    return list.sort((a, b) => {
      const au = a.unscheduled || !a.start_at ? 0 : 1;
      const bu = b.unscheduled || !b.start_at ? 0 : 1;
      if (au !== bu) return au - bu;
      const as = a.start_at ?? "";
      const bs = b.start_at ?? "";
      return filter === "done" || filter === "all" ? bs.localeCompare(as) : as.localeCompare(bs);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobs, filter, q]);

  if (loading) return <Spinner />;

  return (
    <div className="stack">
      <div className="page-head">
        <h1 className="page-title">Jobs</h1>
        <button className="btn primary" onClick={() => setAdding(true)}>{Icon.plus} New job</button>
      </div>

      <input className="input" placeholder="Search jobs, customers, addresses" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="chips">
        {([["upcoming", "Upcoming"], ["today", "Today"], ["active", "In progress"], ["done", "Completed"], ["all", "All"]] as [Filter, string][]).map(([k, label]) => (
          <button key={k} className={`chip${filter === k ? " on" : ""}`} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>

      <div className="card flush">
        {shown.length === 0 && <div className="empty">No jobs match this filter</div>}
        <div className="list">
          {shown.slice(0, 80).map((j) => {
            const member = memberBadgeText(j.customer_id, memberships, membershipPlans);
            const typeName = jobTypes.find((t) => t.id === j.job_type_id)?.name;
            return (
            <div key={j.id} className={`list-item${member ? " member-job" : ""}`} onClick={() => nav(`/jobs/${j.id}`)}>
              <div className="job-time num" style={{ width: 78 }}>{j.start_at ? <>{fmtDayShort(new Date(j.start_at)).replace(/^\w+, /, "")}<small>{fmtTime(j.start_at)}</small></> : <small>Not scheduled</small>}</div>
              <div className="grow">
                <div className="title">{j.title} {member && <MemberMark customerId={j.customer_id} />}</div>
                <div className="small muted">{customerById(j.customer_id)?.name}{typeName ? ` · ${typeName}` : ""} · {j.address}</div>
                <div className="small" style={{ marginTop: 2 }}><b>{j.assigned_to || "Unassigned"}</b></div>
                {(isPendingBooking(j) || j.claimed_by) && (
                  <div className="row wrap" style={{ gap: 8, marginTop: 6 }} onClick={(e) => e.stopPropagation()}>
                    <ClaimControls job={j} lead={leads.find((l) => l.job_id === j.id)} compact />
                  </div>
                )}
              </div>
              {(() => { const ld = leads.find((l) => l.job_id === j.id); return ld && ["new", "contacted", "send_quote", "quote_sent"].includes(ld.stage) && j.status === "scheduled" ? <span className="badge gray">Open lead</span> : isPendingBooking(j) ? <NeedsReviewPill job={j} /> : <JobBadge status={j.status} />; })()}
            </div>
            );
          })}
        </div>
      </div>

      {adding && (
        <JobForm
          onClose={() => {
            setAdding(false);
            if (params.get("new")) setParams({}, { replace: true });
          }}
          onSaved={(j) => nav(`/jobs/${j.id}`)}
        />
      )}
    </div>
  );
}
