import {
  DEFAULT_DURATION, MAX_DAYS, MAX_DURATION, MAX_INPUT_BYTES, bandKey, columnDefaults,
  formatTime, groupBands, minuteValue, parseGrid, resolveBands, scheduleSlots,
  validateSchedule, validateTimetable,
} from "./timetable.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const byId = (id) => document.getElementById(id);
const controls = {
  dirtyBadge: byId("dirty-badge"),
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
};

const dayButtons = [...document.querySelectorAll("[data-days]")];
const importTabs = [...document.querySelectorAll("[data-import-tab]")];
const importPanels = [...document.querySelectorAll("[data-import-panel]")];

const fragment = new URLSearchParams(location.hash.slice(1));
let shareId = fragment.get("s");
let revision = 0;
let ready = !shareId;
let busy = false;
let dirty = false;
let days = [{ start: "13:00", changeover: 10, bands: [] }];
let inputRows = [];
let duplicateGroups = [];
let drag;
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
  const response = await fetch(path, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "通信に失敗しました。");
  return result;
}

function shareUrl() {
  const url = new URL("/", location.origin);
  url.hash = new URLSearchParams({ s: shareId }).toString();
  return url.href;
}

function syncTargetDaySelect() {
  const previous = Number(controls.targetDay.value || 0);
  const options = days.map((_, index) => new Option((index + 1) + "日目", String(index)));
  controls.targetDay.replaceChildren(...options);
  controls.targetDay.value = String(Math.min(previous, days.length - 1));
  controls.targetDayField.hidden = days.length === 1;
}

function renderShell() {
  const hasBands = totalBands() > 0;
  controls.dirtyBadge.hidden = !ready || !dirty || !hasBands;
  controls.editor.hidden = !ready;
  controls.timetable.hidden = !ready;
  controls.sharing.hidden = false;
  controls.save.hidden = !ready;
  controls.save.textContent = shareId ? "変更を保存" : "保存して共有リンクを作る";
  controls.reload.hidden = !shareId;
  controls.links.hidden = !ready || !shareId;
  controls.printButton.hidden = !ready || !hasBands;
  controls.fields.disabled = busy;
  controls.save.disabled = busy || !hasBands || Boolean(shareId && !dirty);
  controls.reload.disabled = busy;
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
}

function markChanged() {
  dirty = true;
  renderShell();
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

      const handle = element("span", undefined, "drag-handle");
      handle.dataset.reorder = "";
      handle.title = "ドラッグで移動";
      handle.append(gripIcon());

      const order = element("span", String(index + 1), "band-order");
      const time = element("span", undefined, "slot");
      time.dataset.reorder = "";
      const name = element("strong", band.name, "band-name");
      name.dataset.reorder = "";

      lead.append(handle, order, time, name);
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

function clearDrop() {
  for (const node of controls.daysContainer.querySelectorAll(".drop-before, .drop-after, .is-dragging, .drop-into")) {
    node.classList.remove("drop-before", "drop-after", "is-dragging", "drop-into");
  }
}

function dropTarget(event) {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  const directRow = hit?.closest(".band-list > li");
  if (directRow) {
    const rect = directRow.getBoundingClientRect();
    return {
      type: "row",
      row: directRow,
      day: Number(directRow.dataset.day),
      index: Number(directRow.dataset.index),
      after: event.clientY > rect.top + rect.height / 2,
    };
  }

  const panel = hit?.closest(".day-panel");
  if (!panel) return null;
  const day = Number(panel.dataset.day);
  const rows = [...panel.querySelectorAll(".band-list > li")];
  if (!rows.length) return { type: "day", day, panel };

  let nearest = null;
  let bestDistance = Infinity;
  for (const candidate of rows) {
    const rect = candidate.getBoundingClientRect();
    const distance = Math.abs(event.clientY - (rect.top + rect.height / 2));
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = candidate;
    }
  }
  const rect = nearest.getBoundingClientRect();
  return {
    type: "row",
    row: nearest,
    day,
    index: Number(nearest.dataset.index),
    after: event.clientY > rect.top + rect.height / 2,
  };
}

controls.daysContainer.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest("[data-reorder]");
  if (!handle || busy || drag || event.button !== 0) return;
  const row = handle.closest("li");
  drag = {
    day: Number(row.dataset.day),
    index: Number(row.dataset.index),
    row,
    pointer: event.pointerId,
    startY: event.clientY,
    moved: false,
  };
  controls.daysContainer.setPointerCapture(event.pointerId);
});

controls.daysContainer.addEventListener("pointermove", (event) => {
  if (!drag || drag.pointer !== event.pointerId || busy) return;
  if (Math.abs(event.clientY - drag.startY) >= 5) drag.moved = true;
  if (!drag.moved) return;
  clearDrop();
  drag.row.classList.add("is-dragging");
  const target = dropTarget(event);
  if (!target) return;
  if (target.type === "day") {
    target.panel.classList.add("drop-into");
  } else {
    target.row.classList.add(target.after ? "drop-after" : "drop-before");
  }
});

controls.daysContainer.addEventListener("pointerup", (event) => {
  if (!drag || drag.pointer !== event.pointerId) return;
  const { day: fromDay, index: fromIndex, moved, startY } = drag;
  drag = undefined;
  clearDrop();
  const target = moved || Math.abs(event.clientY - startY) >= 5 ? dropTarget(event) : null;
  if (!target) return;
  if (target.type === "day") {
    moveBand(fromDay, fromIndex, target.day, 0);
  } else {
    const insertion = target.index + Number(target.after);
    const toIndex = fromDay === target.day ? insertion - Number(fromIndex < insertion) : insertion;
    moveBand(fromDay, fromIndex, target.day, toIndex);
  }
});

controls.daysContainer.addEventListener("lostpointercapture", (event) => {
  if (drag?.pointer !== event.pointerId) return;
  drag = undefined;
  clearDrop();
});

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

async function loadShare() {
  setBusy(true);
  message("読み込み中…");
  try {
    const result = await request("/api/schedules/" + encodeURIComponent(shareId));
    const timetable = validateTimetable(result.schedule);
    days = timetable.days;
    revision = result.revision;
    ready = true;
    dirty = false;
    message("");
    renderDays();
  } catch (error) {
    message(error.message, "error");
  } finally {
    setBusy(false);
  }
}

controls.reload.addEventListener("click", () => {
  if (dirty && !confirm("保存していない変更を破棄して、共有中の内容を読み込みますか？")) return;
  void loadShare();
});

controls.save.addEventListener("click", async () => {
  if (busy) return;
  setBusy(true);
  message("保存中…");
  try {
    const schedule = currentTimetable();
    if (shareId) {
      const result = await request("/api/schedules/" + shareId, { method: "PUT", data: { schedule, revision } });
      revision = result.revision;
    } else {
      const result = await request("/api/schedules", { method: "POST", data: { schedule } });
      shareId = result.id;
      revision = result.revision;
      history.replaceState(null, "", shareUrl());
    }
    dirty = false;
    message("保存しました。");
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
