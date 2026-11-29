import {
  DEFAULT_DURATION, MAX_DURATION, MAX_INPUT_BYTES, columnDefaults, formatTime, groupBands,
  minuteValue, parseGrid, resolveBands, scheduleSlots, validateSchedule,
} from "./timetable.js";

const byId = (id) => document.getElementById(id);
const controls = {
  mode: byId("mode"), editor: byId("editor"), fields: byId("editor-fields"),
  start: byId("start"), changeover: byId("changeover"), importPanel: byId("import-panel"),
  urlForm: byId("url-form"), sheetUrl: byId("sheet-url"), paste: byId("paste"), readPaste: byId("read-paste"),
  file: byId("file"), importOptions: byId("import-options"), inputSummary: byId("input-summary"),
  nameColumn: byId("name-column"), durationColumn: byId("duration-column"), hasHeader: byId("has-header"),
  defaultDuration: byId("default-duration"), check: byId("check"), duplicateForm: byId("duplicate-form"),
  duplicates: byId("duplicate-options"), importMessage: byId("import-message"), timetable: byId("timetable"),
  empty: byId("empty"), bands: byId("bands"), end: byId("end"), sharing: byId("sharing"),
  save: byId("save"), reload: byId("reload"), message: byId("message"), links: byId("links"),
  viewLink: byId("view-link"), editLink: byId("edit-link"), editLinkGroup: byId("edit-link-group"),
};

const fragment = new URLSearchParams(location.hash.slice(1));
let shareId = fragment.get("s");
let editKey = fragment.get("edit");
let revision = 0;
let editable = !shareId;
let ready = !shareId;
let busy = false;
let dirty = false;
let bands = [];
let inputRows = [];
let duplicateGroups = [];
let drag;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function message(text) {
  controls.message.textContent = text;
}

async function request(path, { method = "GET", data, authorize = false } = {}) {
  const headers = {};
  if (data !== undefined) headers["Content-Type"] = "application/json";
  if (authorize && editKey) headers.Authorization = "Bearer " + editKey;
  const response = await fetch(path, { method, headers, body: data === undefined ? undefined : JSON.stringify(data) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "通信に失敗しました。");
  return result;
}

function shareLink(withEditKey) {
  const url = new URL("/", location.origin);
  const hash = new URLSearchParams({ s: shareId });
  if (withEditKey) hash.set("edit", editKey);
  url.hash = hash.toString();
  return url.href;
}

function renderShell() {
  controls.mode.hidden = !shareId || !ready;
  controls.mode.textContent = editable ? "共同編集" : "閲覧専用";
  controls.editor.hidden = !ready || !editable;
  controls.timetable.hidden = !ready;
  controls.sharing.hidden = false;
  controls.save.hidden = !ready || !editable;
  controls.save.textContent = shareId ? "変更を保存" : "保存して共有リンクを作る";
  controls.reload.hidden = !shareId;
  controls.links.hidden = !ready || !shareId;
  controls.editLinkGroup.hidden = !editable;
  controls.fields.disabled = busy;
  controls.save.disabled = busy || !bands.length || Boolean(shareId && !dirty);
  controls.reload.disabled = busy;
  if (shareId && ready) {
    controls.viewLink.value = shareLink(false);
    controls.editLink.value = editable ? shareLink(true) : "";
  }
}

function setBusy(value) {
  busy = value;
  renderShell();
  controls.bands.querySelectorAll("button, input").forEach((field) => { field.disabled = value || field.dataset.edge === "true"; });
}

function markChanged() {
  dirty = true;
  renderShell();
}

function currentSchedule() {
  return validateSchedule({ start: controls.start.value, changeover: controls.changeover.value, bands });
}

function renderTimes() {
  controls.end.textContent = "";
  if (!bands.length) return;

  let slots = [];
  try {
    slots = scheduleSlots(currentSchedule());
  } catch (error) {
    controls.end.textContent = error.message;
  }
  if (slots.length) controls.end.textContent = "終了 " + formatTime(slots.at(-1).end);
  controls.bands.querySelectorAll(".slot").forEach((label, index) => {
    const slot = slots[index];
    label.textContent = slot ? formatTime(slot.start) + " – " + formatTime(slot.end) : "—";
  });
}

function renderBands() {
  controls.empty.hidden = bands.length > 0;
  const items = bands.map((band, index) => {
    const item = element("li");
    item.dataset.index = index;
    const row = element("div", undefined, "band-row");
    const time = element("span", undefined, "slot");
    const name = element("strong", band.name, "band-name");
    row.append(time, name);
    if (editable) {
      time.dataset.reorder = "";
      name.dataset.reorder = "";
      const label = element("label", "演奏（分） ");
      const duration = element("input");
      duration.type = "number";
      duration.min = "1";
      duration.max = String(MAX_DURATION);
      duration.value = band.duration;
      duration.required = true;
      duration.disabled = busy;
      duration.setAttribute("aria-label", band.name + "の演奏時間（分）");
      duration.addEventListener("input", () => {
        try {
          band.duration = minuteValue(duration.value, 1, MAX_DURATION);
          markChanged();
          renderTimes();
          message("");
        } catch (error) {
          message(error.message);
        }
      });
      duration.addEventListener("change", () => { duration.value = band.duration; });
      label.append(duration);
      row.append(label);
      for (const [direction, steps, title] of [["up", -1, "前へ"], ["down", 1, "後へ"]]) {
        const button = element("button", title);
        button.type = "button";
        button.dataset.direction = direction;
        button.dataset.edge = String(index + steps < 0 || index + steps >= bands.length);
        button.disabled = busy || button.dataset.edge === "true";
        button.setAttribute("aria-label", band.name + "を" + title + "移動");
        button.addEventListener("click", () => moveBand(index, index + steps, direction));
        row.append(button);
      }
    } else {
      row.append(element("span", band.duration + "分"));
    }
    item.append(row);
    return item;
  });
  controls.bands.replaceChildren(...items);
  renderTimes();
}

function moveBand(from, to, direction) {
  if (!editable || busy || from === to || to < 0 || to >= bands.length) return;
  const [band] = bands.splice(from, 1);
  bands.splice(to, 0, band);
  markChanged();
  renderBands();
  if (direction) {
    const row = controls.bands.children[to];
    (row.querySelector('[data-direction="' + direction + '"]:enabled') ?? row.querySelector("button:enabled"))?.focus();
  }
}

function clearDrop() {
  for (const row of controls.bands.querySelectorAll(".drop-before, .drop-after")) {
    row.classList.remove("drop-before", "drop-after");
  }
}

function dropPosition(event) {
  const row = document.elementFromPoint(event.clientX, event.clientY)?.closest("#bands > li");
  if (!row) return null;
  const rect = row.getBoundingClientRect();
  return { row, index: Number(row.dataset.index), after: event.clientY > rect.top + rect.height / 2 };
}

controls.bands.addEventListener("pointerdown", (event) => {
  const handle = event.target.closest("[data-reorder]");
  if (!handle || !editable || busy || drag || event.button !== 0) return;
  const index = Number(handle.closest("li").dataset.index);
  drag = { index, pointer: event.pointerId, startY: event.clientY, moved: false };
  controls.bands.setPointerCapture(event.pointerId);
});

controls.bands.addEventListener("pointermove", (event) => {
  if (!drag || drag.pointer !== event.pointerId || busy) return;
  if (Math.abs(event.clientY - drag.startY) >= 5) drag.moved = true;
  if (!drag.moved) return;
  clearDrop();
  const position = dropPosition(event);
  if (!position) return;
  position.row.classList.add(position.after ? "drop-after" : "drop-before");
});

controls.bands.addEventListener("pointerup", (event) => {
  if (!drag || drag.pointer !== event.pointerId) return;
  const { index, moved, startY } = drag;
  drag = undefined;
  clearDrop();
  const position = moved || Math.abs(event.clientY - startY) >= 5
    ? dropPosition(event) : null;
  if (!position) return;
  const insertion = position.index + Number(position.after);
  moveBand(index, insertion - Number(index < insertion));
});

controls.bands.addEventListener("lostpointercapture", (event) => {
  if (drag?.pointer !== event.pointerId) return;
  drag = undefined;
  clearDrop();
});

for (const field of [controls.start, controls.changeover]) {
  field.addEventListener("input", () => {
    markChanged();
    renderTimes();
    message("");
  });
}

function resetDuplicateCheck() {
  duplicateGroups = [];
  controls.duplicates.replaceChildren();
  controls.duplicateForm.hidden = true;
  controls.importMessage.textContent = "";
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
  controls.inputSummary.textContent = rows.length + "行を読み込みました。列を選んで重複を確認してください。";
  controls.importOptions.hidden = false;
}

async function readInput(getText, delimiter) {
  if (busy || !editable) return;
  controls.importOptions.hidden = true;
  inputRows = [];
  resetDuplicateCheck();
  setBusy(true);
  controls.importMessage.textContent = "読み込み中…";
  try {
    const text = await getText();
    stageInput(() => parseGrid(text, delimiter));
  } catch (error) {
    controls.importMessage.textContent = error.message;
  } finally {
    setBusy(false);
  }
}

controls.defaultDuration.value = DEFAULT_DURATION;
controls.urlForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void readInput(async () => (await request("/api/import", { method: "POST", data: { url: controls.sheetUrl.value } })).csv, ",");
});
controls.readPaste.addEventListener("click", () => { void readInput(() => controls.paste.value, "\t"); });
controls.file.addEventListener("change", () => {
  const file = controls.file.files[0];
  if (!file) return;
  controls.file.value = "";
  void readInput(() => {
    if (file.size > MAX_INPUT_BYTES) throw new Error("取り込めるCSVは250 KBまでです。");
    return file.text();
  }, ",");
});

for (const field of [controls.nameColumn, controls.durationColumn, controls.hasHeader, controls.defaultDuration]) {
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
      const fieldset = element("fieldset");
      fieldset.append(element("legend", "「" + group[0].name + "」はどの行を使いますか？"));
      for (const row of group) {
        const choice = element("label", undefined, "duplicate-choice");
        const radio = element("input");
        radio.type = "radio";
        radio.name = "duplicate-" + group[0].number;
        radio.value = row.number;
        radio.required = true;
        choice.append(radio, " " + row.number + "行目　" + row.name + "（" + row.duration + "分）", row.context ? "　" + row.context : "");
        fieldset.append(choice);
      }
      controls.duplicates.append(fieldset);
    }
    const summary = duplicates.length ? duplicates.length + "組に重複があります。" : "重複はありません。";
    controls.duplicates.prepend(element("p", summary + (bands.length ? " 取り込むと、現在のバンド一覧が置き換わります。" : "")));
    controls.duplicateForm.querySelector("button").textContent = duplicates.length ? "選んだ行で取り込む" : "取り込む";
    controls.duplicateForm.hidden = false;
  } catch (error) {
    controls.importMessage.textContent = error.message;
  }
});

controls.duplicateForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const chosen = resolveBands(duplicateGroups, new FormData(controls.duplicateForm));
  if (!chosen) return;
  bands = chosen;
  markChanged();
  renderBands();
  resetDuplicateCheck();
  inputRows = [];
  controls.paste.value = "";
  controls.importOptions.hidden = true;
  controls.importPanel.open = false;
  message(bands.length + "組を取り込みました。");
});

async function loadShare() {
  setBusy(true);
  message("読み込み中…");
  try {
    const result = await request("/api/schedules/" + encodeURIComponent(shareId), { authorize: true });
    const schedule = validateSchedule(result.schedule);
    bands = schedule.bands;
    controls.start.value = schedule.start;
    controls.changeover.value = schedule.changeover;
    editable = result.editable;
    revision = result.revision;
    ready = true;
    dirty = false;
    message(editKey && !editable ? "この編集用リンクは無効です。閲覧専用で開きました。" : "");
    renderBands();
  } catch (error) {
    message(error.message);
  } finally {
    setBusy(false);
  }
}

controls.reload.addEventListener("click", () => {
  if (dirty && !confirm("保存していない変更を破棄して、共有中の内容を読み込みますか？")) return;
  void loadShare();
});

controls.save.addEventListener("click", async () => {
  if (busy || !editable) return;
  setBusy(true);
  message("保存中…");
  try {
    const schedule = currentSchedule();
    if (shareId) {
      const result = await request("/api/schedules/" + shareId, { method: "PUT", authorize: true, data: { schedule, revision } });
      revision = result.revision;
    } else {
      const result = await request("/api/schedules", { method: "POST", data: { schedule } });
      shareId = result.id;
      editKey = result.editKey;
      revision = result.revision;
      history.replaceState(null, "", shareLink(true));
    }
    dirty = false;
    message("共有タイムテーブルを保存しました。");
  } catch (error) {
    message(error.message);
  } finally {
    setBusy(false);
  }
});

for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const input = byId(button.dataset.copy);
    try {
      await navigator.clipboard.writeText(input.value);
      message("リンクをコピーしました。");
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
renderShell();
if (shareId) void loadShare();
