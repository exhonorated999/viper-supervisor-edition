// Sample-data seeder — pushes a realistic investigator payload into a RUNNING
// LAN node so the dev dashboard has something to render.
//
// This is a DEMO/DEV tool, not a test. It deliberately takes the real path:
// it connects over the actual v2 mutual-auth handshake as an investigator and
// calls `action:push`, exactly as VIPER's supervisor-link module does. Nothing
// is written to the supervisor's cache behind its back, so what you see on the
// dashboard is what the wire actually carries.
//
// The bodies below are already in POST-REDACTION shape — i.e. what
// buildCaseDigest()/buildCaseNotes() in VIPER emit after stripping. Notes carry
// plain text only; there are no attachment filenames and no assignedTo names,
// because those never leave the investigator device.
//
// Prereq: the dev LAN node must be running (`npm run lan`, port 7071).
//
// Run:  npx tsx scripts\seed-sample-push.mts
//       npx tsx scripts\seed-sample-push.mts --no-notes   (opt-in OFF payload)
//       npx tsx scripts\seed-sample-push.mts --no-tasks   (task opt-in OFF)
// ---------------------------------------------------------------------------
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import {
  generateKeyPair, jwkThumbprint, deviceIdFromJwk, signUtf8, verifyUtf8,
  deriveSessionKey, encryptJSON, decryptJSON, nodeProofString, deviceProofString,
} from "../lan-node/crypto.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.LAN_PORT || 7071);
const URL = `ws://127.0.0.1:${PORT}`;
const WITH_NOTES = !process.argv.includes("--no-notes");
const WITH_TASKS = !process.argv.includes("--no-tasks");

const IDENT = { name: "Det. Justin Moyer", badge: "771", unit: "Investigations" };

// --- minimal v2 client (same handshake as scripts/icac-assign-check.mts) ----
class Client {
  ws!: WebSocket;
  key: Buffer | null = null;
  seq = 0;
  pending = new Map<number, { resolve: (v: any) => void; reject: (e: any) => void }>();
  constructor(public role: string, public ident: { name: string; badge: string; unit: string }) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const dev = generateKeyPair();
      const deviceId = deviceIdFromJwk(dev.publicJwk, "DEV");
      this.ws = new WebSocket(URL, { maxPayload: 64 * 1024 * 1024 });
      this.ws.on("message", (raw: Buffer) => {
        let msg: any; try { msg = JSON.parse(raw.toString()); } catch { return; }
        if (msg.t === "hello") {
          const nodeEphThumb = jwkThumbprint(msg.nodeEphJwk);
          if (!verifyUtf8(msg.nodePubJwk, nodeProofString(msg.challenge, nodeEphThumb), msg.nodeSig)) {
            return reject(new Error("NODE_PROOF_FAILED"));
          }
          const eph = generateKeyPair();
          const proof = deviceProofString(
            msg.challenge, nodeEphThumb, jwkThumbprint(eph.publicJwk), deviceId, this.role
          );
          this.key = deriveSessionKey(eph.privateJwk, msg.nodeEphJwk, msg.challenge);
          this.ws.send(JSON.stringify({
            t: "auth", v: 2, role: this.role, deviceId,
            devicePubJwk: dev.publicJwk, clientEphJwk: eph.publicJwk,
            sig: signUtf8(dev.privateJwk, proof),
            enc: encryptJSON(this.key, { ...this.ident, nonce: msg.challenge }),
          }));
          return;
        }
        if (msg.t === "auth-ok") { resolve(); return; }
        if (msg.t === "auth-fail") { reject(new Error("AUTH_FAIL:" + msg.reason)); return; }
        if (!this.key) return;
        if (msg.t === "rpc-res") {
          const res = decryptJSON<any>(this.key, msg.iv, msg.data);
          const p = this.pending.get(res.id); if (!p) return;
          this.pending.delete(res.id);
          res.ok ? p.resolve(res.result) : p.reject(new Error(res.error || "RPC_ERROR"));
        }
      });
      this.ws.on("error", reject);
    });
  }
  rpc<T = any>(kind: string, payload?: any): Promise<T> {
    const id = ++this.seq;
    const env = encryptJSON(this.key!, { id, kind, payload });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ t: "rpc", ...env }));
    });
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

// --- helpers ---------------------------------------------------------------
const DAY = 86400000;
const iso = (daysAgo: number, hh = 10, mm = 0) => {
  const d = new Date(Date.now() - daysAgo * DAY);
  d.setHours(hh, mm, 0, 0);
  return d.toISOString();
};

type Ev = { date: string; lane: string; category: string; action: string; significance: string };

/** Build totals + a 12-week cadence from the events, the way VIPER does. */
function rollup(events: Ev[]) {
  events.sort((a, b) => b.date.localeCompare(a.date));
  const cadence: Record<string, number> = {};
  for (const e of events) {
    const d = new Date(e.date);
    const onejan = new Date(d.getFullYear(), 0, 1);
    const week = Math.ceil((((+d - +onejan) / DAY) + onejan.getDay() + 1) / 7);
    const key = `${d.getFullYear()}-W${String(week).padStart(2, "0")}`;
    cadence[key] = (cadence[key] || 0) + 1;
  }
  return {
    lastActivity: events[0] ? events[0].date.slice(0, 10) : "",
    totals: {
      total: events.length,
      warrants: events.filter((x) => x.category === "warrant").length,
      warrantsServed: events.filter((x) => x.category === "warrant" && /served/.test(x.action)).length,
      evidence: events.filter((x) => x.category === "digital").length,
      reports: events.filter((x) => x.category === "rms").length,
      fieldwork: events.filter((x) => x.category === "fieldwork" || x.category === "surveillance").length,
    },
    cadence: Object.entries(cadence).sort((a, b) => a[0].localeCompare(b[0])).slice(-12)
      .map(([week, count]) => ({ week, count })),
    events: events.slice(0, 50),
  };
}

const note = (daysAgo: number, text: string, extra: Partial<{ edited: boolean; attachments: number; truncated: boolean }> = {}) => ({
  date: iso(daysAgo, 9 + (daysAgo % 8), (daysAgo * 7) % 60),
  text,
  truncated: extra.truncated ?? false,
  edited: extra.edited ?? false,
  attachments: extra.attachments ?? 0,
});

/**
 * Sample task in POST-REDACTION shape — i.e. what collectSharedTasks() in
 * VIPER emits. `daysOut` is negative for something already past due, which is
 * the state the dashboard most needs to surface. `hour` omitted means the
 * investigator never entered a time, so it rides as an all-day item.
 */
const task = (
  daysOut: number,
  title: string,
  extra: Partial<{ hour: number; min: number; notes: string; priority: string; completed: boolean; attachments: number }> = {}
) => {
  const allDay = extra.hour === undefined;
  // All-day items are stamped end-of-day, matching what collectSharedTasks()
  // emits: "sometime that day" is not late until the day is gone.
  const due = allDay ? iso(-daysOut, 23, 59) : iso(-daysOut, extra.hour, extra.min ?? 0);
  return {
    title,
    notes: extra.notes,
    due,
    allDay,
    priority: extra.priority ?? "medium",
    completed: extra.completed ?? false,
    completedAt: extra.completed ? due : "",
    attachments: extra.attachments ?? 0,
  };
};

// --- the sample cases ------------------------------------------------------
// Written to look like real detective shorthand so the Case Notes panel is
// judged on how it reads, not on lorem ipsum.
function buildCases() {
  const cases: any[] = [];

  // 1. Busy burglary series — heavy activity, several notes, one truncated.
  {
    const ev: Ev[] = [
      { date: iso(94, 8), lane: "incident", category: "rms", action: "Case opened", significance: "major" },
      { date: iso(93), lane: "incident", category: "rms", action: "Incident report filed", significance: "supporting" },
      { date: iso(88), lane: "investigation", category: "fieldwork", action: "Area canvass conducted", significance: "supporting" },
      { date: iso(81), lane: "investigation", category: "warrant", action: "Search warrant signed", significance: "major" },
      { date: iso(80), lane: "investigation", category: "warrant", action: "Search warrant served", significance: "major" },
      { date: iso(79), lane: "forensics", category: "digital", action: "Digital evidence logged", significance: "supporting" },
      { date: iso(74), lane: "forensics", category: "digital", action: "Device examination completed", significance: "major" },
      { date: iso(66), lane: "investigation", category: "warrant", action: "Records warrant signed", significance: "supporting" },
      { date: iso(65), lane: "investigation", category: "warrant", action: "Records warrant served", significance: "supporting" },
      { date: iso(52), lane: "investigation", category: "surveillance", action: "Surveillance conducted", significance: "supporting" },
      { date: iso(44), lane: "incident", category: "rms", action: "Supplemental report filed", significance: "supporting" },
      { date: iso(31), lane: "investigation", category: "fieldwork", action: "Consent search (vehicle) — granted", significance: "major" },
      { date: iso(18), lane: "forensics", category: "digital", action: "Digital evidence logged", significance: "supporting" },
      { date: iso(9), lane: "investigation", category: "custom", action: "Activity logged", significance: "supporting" },
      { date: iso(3), lane: "incident", category: "rms", action: "Supplemental report filed", significance: "supporting" },
    ];
    cases.push({
      caseNumber: "26-004417",
      label: "Residential burglary series — four entries, same MO, east side",
      state: "Active",
      risk: "High",
      lastActivity: iso(3).slice(0, 10),
      assignee: IDENT.name,
      activity: rollup(ev),
      tasks: [
        task(-2, "Subpoena full pawn transaction history", { hour: 9, priority: "high", notes: "Hit list only came back on the two tickets — need the whole window." }),
        task(1, "Crime analysis meeting — 90-day radius comparison", { hour: 13, min: 30 }),
        task(6, "Grand jury — testimony on the Hartley entry", { hour: 9, priority: "high" }),
        task(19, "Victim follow-up: jewelry ID from the seized property", {}),
        task(-5, "Second device returned to the lab for re-extraction", { completed: true, attachments: 1 }),
      ],
      notes: [
        note(3, "Fourth entry confirmed same MO — rear slider pried, jewelry and small electronics only, nothing large taken. Pattern now holds across all four.\nRequested crime analysis pull a 90-day radius comparison."),
        note(9, "Pawn records returned. Two tickets inside the window match description of the Hartley items. Ticket holder has a prior for receiving stolen property.\nFollow-up: subpoena the full transaction history, not just the hits.", { edited: true }),
        note(18, "Second device imaged. Extraction completed clean. Geofence data places the phone within two blocks of entries #2 and #3 on both dates.", { attachments: 3 }),
        note(31, "Vehicle consent search — driver cooperative, signed consent form. Located a pry bar and gloves in the trunk. Photographed and logged.\nDriver denied involvement, declined further interview without counsel. Terminated contact.", { attachments: 2 }),
        note(52, "Sat on the Oakdale address 0400-0800. No movement. Neighbor confirmed the subject has not been seen in roughly two weeks.\nSuspect may have relocated — will check utility records."),
        note(80, "Warrant served at 0615 without incident. Seized two laptops, one tablet, assorted jewelry pending victim ID.\nScene photos taken before anything was moved. Chain of custody started on-site per policy.", { attachments: 5, edited: true }),
        note(94, "Initial callout. Four separate complainants over eleven days, all within a six-block area. Entry method consistent on all four — rear slider pried at the latch.\nNo forced entry to interior doors. Nothing disturbed beyond the items taken, which suggests someone who knew what they were looking for and did not linger. Opening as a series rather than four standalone reports so the pattern stays visible in one file.\n\nInitial investigative priorities: (1) pawn and secondhand dealer records for the window, (2) any residential camera coverage on the alley approach, (3) cross-reference recent parolees with matching priors.\n\nNote for file: complainant in entry #2 is elderly and was home at the time. She is shaken. Victim advocate referral made."),
      ],
    });
  }

  // 2. Fraud case — moderate activity, two notes.
  {
    const ev: Ev[] = [
      { date: iso(61, 9), lane: "incident", category: "rms", action: "Case opened", significance: "major" },
      { date: iso(60), lane: "incident", category: "rms", action: "Incident report filed", significance: "supporting" },
      { date: iso(47), lane: "investigation", category: "warrant", action: "Records warrant signed", significance: "major" },
      { date: iso(46), lane: "investigation", category: "warrant", action: "Records warrant served", significance: "major" },
      { date: iso(33), lane: "forensics", category: "digital", action: "Digital evidence logged", significance: "supporting" },
      { date: iso(21), lane: "incident", category: "rms", action: "Supplemental report filed", significance: "supporting" },
      { date: iso(12), lane: "investigation", category: "custom", action: "Activity logged", significance: "supporting" },
    ];
    cases.push({
      caseNumber: "26-004882",
      label: "Elder financial exploitation — POA misuse, ongoing losses",
      state: "Active",
      risk: "High",
      lastActivity: iso(12).slice(0, 10),
      assignee: IDENT.name,
      activity: rollup(ev),
      tasks: [
        task(0, "Forensic accountant consult", { hour: 14, priority: "high", notes: "Bring the certified transfer schedule and the POA." }),
        task(4, "Obtain original POA document from family attorney", { priority: "high" }),
        task(27, "Case review with the DA — charging decision", { hour: 10 }),
      ],
      notes: [
        note(12, "Bank returned the certified records. Thirty-one transfers over fourteen months, total just under $84,000. Transfers stop the week the family filed the complaint, which is telling.\nScheduling a forensic accountant consult before charging."),
        note(46, "Served the records warrant on the credit union. Compliance officer cooperative, estimated 10 business days for certified copies.\nReminder: the POA document itself is the crux here — need the original, not the scan.", { attachments: 1 }),
      ],
    });
  }

  // 3. Assault — closed, one note, shows a closed case still carries notes.
  {
    const ev: Ev[] = [
      { date: iso(140, 8), lane: "incident", category: "rms", action: "Case opened", significance: "major" },
      { date: iso(139), lane: "incident", category: "rms", action: "Incident report filed", significance: "supporting" },
      { date: iso(131), lane: "investigation", category: "fieldwork", action: "Area canvass conducted", significance: "supporting" },
      { date: iso(126), lane: "investigation", category: "warrant", action: "Arrest warrant signed", significance: "major" },
      { date: iso(124), lane: "investigation", category: "warrant", action: "Arrest warrant served", significance: "major" },
      { date: iso(118), lane: "incident", category: "rms", action: "Supplemental report filed", significance: "supporting" },
    ];
    cases.push({
      caseNumber: "25-019903",
      label: "Aggravated assault outside licensed premises — arrest made",
      state: "Closed",
      risk: "Medium",
      lastActivity: iso(118).slice(0, 10),
      assignee: IDENT.name,
      activity: rollup(ev),
      notes: [
        note(118, "Defendant arraigned, held on bail. Case file turned over to the DA with all supplements attached.\nVictim notified of the arrest and of the next court date. Closing to inactive pending trial subpoena.", { edited: true }),
      ],
    });
  }

  // 4. Missing person — thin activity, single note, exercises the sparse case.
  {
    const ev: Ev[] = [
      { date: iso(16, 7), lane: "incident", category: "rms", action: "Case opened", significance: "major" },
      { date: iso(16, 11), lane: "investigation", category: "fieldwork", action: "Area canvass conducted", significance: "major" },
      { date: iso(14), lane: "investigation", category: "custom", action: "Activity logged", significance: "supporting" },
      { date: iso(6), lane: "investigation", category: "surveillance", action: "Surveillance conducted", significance: "supporting" },
    ];
    cases.push({
      caseNumber: "26-005120",
      label: "Missing juvenile — voluntary, known associates in county",
      state: "Active",
      risk: "High",
      lastActivity: iso(6).slice(0, 10),
      assignee: IDENT.name,
      activity: rollup(ev),
      tasks: [
        task(-1, "Re-canvass transit center with updated stills", { hour: 8, priority: "high" }),
        task(0, "Daily contact with reporting parent", { hour: 17, priority: "high" }),
        task(3, "Subpoena transit camera retention beyond 14 days", { priority: "high", notes: "Retention window closes — do not let this lapse." }),
      ],
      notes: [
        note(6, "Possible sighting at the transit center, timestamp matches the tip. Pulled stills, quality is poor but build and jacket are consistent.\nNCMEC poster updated. Mother contacted daily as agreed."),
      ],
    });
  }

  // 5. No notes at all — proves the panel hides cleanly rather than
  //    rendering an empty content box.
  {
    const ev: Ev[] = [
      { date: iso(27, 9), lane: "incident", category: "rms", action: "Case opened", significance: "major" },
      { date: iso(26), lane: "incident", category: "rms", action: "Incident report filed", significance: "supporting" },
      { date: iso(20), lane: "forensics", category: "digital", action: "Digital evidence logged", significance: "supporting" },
    ];
    cases.push({
      caseNumber: "26-005233",
      label: "Criminal mischief — municipal property, no suspect developed",
      state: "Ongoing",
      risk: "Low",
      lastActivity: iso(20).slice(0, 10),
      assignee: IDENT.name,
      activity: rollup(ev),
    });
  }

  // 6. Second investigator, so the workload view is not single-detective.
  {
    const ev: Ev[] = [
      { date: iso(38, 8), lane: "incident", category: "rms", action: "Case opened", significance: "major" },
      { date: iso(37), lane: "incident", category: "rms", action: "Incident report filed", significance: "supporting" },
      { date: iso(30), lane: "investigation", category: "warrant", action: "Search warrant signed", significance: "major" },
      { date: iso(29), lane: "investigation", category: "warrant", action: "Search warrant served", significance: "major" },
      { date: iso(22), lane: "forensics", category: "digital", action: "Device examination completed", significance: "major" },
      { date: iso(8), lane: "investigation", category: "fieldwork", action: "Consent search (residence) — refused", significance: "major" },
    ];
    cases.push({
      caseNumber: "26-004990",
      label: "Narcotics distribution — mid-level, multi-subject",
      state: "Active",
      risk: "Medium",
      lastActivity: iso(8).slice(0, 10),
      assignee: "Det. Brad Guith",
      activity: rollup(ev),
      tasks: [
        task(2, "Draft search warrant affidavit on existing PC", { hour: 11, priority: "high" }),
        task(9, "CI debrief — corroborate the two new numbers", { hour: 15 }),
        task(-8, "Prosecutor conference — scope of the phone extraction", { hour: 9, completed: true }),
      ],
      notes: [
        note(8, "Consent refused at the door. Backed off, no exigency. Will write it up and seek a warrant on the existing probable cause instead.\nDo not re-approach without the warrant in hand."),
        note(22, "Extraction complete. Message threads corroborate the CI timeline almost to the day. Two additional phone numbers of interest identified.", { attachments: 4 }),
      ],
    });
  }

  return cases;
}

/**
 * Reminders that belong to no case — the "officer puts 'Court' in their task
 * list" scenario this feature was built for. These ride beside the rows in
 * `body.unassignedTasks`, which is the only way a dashboard-level entry can
 * reach the supervisor at all.
 */
function buildUnassignedTasks() {
  return [
    task(1, "Court — Dept 3, 0900 (25-019903 trial call)", { hour: 9, priority: "high" }),
    task(5, "Range qualification", { hour: 8 }),
    task(12, "Annual ICAC refresher training — two days", {}),
    task(-3, "Submit overtime slips for last pay period", { priority: "low" }),
    task(-6, "Vehicle maintenance — unit 412", { completed: true }),
  ];
}

function buildStats(cases: any[]) {
  const total = cases.length;
  const closed = cases.filter((c) => /clos/i.test(c.state)).length;
  const open = total - closed;
  const byStatus: Record<string, number> = {};
  const byPriority: Record<string, number> = {};
  for (const c of cases) {
    byStatus[c.state] = (byStatus[c.state] || 0) + 1;
    byPriority[c.risk] = (byPriority[c.risk] || 0) + 1;
  }
  return {
    manifest: { title: `Stats Snapshot — ${IDENT.name}`, generatedAt: new Date().toISOString(), caseCount: total },
    body: {
      headline: [
        { label: "Total Cases", value: total },
        { label: "Open", value: open },
        { label: "Closed", value: closed },
        { label: "Clearance %", value: Math.round((closed / total) * 100) + "%" },
        { label: "New (Month)", value: 2 },
      ],
      byStatus: Object.entries(byStatus).map(([label, count]) => ({ label, count })),
      byType: Object.entries(byPriority).map(([label, count]) => ({ label, count })),
      investigator: IDENT.name,
      badge: IDENT.badge,
    },
  };
}

/**
 * Who to address. Prefer supervisors actually connected right now; otherwise
 * fan out to every non-revoked supervisor in the dev trust store, because the
 * dev renderer's deviceId depends on whichever key its localStorage holds and
 * guessing wrong means the seed lands in nobody's inbox.
 */
function resolveTargets(roster: any[]): string[] {
  const online = (roster || [])
    .filter((r) => r && r.deviceId)
    .map((r) => String(r.deviceId));
  const ids = new Set(online);
  try {
    const f = path.join(__dirname, "..", "lan-node", "trust-store.json");
    const trust = JSON.parse(fs.readFileSync(f, "utf8"));
    for (const [deviceId, t] of Object.entries<any>(trust)) {
      if (t && t.role === "supervisor" && !t.revoked) ids.add(deviceId);
    }
  } catch { /* no trust store yet — online-only is fine */ }
  return [...ids];
}

async function main() {
  const cases = buildCases();
  if (!WITH_NOTES) for (const c of cases) delete c.notes;
  if (!WITH_TASKS) for (const c of cases) delete c.tasks;

  const noteCount = cases.reduce((n, c) => n + ((c.notes || []).length), 0);
  const unassignedTasks = WITH_TASKS ? buildUnassignedTasks() : [];
  const taskCount =
    cases.reduce((n, c) => n + ((c.tasks || []).length), 0) + unassignedTasks.length;
  const stats = buildStats(cases);
  const digest = {
    manifest: {
      title: `Case-Status Digest — ${cases.length} cases`,
      generatedAt: new Date().toISOString(),
      count: cases.length,
      notesShared: WITH_NOTES,
      noteCount,
      tasksShared: WITH_TASKS,
      taskCount,
    },
    // unassignedTasks is omitted entirely when the opt-in is off, mirroring
    // what collectSharedTasks() does on the investigator side.
    body: unassignedTasks.length
      ? { rows: cases, unassignedTasks }
      : { rows: cases },
  };

  const inv = new Client("investigator", IDENT);
  console.log(`connecting to ${URL} as investigator…`);
  await inv.connect();
  console.log("  handshake ok");

  let roster: any[] = [];
  try { roster = await inv.rpc<any[]>("get:roster"); } catch { /* none online */ }
  const targets = resolveTargets(roster);
  if (!targets.length) {
    console.error("No supervisor found (none online, none in the trust store).");
    console.error("Open the Supervisor dev app once so it enrolls, then re-run.");
    inv.close();
    process.exit(1);
  }
  console.log(`  ${roster.length} supervisor(s) online · ${targets.length} target(s) total`);

  for (const to of targets) {
    for (const [dtype, p] of [["stats", stats], ["caseStatus", digest]] as const) {
      const res = await inv.rpc<any>("action:push", { to, dtype, manifest: p.manifest, body: p.body });
      console.log(`  push ${dtype.padEnd(10)} -> ${to}  ${res.delivered ? "delivered" : "queued"}  (${res.deliveryId})`);
    }
  }

  inv.close();
  console.log(
    `\nSeeded ${cases.length} cases` +
    (WITH_NOTES ? ` with ${noteCount} case notes across 5 of them.` : " with NO notes (opt-in off).") +
    (WITH_TASKS ? ` Shared ${taskCount} tasks (${unassignedTasks.length} not tied to a case).` : " No tasks (opt-in off).")
  );
  console.log("Open the dashboard -> Cases -> click a case to see the Case Activity modal.");
  if (WITH_TASKS) console.log("Upcoming Tasks panel is on the Dashboard, under the alerts row.");
  setTimeout(() => process.exit(0), 150);
}

main().catch((e) => {
  console.error("\nSeed failed:", e.message);
  console.error("Is the dev LAN node running?  npm run lan");
  process.exit(1);
});
