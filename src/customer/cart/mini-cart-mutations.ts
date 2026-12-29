import type { CartItem } from "@/customer/pages/commerce";

type Removed = { item: CartItem; index: number; failed: boolean };
export type MiniCartFeedback = { removed: Removed | null; error: string | null };

type Options<Timer> = {
  load: () => CartItem[];
  save: (items: CartItem[]) => boolean;
  publish: (state: MiniCartFeedback) => void;
  announce: (message: string) => void;
  onRemove: (item: CartItem) => void;
  onRestore: () => void;
  schedule: (callback: () => void) => Timer;
  cancel: (timer: Timer) => void;
};

export function createMiniCartMutations<Timer>(options: Options<Timer>) {
  let state: MiniCartFeedback = { removed: null, error: null };
  let timer: Timer | undefined;
  let generation = 0;
  const cancelTimer = () => {
    generation++;
    if (timer !== undefined) options.cancel(timer);
    timer = undefined;
  };
  const update = (next: MiniCartFeedback) => {
    state = next;
    options.publish(next);
  };
  return {
    remove(item: CartItem) {
      const cart = options.load();
      const index = cart.findIndex((line) => line.id === item.id);
      if (index < 0) return;
      const current = cart[index];
      if (!options.save(cart.filter((line) => line.id !== item.id))) {
        const error = `Could not remove ${current.title}. Please try again.`;
        update({ ...state, error });
        options.announce(error);
        return;
      }
      cancelTimer();
      update({ removed: { item: current, index, failed: false }, error: null });
      options.onRemove(current);
      const expected = generation;
      timer = options.schedule(() => {
        if (generation !== expected) return;
        timer = undefined;
        update({ removed: null, error: null });
      });
    },
    undo() {
      const removed = state.removed;
      if (!removed) return;
      cancelTimer();
      const cart = options.load();
      // A line already restored or replaced elsewhere is authoritative.
      if (cart.some((line) => line.id === removed.item.id)) {
        update({ removed: null, error: null });
        return;
      }
      cart.splice(Math.min(removed.index, cart.length), 0, removed.item);
      if (!options.save(cart)) {
        const error = `Could not restore ${removed.item.title}. Please try Undo again.`;
        update({ removed: { ...removed, failed: true }, error });
        options.announce(error);
        return;
      }
      update({ removed: null, error: null });
      options.onRestore();
    },
    dismiss() {
      if (state.removed?.failed) return;
      cancelTimer();
      update({ removed: null, error: null });
    },
    dispose() { cancelTimer(); },
  };
}
