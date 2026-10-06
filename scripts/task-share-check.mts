/**
 * Task Sharing contract check — investigator producer vs supervisor consumer.
 *
 * The two sides of this feature live in different repos and never import each
 * other, so the only thing holding them together is the wire shape. This
 * script loads the REAL investigator module (VIPER's supervisor-link-ui.js)
 * against a stubbed localStorage, builds a real digest, and feeds it through
 * the REAL supervisor transforms. A field renamed on one side fails here
 * rather than silently showing an empty panel on a supervisor's desk.
 *
 *   npx tsx scripts/task-share-check.mts
 */
import { readFileSync } from "node:fs";
import { deriveCasesFromDigest, aggregateUpcomingTasks } from "../src/data/derive";

const UI_PATH =
  "C:/Users/JUSTI/Workspace/VIPER/modules/supervisor-link/supervisor-link-ui.js";

let pass = 0;
const fail: string[] = [];
function ok(label: string, cond: boolean, detail = "") {
  if (cond) { pass++; console.log(`  ok   ${label}`); }
  else { fail.push(label + (detail ? ` — ${detail}` : "")); console.log(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`); }
}

const DAY = 86400000;
const iso = (ms: number) => new Date(ms).toISOString();
const ymd = (ms: number) => iso(ms).slice(0, 10);
const now = Date.now();

/** Load the investigator IIFE with just enough browser to run. */
function loadInvestigator(store: Record<string, string>) {
  const localStorage = {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
  };
  const noop = () => {};
  // The module boots its ICAC assignment receiver on load, which touches
  // window/document event APIs and (in a real app) electronAPI. Stub the
  // listeners and leave electronAPI undefined so the receiver bails out
  // harmlessly — we only exercise the pure payload builders here.
  const win: any = {
    addEventListener: noop, removeEventListener: noop,
    setTimeout, clearTimeout, setInterval, clearInterval,
    location: { href: "" },
  };
  const doc: any = {
    addEventListener: noop, removeEventListener: noop,
    readyState: "complete",
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({
      setAttribute: noop, appendChild: noop, addEventListener: noop,
      style: {}, classList: { add: noop, remove: noop, toggle: noop },
    }),
    body: { appendChild: noop, removeChild: noop, style: {} },
  };
  const src = readFileSync(UI_PATH, "utf8");
  // The IIFE's free references resolve to these parameters.
  new Function("window", "localStorage", "document", src)(win, localStorage, doc);
  if (!win.SupervisorLink) throw new Error("SupervisorLink was not exported");
  return win.SupervisorLink;
}

const baseStore = () => ({
  viper_customer_name: "Det. Rivera",
  viperCases: JSON.stringify([
    { id: 1, caseNumber: "25-0001", synopsis: "Test case", status: "active", priority: 3,
      createdAt: iso(now - 40 * DAY), createdBy: "Det. Rivera" },
  ]),
  viperTasks: JSON.stringify([
    // case-linked, open, timed
    { id: 1, title: "Interview witness", caseId: "25-0001", date: ymd(now + 3 * DAY),
      time: "09:30", priority: "high", notes: "At the station", completed: false },
    // case-linked, open, all-day (no time)
    { id: 2, title: "Submit lab request", caseId: "25-0001", date: ymd(now + 10 * DAY),
      time: "", priority: "medium", completed: false },
    // standalone reminder — the "Court" case
    { id: 3, title: "Court — Dept 3", caseId: null, date: ymd(now + 1 * DAY),
      time: "08:00", priority: "high", completed: false },
    // caseId pointing at a case this device no longer has → unassigned
    { id: 4, title: "Orphan follow-up", caseId: "99-9999", date: ymd(now + 5 * DAY),
      time: "", priority: "low", completed: false },
    // completed recently → rides
    { id: 5, title: "Serve warrant", caseId: "25-0001", date: ymd(now - 6 * DAY),
      time: "", priority: "medium", completed: true, completedAt: iso(now - 5 * DAY) },
    // completed long ago → dropped
    { id: 6, title: "Ancient chore", caseId: "25-0001", date: ymd(now - 200 * DAY),
      time: "", priority: "low", completed: true, completedAt: iso(now - 190 * DAY) },
    // no title → dropped
    { id: 7, title: "   ", caseId: "25-0001", date: ymd(now + 2 * DAY), completed: false },
    // attachment: filename must NOT travel
    { id: 8, title: "Review subpoena", caseId: null, date: "", time: "",
      priority: "medium", completed: false, hasFile: true, fileName: "SMITH_John_subpoena.pdf" },
    // untimed and due TODAY — the investigator app does not call this overdue
    // until the day is gone (isOverdue() in index.html), so the supervisor
    // must not either. Guards the "day early" class of bug from 5.3.3.
    { id: 9, title: "File supplement", caseId: null, date: ymd(now),
      time: "", priority: "medium", completed: false },
    // time entered as UTC — must be anchored as UTC, not read as local
    { id: 10, title: "Extradition call", caseId: null, date: ymd(now + 4 * DAY),
      time: "14:00", timeUTC: true, priority: "medium", completed: false },
  ]),
});

console.log("\nTask Sharing contract check\n");

// ── 1. Toggle OFF produces a pre-feature payload ────────────────────────────
console.log("toggle OFF");
{
  const SL = loadInvestigator(baseStore());
  const digest = SL.buildCaseDigest();
  const row = digest.body.rows[0];
  ok("no `tasks` key on any row", !("tasks" in row));
  ok("no `unassignedTasks` on the body", !("unassignedTasks" in digest.body));
  ok("manifest.tasksShared is false", digest.manifest.tasksShared === false);
  ok("manifest.taskCount is 0", digest.manifest.taskCount === 0);
}

// ── 2. Toggle ON — producer side ────────────────────────────────────────────
console.log("\ntoggle ON — investigator payload");
const store = { ...baseStore(), viperSupervisorShareTasks: "true" };
const SL = loadInvestigator(store);
const digest = SL.buildCaseDigest();
const row = digest.body.rows[0];
const caseTasks = row.tasks || [];
const loose = digest.body.unassignedTasks || [];
{
  ok("case tasks attached to the right row", caseTasks.length === 3,
    `got ${caseTasks.length} (expected Interview, Lab, Serve warrant)`);
  ok("standalone + orphan tasks go to unassignedTasks", loose.length === 5,
    `got ${loose.length} (expected Court, Orphan, Subpoena, Supplement, Extradition)`);
  ok("task completed 190 days ago is dropped",
    !JSON.stringify(digest.body).includes("Ancient chore"));
  ok("blank-title task is dropped",
    caseTasks.every((t: any) => t.title.trim().length > 0));
  ok("task completed 5 days ago rides along",
    caseTasks.some((t: any) => t.title === "Serve warrant" && t.completed));
  ok("manifest.taskCount matches the payload",
    digest.manifest.taskCount === caseTasks.length + loose.length,
    `manifest=${digest.manifest.taskCount} actual=${caseTasks.length + loose.length}`);

  // Boundary: the attachment file name must never leave the device.
  const wire = JSON.stringify(digest.body);
  ok("attachment FILE NAME is not on the wire", !wire.includes("SMITH_John_subpoena"));
  ok("attachment is reported as a count",
    loose.some((t: any) => t.title === "Review subpoena" && t.attachments === 1));

  // Open tasks sort ahead of completed ones.
  ok("open tasks sort before completed", !caseTasks[0].completed && caseTasks[2].completed);

  // all-day detection
  const interview = caseTasks.find((t: any) => t.title === "Interview witness");
  const lab = caseTasks.find((t: any) => t.title === "Submit lab request");
  ok("timed task is not flagged all-day", interview && interview.allDay === false);
  ok("untimed task is flagged all-day", lab && lab.allDay === true);
  ok("due is a parseable instant", interview && !isNaN(Date.parse(interview.due)));
  ok("undated task carries due:''",
    loose.some((t: any) => t.title === "Review subpoena" && t.due === ""));
  ok("task notes survive", interview && interview.notes === "At the station");

  // ── due-date semantics must match VIPER's isOverdue()/_taskDateLocal() ──
  // These three are the whole reason the encoder builds dates from parts
  // instead of parsing the 'YYYY-MM-DD' string.
  const supp = loose.find((t: any) => t.title === "File supplement");
  const extradition = loose.find((t: any) => t.title === "Extradition call");

  // An untimed task keeps its LOCAL calendar date. Parsing the raw string
  // would land on UTC midnight and read as the previous day west of UTC.
  const suppLocal = new Date(Date.parse(supp.due));
  const today = new Date();
  ok("untimed due date stays on the investigator's local day",
    suppLocal.getFullYear() === today.getFullYear()
    && suppLocal.getMonth() === today.getMonth()
    && suppLocal.getDate() === today.getDate(),
    `due=${supp.due}`);

  // "Sometime today" is not late until today is over.
  ok("untimed task due today is NOT yet overdue",
    Date.parse(supp.due) > Date.now(), `due=${supp.due}`);

  // 14:00 UTC is an instant, not a local wall-clock time.
  ok("timeUTC task is anchored as UTC",
    new Date(Date.parse(extradition.due)).getUTCHours() === 14,
    `due=${extradition.due}`);
}

// ── 3. Consumer side — supervisor transforms ────────────────────────────────
console.log("\nsupervisor side — derive + aggregate");
{
  const cases = deriveCasesFromDigest(digest.body);
  ok("case row carries tasks after derive", (cases[0].tasks || []).length === 3);
  ok("derive preserves the completed flag",
    (cases[0].tasks || []).some((t) => t.completed && t.title === "Serve warrant"));

  const delivery = {
    id: "d1", dtype: "caseStatus", from: "Det. Rivera", fromDeviceId: "DEV-1",
    sentAt: iso(now), body: digest.body,
  };
  const upcoming = aggregateUpcomingTasks([delivery]);
  ok("aggregate flattens every shared task", upcoming.length === 8,
    `got ${upcoming.length}`);
  ok("standalone tasks have caseNumber null",
    upcoming.some((t) => t.title === "Court — Dept 3" && t.caseNumber === null));
  ok("case-linked tasks keep their case number",
    upcoming.some((t) => t.title === "Interview witness" && t.caseNumber === "25-0001"));
  ok("every task is attributed to an investigator",
    upcoming.every((t) => !!t.detective));
  ok("ids are unique", new Set(upcoming.map((t) => t.id)).size === upcoming.length);
  ok("completed tasks sink to the bottom",
    upcoming[upcoming.length - 1].completed === true);
  ok("soonest open task sorts first",
    upcoming[0].title === "File supplement",
    `got "${upcoming[0].title}"`);
  // Nothing in the fixture is past due, so nothing should be flagged overdue.
  ok("no fixture task is misread as overdue",
    !upcoming.some((t) => !t.completed && t.due && Date.parse(t.due) < Date.now()),
    upcoming.filter((t) => !t.completed && t.due && Date.parse(t.due) < Date.now())
      .map((t) => t.title).join(", "));

  // Multi-sender: only the newest digest per device should count.
  const older = { ...delivery, id: "d0", sentAt: iso(now - DAY) };
  const other = { ...delivery, id: "d2", fromDeviceId: "DEV-2", from: "Det. Chen" };
  const multi = aggregateUpcomingTasks([delivery, older, other]);
  ok("superseded digest from the same device is ignored", multi.length === 16,
    `got ${multi.length} (expected 8 per device x 2 devices)`);
  ok("second investigator is represented",
    multi.some((t) => t.detective === "Det. Chen"));
}

// ── 4. Degradation — a sender with no task support at all ───────────────────
console.log("\nlegacy sender");
{
  const legacy = { rows: [{ caseNumber: "24-1000", state: "Active", assignee: "Det. Old" }] };
  const cases = deriveCasesFromDigest(legacy);
  ok("row without tasks yields undefined, not []", cases[0].tasks === undefined);
  ok("aggregate over a legacy digest is empty",
    aggregateUpcomingTasks([{ id: "x", dtype: "caseStatus", sentAt: iso(now), body: legacy }]).length === 0);
}

console.log(`\n${pass} passed, ${fail.length} failed`);
if (fail.length) { fail.forEach((f) => console.log("  - " + f)); process.exit(1); }
