import { useState } from "react";
import { ago } from "./describe";
import { useDevicesState } from "./state";
import { SeverityBadge } from "./ui";

export function EventsView() {
  const { fleet, now, selected, acknowledge } = useDevicesState();
  const [showAcked, setShowAcked] = useState(false);
  const name = (id: string) => fleet.hosts.find((h) => h.id === id)?.name ?? id;
  const forHost = fleet.events.filter(
    (e) => selected === null || e.hostId === selected,
  );
  const shown = showAcked ? forHost : forHost.filter((e) => !e.acknowledgedAt);
  const ackedCount =
    forHost.length - forHost.filter((e) => !e.acknowledgedAt).length;

  return (
    <div className="fl__events">
      {selected && (
        <p className="fl__muted">Showing events for {name(selected)} only.</p>
      )}
      {shown.length === 0 && (
        <p className="fl__muted">Nothing needs attention.</p>
      )}
      <ul className="fl__event-list">
        {shown.map((e) => (
          <li
            key={e.id}
            className={`fl__event${e.acknowledgedAt ? " fl__event--acked" : ""}`}
          >
            <SeverityBadge severity={e.severity} />
            <div className="fl__event-body">
              <p className="fl__event-summary">{e.summary}</p>
              <p className="fl__event-meta">
                {name(e.hostId)} · {e.kind.replaceAll("_", " ")} ·{" "}
                <span title={e.receivedAt}>{ago(e.receivedAt, now)}</span>
              </p>
            </div>
            {!e.acknowledgedAt && (
              <button
                type="button"
                className="fl__ack"
                onClick={() => acknowledge(e.id)}
              >
                Acknowledge
              </button>
            )}
          </li>
        ))}
      </ul>
      {ackedCount > 0 && (
        <button
          type="button"
          className="dm__toggle"
          aria-pressed={showAcked}
          onClick={() => setShowAcked((s) => !s)}
        >
          {showAcked
            ? `Hide ${ackedCount} acknowledged`
            : `Show ${ackedCount} acknowledged`}
        </button>
      )}
    </div>
  );
}
