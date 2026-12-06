import type { CaseKit, KitDateField } from "./types";
import { KitStateChip, fmtYmd } from "./KitParts";
import { useResizablePanel } from "./CaseActivityModal";
import { liveDeadlineState, localYmd } from "./data/derive";
import "./DashboardKits.css";

/** Kit dates in the order they happen, with supervisor-facing wording. */
const DATE_ROWS: { label: string; get: (k: CaseKit) => string | undefined }[] = [
  { label: "Case created", get: (k) => k.caseCreated },
  { label: "Kit added in VIPER", get: (k) => k.dateAdded },
  { label: "Collected", get: (k) => k.dates.collected },
  { label: "Received by agency", get: (k) => k.dates.agencyReceived },
  { label: "Submitted to property & evidence", get: (k) => k.dates.evidenceSubmitted },
  { label: "Submitted to laboratory", get: (k) => k.dates.labSubmitted },
  { label: "Received by laboratory", get: (k) => k.dates.labReceived },
  { label: "Results received", get: (k) => k.dates.resultsReceived },
  { label: "Eligible for destruction", get: (k) => k.dates.destructionEligible },
  { label: "Destroyed", get: (k) => k.dates.destroyed },
];

// Compile-time check that every kit date field has a row above.
const _ALL_DATES: Record<KitDateField, true> = {
  collected: true, agencyReceived: true, evidenceSubmitted: true, labSubmitted: true,
  labReceived: true, resultsReceived: true, destructionEligible: true, destroyed: true,
};
void _ALL_DATES;

function fmtPushed(iso: string): string {
  const t = iso ? new Date(iso) : null;
  if (!t || Number.isNaN(t.getTime())) return "";
  return t.toLocaleString(undefined, {
    month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
  });
}

/**
 * Pop-up for one sexual assault kit from the dashboard card. Everything here
 * came from the investigator's last push — the victim is never part of the
 * payload, so there is nothing personal to show.
 */
export default function KitDetailModal({
  kit,
  onClose,
  onOpenCompliance,
}: {
  kit: CaseKit;
  onClose: () => void;
  onOpenCompliance?: () => void;
}) {
  const panelRef = useResizablePanel("viper.supervisor.modalSize.kitDetail");
  const today = localYmd();
  const due = kit.deadlines.filter((d) => !d.info);
  const info = kit.deadlines.filter((d) => d.info);
  const pushed = fmtPushed(kit.pushedAt || "");
  // Older VIPER builds sent only a count + last notification, not the list.
  const notifications = kit.notifications || [];
  const hasList = notifications.length > 0;

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div ref={panelRef} className="modal modal--resizable" onClick={(e) => e.stopPropagation()}>
        <div
          className="modal-head"
          title="Drag to move · double-click to re-center · drag the bottom-right corner to resize"
        >
          <div>
            <div className="ops-id">{kit.caseNumber}</div>
            <h2 className="panel-title" style={{ marginTop: 4 }}>
              Sexual Assault Kit · {kit.kitRef}
            </h2>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="modal-body">
          <dl className="kv">
            <dt>Case number</dt>
            <dd>{kit.caseNumber}</dd>
            <dt>Detective handling</dt>
            <dd>{kit.investigator || "—"}</dd>
            <dt>Case state</dt>
            <dd>{kit.caseState || "—"}</dd>
            <dt>CoSAK number</dt>
            <dd>{kit.cosakNumber || "—"}</dd>
            <dt>Property barcode</dt>
            <dd>{kit.propertyBarcode || "—"}</dd>
            <dt>Laboratory</dt>
            <dd>{kit.lab || "—"}</dd>
            <dt>Status</dt>
            <dd>{kit.status || "—"}</dd>
            <dt>Location</dt>
            <dd>{kit.location || "—"}</dd>
            <dt>Reporting</dt>
            <dd>{kit.reporting || "—"}</dd>
          </dl>

          <div className="section-label dk-section">Dates</div>
          <dl className="kv">
            {DATE_ROWS.map((r) => (
              <FragmentRow key={r.label} label={r.label} value={fmtYmd(r.get(kit))} />
            ))}
          </dl>

          <div className="section-label dk-section">Deadlines &amp; notifications due</div>
          {due.length === 0 ? (
            <div className="activity-meta">No deadlines on this kit.</div>
          ) : (
            <ul className="dk-list">
              {due.map((d, i) => (
                <li key={i}>
                  <KitStateChip state={liveDeadlineState(d, today)} late={d.late} />
                  <span className="dk-grow">{d.label || d.rule}</span>
                  <span className="dk-date">{fmtYmd(d.due)}</span>
                </li>
              ))}
              {info.map((d, i) => (
                <li key={`i${i}`} style={{ opacity: 0.7 }}>
                  <KitStateChip state={liveDeadlineState(d, today)} late={d.late} />
                  <span className="dk-grow">
                    {d.label || d.rule}
                    <span style={{ color: "var(--text-dim)" }}> (information only)</span>
                  </span>
                  <span className="dk-date">{fmtYmd(d.due)}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="section-label dk-section">
            Notifications made ({kit.notificationCount})
          </div>
          {hasList ? (
            <ul className="dk-list">
              {notifications.map((n, i) => (
                <li key={i}>
                  <span className="dk-date" style={{ minWidth: 96 }}>{fmtYmd(n.date)}</span>
                  <span className="dk-grow">{n.kind || "Notification"}</span>
                  <span style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>
                    {[n.method, n.outcome].filter(Boolean).join(" · ") || "—"}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="activity-meta">
              {kit.lastNotified
                ? `Victim last notified ${fmtYmd(kit.lastNotified.date)}${kit.lastNotified.method ? ` by ${kit.lastNotified.method}` : ""}.`
                : "No victim notification recorded."}
              {kit.notificationCount > 0 &&
                " The investigator's VIPER version does not send the full list — updating VIPER adds it."}
            </div>
          )}

          <div className="dk-asof">
            {pushed
              ? `As of the investigator's push on ${pushed}. Anything logged in VIPER since then appears after their next push.`
              : "Push time unknown. Anything logged in VIPER since the last push appears after the next one."}
          </div>
        </div>

        <div className="modal-foot">
          {onOpenCompliance && (
            <button className="btn" onClick={onOpenCompliance}>
              Open Kit Compliance
            </button>
          )}
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function FragmentRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  );
}
