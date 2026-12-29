/** Values emitted when research has no answer. Compare without case or surrounding whitespace. */
export function isPendingPlaceholder(value: string): boolean {
  return ["", "pending", "not known yet", "weather lookup unavailable", "needs a city and a date", "needs a city"].includes(value.trim().toLowerCase());
}
