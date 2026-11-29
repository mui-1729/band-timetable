import { MAX_INPUT_BYTES, validateSchedule } from "../public/timetable.js";

const KEY_PATTERN = /^[0-9a-f]{32}$/;
const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status = 200) {
  return Response.json(data, { status, headers: HEADERS });
}

async function limitedText(body) {
  if (!body) return "";
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > MAX_INPUT_BYTES) {
        await reader.cancel();
        throw new RequestError(413, "データが250 KBを超えています。");
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

async function jsonBody(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    throw new RequestError(415, "JSON形式で送信してください。");
  }
  const text = await limitedText(request.body);
  try {
    return JSON.parse(text);
  } catch {
    throw new RequestError(400, "JSONの形式が正しくありません。");
  }
}

export function googleExportUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new RequestError(400, "GoogleスプレッドシートのURLを入力してください。");
  }
  const sheet = url.pathname.match(/^\/spreadsheets\/d\/(e\/)?([\w-]{10,150})(?:\/|$)/);
  if (url.origin !== "https://docs.google.com" || url.username || url.password || !sheet) {
    throw new RequestError(400, "GoogleスプレッドシートのURLを入力してください。");
  }
  const gid = url.searchParams.get("gid") ?? new URLSearchParams(url.hash.slice(1)).get("gid");
  if (gid !== null && !/^\d{1,12}$/.test(gid)) throw new RequestError(400, "シートのタブIDが正しくありません。");
  const target = new URL(`/spreadsheets/d/${sheet[1] ?? ""}${sheet[2]}/${sheet[1] ? "pub" : "export"}`, url.origin);
  target.searchParams.set(sheet[1] ? "output" : "format", "csv");
  if (gid !== null) target.searchParams.set("gid", gid);
  const resourceKey = url.searchParams.get("resourcekey");
  if (resourceKey && /^[\w-]{1,150}$/.test(resourceKey) && !sheet[1]) target.searchParams.set("resourcekey", resourceKey);
  return target;
}

async function importSheet(request) {
  const body = await jsonBody(request);
  let target = googleExportUrl(body?.url);
  const signal = AbortSignal.timeout(12_000);
  const unreadable = "シートを取得できませんでした。共有設定を確認するか、セルをコピーして貼り付けてください。";

  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      const response = await fetch(target, { redirect: "manual", signal });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location) {
        await response.body?.cancel();
        target = new URL(location, target);
        const isDownload = target.hostname.endsWith(".googleusercontent.com");
        if (target.protocol !== "https:" || target.username || target.password || target.port ||
            !(isDownload || target.hostname === "docs.google.com")) break;
        continue;
      }
      if (response.ok && /^text\/(csv|plain)(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        return json({ csv: await limitedText(response.body) });
      }
      await response.body?.cancel();
      break;
    }
  } catch (error) {
    if (error instanceof RequestError) throw error;
  }
  throw new RequestError(422, unreadable);
}

function checkedSchedule(value) {
  try {
    const schedule = validateSchedule(value);
    if (!schedule.bands.length) throw new Error("共有するバンドを1組以上登録してください。");
    return schedule;
  } catch (error) {
    throw new RequestError(400, error.message);
  }
}

async function digest(key) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function createSchedule(request, db) {
  const schedule = checkedSchedule((await jsonBody(request))?.schedule);
  const id = crypto.randomUUID().replaceAll("-", "");
  const editKey = crypto.randomUUID().replaceAll("-", "");
  await db.prepare("INSERT INTO schedules (id, edit_hash, schedule) VALUES (?, ?, ?)")
    .bind(id, await digest(editKey), JSON.stringify(schedule)).run();
  return json({ id, editKey, revision: 1 }, 201);
}

async function sharedSchedule(request, db, id) {
  const editKey = request.headers.get("authorization")?.match(/^Bearer ([0-9a-f]{32})$/)?.[1];
  const editHash = editKey ? await digest(editKey) : "";

  if (request.method === "GET") {
    const entry = await db.prepare("SELECT schedule, revision, edit_hash = ? AS editable FROM schedules WHERE id = ?")
      .bind(editHash, id).first();
    if (!entry) throw new RequestError(404, "共有タイムテーブルが見つかりません。");
    return json({ schedule: JSON.parse(entry.schedule), revision: entry.revision, editable: Boolean(entry.editable) });
  }

  if (!editKey) throw new RequestError(403, "保存には編集用リンクが必要です。");
  const body = await jsonBody(request);
  const schedule = checkedSchedule(body?.schedule);
  const revision = body.revision;
  if (!Number.isSafeInteger(revision) || revision < 1) throw new RequestError(400, "保存する版を確認できません。");
  const result = await db.prepare("UPDATE schedules SET schedule = ?, revision = revision + 1 WHERE id = ? AND edit_hash = ? AND revision = ?")
    .bind(JSON.stringify(schedule), id, editHash, revision).run();
  if (result.meta.changes === 1) return json({ revision: revision + 1 });
  const entry = await db.prepare("SELECT edit_hash = ? AS editable FROM schedules WHERE id = ?").bind(editHash, id).first();
  if (!entry) throw new RequestError(404, "共有タイムテーブルが見つかりません。");
  if (!entry.editable) throw new RequestError(403, "保存には有効な編集用リンクが必要です。");
  throw new RequestError(409, "他のユーザーが保存しました。再読み込みすると最新の内容が表示されます。");
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/api/import" && request.method === "POST") return await importSheet(request);
      if (pathname === "/api/schedules" && request.method === "POST") return await createSchedule(request, env.DB);
      const id = pathname.match(/^\/api\/schedules\/([^/]+)$/)?.[1];
      if (id && KEY_PATTERN.test(id) && ["GET", "PUT"].includes(request.method)) return await sharedSchedule(request, env.DB, id);
      return json({ error: "ページが見つかりません。" }, 404);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      console.error("Timetable request failed", error);
      return json({ error: "処理に失敗しました。時間をおいて再度お試しください。" }, 500);
    }
  },
};
