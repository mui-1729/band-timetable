import { test } from "node:test";
import assert from "node:assert/strict";
import { bandKey, columnDefaults, formatTime, groupBands, MAX_NAME_LENGTH, parseGrid, resolveBands, scheduleSlots, validateBandName, validateSchedule, validateTimetable } from "../public/timetable.js";
import { googleExportUrl } from "../src/worker.js";

test("validates a renamed band against the other names on its day", () => {
  const others = new Set([bandKey("Blue Sky")]);
  assert.equal(validateBandName("  夜風  ", others), "夜風");
  assert.throws(() => validateBandName("ＢＬＵＥ　ＳＫＹ", others), /重複/);
  assert.throws(() => validateBandName("　 ", others), /文字で入力/);
  assert.throws(() => validateBandName("あ".repeat(MAX_NAME_LENGTH + 1), others), /文字で入力/);
});

test("CSV preserves quoted band names and the original duplicate rows", () => {
  const rows = parseGrid('\uFEFFバンド名,演奏時間（分）,備考\r\n"THE, BAND",20,"メモ\nあり"\r\n\r\n"ｔｈｅ,ｂａｎｄ",35,変更\r\n夜風,,');
  const columns = columnDefaults(rows[0]);
  assert.deepEqual(columns, { hasHeader: true, name: 0, duration: 1 });
  const groups = groupBands(rows, { ...columns, defaultDuration: 30 });
  assert.deepEqual(groups.map((group) => group.map(({ name, duration, number }) => [name, duration, number])), [
    [["THE, BAND", 20, 2], ["ｔｈｅ,ｂａｎｄ", 35, 4]],
    [["夜風", 30, 5]],
  ]);
  assert.equal(groups[0][0].context, "メモ\nあり");
});

test("pasted Sheet cells preserve blank columns and allow choosing the band column", () => {
  const rows = parseGrid("\tバンド名\t持ち時間\n\t夜風\t２５分\n\tBand, Inc.\t15", "\t");
  const columns = columnDefaults(rows[0]);
  const groups = groupBands(rows, { ...columns, defaultDuration: 30 });
  assert.deepEqual(groups.map(([band]) => [band.name, band.duration]), [["夜風", 25], ["Band, Inc.", 15]]);
  assert.throws(() => groupBands(rows, { ...columns, duration: 1, defaultDuration: 30 }), /別の列/);
});

test("duplicate resolution retains the selected later row in each group", () => {
  const rows = parseGrid("バンド名,演奏時間\nAlpha,10\nBeta,15\nSolo,30\nＡＬＰＨＡ,35\nＢＥＴＡ,40");
  const groups = groupBands(rows, { ...columnDefaults(rows[0]), defaultDuration: 30 });
  assert.equal(resolveBands(groups, new Map([["duplicate-2", "5"]])), null);
  assert.deepEqual(resolveBands(groups, new Map([["duplicate-2", "5"], ["duplicate-3", "6"]])), [
    { name: "Solo", duration: 30 }, { name: "ＡＬＰＨＡ", duration: 35 }, { name: "ＢＥＴＡ", duration: 40 },
  ]);
});

test("changing the running order recalculates every slot and the day rollover", () => {
  const schedule = validateSchedule({
    start: "23:40",
    changeover: 10,
    bands: [{ name: "夜風", duration: 20 }, { name: "青空", duration: 25 }],
  });
  const times = (value) => scheduleSlots(value).map(({ start, end }) => [formatTime(start), formatTime(end)]);
  assert.deepEqual(times(schedule), [["23:40", "翌日 00:00"], ["翌日 00:10", "翌日 00:35"]]);
  schedule.bands.reverse();
  assert.deepEqual(times(schedule), [["23:40", "翌日 00:05"], ["翌日 00:15", "翌日 00:35"]]);
});

test("shared schedules reject unresolved duplicates and invalid durations", () => {
  const schedule = { start: "13:00", changeover: 0, bands: [{ name: "A B", duration: 20 }, { name: "ａＢ", duration: 30 }] };
  assert.throws(() => validateSchedule(schedule), /重複/);
  assert.throws(() => validateSchedule({ ...schedule, bands: [{ name: "夜風", duration: -1 }] }), /整数/);
});

test("Google URL import preserves the selected tab and supports published links", () => {
  assert.equal(
    googleExportUrl("https://docs.google.com/spreadsheets/d/sample-sheet-id/edit#gid=12").href,
    "https://docs.google.com/spreadsheets/d/sample-sheet-id/export?format=csv&gid=12",
  );
  assert.equal(
    googleExportUrl("https://docs.google.com/spreadsheets/d/e/sample-published-id/pubhtml?gid=7").href,
    "https://docs.google.com/spreadsheets/d/e/sample-published-id/pub?output=csv&gid=7",
  );
  assert.throws(() => googleExportUrl("https://example.com/spreadsheets/d/sample-sheet-id/edit"), /Google/);
});

test("multi-day timetables support 1 to 3 days and normalize legacy single-day schedules", () => {
  const legacy = validateTimetable({ start: "13:00", changeover: 10, bands: [{ name: "夜風", duration: 30 }] });
  assert.equal(legacy.days.length, 1);
  assert.equal(legacy.days[0].bands[0].name, "夜風");

  const threeDays = validateTimetable({
    days: [
      { start: "13:00", changeover: 10, bands: [{ name: "夜風", duration: 30 }] },
      { start: "11:00", changeover: 15, bands: [{ name: "青空", duration: 25 }] },
      { start: "12:00", changeover: 5, bands: [] },
    ],
  });
  assert.equal(threeDays.days.length, 3);
  assert.equal(threeDays.days[1].start, "11:00");

  assert.throws(() => validateTimetable({
    days: [
      { start: "13:00", changeover: 10, bands: [] },
      { start: "13:00", changeover: 10, bands: [] },
      { start: "13:00", changeover: 10, bands: [] },
      { start: "13:00", changeover: 10, bands: [] },
    ],
  }), /1〜3日/);
});
