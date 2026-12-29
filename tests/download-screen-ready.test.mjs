import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { screenReady } from "../scripts/lib/download-screen-ready.mjs";

const ready = runInNewContext(`(${screenReady.toString()})`);
const motion = (endTime) => ({ playState: "running", effect: { getComputedTiming: () => ({ endTime }) } });

test("a stationary figure is not ready until its back has actually finished flipping", () => {
  const flip = motion(380);
  const figure = {
    getAttribute: () => "Concert, classic edition stub",
    getAnimations: ({ subtree }) => subtree ? [flip] : [],
  };
  assert.equal(ready(figure, true), false);
  figure.getAttribute = () => "Concert, classic edition stub, back";
  assert.equal(ready(figure, true), false);
  flip.playState = "finished";
  assert.equal(ready(figure, true), true);
  assert.equal(ready(figure, false), false);
});

test("checkout waits for a parent fade even at fixed coordinates, allowing looping decoration", () => {
  const fade = motion(500);
  const figure = {
    getAttribute: () => "Concert, classic edition stub",
    getAnimations: () => [motion(Infinity)],
    parentElement: { getAnimations: () => [fade] },
  };
  assert.equal(ready(figure, false), false);
  fade.playState = "finished";
  assert.equal(ready(figure, false), true);
});
