import type { ReactNode } from "react";
import { formatCents } from "./model";

export interface Stat {
  label: string;
  value: ReactNode;
  tone?: "in" | "out" | null;
}

export function Stats({ items }: { items: Stat[] }) {
  return (
    <dl className="fin__totals">
      {items.map((s) => (
        <div key={s.label}>
          <dt>{s.label}</dt>
          <dd className={s.tone ? `fin__${s.tone}` : undefined}>{s.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const toneOf = (cents: number | null) =>
  cents === null || cents === 0 ? null : cents > 0 ? "in" : "out";

export function formatPct(value: number | null, signed = true): string {
  if (value === null || !Number.isFinite(value)) return "–";
  const text = `${Math.abs(value).toFixed(1)}%`;
  if (!signed || value === 0) return text;
  return value < 0 ? `−${text}` : `+${text}`;
}

export function Gain({
  cents,
  pct,
}: {
  cents: number | null;
  pct?: number | null;
}) {
  if (cents === null) return <span className="fin__muted">no price</span>;
  const tone = toneOf(cents);
  return (
    <span className={tone ? `fin__${tone}` : undefined}>
      {formatCents(cents, true)}
      {pct !== undefined && ` (${formatPct(pct)})`}
    </span>
  );
}

export function Datalist({ id, values }: { id: string; values: string[] }) {
  return (
    <datalist id={id}>
      {values.map((v) => (
        <option key={v} value={v} />
      ))}
    </datalist>
  );
}

export function FormActions({
  submitLabel,
  valid,
  onCancel,
  onDelete,
}: {
  submitLabel: string;
  valid: boolean;
  onCancel: () => void;
  onDelete?: () => void;
}) {
  return (
    <span className="fin__f-actions">
      {onDelete && (
        <button
          type="button"
          className="fin__link fin__link--danger"
          onClick={onDelete}
        >
          Delete
        </button>
      )}
      <button type="button" className="fin__link" onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className="btn btn--primary" disabled={!valid}>
        {submitLabel}
      </button>
    </span>
  );
}

export function Field({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control comes in as children
    <label className={`fin__field${className ? ` ${className}` : ""}`}>
      <span>{label}</span>
      {children}
    </label>
  );
}

export const dayLabel = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

export const shortDate = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
