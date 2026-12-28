"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccount } from "@/customer/account/useAccount";
import { WALL_SYNCED } from "@/customer/account/sync";
import type { Stub } from "../types";
import { artUnavailable, resolveStubVersionArtifacts, type ArtifactResolutions } from "./retention";

export function useArtifactResolutions(stub: Stub | null) {
  const account = useAccount();
  const signedIn = account.status === "in";
  const accountId = account.account?.id;
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<{ key: string; map: ArtifactResolutions } | null>(null);
  const stubRef = useRef(stub);
  useEffect(() => { stubRef.current = stub; }, [stub]);
  const key = useMemo(() => {
    const artwork = stub?.versions.filter((v) => !v.id.startsWith("preview-")).map((v) => [v.id, v.art]);
    return JSON.stringify([account.status, accountId, tick, stub?.id, artwork]);
  }, [stub, account.status, accountId, tick]);
  const needsResolution = !!stub?.versions.some((v) => !v.id.startsWith("preview-") && (artUnavailable(v.art) || (!!v.art.src && !v.art.src.startsWith("data:") && !v.art.src.startsWith("/brand/"))));
  useEffect(() => {
    const current = stubRef.current;
    if (!current || !needsResolution || account.status === "loading") return;
    const ac = new AbortController();
    void resolveStubVersionArtifacts(current, { signedIn, signal: ac.signal }).then((map) => {
      if (!ac.signal.aborted) setState({ key, map });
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
  // A retry or a changed artwork set must not reuse a previous verification.
  const resolutions = state?.key === key ? state.map : {};
  return { resolutions, retryArtifacts };
}
