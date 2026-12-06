import { useEffect, useRef } from "react";
import type { CaseStatus, CaseActivityEvent, CaseNote, SakKit, SharedTask } from "./types";
import { KitStateChip, fmtYmd, kitHeadline } from "./KitParts";
import { liveDeadlineState, localYmd } from "./data/derive";

const EDGE = 8; // keep this much panel on screen at all times

function clamp(v: number, lo: number, hi: number) {
  return Math.min(Math.max(v, lo), hi);
}

/**
 * Makes a panel user-resizable (CSS `resize: both`), movable by dragging its
 * header, and remembers the size between opens.
 *
 * Why the panel is pinned with position:fixed instead of staying a centered
 * grid item: while centered, growing the box by N px moves each edge by only
 * N/2, so the resize corner slides away from the cursor mid-drag. Pinned, the
 * corner tracks the pointer 1:1 — but it also means the panel only grows
 * right/down, so it needs a way to be moved and re-centered. Hence the header
 * drag and the double-click-to-center below.
 *
 * The stored size is clamped to the CURRENT viewport on restore, not just on
 * save: a supervisor who sizes this on a desktop monitor and later opens the
 * same app on a laptop would otherwise get a panel larger than the screen,
 * with the Done button off the bottom edge.
 *
 * Position is deliberately NOT remembered. Size is a reading preference;
 * position is usually incidental, and restoring a stale one risks opening the
 * panel somewhere the supervisor does not expect to find it.
 */
export function useResizablePanel(storageKey: string) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const { w, h } = JSON.parse(raw) as { w?: number; h?: number };
        if (w) el.style.width = clamp(w, 380, window.innerWidth * 0.96) + "px";
        if (h) el.style.height = clamp(h, 280, window.innerHeight * 0.92) + "px";
      }
    } catch {
      /* unreadable or absent — fall back to the CSS default size */
    }

    // Take it out of the overlay's centering flow and place it ourselves.
    el.style.position = "fixed";
    el.style.margin = "0";

    const center = () => {
      const r = el.getBoundingClientRect();
      el.style.left = Math.max(EDGE, Math.round((window.innerWidth - r.width) / 2)) + "px";
      el.style.top = Math.max(EDGE, Math.round((window.innerHeight - r.height) / 2)) + "px";
    };
    center();

    // ── Drag to move, by the header ──────────────────────────────────────
    const head = el.querySelector<HTMLElement>(".modal-head");
    let startX = 0, startY = 0, baseL = 0, baseT = 0, dragging = false;

    const onDown = (e: PointerEvent) => {
      // Let the close button (and anything else interactive) win.
      if ((e.target as HTMLElement).closest("button")) return;
      const r = el.getBoundingClientRect();
      dragging = true;
      startX = e.clientX; startY = e.clientY;
      baseL = r.left; baseT = r.top;
      head?.setPointerCapture(e.pointerId);
      document.body.style.userSelect = "none";
    };

    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      const r = el.getBoundingClientRect();
      el.style.left =
        clamp(baseL + (e.clientX - startX), EDGE, Math.max(EDGE, window.innerWidth - r.width - EDGE)) + "px";
      el.style.top =
        clamp(baseT + (e.clientY - startY), EDGE, Math.max(EDGE, window.innerHeight - r.height - EDGE)) + "px";
    };

    const onUp = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      document.body.style.userSelect = "";
      try { head?.releasePointerCapture(e.pointerId); } catch { /* already released */ }
    };

    head?.addEventListener("pointerdown", onDown);
    head?.addEventListener("pointermove", onMove);
    head?.addEventListener("pointerup", onUp);
    head?.addEventListener("pointercancel", onUp);
    head?.addEventListener("dblclick", center);

    // If the window changes size under a panel that was dragged to an edge,
    // pull it back into view rather than stranding it half off-screen.
    const onWinResize = () => {
      const r = el.getBoundingClientRect();
      if (r.width > window.innerWidth - EDGE * 2 || r.height > window.innerHeight - EDGE * 2) {
        el.style.width = ""; el.style.height = "";
      }
      const r2 = el.getBoundingClientRect();
      el.style.left = clamp(r2.left, EDGE, Math.max(EDGE, window.innerWidth - r2.width - EDGE)) + "px";
      el.style.top = clamp(r2.top, EDGE, Math.max(EDGE, window.innerHeight - r2.height - EDGE)) + "px";
    };
    window.addEventListener("resize", onWinResize);

    // Debounced: a resize drag fires this continuously, and we only care where
    // it ends up.
    let timer: number | undefined;
    const ro = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const r = el.getBoundingClientRect();
        try {
          localStorage.setItem(
            storageKey,
            JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height) })
          );
        } catch {
          /* quota / unavailable — size just won't persist */
        }
      }, 250);
    });
    ro.observe(el);

    return () => {
      window.clearTimeout(timer);
      ro.disconnect();
      window.removeEventListener("resize", onWinResize);
      head?.removeEventListener("pointerdown", onDown);
      head?.removeEventListener("pointermove", onMove);
      head?.removeEventListener("pointerup", onUp);
      head?.removeEventListener("pointercancel", onUp);
      head?.removeEventListener("dblclick", center);
      document.body.style.userSelect = "";
    };
  }, [storageKey]);

  return ref;
}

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

/**
 * Tasks carry a real instant, but an all-day task ("Court — Thursday") was
 * entered without a time and midnight is noise, so the time is shown only
 * when the investigator actually set one.
 */
const fmtDue = (iso: string, allDay: boolean) => {
  try {
    const d = new Date(iso);
    const date = d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
    if (allDay) return date;
    return `${date} ${d.toLocaleTimeString(undefined, {
      hour: "numeric",
      minute: "2-digit",
    })}`;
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

/**
 * Shared tasks for one case. A second content payload with its own
 * investigator opt-in, so it renders in its own quarantined panel rather than
 * being merged with the notes — a supervisor should be able to tell at a
 * glance which switch produced which block.
 *
 * Overdue is computed here rather than sent, so the flag stays correct as the
 * clock advances past a digest that may be hours or days old.
 */
export function TasksSection({ tasks }: { tasks: SharedTask[] }) {
  const now = Date.now();
  const open = tasks.filter((t) => !t.completed);
  const done = tasks.filter((t) => t.completed);

  return (
    <>
      <div
        className="section-label"
        style={{ margin: "18px 0 8px", color: "var(--amber, #fbbf24)" }}
      >
        Task List · investigator content ({open.length} open
        {done.length ? `, ${done.length} recently completed` : ""})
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
        Shared by the investigator's explicit opt-in. Attached file names are
        not transmitted.
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {tasks.map((t, i) => {
          const overdue = !t.completed && !!t.due && Date.parse(t.due) < now;
          return (
            <li
              key={i}
              style={{
                borderLeft: `2px solid ${
                  overdue ? "rgba(239,83,80,.65)" : "rgba(245,158,11,.45)"
                }`,
                padding: "2px 0 2px 10px",
                marginBottom: 12,
                opacity: t.completed ? 0.6 : 1,
              }}
            >
              <div
                className="activity-meta"
                style={{ display: "flex", gap: 6, flexWrap: "wrap" }}
              >
                <span>{t.due ? fmtDue(t.due, t.allDay) : "No due date"}</span>
                {overdue && (
                  <>
                    <span>·</span>
                    <span style={{ color: "var(--red, #ef5350)" }}>overdue</span>
                  </>
                )}
                {t.priority === "high" && (
                  <>
                    <span>·</span>
                    <span style={{ color: "var(--amber, #fbbf24)" }}>high priority</span>
                  </>
                )}
                {t.completed && (
                  <>
                    <span>·</span>
                    <span>
                      completed{t.completedAt ? ` ${fmtDate(t.completedAt)}` : ""}
                    </span>
                  </>
                )}
                {t.attachments > 0 && (
                  <>
                    <span>·</span>
                    <span>attachment (not sent)</span>
                  </>
                )}
              </div>
              <div
                style={{
                  fontSize: 13,
                  lineHeight: 1.5,
                  marginTop: 4,
                  wordBreak: "break-word",
                  textDecoration: t.completed ? "line-through" : "none",
                }}
              >
                {t.title}
              </div>
              {t.notes && (
                <div
                  style={{
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontSize: 12,
                    lineHeight: 1.5,
                    marginTop: 3,
                    color: "var(--text-dim)",
                  }}
                >
                  {t.notes}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/**
 * Sexual assault kits for one case. Metadata only: identifiers, dates,
 * deadline states and notification counts. The victim is never part of the
 * payload, so there is nothing personal to show or hide here.
 */
export function KitsSection({ kits }: { kits: SakKit[] }) {
  const today = localYmd();
  return (
    <>
      <div className="section-label" style={{ margin: "18px 0 8px" }}>
        Sexual Assault Kits · compliance ({kits.length})
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {kits.map((k, i) => {
          const deadlines = k.deadlines;
          return (
            <li
              key={i}
              style={{
                border: "1px solid var(--border)",
                borderRadius: 8,
                padding: "10px 12px",
                marginBottom: 10,
                background: "var(--panel-3)",
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 600, wordBreak: "break-word" }}>
                {kitHeadline(k)}
              </div>
              <div className="activity-meta" style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 4 }}>
                <span>Received {fmtYmd(k.dates.agencyReceived)}</span>
                <span>·</span>
                <span>Submitted {fmtYmd(k.dates.labSubmitted)}</span>
                <span>·</span>
                <span>Results {fmtYmd(k.dates.resultsReceived)}</span>
                {k.destroyed && (
                  <>
                    <span>·</span>
                    <span>Destroyed {fmtYmd(k.dates.destroyed)}</span>
                  </>
                )}
              </div>
              {deadlines.length > 0 && (
                <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
                  {deadlines.map((d, j) => (
                    <li
                      key={j}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 8,
                        fontSize: 12,
                        padding: "3px 0",
                        opacity: d.info ? 0.7 : 1,
                      }}
                    >
                      <KitStateChip state={liveDeadlineState(d, today)} late={d.late} />
                      <span style={{ flex: 1, minWidth: 0 }}>
                        {d.label || d.rule}
                        {d.info && <span style={{ color: "var(--text-dim)" }}> (information only)</span>}
                      </span>
                      <span style={{ color: "var(--text-dim)", whiteSpace: "nowrap" }}>{fmtYmd(d.due)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="activity-meta" style={{ marginTop: 6 }}>
                {k.lastNotified
                  ? `Victim last notified ${fmtYmd(k.lastNotified.date)}${k.lastNotified.method ? ` by ${k.lastNotified.method}` : ""}`
                  : "No victim notification recorded"}
                {` · ${k.notificationCount} notification${k.notificationCount === 1 ? "" : "s"} logged`}
              </div>
              {(k.notifications || []).length > 0 && (
                <ul style={{ listStyle: "none", margin: "6px 0 0", padding: 0 }}>
                  {(k.notifications || []).map((n, j) => (
                    <li key={j} className="activity-meta" style={{ padding: "2px 0" }}>
                      {fmtYmd(n.date)} · {n.kind || "Notification"}
                      {[n.method, n.outcome].filter(Boolean).length > 0 &&
                        ` · ${[n.method, n.outcome].filter(Boolean).join(" · ")}`}
                    </li>
                  ))}
                </ul>
              )}
              {k.pushedAt && (
                <div className="activity-meta" style={{ marginTop: 6, color: "var(--text-faint)" }}>
                  As of investigator push {fmtYmd(localYmd(new Date(k.pushedAt)))}
                </div>
              )}
            </li>
          );
        })}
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
  const kits: SakKit[] = caseItem.kits || [];
  const tasks: SharedTask[] = caseItem.tasks || [];
  // One shared key, not per-case: a supervisor sizing this panel is setting a
  // reading preference, not something they want to redo for every case.
  const panelRef = useResizablePanel("viper.supervisor.modalSize.caseActivity");

  return (
    <div className="modal-overlay" onClick={onClose}>
      {/* No inline maxWidth here — it would cap the drag. Sizing lives in
          .modal--resizable so the user's dragged width can exceed the default. */}
      <div
        ref={panelRef}
        className="modal modal--resizable"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="modal-head"
          title="Drag to move · double-click to re-center · drag the bottom-right corner to resize"
        >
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
              notes or tasks even if no activity-enabled digest has landed yet.
              Tasks come first — "what is coming up" is the more time-sensitive
              read, and notes can run long enough to bury it. */}
          {kits.length > 0 && <KitsSection kits={kits} />}
          {tasks.length > 0 && <TasksSection tasks={tasks} />}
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
