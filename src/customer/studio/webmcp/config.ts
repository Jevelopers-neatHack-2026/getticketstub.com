// WebMCP rollout configuration: read on the server per request (layout.tsx is force-dynamic) and passed
// as props to <WebMcpMount /> so one build can enable or disable WebMCP without rebuilding.

export interface WebMcpConfig {
  enabled: boolean;
  runtimeMode: "demo" | "live";
}

type Env = Record<string, string | undefined>;

/**
 * Enable with TICKETSTUB_WEBMCP_ENABLED=1 (or "true").
 * Off by default and off when NODE_ENV=test unless explicitly tested with a custom env object.
 */
export function webMcpConfigFromEnv(env: Env): WebMcpConfig {
  const flag = (env.TICKETSTUB_WEBMCP_ENABLED ?? "").trim().toLowerCase();
  const enabled = env.NODE_ENV !== "test" && (flag === "1" || flag === "true");
  return {
    enabled,
    runtimeMode: env.TICKETSTUB_RUNTIME_MODE === "live" ? "live" : "demo",
  };
}

export function isWebMcpConfig(v: unknown): v is WebMcpConfig {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const c = v as Record<string, unknown>;
  return typeof c.enabled === "boolean" && (c.runtimeMode === "demo" || c.runtimeMode === "live");
}
