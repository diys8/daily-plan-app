export function esc(s) {
  return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
}

export function toMin(t) { return +t.slice(0, 2) * 60 + +t.slice(3, 5); }

export function fmt(t) {
  let h = +t.slice(0, 2); const m = t.slice(3, 5);
  const ap = h < 12 ? "am" : "pm"; h = h % 12 || 12;
  return m === "00" ? h + ap : h + ":" + m + ap;
}

export function minToTime(m) {
  m = Math.max(0, Math.min(23 * 60 + 59, m));
  return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
}

export function dateStr(d) {
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}

export function templateFor(d) { const w = d.getDay(); return w === 0 || w === 6 ? "weekend" : "weekday"; }

// Seconds-precision countdown; hours only appear when they matter.
export function countdown(secs) {
  secs = Math.max(0, Math.floor(secs));
  const h = Math.floor(secs / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  if (h > 0) return h + "h " + String(m).padStart(2, "0") + "m";
  return m + ":" + String(s).padStart(2, "0");
}

