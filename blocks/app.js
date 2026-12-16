import { esc, toMin, fmt, minToTime, dateStr, templateFor, countdown } from "./util.js";
import {
  VAPID_PUBLIC, showError, showToast, findPerson, loadBlocks, loadLogs,
  upsertLog, insertBlock, updateBlock, deleteBlock, savePush,
} from "./db.js";

const STREAK_TARGET = 0.7;
const MINI = new URLSearchParams(location.search).get("mini") === "1";

const S = {
  person: null,
  blocks: [],
  logs: {},          // "YYYY-MM-DD|blockId" -> { started_at, answer, checked }
  view: "now",
  editTpl: null,
  openRow: null,     // timeline row showing its check-in buttons
  pip: null,         // floating always-on-top window, when open
  lastMin: null,
  date: null,
  sig: "",
};

const ICON = {
  bell: '<svg viewBox="0 0 24 24"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>',
  pop: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><rect x="12" y="12" width="7" height="6" rx="1"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
};

// ---------- time & data helpers ----------

function nowParts() {
  const d = new Date();
  return { d, date: dateStr(d), min: d.getHours() * 60 + d.getMinutes(), secs: d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() };
}

function blocksFor(tpl) {
  return S.blocks.filter((b) => b.template === tpl).sort((a, b) => a.start_time.localeCompare(b.start_time));
}
function todayBlocks() { return blocksFor(templateFor(new Date())); }

function logOf(blockId, date = S.date) {
  return S.logs[date + "|" + blockId] || { started_at: null, answer: null, checked: [] };
}

// Where she is in the day right now.
function position(min) {
  const list = todayBlocks();
  const cur = list.find((b) => toMin(b.start_time) <= min && min < toMin(b.end_time)) || null;
  const next = list.find((b) => toMin(b.start_time) > min && (!cur || toMin(b.start_time) >= toMin(cur.end_time)))
    || list.find((b) => toMin(b.start_time) > min) || null;
  return { list, cur, next };
}

function pendingCheckins(min) {
  return todayBlocks().filter((b) => toMin(b.end_time) <= min && !logOf(b.id).answer).reverse();
}

const VALUE = { yes: 1, partly: 0.5, no: 0 };

function scoreFor(date, tpl) {
  const list = blocksFor(tpl);
  if (!list.length) return null;
  const got = list.reduce((s, b) => s + (VALUE[logOf(b.id, date).answer] || 0), 0);
  return { got, total: list.length, pct: got / list.length };
}

function streak() {
  let n = 0;
  const d = new Date();
  for (let i = 0; i < 90; i++) {
    const sc = scoreFor(dateStr(d), templateFor(d));
    if (sc) {
      if (sc.pct >= STREAK_TARGET) n++;
      else if (i > 0) break; // today still in progress doesn't break it
    }
    d.setDate(d.getDate() - 1);
  }
  return n;
}

function half(n) { return Number.isInteger(n) ? String(n) : Math.floor(n) + "½"; }

// ---------- sound & notifications ----------

let audio = null;
function unlockAudio() {
  try {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === "suspended") audio.resume();
  } catch (_) {}
}
function chime(soft) {
  if (!audio) return;
  try {
    const notes = soft ? [660] : [784, 1175];
    notes.forEach((f, i) => {
      const o = audio.createOscillator(), g = audio.createGain();
      const t = audio.currentTime + i * 0.22;
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(soft ? 0.15 : 0.3, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.6);
      o.connect(g).connect(audio.destination);
      o.start(t); o.stop(t + 0.65);
    });
  } catch (_) {}
}

function pushOn() { try { return localStorage.getItem("blk_push") === "1"; } catch (_) { return false; } }
function alertsOn() { return typeof Notification !== "undefined" && Notification.permission === "granted"; }

// When this device has server push, the server sends the notification; doing
// it here too would double up. Locally we only chime.
async function localNotify(title, body, tag) {
  if (pushOn() || !alertsOn()) return;
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg) reg.showNotification(title, { body, tag, icon: "icon-192.png" });
    else new Notification(title, { body, tag });
  } catch (_) {}
}

async function enableAlerts() {
  unlockAudio();
  if (typeof Notification === "undefined" || !("serviceWorker" in navigator)) {
    alert("This browser can't show notifications.\n\nOn iPhone: tap Share → Add to Home Screen, open Blocks from your home screen, then tap the bell again.");
    return;
  }
  let perm = Notification.permission;
  if (perm !== "granted") perm = await Notification.requestPermission();
  if (perm !== "granted") { alert("Notifications are blocked. Turn them on for this site in your browser settings, then tap the bell again."); return; }
  chime();
  if ("PushManager" in window) {
    try {
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(VAPID_PUBLIC) });
      if (await savePush(S.person.id, sub)) {
        try { localStorage.setItem("blk_push", "1"); } catch (_) {}
      }
    } catch (e) {
      showError("Alerts work while Blocks is open, but background alerts couldn't be set up.");
    }
  }
  showToast(pushOn() ? "Alerts on — even when Blocks is closed" : "Alerts on while Blocks is open");
  render();
}

// Re-register quietly on each open so the server has this device's current timezone.
async function refreshPush() {
  if (!alertsOn() || !("serviceWorker" in navigator) || !("PushManager" in window)) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { if (await savePush(S.person.id, sub)) localStorage.setItem("blk_push", "1"); }
    else localStorage.removeItem("blk_push");
  } catch (_) {}
}

function b64(s) {
  const raw = atob((s + "=".repeat((4 - (s.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

// ---------- actions ----------

async function setLog(blockId, patch) {
  const prev = logOf(blockId);
  const row = { ...prev, ...patch };
  S.logs[S.date + "|" + blockId] = row;
  render();
  if (!(await upsertLog(S.person.id, blockId, S.date, row))) {
    S.logs[S.date + "|" + blockId] = prev;
    render();
  }
}

function startBlock(id) { unlockAudio(); setLog(id, { started_at: new Date().toISOString() }); }

function answer(id, a) {
  S.openRow = null;
  setLog(id, { answer: logOf(id).answer === a ? null : a });
  if (a === "yes") showToast("Nice. Keep going.");
}

function toggleItem(id, idx) {
  const cur = logOf(id).checked || [];
  const checked = cur.includes(idx) ? cur.filter((i) => i !== idx) : [...cur, idx];
  setLog(id, { checked });
}

async function popOut() {
  unlockAudio();
  if (S.pip) { S.pip.focus(); return; }
  if ("documentPictureInPicture" in window) {
    try {
      const w = await window.documentPictureInPicture.requestWindow({ width: 320, height: 170 });
      const link = w.document.createElement("link");
      link.rel = "stylesheet"; link.href = new URL("styles.css", location.href).href;
      w.document.head.appendChild(link);
      w.document.title = "Blocks";
      w.document.body.className = "mini";
      w.document.body.innerHTML = '<div id="app"></div>';
      w.document.addEventListener("click", onClick);
      w.addEventListener("pagehide", () => { S.pip = null; });
      S.pip = w;
      S.sig = "";
      render();
      return;
    } catch (_) { /* fall through to a plain small window */ }
  }
  const w = window.open(location.pathname + "?mini=1", "blocks-mini", "popup,width=340,height=200");
  if (!w) showError("Pop-up was blocked. Allow pop-ups for this site and try again.");
}

// ---------- editing ----------

function tplOf(el) { return el.closest("[data-block]"); }

async function editField(el) {
  const row = tplOf(el); if (!row) return;
  const id = +row.dataset.block;
  const b = S.blocks.find((x) => x.id === id); if (!b) return;
  const f = el.dataset.f;
  let fields;
  if (f === "items") {
    fields = { items: el.value.split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 8) };
  } else if (f === "title") {
    const v = el.value.trim();
    if (!v) { el.value = b.title; showError("A block needs a name."); return; }
    fields = { title: v };
  } else {
    const v = el.value;
    if (!/^\d\d:\d\d$/.test(v)) { el.value = b[f]; return; }
    const start = f === "start_time" ? v : b.start_time;
    const end = f === "end_time" ? v : b.end_time;
    if (end <= start) { el.value = b[f]; showError("End time has to be after the start time."); return; }
    fields = { [f]: v };
  }
  const before = { ...b };
  Object.assign(b, fields);
  if (await updateBlock(id, fields)) { showToast("Saved"); }
  else Object.assign(b, before);
  if (f !== "items" && f !== "title") render(true);
}

async function addBlock() {
  const list = blocksFor(S.editTpl);
  const last = list[list.length - 1];
  let s = last ? toMin(last.end_time) : 9 * 60;
  if (s > 23 * 60 + 58) s = 23 * 60 + 58;
  const vals = { template: S.editTpl, start_time: minToTime(s), end_time: minToTime(Math.min(s + 60, 23 * 60 + 59)), title: "New block", items: [] };
  const nb = await insertBlock(S.person.id, vals);
  if (nb) { S.blocks.push(nb); render(true); const el = document.querySelector(`[data-block="${nb.id}"] [data-f="title"]`); if (el) { el.focus(); el.select(); } }
}

async function removeBlock(id) {
  const b = S.blocks.find((x) => x.id === id); if (!b) return;
  if (!confirm(`Delete "${b.title}"? Its check-in history goes too.`)) return;
  if (await deleteBlock(id)) { S.blocks = S.blocks.filter((x) => x.id !== id); render(true); showToast("Deleted"); }
}

// ---------- rendering ----------

function checklist(b, interactive) {
  const items = Array.isArray(b.items) ? b.items : [];
  if (!items.length) return "";
  const done = logOf(b.id).checked || [];
  return `<ul class="items">${items.map((t, i) => `
    <li><button class="item ${done.includes(i) ? "on" : ""}" ${interactive ? `data-act="item" data-id="${b.id}" data-i="${i}"` : "disabled"}>
      <span class="box">${done.includes(i) ? ICON.check : ""}</span><span>${esc(t)}</span></button></li>`).join("")}</ul>`;
}

function answerButtons(id, cls = "") {
  const a = logOf(id).answer;
  return `<div class="answers ${cls}">
    ${["yes", "partly", "no"].map((k) => `<button class="ans ${a === k ? "on" : ""}" data-act="ans" data-id="${id}" data-a="${k}">${k === "yes" ? "Yes" : k === "partly" ? "Partly" : "No"}</button>`).join("")}
  </div>`;
}

function checkinCard(min) {
  const p = pendingCheckins(min);
  if (!p.length) return "";
  const b = p[0];
  return `<section class="checkin">
    <div class="ci-q">Did you do <b>${esc(b.title)}</b>?</div>
    <div class="ci-meta">${fmt(b.start_time)}–${fmt(b.end_time)}${p.length > 1 ? ` · ${p.length - 1} more to check in below` : ""}</div>
    ${answerButtons(b.id)}
  </section>`;
}

function mainCard(pos, n) {
  const { cur, next, list } = pos;
  if (!list.length) {
    return `<section class="card"><div class="label">Nothing planned</div><div class="title">No blocks for today</div>
      <button class="btn" data-act="edit">Add blocks</button></section>`;
  }
  if (cur) {
    const s = toMin(cur.start_time) * 60, e = toMin(cur.end_time) * 60;
    const pct = Math.min(100, Math.max(0, ((n.secs - s) / (e - s)) * 100));
    const lg = logOf(cur.id);
    const started = lg.started_at ? new Date(lg.started_at) : null;
    return `<section class="card">
      <div class="label">Now · until ${fmt(cur.end_time)}</div>
      <div class="title">${esc(cur.title)}</div>
      <div class="cd"><span data-cd="${cur.end_time}">${countdown(e - n.secs)}</span> left</div>
      <div class="bar"><i data-bar style="width:${pct.toFixed(1)}%"></i></div>
      ${started
        ? `<div class="started">Started ${fmt(String(started.getHours()).padStart(2, "0") + ":" + String(started.getMinutes()).padStart(2, "0"))}</div>`
        : `<button class="btn big" data-act="start" data-id="${cur.id}">Start</button>`}
      ${checklist(cur, true)}
      ${next ? `<div class="next">Next · <b>${esc(next.title)}</b> at ${fmt(next.start_time)}</div>` : `<div class="next">Last block of the day</div>`}
    </section>`;
  }
  if (next) {
    const s = toMin(next.start_time) * 60;
    const first = list[0] === next;
    return `<section class="card">
      <div class="label">${first ? "Day starts soon" : "Free time"}</div>
      <div class="title">Next: ${esc(next.title)}</div>
      <div class="cd">at ${fmt(next.start_time)} · in <span data-cd="${next.start_time}">${countdown(s - n.secs)}</span></div>
      ${checklist(next, false)}
    </section>`;
  }
  const sc = scoreFor(S.date, templateFor(n.d));
  return `<section class="card"><div class="label">Day's done</div>
    <div class="title">${sc ? `${half(sc.got)} of ${sc.total} blocks done` : "That's it for today"}</div>
    <div class="next">Rest up. Tomorrow's first block shows here in the morning.</div></section>`;
}

function timeline(pos, min) {
  return `<section class="timeline"><div class="tl-head">Today</div>${pos.list.map((b) => {
    const a = logOf(b.id).answer;
    const past = toMin(b.end_time) <= min;
    const isCur = pos.cur && pos.cur.id === b.id;
    const open = S.openRow === b.id;
    const tappable = past || isCur;
    return `<div class="tl ${isCur ? "cur" : ""} ${past ? "past" : ""}">
      <button class="tl-row" ${tappable ? `data-act="row" data-id="${b.id}"` : "disabled"}>
        <span class="dot ${a || (past ? "miss" : "")}"></span>
        <span class="tl-time">${fmt(b.start_time)}</span>
        <span class="tl-title">${esc(b.title)}</span>
        ${tappable && !a && past ? `<span class="tl-hint">check in</span>` : ""}
      </button>
      ${open ? answerButtons(b.id, "small") : ""}
    </div>`;
  }).join("")}</section>`;
}

function header(n) {
  const sc = scoreFor(S.date, templateFor(n.d));
  const st = streak();
  const fine = window.matchMedia && window.matchMedia("(pointer: fine)").matches;
  return `<header class="top">
    <div class="stats">
      <div class="date">${n.d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</div>
      <div class="score">${sc ? `Today ${half(sc.got)}/${sc.total}` : ""}${st ? ` · <b>${st}-day streak</b>` : sc ? ` · hit ${Math.round(STREAK_TARGET * 100)}% to start a streak` : ""}</div>
    </div>
    <div class="tools">
      <button class="icon ${alertsOn() ? "" : "nudge"}" data-act="alerts" title="${alertsOn() ? "Alerts are on" : "Turn on alerts"}" aria-label="Alerts">${ICON.bell}</button>
      ${fine ? `<button class="icon" data-act="pop" title="Pop out a small window that stays on top" aria-label="Pop out">${ICON.pop}</button>` : ""}
      <button class="icon" data-act="edit" title="Edit schedule" aria-label="Edit schedule">${ICON.edit}</button>
    </div>
  </header>`;
}

function renderNow(n) {
  const pos = position(n.min);
  return header(n)
    + (!alertsOn() ? `<button class="banner" data-act="alerts">Turn on alerts so Blocks can tell you when to switch</button>` : "")
    + checkinCard(n.min) + mainCard(pos, n) + (pos.list.length ? timeline(pos, n.min) : "");
}

function renderEdit() {
  const tpl = S.editTpl;
  const list = blocksFor(tpl);
  return `<header class="top"><div class="stats"><div class="date">Edit schedule</div>
      <div class="score">Changes save as you go</div></div>
    <div class="tools"><button class="btn small" data-act="done">Done</button></div></header>
    <div class="tabs">
      <button class="tab ${tpl === "weekday" ? "on" : ""}" data-act="tpl" data-tpl="weekday">Weekdays</button>
      <button class="tab ${tpl === "weekend" ? "on" : ""}" data-act="tpl" data-tpl="weekend">Weekend</button>
    </div>
    ${list.map((b, i) => {
      const prev = list[i - 1];
      const overlap = prev && toMin(b.start_time) < toMin(prev.end_time);
      return `<div class="eb" data-block="${b.id}">
        <div class="eb-times">
          <input type="time" data-f="start_time" value="${b.start_time}" aria-label="Start time">
          <span>–</span>
          <input type="time" data-f="end_time" value="${b.end_time}" aria-label="End time">
          <button class="icon del" data-act="del" data-id="${b.id}" aria-label="Delete block">${ICON.trash}</button>
        </div>
        <input class="eb-title" data-f="title" value="${esc(b.title)}" maxlength="80" aria-label="Block name">
        <textarea data-f="items" rows="${Math.max(2, (b.items || []).length + 1)}" placeholder="What to do in this block — one per line" aria-label="Checklist">${esc((b.items || []).join("\n"))}</textarea>
        ${overlap ? `<div class="warn">Overlaps with ${esc(prev.title)}</div>` : ""}
      </div>`;
    }).join("")}
    <button class="btn wide" data-act="add">+ Add block</button>`;
}

function renderMini(n) {
  const pos = position(n.min);
  const pend = pendingCheckins(n.min)[0];
  if (pend) {
    return `<div class="m-q">Did you do <b>${esc(pend.title)}</b>?</div>${answerButtons(pend.id, "small")}`;
  }
  if (pos.cur) {
    const s = toMin(pos.cur.start_time) * 60, e = toMin(pos.cur.end_time) * 60;
    const pct = Math.min(100, ((n.secs - s) / (e - s)) * 100);
    const started = logOf(pos.cur.id).started_at;
    return `<div class="m-row"><div class="m-title">${esc(pos.cur.title)}</div><div class="m-cd" data-cd="${pos.cur.end_time}">${countdown(e - n.secs)}</div></div>
      <div class="bar"><i data-bar style="width:${pct.toFixed(1)}%"></i></div>
      ${started ? "" : `<button class="btn small" data-act="start" data-id="${pos.cur.id}">Start</button>`}
      <div class="m-next">${pos.next ? `Next · ${esc(pos.next.title)} ${fmt(pos.next.start_time)}` : "Last block today"}</div>`;
  }
  if (pos.next) {
    return `<div class="m-row"><div class="m-title">Free time</div><div class="m-cd" data-cd="${pos.next.start_time}">${countdown(toMin(pos.next.start_time) * 60 - n.secs)}</div></div>
      <div class="m-next">Next · ${esc(pos.next.title)} ${fmt(pos.next.start_time)}</div>`;
  }
  return `<div class="m-title">Day's done</div>`;
}

// Full redraws only when something visible changed, so taps never land on a
// button that is being replaced; the countdown ticks in place.
function render(force) {
  const n = nowParts();
  const pos = position(n.min);
  const sig = [S.view, S.editTpl, n.min, S.openRow, JSON.stringify(S.logs), S.blocks.length, alertsOn(), pushOn(), pos.cur && pos.cur.id].join("~");
  if (force || sig !== S.sig) {
    S.sig = sig;
    const root = document.getElementById("app");
    if (MINI) root.innerHTML = renderMini(n);
    else if (S.view === "edit") { if (force || !root.contains(document.activeElement) || document.activeElement === document.body) root.innerHTML = renderEdit(); }
    else root.innerHTML = renderNow(n);
    if (S.pip) S.pip.document.getElementById("app").innerHTML = renderMini(n);
  }
  tickText(document, n);
  if (S.pip) tickText(S.pip.document, n);
}

function tickText(doc, n) {
  doc.querySelectorAll("[data-cd]").forEach((el) => {
    el.textContent = countdown(toMin(el.dataset.cd) * 60 - n.secs);
  });
  const pos = position(n.min);
  if (pos.cur) {
    const s = toMin(pos.cur.start_time) * 60, e = toMin(pos.cur.end_time) * 60;
    doc.querySelectorAll("[data-bar]").forEach((el) => (el.style.width = Math.min(100, ((n.secs - s) / (e - s)) * 100).toFixed(1) + "%"));
  }
}

// ---------- the clock ----------

function events(m) {
  const out = [];
  const list = todayBlocks();
  list.forEach((b, i) => {
    const s = toMin(b.start_time), e = toMin(b.end_time);
    if (s === m) out.push({ kind: "start", b });
    if (e - s > 15 && e - 10 === m) out.push({ kind: "warn", b, next: list[i + 1] });
    if (e + 5 === m && !logOf(b.id).answer) out.push({ kind: "nudge", b });
  });
  return out;
}

function fire(ev) {
  const b = ev.b;
  if (ev.kind === "start") {
    chime();
    localNotify("Time for " + b.title, ((b.items || [])[0] ? b.items[0] + " · " : "") + "Tap to start. Until " + fmt(b.end_time) + ".", "blk-start:" + b.id);
  } else if (ev.kind === "warn") {
    chime(true);
    localNotify("10 min left: " + b.title, ev.next ? "Next: " + ev.next.title + " at " + fmt(ev.next.start_time) + ". Start wrapping up." : "Start wrapping up.", "blk-warn:" + b.id);
  } else if (ev.kind === "nudge") {
    chime(true);
    localNotify("Did you do " + b.title + "?", "Tap to check in. It takes one second.", "blk-nudge:" + b.id);
  }
}

function tick() {
  const n = nowParts();
  if (n.date !== S.date) { S.date = n.date; S.lastMin = n.min; refresh(); return; }
  if (S.lastMin !== null && n.min !== S.lastMin) {
    // Catch up on minutes missed while the tab was throttled, but never replay a backlog.
    const from = n.min - S.lastMin > 0 && n.min - S.lastMin <= 3 ? S.lastMin + 1 : n.min;
    for (let m = from; m <= n.min; m++) events(m).forEach(fire);
  }
  S.lastMin = n.min;
  render();
}

async function refresh() {
  try {
    const [blocks, logs] = await Promise.all([loadBlocks(S.person.id), loadLogs(S.person.id)]);
    S.blocks = blocks;
    S.logs = {};
    logs.forEach((l) => (S.logs[l.on_date + "|" + l.block_id] = { started_at: l.started_at, answer: l.answer, checked: l.checked || [] }));
    render();
  } catch (e) { showError(e.message); }
}

// ---------- events ----------

function onClick(e) {
  unlockAudio();
  const t = e.target.closest("[data-act]"); if (!t) return;
  const id = t.dataset.id ? +t.dataset.id : null;
  switch (t.dataset.act) {
    case "start": startBlock(id); break;
    case "ans": answer(id, t.dataset.a); break;
    case "item": toggleItem(id, +t.dataset.i); break;
    case "row": S.openRow = S.openRow === id ? null : id; render(); break;
    case "alerts": enableAlerts(); break;
    case "pop": popOut(); break;
    case "edit": S.view = "edit"; S.editTpl = S.editTpl || templateFor(new Date()); render(true); window.scrollTo(0, 0); break;
    case "done": S.view = "now"; render(true); window.scrollTo(0, 0); break;
    case "tpl": S.editTpl = t.dataset.tpl; render(true); break;
    case "add": addBlock(); break;
    case "del": removeBlock(id); break;
  }
}

function askCode(msg) {
  document.getElementById("app").innerHTML = `<section class="card gate">
    <div class="title">Blocks</div>
    <div class="next">${esc(msg || "Enter your access code to open your schedule.")}</div>
    <form id="gate"><input id="code" autocomplete="off" autocapitalize="off" placeholder="Access code" required>
    <button class="btn big">Open</button></form></section>`;
  document.getElementById("gate").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = document.getElementById("code").value.trim();
    if (v) { try { localStorage.setItem("blk_slug", v); } catch (_) {} boot(); }
  });
}

async function boot() {
  const params = new URLSearchParams(location.search);
  let slug = params.get("u");
  try {
    if (slug) localStorage.setItem("blk_slug", slug);
    else slug = localStorage.getItem("blk_slug");
  } catch (_) {}
  if (!slug) { askCode(); return; }
  let person;
  try { person = await findPerson(slug); }
  catch (e) { document.getElementById("app").innerHTML = `<div class="load">${esc(e.message)}</div>`; return; }
  if (!person) { try { localStorage.removeItem("blk_slug"); } catch (_) {} askCode("That code didn't match. Try again."); return; }
  S.person = person;
  S.date = dateStr(new Date());
  S.lastMin = nowParts().min;
  await refresh();
  if (!MINI) refreshPush();
  setInterval(tick, 1000);
  setInterval(refresh, 120000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
}

if (MINI) document.body.classList.add("mini");
document.addEventListener("click", onClick);
document.addEventListener("change", (e) => { if (e.target.dataset && e.target.dataset.f) editField(e.target); });
document.addEventListener("pointerdown", unlockAudio, { once: true });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
boot();
