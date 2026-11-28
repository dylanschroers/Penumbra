// Picks the engine the agent module talks to — see docs/AGENT_DESIGN.md →
// "Deployment tiers". Nothing above this file knows which backend answered.
//
// This file is the composition root: LocalEngine stays free of app imports (its
// tools are injected, which is what keeps it testable), and the wiring to the
// client store happens here instead.

import type {
  AgentEvent,
  AgentStatus,
  ChatMessage,
  ClientTools,
  Engine,
  ToolBindings,
} from "@penumbra/shared";
import {
  AGENT_MAX_TOKENS_LOCAL,
  composeSystem,
  migrateStorageKey,
  STORAGE_NAMESPACE,
} from "@penumbra/shared";
import { cachedMaxTokens, cachedPersona } from "../agent/prompt";
import { runTool, toolSpecs } from "../agent/tools";
import { LocalEngine } from "./LocalEngine";
import { RemoteEngine } from "./RemoteEngine";

// The engine types are shared with the server (docs/AGENT_DESIGN.md → The engine abstraction);
// re-exported here so app code keeps importing them from one place.
export type {
  AgentEvent,
  AgentState,
  AgentStatus,
  ChatMessage,
  ChatRole,
  Engine,
  ToolBindings,
} from "@penumbra/shared";
export { LocalEngine, type LocalEngineConfig } from "./LocalEngine";
export { RemoteEngine, type RemoteEngineConfig } from "./RemoteEngine";

/** Tier 0 runs tools in the browser, against the client's own store. Tier 1
 *  binds nothing here — the server owns its own tools.
 *
 *  `system` is a getter, not a value: runAgent reads it at the start of every
 *  turn, so an edited persona takes effect on the next message rather than the
 *  next reload. Freezing it here is what would make the two tiers drift. */
const clientBindings: ToolBindings = {
  tools: toolSpecs,
  get system() {
    return composeSystem(cachedPersona());
  },
  runTool,
};

/** The backends the chat can route to (docs/AGENT_DESIGN.md → deployment tiers):
 *  `native` is the embedded llama-server on this device, `local` the
 *  self-hosted Penumbra server on the LAN or VPN. `cloud` is a placeholder
 *  until a hosted provider is wired up. */
export type ProviderKind = "native" | "local" | "cloud";

export interface ProviderInfo {
  id: ProviderKind;
  label: string;
  hint: string;
  /** False = not wired up yet; the selector shows it disabled. */
  available: boolean;
}

export const PROVIDERS: readonly ProviderInfo[] = [
  {
    id: "native",
    label: "Native",
    hint: "On this device: embedded llama-server, works offline",
    available: true,
  },
  {
    id: "local",
    label: "Local",
    hint: "Self-hosted: your Penumbra server on the LAN or VPN",
    available: true,
  },
  {
    id: "cloud",
    label: "Cloud",
    hint: "Hosted frontier model: coming soon",
    available: false,
  },
];

const PROVIDER_KEY = `${STORAGE_NAMESPACE}.provider.v2`;
// v1 called the embedded model "local" and the Penumbra server "server".
const V1_PROVIDER_KEY = `${STORAGE_NAMESPACE}.provider.v1`;
const LEGACY_PROVIDER_KEY = "penumbra.provider";
const FROM_V1: Record<string, ProviderKind> = {
  local: "native",
  server: "local",
  cloud: "cloud",
};

/** Delegates every call to whichever provider is currently selected. Switching is
 *  instant — it just flips a pointer; no connection opens until getStatus/runAgent. */
class SwitchableEngine implements Engine {
  private current: ProviderKind;

  constructor(
    private readonly engines: Partial<Record<ProviderKind, Engine>>,
    initial: ProviderKind,
  ) {
    // Fall back to native if the persisted choice isn't wired up (e.g. "cloud").
    this.current = engines[initial] ? initial : "native";
  }

  get provider(): ProviderKind {
    return this.current;
  }

  /** Switch providers (persisted). Unavailable ones (no engine) are ignored. */
  setProvider(kind: ProviderKind): void {
    if (!this.engines[kind]) return;
    this.current = kind;
    try {
      localStorage.setItem(PROVIDER_KEY, kind);
    } catch {
      // Non-fatal: the choice just won't persist across reloads.
    }
  }

  private active(): Engine {
    const active = this.engines[this.current];
    if (!active)
      throw new Error(`Provider "${this.current}" is not available.`);
    return active;
  }

  getStatus(): Promise<AgentStatus> {
    return this.active().getStatus();
  }

  async *runAgent(
    messages: ChatMessage[],
    signal?: AbortSignal,
    clientTools?: ClientTools,
  ): AsyncGenerator<AgentEvent> {
    yield* this.active().runAgent(messages, signal, clientTools);
  }
}

function loadProvider(): ProviderKind {
  migrateStorageKey(LEGACY_PROVIDER_KEY, V1_PROVIDER_KEY);
  try {
    const saved = localStorage.getItem(PROVIDER_KEY);
    if (saved === "native" || saved === "local" || saved === "cloud") {
      return saved;
    }
    const v1 = FROM_V1[localStorage.getItem(V1_PROVIDER_KEY) ?? ""];
    if (v1) {
      localStorage.setItem(PROVIDER_KEY, v1);
      localStorage.removeItem(V1_PROVIDER_KEY);
      return v1;
    }
  } catch {
    // ignore — fall through to the default
  }
  return "native";
}

function createEngine(): SwitchableEngine {
  const native = new LocalEngine({
    bindings: clientBindings,
    // A function, not a value: this engine is built once at module load, so a
    // cap read here would be whatever it was at page load forever. Same reason
    // `system` above is a getter.
    maxTokens: () => cachedMaxTokens() ?? AGENT_MAX_TOKENS_LOCAL,
  });
  // No address or bearer passed: both come from ../serverAddress, read per
  // request, so the status pill moves Tier-1 chat along with everything else.
  const local = new RemoteEngine();
  return new SwitchableEngine({ native, local }, loadProvider());
}

const switchable = createEngine();

/** The engine the agent module uses. Construction is cheap — no connection is
 *  opened until getStatus() or runAgent() is called. */
export const engine: Engine = switchable;

/** The provider the chat is currently routed to. */
export function getProvider(): ProviderKind {
  return switchable.provider;
}

/** Route the chat to a different provider (persisted; unavailable ones no-op). */
export function setProvider(kind: ProviderKind): void {
  switchable.setProvider(kind);
}
