import { requireSession } from "@/server/auth";
import { HttpError, checkOrigin, isObject, json, readJson, route } from "@/server/http";
import { requireStorage } from "@/server/index";
import {
  connectMailbox,
  disconnectMailbox,
  getMailboxStatus,
  scanMailbox,
  type MailFixtureScenario,
  type MailProviderId,
  type MailRange,
} from "@/server/mail-intake";

const MAX_BODY = 64 * 1024;
const RANGES = new Set<MailRange>(["30d", "90d", "1y", "all"]);
const SCENARIOS = new Set<MailFixtureScenario>(["default", "expired", "rate_limited", "partial"]);

export const GET = route(async (req: Request) => {
  requireStorage();
  const account = await requireSession(req);
  return json(getMailboxStatus(account.id));
});

export const POST = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  const account = await requireSession(req);
  const body = await readJson(req, MAX_BODY);
  if (!isObject(body) || typeof body.action !== "string") {
    throw new HttpError(400, "bad_request", "Send { action }.");
  }

  if (body.action === "connect") {
    const provider = body.provider === undefined ? "mock_gmail" : (body.provider as MailProviderId);
    if (typeof provider !== "string") throw new HttpError(400, "bad_request", "Provider is not valid.");
    let scenario: MailFixtureScenario = "default";
    if (body.scenario !== undefined) {
      if (typeof body.scenario !== "string" || !SCENARIOS.has(body.scenario as MailFixtureScenario)) {
        throw new HttpError(400, "bad_request", "Fixture scenario is not valid.");
      }
      scenario = body.scenario as MailFixtureScenario;
    }
    return json(connectMailbox(account.id, { provider, scenario }));
  }

  if (body.action === "scan") {
    let range: MailRange = "90d";
    if (body.range !== undefined) {
      if (typeof body.range !== "string" || !RANGES.has(body.range as MailRange)) {
        throw new HttpError(400, "bad_request", "Scan range is not valid.");
      }
      range = body.range as MailRange;
    }
    let cursor: string | undefined;
    if (body.cursor !== undefined && body.cursor !== null) {
      if (typeof body.cursor !== "string" || body.cursor.length > 32) {
        throw new HttpError(400, "bad_request", "Scan cursor is not valid.");
      }
      cursor = body.cursor;
    }
    let pageSize: number | undefined;
    if (body.pageSize !== undefined) {
      if (typeof body.pageSize !== "number" || !Number.isInteger(body.pageSize) || body.pageSize < 1 || body.pageSize > 10) {
        throw new HttpError(400, "bad_request", "Page size is not valid.");
      }
      pageSize = body.pageSize;
    }
    return json(scanMailbox(account.id, { range, cursor, pageSize }));
  }

  if (body.action === "disconnect") {
    return json(disconnectMailbox(account.id));
  }

  throw new HttpError(400, "bad_request", "Mailbox action is not supported.");
});

export const DELETE = route(async (req: Request) => {
  requireStorage();
  checkOrigin(req);
  const account = await requireSession(req);
  return json(disconnectMailbox(account.id));
});
