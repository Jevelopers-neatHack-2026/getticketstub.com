import type { ArtLayer, DesignVersion, Stub } from "../types";

export function isUpload(a: ArtLayer): boolean {
  return a.vibe === "own-asset" || a.provenance === "customer";
}

/** Old demo remixes inherited an upload or photo marker. Interpret it only for display and
 * comparison, keeping saved versions and their hashes intact. Follow style copies
 * back to the seed change, stopping on incomplete or cyclic history. */
export function historyArt(stub: Stub, version: DesignVersion): ArtLayer {
  let child = version;
  const seen = new Set<string>();
  while (child.parentId && !seen.has(child.id)) {
    const a = child.art;
    if ((a.vibe !== "own-asset" && a.vibe !== "photo") || a.kind !== "procedural" || a.provenance !== "simulated" ||
        a.src !== undefined || a.assetId !== undefined || a.assetVersion !== undefined ||
        a.unavailable || !Number.isFinite(a.seed)) break;
    seen.add(child.id);
    const parent = stub.versions.find((v) => v.id === child.parentId);
    if (!parent) break;
    const prior = parent.art;
    // Share links drop inline photos without setting unavailable, but keep their live provenance.
    const photoParent = prior.vibe === "photo" &&
      (prior.kind === "image" || prior.unavailable === true || (prior.provenance === "live" && !prior.src));
    if (photoParent || prior.provenance === "customer" || (prior.kind === "image" && isUpload(prior))) {
      if (Number.isFinite(prior.seed) && prior.seed !== a.seed) return { ...version.art, vibe: undefined };
      break;
    }
    child = parent;
  }
  return version.art;
}
