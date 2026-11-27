import type http from "node:http";

export interface RouterEntry {
  value: "unloaded" | "loading" | "loaded";
  failed?: boolean;
  child: { pid?: number } | null;
}

export interface FakeRouter {
  server: http.Server;
  requests: {
    method?: string;
    path?: string;
    auth?: string;
    body: { model?: string; [key: string]: unknown };
  }[];
  entries: Map<string, RouterEntry>;
  listen(port?: number, host?: string): Promise<string>;
  close(): Promise<void>;
}

export function createRouter(options: {
  models: string[];
  apiKey?: string;
  modelsMax?: number;
  loadMs?: number;
  orphan?: boolean;
}): FakeRouter;
