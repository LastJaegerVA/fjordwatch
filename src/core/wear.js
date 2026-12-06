// Disk wear history and a simple lifetime projection.
const { L } = require('./i18n');

const DAY = 864e5;

// history: { [diskId]: [{ t, wearPct, writtenTB, mediaErrors }] }
function addReading(history, disks, now = Date.now()) {
  const h = { ...history };
  for (const d of disks) {
    const list = (h[d.id] || []).slice();
    const last = list[list.length - 1];
    // Keep at most one reading per day.
    if (last && now - last.t < DAY / 2) list.pop();
    list.push({ t: now, wearPct: d.wearPct, writtenTB: d.writtenTB, mediaErrors: d.mediaErrors, tempC: d.tempC });
    h[d.id] = list.slice(-400);
  }
  return h;
}

// Least-squares slope of wear % per day over the readings that have wear data.
function project(list, now = Date.now()) {
  const pts = list.filter((r) => r.wearPct != null);
  if (pts.length < 2) return null;
  const span = (pts[pts.length - 1].t - pts[0].t) / DAY;
  if (span < 7) return { tooEarly: true, days: Math.round(span) };
  const xs = pts.map((p) => (p.t - pts[0].t) / DAY);
  const ys = pts.map((p) => p.wearPct);
  const n = xs.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); den += (xs[i] - mx) ** 2; }
  const perDay = den ? num / den : 0;
  const current = ys[n - 1];
  if (perDay <= 0) return { perYear: 0, current, yearsLeft: null };
  const daysLeft = (100 - current) / perDay;
  return { perYear: Math.round(perDay * 365 * 10) / 10, current, yearsLeft: Math.round((daysLeft / 365) * 10) / 10, at: new Date(now + daysLeft * DAY).toISOString() };
}

function assess(disk, list) {
  const p = project(list || []);
  const warnings = [];
  if (disk.ok === false) warnings.push(L('The drive reports that it is failing. Back up now and replace it.', 'Disken melder at den svikter. Ta sikkerhetskopi nå og bytt den.'));
  if (disk.mediaErrors > 0) warnings.push(L(`${disk.mediaErrors} unrecoverable read/media error(s). Back up important files.`, `${disk.mediaErrors} uopprettelige lese-/mediefeil. Ta sikkerhetskopi av viktige filer.`));
  const prev = (list || []).filter((r) => r.mediaErrors != null);
  if (prev.length >= 2 && prev[prev.length - 1].mediaErrors > prev[0].mediaErrors) warnings.push(L('Media errors are increasing — this drive is getting worse.', 'Antall mediefeil øker — disken blir dårligere.'));
  if (disk.wearPct != null && disk.wearPct >= 90) warnings.push(L(`The drive has used ${disk.wearPct} % of its rated write endurance.`, `Disken har brukt ${disk.wearPct} % av den oppgitte skriveutholdenheten.`));
  if (p && p.yearsLeft != null && p.yearsLeft < 2) warnings.push(L(`At the current rate it reaches its rated wear limit in about ${p.yearsLeft} year(s).`, `Med nåværende tempo når den slitasjegrensen om omtrent ${p.yearsLeft} år.`));
  return { projection: p, warnings };
}

module.exports = { addReading, project, assess };
