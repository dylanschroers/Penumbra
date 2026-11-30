import { useEffect, useRef, useState } from "react";
import {
  isTauri,
  restartApp,
  type UpdateState,
  updater,
  useUpdateState,
} from "./updater";

function systemName(): string {
  const ua = navigator.userAgent;
  if (ua.includes("Macintosh")) return "macOS";
  if (ua.includes("Windows")) return "Windows";
  if (ua.includes("Linux")) return "Linux";
  return "an unknown system";
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function updateLine(state: UpdateState): string {
  switch (state.phase) {
    case "idle":
      return "Not checked yet";
    case "checking":
      return "Checking…";
    case "current":
      return `Up to date, checked ${clock(state.checkedAt)}`;
    case "downloading":
      return `Downloading ${state.version}…`;
    case "ready":
      return `${state.version} is installed. Restart to use it.`;
    case "failed":
      return `Check failed at ${clock(state.checkedAt)}: ${state.error}`;
  }
}

function useAppVersion(): string | null {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    void import("@tauri-apps/api/app")
      .then(({ getVersion }) => getVersion())
      .then(setVersion, () => setVersion(null));
  }, []);
  return version;
}

export function Settings() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const version = useAppVersion();
  const update = useUpdateState();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const busy = update.phase === "checking" || update.phase === "downloading";

  return (
    <div className="settings" ref={ref}>
      <button
        type="button"
        className="settings__btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Settings"
        title="Settings"
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
        </svg>
      </button>

      {open && (
        <div className="settings__menu" role="dialog" aria-label="Settings">
          <h2 className="settings__title">Settings</h2>
          <section className="settings__section" aria-label="About">
            <h3 className="settings__heading">About</h3>
            <dl className="settings__facts">
              <dt>Version</dt>
              <dd>{isTauri ? (version ?? "…") : "Web build"}</dd>
              <dt>Running as</dt>
              <dd>
                {isTauri ? `Desktop app on ${systemName()}` : "Web browser"}
              </dd>
              {isTauri && (
                <>
                  <dt>Updates</dt>
                  <dd className="settings__update">{updateLine(update)}</dd>
                </>
              )}
            </dl>
            {isTauri &&
              (update.phase === "ready" ? (
                <button
                  type="button"
                  className="btn btn--primary"
                  onClick={() => void restartApp()}
                >
                  Restart to update
                </button>
              ) : (
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void updater.run()}
                >
                  Check for updates
                </button>
              ))}
          </section>
        </div>
      )}
    </div>
  );
}
