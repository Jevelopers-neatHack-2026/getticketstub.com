import type { Edition, Finish, Material } from "../types";

export interface JsonSchema {
  type: "object";
  properties: Record<string, { type: string; description: string }>;
  required?: string[];
  additionalProperties: false;
}

export interface ModelContextClient {
  requestUserInteraction?: <T>(callback: () => Promise<T>) => Promise<T>;
}

export interface WebMcpError {
  code: string;
  message: string;
}

export type WebMcpResult<T = Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; error: WebMcpError };

export interface ModelContextTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  annotations?: {
    readOnlyHint?: boolean;
    idempotentHint?: boolean;
    destructiveHint?: boolean;
  };
  execute: (args: Record<string, unknown>, client?: ModelContextClient) => Promise<WebMcpResult>;
}

export interface ModelContextApi {
  registerTool: (tool: ModelContextTool, options?: { signal?: AbortSignal }) => Promise<void> | void;
  unregisterTool?: (name: string) => Promise<void> | void;
}

export interface ModelContextSurface {
  target: "document" | "navigator";
  api: ModelContextApi;
}

/** Non-sensitive project status exposed for the active user's own loaded stub. */
export interface WebMcpProjectSnapshot {
  stubId: string;
  title: string;
  edition: Edition;
  material: Material;
  finish: Finish;
  currentVersionId: string;
  torn: boolean;
  factCount: number;
  keptFactCount: number;
  updatedAt?: number;
}

export type WebMcpIntakeOutcome =
  | { ok: true; stubId: string; title: string; created: boolean; stored: boolean }
  | { ok: false; error: WebMcpError };

export type WebMcpIntakeHandler = (url: string) => Promise<WebMcpIntakeOutcome>;
