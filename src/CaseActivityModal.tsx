import type { CaseStatus, CaseActivityEvent, CaseNote } from "./types";

const LANE_META: Record<string, { label: string; color: string }> = {
  incident: { label: "Incident & Reports", color: "#f87171" },
  investigation: { label: "Investigative Actions", color: "#f59e0b" },
  forensics: { label: "Forensics & Evidence", color: "#10b981" },
  subject: { label: "Subject Activity", color: "#06b6d4" },
};

const fmtDate = (iso: string) => {
  try {
    return new Date(iso).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
};

function Sparkline({ data }: { data: { week: string; count: number }[] }) {
  if (!data.length) return null;
  const max = Math.max(...data.map((d) => d.count), 1);
  return (
    <div style={{ display: "flex", alignItems: "flex-end", gap: 3, height: 40 }}>
      {data.map((d) => (
        <div
          key={d.week}
          title={`${d.week}: ${d.count}`}
          style={{
            width: 10,
            height: `${Math.max(8, (d.count / max) * 40)}px`,
            background: "var(--cyan)",
            borderRadius: 2,
            opacity: 0.85,
          }}
        />
      ))}
    </div>
  );
}

/**
 * Case notes are the ONLY content (as opposed to metadata) that can reach this
 * dashboard, and only when the investigator opted in on their device. It gets
 * its own panel, visually separated from the metadata feed, so a supervisor is
 * never confused about which parts of this screen are redacted and which are
 * the investigator's own words. Text is already plain at the source — render
 * it as text, never as HTML.
 */
function NotesSection({ notes }: { notes: CaseNote[] }) {
  return (
    <>
      <div
        className="section-label"
        style={{ margin: "18px 0 8px", color: "var(--amber, #fbbf24)" }}
      >
        Case Notes · investigator content ({notes.length})
      </div>
      <div
        style={{
          fontSize: 11,
          lineHeight: 1.5,
          color: "var(--text-dim)",
          background: "rgba(245,158,11,.08)",
          border: "1px solid rgba(245,158,11,.30)",
          borderRadius: 8,
          padding: "8px 10px",
          marginBottom: 10,
        }}
      >
        Shared by the investigator's explicit opt-in. Attachments and
        assigned-person names are not transmitted.
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {notes.map((n, i) => (
          <li
            key={i}
            style={{
              borderLeft: "2px solid rgba(245,158,11,.45)",
              padding: "2px 0 2px 10px",
              marginBottom: 12,
            }}
          >
            <div
              className="activity-meta"
              style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
            >
              <span>{n.date ? fmtDate(n.date) : "—"}</span>
              {n.edited && (
                <>
                  <span>·</span>
                  <span>edited</span>
                </>
              )}
              {n.attachments > 0 && (
                <>
                  <span>·</span>
                  <span>
                    {n.attachments} attachment
                    {n.attachments === 1 ? "" : "s"} (not sent)
                  </span>
                </>
              )}
            </div>
            <div
              style={{
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                fontSize: 13,
                lineHeight: 1.55,
                marginTop: 4,
              }}
            >
              {n.text}
              {n.truncated && (
                <span style={{ color: "var(--text-dim)" }}> [truncated]</span>
              )}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

export default function CaseActivityModal({
  caseItem,
  onClose,
}: {
  caseItem: CaseStatus;
  onClose: () => void;
}) {
  const act = caseItem.activity;
  const events: CaseActivityEvent[] = act?.events || [];
  const t = act?.totals;
  const notes: CaseNote[] = caseItem.notes || [];

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 640 }}>
        <div className="modal-head">
          <div>
            <div className="ops-id">{caseItem.caseNumber}</div>
            <h2 className="panel-title" style={{ marginTop: 4 }}>
              Case Activity
            </h2>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div className="modal-body">
          {!act ? (
            <div className="inbox-empty">
              No activity feed for this case. The investigator hasn't pushed an
              activity-enabled digest yet.
            </div>
          ) : (            <>
              <dl className="kv">
                <dt>Detective</dt>
                <dd>{caseItem.detective}</dd>
                <dt>Last activity</dt>
                <dd>{act.lastActivity ? fmtDate(act.lastActivity) : "—"}</dd>
                <dt>Total events</dt>
                <dd>{t?.total ?? events.length}</dd>
              </dl>

              {t && (
                <div className="activity-totals">
                  <div className="at-chip"><b>{t.warrants}</b> warrants</div>
                  <div className="at-chip"><b>{t.warrantsServed}</b> served</div>
                  <div className="at-chip"><b>{t.evidence}</b> evidence</div>
                  <div className="at-chip"><b>{t.reports}</b> reports</div>
                  <div className="at-chip"><b>{t.fieldwork}</b> fieldwork</div>
                </div>
              )}

              {act.cadence && act.cadence.length > 0 && (
                <>
                  <div className="section-label" style={{ margin: "14px 0 8px" }}>
                    Activity Cadence (last {act.cadence.length} weeks)
                  </div>
                  <Sparkline data={act.cadence} />
                </>
              )}

              <div className="section-label" style={{ margin: "16px 0 8px" }}>
                Activity Feed · metadata only (no case content)
              </div>
              {events.length === 0 ? (
                <div className="inbox-empty">No events recorded.</div>
              ) : (
                <ul className="activity-feed">
                  {events.map((e, i) => {
                    const lane = LANE_META[e.lane] || {
                      label: e.lane,
                      color: "var(--text-dim)",
                    };
                    return (
                      <li key={i} className="activity-row">
                        <span
                          className="activity-dot"
                          style={{
                            background: lane.color,
                            outline:
                              e.significance === "major"
                                ? `2px solid ${lane.color}55`
                                : "none",
                          }}
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="activity-action">{e.action}</div>
                          <div className="activity-meta">
                            <span style={{ color: lane.color }}>{lane.label}</span>
                            <span>·</span>
                            <span>{fmtDate(e.date)}</span>
                          </div>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}

          {/* Rendered outside the activity branch on purpose: a case can carry
              notes even if no activity-enabled digest has landed yet. */}
          {notes.length > 0 && <NotesSection notes={notes} />}
        </div>

        <div className="modal-foot">
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
