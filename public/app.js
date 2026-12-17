import {
  DEFAULT_DURATION, MAX_DAYS, MAX_DURATION, MAX_INPUT_BYTES, MAX_NAME_LENGTH, bandKey, columnDefaults,
  formatTime, groupBands, minuteValue, parseGrid, resolveBands, scheduleSlots,
  validateBandName, validateSchedule, validateTimetable,
} from "./timetable.js";
import { LiveTimetable } from "./live.js";
import { sameTimetableValue } from "./reconcile.js";
import { dropSlot, edgeScroll } from "./drag.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const byId = (id) => document.getElementById(id);
const controls = {
  printButton: byId("print-button"),
  editor: byId("editor"), fields: byId("editor-fields"), importPanel: byId("import-panel"),
  urlForm: byId("url-form"), sheetUrl: byId("sheet-url"), paste: byId("paste"), readPaste: byId("read-paste"),
  file: byId("file"), dropzone: byId("file-dropzone"),
  importOptions: byId("import-options"), inputSummary: byId("input-summary"),
  nameColumn: byId("name-column"), durationColumn: byId("duration-column"), hasHeader: byId("has-header"),
  defaultDuration: byId("default-duration"), targetDayField: byId("target-day-field"), targetDay: byId("target-day"),
  check: byId("check"), duplicateForm: byId("duplicate-form"),
  duplicates: byId("duplicate-options"), importMessage: byId("import-message"),
  timetable: byId("timetable"), daysContainer: byId("days-container"),
  sharing: byId("sharing"), save: byId("save"), reload: byId("reload"),
  message: byId("message"), links: byId("links"), shareLink: byId("share-link"),
  syncStatus: byId("sync-status"), syncChoices: byId("sync-choices"),
  useMine: byId("use-mine"), useLatest: byId("use-latest"),
  dragHelp: byId("drag-help"),
  renameDialog: byId("rename-dialog"), renameForm: byId("rename-form"),
  renameInput: byId("rename-input"), renameError: byId("rename-error"), renameCancel: byId("rename-cancel"),
};

const dayButtons = [...document.querySelectorAll("[data-days]")];
const importTabs = [...document.querySelectorAll("[data-import-tab]")];
const importPanels = [...document.querySelectorAll("[data-import-panel]")];
const compactDrag = matchMedia("(max-width: 640px)");
const dropMarker = element("span", undefined, "drop-marker");
dropMarker.setAttribute("aria-hidden", "true");
dropMarker.append(element("span", "ここに移動"));

const fragment = new URLSearchParams(location.hash.slice(1));
let shareId = fragment.get("s");
let live;
let ready = !shareId;
let busy = false;
let dirty = false;
let days = [{ start: "13:00", changeover: 10, bands: [] }];
let inputRows = [];
let duplicateGroups = [];
let drag;
let renaming;
const copyTimers = new WeakMap();

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function gripIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  for (const [cx, cy] of [[5.5, 4], [10.5, 4], [5.5, 8], [10.5, 8], [5.5, 12], [10.5, 12]]) {
    const dot = document.createElementNS(SVG_NS, "circle");
    dot.setAttribute("cx", String(cx));
    dot.setAttribute("cy", String(cy));
    dot.setAttribute("r", "1");
    dot.setAttribute("fill", "currentColor");
    svg.append(dot);
  }
  return svg;
}

function setBanner(node, text, tone = "") {
  node.textContent = text;
  if (tone && text) node.dataset.tone = tone;
  else delete node.dataset.tone;
}

function message(text, tone = "") {
  setBanner(controls.message, text, tone);
}

function importStatus(text, tone = "") {
  setBanner(controls.importMessage, text, tone);
}

function totalBands() {
  return days.reduce((sum, day) => sum + day.bands.length, 0);
}

function formatDurationTotal(minutes) {
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hours === 0) return mins + "分";
  if (mins === 0) return hours + "時間";
  return hours + "時間" + mins + "分";
}

function selectImportTab(name) {
  for (const tab of importTabs) {
    const active = tab.dataset.importTab === name;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of importPanels) {
    panel.hidden = panel.dataset.importPanel !== name;
  }
}

for (const tab of importTabs) {
  tab.addEventListener("click", () => selectImportTab(tab.dataset.importTab));
  tab.addEventListener("keydown", (event) => {
    const index = importTabs.indexOf(tab);
    let next = -1;
    if (event.key === "ArrowRight") next = (index + 1) % importTabs.length;
    else if (event.key === "ArrowLeft") next = (index - 1 + importTabs.length) % importTabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = importTabs.length - 1;
    if (next === -1) return;
    event.preventDefault();
    selectImportTab(importTabs[next].dataset.importTab);
    importTabs[next].focus();
  });
}

async function request(path, { method = "GET", data } = {}) {
  const headers = {};
  if (data !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, {
    method, headers, signal: AbortSignal.timeout?.(15_000),
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) {
    throw Object.assign(new Error(result.error ?? "通信に失敗しました。"), { status: response.status, payload: result });
  }
  return result;
}

function shareUrl() {
  const url = new URL("/", location.origin);
  url.hash = new URLSearchParams({ s: shareId }).toString();
  return url.href;
}

function syncTargetDaySelect() {
  controls.targetDayField.hidden = days.length === 1;
  if (controls.targetDay.options.length === days.length) return;
  const previous = Number(controls.targetDay.value || 0);
  const options = days.map((_, index) => new Option((index + 1) + "日目", String(index)));
  controls.targetDay.replaceChildren(...options);
  controls.targetDay.value = String(Math.min(previous, days.length - 1));
}

function renderShell() {
  const hasBands = totalBands() > 0;
  controls.editor.hidden = !ready;
  controls.timetable.hidden = !ready;
  controls.sharing.hidden = false;
  controls.save.hidden = !ready || Boolean(shareId);
  controls.reload.hidden = !shareId;
  controls.links.hidden = !ready || !shareId;
  controls.printButton.hidden = !ready || !hasBands;
  byId("poster-button").hidden = controls.printButton.hidden;
  controls.dragHelp.hidden = !hasBands;
  controls.fields.disabled = busy;
  controls.save.disabled = busy || !hasBands;
  controls.reload.disabled = busy;
  controls.useMine.disabled = busy;
  controls.useLatest.disabled = busy;
  for (const btn of dayButtons) {
    btn.setAttribute("aria-pressed", String(Number(btn.dataset.days) === days.length));
    btn.disabled = busy || !ready;
  }
  syncTargetDaySelect();
  if (shareId && ready) {
    controls.shareLink.value = shareUrl();
  }
}

function setBusy(value) {
  busy = value;
  renderShell();
  controls.daysContainer.querySelectorAll("button, input, select").forEach((field) => {
    field.disabled = value || field.dataset.edge === "true";
  });
  if (!value) live?.resume();
}

function markChanged() {
  dirty = true;
  if (live) live.changed();
  else renderShell();
}

function currentTimetable() {
  return validateTimetable({ days });
}

function renderDayTimes(dayIndex) {
  const panel = controls.daysContainer.querySelector('.day-panel[data-day="' + dayIndex + '"]');
  if (!panel) return;
  const day = days[dayIndex];
  const list = panel.querySelector(".band-list");
  const endEl = panel.querySelector(".end-time");
  const metaEl = panel.querySelector(".meta-line");

  endEl.textContent = "";
  delete endEl.dataset.tone;
  delete list.dataset.changeover;
  metaEl.textContent = "";
  if (!day.bands.length) return;

  let schedule;
  let slots = [];
  try {
    schedule = validateSchedule(day);
    slots = scheduleSlots(schedule);
  } catch (error) {
    endEl.textContent = error.message;
    endEl.dataset.tone = "error";
  }

  if (schedule && slots.length) {
    const first = slots[0];
    const last = slots.at(-1);
    endEl.textContent = "終了 " + formatTime(last.end);
    metaEl.textContent = day.bands.length + "組 · 計" + formatDurationTotal(last.end - first.start);

    if (schedule.changeover > 0) {
      list.dataset.changeover = "true";
      const label = "転換 " + schedule.changeover + "分";
      for (const item of list.children) item.dataset.changeoverLabel = label;
    } else {
      for (const item of list.children) delete item.dataset.changeoverLabel;
    }
  }

  list.querySelectorAll(".slot").forEach((label, index) => {
    const slot = slots[index];
    label.textContent = slot ? formatTime(slot.start) + " – " + formatTime(slot.end) : "—";
  });
}

function renderDays() {
  const multi = days.length > 1;
  const panels = days.map((day, dayIndex) => {
    const panel = element("section", undefined, "panel day-panel");
    panel.dataset.day = String(dayIndex);
    panel.setAttribute("aria-label", multi ? (dayIndex + 1) + "日目" : "タイムテーブル");

    const head = element("div", undefined, "day-head");
    const dayControls = element("div", undefined, "day-controls");

    if (multi) {
      dayControls.append(element("h2", (dayIndex + 1) + "日目", "day-title"));
    }

    const startLabel = element("label", undefined, "inline-field");
    startLabel.append(element("span", "開始"));
    const startInput = element("input", undefined, "input input-time");
    startInput.type = "time";
    startInput.value = day.start;
    startInput.required = true;
    startInput.disabled = busy;
    startInput.setAttribute("aria-label", (multi ? (dayIndex + 1) + "日目の" : "") + "開始時刻");
    startInput.addEventListener("input", () => {
      day.start = startInput.value;
      markChanged();
      renderDayTimes(dayIndex);
      message("");
    });
    startLabel.append(startInput);

    const changeLabel = element("label", undefined, "inline-field");
    changeLabel.append(element("span", "転換"));
    const changeInput = element("input", undefined, "input input-num");
    changeInput.type = "number";
    changeInput.min = "0";
    changeInput.max = String(MAX_DURATION);
    changeInput.value = String(day.changeover);
    changeInput.required = true;
    changeInput.disabled = busy;
    changeInput.setAttribute("aria-label", (multi ? (dayIndex + 1) + "日目の" : "") + "転換時間（分）");
    changeInput.addEventListener("input", () => {
      day.changeover = changeInput.value;
      markChanged();
      renderDayTimes(dayIndex);
      message("");
    });
    changeLabel.append(changeInput, element("span", "分", "unit"));

    dayControls.append(startLabel, changeLabel);

    const summary = element("div", undefined, "day-summary");
    summary.append(element("p", "", "meta-line"), element("p", "", "end-time"));
    head.append(dayControls, summary);
    panel.append(head);

    if (!day.bands.length) {
      panel.append(element(
        "p",
        multi ? "他日からドラッグ、または取り込み先を選んで追加できます。" : "バンドを取り込むと、ここに表示されます。",
        "empty-line",
      ));
    }

    const list = element("ol", undefined, "band-list");
    list.dataset.day = String(dayIndex);

    for (let index = 0; index < day.bands.length; index++) {
      const band = day.bands[index];
      const item = element("li");
      item.dataset.day = String(dayIndex);
      item.dataset.index = String(index);

      const row = element("div", undefined, "band-row");
      const lead = element("div", undefined, "band-lead");
      lead.dataset.reorder = "";

      const handle = element("span", undefined, "drag-handle");
      handle.title = "ドラッグで移動";
      handle.append(gripIcon());

      const order = element("span", String(index + 1), "band-order");
      const time = element("span", undefined, "slot");
      const name = element("button", band.name, "band-name");
      name.type = "button";
      name.disabled = busy;
      name.setAttribute("aria-label", band.name + "の名前を変更");
      name.setAttribute("aria-haspopup", "dialog");
      name.addEventListener("click", () => openBandRename(dayIndex, index, name));

      const nameCell = element("div", undefined, "band-name-cell");
      nameCell.append(name);
      lead.append(handle, order, time, nameCell);
      row.append(lead);

      const actions = element("div", undefined, "band-actions");

      const durationLabel = element("label", undefined, "duration-field");
      const duration = element("input", undefined, "input input-num duration-input");
      duration.type = "number";
      duration.min = "1";
      duration.max = String(MAX_DURATION);
      duration.value = String(band.duration);
      duration.required = true;
      duration.disabled = busy;
      duration.setAttribute("aria-label", band.name + "の演奏時間（分）");
      duration.addEventListener("input", () => {
        try {
          band.duration = minuteValue(duration.value, 1, MAX_DURATION);
          markChanged();
          renderDayTimes(dayIndex);
          message("");
        } catch (error) {
          message(error.message, "error");
        }
      });
      duration.addEventListener("change", () => { duration.value = String(band.duration); });
      durationLabel.append(duration, element("span", "分", "unit"));
      actions.append(durationLabel);

      if (multi) {
        const daySelect = element("select", undefined, "input day-select");
        daySelect.disabled = busy;
        daySelect.setAttribute("aria-label", band.name + "の出演日");
        for (let d = 0; d < days.length; d++) {
          daySelect.append(new Option((d + 1) + "日目", String(d)));
        }
        daySelect.value = String(dayIndex);
        daySelect.addEventListener("change", () => {
          const targetDay = Number(daySelect.value);
          if (!moveBand(dayIndex, index, targetDay, days[targetDay].bands.length)) {
            daySelect.value = String(dayIndex);
          }
        });
        actions.append(daySelect);
      }

      const moveGroup = element("div", undefined, "move-group");
      for (const [direction, steps, title] of [["up", -1, "前へ"], ["down", 1, "後へ"]]) {
        const button = element("button", title, "btn btn-secondary btn-move");
        button.type = "button";
        button.dataset.direction = direction;
        button.dataset.edge = String(index + steps < 0 || index + steps >= day.bands.length);
        button.disabled = busy || button.dataset.edge === "true";
        button.setAttribute("aria-label", band.name + "を" + title + "移動");
        button.addEventListener("click", () => moveBand(dayIndex, index, dayIndex, index + steps, direction));
        moveGroup.append(button);
      }
      actions.append(moveGroup);

      row.append(actions);
      item.append(row);
      list.append(item);
    }

    panel.append(list);
    return panel;
  });

  controls.daysContainer.replaceChildren(...panels);
  renderShell();
  for (let i = 0; i < days.length; i++) renderDayTimes(i);
}

function openBandRename(dayIndex, index, button) {
  if (busy || drag || renaming) return;
  renaming = { dayIndex, index, button };
  controls.renameInput.value = days[dayIndex].bands[index].name;
  setBanner(controls.renameError, "");
  controls.renameInput.removeAttribute("aria-invalid");
  controls.renameDialog.showModal();
  controls.renameInput.select();
}

controls.renameInput.maxLength = MAX_NAME_LENGTH;
controls.renameInput.addEventListener("input", () => {
  setBanner(controls.renameError, "");
  controls.renameInput.removeAttribute("aria-invalid");
});

controls.renameForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!renaming) return;
  const { dayIndex, index } = renaming;
  const { bands } = days[dayIndex];
  const existingKeys = new Set(bands.filter((_, otherIndex) => index !== otherIndex).map(({ name }) => bandKey(name)));
  let nextName;
  try {
    nextName = validateBandName(controls.renameInput.value, existingKeys);
  } catch (error) {
    setBanner(controls.renameError, error.message, "error");
    controls.renameInput.setAttribute("aria-invalid", "true");
    controls.renameInput.focus();
    return;
  }
  if (nextName !== bands[index].name) {
    bands[index].name = nextName;
    markChanged();
    renderDays();
    renaming.button = controls.daysContainer.querySelector(
      '.band-list[data-day="' + dayIndex + '"] > li[data-index="' + index + '"] .band-name',
    );
  }
  controls.renameDialog.close();
});

controls.renameCancel.addEventListener("click", () => controls.renameDialog.close());
controls.renameDialog.addEventListener("close", () => {
  const button = renaming?.button;
  renaming = undefined;
  button?.focus({ preventScroll: true });
  live?.resume();
});

function setDayCount(count) {
  if (busy || count < 1 || count > MAX_DAYS || count === days.length) return;
  if (count > days.length) {
    const template = days.at(-1);
    while (days.length < count) {
      days.push({ start: template.start || "13:00", changeover: template.changeover ?? 10, bands: [] });
    }
    markChanged();
    renderDays();
    message("");
    return;
  }

  const targetDay = days[count - 1];
  const mergedKeys = new Set(targetDay.bands.map((b) => bandKey(b.name)));
  const moving = [];
  for (let i = count; i < days.length; i++) {
    for (const band of days[i].bands) {
      const key = bandKey(band.name);
      if (mergedKeys.has(key)) {
        message("「" + band.name + "」が重複するため日数を減らせません。先に調整してください。", "error");
        return;
      }
      mergedKeys.add(key);
      moving.push(band);
    }
  }
  targetDay.bands.push(...moving);
  days = days.slice(0, count);
  markChanged();
  renderDays();
  message(moving.length ? "余剰日のバンドを" + count + "日目にまとめました。" : "");
}

for (const btn of dayButtons) {
  btn.addEventListener("click", () => setDayCount(Number(btn.dataset.days)));
}

function moveBand(fromDay, fromIndex, toDay, toIndex, direction) {
  if (busy || fromDay < 0 || fromDay >= days.length || toDay < 0 || toDay >= days.length) return false;
  const source = days[fromDay].bands;
  const target = days[toDay].bands;
  if (fromIndex < 0 || fromIndex >= source.length) return false;

  if (fromDay === toDay) {
    if (fromIndex === toIndex || toIndex < 0 || toIndex >= source.length) return false;
    const [band] = source.splice(fromIndex, 1);
    source.splice(toIndex, 0, band);
  } else {
    const band = source[fromIndex];
    const key = bandKey(band.name);
    if (target.some((b) => bandKey(b.name) === key)) {
      message((toDay + 1) + "日目に同じバンド名「" + band.name + "」が既にあるため移動できません。", "error");
      return false;
    }
    source.splice(fromIndex, 1);
    const clamped = Math.max(0, Math.min(toIndex, target.length));
    target.splice(clamped, 0, band);
  }

  markChanged();
  renderDays();
  message("");
  if (direction) {
    const list = controls.daysContainer.querySelector('.band-list[data-day="' + toDay + '"]');
    const row = list?.children[toIndex];
    (row?.querySelector('[data-direction="' + direction + '"]:enabled') ?? row?.querySelector("button:enabled"))?.focus();
  }
  return true;
}

function dropTarget(x, y, active) {
  const panel = document.elementFromPoint(x, y)?.closest(".day-panel");
  if (!panel) return null;
  const day = Number(panel.dataset.day);
  const rows = [...panel.querySelectorAll(".band-list > li")];
  const centers = rows.map((row) => {
    const rect = row.getBoundingClientRect();
    return rect.top + rect.height / 2;
  });
  const slot = dropSlot(centers, y, active.day === day ? active.index : null);
  if (!slot) return null;
  return { day, index: slot.index, anchor: rows[slot.anchorIndex] ?? panel, side: slot.side };
}

function updateDragPreview() {
  if (!drag?.moved) return;
  drag.frame = undefined;
  const { x, y } = drag;
  const scroll = edgeScroll(y, innerHeight);
  const previousScroll = scrollY;
  if (scroll) window.scrollBy(0, scroll);

  const target = dropTarget(x, y, drag);
  if (target?.anchor !== drag.target?.anchor || target?.side !== drag.target?.side) {
    dropMarker.remove();
    if (target) {
      dropMarker.dataset.side = target.side;
      target.anchor.append(dropMarker);
    }
    drag.target = target;
  }
  if (scrollY !== previousScroll) drag.frame = requestAnimationFrame(updateDragPreview);
}

controls.daysContainer.addEventListener("pointerdown", (event) => {
  const lead = event.target.closest("[data-reorder]");
  if (!lead || event.target.closest(".band-name") || busy || drag || !event.isPrimary || event.button !== 0) return;
  if ((event.pointerType === "touch" || compactDrag.matches) && !event.target.closest(".drag-handle")) return;
  const row = lead.closest("li");
  drag = {
    day: Number(row.dataset.day),
    index: Number(row.dataset.index),
    row,
    pointer: event.pointerId,
    startY: event.clientY,
    x: event.clientX,
    y: event.clientY,
    moved: false,
  };
  controls.daysContainer.setPointerCapture(event.pointerId);
});

controls.daysContainer.addEventListener("pointermove", (event) => {
  if (!drag || drag.pointer !== event.pointerId || busy) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.moved) {
    if (Math.abs(drag.y - drag.startY) < 5) return;
    drag.moved = true;
    drag.row.classList.add("is-dragging");
  }
  if (drag.frame === undefined) drag.frame = requestAnimationFrame(updateDragPreview);
});

function finishDrag(event) {
  if (!drag || drag.pointer !== event.pointerId) return;
  const active = drag;
  const target = event.type === "pointerup" && active.moved
    ? dropTarget(event.clientX, event.clientY, active) : null;
  drag = undefined;
  if (active.frame !== undefined) cancelAnimationFrame(active.frame);
  active.row.classList.remove("is-dragging");
  dropMarker.remove();
  if (target) moveBand(active.day, active.index, target.day, target.index);
  live?.resume();
}

for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
  controls.daysContainer.addEventListener(type, finishDrag);
}

function resetDuplicateCheck() {
  duplicateGroups = [];
  controls.duplicates.replaceChildren();
  controls.duplicateForm.hidden = true;
  importStatus("");
}

function columnName(index) {
  let result = "";
  for (let column = index + 1; column > 0; column = Math.floor((column - 1) / 26)) {
    result = String.fromCharCode(65 + (column - 1) % 26) + result;
  }
  return result;
}

function stageInput(read) {
  const rows = read();
  inputRows = rows;
  resetDuplicateCheck();
  const width = Math.max(...rows.map((row) => row.cells.length));
  const defaults = columnDefaults(rows[0]);
  const options = Array.from({ length: width }, (_, index) => {
    const sample = rows.find((row) => row.cells[index]?.trim())?.cells[index].trim().slice(0, 48);
    return new Option(columnName(index) + (sample ? " — " + sample : ""), String(index));
  });
  controls.nameColumn.replaceChildren(...options);
  controls.durationColumn.replaceChildren(new Option("指定なし", "-1"), ...options.map((option) => option.cloneNode(true)));
  controls.nameColumn.value = String(defaults.name);
  controls.durationColumn.value = String(defaults.duration);
  controls.hasHeader.checked = defaults.hasHeader;
  controls.inputSummary.textContent = rows.length + "行を読み込みました。";
  syncTargetDaySelect();
  controls.importOptions.hidden = false;
}

async function readInput(getText, delimiter) {
  if (busy) return;
  controls.importOptions.hidden = true;
  inputRows = [];
  resetDuplicateCheck();
  setBusy(true);
  importStatus("読み込み中…");
  try {
    const text = await getText();
    stageInput(() => parseGrid(text, delimiter));
  } catch (error) {
    importStatus(error.message, "error");
  } finally {
    setBusy(false);
  }
}

function readCsvFile(file) {
  if (!file) return;
  void readInput(() => {
    if (file.size > MAX_INPUT_BYTES) throw new Error("取り込めるCSVは250 KBまでです。");
    return file.text();
  }, ",");
}

controls.defaultDuration.value = DEFAULT_DURATION;
controls.urlForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void readInput(async () => (await request("/api/import", { method: "POST", data: { url: controls.sheetUrl.value } })).csv, ",");
});
controls.readPaste.addEventListener("click", () => { void readInput(() => controls.paste.value, "\t"); });
controls.file.addEventListener("change", () => {
  const file = controls.file.files[0];
  controls.file.value = "";
  readCsvFile(file);
});

if (controls.dropzone) {
  for (const type of ["dragenter", "dragover"]) {
    controls.dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      if (!busy) controls.dropzone.classList.add("is-dragover");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    controls.dropzone.addEventListener(type, (event) => {
      event.preventDefault();
      controls.dropzone.classList.remove("is-dragover");
    });
  }
  controls.dropzone.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) readCsvFile(file);
  });
}

for (const field of [controls.nameColumn, controls.durationColumn, controls.hasHeader, controls.defaultDuration, controls.targetDay]) {
  field.addEventListener("change", resetDuplicateCheck);
}

controls.check.addEventListener("click", () => {
  resetDuplicateCheck();
  try {
    duplicateGroups = groupBands(inputRows, {
      name: Number(controls.nameColumn.value),
      duration: Number(controls.durationColumn.value),
      hasHeader: controls.hasHeader.checked,
      defaultDuration: controls.defaultDuration.value,
    });
    const duplicates = duplicateGroups.filter((group) => group.length > 1);
    for (const group of duplicates) {
      const fieldset = element("fieldset", undefined, "duplicate-group");
      fieldset.append(element("legend", "「" + group[0].name + "」"));
      for (const row of group) {
        const choice = element("label", undefined, "duplicate-choice");
        const radio = element("input");
        radio.type = "radio";
        radio.name = "duplicate-" + group[0].number;
        radio.value = row.number;
        radio.required = true;

        const body = element("span", undefined, "choice-body");
        const main = element("span", undefined, "choice-main");
        main.append(
          element("span", row.number + "行目", "choice-row-num"),
          element("span", row.name, "choice-name"),
          element("span", row.duration + "分", "choice-duration"),
        );
        body.append(main);
        if (row.context) body.append(element("span", row.context, "choice-context"));

        choice.append(radio, body);
        fieldset.append(choice);
      }
      controls.duplicates.append(fieldset);
    }
    const targetIndex = Number(controls.targetDay.value || 0);
    const targetHasBands = days[targetIndex]?.bands.length > 0;
    const summaryText = duplicates.length ? duplicates.length + "組に重複があります。" : "重複はありません。";
    const replaceNote = targetHasBands
      ? " " + (days.length > 1 ? (targetIndex + 1) + "日目の" : "現在の") + "バンド一覧が置き換わります。"
      : "";
    controls.duplicates.prepend(element("p", summaryText + replaceNote, "duplicate-summary"));
    controls.duplicateForm.querySelector("button").textContent = duplicates.length ? "選んだ行で取り込む" : "取り込む";
    controls.duplicateForm.hidden = false;
  } catch (error) {
    importStatus(error.message, "error");
  }
});

controls.duplicateForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const chosen = resolveBands(duplicateGroups, new FormData(controls.duplicateForm));
  if (!chosen) return;
  const targetIndex = Number(controls.targetDay.value || 0);
  days[targetIndex].bands = chosen;
  markChanged();
  renderDays();
  resetDuplicateCheck();
  inputRows = [];
  controls.paste.value = "";
  controls.importOptions.hidden = true;
  controls.importPanel.open = false;
  const prefix = days.length > 1 ? (targetIndex + 1) + "日目に" : "";
  message(prefix + chosen.length + "組を取り込みました。");
});

controls.printButton.addEventListener("click", () => window.print());

const poster = byId("poster");
const posterList = byId("poster-list");
let posterDay = 0;

function fitPoster() {
  if (!poster.open) return;
  for (let size = 22; size >= 12; size--) {
    posterList.style.fontSize = size + "px";
    if (posterList.scrollHeight <= posterList.clientHeight) break;
  }
}

function showPoster(index) {
  const available = days.map((day, i) => i).filter(i => days[i].bands.length);
  if (!available.length) return poster.close();
  const previousDay = posterDay;
  posterDay = available.includes(index) ? index : available[0];
  let day;
  try {
    day = validateSchedule(days[posterDay]);
  } catch (error) {
    poster.close();
    message(error.message, "error");
    return;
  }
  const tabs = byId("poster-days");
  tabs.replaceChildren();
  if (days.length > 1) {
    for (const i of available) {
      const tab = element("button", (i + 1) + "日目");
      tab.setAttribute("aria-pressed", String(i === posterDay));
      tab.onclick = () => showPoster(i);
      tabs.append(tab);
    }
  }
  const scroll = poster.open && previousDay === posterDay ? posterList.scrollTop : 0;
  posterList.replaceChildren(...scheduleSlots(day).map(({ start, end }, i) => {
    const row = element("div", undefined, "poster-row");
    row.append(element("span", formatTime(start) + "–" + formatTime(end)), element("strong", day.bands[i].name));
    return row;
  }));
  if (!poster.open) poster.showModal();
  fitPoster();
  posterList.scrollTop = scroll;
}

byId("poster-button").onclick = () => showPoster(0);
new ResizeObserver(fitPoster).observe(posterList);

function replaceSharedDraft(schedule) {
  const active = document.activeElement;
  const day = active?.closest(".day-panel")?.dataset.day;
  const label = active?.getAttribute("aria-label");
  const target = Number(controls.targetDay.value || 0);
  if (!controls.duplicateForm.hidden && !sameTimetableValue(days[target]?.bands, schedule.days[target]?.bands)) {
    resetDuplicateCheck();
    importStatus("取り込み先が更新されました。もう一度重複を確認してください。");
  }
  days = structuredClone(schedule.days);
  renderDays();
  if (poster.open) showPoster(posterDay);
  if (day === undefined || !label) return;
  const panel = controls.daysContainer.querySelector('.day-panel[data-day="' + day + '"]');
  const matchingField = [...(panel?.querySelectorAll("input, select, button") ?? [])]
    .find((field) => field.getAttribute("aria-label") === label);
  matchingField?.focus({ preventScroll: true });
}

function startLiveSharing(initial) {
  live = new LiveTimetable(shareId, initial, {
    request,
    readDraft: currentTimetable,
    replaceDraft: replaceSharedDraft,
    isPaused: () => busy || Boolean(drag || renaming),
    onState: ({ dirty: hasDraft, conflict, error }) => {
      dirty = hasDraft;
      if (controls.syncChoices.hidden === conflict) controls.syncChoices.hidden = !conflict;
      const text = conflict
        ? "同じ項目が同時に変更されました。残す変更を選んでください。"
        : error;
      if (controls.syncStatus.textContent !== text) {
        setBanner(controls.syncStatus, text, text ? "error" : "");
      }
    },
  });
  live.start();
}

async function loadShare() {
  setBusy(true);
  message("読み込み中…");
  try {
    const result = await request("/api/schedules/" + encodeURIComponent(shareId));
    const timetable = validateTimetable(result.schedule);
    days = structuredClone(timetable.days);
    ready = true;
    dirty = false;
    message("");
    renderDays();
    startLiveSharing({ schedule: timetable, revision: result.revision });
  } catch (error) {
    message(error.message, "error");
  } finally {
    setBusy(false);
  }
}

controls.reload.addEventListener("click", () => {
  if (live) void live.refresh(true);
  else if (!busy) void loadShare();
});

controls.useMine.addEventListener("click", () => live?.resolve("local"));
controls.useLatest.addEventListener("click", () => live?.resolve("remote"));
window.addEventListener("online", () => { if (live) void live.refresh(true); });

controls.save.addEventListener("click", async () => {
  if (busy || shareId) return;
  setBusy(true);
  message("保存中…");
  try {
    const schedule = currentTimetable();
    const result = await request("/api/schedules", { method: "POST", data: { schedule } });
    shareId = result.id;
    history.replaceState(null, "", shareUrl());
    dirty = false;
    message("");
    startLiveSharing({ schedule, revision: result.revision });
  } catch (error) {
    message(error.message, "error");
  } finally {
    setBusy(false);
  }
});

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const input = byId(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(input.value);
      message("コピーしました。");
      clearTimeout(copyTimers.get(button));
      button.textContent = "コピー済み";
      copyTimers.set(button, setTimeout(() => { button.textContent = "コピー"; }, 1800));
    } catch {
      input.focus();
      input.select();
      message("選択したリンクをコピーしてください。");
    }
  });
}

window.addEventListener("beforeunload", (event) => {
  if (dirty) event.preventDefault();
});

window.addEventListener("hashchange", () => location.reload());

selectImportTab("url");
if (!shareId) {
  controls.importPanel.open = true;
  renderDays();
} else {
  renderShell();
  void loadShare();
}
