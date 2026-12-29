// Serialized into the inspected page. A flip can change the accessible label
// before the faces swap, without ever changing the figure's bounding box.
export function screenReady(figure, back) {
  if (!figure || figure.getAttribute("aria-label")?.endsWith(", back") !== back) return false;
  const moving = (animation) =>
    (animation.pending || animation.playState === "running") &&
    Number.isFinite(animation.effect?.getComputedTiming().endTime);
  if (figure.getAnimations({ subtree: true }).some(moving)) return false;
  for (let parent = figure.parentElement; parent; parent = parent.parentElement) {
    if (parent.getAnimations().some(moving)) return false;
  }
  return true;
}
