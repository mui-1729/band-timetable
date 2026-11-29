import { test } from "node:test";
import assert from "node:assert/strict";
import { LiveTimetable } from "../public/live.js";

const snapshot = {
  revision: 1,
  schedule: { days: [{ start: "12:00", changeover: 5, bands: [{ name: "Alpha", duration: 30 }] }] },
};

test("automatically saves an edit and applies the broadcast to another editor", async () => {
  let first = structuredClone(snapshot.schedule);
  let second = structuredClone(snapshot.schedule);
  const saved = Promise.withResolvers();
  const observer = new LiveTimetable("test", snapshot, {
    readDraft: () => second,
    replaceDraft: (schedule) => { second = schedule; },
    isPaused: () => false,
    onState: () => {},
  });
  const editor = new LiveTimetable("test", snapshot, {
    readDraft: () => first,
    replaceDraft: (schedule) => { first = schedule; },
    isPaused: () => false,
    request: async (path, { method, data }) => {
      assert.equal(method, "PUT");
      assert.equal(path, "/api/schedules/test");
      assert.equal(data.revision, 1);
      assert.equal(data.schedule.days[0].bands[0].duration, 48);
      observer.receive({ revision: 2, schedule: data.schedule });
      return { revision: 2 };
    },
    onState: ({ dirty }) => { if (!dirty) saved.resolve(); },
  });
  first.days[0].bands[0].duration = 48;
  editor.changed();
  await Promise.race([saved.promise, new Promise((_, reject) => {
    AbortSignal.timeout(2_000).addEventListener("abort", () => reject(new Error("Autosave timed out")));
  })]);
  assert.equal(editor.base.revision, 2);
  assert.equal(second.days[0].bands[0].duration, 48);
  observer.receive(snapshot);
  assert.equal(second.days[0].bands[0].duration, 48);
});

test("keeps a draft during a conflict and applies unrelated edits after resolving it", async () => {
  let draft = structuredClone(snapshot.schedule);
  const saved = Promise.withResolvers();
  let paused = true;
  let latestState;
  const editor = new LiveTimetable("test", snapshot, {
    readDraft: () => structuredClone(draft),
    replaceDraft: (schedule) => { draft = schedule; },
    isPaused: () => paused,
    request: async (_, { data }) => {
      assert.equal(data.revision, 2);
      assert.equal(data.schedule.days[0].start, "13:00");
      assert.equal(data.schedule.days[0].changeover, 15);
      return { revision: 3 };
    },
    onState: (state) => {
      latestState = state;
      if (!state.dirty) saved.resolve();
    },
  });
  draft.days[0].start = "11:00";
  draft.days[0].changeover = 15;
  editor.changed();
  const remote = structuredClone(snapshot.schedule);
  remote.days[0].start = "13:00";
  editor.receive({ revision: 2, schedule: remote });
  paused = false;
  editor.resume();
  assert.equal(latestState.conflict, true);
  assert.equal(draft.days[0].start, "11:00");
  editor.resolve("remote");
  await Promise.race([saved.promise, new Promise((_, reject) => {
    AbortSignal.timeout(2_000).addEventListener("abort", () => reject(new Error("Resolved save timed out")));
  })]);
  assert.equal(latestState.conflict, false);
  assert.equal(editor.base.revision, 3);
});
