import { useEffect, useState } from "react";
import type { InvestigatorCheckin } from "./types";
import { checkinTone, daysSince } from "./data/derive";
import { getCheckinThresholds, setCheckinThresholds, onPrefsChange } from "./data/prefs";
import { IconSettings } from "./icons";
import "./DashboardKits.css";

const TONE_COLOR = { ok: "var(--green)", amber: "var(--amber)", red: "var(--red)" } as const;

function fmtWhen(iso: string): string {
  if (!iso) return "Never";
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "—";
  return t.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function ageLabel(iso: string): string {
  if (!iso) return "Never";
  const d = daysSince(iso);
  return d === 0 ? "Today" : `${d}d`;
}

/**
 * When each investigator last pushed to this supervisor. Pushes are manual,
 * so every other card on the dashboard is only as fresh as these times.
 * Age comes from the OLDER of the two pushes (stats, case status): an
 * investigator who pushes stats but never case status is still stale.
 */
export default function InvestigatorCheckins({ checkins }: { checkins: InvestigatorCheckin[] }) {
  const [th, setTh] = useState(() => getCheckinThresholds());
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(th);

  useEffect(() => onPrefsChange(() => setTh(getCheckinThresholds())), []);

  const save = () => {
    setCheckinThresholds(draft);
    setTh(getCheckinThresholds());
    setEditing(false);
  };

  return (
    <div className="panel col-5">
      <div className="panel-head">
        <div className="panel-title">Investigator Check-ins</div>
        <button
          className="card-gear"
          title="Set when a check-in turns amber or red"
          onClick={() => {
            setDraft(th);
            setEditing((v) => !v);
          }}
        >
          <IconSettings size={16} />
        </button>
      </div>

      {editing && (
        <div className="dk-gear">
          <label>
            Amber after{" "}
            <input
              type="number"
              min={1}
              max={364}
              value={draft.amber}
              onChange={(e) => setDraft({ ...draft, amber: Number(e.target.value) })}
            />{" "}
            days
          </label>
          <label>
            Red after{" "}
            <input
              type="number"
              min={2}
              max={365}
              value={draft.red}
              onChange={(e) => setDraft({ ...draft, red: Number(e.target.value) })}
            />{" "}
            days
          </label>
          <button className="btn btn-primary" onClick={save}>Save</button>
          <button className="btn btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
        </div>
      )}

      <div className="dk-scroll">
        <table className="table dk-table">
          <thead>
            <tr>
              <th>Investigator</th>
              <th>Last stats</th>
              <th>Last case status</th>
              <th>Age</th>
              <th>Kits</th>
            </tr>
          </thead>
          <tbody>
            {checkins.length === 0 && (
              <tr>
                <td colSpan={5} className="empty-cell">
                  No investigator has pushed to this supervisor yet.
                </td>
              </tr>
            )}
            {checkins.map((c) => {
              const tone = checkinTone(c, th);
              return (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td className="dk-date">{fmtWhen(c.lastStats)}</td>
                  <td className="dk-date">
                    {fmtWhen(c.lastCaseStatus)}
                    {c.lastCaseStatus && <div className="dk-sub">{c.caseCount} case{c.caseCount === 1 ? "" : "s"}</div>}
                  </td>
                  <td>
                    <span
                      className="dk-age"
                      style={{ ["--tone" as any]: TONE_COLOR[tone] }}
                      title={`Oldest push ${fmtWhen(c.oldest)}`}
                    >
                      {ageLabel(c.oldest)}
                    </span>
                    {(!c.lastStats || !c.lastCaseStatus) && (
                      <div className="dk-sub">{c.lastStats ? "Stats only" : "Case status only"}</div>
                    )}
                  </td>
                  <td className="dk-date">
                    {!c.lastCaseStatus ? "—" : c.kitsShared ? c.kitCount : "Off"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="dk-legend">
        <span style={{ ["--tone" as any]: TONE_COLOR.ok }}><i />Under {th.amber} days</span>
        <span style={{ ["--tone" as any]: TONE_COLOR.amber }}><i />{th.amber}–{th.red - 1} days</span>
        <span style={{ ["--tone" as any]: TONE_COLOR.red }}><i />{th.red}+ days</span>
      </div>
    </div>
  );
}
