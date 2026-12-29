import type { ArtLayer, DesignVersion, Stub } from "../types";

export function isUpload(a: ArtLayer): boolean {
  return a.vibe === "own-asset" || a.provenance === "customer";
}

function isDemoArt(a: ArtLayer): boolean {
  if (a.provenance !== "simulated" || a.assetId !== undefined || a.assetVersion !== undefined || a.unavailable) return false;
  return a.kind === "procedural" ? a.src === undefined : a.kind === "image" && a.src === "/brand/mockup-art-glasgow.webp";
}

/** Old demo remixes could inherit an upload or photo marker or take it literally from
 * an Ask prompt. Follow style copies back to the seed change for display and comparison
 * only, keeping saved versions and their hashes intact. */
export function historyArt(stub: Stub, version: DesignVersion): ArtLayer {
  let child = version;
  const seen = new Set<string>();
  while (child.parentId && !seen.has(child.id)) {
    const a = child.art;
    if ((a.vibe !== "own-asset" && a.vibe !== "photo") || a.kind !== "procedural" || !isDemoArt(a) || !Number.isFinite(a.seed)) break;
    seen.add(child.id);
    const parent = stub.versions.find((v) => v.id === child.parentId);
    if (!parent) break;
    const prior = parent.art;
    // Live provenance identifies a generated image or photo even after sharing drops its source.
    // Only the procedural remix can be recovered from this evidence.
    const photoParent = prior.vibe === "photo" && (prior.kind === "image" || prior.unavailable === true);
    const uploadParent = prior.provenance === "customer" || (prior.kind === "image" && isUpload(prior));
    const demoParent = isDemoArt(prior) && prior.vibe !== "own-asset" && prior.vibe !== "photo";
    if (prior.provenance === "live" || demoParent || photoParent || uploadParent) {
      if (Number.isFinite(prior.seed) && prior.seed !== a.seed) return { ...version.art, vibe: undefined };
      break;
    }
    child = parent;
  }
  return version.art;
}
