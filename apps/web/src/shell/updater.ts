import { useSyncExternalStore } from "react";

export const isTauri =
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type UpdateState =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "current"; checkedAt: number }
  | { phase: "downloading"; version: string }
  | { phase: "ready"; version: string }
  | { phase: "failed"; error: string; checkedAt: number };

export interface UpdateDeps {
  check: () => Promise<{
    version: string;
    downloadAndInstall: () => Promise<void>;
  } | null>;
  now: () => number;
}

export function createUpdater(deps: UpdateDeps) {
  let state: UpdateState = { phase: "idle" };
  const listeners = new Set<() => void>();
  const set = (next: UpdateState) => {
    state = next;
    for (const fn of listeners) fn();
  };

  async function run() {
    if (
      state.phase === "checking" ||
      state.phase === "downloading" ||
      state.phase === "ready"
    ) {
      return;
    }
    set({ phase: "checking" });
    try {
      const update = await deps.check();
      if (!update) {
        set({ phase: "current", checkedAt: deps.now() });
        return;
      }
      set({ phase: "downloading", version: update.version });
      await update.downloadAndInstall();
      set({ phase: "ready", version: update.version });
    } catch (error) {
      set({
        phase: "failed",
        error: error instanceof Error ? error.message : String(error),
        checkedAt: deps.now(),
      });
    }
  }

  return {
    get: () => state,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    run,
  };
}

export const updater = createUpdater({
  check: async () => (await import("@tauri-apps/plugin-updater")).check(),
  now: Date.now,
});

export function useUpdateState(): UpdateState {
  return useSyncExternalStore(updater.subscribe, updater.get);
}

export async function restartApp() {
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}
