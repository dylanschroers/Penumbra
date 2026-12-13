import {
  type Host,
  type HostPresence,
  usagePct,
  worstSeverity,
} from "@penumbra/shared";
import {
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getServerUrl } from "../../api";
import { ago } from "./describe";
import { KindIcon } from "./icons";
import { HostCard } from "./OverviewView";
import { SAMPLE_HUB_ID } from "./sample";
import { useDevicesState } from "./state";
import {
  bounds,
  curve,
  EDGE_KINDS,
  EDGE_LABEL,
  type EdgeKind,
  hubHost,
  type MapEdge,
  type MapNode,
  packetSeconds,
  placeNodes,
  topology,
} from "./topology";
import { PRESENCE_LABEL } from "./ui";
import type { Point } from "./view";

const RADIUS = 260;
const NODE_R = 22;
const HUB_R = 30;
const POSITIONS_KEY = "penumbra.umbra.positions";
const HIDDEN_KEY = "penumbra.umbra.hiddenEdges";

interface View {
  x: number;
  y: number;
  k: number;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function serverHost(): string {
  try {
    return new URL(getServerUrl()).hostname;
  } catch {
    return "server";
  }
}

/** An arc of `pct` percent around a ring of radius r, starting at the top. */
function Arc({
  r,
  pct,
  className,
}: {
  r: number;
  pct: number;
  className: string;
}) {
  const c = 2 * Math.PI * r;
  const len = (Math.max(0, Math.min(100, pct)) / 100) * c;
  return (
    <circle
      className={className}
      r={r}
      strokeDasharray={`${len} ${c}`}
      transform="rotate(-90)"
    />
  );
}

function NodeGlyph({
  node,
  selected,
  warn,
}: {
  node: MapNode;
  selected: boolean;
  warn: "warn" | "critical" | null;
}) {
  const h = node.host;
  const r = node.hub ? HUB_R : NODE_R;
  const reading = h?.latest && node.presence !== "offline" ? h.latest : null;
  return (
    <>
      <circle className="um__halo" r={r + 14} />
      {node.hub && <circle className="um__hub-ring" r={r + 9} />}
      {reading && (
        <>
          <circle className="um__track" r={r + 5} />
          <Arc
            r={r + 5}
            pct={reading.cpuPct}
            className="um__arc um__arc--cpu"
          />
          <circle className="um__track" r={r + 9} />
          <Arc
            r={r + 9}
            pct={usagePct(reading.mem.used, reading.mem.total)}
            className="um__arc um__arc--mem"
          />
        </>
      )}
      <circle className="um__core" r={r} />
      <g transform={`scale(${node.hub ? 1.25 : 1})`}>
        <KindIcon kind={node.hub && !h ? "hub" : (h?.kind ?? "server")} />
      </g>
      {warn && (
        <circle
          className={`um__alert um__alert--${warn}`}
          cx={r * 0.75}
          cy={-r * 0.75}
          r={5}
        />
      )}
      <text className="um__name" y={r + 28} textAnchor="middle">
        {node.name}
      </text>
      <text className="um__sub" y={r + 42} textAnchor="middle">
        {node.hub
          ? "penumbra server"
          : `${h?.kind ?? ""} · ${PRESENCE_LABEL[node.presence]}`}
      </text>
      {selected && <circle className="um__focus" r={r + 18} />}
    </>
  );
}

function EdgeLine({
  edge,
  path,
  dim,
  name,
}: {
  edge: MapEdge;
  path: string;
  dim: boolean;
  name: (id: string) => string;
}) {
  const secs = packetSeconds(edge.latencyMs);
  const title =
    `${EDGE_LABEL[edge.kind]}: ${name(edge.from)} ↔ ${name(edge.to)}` +
    (edge.latencyMs !== null ? ` · ${Math.round(edge.latencyMs)} ms` : "") +
    (edge.health !== "good" && edge.health !== "unknown"
      ? ` · ${edge.health}`
      : "");
  return (
    <g
      className={`um__edge um__edge--${edge.kind} um__edge--${edge.health}${dim ? " um__edge--dim" : ""}`}
    >
      <title>{title}</title>
      <path className="um__wire-glow" d={path} />
      <path className="um__wire" d={path} />
      <path className="um__hit" d={path} />
      {edge.flow !== "none" && (
        <circle className="um__packet" r={2.6}>
          <animateMotion
            dur={`${secs}s`}
            repeatCount="indefinite"
            path={path}
          />
        </circle>
      )}
      {edge.flow === "both" && (
        <circle className="um__packet" r={2.6}>
          <animateMotion
            dur={`${secs}s`}
            begin={`${secs / 2}s`}
            repeatCount="indefinite"
            path={path}
            keyPoints="1;0"
            keyTimes="0;1"
            calcMode="linear"
          />
        </circle>
      )}
    </g>
  );
}

export function MapView() {
  const { fleet, clients, now, selected, select, source } = useDevicesState();
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 900, h: 560 });
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [moved, setMoved] = useState<Record<string, Point>>(() =>
    readJson(POSITIONS_KEY, {}),
  );
  const [hidden, setHidden] = useState<EdgeKind[]>(() =>
    readJson(HIDDEN_KEY, []),
  );
  const drag = useRef<{
    id: string | null;
    start: Point;
    origin: Point;
    travelled: number;
  } | null>(null);

  const label = serverHost();
  const hubId =
    source === "sample"
      ? SAMPLE_HUB_ID
      : (hubHost(fleet.hosts, label)?.id ?? null);
  const topo = useMemo(
    () => topology(fleet, clients, now, hubId, label),
    [fleet, clients, now, hubId, label],
  );
  const aspect = Math.min(1.9, Math.max(1, size.w / size.h));
  const placed = useMemo(
    () => placeNodes(topo.nodes, { x: 0, y: 0 }, RADIUS, aspect),
    [topo.nodes, aspect],
  );
  const box = useMemo(() => bounds(placed.values(), 90), [placed]);
  const at = (id: string): Point | undefined => moved[id] ?? placed.get(id);
  const name = (id: string) => topo.nodes.find((n) => n.id === id)?.name ?? id;

  useEffect(() => {
    const el = svgRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry)
        setSize({ w: entry.contentRect.width, h: entry.contentRect.height });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitView = useCallback(() => {
    setView({ x: 0, y: 0, k: 1 });
  }, []);

  const reset = () => {
    setMoved({});
    localStorage.removeItem(POSITIONS_KEY);
    fitView();
  };

  const toggle = (kind: EdgeKind) => {
    setHidden((prev) => {
      const next = prev.includes(kind)
        ? prev.filter((k) => k !== kind)
        : [...prev, kind];
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
      return next;
    });
  };

  const selectedNode = topo.nodes.find((n) => n.id === selected) ?? null;
  const panelShift =
    selectedNode && size.w > 640 ? -Math.min(180, size.w * 0.2) : 0;
  const base = Math.min(1.4, size.w / box.w, (size.h - 70) / (box.h + 40)) || 1;
  const scale = base * view.k;
  const onWheel = (e: React.WheelEvent) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const px = e.clientX - (rect?.left ?? 0) - size.w / 2;
    const py = e.clientY - (rect?.top ?? 0) - (size.h / 2 - 10);
    const k = Math.min(3, Math.max(0.4, view.k * Math.exp(-e.deltaY * 0.0015)));
    const f = k / view.k;
    setView({ k, x: px - (px - view.x) * f, y: py - (py - view.y) * f });
  };

  const down = (e: ReactPointerEvent, id: string | null) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = id ? at(id) : null;
    drag.current = {
      id,
      start: { x: e.clientX, y: e.clientY },
      origin: p ?? { x: view.x, y: view.y },
      travelled: 0,
    };
  };

  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.start.x;
    const dy = e.clientY - d.start.y;
    d.travelled = Math.max(d.travelled, Math.hypot(dx, dy));
    if (d.id) {
      const id = d.id;
      setMoved((prev) => ({
        ...prev,
        [id]: { x: d.origin.x + dx / scale, y: d.origin.y + dy / scale },
      }));
    } else {
      setView((v) => ({ ...v, x: d.origin.x + dx, y: d.origin.y + dy }));
    }
  };

  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.travelled < 4) {
      if (d.id) select(selected === d.id ? null : d.id);
      else select(null);
    } else if (d.id) {
      setMoved((prev) => {
        localStorage.setItem(POSITIONS_KEY, JSON.stringify(prev));
        return prev;
      });
    }
  };

  const zoomBy = (f: number) =>
    setView((v) => {
      const k = Math.min(3, Math.max(0.4, v.k * f));
      return { k, x: v.x * (k / v.k), y: v.y * (k / v.k) };
    });

  const touching = (e: MapEdge) =>
    selected === null || e.from === selected || e.to === selected;
  const neighbours = new Set(
    selected
      ? topo.edges
          .filter((e) => e.from === selected || e.to === selected)
          .flatMap((e) => [e.from, e.to])
      : [],
  );
  const shown = topo.edges.filter((e) => !hidden.includes(e.kind));
  const counts = topo.nodes.reduce<Record<HostPresence, number>>(
    (c, n) => {
      if (!n.hub || n.host) c[n.presence] += 1;
      return c;
    },
    { online: 0, stale: 0, offline: 0, unmonitored: 0 },
  );
  const present = new Set(topo.edges.map((e) => e.kind));

  return (
    <div className={`um${selectedNode ? " um--inspecting" : ""}`}>
      <svg
        ref={svgRef}
        className="um__plane"
        role="application"
        aria-label="Umbra map: every machine and the traffic between them. Drag to pan, scroll to zoom, drag a machine to move it."
        onWheel={onWheel}
        onPointerDown={(e) => down(e, null)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <defs>
          <pattern
            id="um-grid"
            width={32}
            height={32}
            patternUnits="userSpaceOnUse"
          >
            <circle cx={1} cy={1} r={0.9} className="um__grid-dot" />
          </pattern>
          <radialGradient id="um-vignette">
            <stop offset="55%" stopColor="#000" stopOpacity={0} />
            <stop offset="100%" stopColor="#000" stopOpacity={0.55} />
          </radialGradient>
        </defs>
        <g
          className="um__world"
          transform={`translate(${size.w / 2 + view.x + panelShift} ${size.h / 2 - 10 + view.y}) scale(${scale}) translate(${-box.x} ${-box.y})`}
        >
          <rect
            x={-4000}
            y={-4000}
            width={8000}
            height={8000}
            fill="url(#um-grid)"
          />
          <ellipse className="um__orbit" rx={RADIUS * aspect} ry={RADIUS} />
          <ellipse
            className="um__orbit um__orbit--far"
            rx={RADIUS * aspect * 1.5}
            ry={RADIUS * 1.5}
          />
          {shown.map((e) => {
            const a = at(e.from);
            const b = at(e.to);
            if (!a || !b) return null;
            return (
              <EdgeLine
                key={e.id}
                edge={e}
                path={curve(a, b, e.bend)}
                dim={!touching(e)}
                name={name}
              />
            );
          })}
          {topo.nodes.map((n) => {
            const p = at(n.id);
            if (!p) return null;
            const open = fleet.events.filter(
              (ev) => ev.hostId === n.id && !ev.acknowledgedAt,
            );
            const worst = worstSeverity(open);
            const dim =
              selected !== null && selected !== n.id && !neighbours.has(n.id);
            return (
              // biome-ignore lint/a11y/useSemanticElements: an SVG node cannot be a <button>
              <g
                key={n.id}
                className={`um__node um__node--${n.presence}${n.hub ? " um__node--hub" : ""}${dim ? " um__node--dim" : ""}`}
                transform={`translate(${p.x} ${p.y})`}
                role="button"
                tabIndex={0}
                aria-label={`${n.name}, ${n.hub ? "Penumbra server" : PRESENCE_LABEL[n.presence]}`}
                aria-pressed={selected === n.id}
                onPointerDown={(e) => down(e, n.id)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    select(selected === n.id ? null : n.id);
                  }
                }}
              >
                <NodeGlyph
                  node={n}
                  selected={selected === n.id}
                  warn={worst === "info" ? null : worst}
                />
              </g>
            );
          })}
        </g>
        <rect
          className="um__vignette"
          width="100%"
          height="100%"
          fill="url(#um-vignette)"
          pointerEvents="none"
        />
      </svg>

      <div className="um__hud um__hud--top">
        <span className="um__brand">UMBRA</span>
        <span className={`um__source um__source--${source}`}>
          {source === "live" ? "live" : "sample"}
        </span>
        <span className="um__stat">
          <b>{counts.online}</b> online
        </span>
        {counts.stale > 0 && (
          <span className="um__stat um__stat--warn">
            <b>{counts.stale}</b> late
          </span>
        )}
        {counts.offline > 0 && (
          <span className="um__stat um__stat--bad">
            <b>{counts.offline}</b> offline
          </span>
        )}
        {counts.unmonitored > 0 && (
          <span className="um__stat um__stat--dim">
            <b>{counts.unmonitored}</b> no agent
          </span>
        )}
      </div>

      <fieldset className="um__hud um__hud--legend">
        <legend className="um__sr">Line types</legend>
        {EDGE_KINDS.filter((k) => present.has(k)).map((k) => (
          <button
            key={k}
            type="button"
            className={`um__key um__key--${k}`}
            aria-pressed={!hidden.includes(k)}
            onClick={() => toggle(k)}
          >
            <span className="um__key-line" />
            {EDGE_LABEL[k]}
          </button>
        ))}
      </fieldset>

      <div className="um__hud um__hud--zoom">
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.25)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
          −
        </button>
        <button type="button" aria-label="Fit the map" onClick={fitView}>
          ⤢
        </button>
        {Object.keys(moved).length > 0 && (
          <button type="button" aria-label="Reset layout" onClick={reset}>
            ↺
          </button>
        )}
      </div>

      {selectedNode && (
        <Inspector
          node={selectedNode}
          edges={topo.edges.filter(
            (e) => e.from === selectedNode.id || e.to === selectedNode.id,
          )}
          name={name}
          now={now}
          onClose={() => select(null)}
        />
      )}
    </div>
  );
}

function Inspector({
  node,
  edges,
  name,
  now,
  onClose,
}: {
  node: MapNode;
  edges: MapEdge[];
  name: (id: string) => string;
  now: number;
  onClose: () => void;
}) {
  const host: Host | null = node.host;
  return (
    <aside className="um__inspector" aria-label={`${node.name} details`}>
      <header className="um__inspector-head">
        <span className="um__inspector-kicker">
          {node.hub ? "penumbra server" : (host?.kind ?? "")}
        </span>
        <button type="button" aria-label="Close details" onClick={onClose}>
          ×
        </button>
      </header>
      {host ? (
        <ul className="fl__hosts um__card">
          <HostCard host={host} />
        </ul>
      ) : (
        <p className="um__note">
          The Penumbra server at <b>{node.name}</b>. Enroll the machine it runs
          on with Umbra to see its health here.
        </p>
      )}
      {edges.length > 0 && (
        <ul className="um__wires" aria-label="Connections">
          {edges.map((e) => {
            const other = e.from === node.id ? e.to : e.from;
            const sides = e.link
              ? [e.link.ab, e.link.ba].filter((l) => l !== null)
              : [];
            const checked = sides[0];
            return (
              <li key={e.id} className={`um__wire-row um__wire-row--${e.kind}`}>
                <span className="um__key-line" />
                <span className="um__wire-name">{name(other)}</span>
                <span className="um__wire-kind">{EDGE_LABEL[e.kind]}</span>
                <span className={`um__wire-state um__wire-state--${e.health}`}>
                  {e.latencyMs !== null
                    ? `${Math.round(e.latencyMs)} ms`
                    : e.health === "good" || e.health === "unknown"
                      ? ""
                      : e.health}
                  {checked && (
                    <span className="um__wire-ago">
                      {" "}
                      {ago(checked.receivedAt, now)}
                    </span>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}
