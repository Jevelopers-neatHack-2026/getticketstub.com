// Follow the board toolbar's roving tab stop, then verify End moves focus to Fullscreen.
export async function reachBoardFullscreen(page, tabTo) {
  if (!(await tabTo(`e.getAttribute("aria-label") === "Zoom out" && e.closest('[role="toolbar"][aria-label="Board view"]')`))) return false;
  await page.key("End");
  return page.eval(`(() => { const e = document.activeElement; return !!(e && e.getAttribute("aria-label") === "Fullscreen" && e.closest('[role="toolbar"][aria-label="Board view"]')); })()`);
}
