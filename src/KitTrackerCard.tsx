import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { CaseStatus } from "./types";
import { KitStateChip, fmtYmd } from "./KitParts";
import { buildKitTracker, flattenKits, kitStats } from "./data/derive";
import KitDetailModal from "./KitDetailModal";
import "./DashboardKits.css";

/**
 * Dashboard card: every sexual assault kit the unit's investigators have
 * shared — case number, detective handling, case created and the next victim
 * notification due. Click a row for the full kit in a pop-up.
 */
export default function KitTrackerCard({
  cases,
  onOpenCompliance,
}: {
  cases: CaseStatus[];
  onOpenCompliance?: () => void;
}) {
  const kits = useMemo(() => flattenKits(cases), [cases]);
  const rows = useMemo(() => buildKitTracker(kits), [kits]);
  const s = useMemo(() => kitStats(kits), [kits]);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = openKey ? rows.find((r) => r.key === openKey) || null : null;

  return (
    <div className="panel col-7">
      <div className="panel-head">
        <div className="panel-title">Sexual Assault Kits</div>
        {onOpenCompliance && (
          <button className="panel-link" onClick={onOpenCompliance}>
            Kit Compliance
          </button>
        )}
      </div>

      {kits.length > 0 && (
        <div className="dk-counts">
          <span className="dk-count"><b>{s.open}</b> open</span>
          <span className="dk-count" style={{ ["--tone" as any]: "var(--red)" }}><b>{s.overdue}</b> overdue</span>
          <span className="dk-count" style={{ ["--tone" as any]: "var(--amber)" }}><b>{s.dueSoon}</b> due soon</span>
          <span className="dk-count"><b>{s.awaitingResults}</b> awaiting results</span>
          {s.destroyed > 0 && <span className="dk-count"><b>{s.destroyed}</b> destroyed</span>}
        </div>
      )}

      <div className="dk-scroll">
        <table className="table dk-table">
          <thead>
            <tr>
              <th>Case #</th>
              <th>Detective handling</th>
              <th>Case created</th>
              <th>Next notification due</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={4} className="empty-cell">
                  No kits shared. Investigators turn on kit sharing in VIPER Settings → Supervisor Link.
                </td>
              </tr>
            )}
            {rows.map((r) => {
              const cls = r.flags.overdue ? "dk-overdue" : r.flags.dueSoon ? "dk-soon" : "";
              return (
                <tr
                  key={r.key}
                  className={`dk-row ${cls}`}
                  tabIndex={0}
                  onClick={() => setOpenKey(r.key)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setOpenKey(r.key);
                    }
                  }}
                  title="Show kit details"
                >
                  <td>
                    <div className="dk-case">{r.caseNumber}</div>
                    <div className="dk-sub">{r.kitRef}</div>
                  </td>
                  <td>{r.detective}</td>
                  <td className="dk-date">{fmtYmd(r.caseCreated)}</td>
                  <td>
                    {r.flags.destroyed ? (
                      <span className="dk-date">Destroyed {fmtYmd(r.kit.dates.destroyed)}</span>
                    ) : r.nextNotify && r.nextNotifyState ? (
                      <div className="dk-next">
                        <KitStateChip state={r.nextNotifyState} />
                        <span className="dk-date">{fmtYmd(r.nextNotify.due)}</span>
                      </div>
                    ) : (
                      <span className="dk-date">None open</span>
                    )}
                    {r.nextNotify && !r.flags.destroyed && (
                      <div className="dk-sub">{r.nextNotify.label || r.nextNotify.rule}</div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {open &&
        createPortal(
          <KitDetailModal
            kit={open.kit}
            onClose={() => setOpenKey(null)}
            onOpenCompliance={
              onOpenCompliance
                ? () => {
                    setOpenKey(null);
                    onOpenCompliance();
                  }
                : undefined
            }
          />,
          document.body
        )}
    </div>
  );
}
