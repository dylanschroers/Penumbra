import type { AuthContext, Device, IssuedDevice } from "@penumbra/shared";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../../api";

const POLL_MS = 15_000;

/** "refused": this device has no token the server accepts. */
export type Access = "loading" | "ok" | "refused" | "unreachable";

export interface DeviceList {
  access: Access;
  context: AuthContext | null;
  devices: Device[];
  error: string | null;
  busy: boolean;
  /** Shown once; the server never returns it again. */
  minted: IssuedDevice | null;
  refresh: () => Promise<void>;
  mint: (label: string) => Promise<void>;
  revoke: (id: string) => Promise<void>;
  /** Deletes a revoked device's record. */
  forget: (id: string) => Promise<void>;
  dismissMinted: () => void;
}

const message = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

export function useDeviceList(): DeviceList {
  const [access, setAccess] = useState<Access>("loading");
  const [context, setContext] = useState<AuthContext | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [minted, setMinted] = useState<IssuedDevice | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [ctx, list] = await Promise.all([
        api<AuthContext>("/auth/context"),
        api<Device[]>("/auth/devices"),
      ]);
      setContext(ctx);
      setDevices(list);
      setAccess("ok");
      setError(null);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.status === 401 || err.status === 403)
      ) {
        setAccess("refused");
        setDevices([]);
        setError(err.message);
      } else {
        setAccess("unreachable");
        setError(message(err));
      }
    }
  }, []);

  useEffect(() => {
    void refresh();
    const id = setInterval(() => {
      if (!document.hidden) void refresh();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  const run = useCallback(
    async (work: () => Promise<void>) => {
      setBusy(true);
      try {
        await work();
        setError(null);
      } catch (err) {
        setError(message(err));
      } finally {
        setBusy(false);
        await refresh();
      }
    },
    [refresh],
  );

  return {
    access,
    context,
    devices,
    error,
    busy,
    minted,
    refresh,
    mint: (label) =>
      run(async () => {
        setMinted(
          await api<IssuedDevice>("/auth/devices", {
            method: "POST",
            body: JSON.stringify({ label }),
          }),
        );
      }),
    revoke: (id) =>
      run(async () => {
        await api<void>(`/auth/devices/${encodeURIComponent(id)}`, {
          method: "DELETE",
        });
        setMinted((m) => (m?.device.id === id ? null : m));
      }),
    forget: (id) =>
      run(async () => {
        await api<void>(`/auth/devices/${encodeURIComponent(id)}/record`, {
          method: "DELETE",
        });
      }),
    dismissMinted: () => setMinted(null),
  };
}
