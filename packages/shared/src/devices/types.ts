import { z } from "zod";

// The token is never in `device`: it exists in cleartext only in the mint
// response.

export const device = z.object({
  id: z.string(),
  label: z.string(),
  createdAt: z.string(),
  /** Null until the token is first presented. */
  lastSeenAt: z.string().nullable(),
  /** Revoked devices stay listed. */
  revokedAt: z.string().nullable(),
  /** Where it last connected from (Rust server only). */
  lastIp: z.string().nullable().optional(),
  lastAgent: z.string().nullable().optional(),
  /** `tauri://localhost` for the desktop app, a web origin for a browser. */
  lastOrigin: z.string().nullable().optional(),
  /** In a listing: the device whose token made the request (Rust only). */
  current: z.boolean().optional(),
});

export const issueDeviceInput = z.object({
  label: z.string().min(1).max(80),
});

/**
 * Gated on the Rust server, open on Node. `deviceId` is the caller's own
 * device when it used a device token.
 */
export const authContext = z.object({
  loopback: z.boolean(),
  requiresToken: z.boolean(),
  deviceId: z.string().nullable().optional(),
});

/**
 * The only response that carries the token; a separate type so a listing can't
 * leak it.
 */
export const issuedDevice = z.object({
  device,
  token: z.string(),
});

export type Device = z.infer<typeof device>;
export type IssueDeviceInput = z.infer<typeof issueDeviceInput>;
export type IssuedDevice = z.infer<typeof issuedDevice>;
export type AuthContext = z.infer<typeof authContext>;
