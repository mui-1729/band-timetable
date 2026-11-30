export const MAX_INPUT_BYTES = 250_000;
export const MAX_BANDS = 200;
export const MAX_DAYS = 3;
export const MAX_DURATION = 720;
export const MAX_NAME_LENGTH = 120;
export const DEFAULT_DURATION = 30;

export function bandKey(name) {
  return name.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
}

export function validateBandName(value, existingKeys) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > MAX_NAME_LENGTH) {
    throw new Error("バンド名は1〜" + MAX_NAME_LENGTH + "文字で入力してください。");
  }
  if (existingKeys.has(bandKey(name))) throw new Error("「" + name + "」が重複しています。");
  return name;
}

export function timeInMinutes(time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error("開始時刻を入力してください。");
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

export function minuteValue(value, minimum, maximum) {
  const text = (typeof value === "number" || typeof value === "string" ? String(value) : "").normalize("NFKC").trim();
  if (!/^\d+$/.test(text) || Number(text) < minimum || Number(text) > maximum) {
    throw new Error(`${minimum}〜${maximum}分の整数を入力してください。`);
  }
  return Number(text);
}

export function validateSchedule(value) {
  if (!value || typeof value !== "object" || typeof value.start !== "string" || !Array.isArray(value.bands)) {
    throw new Error("タイムテーブルの形式が正しくありません。");
  }
  timeInMinutes(value.start);
  const changeover = minuteValue(value.changeover, 0, MAX_DURATION);
  if (value.bands.length > MAX_BANDS) throw new Error(`登録できるバンドは${MAX_BANDS}組までです。`);
  const names = new Set();
  const bands = value.bands.map((band) => {
    const name = validateBandName(band?.name, names);
    names.add(bandKey(name));
    return { name, duration: minuteValue(band.duration, 1, MAX_DURATION) };
  });
  return { start: value.start, changeover, bands };
}

export function validateTimetable(value) {
  if (!value || typeof value !== "object") {
    throw new Error("タイムテーブルの形式が正しくありません。");
  }
  const rawDays = Array.isArray(value.days) ? value.days : [value];
  if (rawDays.length < 1 || rawDays.length > MAX_DAYS) {
    throw new Error(`日数は1〜${MAX_DAYS}日で設定してください。`);
  }
  let totalBands = 0;
  const days = rawDays.map((day) => {
    const validated = validateSchedule(day);
    totalBands += validated.bands.length;
    return validated;
  });
  if (totalBands > MAX_BANDS) throw new Error(`登録できるバンドは合計${MAX_BANDS}組までです。`);
  return { days };
}

export function scheduleSlots(schedule) {
  let nextStart = timeInMinutes(schedule.start);
  return schedule.bands.map(({ duration }) => {
    const start = nextStart;
    const end = start + duration;
    nextStart = end + schedule.changeover;
    return { start, end };
  });
}

export function formatTime(minutes) {
  const hours = String(Math.floor(minutes / 60) % 24).padStart(2, "0");
  const clock = `${hours}:${String(minutes % 60).padStart(2, "0")}`;
  const days = Math.floor(minutes / 1440);
  if (days === 0) return clock;
  return `${days === 1 ? "翌日" : `${days}日後`} ${clock}`;
}

export function parseGrid(input, delimiter = ",") {
  if (new TextEncoder().encode(input).byteLength > MAX_INPUT_BYTES) throw new Error("取り込めるデータは250 KBまでです。");
  const rows = [];
  let cells = [];
  let cell = "";
  let quoted = false;
  let closedQuote = false;
  let rowNumber = 1;
  const source = input.replace(/^\uFEFF/u, "").replace(/\r\n?/g, "\n");

  for (let index = 0; index <= source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
        closedQuote = true;
      } else if (char === undefined) {
        throw new Error("表の引用符が閉じていません。");
      } else {
        cell += char;
      }
    } else if (char === delimiter || char === "\n" || char === undefined) {
      cells.push(cell);
      if (cells.length > 100) throw new Error("取り込める表は100列までです。");
      cell = "";
      closedQuote = false;
      if (char !== delimiter) {
        if (cells.some((value) => value.trim())) rows.push({ cells, number: rowNumber });
        cells = [];
        rowNumber++;
      }
    } else if (char === '"' && cell === "" && !closedQuote) {
      quoted = true;
    } else {
      cell += char;
    }
  }
  if (!rows.length) throw new Error("読み込める行がありません。");
  if (rows.length > 1000) throw new Error("取り込める表は1,000行までです。");
  return rows;
}

export function columnDefaults(row) {
  const headers = row.cells.map(bandKey);
  const name = headers.findIndex((header) => ["バンド名", "出演者名", "出演者", "アーティスト名", "band", "bandname", "artist", "artistname"].includes(header));
  const duration = headers.findIndex((header) => ["分", "演奏時間", "持ち時間", "演奏時間(分)", "持ち時間(分)", "duration", "minutes", "duration(min)", "duration(minutes)"].includes(header));
  return { hasHeader: name !== -1 || duration !== -1, name: Math.max(0, name), duration };
}

export function groupBands(rows, { name, duration, hasHeader, defaultDuration }) {
  const fallback = minuteValue(defaultDuration, 1, MAX_DURATION);
  if (name === duration) throw new Error("バンド名と演奏時間には別の列を選んでください。");
  const groups = new Map();
  for (const row of rows.slice(hasHeader ? 1 : 0)) {
    const bandName = row.cells[name]?.trim();
    if (!bandName) continue;
    if (bandName.length > MAX_NAME_LENGTH) throw new Error(`${row.number}行目のバンド名が長すぎます。`);
    const rawDuration = row.cells[duration]?.trim();
    let minutes = fallback;
    if (rawDuration) {
      try {
        minutes = minuteValue(rawDuration.normalize("NFKC").replace(/\s*分$/u, ""), 1, MAX_DURATION);
      } catch {
        throw new Error(`${row.number}行目の演奏時間は1〜${MAX_DURATION}分の整数で入力してください。`);
      }
    }
    const key = bandKey(bandName);
    const otherCells = row.cells.filter((value, index) => index !== name && index !== duration && value.trim());
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ number: row.number, name: bandName, duration: minutes, context: otherCells.join(" / ").slice(0, 180) });
  }
  if (!groups.size) throw new Error("選んだ列にバンド名がありません。");
  if (groups.size > MAX_BANDS) throw new Error(`登録できるバンドは${MAX_BANDS}組までです。`);
  return [...groups.values()];
}

export function resolveBands(groups, choices) {
  const chosen = groups.map((group) => {
    if (group.length === 1) return group[0];
    const rowNumber = choices.get("duplicate-" + group[0].number);
    return group.find((row) => String(row.number) === rowNumber);
  });
  if (!chosen.length || chosen.includes(undefined)) return null;
  return chosen.sort((a, b) => a.number - b.number).map(({ name, duration }) => ({ name, duration }));
}
