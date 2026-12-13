import { type Fleet, fleet as fleetSchema } from "@penumbra/shared";
import { useEffect, useState } from "react";
import { ApiError, api } from "../../api";

/**
 * "live": the server's `/umbra/fleet`. "sample": the server has no Umbra (an
 * older server) or none has answered yet, so the module draws its sample.
 */
export type FleetSource = "live" | "sample";

export interface FleetFeed {
  source: FleetSource;
  live: Fleet | null;
  error: string | null;
}

/** Fetched again each time `now` moves, which the module ticks. */
export function useFleet(now: number): FleetFeed {
  const [feed, setFeed] = useState<FleetFeed>({
    source: "sample",
    live: null,
    error: null,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` is the poll tick.
  useEffect(() => {
    let current = true;
    api<unknown>("/umbra/fleet")
      .then((body) => {
        if (!current) return;
        const parsed = fleetSchema.safeParse(body);
        setFeed((prev) =>
          parsed.success
            ? { source: "live", live: parsed.data, error: null }
            : {
                ...prev,
                error: "The server sent a fleet this app can't read.",
              },
        );
      })
      .catch((err: unknown) => {
        if (!current) return;
        if (err instanceof ApiError && err.status === 404) {
          setFeed({ source: "sample", live: null, error: null });
          return;
        }
        const message =
          err instanceof ApiError && (err.status === 401 || err.status === 403)
            ? "this app has no access to the server yet. Paste a device token in the server settings."
            : err instanceof Error
              ? err.message
              : String(err);
        setFeed((prev) => ({ ...prev, error: message }));
      });
    return () => {
      current = false;
    };
  }, [now]);

  return feed;
}
