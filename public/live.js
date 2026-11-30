import { mergeTimetables, sameTimetableValue } from "./reconcile.js";
import { validateTimetable } from "./timetable.js";

const AUTOSAVE_DELAY = 350;
const FALLBACK_INTERVAL = 4_000;
const RECOVERY_INTERVAL = 45_000;

export class LiveTimetable {
  constructor(id, initial, { request, readDraft, replaceDraft, isPaused, onState }) {
    this.path = "/api/schedules/" + encodeURIComponent(id);
    this.base = initial;
    this.request = request;
    this.readDraft = readDraft;
    this.replaceDraft = replaceDraft;
    this.isPaused = isPaused;
    this.onState = onState;
    this.dirty = false;
    this.saving = false;
    this.conflict = false;
    this.error = "";
    this.reconnectDelay = 1_000;
    this.lastRefresh = Date.now();
  }

  start() {
    this.report();
    this.connect();
    setInterval(() => {
      if (this.socket?.readyState !== WebSocket.OPEN || Date.now() - this.lastRefresh >= RECOVERY_INTERVAL) {
        void this.refresh();
      }
    }, FALLBACK_INTERVAL);
  }

  connect() {
    const url = new URL(this.path + "/live", location.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    this.socket = socket;
    socket.addEventListener("open", () => {
      this.reconnectDelay = 1_000;
      void this.refresh();
    });
    socket.addEventListener("message", (event) => {
      try {
        this.receive(JSON.parse(event.data));
      } catch {
        void this.refresh();
      }
    });
    socket.addEventListener("close", () => {
      setTimeout(() => this.connect(), this.reconnectDelay);
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 15_000);
    });
  }

  async refresh(manual = false) {
    if (this.refreshing) return;
    this.refreshing = true;
    this.lastRefresh = Date.now();
    try {
      this.receive(await this.request(this.path));
      if (!this.dirty && this.error) {
        this.error = "";
        this.report();
      }
      if (manual) this.resume();
    } catch (error) {
      if (manual) {
        this.error = error.status ? error.message : "最新の内容を取得できませんでした。";
        this.report();
      }
    } finally {
      this.refreshing = false;
    }
  }

  receive(snapshot) {
    const newerThan = Math.max(this.base.revision, this.pending?.revision ?? 0);
    if (!Number.isSafeInteger(snapshot.revision) || snapshot.revision <= newerThan) return;
    this.pending = { schedule: validateTimetable(snapshot.schedule), revision: snapshot.revision };
    this.resume();
  }

  report() {
    const { dirty, conflict, error } = this;
    this.onState({ dirty, conflict, error });
  }

  changed() {
    this.dirty = true;
    this.report();
    this.queueSave(AUTOSAVE_DELAY, true);
  }

  queueSave(delay = AUTOSAVE_DELAY, reset = false) {
    if (reset) clearTimeout(this.saveTimer);
    if (reset) this.saveTimer = undefined;
    if (!this.dirty || this.saving || this.isPaused() || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.save();
    }, delay);
  }

  resume() {
    if (!this.saving && !this.isPaused() && this.applyPending()) this.queueSave();
  }

  applyPending(preference) {
    if (!this.pending || this.pending.revision <= this.base.revision) {
      this.pending = undefined;
      return true;
    }
    const next = this.pending;
    let mine;
    try {
      mine = this.dirty ? this.readDraft() : this.base.schedule;
    } catch (error) {
      if (preference !== "remote") {
        this.error = error.message;
        this.report();
        return false;
      }
    }

    let merged = next.schedule;
    if (mine && this.dirty) {
      const result = mergeTimetables(this.base.schedule, mine, next.schedule, preference === "local");
      this.conflict = result.conflict && !preference;
      if (!this.conflict) {
        try {
          merged = validateTimetable(result.schedule);
        } catch {
          this.conflict = !preference;
          if (preference === "local") merged = mine;
        }
      }
      if (this.conflict) {
        this.report();
        return false;
      }
    }
    this.base = next;
    this.pending = undefined;
    this.conflict = false;
    this.dirty = !sameTimetableValue(merged, next.schedule);
    this.error = "";
    if (!mine || !sameTimetableValue(merged, mine)) this.replaceDraft(merged);
    this.report();
    return true;
  }

  resolve(preference) {
    if (this.saving || this.isPaused() || !this.applyPending(preference)) return;
    this.queueSave(0, true);
  }

  async save() {
    if (this.saving || this.isPaused() || !this.dirty || !this.applyPending()) return;
    let schedule;
    try {
      schedule = this.readDraft();
    } catch (error) {
      this.error = error.message;
      this.report();
      return;
    }
    if (sameTimetableValue(schedule, this.base.schedule)) {
      this.dirty = false;
      this.error = "";
      this.report();
      return;
    }

    this.saving = true;
    let retryDelay;
    try {
      const { revision } = await this.request(this.path, {
        method: "PUT", data: { schedule, revision: this.base.revision },
      });
      this.base = { schedule, revision };
      this.error = "";
      try {
        this.dirty = !sameTimetableValue(this.readDraft(), schedule);
      } catch {
        this.dirty = true;
      }
    } catch (error) {
      if (error.status === 409 && error.payload?.schedule) {
        this.receive(error.payload);
      } else {
        retryDelay = error.status && error.status < 500 ? null : 2_000;
        this.error = error.status && error.status < 500
          ? error.message : "接続が戻り次第、自動保存します。";
      }
    } finally {
      this.saving = false;
      this.report();
      if (retryDelay === undefined) this.resume();
      else if (retryDelay !== null) this.queueSave(retryDelay);
    }
  }
}
