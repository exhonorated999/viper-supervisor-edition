import { useState } from "react";
import type { CaseReview } from "./types";
import { dataService } from "./data/service";

interface Props {
  review: CaseReview;
  supervisorName: string;
  badge: string;
  onClose: () => void;
  onResolved: (review: CaseReview) => void;
}

/** Decode the attached base64 PDF and open it in a new tab. (Same helper as OpsPlanModal.) */
function openPdf(review: CaseReview) {
  try {
    const b64 = review.pdfBase64 || "";
    const clean = b64.includes(",") ? b64.split(",")[1] : b64;
    const bytes = Uint8Array.from(atob(clean), (c) => c.charCodeAt(0));
    const blob = new Blob([bytes], { type: "application/pdf" });
    const url = URL.createObjectURL(blob);
    window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch {
    alert("Unable to open PDF — payload may be malformed.");
  }
}

export default function CaseReviewModal({
  review,
  supervisorName,
  badge,
  onClose,
  onResolved,
}: Props) {
  const [comments, setComments] = useState("");
  const [busy, setBusy] = useState(false);
  const [approved, setApproved] = useState<CaseReview | null>(null);

  const approve = async () => {
    setBusy(true);
    const result = await dataService.decideCaseReview(review, "approved", comments.trim());
    setApproved(result);
    setBusy(false);
    onResolved(result);
  };

  // A return with no comments tells the investigator nothing to fix — that
  // defeats the entire purpose of "return for corrections".
  const returnReview = async () => {
    if (!comments.trim()) {
      alert("Returned case reviews require supervisor comments.");
      return;
    }
    setBusy(true);
    const result = await dataService.decideCaseReview(review, "returned", comments.trim());
    setBusy(false);
    onResolved(result);
    onClose();
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="ops-id">{review.id}</div>
            <h2 className="panel-title" style={{ marginTop: 4 }}>
              {review.title}
            </h2>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="modal-body">
          <dl className="kv">
            <dt>Case Number</dt>
            <dd className="mono">{review.caseNumber}</dd>
            <dt>Investigator</dt>
            <dd>
              {review.detective}
              {review.badge ? ` · Badge ${review.badge}` : ""}
            </dd>
            <dt>Submitted</dt>
            <dd>{new Date(review.submittedDate).toLocaleDateString()}</dd>
            <dt>Status</dt>
            <dd>{approved ? "Approved" : review.status}</dd>
          </dl>

          {review.sections.length > 0 && (
            <>
              <div className="section-label" style={{ margin: "16px 0 8px" }}>
                Sections Included
              </div>
              <div className="cr-sections">
                {review.sections.map((s) => (
                  <span className="section-chip" key={s}>
                    {s}
                  </span>
                ))}
              </div>
            </>
          )}

          {review.note && (
            <>
              <div className="section-label" style={{ margin: "16px 0 8px" }}>
                Investigator Note
              </div>
              <div className="plan-summary">
                “{review.note}” — {review.detective}
              </div>
            </>
          )}

          <div className="section-label" style={{ margin: "16px 0 8px" }}>
            Case Review Package
          </div>
          <div className="pdf-tile">
            <div className="pdf-icon">PDF</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ color: "#fff" }}>{review.fileName || "case-review.pdf"}</div>
              <div style={{ fontSize: 12, color: "var(--text-dim)" }}>
                {review.pdfBase64
                  ? "Full case package (overview, reports & notes)"
                  : "No PDF was attached to this submission"}
              </div>
            </div>
            <button
              className="btn btn-ghost"
              disabled={!review.pdfBase64}
              onClick={() => openPdf(review)}
            >
              Open PDF
            </button>
          </div>

          {approved ? (
            <div className="signed-banner">
              <span>✓</span>
              <div>
                Approved by {`${supervisorName} ${badge}`.trim()} ·{" "}
                {new Date(approved.decidedAt!).toLocaleString()}
              </div>
            </div>
          ) : (
            <div className="field" style={{ marginTop: 16 }}>
              <label>Comments (optional for approval, required to return)</label>
              <textarea
                className="input"
                value={comments}
                onChange={(e) => setComments(e.target.value)}
                placeholder="Corrections or notes for the investigator…"
              />
            </div>
          )}
        </div>

        <div className="modal-foot">
          {approved ? (
            <button className="btn btn-primary" onClick={onClose}>
              Done
            </button>
          ) : (
            <>
              <button
                className="btn btn-ghost"
                onClick={returnReview}
                disabled={busy}
              >
                Return for Corrections
              </button>
              <button
                className="btn btn-primary"
                onClick={approve}
                disabled={busy}
              >
                {busy ? "Sending…" : "Approve"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
