import { useCallback, useEffect, useState } from "react";
import { fetchOdds, type OddsFetched } from "./arbs";
import { asOfLabel } from "./coinbase";

export type OddsState = OddsFetched | { kind: "loading" };

export function useOdds() {
  const [state, setState] = useState<OddsState>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const load = useCallback(async (refresh: boolean) => {
    setBusy(true);
    setState(await fetchOdds(refresh));
    setBusy(false);
  }, []);
  useEffect(() => {
    void load(false);
  }, [load]);
  return {
    state,
    busy,
    refresh: () => void load(true),
    snapshot: state.kind === "ready" ? state.snapshot : null,
  };
}

export function OddsStatus({ odds }: { odds: ReturnType<typeof useOdds> }) {
  const { snapshot, busy, refresh } = odds;
  return (
    <p className="fin__sub fin__form-note">
      {snapshot
        ? [
            `As of ${asOfLabel(snapshot.asOf)}`,
            `${snapshot.events} games across ${snapshot.books.length} books`,
            snapshot.quota.remaining === null
              ? null
              : `${snapshot.quota.remaining} feed credits left`,
          ]
            .filter(Boolean)
            .join(" · ")
        : " "}
      <button
        type="button"
        className="fin__link fin__arb-refresh"
        disabled={busy}
        onClick={refresh}
      >
        {busy ? "Checking…" : "Refresh"}
      </button>
    </p>
  );
}

export function OddsNotes({ odds }: { odds: ReturnType<typeof useOdds> }) {
  const { state, snapshot } = odds;
  return (
    <>
      {state.kind === "loading" && <p className="fin__empty">Checking odds…</p>}
      {state.kind === "off" && (
        <p className="fin__empty">
          No odds feed on this server. Save a key from The Odds API in a file
          only the server can read (chmod 600) and set PENUMBRA_ODDS_KEY_FILE to
          its path.
        </p>
      )}
      {state.kind === "error" && (
        <p className="fin__empty" role="alert">
          Couldn't get odds: {state.message}
        </p>
      )}
      {snapshot && snapshot.skipped.length > 0 && (
        <p className="fin__sub" role="note">
          Skipped {snapshot.skipped.map((s) => s.sport).join(", ")}:{" "}
          {snapshot.skipped[0]?.reason}
        </p>
      )}
    </>
  );
}
