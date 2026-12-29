import { newStub } from "@/customer/studio/fixtures";
import type { Stub } from "@/customer/studio/types";

export type ClaimError = { message: string; nameInvalid: boolean };

type ClaimPorts = {
  save: (stub: Stub) => boolean;
  encode: (stub: Stub) => string;
  navigate: (url: string) => void;
  feedback: (pattern: number[]) => void;
  flow: (event: "claim_invalid" | "claim_complete", params: { flow: "set"; reason?: "name_missing"; result?: "claimed"; storage?: "ok" }) => void;
  setBusy: (busy: boolean) => void;
  setError: (error: ClaimError | null) => void;
  announce: (message: string) => void;
};

export type ClaimState = {
  busy: boolean;
  retry?: { set: string; sourceId?: string; id: string };
};

type ClaimInput = {
  name: string;
  set: string;
  event: Stub["event"];
  source?: Stub;
  state: ClaimState;
};

export function attemptClaim({ name, set, event, source, state }: ClaimInput, ports: ClaimPorts): "busy" | "invalid" | "storage_failed" | "claimed" {
  if (state.busy) return "busy";
  const trimmed = name.trim();
  if (!trimmed) {
    ports.flow("claim_invalid", { flow: "set", reason: "name_missing" });
    const message = "Add your name so it prints on your stub.";
    ports.setError({ message, nameInvalid: true });
    ports.announce(message);
    return "invalid";
  }
  state.busy = true;
  ports.setBusy(true);
  ports.setError(null);
  const friends = source?.personal.friends ?? [];
  const openIdx = friends.findIndex((friend) => !friend.claimed);
  const seat = openIdx >= 0 ? (friends[openIdx].seat ?? `Seat ${openIdx + 2}`) : undefined;
  // A failed metadata write and rollback can leave this ID on the wall.
  const retry = state.retry;
  const stub = newStub(event, retry?.set === set && retry.sourceId === source?.id ? retry.id : undefined);
  if (source) {
    stub.versions = source.versions;
    stub.currentVersionId = source.currentVersionId;
    stub.personal = { ...source.personal, note: undefined };
  }
  const others = friends.filter((_, i) => i !== openIdx).map((friend) => ({ ...friend }));
  stub.personal = { ...stub.personal, friends: [{ name: trimmed, seat, claimed: true }, ...others] };
  stub.setId = set;
  stub.torn = true;
  if (!ports.save(stub)) {
    state.retry = { set, sourceId: source?.id, id: stub.id };
    state.busy = false;
    ports.setBusy(false);
    const message = "We couldn't save your stub to this device. Check your browser storage and try again.";
    ports.setError({ message, nameInvalid: false });
    ports.announce(message);
    return "storage_failed";
  }
  ports.flow("claim_complete", { flow: "set", result: "claimed", storage: "ok" });
  ports.feedback([20]);
  ports.navigate(`/s/${ports.encode(stub)}`);
  return "claimed";
}
