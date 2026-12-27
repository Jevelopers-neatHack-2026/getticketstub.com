/** Keep each order's playback tied to the roster and design submitted with it. */
export function createRunTracker<T>() {
  let version = 0;
  return {
    invalidate: () => { version++; },
    revision: () => version,
    isCurrent: (revision: number) => revision === version,
    capture: (stubs: T[], names: string[]) => ({ revision: version, stubs: [...stubs], names: [...names] }),
    complete: (submitted: { revision: number; stubs: T[]; names: string[] }, order: { id: string; problem?: string }) => ({
      current: submitted.revision === version,
      playback: runPlayback(submitted, order),
    }),
  };
}

export function runPlayback<T>(submitted: { stubs: T[]; names: string[] }, order: { id: string; problem?: string }) {
  return { stubs: submitted.stubs, names: submitted.names, orderId: order.id, problem: order.problem };
}
