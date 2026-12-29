interface PointSizeBounds {
  minPt: number;
  maxPt: number;
  stepPt: number;
}

/** A draft is committed only when it is a complete, in-range step. */
export function validatePointSize(draft: string, bounds: PointSizeBounds): number | null {
  if (!/^\d+(?:\.\d+)?$/.test(draft.trim())) return null;
  const value = Number(draft);
  if (!Number.isFinite(value) || value < bounds.minPt || value > bounds.maxPt) return null;
  const steps = (value - bounds.minPt) / bounds.stepPt;
  return Math.abs(steps - Math.round(steps)) < 1e-9 ? value : null;
}

export function stepPointSize(value: number, direction: -1 | 1, bounds: PointSizeBounds): number {
  return Math.max(bounds.minPt, Math.min(bounds.maxPt, value + direction * bounds.stepPt));
}
