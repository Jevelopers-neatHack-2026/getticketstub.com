import type { Stub } from "@/customer/studio/types";

export type PhotoRetry =
  | { kind: "add"; results: (string | null)[] }
  | { kind: "remove"; index: number; expected: string };

let nextOperation = 0;

type PhotoHost<F> = {
  id: string;
  incarnation: number;
  isActive: () => boolean;
  read: () => { stub: Stub; incarnation: number } | null | undefined;
  write: (stub: Stub) => boolean;
  display: (stub: Stub) => void;
  retireRemovals?: (fromIndex: number) => void;
  say: (text: string, ok?: boolean, retry?: PhotoRetry, operation?: number) => void;
  addedEvent: (result: "success" | "error", count: number) => void;
  removedEvent: (storage: "ok" | "failed", count: number) => void;
  added: () => void;
  decode: (file: F) => Promise<string | null>;
};

export function createPhotoActions<F>(host: PhotoHost<F>) {
  let revision = 0;
  const failure = (action: string) => `We couldn't ${action} on this device. Free up storage or check browser settings, then try again.`;

  async function add(files: F[]) {
    if (!files.length || !host.isActive()) return;
    const started = revision;
    const operation = nextOperation++;
    host.say("Adding photos…", false, undefined, operation);
    const selected = files.slice(0, 6);
    const results = await Promise.all(selected.map(async (file) => {
      try { return await host.decode(file); } catch { return null; }
    }));
    if (!host.isActive() || started !== revision) return;
    saveAddition(results, operation);
  }

  function saveAddition(results: (string | null)[], operation: number) {
    if (!host.isActive()) return;
    const row = host.read();
    if (!row) {
      host.say(failure("save your photos"), false, row === null ? { kind: "add", results } : undefined, operation);
      return;
    }
    if (row.stub.id !== host.id || row.incarnation !== host.incarnation) {
      host.say("This memory changed. Reopen it and try again.", false, undefined, operation);
      return;
    }
    const current = row.stub;
    const urls = results.filter((url): url is string => !!url);
    if (!urls.length) {
      host.addedEvent("error", current.photos?.length ?? 0);
      host.say("We couldn't read those photos. Try a JPG or PNG.", false, undefined, operation);
      return;
    }
    const photos = current.photos ?? [];
    const next = { ...current, photos: [...photos, ...urls].slice(-12) };
    const saved = host.write(next);
    host.addedEvent(saved ? "success" : "error", saved ? next.photos.length : photos.length);
    if (!saved) {
      const action = `add ${urls.length} ${urls.length === 1 ? "photo" : "photos"}`;
      host.say(failure(action), false, { kind: "add", results }, operation);
      return;
    }
    if (photos.length + urls.length > 12) host.retireRemovals?.(0);
    host.display(next);
    host.added();
    const unreadable = results.length - urls.length;
    host.say(`${urls.length} ${urls.length === 1 ? "photo" : "photos"} added${unreadable ? ". We couldn't read some photos. Try a JPG or PNG." : ""}`, true, undefined, operation);
  }

  function remove(index: number, expected?: string, operation = nextOperation++) {
    if (!host.isActive()) return;
    revision++;
    const row = host.read();
    if (row === null && expected !== undefined) {
      host.say(failure(`remove photo ${index + 1}`), false, { kind: "remove", index, expected }, operation);
      return;
    }
    const current = row?.stub;
    const photos = current?.photos ?? [];
    if (!current || current.id !== host.id || row.incarnation !== host.incarnation || index < 0 || index >= photos.length || (expected !== undefined && photos[index] !== expected)) {
      host.say("The photos changed. Reopen this memory and try again.", false, undefined, operation);
      return;
    }
    const next = { ...current, photos: photos.filter((_, i) => i !== index) };
    const saved = host.write(next);
    host.removedEvent(saved ? "ok" : "failed", saved ? next.photos.length : photos.length);
    if (!saved) {
      host.say(failure(`remove photo ${index + 1}`), false, { kind: "remove", index, expected: photos[index] }, operation);
      return;
    }
    host.retireRemovals?.(index);
    host.display(next);
    host.say("Photo removed", true, undefined, operation);
  }
  function retry(action: PhotoRetry, operation: number) {
    if (action.kind === "add") saveAddition(action.results, operation);
    else remove(action.index, action.expected, operation);
  }
  return { add, remove, retry };
}
