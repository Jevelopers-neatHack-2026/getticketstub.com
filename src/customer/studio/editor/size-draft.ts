import type { StubOrientation, StubPerforation } from "../types";
import { formatDimValue, MM_PER_INCH, validateCustomSize, type SizeUnit } from "../stub/sizes";

export interface SizeDraftAxis {
  text: string;
  inches: number | null;
}

export function axisFromInches(inches: number, unit: SizeUnit): SizeDraftAxis {
  return { text: formatDimValue(inches, unit), inches };
}

export function editAxis(text: string, unit: SizeUnit): SizeDraftAxis {
  // Do not turn an empty or unfinished number into zero, or reinterpret it on a unit switch.
  const complete = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text.trim());
  const value = complete ? Number(text) : NaN;
  return { text, inches: Number.isFinite(value) ? (unit === "in" ? value : value / MM_PER_INCH) : null };
}

export function displayAxis(axis: SizeDraftAxis, unit: SizeUnit): SizeDraftAxis {
  return axis.inches === null ? axis : axisFromInches(axis.inches, unit);
}

export function validateSizeDraft(width: SizeDraftAxis, height: SizeDraftAxis, orientation: StubOrientation, perforation: StubPerforation, displayUnit: SizeUnit) {
  return validateCustomSize({ width: width.inches ?? NaN, height: height.inches ?? NaN, unit: "in", displayUnit, orientation, perforation });
}
