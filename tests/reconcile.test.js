import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeTimetables } from "../public/reconcile.js";

function timetable() {
  return {
    days: [
      { start: "10:00", changeover: 10, bands: [{ name: "Alpha", duration: 25 }, { name: "Beta", duration: 35 }] },
      { start: "12:00", changeover: 5, bands: [{ name: "Gamma", duration: 40 }] },
    ],
  };
}

test("merges a running-order change with concurrent duration and start-time changes", () => {
  const base = timetable();
  const local = timetable();
  const remote = timetable();
  local.days[0].bands.reverse();
  remote.days[0].bands[0].duration = 50;
  remote.days[1].start = "13:45";

  const result = mergeTimetables(base, local, remote);
  assert.equal(result.conflict, false);
  assert.deepEqual(result.schedule.days[0].bands, [{ name: "Beta", duration: 35 }, { name: "Alpha", duration: 50 }]);
  assert.equal(result.schedule.days[1].start, "13:45");
});

test("chooses a conflicting value while preserving changes to other settings", () => {
  const base = timetable();
  const local = timetable();
  const remote = timetable();
  local.days[0].start = "09:00";
  remote.days[0].start = "11:00";
  remote.days[1].changeover = 17;

  const latest = mergeTimetables(base, local, remote);
  const keepLocal = mergeTimetables(base, local, remote, true);
  assert.equal(latest.conflict, true);
  assert.equal(latest.schedule.days[0].start, "11:00");
  assert.equal(keepLocal.schedule.days[0].start, "09:00");
  assert.equal(keepLocal.schedule.days[1].changeover, 17);
});

test("resolves a move between days together with the affected band lists", () => {
  const base = timetable();
  const local = timetable();
  const remote = timetable();
  local.days[1].bands.push(local.days[0].bands.pop());
  remote.days[1].bands[0].duration = 45;

  const latest = mergeTimetables(base, local, remote);
  assert.equal(latest.conflict, true);
  assert.deepEqual(latest.schedule.days, remote.days);
  assert.deepEqual(mergeTimetables(base, local, remote, true).schedule.days, local.days);
});
