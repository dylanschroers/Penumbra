import { useEffect, useState } from "react";

const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const CHECK_MS = 6 * 60 * 60_000;

/** Downloads a newer desktop build in the background, then offers a restart. */
export function UpdateNotice() {
  const [ready, setReady] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (!isTauri) return;
    let live = true;
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      try {
        const { check } = await import("@tauri-apps/plugin-updater");
        const update = await check();
        if (!update || !live) return;
        await update.downloadAndInstall();
        if (live) setReady(update.version);
      } catch (error) {
        console.warn("[penumbra] update check failed", error);
      } finally {
        busy = false;
      }
    };
    void run();
    const id = setInterval(() => void run(), CHECK_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  if (!ready || dismissed) return null;
  return (
    <div className="update-notice" role="status">
      <span>Penumbra {ready} is ready.</span>
      <button
        type="button"
        onClick={() =>
          void import("@tauri-apps/plugin-process").then(({ relaunch }) =>
            relaunch(),
          )
        }
      >
        Restart
      </button>
      <button type="button" onClick={() => setDismissed(true)}>
        Later
      </button>
    </div>
  );
}
