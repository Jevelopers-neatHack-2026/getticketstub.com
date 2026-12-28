"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/customer/account/useAccount";
import { WALL_SYNCED } from "@/customer/account/sync";
import type { Stub } from "../types";
import { historyArt } from "./history-art";
import { artUnavailable, resolveStubVersionArtifacts, type ArtifactResolutions } from "./retention";

export function useArtifactResolutions(stub: Stub | null) {
  const account = useAccount();
  const signedIn = account.status === "in";
  const accountId = account.account?.id;
  const [tick, setTick] = useState(0);
  const stubRef = useRef(stub);
  useEffect(() => { stubRef.current = stub; }, [stub]);
  const key = useMemo(() => {
    const artwork = stub?.versions.filter((v) => !v.id.startsWith("preview-")).map((v) => [v.id, v.parentId, v.art]);
    return JSON.stringify([account.status, accountId, tick, stub?.id, artwork]);
  }, [stub, account.status, accountId, tick]);
  // A key can recur (A → B → A) while the intervening request is still pending.
  // Object identity ties the result to this occurrence of the key.
  const generation = useMemo(() => ({ key }), [key]);
  const [state, setState] = useState<{ generation: typeof generation; map: ArtifactResolutions } | null>(null);
  const needsResolution = !!stub?.versions.some((v) => !v.id.startsWith("preview-") && (artUnavailable(historyArt(stub, v)) || (!!v.art.src && !v.art.src.startsWith("data:") && !v.art.src.startsWith("/brand/"))));
  useEffect(() => {
    const current = stubRef.current;
    if (!current || !needsResolution || account.status === "loading") return;
    const ac = new AbortController();
    void resolveStubVersionArtifacts(current, { signedIn, signal: ac.signal }).then((map) => {
      if (!ac.signal.aborted) setState({ generation, map });
    });
    return () => ac.abort();
  }, [generation, needsResolution, signedIn, account.status]);
  useEffect(() => {
    if (!signedIn || !needsResolution) return;
    const retry = () => setTick((n) => n + 1);
    window.addEventListener(WALL_SYNCED, retry);
    return () => window.removeEventListener(WALL_SYNCED, retry);
  }, [signedIn, needsResolution]);
  const retryArtifacts = useCallback(() => setTick((n) => n + 1), []);
  const resolutions = state?.generation === generation ? state.map : {};
  return { resolutions, retryArtifacts };
}
