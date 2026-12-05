import type { CSSProperties } from "react";
import type { KitDeadlineState, SakKit } from "./types";

/** Colour + wording per deadline state, shared by every kit surface. */
export const KIT_STATE_META: Record<KitDeadlineState, { label: string; color: string }> = {
  ok: { label: "On track", color: "var(--green)" },
  dueSoon: { label: "Due soon", color: "var(--amber)" },
  overdue: { label: "Overdue", color: "var(--red)" },
  met: { label: "Met", color: "var(--green)" },
  closed: { label: "Closed", color: "var(--text-dim)" },
};

/** Calendar date for a YYYY-MM-DD value, without a timezone shift. */
export function fmtYmd(ymd: string | undefined | null): string {
  if (!ymd) return "—";
  const [y, m, d] = ymd.split("-").map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export function KitStateChip({
  state,
  late,
  style,
}: {
  state: KitDeadlineState;
  late?: boolean;
  style?: CSSProperties;
}) {
  const meta = KIT_STATE_META[state] || KIT_STATE_META.ok;
  const label = late && state === "met" ? "Met late" : meta.label;
  return (
    <span
      className="state-pill"
      style={{
        color: meta.color,
        borderColor: `color-mix(in srgb, ${meta.color} 40%, transparent)`,
        background: `color-mix(in srgb, ${meta.color} 10%, transparent)`,
        ...style,
      }}
    >
      {label}
    </span>
  );
}

/** Kit identity line: reference, laboratory, status and location. */
export function kitHeadline(k: Pick<SakKit, "kitRef" | "lab" | "status" | "location">): string {
  return [k.kitRef, k.lab, k.status, k.location].filter(Boolean).join(" · ");
}
