import type { DesignVersion, Stub } from "../types";
import { currentVersion } from "../types";
import { listVersions, sameArt } from "../versions/versions";

// Compare what remains visible, without removing shaping characters from the label.
function labelKey(label: string): string {
  return label.replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFC").trim().replace(/[ \t\n\f\r\u00a0]+/g, " ");
}

/** One choice per earlier artwork, preferring a version in the current edition. */
export function earlierArtChoices(stub: Stub): { version: DesignVersion; label: string }[] {
  const current = currentVersion(stub);
  const earlier: DesignVersion[] = [];
  for (const version of listVersions(stub)) {
    if (sameArt(version.art, current.art)) continue;
    const index = earlier.findIndex((v) => sameArt(v.art, version.art));
    if (index < 0) earlier.push(version);
    else if (version.edition === current.edition && earlier[index].edition !== current.edition) earlier[index] = version;
  }

  const bases = earlier.map((v) => {
    // Normalize HTML whitespace and nonbreaking spaces that look like ordinary spaces.
    const name = v.art.vibe === "photo" ? "Your photo" : v.art.vibe;
    const normalized = name?.replace(/[\u200B\u2060\uFEFF]/g, "").normalize("NFC").trim();
    const display = normalized?.replace(/[ \t\n\f\r\u00a0]+/g, " ") || "";
    return labelKey(display) ? display : (v.parentId ? "Remix" : "First art");
  });
  // Reserve every literal base before assigning suffixes, including names appearing later in history.
  const reserved = new Set(bases.map(labelKey));
  const used = new Set<string>();
  return earlier.map((version, index) => {
    const base = bases[index];
    let label = base;
    if (used.has(labelKey(label))) {
      let suffix = 2;
      while (used.has(labelKey(`${base} ${suffix}`)) || reserved.has(labelKey(`${base} ${suffix}`))) suffix++;
      label = `${base} ${suffix}`;
    }
    used.add(labelKey(label));
    return { version, label };
  });
}
