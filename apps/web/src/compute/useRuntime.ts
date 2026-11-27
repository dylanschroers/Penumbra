import type {
  AddEndpointInput,
  RuntimeModels,
  RuntimeState,
  UpdateEndpointInput,
} from "@penumbra/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api";

// The Rust server's llama.cpp compute API. A server without it (Node) answers
// 404, and the chat pill falls back to the Studio targets panel.

const POLL_MS = 5000;
const BUSY_POLL_MS = 1000;

export interface Runtime {
  /** null until the first answer; false on a server without /compute/runtime. */
  supported: boolean | null;
  state: RuntimeState | null;
  error: string | null;
  models: Record<string, RuntimeModels>;
  refreshModels: (endpoint: string) => Promise<void>;
  load: (endpoint: string, model: string) => Promise<void>;
  unload: (endpoint: string, model: string) => Promise<void>;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  addEndpoint: (input: AddEndpointInput) => Promise<void>;
  updateEndpoint: (id: string, input: UpdateEndpointInput) => Promise<void>;
  removeEndpoint: (id: string) => Promise<void>;
  assignChat: (endpoint: string, model: string | null) => Promise<void>;
}

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

export function useRuntime(enabled = true): Runtime {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [state, setState] = useState<RuntimeState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<Record<string, RuntimeModels>>({});
  const open = useRef(new Set<string>());

  const refreshModels = useCallback(async (endpoint: string) => {
    open.current.add(endpoint);
    try {
      const body = await api<RuntimeModels>(
        `/compute/endpoints/${encodeURIComponent(endpoint)}/models`,
      );
      setModels((prev) => ({ ...prev, [endpoint]: body }));
    } catch (err) {
      setModels((prev) => ({
        ...prev,
        [endpoint]: { models: [], inventoryError: message(err) },
      }));
    }
  }, []);

  const refresh = useCallback(async () => {
    try {
      setState(await api<RuntimeState>("/compute/runtime"));
      setSupported(true);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        setSupported(false);
        return;
      }
      setError(message(err));
    }
  }, []);

  const loading = Object.values(models).some((m) =>
    m.models.some((model) => model.status === "loading"),
  );
  const starting = state?.supervisor?.state === "starting";

  useEffect(() => {
    if (!enabled || supported === false) return;
    const tick = () => {
      if (document.hidden) return;
      void refresh();
      for (const endpoint of open.current) void refreshModels(endpoint);
    };
    tick();
    const id = setInterval(tick, loading || starting ? BUSY_POLL_MS : POLL_MS);
    return () => clearInterval(id);
  }, [enabled, supported, refresh, refreshModels, loading, starting]);

  const act = useCallback(
    async (path: string, init: RequestInit, endpoint?: string) => {
      try {
        await api(path, init);
        setError(null);
      } catch (err) {
        setError(message(err));
      }
      await refresh();
      if (endpoint) await refreshModels(endpoint);
    },
    [refresh, refreshModels],
  );

  const post = (body: unknown): RequestInit => ({
    method: "POST",
    body: JSON.stringify(body),
  });
  const path = (endpoint: string) =>
    `/compute/endpoints/${encodeURIComponent(endpoint)}`;

  return {
    supported,
    state,
    error,
    models,
    refreshModels,
    load: (endpoint, model) =>
      act(`${path(endpoint)}/models/load`, post({ model }), endpoint),
    unload: (endpoint, model) =>
      act(`${path(endpoint)}/models/unload`, post({ model }), endpoint),
    start: () => act("/compute/managed/start", { method: "POST" }),
    stop: () => act("/compute/managed/stop", { method: "POST" }),
    addEndpoint: (input) => act("/compute/endpoints", post(input)),
    updateEndpoint: (id, input) => act(path(id), post(input)),
    removeEndpoint: (id) => act(path(id), { method: "DELETE" }),
    assignChat: (endpoint, model) =>
      act("/compute/chat", post({ endpoint, model })),
  };
}
