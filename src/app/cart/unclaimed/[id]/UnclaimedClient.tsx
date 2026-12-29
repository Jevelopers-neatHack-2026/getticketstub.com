"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { MarkLegend, Rule, SandboxStrip, SourceMark, Stamp } from "@/customer/desk/Desk";
import { play } from "@/customer/studio/feedback";
import { formatMoney } from "@/customer/studio/types";
import { LeavesMark, PageShell, EmptyState, StampLink, TearAnchor, ui } from "@/customer/pages/ui";
import { loadCart, updateSeat, type CartItem, type CartSeat } from "@/customer/pages/commerce";
import { useMounted } from "@/customer/pages/useMounted";
import { flow } from "@/customer/flows/events";
import s from "./unclaimed.module.css";

const TIMELINE = [
  { day: "Day 0", text: "You bought the set. Claim links went out." },
  { day: "Days 1–6", text: "Friends claim their seats and add their name." },
  { day: "Day 7", text: "Still open? You decide what happens to the seat." },
];

type Choice = "seat-only" | "gift" | "drop";

function isOpenSeat(seat: CartSeat | null | undefined): seat is CartSeat {
  return (
    seat !== null && typeof seat === "object" && !Array.isArray(seat) &&
    typeof seat.name === "string" && seat.claimed === false &&
    seat.decision === undefined && (seat.seat === undefined || typeof seat.seat === "string")
  );
}

function findCartLine(id: string, allowStubId = false): CartItem | null {
  try {
    const cart: unknown = loadCart();
    if (!Array.isArray(cart) || cart.some((line) => !line || typeof line !== "object" || Array.isArray(line) || typeof line.id !== "string" || !line.id.trim())) return null;
    const matches: CartItem[] = cart.filter((line) => line.id === id || (allowStubId && line.stubId === id));
    if (matches.length !== 1 || cart.filter((line) => line.id === matches[0].id).length !== 1) return null;
    return matches[0];
  } catch {
    return null;
  }
}

export default function UnclaimedClient({ id, seatIndex }: { id: string; seatIndex?: number | null }) {
  const router = useRouter();
  const mounted = useMounted();
  const [item, setItem] = useState<CartItem | null | undefined>(undefined);
  const [choice, setChoice] = useState<Choice>("seat-only");
  const [stale, setStale] = useState(false);
  const [saveError, setSaveError] = useState(false);

  if (mounted && item === undefined) setItem(findCartLine(id, true));

  if (!mounted || item === undefined) return <PageShell back={{ href: "/cart", label: "Cart" }}>{null}</PageShell>;

  const seats = Array.isArray(item?.seats) ? item.seats : [];
  const idx = seatIndex === undefined ? seats.findIndex(isOpenSeat) : seatIndex;
  const seat = typeof idx === "number" && Number.isSafeInteger(idx) && idx >= 0 ? seats[idx] : undefined;

  if (stale || !item || !isOpenSeat(seat)) {
    return (
      <PageShell back={{ href: "/cart", label: "Cart" }}>
        <EmptyState kind="set" title="This seat is no longer available." body="The seat may have changed, already been decided, or the link may be invalid. Return to your cart to review the current set.">
          <StampLink href="/cart">Back to your cart</StampLink>
        </EmptyState>
      </PageShell>
    );
  }

  const label = `${seat.name}${seat.seat ? ` · ${seat.seat}` : ""}`;
  const giftHref = `/gift/${encodeURIComponent(item.stubId)}?for=${encodeURIComponent(seat.name)}&from=cart&item=${encodeURIComponent(item.id)}&seat=${idx}`;

  const options: { id: Choice; title: string; body: React.ReactNode }[] = [
    { id: "seat-only", title: "Print it with the seat number only", body: "The stub prints without a name. You can hand it over later." },
    { id: "gift", title: "Gift it by name", body: "Send the stub to someone as a gift, with their name on it." },
    { id: "drop", title: "Drop it and get a refund", body: `${formatMoney(item.unitMinor)} comes back to you. No stub is printed for this seat.` },
  ];

  function confirm() {
    // Compare the complete reviewed line, including the seat and refund amount, with current storage.
    const current = findCartLine(item!.id);
    if (!current || JSON.stringify(current) !== JSON.stringify(item) ||
        !isOpenSeat(current.seats?.[idx!])) {
      setStale(true);
      return;
    }
    if (choice === "gift") {
      router.push(giftHref);
      return;
    }
    // A sandbox decision: "drop" is a simulated refund, no money moves.
    let saved = false;
    try {
      saved = updateSeat(item!.id, idx!, { decision: choice });
    } catch {
      saved = false;
    }
    if (!saved) {
      setSaveError(true);
      return;
    }
    setSaveError(false);
    flow("seat_decision", { decision: choice === "seat-only" ? "seat_only" : "drop" });
    if (choice === "drop") play("tear");
    router.push("/cart");
  }

  const cta = choice === "gift" ? "Gift it" : choice === "drop" ? `Drop it · refund ${formatMoney(item.unitMinor)}` : "Print with the seat number";

  return (
    <PageShell back={{ href: "/cart", label: "Cart" }} narrow>
      <SandboxStrip>Sandbox refund. No real money moves.</SandboxStrip>
      <div className={s.wrap}>
        <header className={s.head}>
          <p className="desk-label">{item.title} · matching set</p>
          <h1 className={s.title}>{seat.name}&apos;s seat is still open.</h1>
          <p className={ui.lede}>
            <span className={s.num}>{label}</span> has gone unclaimed for 7 days. Pick what happens to it.
          </p>
        </header>

        <section className={s.timeline} aria-labelledby="tl-h">
          <h2 id="tl-h" className="desk-label">
            How the week went
            <SourceMark p="simulated" />
          </h2>
          <ol className={s.steps}>
            {TIMELINE.map((t, i) => (
              <li key={t.day} className={i === TIMELINE.length - 1 ? s.now : undefined}>
                <span className={s.day}>{t.day}</span>
                <span>{t.text}</span>
              </li>
            ))}
          </ol>
        </section>

        <Rule kind="perf" />

        <div role="radiogroup" aria-label="What happens to this seat" className={s.choices}>
          {options.map((o, index) => (
            <button
              key={o.id}
              type="button"
              role="radio"
              aria-checked={choice === o.id}
              tabIndex={choice === o.id ? 0 : -1}
              className={s.choice}
              onKeyDown={(event) => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                if (event.key !== "ArrowRight" && event.key !== "ArrowDown" && event.key !== "ArrowLeft" && event.key !== "ArrowUp") return;
                event.preventDefault();
                const direction = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
                const next = (index + direction + options.length) % options.length;
                const nextChoice = options[next].id;
                if (choice !== nextChoice) {
                  play("select", { direction: direction > 0 ? "forward" : "back" });
                  setChoice(nextChoice);
                }
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
              }}
              onClick={() => {
                if (choice !== o.id) play("select", { direction: options.findIndex((x) => x.id === o.id) > options.findIndex((x) => x.id === choice) ? "forward" : "back" });
                setChoice(o.id);
              }}
            >
              <span className={s.punch} aria-hidden />
              <strong>{o.title}</strong>
              <span className={s.body}>{o.body}</span>
            </button>
          ))}
        </div>

        <div className={s.actions}>
          {saveError && <p role="alert">Could not save your choice. Please try again.</p>}
          <Stamp block onClick={confirm}>
            {cta}
            <LeavesMark />
          </Stamp>
          <TearAnchor href="/cart">Decide later, back to your cart</TearAnchor>
        </div>
        <MarkLegend marks={["simulated"]} />
      </div>
    </PageShell>
  );
}
