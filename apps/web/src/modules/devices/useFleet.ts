import { type Fleet, fleet as fleetSchema } from "@penumbra/shared";
import { useEffect, useState } from "react";
import { ApiError, api, getServerUrl } from "../../api";

/**
 * "live": the server's `/umbra/fleet`. "sample": the server has no Umbra (an
 * older server) or none has answered yet, so the module draws its sample.
 */
export type FleetSource = "live" | "sample";

/**
 * "pending": no answer yet. "ok": the last poll got an answer. "unreachable":
 * the last poll got no answer at all. "denied": the server refused this app.
 */
export type FleetReach = "pending" | "ok" | "unreachable" | "denied";

export interface FleetFeed {
  source: FleetSource;
  live: Fleet | null;
  error: string | null;
  reach: FleetReach;
  /** When the server last answered `/umbra/fleet` with a fleet. */
  reachedAt: number | null;
}

/** Fetched again each time `now` or `poll` moves. */
export function useFleet(now: number, poll = 0): FleetFeed {
  const [feed, setFeed] = useState<FleetFeed>({
    source: "sample",
    live: null,
    error: null,
    reach: "pending",
    reachedAt: null,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` and `poll` are the poll ticks.
  useEffect(() => {
    let current = true;
    api<unknown>("/umbra/fleet")
      .then((body) => {
        if (!current) return;
        const parsed = fleetSchema.safeParse(body);
        setFeed((prev) =>
          parsed.success
            ? {
                source: "live",
                live: parsed.data,
                error: null,
                reach: "ok",
                reachedAt: Date.now(),
              }
            : {
                ...prev,
                reach: "ok",
                error: "The server sent a fleet this app can't read.",
              },
        );
      })
      .catch((err: unknown) => {
        if (!current) return;
        if (err instanceof ApiError && err.status === 404) {
          setFeed((prev) => ({
            ...prev,
            source: "sample",
            live: null,
            error: null,
            reach: "ok",
          }));
          return;
        }
        if (!(err instanceof ApiError)) {
          setFeed((prev) => ({
            ...prev,
            reach: "unreachable",
            error: `Can't reach the server at ${getServerUrl()}.`,
          }));
          return;
        }
        const denied = err.status === 401 || err.status === 403;
        setFeed((prev) => ({
          ...prev,
          reach: denied ? "denied" : "ok",
          error: denied
            ? "This app has no access to the server yet. Paste a device token in the server settings."
            : err.message,
        }));
      });
    return () => {
      current = false;
    };
  }, [now, poll]);

  return feed;
}
