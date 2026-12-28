import "server-only";
import type { Order } from "@/customer/pages/commerce";
import { sendMail } from "@/server/mail";
import { receiptMail, stubImageUrl } from "@/server/templates";

/** Emails an order's receipt. Never throws: the order is kept either way, and sendMail logs why a receipt didn't go. */
export async function sendReceipt(order: Order, _accountId: string | null, email: string, origin: string): Promise<void> {
  try {
    // Receipt delivery does not authorize publishing or changing a shared snapshot.
    await sendMail(email, receiptMail(order, `${origin}/wall`, stubImageUrl(origin)), `receipt ${order.id}`);
  } catch {
    // The order is saved either way.
  }
}
