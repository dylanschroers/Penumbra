import {
  type FailoverServer,
  getFailoverServers,
  getServerUrl,
} from "../serverAddress";

// Decides when sync should move to another server in the failover list. It
// only acts while the current server is in the list, so an address picked by
// hand stays put.

/** Two failed rounds at the 15 s interval, about 30 s. */
export const FAILED_ROUNDS = 2;
export const RETURN_CHECK_MS = 60_000;

export interface FailoverDeps {
  list: () => FailoverServer[];
  current: () => string;
  probe: (url: string) => Promise<boolean>;
  now: () => number;
}

export async function probeHealth(url: string): Promise<boolean> {
  try {
    const res = await fetch(`${url}/health`, {
      signal: AbortSignal.timeout(3_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function createFailover(deps: FailoverDeps) {
  let failures = 0;
  let lastReturnCheck = Number.NEGATIVE_INFINITY;

  async function firstHealthy(
    candidates: FailoverServer[],
  ): Promise<FailoverServer | null> {
    for (const server of candidates) {
      if (await deps.probe(server.url)) return server;
    }
    return null;
  }

  /** The server to switch to after a round, or null to stay. */
  return async function afterRound(
    ok: boolean,
  ): Promise<FailoverServer | null> {
    const list = deps.list();
    const at = list.findIndex((s) => s.url === deps.current());
    if (list.length < 2 || at < 0) {
      failures = 0;
      return null;
    }
    if (!ok) {
      failures += 1;
      if (failures < FAILED_ROUNDS) return null;
      const next = await firstHealthy(list.filter((_, i) => i !== at));
      if (next) failures = 0;
      return next;
    }
    failures = 0;
    if (at === 0 || deps.now() - lastReturnCheck < RETURN_CHECK_MS) return null;
    lastReturnCheck = deps.now();
    return firstHealthy(list.slice(0, at));
  };
}

export const afterRound = createFailover({
  list: getFailoverServers,
  current: getServerUrl,
  probe: probeHealth,
  now: () => Date.now(),
});
