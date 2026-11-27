import { z } from "zod";

// The Rust server's `/compute/*`: endpoints chat can use, and the llama.cpp
// router it manages. Keys are write-only, as with the Studio targets.

export const endpointKind = z.enum(["managed", "remote", "gateway", "studio"]);

/** "not_openai": a 200 that isn't a model list (sign-in page, proxy). */
export const endpointReach = z.enum([
  "ready",
  "unauthorized",
  "unreachable",
  "not_openai",
]);

export const runtimeEndpoint = z.object({
  id: z.string(),
  label: z.string(),
  kind: endpointKind,
  baseURL: z.string(),
  hasKey: z.boolean(),
  /** Remotes only; the rest come from the server's environment. */
  editable: z.boolean(),
  state: endpointReach,
});

export const supervisorState = z.enum(["off", "starting", "ready", "crashed"]);

export const supervisorSnapshot = z.object({
  state: supervisorState,
  pid: z.number().nullable(),
  restarts: z.number(),
  /** Last lines of llama-server's output, for a crash. */
  log: z.array(z.string()),
});

export const chatChoice = z.object({
  endpoint: z.string().nullable(),
  /** Null: whatever the endpoint has loaded. */
  model: z.string().nullable(),
});

export const runtimeState = z.object({
  endpoints: z.array(runtimeEndpoint),
  /** Null unless the server runs llama-server itself. */
  supervisor: supervisorSnapshot.nullable(),
  chat: chatChoice,
  effectiveChat: chatChoice,
});

export const runtimeModelStatus = z.enum([
  "unloaded",
  "loading",
  "loaded",
  "failed",
]);

export const runtimeModel = z.object({
  id: z.string(),
  status: runtimeModelStatus,
});

export const runtimeModels = z.object({
  models: z.array(runtimeModel),
  inventoryError: z.string().nullable(),
});

export const addEndpointInput = z.object({
  label: z.string().min(1).max(40),
  baseURL: z.string().url(),
  apiKey: z.string().optional(),
});

/** An empty apiKey clears it. */
export const updateEndpointInput = addEndpointInput.partial();

export const assignChatInput = z.object({
  endpoint: z.string(),
  model: z.string().min(1).nullable().optional(),
});

export type EndpointKind = z.infer<typeof endpointKind>;
export type EndpointReach = z.infer<typeof endpointReach>;
export type RuntimeEndpoint = z.infer<typeof runtimeEndpoint>;
export type SupervisorState = z.infer<typeof supervisorState>;
export type SupervisorSnapshot = z.infer<typeof supervisorSnapshot>;
export type ChatChoice = z.infer<typeof chatChoice>;
export type RuntimeState = z.infer<typeof runtimeState>;
export type RuntimeModelStatus = z.infer<typeof runtimeModelStatus>;
export type RuntimeModel = z.infer<typeof runtimeModel>;
export type RuntimeModels = z.infer<typeof runtimeModels>;
export type AddEndpointInput = z.infer<typeof addEndpointInput>;
export type UpdateEndpointInput = z.infer<typeof updateEndpointInput>;
export type AssignChatInput = z.infer<typeof assignChatInput>;
