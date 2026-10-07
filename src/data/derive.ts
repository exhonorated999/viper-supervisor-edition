// ---------------------------------------------------------------------------
// Delivery → Dashboard transforms.
//
// Investigator devices push compact snapshots whose shape is convenient for
// the *sender* (headline rows, byStatus counts, digest rows). The supervisor
// Dashboard renders a different, richer shape (Stats / CaseStatus). The LAN
// node is a pure router and does NOT reshape payloads, so the mapping lives
// here — the one seam that knows both contracts.
//
// Pushed stats body (from VIPER supervisor-link-ui buildStatsSnapshot):
//   { headline:[{label,value}], byStatus:[{label,count}], byType:[...],
//     investigator, badge }
// Pushed caseStatus body (buildCaseDigest):
//   { rows:[{caseNumber,label,state,risk,lastActivity,assignee}] }
// ---------------------------------------------------------------------------

import type {
  Stats,
  CaseStatus,
  CaseState,
  CaseNote,
  SharedTask,
  UpcomingTask,
  Metric,
  MetricKey,
  CaseBreakdownSlice,
  InvestigatorWorkload,
  OpsPlan,
  RiskLevel,
  TrendPoint,
} from "../types";
import { emptyPeriodMetrics, type PeriodMetrics } from "./periods";

/** Normalise an arbitrary risk/priority label to a dashboard RiskLevel. */
function toRiskLevel(raw: unknown): RiskLevel {
  const s = String(raw || "").toLowerCase();
  if (/high|critical|severe|1|priority/.test(s)) return "High Risk";
  if (/low|routine|3/.test(s)) return "Low Risk";
  return "Medium Risk";
}

/** Normalise an investigator status label to a dashboard CaseState. */
function toCaseState(raw: unknown): CaseState {
  const s = String(raw || "").toLowerCase();
  if (/transfer/.test(s)) return "Transferred";
  if (/clos|clear|arrest|adjud|inactiv/.test(s)) return "Closed";
  if (/ongoing|progress|pending|review/.test(s)) return "Ongoing";
  if (/open|active|new/.test(s)) return "Open";
  return "Ongoing";
}

/** Two-letter avatar initials from a display name. */
function initials(name: string): string {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** Pull a numeric value out of a headline row whose value may be "12" or "$1,200" or "48%". */
function num(v: unknown): number {
  if (typeof v === "number") return v;
  const n = parseInt(String(v ?? "").replace(/[^0-9-]/g, ""), 10);
  return Number.isFinite(n) ? n : 0;
}

/** Look up a headline row by case-insensitive label substring. */
function headlineVal(
  headline: Array<{ label: string; value: unknown }>,
  match: RegExp
): { value: unknown } | undefined {
  return headline.find((h) => match.test(String(h.label || "")));
}

/**
 * Map a pushed stats snapshot body into the Dashboard's Stats shape.
 * Only the metric cards the snapshot actually carries are emitted (Open /
 * Closed); the rest of the dashboard's cards need data the snapshot doesn't
 * include. The donut breakdown is derived from byStatus.
 */
export function deriveStatsFromDelivery(body: any): Stats {
  const headline: Array<{ label: string; value: unknown }> = Array.isArray(
    body?.headline
  )
    ? body.headline
    : [];
  const byStatus: Array<{ label: string; count: number }> = Array.isArray(
    body?.byStatus
  )
    ? body.byStatus
    : [];

  const total = num(headlineVal(headline, /total/i)?.value);
  const open = num(headlineVal(headline, /^open|\bopen\b/i)?.value);
  const closed = num(headlineVal(headline, /clos/i)?.value);

  const metrics: Metric[] = [];
  const card = (
    key: MetricKey,
    label: string,
    value: string | number
  ): Metric => ({
    key,
    label,
    value: String(value),
    delta: "—",
    deltaDirection: "up",
    comparison: "live snapshot",
    scope: "MTD",
  });
  metrics.push(card("casesOpened", "Cases Open", open));
  metrics.push(card("casesClosed", "Cases Closed", closed));

  // Roll byStatus into the four dashboard buckets so the donut colours match.
  const buckets: Record<CaseState, number> = {
    Open: 0,
    Ongoing: 0,
    Closed: 0,
    Transferred: 0,
  };
  byStatus.forEach((r) => {
    buckets[toCaseState(r.label)] += num(r.count);
  });
  const bucketTotal =
    buckets.Open + buckets.Ongoing + buckets.Closed + buckets.Transferred;
  const totalCases = total || bucketTotal;

  const breakdown: CaseBreakdownSlice[] = (
    Object.keys(buckets) as CaseState[]
  )
    .filter((state) => buckets[state] > 0)
    .map((state) => ({
      state,
      count: buckets[state],
      pct: bucketTotal ? Math.round((buckets[state] / bucketTotal) * 100) : 0,
    }));

  // Snapshot carries no time series, so the trend graph stays empty.
  return {
    metrics,
    trend: [],
    totalCases,
    breakdown,
  };
}

/**
 * Normalise the optional `tasks` array on a digest row (or the top-level
 * `unassignedTasks`). Defensive in the same way the notes mapper is: an older
 * investigator build, or a device with Task Sharing off, simply sends nothing
 * and we return undefined so the UI hides the section instead of rendering an
 * empty content panel.
 */
function normalizeTasks(raw: any): SharedTask[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw
    .map((t: any) => ({
      title: String(t?.title || ""),
      // Omit rather than carry an empty string, so `n.notes &&` checks in the
      // UI stay honest.
      notes: t?.notes ? String(t.notes) : undefined,
      due: String(t?.due || ""),
      allDay: t?.allDay !== false,
      priority: String(t?.priority || "medium").toLowerCase(),
      completed: Boolean(t?.completed),
      completedAt: String(t?.completedAt || ""),
      attachments: Number(t?.attachments) || 0,
    }))
    .filter((t: SharedTask) => t.title);
  return out.length ? out : undefined;
}

/** Map a pushed case-status digest body into CaseStatus rows. */
export function deriveCasesFromDigest(body: any): CaseStatus[] {  const rows: any[] = Array.isArray(body?.rows) ? body.rows : [];
  return rows.map((r) => {
    const activity = r.activity && typeof r.activity === "object" ? r.activity : undefined;
    const latest = activity?.events?.[0];
    const lastActivityDate = String(
      activity?.lastActivity || r.lastActivity || ""
    ).slice(0, 10);
    const isArrest = /arrest/i.test(String(r.state || ""));
    // `notes` is absent unless the investigator opted into notes sharing.
    // Normalize defensively: an older investigator build, or a row that
    // predates the opt-in, simply yields undefined and the UI hides the
    // section rather than rendering an empty content panel.
    const notes: CaseNote[] | undefined = Array.isArray(r.notes)
      ? r.notes
          .map((n: any) => ({
            date: String(n?.date || ""),
            text: String(n?.text || ""),
            truncated: Boolean(n?.truncated),
            edited: Boolean(n?.edited),
            attachments: Number(n?.attachments) || 0,
          }))
          .filter((n: CaseNote) => n.text)
      : undefined;
    const tasks = normalizeTasks(r.tasks);
    return {
      caseNumber: String(r.caseNumber || "—"),
      detective: String(r.assignee || "—"),
      state: toCaseState(r.state),
      caseType: String(r.risk || "—"),
      description: String(r.label || ""),
      openedDate: lastActivityDate,
      ageDays: 0,
      lastActivity: latest ? String(latest.action) : String(r.state || "Updated"),
      lastActivityKind: isArrest ? "Arrest" : "New Case",
      lastActivityDate,
      activity,
      ...(notes && notes.length ? { notes } : {}),
      ...(tasks ? { tasks } : {}),
    };
  });
}

/**
 * Map a pushed opsPlan delivery into the Dashboard's OpsPlan shape.
 *
 * The investigator sends a manifest ({ title, caseNumber, risk, date,
 * location }) plus a one-page PDF body. The supervisor's review status lives
 * on the delivery itself: status "approved" → Signed, "returned" → Returned,
 * everything else → Pending. The signature / return decision (if any) is
 * carried in delivery.decision.
 */
export function deriveOpsPlanFromDelivery(delivery: any): OpsPlan {
  const m = delivery?.manifest || {};
  const status: OpsPlan["status"] =
    delivery?.status === "approved"
      ? "Signed"
      : delivery?.status === "returned"
      ? "Returned"
      : "Pending";

  const summaryBits = [
    m.caseNumber ? `Case ${m.caseNumber}` : null,
    m.date || null,
    m.location || null,
  ].filter(Boolean);

  const plan: OpsPlan = {
    id: String(delivery?.id || m.caseNumber || "OPS"),
    title: String(m.title || "Operations Plan"),
    detective: String(delivery?.from || "Investigator"),
    submittedDate: String(delivery?.sentAt || new Date().toISOString()),
    risk: toRiskLevel(m.risk),
    status,
    summary: summaryBits.join(" · ") || "One-page OPS plan submitted for approval.",
  };

  const dec = delivery?.decision;
  if (dec) {
    plan.signedBy = dec.by;
    plan.signedAt = dec.at;
    plan.comments = dec.comments;
  }
  // Carry the attached one-page PDF through so the review modal can open it.
  if (delivery?.body?.pdfBase64) {
    plan.fileName = delivery.body.fileName || "operations-plan.pdf";
    plan.pdfBase64 = delivery.body.pdfBase64;
  }
  return plan;
}

/**
 * Aggregate a pushed case-status digest into per-investigator workload rows.
 * Cases are grouped by assignee; open/ongoing/aging counts are derived from
 * each row's state and last-activity date. The snapshot carries no creation
 * dates, so "new this month" is reported as 0.
 */
export function deriveWorkloadFromDigest(body: any): InvestigatorWorkload[] {
  const rows: any[] = Array.isArray(body?.rows) ? body.rows : [];
  type Agg = { total: number; open: number; ongoing: number; aging: number };
  const byInv = new Map<string, Agg>();

  rows.forEach((r) => {
    const name = String(r.assignee || "Investigator").trim() || "Investigator";
    const g = byInv.get(name) || { total: 0, open: 0, ongoing: 0, aging: 0 };
    const state = toCaseState(r.state);
    g.total += 1;
    if (state !== "Closed" && state !== "Transferred") g.open += 1;
    if (state === "Ongoing") g.ongoing += 1;
    const t = Date.parse(String(r.lastActivity || ""));
    if (!Number.isNaN(t) && (Date.now() - t) / 86_400_000 > 60) g.aging += 1;
    byInv.set(name, g);
  });

  return [...byInv.entries()]
    .map(([name, g]) => ({
      id: "inv-" + name.replace(/\s+/g, "-").toLowerCase(),
      name,
      initials: initials(name),
      total: g.total,
      open: g.open,
      ongoing: g.ongoing,
      aging: g.aging,
      newMtd: 0,
      band: (g.total >= 12 ? "High" : g.total >= 5 ? "Balanced" : "Light") as
        | "High"
        | "Balanced"
        | "Light",
    }))
    .sort((a, b) => b.total - a.total);
}

/**
 * Synthesize the Unit Overview trend (Cases Opened / Closed / Arrests) from
 * the per-case data the digest now carries. The pushed *stats* snapshot has no
 * time series, but the *case-status* digest does (real createdAt via the
 * "Case opened" activity event, plus closed/transferred + arrest dates).
 *
 * The `range` controls the window + bucket granularity:
 *   - "month"   → weekly buckets within the current calendar month
 *   - "quarter" → weekly buckets across the last ~13 weeks
 *   - "year"    → monthly buckets across the last 12 months
 */
export type TrendRange = "month" | "quarter" | "year";

function _startOfWeek(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - x.getDay()); // Sunday start
  return x;
}

export function deriveTrendFromCases(
  cases: CaseStatus[],
  range: TrendRange = "month"
): TrendPoint[] {
  const now = new Date();
  let windowStart: Date;
  let granularity: "week" | "month";
  if (range === "year") {
    windowStart = new Date(now.getFullYear(), now.getMonth() - 11, 1);
    granularity = "month";
  } else if (range === "quarter") {
    windowStart = new Date(now);
    windowStart.setDate(now.getDate() - 91);
    granularity = "week";
  } else {
    windowStart = new Date(now.getFullYear(), now.getMonth(), 1);
    granularity = "week";
  }

  // Collect (date, series) contributions from each case.
  const pts: { date: string; series: "casesOpened" | "casesClosed" | "arrests" }[] = [];
  cases.forEach((c) => {
    const openedEv = c.activity?.events?.find((e) => /case opened/i.test(e.action));
    pts.push({ date: openedEv?.date || c.openedDate, series: "casesOpened" });
    if (c.state === "Closed" || c.state === "Transferred")
      pts.push({ date: c.lastActivityDate, series: "casesClosed" });
    if (c.lastActivityKind === "Arrest")
      pts.push({ date: c.lastActivityDate, series: "arrests" });
  });

  type Bucket = {
    label: string;
    sortKey: string;
    casesOpened: number;
    casesClosed: number;
    arrests: number;
  };
  const buckets = new Map<string, Bucket>();
  pts.forEach(({ date, series }) => {
    const d = new Date(date);
    if (isNaN(+d) || d < windowStart) return;
    let key: string;
    let label: string;
    if (granularity === "month") {
      key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      label = new Date(d.getFullYear(), d.getMonth(), 1).toLocaleDateString(undefined, {
        month: "short",
      });
    } else {
      const ws = _startOfWeek(d);
      key = ws.toISOString().slice(0, 10);
      label = ws.toLocaleDateString(undefined, { month: "short", day: "numeric" });
    }
    let b = buckets.get(key);
    if (!b) {
      b = { label, sortKey: key, casesOpened: 0, casesClosed: 0, arrests: 0 };
      buckets.set(key, b);
    }
    b[series]++;
  });

  return [...buckets.values()]
    .sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    .map(({ label, casesOpened, casesClosed, arrests }) => ({
      label,
      casesOpened,
      casesClosed,
      arrests,
    }));
}

// ---------------------------------------------------------------------------
// Unit-wide metric values (for the configurable stat cards + Quick Stats).
//
// Each investigator's stats push carries (a) the small `headline`/`byStatus`
// summary it always sent, and (b) — once the investigator app is updated — a
// full `metrics` map { catalogKey -> number } mirroring their own dashboard.
// The supervisor sums the LATEST snapshot per investigator into unit totals so
// the cards reflect the whole unit, not one device. Metrics that predate the
// push extension are backfilled from the headline/byStatus so the cards still
// show real Open/Closed/New/Transferred/Inactive numbers today.
// ---------------------------------------------------------------------------

/** Pull a { key -> number } map out of ONE stats delivery body. */
export function extractMetricMap(body: any): Record<string, number> {
  const out: Record<string, number> = {};

  // (a) Full metrics map from an updated investigator push.
  const m = body?.metrics;
  if (m && typeof m === "object" && !Array.isArray(m)) {
    for (const [k, v] of Object.entries(m)) {
      const n = num(v);
      if (Number.isFinite(n)) out[k] = (out[k] || 0) + n;
    }
  }

  // (b) Backfill core case-flow metrics from the legacy headline/byStatus so
  //     the cards aren't blank on un-updated investigators.
  const headline: Array<{ label: string; value: unknown }> = Array.isArray(body?.headline)
    ? body.headline
    : [];
  const byStatus: Array<{ label: string; count: number }> = Array.isArray(body?.byStatus)
    ? body.byStatus
    : [];
  const hv = (re: RegExp): number | undefined => {
    const row = headlineVal(headline, re);
    return row ? num(row.value) : undefined;
  };
  const setIfAbsent = (key: string, val: number | undefined) => {
    if (val == null || !Number.isFinite(val)) return;
    if (out[key] == null) out[key] = val;
  };
  setIfAbsent("open_cases", hv(/^open|\bopen\b/i));
  setIfAbsent("cases_closed", hv(/clos/i));
  setIfAbsent("new_cases_assigned", hv(/new/i));

  // byStatus buckets → transferred / inactive
  let transferred = 0;
  let inactive = 0;
  byStatus.forEach((r) => {
    const s = String(r.label || "").toLowerCase();
    if (/transfer/.test(s)) transferred += num(r.count);
    if (/inactiv|hold|paus/.test(s)) inactive += num(r.count);
  });
  if (transferred) setIfAbsent("transferred_cases", transferred);
  if (inactive) setIfAbsent("inactive_cases", inactive);

  return out;
}

/**
 * Aggregate unit-wide metric values across every investigator's LATEST stats
 * delivery. `deliveries` is the raw inbox list; only dtype "stats" is used.
 */
export function aggregateMetricValues(deliveries: any[]): Record<string, number> {
  const total: Record<string, number> = {};
  for (const d of latestStatsPerSender(deliveries)) {
    const map = extractMetricMap(d.body);
    for (const [k, v] of Object.entries(map)) {
      total[k] = (total[k] || 0) + v;
    }
  }
  return total;
}

// ---------------------------------------------------------------------------
// Period-bucketed metric values.
//
// An updated investigator push carries `metricsByPeriod`:
//   { buckets: { allTime, month, quarter, year }, periods: { month:{label,…} } }
// Every bucket is summed independently across the unit, exactly like the
// all-time totals. Investigators still running a pre-period VIPER build send
// only the flat `metrics` map — their numbers land in all-time and they are
// reported in `staleSenders` so the UI can say *why* a period figure looks
// low rather than silently under-reporting.
// ---------------------------------------------------------------------------

/** Reduce the inbox to the most-recent stats delivery per sender device. */
function latestStatsPerSender(deliveries: any[]): any[] {
  const stats = (Array.isArray(deliveries) ? deliveries : [])
    .filter((d) => d && d.dtype === "stats" && d.body)
    .sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)));

  const latestPerSender = new Map<string, any>();
  for (const d of stats) {
    const sender = String(d.fromDeviceId || d.from || d.id);
    if (!latestPerSender.has(sender)) latestPerSender.set(sender, d);
  }
  return [...latestPerSender.values()];
}

/** Coerce one wire bucket into a clean { key -> number } map. */
function cleanBucket(raw: any): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const n = num(v);
    if (Number.isFinite(n)) out[k] = n;
  }
  return out;
}

export function aggregateMetricPeriods(deliveries: any[]): PeriodMetrics {
  const result = emptyPeriodMetrics();
  const senders = latestStatsPerSender(deliveries);
  const stale: string[] = [];
  let sawPeriods = false;

  for (const d of senders) {
    const bp = d.body?.metricsByPeriod;
    const buckets = bp?.buckets;

    // All-time always comes from the existing extractor so the legacy
    // headline/byStatus backfill keeps working for old senders.
    const allTime = extractMetricMap(d.body);
    for (const [k, v] of Object.entries(allTime)) {
      result.buckets.allTime[k] = (result.buckets.allTime[k] || 0) + v;
    }

    if (buckets && typeof buckets === "object") {
      sawPeriods = true;
      (["month", "quarter", "year"] as const).forEach((p) => {
        const b = cleanBucket(buckets[p]);
        for (const [k, v] of Object.entries(b)) {
          result.buckets[p][k] = (result.buckets[p][k] || 0) + v;
        }
      });
      // First sender with labels sets the wording for the whole unit; all
      // investigators compute the same calendar windows so they agree.
      const labels = bp?.periods;
      if (labels) {
        if (labels.month?.label) result.labels.month = String(labels.month.label);
        if (labels.quarter?.label) result.labels.quarter = String(labels.quarter.label);
        if (labels.year?.label) result.labels.year = String(labels.year.label);
      }
    } else {
      const who = String(d.from || d.fromDeviceId || "investigator");
      if (!stale.includes(who)) stale.push(who);
    }
  }

  result.hasPeriodData = sawPeriods;
  result.staleSenders = stale;
  return result;
}

// ---------------------------------------------------------------------------
// Upcoming tasks (unit-wide)
//
// Task Sharing is opt-in per investigator, so at any moment some devices send
// tasks and some do not. This aggregator takes the newest case-status digest
// PER SENDER — never just the single newest overall, which would show one
// investigator's calendar and silently hide everyone else's — and flattens
// both the per-case tasks and the standalone ones into a single sorted list.
// ---------------------------------------------------------------------------

/** Reduce the inbox to the most-recent caseStatus delivery per sender. */
function latestDigestPerSender(deliveries: any[]): any[] {
  const digests = (Array.isArray(deliveries) ? deliveries : [])
    .filter((d) => d && d.dtype === "caseStatus" && d.body)
    .sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)));

  const latest = new Map<string, any>();
  for (const d of digests) {
    // Key on the DISPLAY NAME, not the deviceId. A deviceId is per-install:
    // an investigator who reinstalls, or moves to a new machine, arrives as a
    // brand-new sender and their old digest never expires — so keying on it
    // would show that person's entire calendar twice, forever. Two people in
    // one unit sharing a display name is both rarer and immediately visible,
    // whereas a silently doubled task list reads as real duplicate work.
    // Fall back to the deviceId only when a push carries no name at all.
    const sender = String(d.from || d.fromDeviceId || d.id).trim().toLowerCase();
    if (!latest.has(sender)) latest.set(sender, d);
  }
  return [...latest.values()];
}

/**
 * Flatten every shared task across the unit into one list for the dashboard
 * panel.
 *
 * Ordering is deliberately not just "soonest first": an open task that is
 * already overdue outranks one due tomorrow, and completed items sink to the
 * bottom regardless of date. Undated tasks sort after dated ones — they are
 * real work, but they answer "what is outstanding", not "what is coming up".
 */
export function aggregateUpcomingTasks(deliveries: any[]): UpcomingTask[] {
  const out: UpcomingTask[] = [];

  for (const d of latestDigestPerSender(deliveries)) {
    // The sender's display name is the best attribution available; per-case
    // rows can override it with their own assignee.
    const sender = String(d.from || d.fromDeviceId || "Investigator");
    const rows: any[] = Array.isArray(d.body?.rows) ? d.body.rows : [];

    rows.forEach((r, ri) => {
      const tasks = normalizeTasks(r?.tasks);
      if (!tasks) return;
      const caseNumber = String(r.caseNumber || "") || null;
      const who = String(r.assignee || sender);
      tasks.forEach((t, ti) => {
        out.push({ ...t, id: `${d.id || sender}:${ri}:${ti}`, detective: who, caseNumber });
      });
    });

    const loose = normalizeTasks(d.body?.unassignedTasks);
    if (loose) {
      loose.forEach((t, ti) => {
        out.push({ ...t, id: `${d.id || sender}:u:${ti}`, detective: sender, caseNumber: null });
      });
    }
  }

  const now = Date.now();
  const rank = (t: UpcomingTask) => {
    if (t.completed) return 3;
    if (!t.due) return 2;
    return Date.parse(t.due) < now ? 0 : 1; // overdue first, then upcoming
  };

  return out.sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    // Within "completed", newest-closed first; everywhere else, soonest first.
    if (ra === 3) return String(b.completedAt).localeCompare(String(a.completedAt));
    if (ra === 2) return a.title.localeCompare(b.title);
    return String(a.due).localeCompare(String(b.due));
  });
}
