import { type HostKind, hostKind } from "@penumbra/shared";
import { useState } from "react";
import { z } from "zod";
import { api, getServerUrl } from "../../api";
import { Panel } from "./panel";

const INSTALL_URL =
  "https://github.com/dylanschroers/Penumbra/releases/latest/download/umbra-install.sh";

const minted = z.object({
  code: z.string(),
  expiresAt: z.string(),
  pin: z.string().nullable().default(null),
  tlsPort: z.number().int().nullable().default(null),
});

export type MintedCode = z.infer<typeof minted>;

export type AgentLogin = { key: string; from: string };

const AGENT_KEY_KEY = "penumbra.umbra.agentKey";
const AGENT_FROM_KEY = "penumbra.umbra.agentFrom";

const SSH_KEY =
  /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-[a-z0-9]+|sk-[a-z0-9@.-]+) [A-Za-z0-9+/=]+( [^'"\\\n]*)?$/;
const SOURCES = /^[0-9A-Fa-f.:/,]+$/;

export const validAgentKey = (key: string) => SSH_KEY.test(key.trim());
export const validAgentFrom = (from: string) =>
  from.trim() === "" || SOURCES.test(from.trim());

const remembered = (key: string) => {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
};

const remember = (key: string, value: string) => {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {}
};

/**
 * The line to paste on the new machine. Over HTTPS when the server has it,
 * pinned to its key; otherwise plain HTTP, meant for ZeroTier only.
 */
export function installCommand(
  serverUrl: string,
  code: MintedCode,
  agent?: AgentLogin,
): string {
  const url = new URL(serverUrl);
  let target =
    code.pin && code.tlsPort
      ? `--server https://${url.hostname}:${code.tlsPort} --code ${code.code} --pin '${code.pin}'`
      : `--server ${url.origin} --code ${code.code} --allow-http`;
  if (agent && validAgentKey(agent.key) && validAgentFrom(agent.from)) {
    target += ` --agent-key '${agent.key.trim()}'`;
    if (agent.from.trim()) target += ` --agent-from ${agent.from.trim()}`;
  }
  return `curl -fsSL ${INSTALL_URL} | sudo sh -s -- ${target}`;
}

const minutesLeft = (expiresAt: string, now: number) =>
  Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 60_000));

export function AddMachinePanel({
  now,
  onClose,
}: {
  now: number;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<HostKind>("server");
  const [code, setCode] = useState<MintedCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [agentKey, setAgentKey] = useState(() => remembered(AGENT_KEY_KEY));
  const [agentFrom, setAgentFrom] = useState(() => remembered(AGENT_FROM_KEY));
  const keyBad = agentKey.trim() !== "" && !validAgentKey(agentKey);
  const fromBad = !validAgentFrom(agentFrom);

  const mint = async () => {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const parsed = minted.safeParse(
        await api<unknown>("/umbra/codes", {
          method: "POST",
          body: JSON.stringify({ kind }),
        }),
      );
      if (!parsed.success)
        throw new Error("The server sent a code this app can't read.");
      setCode(parsed.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const command = code
    ? installCommand(getServerUrl(), code, { key: agentKey, from: agentFrom })
    : null;
  const left = code
    ? minutesLeft(code.expiresAt, Math.max(now, Date.now()))
    : 0;

  const copy = async () => {
    if (!command) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Panel kicker="add a machine" label="Add a machine" onClose={onClose}>
      <p className="um__note">
        Umbra installs as a service and reports here. Make a code, then run the
        command on the new machine as an admin.
      </p>
      <div className="um__enrol">
        <label className="um__enrol-kind">
          <span>Kind</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as HostKind)}
          >
            {hostKind.options.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="um__action"
          disabled={busy}
          onClick={mint}
        >
          {code ? "New code" : "Make code"}
        </button>
      </div>
      <label className="um__enrol-field">
        <span>Agent SSH key (optional)</span>
        <input
          type="text"
          spellCheck={false}
          placeholder="ssh-ed25519 AAAA… adds an agent login (Linux)"
          value={agentKey}
          aria-invalid={keyBad}
          onChange={(e) => {
            setAgentKey(e.target.value);
            remember(AGENT_KEY_KEY, e.target.value.trim());
          }}
        />
      </label>
      <label className="um__enrol-field">
        <span>Only from (optional)</span>
        <input
          type="text"
          spellCheck={false}
          placeholder="10.144.167.228"
          value={agentFrom}
          aria-invalid={fromBad}
          onChange={(e) => {
            setAgentFrom(e.target.value);
            remember(AGENT_FROM_KEY, e.target.value.trim());
          }}
        />
      </label>
      {(keyBad || fromBad) && (
        <p className="um__note" role="alert">
          {keyBad
            ? "That isn't one SSH public key line, so the command leaves it out."
            : "Only from takes addresses or CIDRs, comma separated."}
        </p>
      )}
      {error && (
        <p className="um__notice um__notice--bad" role="alert">
          {error}
        </p>
      )}
      {code && command && (
        <>
          <pre className="um__command">{command}</pre>
          <div className="um__enrol">
            <button type="button" className="um__action" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
            <span className="um__note" role="status">
              {left > 0
                ? `Code ${code.code} works once, for ${left} more min.`
                : `Code ${code.code} has expired. Make a new one.`}
            </span>
          </div>
          {!code.pin && (
            <p className="um__note">
              This server has no HTTPS, so the agent reports over plain HTTP.
              Use it only across ZeroTier, which encrypts the path.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}

export function RevokeAgent({
  hostId,
  name,
  onRevoked,
}: {
  hostId: string;
  name: string;
  onRevoked: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revoke = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/umbra/agents/${encodeURIComponent(hostId)}`, {
        method: "DELETE",
      });
      onRevoked();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="um__revoke">
      {confirming ? (
        <>
          <p className="um__note">
            {name} stops reporting and leaves the map. Installing again needs a
            new code.
          </p>
          <div className="um__enrol">
            <button
              type="button"
              className="um__action um__action--bad"
              disabled={busy}
              onClick={revoke}
            >
              Revoke {name}
            </button>
            <button
              type="button"
              className="um__action"
              disabled={busy}
              onClick={() => setConfirming(false)}
            >
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button
          type="button"
          className="um__action"
          onClick={() => setConfirming(true)}
        >
          Revoke agent
        </button>
      )}
      {error && (
        <p className="um__notice um__notice--bad" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
