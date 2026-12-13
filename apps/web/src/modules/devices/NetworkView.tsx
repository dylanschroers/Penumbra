import {
  checkState,
  hostPresence,
  type Link,
  linkHealth,
} from "@penumbra/shared";
import { ago } from "./describe";
import { useDevicesState } from "./state";
import { Dot } from "./ui";
import { edges, layout, type Point } from "./view";

const W = 640;
const H = 420;
const NODE_R = 16;

/** Midpoint, nudged off the line so the text never sits on the stroke. */
function labelAt(a: Point, b: Point) {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  let nx = -(b.y - a.y) / len;
  let ny = (b.x - a.x) / len;
  if (ny > 0) {
    nx = -nx;
    ny = -ny;
  }
  return { x: (a.x + b.x) / 2 + nx * 10, y: (a.y + b.y) / 2 + ny * 10 + 4 };
}

const ms = (l: Link | null) =>
  !l
    ? null
    : l.latencyMs === null
      ? "no answer"
      : `${Math.round(l.latencyMs)} ms`;

function FleetMap() {
  const { fleet, now, selected, select } = useDevicesState();
  const at = layout(fleet.hosts, W, H);
  const name = (id: string) => fleet.hosts.find((h) => h.id === id)?.name ?? id;

  return (
    <svg
      className="fl__map"
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label="Network map: hosts and the links measured between them"
    >
      {fleet.hosts.map((h) => {
        const p = h.parentId ? at.get(h.parentId) : undefined;
        const c = at.get(h.id);
        if (!p || !c) return null;
        return (
          <line
            key={`parent-${h.id}`}
            className="fl__map-parent"
            x1={p.x}
            y1={p.y}
            x2={c.x}
            y2={c.y}
          />
        );
      })}
      {edges(fleet.links, now).map((e) => {
        const a = at.get(e.a);
        const b = at.get(e.b);
        if (!a || !b) return null;
        const dim = selected !== null && selected !== e.a && selected !== e.b;
        const label = [ms(e.ab), ms(e.ba)].filter(Boolean);
        const unique = [...new Set(label)];
        return (
          <g
            key={`${e.a}-${e.b}`}
            className={`fl__map-edge fl__map-edge--${e.health}${dim ? " fl__map--dim" : ""}`}
          >
            <title>{`${name(e.a)} and ${name(e.b)}: ${e.health}`}</title>
            <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
            {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: svg text is not focusable */}
            <g aria-hidden="true">
              <text
                className="fl__map-halo"
                {...labelAt(a, b)}
                textAnchor="middle"
              >
                {unique.join(" / ")}
              </text>
            </g>
            <text {...labelAt(a, b)} textAnchor="middle">
              {unique.join(" / ")}
            </text>
          </g>
        );
      })}
      {fleet.hosts.map((h) => {
        const p = at.get(h.id);
        if (!p) return null;
        const state = hostPresence(h, now);
        const dim = selected !== null && selected !== h.id;
        return (
          // biome-ignore lint/a11y/useSemanticElements: an SVG node cannot be a <button>
          <g
            key={h.id}
            className={`fl__map-node fl__map-node--${state}${selected === h.id ? " fl__map-node--selected" : ""}${dim ? " fl__map--dim" : ""}`}
            transform={`translate(${p.x} ${p.y})`}
            role="button"
            tabIndex={0}
            aria-label={`${h.name}, ${state}`}
            aria-pressed={selected === h.id}
            onClick={() => select(selected === h.id ? null : h.id)}
            onKeyDown={(ev) => {
              if (ev.key === "Enter" || ev.key === " ") {
                ev.preventDefault();
                select(selected === h.id ? null : h.id);
              }
            }}
          >
            <circle r={NODE_R} />
            <text y={NODE_R + 14} textAnchor="middle">
              {h.name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export function NetworkView() {
  const { fleet, now, selected } = useDevicesState();
  const name = (id: string) => fleet.hosts.find((h) => h.id === id)?.name ?? id;
  const touches = (...ids: string[]) =>
    selected === null || ids.includes(selected);
  const links = fleet.links.filter((l) => touches(l.fromHostId, l.toHostId));
  const checks = fleet.checks.filter((c) => touches(c.fromHostId));

  return (
    <div className="fl__network">
      <FleetMap />
      <p className="fl__legend">
        <span>
          <span className="fl__swatch fl__swatch--good" /> good
        </span>
        <span>
          <span className="fl__swatch fl__swatch--degraded" /> degraded
        </span>
        <span>
          <span className="fl__swatch fl__swatch--down" /> down
        </span>
        <span>
          <span className="fl__swatch fl__swatch--parent" /> runs on
        </span>
        {selected && <span>Showing {name(selected)} only</span>}
      </p>

      <table className="fl__table">
        <caption>Links</caption>
        <thead>
          <tr>
            <th scope="col">From</th>
            <th scope="col">To</th>
            <th scope="col">Latency</th>
            <th scope="col">Jitter</th>
            <th scope="col">Loss</th>
            <th scope="col">Health</th>
            <th scope="col">Checked</th>
          </tr>
        </thead>
        <tbody>
          {links.map((l) => {
            const health = linkHealth(l, now);
            return (
              <tr key={`${l.fromHostId}-${l.toHostId}`}>
                <td>{name(l.fromHostId)}</td>
                <td>{name(l.toHostId)}</td>
                <td>{ms(l)}</td>
                <td>{l.jitterMs === null ? "–" : `${l.jitterMs} ms`}</td>
                <td>{l.lossPct}%</td>
                <td>
                  <Dot state={health} /> {health}
                </td>
                <td>{ago(l.receivedAt, now)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <table className="fl__table">
        <caption>Service checks</caption>
        <thead>
          <tr>
            <th scope="col">From</th>
            <th scope="col">Service</th>
            <th scope="col">Target</th>
            <th scope="col">State</th>
            <th scope="col">Latency</th>
            <th scope="col">Checked</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => {
            const state = checkState(c, now);
            return (
              <tr key={c.id}>
                <td>{name(c.fromHostId)}</td>
                <td>{c.name}</td>
                <td className="fl__mono">{c.target}</td>
                <td>
                  <Dot state={state} /> {state}
                  {c.detail && <span className="fl__muted"> ({c.detail})</span>}
                </td>
                <td>{c.latencyMs === null ? "–" : `${c.latencyMs} ms`}</td>
                <td>{ago(c.receivedAt, now)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
