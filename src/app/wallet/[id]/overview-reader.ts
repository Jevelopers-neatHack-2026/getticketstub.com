// All overview reads share one sequence, including reads started after mutations.
export function createOverviewReader<T>(load: (stubId: string) => Promise<T>, publish: (stubId: string, value: T | null) => void) {
  let selected: string | null = null;
  let sequence = 0;
  return {
    select(stubId: string | null) {
      if (selected !== stubId) {
        selected = stubId;
        sequence++;
      }
    },
    invalidate() {
      sequence++;
    },
    async read(stubId: string) {
      if (stubId !== selected) return;
      const request = ++sequence;
      try {
        const value = await load(stubId);
        if (selected === stubId && sequence === request) publish(stubId, value);
      } catch {
        if (selected === stubId && sequence === request) publish(stubId, null);
      }
    },
  };
}
