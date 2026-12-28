// The wall supplies the storage origin. The editor renders from the seeded local stub.
export async function openGenerationEditor(page, base, stub) {
  await page.goto(`${base}/wall`, { settle: 0 });
  await page.eval(`localStorage.clear(); localStorage.setItem("ticketstub.wall.v1", ${JSON.stringify(JSON.stringify([stub]))}); localStorage.setItem("ticketstub.hint.swipe.v1", "1")`);
  await page.goto(`${base}/studio/${stub.id}`, { settle: 0 });
  const ready = await page.waitFor(`document.querySelector("figure[data-edition]") &&
    [...document.querySelectorAll("button")].some(b =>
      b.offsetParent !== null && !b.disabled && b.textContent.trim() === "Remix")`);
  if (!ready) throw new Error("Generation editor did not render the stub and Remix control");
}
