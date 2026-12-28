import { sanitizePath } from "@/customer/analytics/routes";
import { messageFor } from "@/customer/feedback-messages/messages";
import { URL_REFUSAL_REASONS, parseIntakeUrlClient } from "@/customer/start/intake-url-parse";
import { getStub, loadWall } from "../store";
import { currentVersion, type Stub } from "../types";
import type { WebMcpConfig } from "./config";
import { getWebMcpBridgeState, projectSnapshotOf } from "./context";
import type {
  ModelContextApi,
  ModelContextSurface,
  ModelContextTool,
  WebMcpIntakeHandler,
  WebMcpProjectSnapshot,
  WebMcpResult,
} from "./types";

const STUB_ID = /^[\w.:-]{1,128}$/;

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isModelContextApi(v: unknown): v is ModelContextApi {
  return typeof v === "object" && v !== null && typeof (v as { registerTool?: unknown }).registerTool === "function";
}

/** Feature-detects W3C WebMCP (`document.modelContext`) or early Chrome preview (`navigator.modelContext`). */
export function detectModelContext(): ModelContextSurface | null {
  if (typeof document !== "undefined") {
    const docMc = (document as Document & { modelContext?: unknown }).modelContext;
    if (isModelContextApi(docMc)) return { target: "document", api: docMc };
  }
  if (typeof navigator !== "undefined") {
    const navMc = (navigator as Navigator & { modelContext?: unknown }).modelContext;
    if (isModelContextApi(navMc)) return { target: "navigator", api: navMc };
  }
  return null;
}

export function isIntakeRoute(pathname: string): boolean {
  return pathname === "/" || pathname === "/make";
}

export interface WebMcpRegistrationContext {
  config: WebMcpConfig;
  pathname: string;
  accountStatus: "loading" | "out" | "in";
  accountId: string | null;
  signal: AbortSignal;
  getWall?: () => Stub[];
  getStubById?: (id: string) => Stub | undefined;
  getActiveProject?: () => WebMcpProjectSnapshot | null;
  getIntakeHandler?: () => WebMcpIntakeHandler | null;
  verifySession?: () => Promise<boolean>;
}

function staleError(): WebMcpResult {
  return { ok: false, error: { code: "cancelled", message: "Studio context changed before this tool finished. Refresh status and try again." } };
}

function badRequest(message: string): WebMcpResult {
  return { ok: false, error: { code: "bad_request", message } };
}

/** Builds the WebMCP tools allowed for the current route, project, and session context. */
export function buildWebMcpTools(ctx: WebMcpRegistrationContext): ModelContextTool[] {
  if (!ctx.config.enabled) return [];

  const getWall = ctx.getWall ?? loadWall;
  const getStubById = ctx.getStubById ?? getStub;
  const getActiveProject = ctx.getActiveProject ?? (() => getWebMcpBridgeState().activeProject);
  const getIntakeHandler = ctx.getIntakeHandler ?? (() => getWebMcpBridgeState().intakeHandler);

  const ensureValidSessionAndContext = async (): Promise<WebMcpResult | null> => {
    if (ctx.signal.aborted) return staleError();
    if (ctx.accountStatus === "in" && ctx.verifySession) {
      const stillValid = await ctx.verifySession().catch(() => false);
      if (ctx.signal.aborted) return staleError();
      if (!stillValid) {
        return { ok: false, error: { code: "unauthorized", message: messageFor("unauthorized").message } };
      }
    }
    return null;
  };

  const statusTool: ModelContextTool = {
    name: "get_studio_status",
    description: "Read the current TicketStub studio route, runtime mode, sign-in state, accessible wall count, and active project status.",
    annotations: { readOnlyHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        stubId: {
          type: "string",
          description: "Optional stub ID on the current user's wall to inspect.",
        },
      },
      additionalProperties: false,
    },
    execute: async (rawArgs) => {
      if (!isPlainRecord(rawArgs)) return badRequest("Arguments must be a JSON object.");
      const keys = Object.keys(rawArgs);
      if (keys.some((k) => k !== "stubId")) return badRequest("Unexpected parameter. Only optional stubId is supported.");
      const stubId = rawArgs.stubId;
      if (stubId !== undefined && (typeof stubId !== "string" || !STUB_ID.test(stubId))) {
        return badRequest("Invalid stubId format.");
      }

      const guard = await ensureValidSessionAndContext();
      if (guard) return guard;

      let requestedProject: WebMcpProjectSnapshot | null = null;
      if (typeof stubId === "string") {
        const found = getStubById(stubId);
        if (!found) {
          return { ok: false, error: { code: "not_found", message: messageFor("not_found").message } };
        }
        requestedProject = projectSnapshotOf(found);
      }

      const wall = getWall();
      const activeProject = getActiveProject();
      return {
        ok: true,
        route: sanitizePath(ctx.pathname).template,
        runtimeMode: ctx.config.runtimeMode,
        accountStatus: ctx.accountStatus,
        wallCount: wall.length,
        studioStatus: ctx.pathname.startsWith("/studio/") ? (activeProject ? "ready" : "missing") : "idle",
        activeProject,
        ...(requestedProject ? { requestedProject } : {}),
        stubs: wall.slice(0, 20).map((s) => ({
          id: s.id,
          title: s.event.title,
          edition: currentVersion(s).edition,
          material: s.material,
          finish: s.finish,
          torn: s.torn,
        })),
      };
    },
  };

  const tools: ModelContextTool[] = [statusTool];
  const intakeHandler = isIntakeRoute(ctx.pathname) ? getIntakeHandler() : null;
  if (intakeHandler) {
    tools.push({
      name: "submit_event_link",
      description: "Submit one public http(s) event page URL through TicketStub intake to research and create or reopen a stub.",
      inputSchema: {
        type: "object",
        properties: {
          url: {
            type: "string",
            description: "Public http or https event page URL.",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      execute: async (rawArgs) => {
        if (!isPlainRecord(rawArgs)) return badRequest("Arguments must be a JSON object.");
        const keys = Object.keys(rawArgs);
        if (keys.some((k) => k !== "url")) return badRequest("Unexpected parameter. Only url is supported.");
        const url = rawArgs.url;
        if (typeof url !== "string" || !url.trim()) {
          return { ok: false, error: { code: "bad_request", message: "Provide a public http or https event URL." } };
        }
        if (/[\r\n]/.test(url)) {
          return { ok: false, error: { code: "unsupported_input", message: "Submit one event page link at a time." } };
        }
        const checked = parseIntakeUrlClient(url);
        if (!checked.ok) {
          return {
            ok: false,
            error: {
              code: checked.reason === "url_too_long" ? "too_large" : "unsupported_url",
              message: URL_REFUSAL_REASONS[checked.reason],
            },
          };
        }

        const guard = await ensureValidSessionAndContext();
        if (guard) return guard;

        const liveHandler = getIntakeHandler();
        if (!liveHandler || ctx.signal.aborted) return staleError();
        try {
          const outcome = await liveHandler(checked.url.href);
          if (ctx.signal.aborted) return staleError();
          return outcome;
        } catch {
          if (ctx.signal.aborted) return staleError();
          return { ok: false, error: { code: "unreadable_link", message: "Intake could not be completed. Check your wall before submitting again." } };
        }
      },
    });
  }

  return tools;
}

/**
 * Registers the current context's tools on the detected WebMCP surface and returns a cleanup callback
 * that aborts the AbortController and calls unregisterTool when supported.
 */
export function mountWebMcpTools(surface: ModelContextSurface, ctx: WebMcpRegistrationContext, controller: AbortController): () => void {
  const tools = buildWebMcpTools(ctx);
  for (const tool of tools) {
    try {
      void Promise.resolve(surface.api.registerTool(tool, { signal: controller.signal })).catch(() => undefined);
    } catch {
      /* unsupported or disallowed context: preserve normal studio experience */
    }
  }
  return () => {
    controller.abort();
    if (typeof surface.api.unregisterTool === "function") {
      for (const tool of tools) {
        try {
          void Promise.resolve(surface.api.unregisterTool(tool.name)).catch(() => undefined);
        } catch {
          /* ignore */
        }
      }
    }
  };
}
