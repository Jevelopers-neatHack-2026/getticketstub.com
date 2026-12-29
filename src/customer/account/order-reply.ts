import type { Order } from "@/customer/pages/commerce";

export type OrderReplyExpectation = Pick<Order, "stubIds" | "lines" | "totalMinor" | "currency" | "method" | "quoteId">;
export interface OrderReply {
  order: Order;
  checkoutUrl?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isAmount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function usableCheckoutUrl(value: unknown): value is string {
  if (typeof value !== "string" || !value.trim()) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Validates a placement reply before it can settle checkout or trigger success behavior. */
export function readOrderReply(reply: unknown, expected: OrderReplyExpectation): OrderReply {
  if (!isRecord(reply) || !isRecord(reply.order)) {
    throw new Error("The order response could not be confirmed.");
  }
  const raw = reply.order;
  const lines = raw.lines;
  const stubIds = raw.stubIds;

  if (
    typeof raw.id !== "string" || !raw.id.trim() ||
    raw.mode !== "sandbox" ||
    typeof raw.createdAt !== "string" || !raw.createdAt.trim() ||
    !Array.isArray(stubIds) || !stubIds.every((id) => typeof id === "string") ||
    stubIds.length !== expected.stubIds.length || stubIds.some((id, i) => id !== expected.stubIds[i]) ||
    !Array.isArray(lines) || lines.length === 0 || lines.length !== expected.lines.length ||
    !isAmount(raw.totalMinor) || raw.totalMinor !== expected.totalMinor ||
    (raw.currency !== undefined && raw.currency !== (expected.currency ?? "USD")) ||
    raw.method !== expected.method ||
    (expected.quoteId !== undefined && raw.quoteId !== expected.quoteId)
  ) {
    throw new Error("The order response could not be confirmed.");
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const submitted = expected.lines[i];
    if (
      !isRecord(line) ||
      typeof line.title !== "string" || !line.title.trim() || line.title !== submitted.title ||
      typeof line.material !== "string" || typeof line.finish !== "string" || typeof line.size !== "string" ||
      !isAmount(line.totalMinor) ||
      line.material !== submitted.material || line.finish !== submitted.finish || line.size !== submitted.size ||
      line.totalMinor !== submitted.totalMinor
    ) {
      throw new Error("The order response could not be confirmed.");
    }
  }

  if (reply.checkoutUrl !== undefined && !usableCheckoutUrl(reply.checkoutUrl)) {
    throw new Error("The checkout destination could not be confirmed.");
  }
  if (isRecord(raw.payment) && raw.payment.status === "pending" && reply.checkoutUrl === undefined) {
    throw new Error("The checkout destination could not be confirmed.");
  }

  return { order: raw as unknown as Order, ...(reply.checkoutUrl === undefined ? {} : { checkoutUrl: reply.checkoutUrl }) };
}
