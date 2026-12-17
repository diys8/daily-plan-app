// Every database call for Blocks. Writes go through save() so failures are always visible.
import { dateStr } from "./util.js";

export const SUPA_URL = "https://nalxowbclhvopjqkvweh.supabase.co";
export const SUPA_KEY = "sb_publishable_rILlPOqKrtUSP-gEuTETpg_smWK7jPU";
export const VAPID_PUBLIC = "BAH7JJEtqN0Iy3z_es_I-LT9bWEqz_pgxg12RQHhZyq4-AcZ5TFhtSXZrBjzYlp_NgnEHcQ_KSwb3-ZlzO8DP08";

export const sb = window.supabase.createClient(SUPA_URL, SUPA_KEY);

function toast(msg, cls, ms) {
  let el = document.getElementById("toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; document.body.appendChild(el); }
  el.textContent = msg;
  el.className = "toast show " + cls;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = "toast"), ms);
}
export function showError(msg) { toast(msg, "err", 4500); }
export function showToast(msg) { toast(msg, "ok", 2000); }

export async function save(query) {
  try {
    const res = await query;
    if (res.error) { showError("Couldn't save: " + (res.error.message || "unknown error")); return null; }
    return res.data ?? true;
  } catch (e) {
    showError("Couldn't save — check your connection.");
    return null;
  }
}

async function read(query, what) {
  const res = await query;
  if (res.error) throw new Error("Couldn't load " + what + ": " + res.error.message);
  return res.data;
}

export async function findPerson(slug) {
  const res = await sb.from("person").select("id,name").eq("slug", slug).maybeSingle();
  if (res.error) throw new Error("Couldn't reach the server. Check your connection.");
  return res.data;
}

export async function loadBlocks(personId) {
  return read(sb.from("blocks_block").select("id,template,start_time,end_time,title,items,tips")
    .eq("person_id", personId).order("start_time"), "your schedule");
}

// 90 days is plenty for the streak and keeps the load small.
export async function loadLogs(personId) {
  const since = new Date(); since.setDate(since.getDate() - 90);
  return read(sb.from("blocks_log").select("block_id,on_date,started_at,answer,checked")
    .eq("person_id", personId).gte("on_date", dateStr(since)), "your check-ins");
}

export function upsertLog(personId, blockId, date, row) {
  return save(sb.from("blocks_log").upsert({
    person_id: personId, block_id: blockId, on_date: date,
    started_at: row.started_at, answer: row.answer, checked: row.checked,
    updated_at: new Date().toISOString(),
  }, { onConflict: "person_id,block_id,on_date" }));
}

export function insertBlock(personId, vals) {
  return save(sb.from("blocks_block").insert({ person_id: personId, ...vals })
    .select("id,template,start_time,end_time,title,items,tips").single());
}

export function updateBlock(id, fields) {
  return save(sb.from("blocks_block").update(fields).eq("id", id));
}

export function deleteBlock(id) {
  return save(sb.from("blocks_block").delete().eq("id", id));
}

export function savePush(personId, sub) {
  const j = sub.toJSON();
  let tz = "UTC";
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch (_) {}
  return save(sb.from("blocks_push").upsert({
    person_id: personId, endpoint: sub.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, timezone: tz,
  }, { onConflict: "endpoint" }));
}
