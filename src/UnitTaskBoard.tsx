import { useEffect, useMemo, useState } from "react";
import type { UpcomingTask } from "./types";
import { buildColorMap, colorFor, initialsFor } from "./data/taskColors";

/**
 * Unit Task Board — the supervisor's view of everything investigators have
 * opted to share from their task lists.
 *
 * Two modes, mirroring the officer app so the two sides of the product read
 * the same way: a flat List and a month Calendar. The officer app colours its
 * calendar dots by PRIORITY, because an investigator looking at their own
 * calendar already knows every task is theirs. A supervisor does not — the
 * first question here is "whose is that", so the dot colour is the
 * investigator. Priority and overdue still travel, but on channels that do
 * not fight the identity colour: priority as a text label, overdue as a red
 * ring on the day cell and red text on the row.
 *
 * Everything on this board is read-only. The supervisor cannot tick a task
 * off or edit it — the investigator owns their own list, and a supervisor
 * silently closing someone's reminder is both a data-integrity problem and a
 * chain-of-custody one. The officer app's checkboxes are deliberately absent.
 */

const VIEW_KEY = "viper.supervisor.taskBoard.view";
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type View = "list" | "calendar";

/** Local YYYY-MM-DD for an ISO instant. Built from parts, never sliced off
 *  the ISO string — `toISOString().slice(0,10)` is UTC and lands a late-
 *  evening task on tomorrow's square for anyone behind UTC. */
function dayKey(d: Date): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

function fmtDue(t: UpcomingTask): string {
  if (!t.due) return "No due date";
  const d = new Date(t.due);
  if (isNaN(d.getTime())) return "No due date";
  const date = d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  if (t.allDay) return date;
  return `${date} ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

function fmtTime(t: UpcomingTask): string {
  if (!t.due || t.allDay) return "All day";
  const d = new Date(t.due);
  return isNaN(d.getTime())
    ? "All day"
    : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

const isOverdue = (t: UpcomingTask, now: number) =>
  !t.completed && !!t.due && Date.parse(t.due) < now;

function readView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "calendar" ? "calendar" : "list";
  } catch {
    return "list";
  }
}

export default function UnitTaskBoard({ tasks }: { tasks: UpcomingTask[] }) {
  const [view, setView] = useState<View>(readView);
  const [who, setWho] = useState<string>("all");
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return { year: d.getFullYear(), month: d.getMonth() };
  });
  const [openDay, setOpenDay] = useState<string | null>(null);

  useEffect(() => {
    try { localStorage.setItem(VIEW_KEY, view); } catch { /* private mode */ }
  }, [view]);

  // Close the day modal on Escape, same as the other modals in the app.
  useEffect(() => {
    if (!openDay) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenDay(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openDay]);

  const names = useMemo(
    () => [...new Set(tasks.map((t) => t.detective).filter(Boolean))].sort(),
    [tasks]
  );
  const colors = useMemo(() => buildColorMap(names), [names]);

  // A filter pinned to someone who has since stopped sharing would leave the
  // board looking empty with no obvious cause. Fall back to everyone.
  useEffect(() => {
    if (who !== "all" && !names.includes(who)) setWho("all");
  }, [names, who]);

  const shown = useMemo(
    () => (who === "all" ? tasks : tasks.filter((t) => t.detective === who)),
    [tasks, who]
  );

  const now = Date.now();
  const open = shown.filter((t) => !t.completed);
  const overdueCount = open.filter((t) => isOverdue(t, now)).length;
  const undated = shown.filter((t) => !t.due);

  // Nothing shared at all. Render the panel anyway, with an explicit
  // explanation.
  //
  // This used to `return null`. The reasoning was that an empty board asserts
  // "nobody in the unit has anything scheduled", which is a stronger and more
  // dangerous claim than "nobody has turned sharing on". That logic still
  // holds for the GRID — so the grid is not what we draw. But rendering
  // nothing at all failed worse in the field: supervisors who installed the
  // update saw no change anywhere on the dashboard and reported the feature as
  // missing from the build. A panel that names itself and says why it is empty
  // is both honest about the data and discoverable.
  if (!tasks.length) {
    return (
      <div className="grid row rise" style={{ animationDelay: "200ms" }}>
        <div className="panel col-12">
          <div className="panel-head">
            <div className="panel-title">
              Unit Task Board
              <span className="tb-sub">shared by investigator opt-in</span>
            </div>
          </div>
          <div className="empty-state">
            No investigator has shared a task list yet.
            <div style={{ marginTop: 6, fontSize: 12, color: "var(--text-dim)" }}>
              Tasks appear here once an investigator enables Task Sharing in
              Project V.I.P.E.R. (Supervisor Link → Share tasks) and pushes an
              update. This panel shows only what has been shared — it is not a
              statement that the unit has nothing scheduled.
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="grid row rise" style={{ animationDelay: "200ms" }}>
      <div className="panel col-12">
        <div className="panel-head">
          <div className="panel-title">
            Unit Task Board
            <span className="tb-sub">shared by investigator opt-in</span>
          </div>

          <div className="tb-controls">
            <span
              className="tb-count"
              style={{ color: overdueCount ? "var(--red)" : "var(--text-dim)" }}
            >
              {open.length} open{overdueCount ? ` · ${overdueCount} overdue` : ""}
            </span>

            <select
              className="select tb-select"
              value={who}
              onChange={(e) => setWho(e.target.value)}
              aria-label="Filter by investigator"
            >
              <option value="all">All investigators ({names.length})</option>
              {names.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>

            <div className="tb-seg" role="tablist" aria-label="Task board view">
              <button
                role="tab"
                aria-selected={view === "list"}
                className={view === "list" ? "tb-seg-btn is-active" : "tb-seg-btn"}
                onClick={() => setView("list")}
              >
                List
              </button>
              <button
                role="tab"
                aria-selected={view === "calendar"}
                className={view === "calendar" ? "tb-seg-btn is-active" : "tb-seg-btn"}
                onClick={() => setView("calendar")}
              >
                Calendar
              </button>
            </div>
          </div>
        </div>

        <Legend names={names} colors={colors} active={who} onPick={setWho} />

        {view === "list" ? (
          <ListView tasks={shown} colors={colors} now={now} />
        ) : (
          <CalendarView
            tasks={shown}
            colors={colors}
            now={now}
            cursor={cursor}
            setCursor={setCursor}
            undated={undated.length}
            onPickDay={setOpenDay}
          />
        )}
      </div>

      {openDay && (
        <DayModal
          dayISO={openDay}
          tasks={shown}
          colors={colors}
          now={now}
          onClose={() => setOpenDay(null)}
        />
      )}
    </div>
  );
}

/* ── legend ────────────────────────────────────────────────────────────── */
/**
 * Doubles as the filter. Clicking a name is the fastest way to isolate one
 * investigator, and it keeps the colour key and the control in one place
 * instead of making the supervisor map a dropdown onto a separate legend.
 */
function Legend({
  names, colors, active, onPick,
}: {
  names: string[];
  colors: Map<string, string>;
  active: string;
  onPick: (n: string) => void;
}) {
  if (names.length < 2) return null;
  return (
    <div className="tb-legend">
      {names.map((n) => {
        const on = active === "all" || active === n;
        return (
          <button
            key={n}
            className={on ? "tb-legend-item" : "tb-legend-item is-dim"}
            onClick={() => onPick(active === n ? "all" : n)}
            title={active === n ? "Show all investigators" : `Show only ${n}`}
          >
            <span className="tb-swatch" style={{ background: colorFor(colors, n) }} />
            {n}
          </button>
        );
      })}
      {active !== "all" && (
        <button className="tb-legend-clear" onClick={() => onPick("all")}>
          clear filter
        </button>
      )}
    </div>
  );
}

/* ── list ──────────────────────────────────────────────────────────────── */
function ListView({
  tasks, colors, now,
}: {
  tasks: UpcomingTask[];
  colors: Map<string, string>;
  now: number;
}) {
  if (!tasks.length) {
    return <div className="empty-state">No shared tasks for this investigator.</div>;
  }
  return (
    <table className="table tb-table">
      <thead>
        <tr>
          <th style={{ width: 132 }}>Due</th>
          <th>Task</th>
          <th style={{ width: 170 }}>Investigator</th>
          <th style={{ width: 130 }}>Case</th>
        </tr>
      </thead>
      <tbody>
        {tasks.map((t) => {
          const late = isOverdue(t, now);
          return (
            <tr key={t.id} style={{ opacity: t.completed ? 0.55 : 1 }}>
              <td
                style={{
                  color: late ? "var(--red)" : "var(--text-dim)",
                  whiteSpace: "nowrap",
                  fontWeight: late ? 600 : 400,
                }}
              >
                {fmtDue(t)}
              </td>
              <td>
                <span style={{ textDecoration: t.completed ? "line-through" : "none" }}>
                  {t.title}
                </span>
                {late && <span className="tb-tag tb-tag-red">overdue</span>}
                {t.priority === "high" && !t.completed && (
                  <span className="tb-tag tb-tag-amber">high</span>
                )}
                {t.completed && <span className="tb-tag">done</span>}
                {t.notes && <div className="tb-notes">{t.notes}</div>}
              </td>
              <td>
                <span className="tb-who">
                  <span
                    className="tb-swatch"
                    style={{ background: colorFor(colors, t.detective) }}
                  />
                  {t.detective}
                </span>
              </td>
              <td style={{ color: "var(--text-dim)" }}>
                {t.caseNumber || <span style={{ color: "var(--text-faint)" }}>— no case</span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/* ── calendar ──────────────────────────────────────────────────────────── */
function CalendarView({
  tasks, colors, now, cursor, setCursor, undated, onPickDay,
}: {
  tasks: UpcomingTask[];
  colors: Map<string, string>;
  now: number;
  cursor: { year: number; month: number };
  setCursor: (c: { year: number; month: number }) => void;
  undated: number;
  onPickDay: (key: string) => void;
}) {
  // Bucket by local calendar day. Undated tasks have no square to live on, so
  // they are surfaced as a count beside the grid rather than dropped silently.
  const byDay = useMemo(() => {
    const m = new Map<string, UpcomingTask[]>();
    for (const t of tasks) {
      if (!t.due) continue;
      const d = new Date(t.due);
      if (isNaN(d.getTime())) continue;
      const k = dayKey(d);
      const list = m.get(k);
      if (list) list.push(t); else m.set(k, [t]);
    }
    return m;
  }, [tasks]);

  const { year, month } = cursor;
  const first = new Date(year, month, 1);
  const gridStart = new Date(first);
  gridStart.setDate(1 - first.getDay()); // back up to Sunday
  const todayKey = dayKey(new Date());

  // Fixed 6x7. A variable row count makes the panel jump height as the
  // supervisor pages through months, which is exactly the sort of twitch that
  // makes a dashboard feel unreliable.
  const cells = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    const key = dayKey(d);
    const dayTasks = byDay.get(key) || [];
    const late = dayTasks.some((t) => isOverdue(t, now));
    const cls = [
      "cal-cell",
      d.getMonth() !== month ? "is-outside" : "",
      key === todayKey ? "is-today" : "",
      late ? "has-overdue" : "",
      dayTasks.length ? "" : "is-empty",
    ].filter(Boolean).join(" ");

    const MAX = 5;
    cells.push(
      <div
        key={key}
        className={cls}
        onClick={() => dayTasks.length && onPickDay(key)}
        title={dayTasks.length ? `${dayTasks.length} task(s)` : undefined}
      >
        <span className="cal-daynum">{d.getDate()}</span>
        <div className="cal-dots">
          {dayTasks.slice(0, MAX).map((t) => (
            <span
              key={t.id}
              className={t.completed ? "cal-dot is-done" : "cal-dot"}
              style={{ background: colorFor(colors, t.detective), color: colorFor(colors, t.detective) }}
              title={`${t.detective}: ${t.title}`}
            />
          ))}
          {dayTasks.length > MAX && (
            <span className="cal-more">+{dayTasks.length - MAX}</span>
          )}
        </div>
      </div>
    );
  }

  const label = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const shift = (n: number) => {
    const d = new Date(year, month + n, 1);
    setCursor({ year: d.getFullYear(), month: d.getMonth() });
  };
  const today = () => {
    const d = new Date();
    setCursor({ year: d.getFullYear(), month: d.getMonth() });
  };

  return (
    <div className="tb-cal">
      <div className="cal-nav">
        <button className="cal-nav-btn" onClick={() => shift(-1)} aria-label="Previous month">‹</button>
        <div className="cal-nav-mid">
          <span className="cal-month">{label}</span>
          <button className="cal-today" onClick={today}>Today</button>
        </div>
        <button className="cal-nav-btn" onClick={() => shift(1)} aria-label="Next month">›</button>
      </div>

      <div className="cal-weekdays">
        {WEEKDAYS.map((w) => <div key={w}>{w}</div>)}
      </div>

      <div className="cal-grid">{cells}</div>

      <div className="cal-foot">
        <span className="cal-hint">Click a day with activity to see what is on it.</span>
        {undated > 0 && (
          <span className="cal-undated">
            {undated} undated task{undated === 1 ? "" : "s"} — list view only
          </span>
        )}
      </div>
    </div>
  );
}

/* ── day modal ─────────────────────────────────────────────────────────── */
function DayModal({
  dayISO, tasks, colors, now, onClose,
}: {
  dayISO: string;
  tasks: UpcomingTask[];
  colors: Map<string, string>;
  now: number;
  onClose: () => void;
}) {
  const [y, m, d] = dayISO.split("-").map(Number);
  const date = new Date(y, m - 1, d);

  const items = tasks
    .filter((t) => {
      if (!t.due) return false;
      const dd = new Date(t.due);
      return !isNaN(dd.getTime()) && dayKey(dd) === dayISO;
    })
    .sort((a, b) => {
      if (a.completed !== b.completed) return a.completed ? 1 : -1;
      return String(a.due).localeCompare(String(b.due));
    });

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div style={{ fontSize: 18, fontWeight: 600 }}>
              {date.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
            </div>
            <div style={{ fontSize: 12, color: "var(--text-dim)", marginTop: 2 }}>
              {date.getFullYear()} · {items.length} task{items.length === 1 ? "" : "s"}
            </div>
          </div>
          <button className="modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="modal-body">
          {items.length === 0 && (
            <div className="empty-state">Nothing scheduled for this day.</div>
          )}
          {items.map((t) => {
            const late = isOverdue(t, now);
            const c = colorFor(colors, t.detective);
            return (
              <div
                key={t.id}
                className="tb-day-item"
                style={{ borderLeftColor: c, opacity: t.completed ? 0.6 : 1 }}
              >
                <div className="tb-day-top">
                  <span
                    className="tb-avatar"
                    style={{ background: c }}
                    title={t.detective}
                  >
                    {initialsFor(t.detective)}
                  </span>
                  <span
                    className="tb-day-title"
                    style={{ textDecoration: t.completed ? "line-through" : "none" }}
                  >
                    {t.title}
                  </span>
                </div>
                <div className="tb-day-meta">
                  <span style={{ color: late ? "var(--red)" : "var(--text-dim)", fontWeight: late ? 600 : 400 }}>
                    {fmtTime(t)}{late ? " · OVERDUE" : ""}
                  </span>
                  <span>{t.detective}</span>
                  {t.caseNumber
                    ? <span className="tb-case">Case {t.caseNumber}</span>
                    : <span style={{ color: "var(--text-faint)" }}>no case</span>}
                  {t.priority === "high" && <span className="tb-tag tb-tag-amber">high</span>}
                  {t.attachments > 0 && (
                    <span style={{ color: "var(--text-faint)" }}>
                      {t.attachments} attachment{t.attachments === 1 ? "" : "s"} (not sent)
                    </span>
                  )}
                </div>
                {t.notes && <div className="tb-notes">{t.notes}</div>}
              </div>
            );
          })}
        </div>

        <div className="modal-foot">
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
