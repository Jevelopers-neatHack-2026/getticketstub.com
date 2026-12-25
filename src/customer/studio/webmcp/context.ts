"use client";
// Reactive bridge connecting mounted intake (/ and /make) and studio editor (/studio/[id])
// state to the WebMCP tool registration lifecycle without duplicating domain logic.
import { useEffect, useSyncExternalStore } from "react";
import { currentVersion, type Stub } from "../types";
import type { WebMcpIntakeHandler, WebMcpProjectSnapshot } from "./types";

interface WebMcpBridgeState {
  activeProject: WebMcpProjectSnapshot | null;
  intakeHandler: WebMcpIntakeHandler | null;
  generation: number;
}

let bridgeState: WebMcpBridgeState = {
  activeProject: null,
  intakeHandler: null,
  generation: 0,
};

const listeners = new Set<() => void>();
const emit = () => listeners.forEach((cb) => cb());

export function projectSnapshotOf(stub: Stub): WebMcpProjectSnapshot {
  const version = currentVersion(stub);
  const facts = stub.event.facts ?? [];
  return {
    stubId: stub.id,
    title: stub.event.title,
    edition: version.edition,
    material: stub.material,
    finish: stub.finish,
    currentVersionId: stub.currentVersionId,
    torn: stub.torn,
    factCount: facts.length,
    keptFactCount: facts.filter((f) => f.kept).length,
    ...(stub.updatedAt !== undefined ? { updatedAt: stub.updatedAt } : {}),
  };
}

export function setWebMcpProject(project: WebMcpProjectSnapshot | null): void {
  const sameId = bridgeState.activeProject?.stubId === project?.stubId;
  bridgeState = {
    ...bridgeState,
    activeProject: project,
    generation: sameId ? bridgeState.generation : bridgeState.generation + 1,
  };
  emit();
}

export function setWebMcpIntakeHandler(handler: WebMcpIntakeHandler | null): void {
  bridgeState = {
    ...bridgeState,
    intakeHandler: handler,
    generation: bridgeState.generation + 1,
  };
  emit();
}

export function getWebMcpBridgeState(): WebMcpBridgeState {
  return bridgeState;
}

export function resetWebMcpBridgeForTests(): void {
  bridgeState = { activeProject: null, intakeHandler: null, generation: 0 };
  emit();
}

export function useWebMcpBridge(): WebMcpBridgeState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => bridgeState,
    () => bridgeState,
  );
}

/** Synchronizes the active studio stub with WebMCP while mounted. */
export function useRegisterWebMcpProject(stub: Stub | null): void {
  const snap = stub ? projectSnapshotOf(stub) : null;
  const key = snap
    ? `${snap.stubId}|${snap.title}|${snap.edition}|${snap.material}|${snap.finish}|${snap.currentVersionId}|${snap.torn}|${snap.factCount}|${snap.keptFactCount}`
    : "";
  useEffect(() => {
    setWebMcpProject(snap);
    return () => setWebMcpProject(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures every snapshot field deterministically
  }, [key]);
}
