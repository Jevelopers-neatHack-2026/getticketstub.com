export type GiftInput = { recipient: string; message: string; wrap: boolean; delivery: "link" | "print" };
export type PreparedGift = { link: string; token: string | null };
export type GiftFailure = "print" | "seat" | "conflict" | null;
type Dependencies<T extends PreparedGift> = {
  prepare: (input: GiftInput) => Promise<T>;
  print: (prepared: T) => boolean;
  seat: () => boolean | "conflict";
};
type Saved<T> = { key: string; prepared: T; printSaved: boolean; seatSaved: boolean };

/** Keeps the prepared link and completed local steps only for the current submission. */
export class GiftAttempt<T extends PreparedGift> {
  private generation = 0;
  private saved: Saved<T> | undefined;

  invalidate() {
    this.generation++;
    this.saved = undefined;
  }

  async run(input: GiftInput, deps: Dependencies<T>): Promise<(T & { failed: GiftFailure; newlyPrepared: boolean }) | undefined> {
    const generation = ++this.generation;
    const key = JSON.stringify(input);
    let saved = this.saved?.key === key ? this.saved : undefined;
    const newlyPrepared = !saved;
    if (!saved) {
      this.saved = undefined;
      const prepared = await deps.prepare(input);
      if (generation !== this.generation) return undefined;
      saved = { key, prepared, printSaved: input.delivery !== "print", seatSaved: false };
      this.saved = saved;
    }
    if (generation !== this.generation) return undefined;
    if (!saved.printSaved) {
      if (!deps.print(saved.prepared)) return { ...saved.prepared, failed: "print", newlyPrepared };
      saved.printSaved = true;
    }
    if (!saved.seatSaved) {
      const result = deps.seat();
      if (result !== true) return { ...saved.prepared, failed: result === "conflict" ? result : "seat", newlyPrepared };
      saved.seatSaved = true;
    }
    return { ...saved.prepared, failed: null, newlyPrepared };
  }
}

/** Attach the message only to a server gift; never put it in a fallback link. */
export async function prepareGift<T>(gift: T, input: GiftInput, deps: {
  share: (gift: T) => Promise<string>;
  create: (gift: T, recipient: string, message: string) => Promise<{ giftToken: string; sharePath: string }>;
  serverResult: (error?: unknown) => void;
  offline: () => Error;
}): Promise<PreparedGift & { gift: T }> {
  const path = await deps.share(gift);
  if (/^\/s\/[\w-]+$/.test(path)) {
    try {
      const result = await deps.create(gift, input.recipient, input.message);
      deps.serverResult();
      return { gift, token: result.giftToken, link: input.wrap ? result.sharePath : `${result.sharePath}&wrap=0` };
    } catch (error) {
      deps.serverResult(error);
      if (input.message) throw error;
    }
  } else if (input.message) {
    throw deps.offline();
  }
  return { gift, token: null, link: input.wrap ? `${path}?gift=1&to=${encodeURIComponent(input.recipient)}` : path };
}
