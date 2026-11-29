import { test } from "node:test";
import assert from "node:assert/strict";
import { dropSlot, edgeScroll } from "../public/drag.js";

test("uses one insertion line throughout the gap between the same two rows", () => {
  const centers = [100, 200, 300];
  assert.deepEqual(dropSlot(centers, 130, 2), { index: 1, anchorIndex: 1, side: "before" });
  assert.deepEqual(dropSlot(centers, 195, 2), { index: 1, anchorIndex: 1, side: "before" });
  assert.deepEqual(dropSlot(centers, 70, 2), { index: 0, anchorIndex: 0, side: "before" });
  assert.equal(dropSlot(centers, 250, 2), null);
  assert.deepEqual(dropSlot(centers, 330, 0), { index: 2, anchorIndex: 2, side: "after" });
  assert.deepEqual(dropSlot([], 150), { index: 0, anchorIndex: -1, side: "empty" });
});

test("scrolls up at the top, down at the bottom, and stays still in the middle", () => {
  assert.equal(edgeScroll(250, 500), 0);
  assert.equal(edgeScroll(36, 500), -9);
  assert.equal(edgeScroll(464, 500), 9);
  assert.equal(edgeScroll(0, 500), -18);
  assert.equal(edgeScroll(510, 500), 18);
});
