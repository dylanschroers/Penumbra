import type {
  RuntimeEndpoint,
  RuntimeModel,
  RuntimeState,
} from "@penumbra/shared";
import { type FormEvent, useEffect, useState } from "react";
import type { Runtime } from "./useRuntime";
import "./compute.css";

// The chat pill's panel on the Rust server: endpoints, their models, and which
// one chat uses. Keys are write-only, as in the Studio panel.

const REACH_LABEL: Record<RuntimeEndpoint["state"], string> = {
  ready: "ready",
  unauthorized: "key rejected",
  unreachable: "not answering",
  not_openai: "not an OpenAI API",
};

const SOURCE: Record<RuntimeEndpoint["kind"], string> = {
  managed: "llama.cpp on the server",
  remote: "added here",
  gateway: "from the server environment",
  studio: "Unsloth Studio",
};

const MODEL_LABEL: Record<RuntimeModel["status"], string> = {
  unloaded: "not loaded",
  loading: "loading…",
  loaded: "loaded",
  failed: "failed to load",
};

function isChat(state: RuntimeState, endpoint: string, model: string | null) {
  const chat = state.effectiveChat;
  return chat.endpoint === endpoint && chat.model === model;
}

function Supervisor({ runtime }: { runtime: Runtime }) {
  const supervisor = runtime.state?.supervisor;
  if (!supervisor) return null;
  const running =
    supervisor.state === "ready" || supervisor.state === "starting";
  return (
    <div className="ct__launch">
      <span className="ct__launch-note">
        llama-server is {supervisor.state}
        {supervisor.restarts > 0 ? `, restarted ${supervisor.restarts}×` : ""}
      </span>
      <button
        type="button"
        onClick={() => void (running ? runtime.stop() : runtime.start())}
      >
        {running ? "Stop" : "Start"}
      </button>
      {supervisor.state === "crashed" && supervisor.log.length > 0 && (
        <pre className="ct__log">{supervisor.log.join("\n")}</pre>
      )}
    </div>
  );
}

function Models({
  endpoint,
  runtime,
  state,
}: {
  endpoint: RuntimeEndpoint;
  runtime: Runtime;
  state: RuntimeState;
}) {
  const inventory = runtime.models[endpoint.id];
  const managed = endpoint.kind === "managed";
  const { refreshModels } = runtime;

  useEffect(() => {
    if (endpoint.state === "ready") void refreshModels(endpoint.id);
  }, [endpoint.state, endpoint.id, refreshModels]);

  if (endpoint.state !== "ready") return null;
  if (!inventory) return <p className="ct__hint">Reading models…</p>;

  return (
    <div className="ct__models">
      <span className="ct__models-label">Models</span>
      {inventory.inventoryError && (
        <p className="ct__hint">{inventory.inventoryError}</p>
      )}
      {inventory.models.length === 0 && !inventory.inventoryError && (
        <p className="ct__hint">
          {managed
            ? "No models in the models folder."
            : "This endpoint lists no models."}
        </p>
      )}
      <ul className="ct__model-list">
        {inventory.models.map((model) => {
          const chosen = isChat(state, endpoint.id, model.id);
          return (
            <li key={model.id} className="ct__model">
              <span className="ct__model-id">{model.id}</span>
              {managed && (
                <span className={`ct__badge ct__badge--${model.status}`}>
                  {MODEL_LABEL[model.status]}
                </span>
              )}
              {managed &&
                (model.status === "loaded" || model.status === "loading" ? (
                  <button
                    type="button"
                    onClick={() => void runtime.unload(endpoint.id, model.id)}
                  >
                    Unload
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => void runtime.load(endpoint.id, model.id)}
                  >
                    Load
                  </button>
                ))}
              <button
                type="button"
                disabled={chosen}
                aria-pressed={chosen}
                onClick={() => void runtime.assignChat(endpoint.id, model.id)}
              >
                {chosen ? "Chat uses this" : "Use for chat"}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function RemoteForm({
  endpoint,
  runtime,
}: {
  endpoint: RuntimeEndpoint;
  runtime: Runtime;
}) {
  const [baseURL, setBaseURL] = useState("");
  const [apiKey, setApiKey] = useState("");

  function onSave(event: FormEvent) {
    event.preventDefault();
    void runtime
      .updateEndpoint(endpoint.id, {
        ...(baseURL.trim() ? { baseURL: baseURL.trim() } : {}),
        ...(apiKey ? { apiKey } : {}),
      })
      .then(() => {
        setBaseURL("");
        setApiKey("");
      });
  }

  return (
    <form className="ct__form" onSubmit={onSave}>
      <input
        aria-label={`${endpoint.label} URL`}
        placeholder={endpoint.baseURL}
        value={baseURL}
        onChange={(e) => setBaseURL(e.target.value)}
      />
      <input
        aria-label={`${endpoint.label} API key`}
        type="password"
        placeholder={
          endpoint.hasKey
            ? "Key set. Type a new one to replace it"
            : "No key set"
        }
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
      />
      <div className="ct__actions">
        <button type="submit" disabled={!baseURL.trim() && !apiKey}>
          Save
        </button>
        <button
          type="button"
          onClick={() => void runtime.removeEndpoint(endpoint.id)}
        >
          Remove
        </button>
      </div>
    </form>
  );
}

function EndpointCard({
  endpoint,
  runtime,
  state,
}: {
  endpoint: RuntimeEndpoint;
  runtime: Runtime;
  state: RuntimeState;
}) {
  const routed = endpoint.kind === "gateway" || endpoint.kind === "studio";
  const chosen = isChat(state, endpoint.id, null);
  return (
    <section className="ct__target" aria-label={endpoint.label}>
      <header className="ct__head">
        <span
          className={`ct__dot ct__dot--${endpoint.state}`}
          aria-hidden="true"
        />
        <span className="ct__name">{endpoint.label}</span>
        <span className="ct__state">{REACH_LABEL[endpoint.state]}</span>
      </header>
      <p className="ct__addr">
        {endpoint.baseURL}
        <span className="ct__meta"> · {SOURCE[endpoint.kind]}</span>
      </p>
      {endpoint.kind === "managed" && <Supervisor runtime={runtime} />}
      {routed ? (
        <div className="ct__actions">
          <button
            type="button"
            disabled={chosen}
            aria-pressed={chosen}
            onClick={() => void runtime.assignChat(endpoint.id, null)}
          >
            {chosen ? "Chat uses this" : "Use for chat"}
          </button>
        </div>
      ) : (
        <Models endpoint={endpoint} runtime={runtime} state={state} />
      )}
      {endpoint.editable && (
        <RemoteForm endpoint={endpoint} runtime={runtime} />
      )}
    </section>
  );
}

function AddRemote({ runtime }: { runtime: Runtime }) {
  const [label, setLabel] = useState("");
  const [baseURL, setBaseURL] = useState("");
  const [apiKey, setApiKey] = useState("");

  function onAdd(event: FormEvent) {
    event.preventDefault();
    void runtime
      .addEndpoint({
        label: label.trim(),
        baseURL: baseURL.trim(),
        ...(apiKey ? { apiKey } : {}),
      })
      .then(() => {
        setLabel("");
        setBaseURL("");
        setApiKey("");
      });
  }

  return (
    <form className="ct__form ct__roles" onSubmit={onAdd}>
      <span className="ct__roles-title">Add an OpenAI-compatible endpoint</span>
      <input
        aria-label="New endpoint name"
        placeholder="Name, e.g. GPU box"
        value={label}
        maxLength={40}
        onChange={(e) => setLabel(e.target.value)}
      />
      <input
        aria-label="New endpoint URL"
        placeholder="https://…"
        value={baseURL}
        onChange={(e) => setBaseURL(e.target.value)}
      />
      <input
        aria-label="New endpoint API key"
        type="password"
        placeholder="API key, if it needs one"
        value={apiKey}
        onChange={(e) => setApiKey(e.target.value)}
      />
      <div className="ct__actions">
        <button type="submit" disabled={!label.trim() || !baseURL.trim()}>
          Add
        </button>
      </div>
    </form>
  );
}

export function ModelsPanel({ runtime }: { runtime: Runtime }) {
  const state = runtime.state;
  if (!state) {
    return <p className="ct__loading">{runtime.error ?? "Loading…"}</p>;
  }
  const chat = state.effectiveChat;
  const chatLabel =
    state.endpoints.find((e) => e.id === chat.endpoint)?.label ?? "nothing";
  return (
    <div className="ct">
      <p className="ct__note">
        Chat uses {chatLabel}
        {chat.endpoint
          ? ` · ${chat.model ?? "whichever model it has loaded"}`
          : ""}
      </p>
      {state.endpoints.map((endpoint) => (
        <EndpointCard
          key={endpoint.id}
          endpoint={endpoint}
          runtime={runtime}
          state={state}
        />
      ))}
      <AddRemote runtime={runtime} />
      {runtime.error && <p className="ct__error">{runtime.error}</p>}
    </div>
  );
}
