import { type DesignVersion, type Stub } from "../types";
import { atVersion } from "../editor/ops";

/** Build the preview stub for a specific version, reflecting recorded historical material/finish/personalization when available. */
export function previewStubForVersion(stub: Stub, v: DesignVersion): Stub {
  const base = atVersion(stub, v.id);
  if (v.id === stub.currentVersionId || !v.context) return base;
  return {
    ...base,
    material: v.context.material,
    finish: v.context.finish,
    personal: {
      ...base.personal,
      titleFont: v.context.personal.titleFont as 0 | 1 | 2 | 3,
      titleColor: v.context.personal.titleColor,
      foilTitle: v.context.personal.foilTitle,
      hiddenFields: [...v.context.personal.hiddenFields],
      note: v.context.personal.note,
      stubSize: v.context.personal.stubSize,
      typography: v.context.personal.typography,
      assetOverlay: v.context.personal.assetOverlay,
    },
  };
}
