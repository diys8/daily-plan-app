// Push notifications for the Blocks app. Called every minute by pg_cron.
// Three moments per block: start, 10 min before the end, and a check-in nudge
// 5 min after the end if she hasn't answered "did you do it?".
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import postgres from "npm:postgres@3.4.5";
import webpush from "npm:web-push@3.6.7";

const WD: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
// Cron can drift or skip a minute; a small catch-up window plus the
// blocks_sent ledger means nothing is missed and nothing is sent twice.
const WINDOW = 3;

const toMin = (t: string) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
function fmt(t: string) {
  let h = +t.slice(0, 2); const m = t.slice(3, 5);
  const ap = h < 12 ? "am" : "pm"; h = h % 12 || 12;
  return h + ":" + m + ap;
}

function localNow(tz: string, at: Date) {
  const p: Record<string, string> = {};
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  }).formatToParts(at).forEach((x) => (p[x.type] = x.value));
  return { date: `${p.year}-${p.month}-${p.day}`, wd: WD[p.weekday], min: +p.hour * 60 + +p.minute };
}

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2 });

Deno.serve(async (req) => {
  const url = new URL(req.url);
  // Direct database connection: the REST gateway rejected the service key
  // ("JWT issued at future"), which also silently broke Daily Plan's notify.
  const secrets = await sql`select name, value from app_secret
    where name in ('cron_secret','vapid_subject','vapid_public','vapid_private')`;
  const S: Record<string, string> = {};
  secrets.forEach((s: any) => (S[s.name] = s.value));
  const provided = url.searchParams.get("k") || req.headers.get("x-cron-secret") || "";
  if (!S.cron_secret || provided !== S.cron_secret) return new Response("forbidden", { status: 403 });

  // debug=1 reports what would be sent without sending or recording anything.
  const debug = url.searchParams.get("debug") === "1";
  const at = url.searchParams.get("at") ? new Date(url.searchParams.get("at")!) : new Date();
  webpush.setVapidDetails(S.vapid_subject, S.vapid_public, S.vapid_private);

  const subs = await sql`select * from blocks_push`;
  const groups: Record<string, any[]> = {};
  subs.forEach((s: any) => {
    const k = s.person_id + "|" + (s.timezone || "UTC");
    (groups[k] = groups[k] || []).push(s);
  });

  const out: any[] = [];
  for (const key of Object.keys(groups)) {
    const [pid, tz] = key.split("|");
    const personId = +pid;
    let now;
    try { now = localNow(tz, at); } catch (_) { now = localNow("UTC", at); }
    const template = now.wd === 0 || now.wd === 6 ? "weekend" : "weekday";

    const blocks = await sql`select id, start_time, end_time, title, items, tips from blocks_block
      where person_id = ${personId} and template = ${template} order by start_time`;
    const logs = await sql`select block_id, answer from blocks_log
      where person_id = ${personId} and on_date = ${now.date}`;
    const answered = new Set(logs.filter((l: any) => l.answer).map((l: any) => String(l.block_id)));
    const list: any[] = [...blocks];

    const events: any[] = [];
    list.forEach((b: any, i: number) => {
      const s = toMin(b.start_time), e = toMin(b.end_time);
      const next = list.find((x: any, j: number) => j > i && toMin(x.start_time) >= e) || list[i + 1];
      // A tip is the most useful nudge at the start; fall back to the first task.
      const first = (Array.isArray(b.tips) && b.tips[0]) || (Array.isArray(b.items) && b.items[0]) || "";
      events.push({ at: s, key: "start:" + b.id, title: "Time for " + b.title,
        body: (first ? first + " · " : "") + "Tap to start. Until " + fmt(b.end_time) + "." });
      if (e - s > 15) {
        events.push({ at: e - 10, key: "warn:" + b.id, title: "10 min left: " + b.title,
          body: next ? "Next: " + next.title + " at " + fmt(next.start_time) + ". Start wrapping up." : "Start wrapping up." });
      }
      if (!answered.has(String(b.id)) && e + 5 < 24 * 60) {
        events.push({ at: e + 5, key: "nudge:" + b.id, title: "Did you do " + b.title + "?",
          body: "Tap to check in. It takes one second." });
      }
    });

    for (const ev of events) {
      const late = now.min - ev.at;
      if (late < 0 || late >= WINDOW) continue;
      if (debug) { out.push({ person: personId, tz, ...ev }); continue; }
      // Claim the event first; if another run already did, skip.
      const claimed = await sql`insert into blocks_sent (person_id, on_date, event_key)
        values (${personId}, ${now.date}, ${ev.key}) on conflict do nothing returning event_key`;
      if (claimed.length === 0) continue;
      const payload = JSON.stringify({ title: ev.title, body: ev.body, tag: "blk-" + ev.key });
      for (const s of groups[key]) {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload);
          out.push({ key: ev.key, ok: true });
        } catch (e: any) {
          out.push({ key: ev.key, err: String(e.statusCode || e.message || e) });
          if (e.statusCode === 404 || e.statusCode === 410) await sql`delete from blocks_push where endpoint = ${s.endpoint}`;
        }
      }
    }
  }
  return new Response(JSON.stringify({ out }), { headers: { "content-type": "application/json" } });
});
