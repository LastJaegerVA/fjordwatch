// Cross-platform logic: crash timeline with likely triggers, health score,
// weekly report and the exportable problem report.
const { L, getLang } = require('./i18n');

const DAY = 864e5;

// Build a timeline of crashes and changes, and for each kind of crash list
// the changes made in the 3 days before it first appeared.
function buildTimeline({ crashes, changes, actions }) {
  const entries = [
    ...crashes.map((c) => ({ time: c.time, type: 'crash', severity: c.severity, title: c.title, key: c.key })),
    ...changes.map((c) => ({ time: c.time, type: c.kind === 'driver' ? 'driver' : 'update', title: c.title, ok: c.ok !== false })),
    ...actions.map((a) => ({ time: a.time, type: a.type, title: a.title, ok: a.ok !== false })),
  ].filter((e) => e.time).sort((a, b) => (a.time < b.time ? 1 : -1));

  // Collapse repeated crashes of the same kind on the same day.
  const days = new Map();
  for (const e of entries) {
    const day = e.time.slice(0, 10);
    if (!days.has(day)) days.set(day, []);
    const list = days.get(day);
    const same = e.type === 'crash' && list.find((x) => x.type === 'crash' && x.key === e.key);
    if (same) { same.count = (same.count || 1) + 1; continue; }
    list.push({ ...e });
  }

  const firstSeen = new Map();
  for (const c of crashes) {
    if (c.severity !== 'high' && c.severity !== 'medium') continue;
    const prev = firstSeen.get(c.key);
    if (!prev || c.time < prev.time) firstSeen.set(c.key, c);
  }
  const allChanges = [...changes, ...actions.filter((a) => a.type === 'update' || a.type === 'fix')];
  const suspects = [];
  for (const c of firstSeen.values()) {
    const t = new Date(c.time).getTime();
    const before = allChanges.filter((x) => {
      const ct = new Date(x.time).getTime();
      return ct < t && t - ct < 3 * DAY;
    }).sort((a, b) => (a.time < b.time ? 1 : -1));
    if (before.length) {
      suspects.push({
        crash: c.title, firstTime: c.time, severity: c.severity,
        changes: before.slice(0, 4).map((x) => ({ time: x.time, title: x.title, kind: x.kind || x.type })),
      });
    }
  }
  return { days: [...days.entries()].map(([day, items]) => ({ day, items })), suspects };
}

function healthScore({ overview, problems, updates }) {
  let score = 100;
  const reasons = [];
  const high = problems.filter((p) => p.severity === 'high');
  const med = problems.filter((p) => p.severity === 'medium');
  if (high.length) { const d = Math.min(45, high.length * 15); score -= d; reasons.push(L(`${high.length} serious problem type(s) this week`, `${high.length} alvorlige problemtyper denne uken`)); }
  if (med.length) { const d = Math.min(20, med.length * 5); score -= d; reasons.push(L(`${med.length} moderate problem type(s)`, `${med.length} moderate problemtyper`)); }
  const pending = updates ? updates.groups.filter((g) => !g.readOnly).reduce((n, g) => n + g.items.length, 0) : 0;
  if (pending) { score -= Math.min(10, pending); reasons.push(L(`${pending} update(s) waiting`, `${pending} oppdatering(er) venter`)); }
  if (overview) {
    if (overview.freePct < 0.1) { score -= 10; reasons.push(L('System drive almost full', 'Systemdisken er nesten full')); }
    if (overview.diskProblem) { score -= 20; reasons.push(L('A disk reports bad health', 'En disk rapporterer dårlig helse')); }
    const other = (overview.warnings || []).length - (overview.freePct < 0.1 ? 1 : 0) - (overview.diskProblem ? 1 : 0);
    if (other > 0) { score -= Math.min(15, other * 5); reasons.push(L(`${other} warning(s) on the Overview`, `${other} advarsel(er) på Oversikt`)); }
  }
  score = Math.max(0, Math.round(score));
  const label = score >= 90 ? L('Excellent', 'Utmerket') : score >= 75 ? L('Good', 'God') : score >= 50 ? L('Needs attention', 'Trenger oppmerksomhet') : L('Poor', 'Dårlig');
  return { score, label, reasons };
}

function weeklyReport({ problems, history, actions, since }) {
  const s = since || new Date(Date.now() - 7 * DAY).toISOString();
  const recent = actions.filter((a) => a.time >= s);
  const installed = [
    ...history.filter((h) => h.time >= s && h.ok !== false).map((h) => h.title),
    ...recent.filter((a) => a.type === 'update' && a.ok).map((a) => a.title),
  ];
  const fixes = recent.filter((a) => a.type === 'fix').map((a) => `${a.title}${a.ok ? '' : ' (' + L('failed', 'feilet') + ')'}`);
  const crashes = problems.filter((p) => !p.noise && p.severity !== 'info');
  const crashCount = crashes.reduce((n, p) => n + p.count, 0);
  const lines = [
    L(`${installed.length} update(s) installed`, `${installed.length} oppdatering(er) installert`),
    L(`${crashCount} crash/error event(s) in ${crashes.length} group(s)`, `${crashCount} krasj/feil i ${crashes.length} gruppe(r)`),
    L(`${fixes.length} repair(s) run`, `${fixes.length} reparasjon(er) kjørt`),
  ];
  return {
    since: s,
    until: new Date().toISOString(),
    installed: [...new Set(installed)].slice(0, 40),
    fixes,
    crashes: crashes.slice(0, 10).map((p) => ({ title: p.title, count: p.count, severity: p.severity })),
    summary: lines.join(' · '),
  };
}

function problemReport({ appVersion, overview, problems, history, dumps }) {
  const lang = getLang();
  const fmt = (iso) => new Date(iso).toLocaleString(lang === 'nb' ? 'nb-NO' : 'en-GB');
  const out = [];
  out.push(`# ${L('Fjordwatch problem report', 'Fjordwatch problemrapport')}`);
  out.push(`${L('Created', 'Laget')}: ${fmt(new Date().toISOString())} · Fjordwatch ${appVersion}`, '');
  out.push(`## ${L('System', 'System')}`);
  for (const [k, v] of overview.rows) out.push(`- **${k}:** ${v}`);
  for (const g of overview.gpus) out.push(`- **GPU:** ${g.name} — ${g.driver}`);
  for (const d of overview.disks) out.push(`- **${L('Disk', 'Disk')}:** ${d.name} (${d.detail}) — ${d.health}`);
  if (overview.warnings.length) { out.push('', `## ${L('Warnings', 'Advarsler')}`); overview.warnings.forEach((w) => out.push(`- ${w}`)); }
  out.push('', `## ${L('Problems (last 7 days)', 'Problemer (siste 7 dager)')}`);
  const real = problems.filter((p) => !p.noise && p.rule !== 'other');
  if (!real.length) out.push(L('None found.', 'Ingen funnet.'));
  for (const p of real) {
    out.push('', `### [${p.severity.toUpperCase()}] ${p.title} — ${p.count}×`);
    out.push(`${L('First', 'Første')}: ${fmt(p.first)} · ${L('Last', 'Siste')}: ${fmt(p.last)}`, '', p.explanation);
    if (p.sample) out.push('', '```', p.sample.slice(0, 500), '```');
  }
  if (dumps && dumps.length) {
    out.push('', `## ${L('Crash dumps', 'Krasjdumper')}`);
    for (const d of dumps) out.push(`- ${fmt(d.time)}: ${d.bugcheck} ${d.bugcheckName}${d.driver ? ' — ' + L('driver', 'driver') + ': ' + d.driver : ''}${d.process ? ' (' + d.process + ')' : ''}`);
  }
  if (history.length) {
    out.push('', `## ${L('Recent updates and driver changes', 'Nylige oppdateringer og driverendringer')}`);
    for (const h of history.slice(0, 30)) out.push(`- ${fmt(h.time)}: ${h.title}${h.ok === false ? ' (' + L('failed', 'feilet') + ')' : ''}`);
  }
  out.push('', '---', L('Generated by Fjordwatch — https://github.com/LastJaegerVA/fjordwatch', 'Laget med Fjordwatch — https://github.com/LastJaegerVA/fjordwatch'));
  return out.join('\n');
}

// For each suspect, find a restore point Fjordwatch made shortly before the
// earliest suspicious change, so the UI can offer a one-click undo.
function attachRollbacks(suspects, actions) {
  const points = actions.filter((a) => a.type === 'restore' && a.id).sort((a, b) => (a.time < b.time ? 1 : -1));
  return suspects.map((s) => {
    const earliest = s.changes.map((c) => c.time).sort()[0];
    if (!earliest) return s;
    const rp = points.find((p) => p.time <= earliest && new Date(earliest) - new Date(p.time) < 2 * DAY);
    return rp ? { ...s, rollback: { id: String(rp.id), time: rp.time, title: rp.title } } : s;
  });
}

module.exports = { buildTimeline, healthScore, weeklyReport, problemReport, attachRollbacks };
