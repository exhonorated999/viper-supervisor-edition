// ---------------------------------------------------------------------------
// Kit Compliance — every sexual assault kit investigators share over Supervisor
// Link, with its statutory deadlines. Metadata only: no victim details exist
// in the payload. Rows open the case's activity view; the PDF export goes
// through the same report pipeline as the Reports page and lands in its archive.
// ---------------------------------------------------------------------------

import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { dataService, type SupervisorIdentity } from "./data/service";
import { flattenKits } from "./data/derive";
import { emptyPeriodMetrics, type PeriodMetrics } from "./data/periods";
import { resolveScope } from "./reports/scope";
import { buildReportPayload } from "./reports/payload";
import { exportReportPdf } from "./reports/generate";
import { buildKitSection, type KitListRow, type KitSection } from "./reports/kits";
import { downloadBlob, saveReport } from "./reports/history";
import { KitStateChip, fmtYmd } from "./KitParts";
import CaseActivityModal from "./CaseActivityModal";
import type { CaseStatus } from "./types";
import "./KitCompliance.css";

type KitFilter = "all" | "overdue" | "dueSoon" | "awaiting" | "destroyed";

const FILTERS: { key: KitFilter; label: string }[] = [
  { key: "all", label: "All" },
  { key: "overdue", label: "Overdue" },
  { key: "dueSoon", label: "Due soon" },
  { key: "awaiting", label: "Awaiting results" },
  { key: "destroyed", label: "Destroyed" },
];

function matches(row: KitListRow, f: KitFilter): boolean {
  switch (f) {
    case "overdue":
      return row.overdue;
    case "dueSoon":
      return row.dueSoon;
    case "awaiting":
      return row.awaiting;
    case "destroyed":
      return row.destroyed;
    default:
      return true;
  }
}

export default function KitCompliance() {
  const [cases, setCases] = useState<CaseStatus[]>([]);
  const [supervisor, setSupervisor] = useState<SupervisorIdentity | null>(null);
  const [filter, setFilter] = useState<KitFilter>("all");
  const [active, setActive] = useState<CaseStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);

  const load = () => dataService.getCases().then(setCases);

  useEffect(() => {
    load();
    dataService.getSupervisor().then(setSupervisor);
    let wasConnected = dataService.lan.state === "connected";
    const offState = dataService.lan.onState((s) => {
      const now = s === "connected";
      if (now && !wasConnected) load();
      wasConnected = now;
    });
    const offEvent = dataService.lan.onEvent((e) => {
      if (
        (e.kind === "delivery:new" && e.payload?.dtype === "caseStatus") ||
        e.kind === "case:activity"
      ) {
        load();
      }
    });
    return () => {
      offState();
      offEvent();
    };
  }, []);

  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), 4000);
    return () => clearTimeout(t);
  }, [flash]);

  const section: KitSection = useMemo(
    () => buildKitSection(flattenKits(cases)),
    [cases]
  );

  const caseByNumber = useMemo(() => {
    const m = new Map<string, CaseStatus>();
    cases.forEach((c) => m.set(c.caseNumber, c));
    return m;
  }, [cases]);

  const counts = useMemo(() => {
    const out: Record<KitFilter, number> = { all: section.all.length, overdue: 0, dueSoon: 0, awaiting: 0, destroyed: 0 };
    for (const r of section.all) {
      if (r.overdue) out.overdue++;
      if (r.dueSoon) out.dueSoon++;
      if (r.awaiting) out.awaiting++;
      if (r.destroyed) out.destroyed++;
    }
    return out;
  }, [section]);

  const rows = useMemo(() => section.all.filter((r) => matches(r, filter)), [section, filter]);

  const s = section.summary;
  const tiles: { label: string; value: number; tone: string }[] = [
    { label: "Kits shared", value: s.kits, tone: "var(--text)" },
    { label: "Open", value: s.open, tone: "var(--text)" },
    { label: "Overdue", value: s.overdue, tone: "var(--red)" },
    { label: "Due within 30 days", value: s.dueSoon, tone: "var(--amber)" },
    { label: "Awaiting results", value: s.awaitingResults, tone: "var(--text)" },
  ];

  const openCase = (caseNumber: string) => {
    const c = caseByNumber.get(caseNumber);
    if (c) setActive(c);
  };

  const exportPdf = async () => {
    setBusy(true);
    try {
      const periods: PeriodMetrics = emptyPeriodMetrics();
      const payload = buildReportPayload({
        kind: "kits",
        scope: resolveScope({ mode: "preset", preset: "allTime", start: "", end: "" }, periods.labels),
        filters: { investigators: [], states: [] },
        supervisor: {
          name: supervisor?.name,
          badge: supervisor?.badge,
          unit: supervisor?.unit,
        },
        periods,
        metricKeys: [],
        cases,
        workload: [],
        breakdown: [],
        totalCases: cases.length,
        opsPending: [],
        opsSigned: [],
      });
      const out = await exportReportPdf(payload);
      downloadBlob(out.blob, out.filename);
      await saveReport({
        kind: payload.kind,
        format: "pdf",
        title: payload.title,
        scopeLabel: payload.scope.label,
        filterLabel: payload.filterLabel,
        filename: out.filename,
        blob: out.blob,
      });
      setFlash(`PDF generated · ${out.filename}`);
    } catch (err) {
      setFlash(`Export failed — ${(err as Error)?.message || "unknown error"}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="topbar rise">
        <div>
          <h1 className="page-title">Kit Compliance</h1>
          <div className="page-sub">
            Sexual assault kits shared by investigators over Supervisor Link, with their statutory
            deadlines. Metadata only: no victim details are sent.
          </div>
        </div>
        <button className="btn btn-primary" onClick={exportPdf} disabled={busy || s.kits === 0}>
          {busy ? "Generating…" : "Export PDF"}
        </button>
      </div>

      {flash && <div className="kc-flash" role="status">{flash}</div>}

      {s.kits === 0 ? (
        <div className="panel rise" style={{ animationDelay: "40ms" }}>
          <div className="icac-panel-empty">
            No sexual assault kits shared yet. Investigators enable &apos;Share sexual assault kit
            compliance&apos; in VIPER Settings → Supervisor Link.
          </div>
        </div>
      ) : (
        <>
          <div className="kc-tiles rise" style={{ animationDelay: "40ms" }}>
            {tiles.map((t) => (
              <div key={t.label} className="kc-tile" style={{ "--tone": t.tone } as CSSProperties}>

                <div className="kc-tile-val">{t.value}</div>
                <div className="kc-tile-label">{t.label}</div>
              </div>
            ))}
          </div>

          <div className="panel rise" style={{ animationDelay: "60ms" }}>
            <div className="panel-head" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
              <div className="panel-title">
                Kits <span className="count-pill">{rows.length}</span>
              </div>
              <div style={{ display: "flex", gap: 8, marginLeft: "auto", flexWrap: "wrap" }}>
                {FILTERS.map((f) => (
                  <button
                    key={f.key}
                    className={`chip${filter === f.key ? " chip-active" : ""}`}
                    aria-pressed={filter === f.key}
                    onClick={() => setFilter(f.key)}
                  >
                    {f.label}
                    <span style={{ opacity: 0.6, marginLeft: 6 }}>{counts[f.key]}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="kc-scroll">
              <table className="table kc-table">
                <thead>
                  <tr>
                    <th>Case</th>
                    <th>Investigator</th>
                    <th>Kit</th>
                    <th>Lab</th>
                    <th>Status</th>
                    <th>Location</th>
                    <th>Received</th>
                    <th>Submitted</th>
                    <th>Results</th>
                    <th>Next deadline</th>
                    <th>Last notified</th>
                    <th className="num">Notices</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.length === 0 && (
                    <tr>
                      <td colSpan={12} className="empty-cell">No kits match this filter.</td>
                    </tr>
                  )}
                  {rows.map((r, i) => (
                    <tr
                      key={`${r.caseNumber}-${r.kitRef}-${i}`}
                      className={r.overdue ? "kc-row-overdue" : undefined}
                      tabIndex={0}
                      onClick={() => openCase(r.caseNumber)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openCase(r.caseNumber);
                        }
                      }}
                      title="View case activity"
                      style={{ cursor: "pointer" }}
                    >
                      <td style={{ fontWeight: 600 }}>{r.caseNumber}</td>
                      <td>
                        {r.investigator}
                        {r.pushedAt !== "—" && (
                          <div className="kc-sub" title="Date of the investigator push this row came from">
                            As of push {fmtYmd(r.pushedAt)}
                          </div>
                        )}
                      </td>
                      <td>{r.kitRef}</td>
                      <td className="kc-wrap">{r.lab}</td>
                      <td className="kc-wrap">{r.status}</td>
                      <td>{r.location}</td>
                      <td className="kc-date">{fmtYmd(r.received)}</td>
                      <td className="kc-date">{fmtYmd(r.submitted)}</td>
                      <td className="kc-date">{fmtYmd(r.results)}</td>
                      <td className="kc-next">
                        {r.nextState ? (
                          <>
                            <KitStateChip state={r.nextState} />
                            <div className="kc-sub">
                              {r.next} · {fmtYmd(r.nextDue)}
                            </div>
                          </>
                        ) : (
                          <span style={{ color: "var(--text-faint)" }}>None open</span>
                        )}
                      </td>
                      <td className="kc-wrap">{r.lastNotified}</td>
                      <td className="num">{r.notifications}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {active && <CaseActivityModal caseItem={active} onClose={() => setActive(null)} />}
    </>
  );
}
