import type { DesignVersion, Stub } from "../types";
import { currentVersion } from "../types";
import type { ArtifactResolutions } from "../versions/retention";
import { artNotComparable, historyArt, listVersions, sameArt, versionHash } from "../versions/versions";

// Compare what remains visible, without removing shaping characters from the label.
function labelKey(label: string): string {
  return label.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFC").trim().replace(/[ \t\n\f\r\u00a0]+/g, " ");
}

/** One choice per earlier artwork, preferring a version in the current edition. */
export function earlierArtChoices(stub: Stub, resolutions: ArtifactResolutions = {}): { version: DesignVersion; label: string; reference: string }[] {
  const current = currentVersion(stub);
  const currentArt = historyArt(stub, current);
  const earlier: { version: DesignVersion; art: DesignVersion["art"] }[] = [];
  for (const version of listVersions(stub)) {
    if (version.id === current.id) continue;
    const art = historyArt(stub, version);
    // The shortcut restores the saved version directly, so it needs artwork that can render there.
    if (artNotComparable(art) || sameArt(art, currentArt)) continue;
    const lookup = resolutions[version.id];
    const src = art.src;
    const local = art.kind === "procedural" || (!!src && (src.startsWith("data:") ||
      (/^\/brand\/[A-Za-z0-9._/-]+$/.test(src) && !src.includes(".."))));
    if (!local && (!lookup || lookup.stubId !== stub.id || lookup.versionId !== version.id ||
      lookup.status !== "resolved" || !lookup.src || lookup.serverRef !== src)) continue;
    if (local && lookup && lookup.stubId === stub.id && lookup.versionId === version.id &&
      lookup.status !== "inline" && lookup.status !== "resolved") continue;
    const index = earlier.findIndex((choice) => sameArt(choice.art, art));
    if (index < 0) earlier.push({ version, art });
    else if (version.edition === current.edition && earlier[index].version.edition !== current.edition) earlier[index] = { version, art };
  }

  const bases = earlier.map(({ version, art }) => {
    const name = art.vibe === "photo" ? "Your photo" : art.vibe;
    // Strip bidi embeddings, overrides and isolates so they cannot reorder the displayed label.
    const normalized = name?.replace(/[\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "")
      .normalize("NFC").trim();
    const display = normalized?.replace(/[ \t\n\f\r\u00a0]+/g, " ") || "";
    return labelKey(display) ? display : (version.parentId ? "Remix" : "First art");
  });
  // Reserve every literal base before assigning suffixes, including names appearing later in history.
  const reserved = new Set(bases.map(labelKey));
  const used = new Set<string>();
  const hashCounts = new Map<string, number>();
  return earlier.map(({ version }, index) => {
    const base = bases[index];
    let label = base;
    if (used.has(labelKey(label))) {
      let suffix = 2;
      while (used.has(labelKey(`${base} ${suffix}`)) || reserved.has(labelKey(`${base} ${suffix}`))) suffix++;
      label = `${base} ${suffix}`;
    }
    used.add(labelKey(label));

    // Different names can render identically in mixed-direction text. Keep the short reference unique too.
    const hash = versionHash(version);
    const count = (hashCounts.get(hash) ?? 0) + 1;
    hashCounts.set(hash, count);
    return { version, label, reference: count === 1 ? hash : `${hash} (${count})` };
  });
}
