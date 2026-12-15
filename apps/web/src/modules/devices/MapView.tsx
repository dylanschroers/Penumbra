import {
  type Device,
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
import { ago, client } from "./describe";
import { AddMachinePanel, RevokeAgent } from "./Enrol";
import { KindIcon } from "./icons";
import { HostCard } from "./OverviewView";
import { Panel } from "./panel";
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
const MIN_K = 0.35;
const MAX_K = 3;
const POSITIONS_KEY = "penumbra.umbra.positions";
const HIDDEN_KEY = "penumbra.umbra.hiddenEdges";

type Target = { kind: "node" | "edge"; id: string } | null;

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
      <Label className="um__name" y={r + 28} text={node.name} />
      <Label
        className="um__sub"
        y={r + 42}
        text={
          node.hub
            ? "penumbra server"
            : `${h?.kind ?? ""} · ${PRESENCE_LABEL[node.presence]}`
        }
      />
      {selected && <circle className="um__focus" r={r + 18} />}
    </>
  );
}

// WebKit ignores paint-order on SVG text, so the halo is its own layer.
function Label({
  className,
  y,
  text,
}: {
  className: string;
  y: number;
  text: string;
}) {
  return (
    <g className={className}>
      {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: svg text is not focusable */}
      <g aria-hidden="true">
        <text className="um__halo" y={y} textAnchor="middle">
          {text}
        </text>
      </g>
      <text y={y} textAnchor="middle">
        {text}
      </text>
    </g>
  );
}

function EdgeLine({
  edge,
  path,
  dim,
  selected,
  name,
  onPick,
}: {
  edge: MapEdge;
  path: string;
  dim: boolean;
  selected: boolean;
  name: (id: string) => string;
  onPick: (e: ReactPointerEvent) => void;
}) {
  const secs = packetSeconds(edge.latencyMs);
  const title = `${EDGE_LABEL[edge.kind]}: ${name(edge.from)} to ${name(edge.to)}`;
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG line cannot be a <button>
    <g
      className={`um__edge um__edge--${edge.kind} um__edge--${edge.health}${dim ? " um__edge--dim" : ""}${selected ? " um__edge--selected" : ""}`}
      role="button"
      tabIndex={0}
      aria-label={title}
      aria-pressed={selected}
      onPointerDown={onPick}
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

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Keeps part of the fleet on screen however far it is panned or zoomed. */
export function clampView(
  v: View,
  size: { w: number; h: number },
  base: number,
  box: Box,
): View {
  const k = Math.min(MAX_K, Math.max(MIN_K, v.k));
  const halfW = (box.w * base * k) / 2;
  const halfH = (box.h * base * k) / 2;
  const limX = Math.max(0, size.w / 2 + halfW - 140);
  const limY = Math.max(0, size.h / 2 + halfH - 140);
  return {
    k,
    x: Math.min(limX, Math.max(-limX, v.x)),
    y: Math.min(limY, Math.max(-limY, v.y)),
  };
}

/** A mouse wheel zooms; a trackpad's two-finger scroll pans, its pinch zooms. */
export function wheelZooms(e: {
  ctrlKey: boolean;
  metaKey: boolean;
  deltaMode: number;
  deltaX: number;
  deltaY: number;
}): boolean {
  if (e.ctrlKey || e.metaKey || e.deltaMode !== 0) return true;
  return e.deltaX === 0 && Math.abs(e.deltaY) >= 50;
}

const FIT: View = { x: 0, y: 0, k: 1 };

type Badge = "live" | "sample" | "down" | "denied";
const BADGE_LABEL: Record<Badge, string> = {
  live: "live",
  sample: "sample",
  down: "unreachable",
  denied: "no access",
};

/** True when at least one point lands inside the visible area. */
export function anyOnScreen(
  points: Point[],
  place: (p: Point) => Point,
  size: { w: number; h: number },
  margin = 24,
): boolean {
  return points.some((p) => {
    const s = place(p);
    return (
      s.x >= margin &&
      s.x <= size.w - margin &&
      s.y >= margin &&
      s.y <= size.h - margin
    );
  });
}

export function MapView() {
  const {
    fleet,
    clients,
    now,
    selected,
    select,
    source,
    fleetError,
    reach,
    reachedAt,
    refreshFleet,
  } = useDevicesState();
  const [adding, setAdding] = useState(false);
  const svgRef = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 900, h: 560 });
  const [view, setView] = useState<View>(FIT);
  const [edgeId, setEdgeId] = useState<string | null>(null);
  const [moved, setMoved] = useState<Record<string, Point>>(() =>
    readJson(POSITIONS_KEY, {}),
  );
  const [hidden, setHidden] = useState<EdgeKind[]>(() =>
    readJson(HIDDEN_KEY, []),
  );
  const drag = useRef<{
    target: Target;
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
  const [settled, setSettled] = useState(moved);
  const box = useMemo(
    () =>
      bounds(
        topo.nodes.map(
          (n) => settled[n.id] ?? placed.get(n.id) ?? { x: 0, y: 0 },
        ),
        90,
      ),
    [topo.nodes, placed, settled],
  );
  const at = (id: string): Point | undefined => moved[id] ?? placed.get(id);
  const name = (id: string) => topo.nodes.find((n) => n.id === id)?.name ?? id;

  const selectedNode = topo.nodes.find((n) => n.id === selected) ?? null;
  const selectedEdge = topo.edges.find((e) => e.id === edgeId) ?? null;
  const inspecting = selectedNode !== null || selectedEdge !== null || adding;
  const manageable = source === "live" && reach === "ok";
  const panelShift =
    inspecting && size.w > 640 ? -Math.min(180, size.w * 0.2) : 0;
  const base = Math.min(1.4, size.w / box.w, (size.h - 90) / (box.h + 40)) || 1;
  const scale = base * view.k;
  const centre = { x: size.w / 2 + panelShift, y: size.h / 2 - 10 };

  const latest = useRef({ size, base, box, centre });
  latest.current = { size, base, box, centre };
  const tween = useRef(0);
  const movedRef = useRef(moved);
  movedRef.current = moved;

  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    // Older WebKit sizes an observed <svg> by its contents' bounding box, so
    // watch the container and read the svg's layout box instead.
    const ro =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            const rect = el.getBoundingClientRect();
            setSize({ w: rect.width, h: rect.height });
            cancelAnimationFrame(tween.current);
            setView(FIT);
          });
    if (el.parentElement) ro?.observe(el.parentElement);
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      cancelAnimationFrame(tween.current);
      const { size: s, base: b, box: bx, centre: c } = latest.current;
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left - c.x;
      const py = e.clientY - rect.top - c.y;
      setView((v) => {
        if (!wheelZooms(e)) {
          return clampView(
            { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY },
            s,
            b,
            bx,
          );
        }
        const k = Math.min(
          MAX_K,
          Math.max(MIN_K, v.k * Math.exp(-e.deltaY * 0.002)),
        );
        const f = k / v.k;
        return clampView(
          { k, x: px - (px - v.x) * f, y: py - (py - v.y) * f },
          s,
          b,
          bx,
        );
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      ro?.disconnect();
      el.removeEventListener("wheel", onWheel);
      cancelAnimationFrame(tween.current);
    };
  }, []);

  const viewRef = useRef(view);
  viewRef.current = view;
  const fitView = useCallback(() => {
    cancelAnimationFrame(tween.current);
    const from = viewRef.current;
    const still =
      typeof window.matchMedia !== "function" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still || typeof requestAnimationFrame !== "function") {
      setView(FIT);
      return;
    }
    const t0 = performance.now();
    const step = (t: number) => {
      const u = Math.min(1, (t - t0) / 320);
      const e = 1 - (1 - u) ** 3;
      setView({
        k: from.k + (FIT.k - from.k) * e,
        x: from.x * (1 - e),
        y: from.y * (1 - e),
      });
      if (u < 1) tween.current = requestAnimationFrame(step);
    };
    tween.current = requestAnimationFrame(step);
  }, []);

  const nodeKey = topo.nodes.map((n) => n.id).join("|");
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit only when the set of machines changes
  useEffect(() => {
    cancelAnimationFrame(tween.current);
    setView(FIT);
  }, [nodeKey]);

  const place = (p: Point): Point => ({
    x: centre.x + view.x + scale * (p.x - box.x),
    y: centre.y + view.y + scale * (p.y - box.y),
  });
  const lost =
    topo.nodes.length > 0 &&
    !anyOnScreen(
      topo.nodes.flatMap((n) => {
        const p = at(n.id);
        return p ? [p] : [];
      }),
      place,
      size,
    );
  useEffect(() => {
    if (!lost) return;
    const timer = setTimeout(() => {
      if (!drag.current) fitView();
    }, 900);
    return () => clearTimeout(timer);
  }, [lost, fitView]);

  const reset = () => {
    setMoved({});
    setSettled({});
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

  const pickNode = (id: string | null) => {
    setEdgeId(null);
    if (id !== null) setAdding(false);
    select(id);
  };

  const pickEdge = (id: string | null) => {
    select(null);
    if (id !== null) setAdding(false);
    setEdgeId(id);
  };

  const openAdding = () => {
    select(null);
    setEdgeId(null);
    setAdding(true);
  };

  const down = (e: ReactPointerEvent, target: Target) => {
    e.stopPropagation();
    cancelAnimationFrame(tween.current);
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    const p = target?.kind === "node" ? at(target.id) : null;
    drag.current = {
      target,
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
    if (d.travelled < 4) return;
    if (d.target?.kind === "node") {
      const id = d.target.id;
      setMoved((prev) => ({
        ...prev,
        [id]: { x: d.origin.x + dx / scale, y: d.origin.y + dy / scale },
      }));
    } else {
      setView((v) =>
        clampView(
          { ...v, x: d.origin.x + dx, y: d.origin.y + dy },
          size,
          base,
          box,
        ),
      );
    }
  };

  const up = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const t = d.target;
    if (d.travelled < 4) {
      if (t?.kind === "node") pickNode(selected === t.id ? null : t.id);
      else if (t?.kind === "edge") pickEdge(edgeId === t.id ? null : t.id);
      else pickNode(null);
    } else if (t?.kind === "node") {
      const now = movedRef.current;
      localStorage.setItem(POSITIONS_KEY, JSON.stringify(now));
      setSettled(now);
    }
  };

  const zoomBy = (f: number) =>
    setView((v) =>
      clampView({ k: v.k * f, x: v.x * f, y: v.y * f }, size, base, box),
    );

  const focus = selected ?? null;
  const touching = (e: MapEdge) =>
    selectedEdge
      ? e.id === selectedEdge.id
      : focus === null || e.from === focus || e.to === focus;
  const neighbours = new Set(
    selectedEdge
      ? [selectedEdge.from, selectedEdge.to]
      : focus
        ? topo.edges
            .filter((e) => e.from === focus || e.to === focus)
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
  const reporting = topo.nodes.some((n) => n.host);
  const badge: Badge =
    reach === "unreachable" ? "down" : reach === "denied" ? "denied" : source;
  const anyFocus = selectedEdge !== null || focus !== null;

  return (
    <div className={`um${inspecting ? " um--inspecting" : ""}`}>
      <svg
        ref={svgRef}
        className="um__plane"
        role="application"
        aria-label="Umbra map: every machine and the traffic between them. Drag to pan, scroll or pinch to zoom, drag a machine to move it, click a machine or a line for details, double-click to fit."
        onPointerDown={(e) => down(e, null)}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onDoubleClick={fitView}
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
          transform={`translate(${centre.x + view.x} ${centre.y + view.y}) scale(${scale}) translate(${-box.x} ${-box.y})`}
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
                selected={edgeId === e.id}
                name={name}
                onPick={(ev) => down(ev, { kind: "edge", id: e.id })}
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
            const dim = anyFocus && focus !== n.id && !neighbours.has(n.id);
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
                onPointerDown={(e) => down(e, { kind: "node", id: n.id })}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter" || ev.key === " ") {
                    ev.preventDefault();
                    pickNode(selected === n.id ? null : n.id);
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
        <span className={`um__source um__source--${badge}`}>
          {BADGE_LABEL[badge]}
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
        {manageable && (
          <button type="button" className="um__add" onClick={openAdding}>
            + Add machine
          </button>
        )}
      </div>

      <div className="um__notices">
        {fleetError && (
          <p className="um__notice um__notice--bad" role="alert">
            {fleetError}
          </p>
        )}
        {reach === "unreachable" && (
          <p className="um__notice">
            {source === "live" && reachedAt
              ? `Showing what it last reported, ${ago(new Date(reachedAt).toISOString(), now)}.`
              : "Showing the sample fleet until it answers."}
          </p>
        )}
        {source === "sample" && reach === "ok" && (
          <p className="um__notice">
            Sample fleet. Live machines appear once this server has Umbra.
          </p>
        )}
        {source === "live" && reach === "ok" && !reporting && (
          <p className="um__notice">
            No machine reports yet. Use + Add machine to install Umbra on one.
          </p>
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
        <NodeInspector
          node={selectedNode}
          edges={topo.edges.filter(
            (e) => e.from === selectedNode.id || e.to === selectedNode.id,
          )}
          name={name}
          now={now}
          onEdge={pickEdge}
          onClose={() => pickNode(null)}
          onRevoked={
            manageable
              ? () => {
                  pickNode(null);
                  refreshFleet();
                }
              : null
          }
        />
      )}
      {adding && <AddMachinePanel now={now} onClose={() => setAdding(false)} />}
      {selectedEdge && (
        <EdgeInspector
          edge={selectedEdge}
          nodes={topo.nodes}
          devices={clients.byHost.get(selectedEdge.from) ?? []}
          now={now}
          onNode={pickNode}
          onClose={() => pickEdge(null)}
        />
      )}
    </div>
  );
}

function NodeInspector({
  node,
  edges,
  name,
  now,
  onEdge,
  onClose,
  onRevoked,
}: {
  node: MapNode;
  edges: MapEdge[];
  name: (id: string) => string;
  now: number;
  onEdge: (id: string) => void;
  onClose: () => void;
  /** Null when this app can't manage the fleet (sample or unreachable). */
  onRevoked: (() => void) | null;
}) {
  const host: Host | null = node.host;
  return (
    <Panel
      kicker={node.hub ? "penumbra server" : (host?.kind ?? "")}
      label={`${node.name} details`}
      onClose={onClose}
    >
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
            const checked = e.link ? (e.link.ab ?? e.link.ba) : null;
            return (
              <li key={e.id}>
                <button
                  type="button"
                  className={`um__wire-row um__wire-row--${e.kind}`}
                  onClick={() => onEdge(e.id)}
                >
                  <span className="um__key-line" />
                  <span className="um__wire-name">{name(other)}</span>
                  <span className="um__wire-kind">{EDGE_LABEL[e.kind]}</span>
                  <span
                    className={`um__wire-state um__wire-state--${e.health}`}
                  >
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
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {host?.monitored && onRevoked && (
        <RevokeAgent hostId={host.id} name={node.name} onRevoked={onRevoked} />
      )}
    </Panel>
  );
}

const ms = (v: number | null) =>
  v === null ? "no answer" : `${Math.round(v)} ms`;

function EdgeInspector({
  edge,
  nodes,
  devices,
  now,
  onNode,
  onClose,
}: {
  edge: MapEdge;
  nodes: MapNode[];
  devices: Device[];
  now: number;
  onNode: (id: string) => void;
  onClose: () => void;
}) {
  const from = nodes.find((n) => n.id === edge.from);
  const to = nodes.find((n) => n.id === edge.to);
  const end = (n: MapNode | undefined) =>
    n ? (
      <button type="button" className="um__end" onClick={() => onNode(n.id)}>
        {n.name}
      </button>
    ) : null;
  const sides = edge.link
    ? [edge.link.ab, edge.link.ba].filter((l) => l !== null)
    : [];
  const host = from?.host ?? null;

  return (
    <Panel
      kicker={EDGE_LABEL[edge.kind]}
      label={`${EDGE_LABEL[edge.kind]} details`}
      onClose={onClose}
    >
      <p className="um__ends">
        {end(from)}
        <span className={`um__ends-line um__wire-row--${edge.kind}`}>
          <span className="um__key-line" />
        </span>
        {end(to)}
      </p>
      <dl className="um__facts">
        <dt>State</dt>
        <dd className={`um__wire-state--${edge.health}`}>
          {edge.kind === "runs-on"
            ? "hosted"
            : edge.health === "good"
              ? "healthy"
              : edge.health}
        </dd>
        {edge.kind === "umbra" && host && (
          <>
            <dt>Last report</dt>
            <dd>{host.lastSeenAt ? ago(host.lastSeenAt, now) : "never"}</dd>
            <dt>Agent</dt>
            <dd>{host.monitored?.agentVersion ?? "none"}</dd>
            <dt>Enrolled</dt>
            <dd>
              {host.monitored
                ? new Date(host.monitored.enrolledAt).toLocaleDateString()
                : "no"}
            </dd>
          </>
        )}
        {edge.kind === "runs-on" && (
          <>
            <dt>Guest</dt>
            <dd>{from?.name}</dd>
            <dt>Host</dt>
            <dd>{to?.name}</dd>
          </>
        )}
      </dl>
      {sides.length > 0 && (
        <table className="um__probe">
          <thead>
            <tr>
              <th scope="col">Measured from</th>
              <th scope="col">Latency</th>
              <th scope="col">Jitter</th>
              <th scope="col">Loss</th>
              <th scope="col">When</th>
            </tr>
          </thead>
          <tbody>
            {sides.map((l) => (
              <tr key={l.fromHostId}>
                <td>{nodes.find((n) => n.id === l.fromHostId)?.name}</td>
                <td>{ms(l.latencyMs)}</td>
                <td>{l.jitterMs === null ? "–" : `${l.jitterMs} ms`}</td>
                <td>{l.lossPct}%</td>
                <td>{ago(l.receivedAt, now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {edge.kind === "penumbra" && devices.length > 0 && (
        <ul className="um__wires" aria-label="Penumbra clients">
          {devices.map((d) => (
            <li key={d.id} className="um__client-row">
              <span className="um__wire-name">{d.label}</span>
              <span className="um__wire-kind">{client(d) ?? ""}</span>
              <span className="um__wire-ago">
                {d.lastSeenAt ? ago(d.lastSeenAt, now) : "never"}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
