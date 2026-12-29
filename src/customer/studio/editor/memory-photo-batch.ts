import type { Stub } from "../types";

type Handlers = {
  pending: () => void;
  success: (count: number) => void;
  error: (error: unknown, count: number) => void;
  settled: () => void;
};

/** One batch at a time, fenced to the current mounted project. */
export class MemoryPhotoBatch {
  private current: { stub: Stub; onChange: (stub: Stub) => void } | null = null;
  private mounted = false;
  private generation = 0;
  private busy = false;

  mount() { this.mounted = true; }
  unmount() { this.mounted = false; this.generation++; this.busy = false; }

  commit(stub: Stub, onChange: (stub: Stub) => void) {
    if (this.current && this.current.stub.id !== stub.id) {
      this.generation++;
      this.busy = false;
    }
    this.current = { stub, onChange };
  }

  async add<T>(files: T[], read: (file: T) => Promise<string>, handlers: Handlers) {
    if (!this.mounted || !this.current || this.busy || !files.length) return;
    this.busy = true;
    const generation = this.generation;
    const valid = () => this.mounted && this.generation === generation;
    handlers.pending();
    try {
      const added = await Promise.all(files.slice(0, 6).map(read));
      if (!valid() || !this.current) return;
      const { stub, onChange } = this.current;
      const next = { ...stub, photos: [...stub.photos, ...added] };
      this.current = { stub: next, onChange };
      onChange(next);
      handlers.success(next.photos.length);
    } catch (error) {
      if (valid() && this.current) handlers.error(error, this.current.stub.photos.length);
    } finally {
      if (valid()) {
        this.busy = false;
        handlers.settled();
      }
    }
  }
}
