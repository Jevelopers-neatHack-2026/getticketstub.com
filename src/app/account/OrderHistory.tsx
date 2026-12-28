import { MarkLegend, SourceMark } from "@/customer/desk/Desk";
import { SIZE_COPY } from "@/customer/pages/capabilities";
import type { Order } from "@/customer/pages/commerce";
import { MATERIALS } from "@/customer/studio/types";
import s from "./account.module.css";

const dateOf = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
};

const statuses = { pending: "Pending", paid: "Paid", failed: "Failed", cancelled: "Cancelled", needs_review: "Needs review" } as const;

export function OrderHistory({ orders }: { orders: Order[] }) {
  return (
    <>
      <ul className={s.orders}>
        {orders.map((order) => {
          const payment = order.payment;
          const confirmed = payment?.status === "paid" && payment.chargedMinor !== undefined;
          const amount = confirmed ? payment.chargedMinor! : payment?.amountMinor ?? order.totalMinor;
          const money = new Intl.NumberFormat("en-US", { style: "currency", currency: payment?.currency ?? order.currency ?? "USD" }).format(amount / 100);
          return (
            <li key={order.id} className={s.order}>
              <p className={s.orderHead}>
                <span className={s.num}>{dateOf(order.createdAt)}</span>
                <span className={s.num}>
                  {payment ? (payment.environment === "test_mode" ? `Test payment · ${statuses[payment.status]}` : statuses[payment.status]) : "Sandbox receipt"}
                  {!payment ? <SourceMark p="sandbox" /> : null}
                  {" · "}{confirmed ? "Charged" : "Estimate"} {money}
                </span>
              </p>
              <ul className={s.lines}>
                {order.lines.map((line, i) => {
                  const size = SIZE_COPY[line.size];
                  return (
                    <li key={i}>
                      {line.title}{" "}
                      <span className={s.muted}>
                        · {MATERIALS.find((m) => m.id === line.material)?.label ?? line.material}, {line.finish}
                        {size ? ` · ${size.name} · ${size.measure}` : ""}
                        {line.size === "framed" ? " glazing · image window depends on the mat" : ""}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </li>
          );
        })}
      </ul>
      {orders.some((order) => !order.payment) ? <MarkLegend marks={["sandbox"]} /> : null}
    </>
  );
}
