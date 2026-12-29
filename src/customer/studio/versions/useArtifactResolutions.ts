"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAccount } from "@/customer/account/useAccount";
import { WALL_SYNCED } from "@/customer/account/sync";
import type { Stub } from "../types";
import { historyArt } from "./history-art";
import { artUnavailable, resolveStubVersionArtifacts, type ArtifactResolutions, type ResolvedArtifactRef } from "./retention";

export function useArtifactResolutions(stub: Stub | null) {
  const account = useAccount();
  const signedIn = account.status === "in";
  const accountId = account.account?.id;
  const [tick, setTick] = useState(0);
  // Identity changes even when returning to an earlier account or project.
  const scope = useMemo(() => ({ status: account.status, accountId, tick, stubId: stub?.id }), [account.status, accountId, tick, stub?.id]);
  const artworkKey = JSON.stringify(stub?.versions.filter((v) => !v.id.startsWith("preview-"))
    .map((v) => [v.id, v.art, historyArt(stub, v)]));
  const [state, setState] = useState<{ scope: typeof scope; entries: Record<string, { key: string; result: ResolvedArtifactRef }> } | null>(null);
  const entries = state?.scope === scope ? state.entries : {};
  const resolutions: Record<string, ResolvedArtifactRef> = {};
  const missing = new Set<string>();
  for (const [id, art, effectiveArt] of JSON.parse(artworkKey ?? "[]") as [string, unknown, unknown][]) {
    const key = JSON.stringify([art, effectiveArt]);
    if (entries[id]?.key === key) resolutions[id] = entries[id].result;
    else missing.add(id);
  }
  const needsResolution = !!stub?.versions.some((v) => !v.id.startsWith("preview-") && (artUnavailable(historyArt(stub, v)) || (!!v.art.src && !v.art.src.startsWith("data:") && !v.art.src.startsWith("/brand/"))));
  useEffect(() => {
    const keys = new Map((JSON.parse(artworkKey ?? "[]") as [string, unknown, unknown][])
      .map(([id, art, effectiveArt]) => [id, JSON.stringify([art, effectiveArt])]));
    if (state?.scope === scope && Object.entries(state.entries).some(([id, entry]) => keys.get(id) !== entry.key)) {
      // Prune removed references even when no further server lookup is needed.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setState({ scope, entries: Object.fromEntries(Object.entries(state.entries).filter(([id, entry]) => keys.get(id) === entry.key)) });
    }
    if (!stub || !needsResolution || account.status === "loading" || missing.size === 0) return;
    const ac = new AbortController();
    void resolveStubVersionArtifacts(stub, { signedIn, signal: ac.signal, versionIds: missing }).then((map) => {
      if (ac.signal.aborted) return;
      setState((previous) => {
        const next = previous?.scope === scope ? { ...previous.entries } : {};
        for (const [id, result] of Object.entries(map)) next[id] = { key: keys.get(id)!, result };
        // Removed versions must not accumulate or revive stale results if their IDs are reused.
        for (const id of Object.keys(next)) if (!keys.has(id)) delete next[id];
        return { scope, entries: next };
      });
    });
    return () => ac.abort();
    // artworkKey captures the relevant stub content; cache updates do not start another request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, artworkKey, needsResolution, signedIn, account.status]);
  useEffect(() => {
    if (!signedIn || !needsResolution) return;
    const retry = () => setTick((n) => n + 1);
    window.addEventListener(WALL_SYNCED, retry);
    return () => window.removeEventListener(WALL_SYNCED, retry);
  }, [signedIn, needsResolution]);
  const retryArtifacts = useCallback(() => setTick((n) => n + 1), []);
  return { resolutions: resolutions as ArtifactResolutions, retryArtifacts };
}
