import { useEffect, useState } from "react";
import type { CaseReview } from "./types";
import type { SupervisorIdentity } from "./data/service";
import { dataService } from "./data/service";
import CaseReviewModal from "./CaseReviewModal";

const STATUS_COLOR: Record<CaseReview["status"], string> = {
  Pending: "var(--amber, #f5a623)",
  Approved: "var(--green, #3fb950)",
  Returned: "var(--red, #f85149)",
};

export default function CaseReview() {
  const [pending, setPending] = useState<CaseReview[]>([]);
  const [resolved, setResolved] = useState<CaseReview[]>([]);
  const [supervisor, setSupervisor] = useState<SupervisorIdentity | null>(null);
  const [modalReview, setModalReview] = useState<CaseReview | null>(null);
  const [loading, setLoading] = useState(true);

  const load = () => {
    dataService.getPendingCaseReviews().then(setPending);
    dataService.getResolvedCaseReviews().then((r) => {
      setResolved(r);
      setLoading(false);
    });
    dataService.getSupervisor().then(setSupervisor);
  };

  useEffect(() => {
    load();
    // Re-sync on the transition into connected (first connect or after a drop).
    let wasConnected = dataService.lan.state === "connected";
    const offState = dataService.lan.onState((s) => {
      const now = s === "connected";
      if (now && !wasConnected) load();
      wasConnected = now;
    });
    const offEvent = dataService.lan.onEvent((e) => {
      if (e.kind === "delivery:new" && e.payload?.dtype === "caseReview") load();
    });
    return () => {
      offState();
      offEvent();
    };
  }, []);

  const handleResolved = () => load();

  return (
    <>
      <div className="topbar">
        <div>
          <h1 className="page-title">Case Review</h1>
          <div className="page-sub">
            Case packages (overview, reports &amp; notes) pushed by investigators
            for approval.
          </div>
        </div>
      </div>

      {/* Pending review */}
      <div className="panel" style={{ marginBottom: 18 }}>
        <div className="panel-head">
          <div className="panel-title">
            Pending Review
            {pending.length > 0 && <span className="count-pill">{pending.length}</span>}
          </div>
        </div>
        {/* Always render the panel — an empty state says "shipped but nothing
            to do"; rendering null reads as "not built yet". */}
        {!loading && pending.length === 0 && (
          <div className="inbox-empty">
            No case packages awaiting review. Investigators push these from the
            Case Review screen in V.I.P.E.R.
          </div>
        )}
        {pending.map((r) => (
          <div className="ops-item" key={r.id}>
            <div style={{ minWidth: 0 }}>
              <div className="ops-id">{r.caseNumber}</div>
              <div className="ops-title">{r.title}</div>
              <div className="ops-meta">
                <span>{r.detective}</span>
                <span>·</span>
                <span>{new Date(r.submittedDate).toLocaleDateString()}</span>
              </div>
              {r.sections.length > 0 && (
                <div className="cr-sections">
                  {r.sections.map((s) => (
                    <span className="section-chip" key={s}>
                      {s}
                    </span>
                  ))}
                </div>
              )}
            </div>
            <button className="btn btn-primary" onClick={() => setModalReview(r)}>
              Review
            </button>
          </div>
        ))}
      </div>

      {/* Resolved (approved / returned) */}
      <div className="panel">
        <div className="panel-head">
          <div className="panel-title">
            Resolved
            {resolved.length > 0 && <span className="count-pill">{resolved.length}</span>}
          </div>
        </div>
        {!loading && resolved.length === 0 && (
          <div className="inbox-empty">No decisions recorded yet.</div>
        )}
        <table className="table">
          <tbody>
            {resolved.map((r) => (
              <tr key={r.id}>
                <td style={{ width: "1%", whiteSpace: "nowrap" }}>
                  <span
                    className="state-pill"
                    style={{ color: STATUS_COLOR[r.status], borderColor: STATUS_COLOR[r.status] }}
                  >
                    {r.status}
                  </span>
                </td>
                <td>
                  <div className="ops-title">{r.title}</div>
                  <div className="ops-meta">
                    <span className="ops-id">{r.caseNumber}</span>
                    <span>·</span>
                    <span>{r.detective}</span>
                  </div>
                </td>
                <td style={{ color: "var(--text-dim)" }}>
                  {r.decidedBy && <div>by {r.decidedBy}</div>}
                  {r.decidedAt && <div>{new Date(r.decidedAt).toLocaleString()}</div>}
                  {r.comments && (
                    <div style={{ fontStyle: "italic", marginTop: 2 }}>“{r.comments}”</div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {modalReview && supervisor && (
        <CaseReviewModal
          review={modalReview}
          supervisorName={supervisor.name}
          badge={`Badge ${supervisor.badge}`}
          onClose={() => setModalReview(null)}
          onResolved={handleResolved}
        />
      )}
    </>
  );
}
