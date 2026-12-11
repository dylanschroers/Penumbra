import type { HostPresence, Severity } from "@penumbra/shared";

export const PRESENCE_LABEL: Record<HostPresence, string> = {
  online: "online",
  stale: "late",
  offline: "offline",
  unmonitored: "no agent",
};

export function Dot({ state }: { state: string }) {
  return <span className={`fl__dot fl__dot--${state}`} aria-hidden="true" />;
}

export function SeverityBadge({ severity }: { severity: Severity }) {
  return <span className={`fl__sev fl__sev--${severity}`}>{severity}</span>;
}

/** A labelled bar; `level` colours it once it crosses a threshold. */
export function Meter({
  label,
  pct,
  text,
  level = "info",
}: {
  label: string;
  pct: number;
  text: string;
  level?: Severity;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  return (
    <div className="fl__meter">
      <span className="fl__meter-label">{label}</span>
      <span className="fl__meter-track" aria-hidden="true">
        <span
          className={`fl__meter-fill fl__meter-fill--${level}`}
          style={{ width: `${clamped}%` }}
        />
      </span>
      <span className="fl__meter-text">{text}</span>
    </div>
  );
}

export function SampleNote() {
  return (
    <p className="fl__sample">
      Sample fleet: this server has no Umbra yet. Live data arrives once it
      does.
    </p>
  );
}

export function NoAgentsNote() {
  return (
    <p className="fl__sample">
      No machine reports yet. Make a code with <code>POST /umbra/codes</code>,
      then run <code>umbra enroll &lt;server&gt; &lt;code&gt;</code> on the
      machine.
    </p>
  );
}
