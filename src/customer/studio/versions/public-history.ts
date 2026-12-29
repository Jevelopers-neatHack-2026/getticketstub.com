import type { DesignVersion } from "@/customer/studio/types";

/** Match currentVersion's first-match behavior for legacy duplicate IDs. */
export function uniquePublicVersions(versions: DesignVersion[]): DesignVersion[] {
  const seen = new Set<string>();
  return versions.filter((version) => {
    if (seen.has(version.id)) return false;
    seen.add(version.id);
    return true;
  });
}

/** Legacy IDs are exact strings, even when blank. Map each ID and its references together for public display. */
export function publicVersionHistory(versions: DesignVersion[], selectedId: string) {
  const ids = new Map<string, string>();
  const used = new Set<string>();
  function publicId(id: string): string {
    if (!id) return "";
    const existing = ids.get(id);
    if (existing !== undefined) return existing;
    const prefix = id.slice(0, 128);
    const base = prefix.trim() ? prefix : id.trimStart().slice(0, 128) || "version";
    let candidate = base;
    for (let n = 1; used.has(candidate); n++) {
      const suffix = `-${n}`;
      candidate = base.slice(0, 128 - suffix.length) + suffix;
    }
    ids.set(id, candidate);
    used.add(candidate);
    return candidate;
  }

  return {
    currentVersionId: publicId(selectedId),
    versions: uniquePublicVersions(versions).map((v) => ({
      ...v,
      id: publicId(v.id),
      ...(v.parentId !== undefined ? { parentId: publicId(v.parentId) } : {}),
    })),
  };
}
