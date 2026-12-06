// Known-issue matching and crash pattern detection.
const fs = require('fs');
const path = require('path');
const { L, getLang } = require('./i18n');

const BUILTIN = path.join(__dirname, '..', 'data', 'known-issues.json');
let db = null;
let pluginIssues = [];
function setPluginIssues(list) { pluginIssues = Array.isArray(list) ? list : []; }

function loadDb(extra) {
  let base = { issues: [] };
  try { base = JSON.parse(fs.readFileSync(BUILTIN, 'utf8')); } catch {}
  if (extra && Array.isArray(extra.issues) && (extra.version || 0) >= (base.version || 0)) {
    const ids = new Set(extra.issues.map((i) => i.id));
    base = { ...extra, issues: [...extra.issues, ...base.issues.filter((i) => !ids.has(i.id))] };
  }
  db = base;
  return db;
}

function text(o) { return typeof o === 'string' ? o : (o && (o[getLang()] || o.en)) || ''; }

function issueMatches(issue, platform, problem) {
  const m = issue.match || {};
  if (issue.platform && issue.platform !== 'any' && issue.platform !== platform) return false;
  if (m.rule && !new RegExp(`^(${m.rule})$`).test(problem.rule)) return false;
  const evs = problem.events || [];
  const anyEv = (fn) => (evs.length ? evs.some(fn) : fn({ source: problem.source, id: problem.eventId, props: [], message: problem.sample || '' }));
  if (m.source && !anyEv((e) => e.source === m.source)) return false;
  if (m.eventId != null && !anyEv((e) => Number(e.id) === Number(m.eventId))) return false;
  if (m.prop0 && !anyEv((e) => new RegExp(m.prop0).test(String((e.props || [])[0] || '')))) return false;
  if (m.message) {
    const re = new RegExp(m.message, 'i');
    if (!re.test(problem.sample || '') && !re.test(problem.title || '') && !anyEv((e) => re.test(e.message || '') || (e.props || []).some((p) => re.test(String(p))))) return false;
  }
  if (m.minCount && (problem.totalCount || problem.count) < m.minCount) return false;
  return true;
}

// Attach matching known issues to each problem group.
function annotate(problems, platform) {
  if (!db) loadDb();
  // Hardware-level crash counts across related groups (for minCount rules).
  const hw = problems.filter((p) => /^(win\.whea|lx\.mce|win\.kp41)$/.test(p.rule)).reduce((n, p) => n + p.count, 0);
  return problems.map((p) => {
    const probe = { ...p, totalCount: /^(win\.whea|lx\.mce|win\.kp41)$/.test(p.rule) ? hw : p.count };
    const known = [...db.issues, ...pluginIssues].filter((i) => { try { return issueMatches(i, platform, probe); } catch { return false; } }).map((i) => ({ id: i.id, title: text(i.title), text: text(i.text), link: i.link || null }));
    return known.length ? { ...p, known } : p;
  });
}

// ---------- pattern detection ----------

const MIN = 60e3;

// crashes: [{time, title, severity, key, rule, inGame?}] (classifyEach output)
// wakes: [iso], boots: [iso], sessions: [{start,end,name}], temps: [{t, max}] (ms, °C)
function detectPatterns({ crashes, wakes = [], boots = [], sessions = [], temps = [] }) {
  const serious = crashes.filter((c) => c.severity === 'high' || c.severity === 'medium');
  const out = [];
  if (serious.length < 2) return out;
  const n = serious.length;
  const tm = (iso) => new Date(iso).getTime();
  const pct = (k) => Math.round((k / n) * 100);

  const inGame = serious.filter((c) => c.inGame || sessions.some((s) => c.time >= s.start && c.time <= (s.end || '9999')));
  if (inGame.length >= 2 && inGame.length / n >= 0.6) {
    const names = [...new Set(sessions.filter((s) => inGame.some((c) => c.time >= s.start && c.time <= (s.end || '9999'))).map((s) => s.name))];
    out.push({
      id: 'games', strength: inGame.length / n,
      title: L(`${inGame.length} of ${n} crashes happened while a game was running`, `${inGame.length} av ${n} krasj skjedde mens et spill kjørte`),
      text: (names.length === 1
        ? L(`All of them in ${names[0]}. Try verifying the game files and another Proton/driver version for that game.`, `Alle i ${names[0]}. Prøv å verifisere spillfilene og en annen Proton-/driverversjon for det spillet.`)
        : L('Crashes under heavy load point to the GPU driver, temperatures or an unstable overclock/undervolt rather than a single app. Run the Stress test to check temperatures.', 'Krasj under tung belastning peker mot GPU-driveren, temperaturer eller ustabil overklokking/undervolting heller enn én bestemt app. Kjør Stresstest for å sjekke temperaturene.')),
    });
  }

  const afterWake = serious.filter((c) => wakes.some((w) => tm(c.time) >= tm(w) && tm(c.time) - tm(w) <= 10 * MIN));
  if (afterWake.length >= 2 && afterWake.length / n >= 0.5) {
    out.push({
      id: 'wake', strength: afterWake.length / n,
      title: L(`${afterWake.length} of ${n} crashes happened within 10 minutes of waking from sleep`, `${afterWake.length} av ${n} krasj skjedde innen 10 minutter etter oppvåkning fra dvale`),
      text: L('Sleep/wake bugs usually sit in the GPU, network or USB driver, or the BIOS. Update those, or turn off sleep for a few days to confirm.', 'Feil ved dvale/oppvåkning sitter som regel i GPU-, nettverks- eller USB-driveren, eller i BIOS. Oppdater dem, eller slå av dvale i noen dager for å bekrefte.'),
    });
  }

  const afterBoot = serious.filter((c) => boots.some((b) => tm(c.time) >= tm(b) && tm(c.time) - tm(b) <= 5 * MIN));
  if (afterBoot.length >= 2 && afterBoot.length / n >= 0.5) {
    out.push({
      id: 'boot', strength: afterBoot.length / n,
      title: L(`${afterBoot.length} of ${n} crashes happened in the first 5 minutes after starting the PC`, `${afterBoot.length} av ${n} krasj skjedde de første 5 minuttene etter oppstart`),
      text: L('Look at programs that start with the computer (Overview → Startup programs) and turn off recently added ones.', 'Se på programmer som starter med datamaskinen (Oversikt → Oppstartsprogrammer) og slå av nylig lagt til.'),
    });
  }

  if (temps.length) {
    const hot = serious.filter((c) => {
      const t = tm(c.time);
      const near = temps.filter((x) => x.t <= t && t - x.t <= 5 * MIN);
      return near.length && Math.max(...near.map((x) => x.max)) >= 90;
    });
    const withData = serious.filter((c) => temps.some((x) => x.t <= tm(c.time) && tm(c.time) - x.t <= 5 * MIN));
    if (hot.length >= 2 && hot.length / Math.max(1, withData.length) >= 0.5) {
      out.push({
        id: 'heat', strength: hot.length / n,
        title: L(`${hot.length} crashes happened right after a part went above 90 °C`, `${hot.length} krasj skjedde rett etter at en del gikk over 90 °C`),
        text: L('Clean dust filters and fans, check that the GPU/CPU cooler is seated well, and consider a slightly more aggressive fan curve.', 'Rengjør støvfiltre og vifter, sjekk at GPU-/CPU-kjøleren sitter godt, og vurder en litt mer aggressiv viftekurve.'),
      });
    }
  }

  // Same faulting module across different apps (Windows) => that module, not the apps.
  const mods = {};
  for (const c of serious) if (c.module) (mods[c.module.toLowerCase()] = mods[c.module.toLowerCase()] || new Set()).add(c.app || c.title);
  for (const [mod, apps] of Object.entries(mods)) {
    if (apps.size >= 2 && !/^(ntdll|kernelbase|ucrtbase|kernel32)\.dll$/.test(mod)) {
      out.push({
        id: 'module:' + mod, strength: 0.9,
        title: L(`${apps.size} different apps crashed in ${mod}`, `${apps.size} ulike apper krasjet i ${mod}`),
        text: L(`When unrelated apps crash in the same file, that file is the likely cause. Find out what installed ${mod} (often a driver, overlay or antivirus) and update or remove it.`, `Når urelaterte apper krasjer i samme fil, er den filen sannsynlig årsak. Finn ut hva som installerte ${mod} (ofte en driver, et overlegg eller antivirus) og oppdater eller fjern det.`),
      });
    }
  }

  // Time of day clustering (e.g. nightly tasks).
  const hours = serious.map((c) => new Date(c.time).getHours());
  const buckets = {};
  for (const hr of hours) buckets[hr] = (buckets[hr] || 0) + 1;
  const [topHour, topCount] = Object.entries(buckets).sort((a, b) => b[1] - a[1])[0];
  if (n >= 4 && topCount / n >= 0.6) {
    out.push({
      id: 'hour', strength: topCount / n,
      title: L(`Most crashes happen around ${String(topHour).padStart(2, '0')}:00`, `De fleste krasj skjer rundt kl. ${String(topHour).padStart(2, '0')}:00`),
      text: L('Check scheduled tasks, backups or updates that run at that time.', 'Sjekk planlagte oppgaver, sikkerhetskopier eller oppdateringer som kjører på det tidspunktet.'),
    });
  }
  return out.sort((a, b) => b.strength - a.strength);
}

module.exports = { loadDb, annotate, detectPatterns, issueMatches, setPluginIssues };
