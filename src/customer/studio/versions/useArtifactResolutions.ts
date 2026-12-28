"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/customer/account/useAccount";
import { WALL_SYNCED } from "@/customer/account/sync";
import type { Stub } from "../types";
import { artUnavailable, resolveStubVersionArtifacts, type ResolvedArtifactRef } from "./retention";

export function useArtifactResolutions(stub: Stub | null) {
  const account = useAccount();
  const signedIn = account.status === "in";
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ stubId: string; signatures: Record<string, string>; map: Record<string, ResolvedArtifactRef> } | null>(null);
  const stubRef = useRef(stub);
  useEffect(() => { stubRef.current = stub; }, [stub]);
  const key = useMemo(() => JSON.stringify([stub?.id, stub?.versions.filter((v) => !v.id.startsWith("preview-")).map((v) => [v.id, v.art])]), [stub]);
  const needsResolution = !!stub?.versions.some((v) => !v.id.startsWith("preview-") && (artUnavailable(v.art) || (!!v.art.src && !v.art.src.startsWith("data:") && !v.art.src.startsWith("/brand/"))));
  useEffect(() => {
    const current = stubRef.current;
    if (!current || !needsResolution || account.status === "loading") return;
    const ac = new AbortController();
    void resolveStubVersionArtifacts(current, { signedIn, signal: ac.signal }).then((map) => {
      if (!ac.signal.aborted) setState({ stubId: current.id, signatures: Object.fromEntries(current.versions.map((v) => [v.id, JSON.stringify(v.art)])), map });
    });
    return () => ac.abort();
  }, [key, needsResolution, signedIn, account.status, tick]);
  useEffect(() => {
    if (!signedIn || !needsResolution) return;
    const retry = () => setTick((n) => n + 1);
    window.addEventListener(WALL_SYNCED, retry);
    return () => window.removeEventListener(WALL_SYNCED, retry);
  }, [signedIn, needsResolution]);
  const retryArtifacts = useCallback(() => setTick((n) => n + 1), []);
  const resolutions: Record<string, ResolvedArtifactRef> = {};
  if (stub && state?.stubId === stub.id) {
    for (const v of stub.versions) {
      if (state.signatures[v.id] === JSON.stringify(v.art) && state.map[v.id]) resolutions[v.id] = state.map[v.id];
    }
  }
  return { resolutions, retryArtifacts };
}
