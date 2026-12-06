// ---------------------------------------------------------------------------
// Kit Compliance section — one resolved view of every sexual assault kit the
// investigators share. The Kit Compliance page, the PDF section and the HTML
// section all render from this object, so the three cannot disagree.
//
// Ordering is overdue first, then due soon, then everything else; within each
// group the nearest due date comes first. Destroyed kits sort last.
// ---------------------------------------------------------------------------

import type { CaseKit, KitDeadlineState } from "../types";
import {
  isOpenDeadline,
  kitFlags,
  kitStats,
  liveDeadlineState,
  localYmd,
  nextOpenDeadline,
} from "../data/derive";

export type KitSummary = ReturnType<typeof kitStats>;

/** One open (not met, not closed, not information-only) deadline. */
export interface KitOpenRow {
  caseNumber: string;
  kitRef: string;
  investigator: string;
  lab: string;
  deadline: string;
  due: string;
  state: KitDeadlineState;
}

/** One kit, as a single list row. */
export interface KitListRow {
  caseNumber: string;
  caseState: string;
  kitRef: string;
  investigator: string;
  lab: string;
  status: string;
  location: string;
  received: string;
  submitted: string;
  results: string;
  next: string;
  nextDue: string;
  nextState: KitDeadlineState | null;
  lastNotified: string;
  notifications: number;
  /** Day of the investigator push this row came from (YYYY-MM-DD) or "—". */
  pushedAt: string;
  overdue: boolean;
  dueSoon: boolean;
  awaiting: boolean;
  destroyed: boolean;
}

export interface KitSection {
  today: string;
  summary: KitSummary;
  open: KitOpenRow[];
  all: KitListRow[];
}

const STATE_RANK: Record<KitDeadlineState, number> = {
  overdue: 0,
  dueSoon: 1,
  ok: 2,
  met: 3,
  closed: 3,
};

/** Plain-text wording for a deadline state (PDF, HTML and the page share it). */
export const KIT_STATE_TEXT: Record<KitDeadlineState, string> = {
  ok: "On track",
  dueSoon: "Due soon",
  overdue: "Overdue",
  met: "Met",
  closed: "Closed",
};

function dash(v: string | undefined | null): string {
  return v && String(v).trim() ? String(v) : "—";
}

function pushedYmd(iso: string | undefined): string {
  const t = iso ? new Date(iso) : null;
  return t && !Number.isNaN(t.getTime()) ? localYmd(t) : "—";
}

function byDue(a: { due: string }, b: { due: string }): number {
  return a.due < b.due ? -1 : a.due > b.due ? 1 : 0;
}

/** Build the Kit Compliance section for `kits` as they stand on `now`. */
export function buildKitSection(kits: CaseKit[], now: Date = new Date()): KitSection {
  const today = localYmd(now);

  const open: (KitOpenRow & { _rank: number })[] = [];
  for (const k of kits) {
    for (const d of k.deadlines.filter(isOpenDeadline)) {
      const state = liveDeadlineState(d, today);
      open.push({
        caseNumber: k.caseNumber,
        kitRef: k.kitRef,
        investigator: dash(k.investigator),
        lab: dash(k.lab),
        deadline: d.label || d.rule,
        due: d.due,
        state,
        _rank: STATE_RANK[state],
      });
    }
  }
  open.sort((a, b) => a._rank - b._rank || byDue(a, b) || a.caseNumber.localeCompare(b.caseNumber));

  const all: (KitListRow & { _group: number; _due: string })[] = kits.map((k) => {
    const f = kitFlags(k, now);
    const next = nextOpenDeadline(k);
    const nextState = next ? liveDeadlineState(next, today) : null;
    const notified = k.lastNotified
      ? `${dash(k.lastNotified.date)}${k.lastNotified.method ? ` by ${k.lastNotified.method}` : ""}`
      : "—";
    // Group: destroyed last; then overdue; then due soon; then the rest.
    const group = f.destroyed ? 3 : f.overdue ? 0 : f.dueSoon ? 1 : 2;
    return {
      caseNumber: k.caseNumber,
      caseState: k.caseState,
      kitRef: k.kitRef,
      investigator: dash(k.investigator),
      lab: dash(k.lab),
      status: dash(k.status),
      location: dash(k.location),
      received: dash(k.dates.agencyReceived),
      submitted: dash(k.dates.labSubmitted),
      results: dash(k.dates.resultsReceived),
      next: next ? next.label || next.rule : "—",
      nextDue: next ? next.due : "—",
      nextState,
      lastNotified: notified,
      notifications: k.notificationCount,
      pushedAt: pushedYmd(k.pushedAt),
      overdue: f.overdue,
      dueSoon: f.dueSoon,
      awaiting: f.awaiting,
      destroyed: f.destroyed,
      _group: group,
      _due: next ? next.due : "9999-12-31",
    };
  });
  all.sort(
    (a, b) =>
      a._group - b._group ||
      (a._due < b._due ? -1 : a._due > b._due ? 1 : 0) ||
      a.caseNumber.localeCompare(b.caseNumber)
  );

  return {
    today,
    summary: kitStats(kits, now),
    open: open.map(({ _rank, ...row }) => row),
    all: all.map(({ _group, _due, ...row }) => row),
  };
}
