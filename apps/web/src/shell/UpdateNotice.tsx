import { useEffect, useState } from "react";
import { isTauri, restartApp, updater, useUpdateState } from "./updater";

const CHECK_MS = 6 * 60 * 60_000;

/** Downloads a newer desktop build in the background, then offers a restart. */
export function UpdateNotice() {
  const state = useUpdateState();
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isTauri) return;
    void updater.run();
    const id = setInterval(() => void updater.run(), CHECK_MS);
    return () => clearInterval(id);
  }, []);

  if (state.phase !== "ready" || dismissed) return null;
  return (
    <div className="update-notice" role="status">
      <span>Penumbra {state.version} is ready.</span>
      <button type="button" onClick={() => void restartApp()}>
        Restart
      </button>
      <button type="button" onClick={() => setDismissed(true)}>
        Later
      </button>
    </div>
  );
}
