import { MAX_INPUT_BYTES, validateTimetable } from "../public/timetable.js";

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
    const timetable = validateTimetable(value);
    const totalBands = timetable.days.reduce((sum, day) => sum + day.bands.length, 0);
    if (!totalBands) throw new Error("共有するバンドを1組以上登録してください。");
    return timetable;
  } catch (error) {
    throw new RequestError(400, error.message);
  }
}

async function createSchedule(request, db) {
  const schedule = checkedSchedule((await jsonBody(request))?.schedule);
  const id = crypto.randomUUID().replaceAll("-", "");
  await db.prepare("INSERT INTO schedules (id, edit_hash, schedule) VALUES (?, '', ?)")
    .bind(id, JSON.stringify(schedule)).run();
  return json({ id, revision: 1 }, 201);
}

async function readSchedule(db, id) {
  const entry = await db.prepare("SELECT schedule, revision FROM schedules WHERE id = ?").bind(id).first();
  if (!entry) throw new RequestError(404, "共有タイムテーブルが見つかりません。");
  return { schedule: validateTimetable(JSON.parse(entry.schedule)), revision: entry.revision };
}

async function sharedSchedule(request, env, ctx, id) {
  const db = env.DB;
  if (request.method === "GET") {
    return json(await readSchedule(db, id));
  }

  const body = await jsonBody(request);
  const schedule = checkedSchedule(body?.schedule);
  const revision = body.revision;
  if (!Number.isSafeInteger(revision) || revision < 1) throw new RequestError(400, "保存する版を確認できません。");
  const result = await db.prepare("UPDATE schedules SET schedule = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
    .bind(JSON.stringify(schedule), id, revision).run();
  if (result.meta.changes === 1) {
    const snapshot = { schedule, revision: revision + 1 };
    const publish = async () => {
      await env.TIMETABLE_ROOMS.getByName(id).publish(snapshot);
    };
    ctx.waitUntil(publish().catch((error) => console.warn("Timetable broadcast failed", error)));
    return json({ revision: snapshot.revision });
  }
  const latest = await readSchedule(db, id);
  return json({ error: "ほかのユーザーが同時に変更しました。", ...latest }, 409);
}

async function subscribe(request, env, id) {
  const origin = request.headers.get("Origin");
  if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
    throw new RequestError(426, "WebSocket接続が必要です。");
  }
  if (origin && origin !== new URL(request.url).origin) {
    throw new RequestError(403, "このページからは接続できません。");
  }
  const entry = await env.DB.prepare("SELECT id FROM schedules WHERE id = ?").bind(id).first();
  if (!entry) throw new RequestError(404, "共有タイムテーブルが見つかりません。");
  return await env.TIMETABLE_ROOMS.getByName(id).fetch(request);
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    try {
      if (pathname === "/api/import" && request.method === "POST") return await importSheet(request);
      if (pathname === "/api/schedules" && request.method === "POST") return await createSchedule(request, env.DB);
      const match = pathname.match(/^\/api\/schedules\/([^/]+)(\/live)?$/);
      if (match && KEY_PATTERN.test(match[1])) {
        const [, id, live] = match;
        if (live && request.method === "GET") return await subscribe(request, env, id);
        if (!live && ["GET", "PUT"].includes(request.method)) return await sharedSchedule(request, env, ctx, id);
      }
      return json({ error: "ページが見つかりません。" }, 404);
    } catch (error) {
      if (error instanceof RequestError) return json({ error: error.message }, error.status);
      console.error("Timetable request failed", error);
      return json({ error: "処理に失敗しました。時間をおいて再度お試しください。" }, 500);
    }
  },
};
