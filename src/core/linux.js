// Linux backend, tuned for Arch-based distros (CachyOS, EndeavourOS, Arch)
// with generic fallbacks: pacman/paru/flatpak, journald, coredumps,
// snapper/timeshift, autostart entries, fwupd, hwmon sensors, Arch news.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { run, exists, pkexec, pkexecLines } = require('./run');
const { L } = require('./i18n');

function readFile(p) {
  try { return fs.readFileSync(p, 'utf8').trim(); } catch { return ''; }
}

// "name old -> new" lines from checkupdates / paru -Qua.
function parseArrowUpdates(text, kind, source) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
    const m = l.match(/^(\S+)\s+(\S+)\s+->\s+(\S+)/);
    if (!m) return null;
    return { key: `${source}:${m[1]}`, kind, title: m[1], detail: `${m[2]} → ${m[3]}`, id: m[1] };
  }).filter(Boolean);
}

function parseJournal(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    let msg = e.MESSAGE;
    if (Array.isArray(msg)) msg = Buffer.from(msg).toString('utf8');
    out.push({
      time: new Date(Number(e.__REALTIME_TIMESTAMP) / 1000).toISOString(),
      source: e.SYSLOG_IDENTIFIER || e._COMM || (e._TRANSPORT === 'kernel' ? 'kernel' : 'system'),
      id: 0,
      level: Number(e.PRIORITY),
      log: e._TRANSPORT === 'kernel' ? 'kernel' : 'journal',
      // systemd's own messages about a unit carry it in UNIT; _SYSTEMD_UNIT
      // is then just PID 1 (init.scope).
      unit: e.UNIT || (e._SYSTEMD_UNIT && e._SYSTEMD_UNIT !== 'init.scope' ? e._SYSTEMD_UNIT : ''),
      props: [],
      message: String(msg || '').slice(0, 600),
    });
  }
  return out;
}

function parseCoredumps(text) {
  let rows;
  try { rows = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(rows)) return [];
  return rows.map((c) => ({
    time: new Date(Number(c.time) / 1000).toISOString(),
    source: 'coredump',
    id: Number(c.sig) || 0,
    level: 2,
    log: 'coredump',
    props: [c.exe || '', String(c.sig || ''), String(c.pid || '')],
    message: `${path.basename(c.exe || 'unknown')} crashed (signal ${c.sig}${c.sig === 11 ? ', segmentation fault' : c.sig === 6 ? ', aborted' : ''})`,
    exe: c.exe || '',
  }));
}

// /var/log/pacman.log: "[2026-11-30T12:00:01+0100] [ALPM] upgraded mesa (1 -> 2)"
function parsePacmanLog(text, sinceMs) {
  const out = [];
  let lastFullUpgrade = null;
  for (const line of text.split('\n')) {
    const m = line.match(/^\[([^\]]+)\]\s+\[(ALPM|PACMAN)\]\s+(.*)$/);
    if (!m) continue;
    const t = new Date(m[1].replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    if (isNaN(t)) continue;
    if (/starting full system upgrade/.test(m[3])) lastFullUpgrade = t.toISOString();
    if (t.getTime() < sinceMs) continue;
    const a = m[3].match(/^(upgraded|installed|removed|downgraded|reinstalled) (\S+) \((.+)\)$/);
    if (!a) continue;
    const pkg = a[2];
    const important = /^(linux[\w-]*|mesa|lib32-mesa|vulkan-radeon|amd-ucode|linux-firmware[\w-]*|systemd|nvidia[\w-]*|xorg-server|kwin|plasma-workspace|gnome-shell|wine[\w-]*|proton[\w-]*)$/.test(pkg);
    out.push({ time: t.toISOString(), kind: important ? 'driver' : 'update', title: `${a[1]} ${pkg} (${a[3]})`, ok: true, pkg, important });
  }
  return { entries: out, lastFullUpgrade };
}

function parseRss(xml) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const tag = (n) => {
      const x = m[1].match(new RegExp(`<${n}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${n}>`));
      return x ? x[1].trim().replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"') : '';
    };
    const time = new Date(tag('pubDate'));
    items.push({ title: tag('title'), url: tag('link'), time: isNaN(time) ? null : time.toISOString() });
  }
  return items;
}

function parseDesktop(text) {
  const out = {};
  let inMain = false;
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t.startsWith('[')) { inMain = t === '[Desktop Entry]'; continue; }
    if (!inMain) continue;
    const m = t.match(/^([\w-]+)=(.*)$/);
    if (m && !(m[1] in out)) out[m[1]] = m[2];
  }
  return out;
}

// Temperatures, GPU power and load with readable device names (see hardware.js).
function readSensors() {
  const h = require('./hardware').readHwmonLinux();
  const keep = new Set(['cpu', 'gpu', 'igpu', 'disk', 'ram']);
  return [
    ...h.temps.filter((t) => keep.has(t.kind)),
    ...h.power.filter((p) => p.kind === 'gpu' || p.kind === 'igpu' || p.kind === 'cpu').map((p) => ({ name: p.name, value: p.watts, unit: 'W', kind: p.kind })),
    ...h.load,
  ];
}

async function snapshotTool() {
  if (await exists('snapper')) return 'snapper';
  if (await exists('timeshift')) return 'timeshift';
  return null;
}

async function getOverview() {
  const osr = Object.fromEntries(
    readFile('/etc/os-release').split('\n').map((l) => l.split('=')).filter((p) => p.length === 2)
      .map(([k, v]) => [k, v.replace(/^"|"$/g, '')])
  );
  const kernel = (await run('uname', ['-r'])).stdout.trim();
  const cpu = (readFile('/proc/cpuinfo').match(/model name\s*:\s*(.+)/) || [])[1] || 'Unknown';
  const mem = Object.fromEntries(readFile('/proc/meminfo').split('\n').map((l) => {
    const m = l.match(/^(\w+):\s+(\d+)/); return m ? [m[1], Number(m[2])] : ['', 0];
  }));
  const uptimeH = Math.round((Number(readFile('/proc/uptime').split(' ')[0]) / 3600) * 10) / 10;

  const gpus = [];
  const lspci = await run('lspci', ['-k']);
  for (const b of lspci.stdout.split(/\n(?=\S)/)) {
    if (!/VGA compatible|3D controller|Display controller/.test(b)) continue;
    const name = b.split('\n')[0].replace(/^\S+\s+[^:]+:\s*/, '');
    const drv = (b.match(/Kernel driver in use:\s*(\S+)/) || [])[1] || 'none';
    gpus.push({ name, driver: drv, note: '' });
  }
  if (await exists('pacman')) {
    const mesa = (await run('pacman', ['-Q', 'mesa'])).stdout.trim();
    if (mesa) gpus.forEach((g) => {
      if (g.driver === 'amdgpu') {
        g.driver = `amdgpu (kernel ${kernel}) · ${mesa}`;
        g.note = L('On Linux the AMD driver is part of the kernel and Mesa, so a normal system update keeps it current.', 'På Linux er AMD-driveren en del av kjernen og Mesa, så en vanlig systemoppdatering holder den oppdatert.');
      }
    });
  }

  const lsblk = await run('lsblk', ['-J', '-d', '-o', 'NAME,MODEL,SIZE,ROTA,TYPE']);
  let disks = [];
  try {
    disks = JSON.parse(lsblk.stdout).blockdevices.filter((d) => d.type === 'disk' && !/^zram|^loop/.test(d.name))
      .map((d) => ({ name: d.model || d.name, detail: `/dev/${d.name}, ${d.size}${d.rota === true || d.rota === '1' ? ', HDD' : ', SSD'}`, health: L('Run “Check disk health” in Repair tools for SMART status', 'Kjør «Sjekk diskhelse» under Reparasjon for SMART-status'), ok: null }));
  } catch {}
  const df = await run('df', ['-B1', '--output=size,avail', '/']);
  const [size, avail] = (df.stdout.trim().split('\n')[1] || '0 0').trim().split(/\s+/).map(Number);

  const failed = await run('systemctl', ['list-units', '--failed', '--plain', '--no-legend', '--no-pager']);
  const failedUnits = failed.stdout.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter((u) => u && u.includes('.'));

  const sensors = readSensors().filter((s) => s.unit === '°C');
  const hot = sensors.filter((s) => s.crit ? s.value >= s.crit - 10 : s.value >= 90);
  const snapTool = await snapshotTool();

  const warnings = [];
  if (size && avail / size < 0.1) warnings.push(L('Root partition is almost full (under 10 % free). Try “Clean package cache”.', 'Rotpartisjonen er nesten full (under 10 % ledig). Prøv «Rydd pakkehurtigbuffer».'));
  for (const u of failedUnits) warnings.push(L(`Service ${u} has failed. See Problems for details.`, `Tjenesten ${u} har feilet. Se Problemer for detaljer.`));
  for (const s of hot) warnings.push(L(`${s.name} is at ${s.value} °C, close to its limit.`, `${s.name} er på ${s.value} °C, nær grensen.`));
  if (!snapTool) warnings.push(L('No snapshot tool (snapper or timeshift) found, so Fjordwatch cannot make a restore point before changes. Install snapper (Btrfs) or timeshift.', 'Fant ikke noe verktøy for øyeblikksbilder (snapper eller timeshift), så Fjordwatch kan ikke lage gjenopprettingspunkt før endringer. Installer snapper (Btrfs) eller timeshift.'));

  return {
    platform: 'linux',
    rows: [
      [L('System', 'System'), `${osr.PRETTY_NAME || 'Linux'} · kernel ${kernel}`],
      [L('Processor', 'Prosessor'), cpu],
      [L('Memory', 'Minne'), L(`${Math.round(mem.MemTotal / 1048576)} GB (${(mem.MemAvailable / 1048576).toFixed(1)} GB available)`, `${Math.round(mem.MemTotal / 1048576)} GB (${(mem.MemAvailable / 1048576).toFixed(1)} GB tilgjengelig)`)],
      [L('Uptime', 'Oppetid'), L(`${uptimeH} hours`, `${uptimeH} timer`)],
      [L('Root partition', 'Rotpartisjon'), size ? L(`${(avail / 1e9).toFixed(1)} GB free of ${(size / 1e9).toFixed(0)} GB`, `${(avail / 1e9).toFixed(1)} GB ledig av ${(size / 1e9).toFixed(0)} GB`) : '?'],
      [L('Snapshots', 'Øyeblikksbilder'), snapTool || L('not available', 'ikke tilgjengelig')],
    ],
    gpus, disks, sensors, warnings, failedUnits,
    freePct: size ? avail / size : 1,
    diskProblem: false,
  };
}

async function listUpdates() {
  const groups = [];
  if (await exists('pacman')) {
    let items = [];
    let note = '';
    if (await exists('checkupdates')) {
      const r = await run('checkupdates', [], { timeout: 3 * 60 * 1000 });
      if (r.code === 1) note = 'checkupdates: ' + r.stderr.trim().slice(0, 200);
      items = parseArrowUpdates(r.stdout, 'system', 'pacman');
    } else {
      note = L('Install “pacman-contrib” so Fjordwatch can check for updates without root.', 'Installer «pacman-contrib» så Fjordwatch kan se etter oppdateringer uten root.');
    }
    groups.push({
      kind: 'system',
      title: L('System packages (pacman) — includes kernel, Mesa and firmware', 'Systempakker (pacman) — inkludert kjerne, Mesa og fastvare'),
      items,
      note: note || L('Arch-based systems must be updated all at once (partial upgrades can break the system), so these are installed together.', 'Arch-baserte systemer må oppdateres samlet (delvise oppgraderinger kan ødelegge systemet), så disse installeres sammen.'),
      allOrNothing: true,
    });
    const helper = (await exists('paru')) ? 'paru' : (await exists('yay')) ? 'yay' : null;
    if (helper) {
      const r = await run(helper, ['-Qua'], { timeout: 3 * 60 * 1000 });
      groups.push({
        kind: 'aur', title: L(`AUR packages (${helper})`, `AUR-pakker (${helper})`),
        items: parseArrowUpdates(r.stdout, 'aur', 'aur'),
        note: L(`AUR packages are built from source and may ask questions, so run “${helper} -Sua” in a terminal to update them.`, `AUR-pakker bygges fra kildekode og kan stille spørsmål, så kjør «${helper} -Sua» i en terminal for å oppdatere dem.`),
        readOnly: true,
      });
    }
  } else {
    groups.push({ kind: 'system', title: L('System packages', 'Systempakker'), items: [], note: L('Only pacman-based distributions are supported for system updates in this version.', 'Bare pacman-baserte distribusjoner støttes for systemoppdateringer i denne versjonen.') });
  }
  if (await exists('flatpak')) {
    const r = await run('flatpak', ['remote-ls', '--updates', '--columns=application,version']);
    const items = r.stdout.split('\n').map((l) => l.trim()).filter(Boolean).map((l) => {
      const [app, ver] = l.split(/\t|\s{2,}/);
      return { key: 'flatpak:' + app, kind: 'app', title: app, detail: ver ? `→ ${ver}` : '', id: app };
    });
    groups.push({ kind: 'app', title: L('Flatpak apps', 'Flatpak-apper'), items });
  }
  return { groups };
}

// Turns pacman output lines into progress: { phase, n, total, item }.
function pacmanProgress(line) {
  const l = line.trim();
  if (/^:: Synchronizing package databases/.test(l)) return { phase: 'sync' };
  if (/^:: Starting full system upgrade/.test(l)) return { phase: 'resolve' };
  if (/^:: Retrieving packages/.test(l)) return { phase: 'download' };
  if (/\sdownloading\.\.\.$/.test(l)) return { phase: 'download', item: l.replace(/\s+downloading\.\.\.$/, '') };
  if (/^:: Running pre-transaction hooks/.test(l)) return { phase: 'prehooks' };
  if (/^:: Processing package changes/.test(l)) return { phase: 'install' };
  if (/^:: Running post-transaction hooks/.test(l)) return { phase: 'hooks' };
  let m = l.match(/^\(\s*(\d+)\/(\d+)\) (checking keys in keyring|checking package integrity|loading package files|checking for file conflicts|checking available disk space)/);
  if (m) return { phase: 'verify', n: Number(m[1]), total: Number(m[2]), item: m[3] };
  m = l.match(/^\(\s*(\d+)\/(\d+)\) (upgrading|installing|reinstalling|removing|downgrading) (\S+)/);
  if (m) return { phase: 'install', n: Number(m[1]), total: Number(m[2]), item: `${m[3]} ${m[4]}` };
  m = l.match(/^\(\s*(\d+)\/(\d+)\) (.+)$/);
  if (m) return { phase: 'hooks', n: Number(m[1]), total: Number(m[2]), item: m[3] };
  if (/^(error|warning):/.test(l)) return { phase: 'message', item: l };
  return null;
}

async function installUpdates(keys, log, onProgress = () => {}) {
  const res = [];
  if (keys.some((k) => k.startsWith('pacman:'))) {
    log(L('Running full system update (pacman -Syu) — enter your password in the dialog…', 'Kjører full systemoppdatering (pacman -Syu) — skriv inn passordet i dialogen…'));
    const PHASES = {
      sync: L('Downloading package lists…', 'Laster ned pakkelister…'), resolve: L('Working out what to update…', 'Finner ut hva som skal oppdateres…'),
      download: L('Downloading packages…', 'Laster ned pakker…'), verify: L('Checking packages…', 'Sjekker pakker…'),
      prehooks: L('Preparing…', 'Forbereder…'), install: L('Installing…', 'Installerer…'), hooks: L('Finishing (initramfs, boot loader, caches)…', 'Fullfører (initramfs, oppstartslaster, hurtigbuffere)…'),
    };
    let lastPhase = null;
    let lastLogged = 0;
    const r = await pkexecLines('pacman', ['-Syu', '--noconfirm'], {
      timeout: 2 * 60 * 60 * 1000,
      onLine: (line) => {
        const p = pacmanProgress(line);
        if (!p) return;
        if (p.phase === 'message') { log('pacman: ' + p.item); return; }
        if (p.phase !== lastPhase) { lastPhase = p.phase; log(PHASES[p.phase] || p.phase); }
        // Log install progress every 10 % so the Activity tab shows movement without flooding it.
        if (p.phase === 'install' && p.total && Math.floor((p.n / p.total) * 10) > lastLogged) { lastLogged = Math.floor((p.n / p.total) * 10); log(`  ${p.n}/${p.total} — ${p.item}`); }
        onProgress({ ...p, label: PHASES[p.phase] || '' });
      },
    });
    const ok = r.code === 0;
    log(ok ? L('✔ System updated', '✔ Systemet er oppdatert') : L(`✖ System update failed (code ${r.code}): `, `✖ Systemoppdatering feilet (kode ${r.code}): `) + (r.stderr || r.stdout).trim().split('\n').slice(-3).join(' '));
    if (ok && /linux|mesa|systemd|firmware/.test(r.stdout)) log(L('ℹ The kernel or graphics stack was updated. Restart to use the new version.', 'ℹ Kjernen eller grafikkstakken ble oppdatert. Start på nytt for å bruke den nye versjonen.'));
    res.push({ id: 'pacman', title: L('System update (pacman -Syu)', 'Systemoppdatering (pacman -Syu)'), ok, code: r.code });
  }
  const flat = keys.filter((k) => k.startsWith('flatpak:')).map((k) => k.slice(8));
  if (flat.length) {
    log(L(`Updating ${flat.length} Flatpak app(s)…`, `Oppdaterer ${flat.length} Flatpak-app(er)…`));
    const r = await run('flatpak', ['update', '-y', '--noninteractive', ...flat], { timeout: 60 * 60 * 1000 });
    log(r.code === 0 ? L('✔ Flatpak apps updated', '✔ Flatpak-apper oppdatert') : L(`✖ Flatpak update failed (code ${r.code})`, `✖ Flatpak-oppdatering feilet (kode ${r.code})`));
    res.push({ id: 'flatpak', title: 'Flatpak: ' + flat.join(', '), ok: r.code === 0, code: r.code });
  }
  return res;
}

async function getUpdateHistory(days) {
  const since = Date.now() - Math.max(1, Number(days) || 30) * 864e5;
  return parsePacmanLog(readFile('/var/log/pacman.log'), since).entries
    // Only show packages that matter for stability, so the timeline stays readable.
    .filter((e) => e.important);
}

async function getEvents(days) {
  const d = Math.max(1, Math.min(90, Number(days) || 7));
  const j = await run('journalctl', ['-p', '3', '-o', 'json', '--no-pager', '-n', '800', '--since', `-${d}d`], { timeout: 2 * 60 * 1000 });
  const events = parseJournal(j.stdout);
  if (await exists('coredumpctl')) {
    const c = await run('coredumpctl', ['list', '--json=short', '--no-pager', `--since=-${d}d`]);
    events.push(...parseCoredumps(c.stdout));
  }
  return events;
}

// ---------- snapshots ----------

async function createRestorePoint(description, log) {
  const desc = `Fjordwatch: ${String(description).replace(/[^\w .:-]/g, '').slice(0, 60)}`;
  const tool = await snapshotTool();
  if (tool === 'snapper') {
    log(L('Creating a Btrfs snapshot with snapper — enter your password in the dialog…', 'Lager et Btrfs-øyeblikksbilde med snapper — skriv inn passordet i dialogen…'));
    const r = await pkexec('snapper', ['-c', 'root', 'create', '--description', desc, '--cleanup-algorithm', 'number', '--print-number']);
    const ok = r.code === 0;
    log(ok ? L(`✔ Snapshot #${r.stdout.trim()} created`, `✔ Øyeblikksbilde #${r.stdout.trim()} laget`) : `✖ snapper: ${r.stderr.trim().slice(0, 200)}`);
    return { ok, method: 'snapper', id: ok ? (r.stdout.trim().match(/\d+/) || [null])[0] : null };
  }
  if (tool === 'timeshift') {
    log(L('Creating a Timeshift snapshot — enter your password in the dialog…', 'Lager et Timeshift-øyeblikksbilde — skriv inn passordet i dialogen…'));
    const r = await pkexec('timeshift', ['--create', '--comments', desc, '--scripted'], { timeout: 30 * 60 * 1000 });
    const ok = r.code === 0;
    log(ok ? L('✔ Timeshift snapshot created', '✔ Timeshift-øyeblikksbilde laget') : `✖ timeshift: ${r.stderr.trim().slice(0, 200)}`);
    return { ok, method: 'timeshift' };
  }
  log(L('✖ No snapshot tool available (install snapper or timeshift).', '✖ Ingen verktøy for øyeblikksbilder (installer snapper eller timeshift).'));
  return { ok: false, method: null, missingTool: true };
}

async function listRestorePoints() {
  const tool = await snapshotTool();
  if (tool === 'snapper') {
    const r = await pkexec('snapper', ['--jsonout', '-c', 'root', 'list']);
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'snapper failed');
    const data = JSON.parse(r.stdout);
    return (data.root || []).filter((s) => s.number !== 0).map((s) => ({
      id: String(s.number),
      time: new Date(String(s.date).replace(' ', 'T')).toISOString(),
      description: `${s.description || ''}${s.type === 'pre' ? ' (pre)' : s.type === 'post' ? ' (post)' : ''}`.trim(),
      mine: /^Fjordwatch/.test(s.description || ''),
      canRollback: true,
    })).reverse();
  }
  if (tool === 'timeshift') {
    const r = await pkexec('timeshift', ['--list', '--scripted']);
    return r.stdout.split('\n').map((l) => l.match(/(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})\s+\S*\s*(.*)$/)).filter(Boolean).map((m) => ({
      id: `${m[1]}_${m[2]}-${m[3]}-${m[4]}`,
      time: new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}`).toISOString(),
      description: m[5].trim(),
      mine: /Fjordwatch/.test(m[5]),
      canRollback: false,
    })).reverse();
  }
  throw new Error(L('No snapshot tool installed (snapper or timeshift).', 'Ingen verktøy for øyeblikksbilder installert (snapper eller timeshift).'));
}

async function rollback(id, log) {
  const tool = await snapshotTool();
  if (tool === 'timeshift') {
    // Timeshift restores swap whole subvolumes and need its own wizard.
    run('timeshift-launcher', []);
    return { code: 0, opened: true };
  }
  const n = parseInt(id, 10);
  if (!n) throw new Error('Invalid snapshot');
  log(L(`Undoing all system file changes made after snapshot #${n}…`, `Angrer alle endringer i systemfiler gjort etter øyeblikksbilde #${n}…`));
  const r = await pkexec('snapper', ['-c', 'root', 'undochange', `${n}..0`], { timeout: 60 * 60 * 1000 });
  log(r.code === 0 ? L('✔ Changes undone. Restart the computer now.', '✔ Endringene er angret. Start datamaskinen på nytt nå.') : `✖ snapper: ${r.stderr.trim().slice(0, 300)}`);
  return { code: r.code };
}

// ---------- autostart ----------

const USER_AUTOSTART = path.join(os.homedir(), '.config', 'autostart');
const SYS_AUTOSTART = '/etc/xdg/autostart';

function desktopEnabled(d) {
  return !(String(d.Hidden).toLowerCase() === 'true' || String(d['X-GNOME-Autostart-enabled']).toLowerCase() === 'false');
}

async function listStartup() {
  const map = new Map();
  for (const [dir, scope] of [[SYS_AUTOSTART, 'system'], [USER_AUTOSTART, 'user']]) {
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.desktop')); } catch {}
    for (const f of files) {
      const d = parseDesktop(readFile(path.join(dir, f)));
      // A user file with the same name overrides the system one.
      map.set(f, { id: f, name: d.Name || f.replace(/\.desktop$/, ''), detail: d.Exec || '', enabled: desktopEnabled(d), admin: false, scope });
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function setStartup(id, enabled) {
  if (!/^[\w.@+-]+\.desktop$/.test(id)) throw new Error('Invalid startup item');
  fs.mkdirSync(USER_AUTOSTART, { recursive: true });
  const userFile = path.join(USER_AUTOSTART, id);
  let text = readFile(userFile) || readFile(path.join(SYS_AUTOSTART, id));
  if (!text) throw new Error('Startup item not found');
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l.trim() === '[Desktop Entry]');
  let end = lines.findIndex((l, i) => i > start && /^\[.+\]$/.test(l.trim()));
  if (end === -1) end = lines.length;
  const section = lines.slice(start + 1, end).filter((l) => !/^(Hidden|X-GNOME-Autostart-enabled)=/.test(l.trim()));
  section.push(`Hidden=${enabled ? 'false' : 'true'}`, `X-GNOME-Autostart-enabled=${enabled ? 'true' : 'false'}`);
  const out = [...lines.slice(0, start + 1), ...section, ...lines.slice(end)].join('\n');
  fs.writeFileSync(userFile, out.endsWith('\n') ? out : out + '\n');
  return true;
}

// ---------- firmware ----------

async function getFirmware() {
  const dmi = (f) => readFile(`/sys/class/dmi/id/${f}`);
  const items = [];
  const board = `${dmi('board_vendor')} ${dmi('board_name')}`.trim();
  const biosDate = dmi('bios_date');
  let ageDays = 0;
  const md = biosDate.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (md) ageDays = (Date.now() - new Date(`${md[3]}-${md[1]}-${md[2]}`).getTime()) / 864e5;
  if (board) {
    items.push({
      name: L('Motherboard BIOS', 'Hovedkort-BIOS'), device: board, current: `${dmi('bios_version')} (${biosDate})`, latest: null,
      outdated: ageDays > 365,
      note: ageDays > 365 ? L('This BIOS is over a year old. Check the manufacturer’s support page.', 'Denne BIOS-en er over ett år gammel. Sjekk produsentens supportside.') : '',
      url: 'https://www.google.com/search?q=' + encodeURIComponent(board + ' BIOS download'),
    });
  }
  let note = L('Firmware is never flashed automatically. Fjordwatch only tells you what is available.', 'Fastvare flashes aldri automatisk. Fjordwatch viser bare hva som er tilgjengelig.');
  if (await exists('fwupdmgr')) {
    const r = await run('fwupdmgr', ['get-updates', '--json', '--no-unreported-check', '--no-metadata-check'], { timeout: 2 * 60 * 1000 });
    try {
      for (const d of JSON.parse(r.stdout).Devices || []) {
        const rel = (d.Releases || [])[0];
        items.push({ name: L('Device firmware', 'Enhetsfastvare'), device: d.Name, current: d.Version, latest: rel ? rel.Version : null, outdated: !!rel, note: rel ? L('Update with: fwupdmgr update', 'Oppdater med: fwupdmgr update') : '' });
      }
    } catch {}
  } else {
    note += ' ' + L('Install “fwupd” to check SSD and device firmware.', 'Installer «fwupd» for å sjekke fastvare for SSD og andre enheter.');
  }
  return { items, note };
}

// ---------- Arch news ----------

async function getNews(fetchText) {
  if (!(await exists('pacman'))) return null;
  const xml = await fetchText('https://archlinux.org/feeds/news/');
  const items = parseRss(xml).slice(0, 8);
  const { lastFullUpgrade } = parsePacmanLog(readFile('/var/log/pacman.log'), Date.now());
  const since = lastFullUpgrade ? new Date(lastFullUpgrade).getTime() : Date.now() - 30 * 864e5;
  return {
    source: 'Arch Linux',
    lastUpgrade: lastFullUpgrade,
    items: items.map((i) => ({ ...i, fresh: i.time && new Date(i.time).getTime() > since })),
  };
}

async function sampleSensors() {
  return { sensors: readSensors(), source: 'hwmon' };
}

// ---------- wake / boot times (pattern detection) ----------

function parseBootList(text) {
  // journalctl --list-boots: " -1 <id> Mon 2026-11-30 08:00:01 CET—Mon 2026-11-30 23:00:00 CET"
  const out = [];
  for (const l of text.split('\n')) {
    const m = l.match(/\w{3} (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/);
    if (m) { const t = new Date(m[1].replace(' ', 'T')); if (!isNaN(t)) out.push(t.toISOString()); }
  }
  return out;
}

async function getWakeBoots(days) {
  const d = Math.max(1, Math.min(90, Number(days) || 14));
  const w = await run('journalctl', ['-k', '-o', 'json', '--no-pager', '--since', `-${d}d`, '--grep', 'PM: (suspend|hibernation) exit'], { timeout: 60000 });
  const wakes = parseJournal(w.stdout).map((e) => e.time);
  const b = await run('journalctl', ['--list-boots', '--no-pager']);
  const since = Date.now() - d * 864e5;
  const boots = parseBootList(b.stdout).filter((t) => new Date(t).getTime() >= since);
  return { wakes, boots };
}

// ---------- disk wear ----------

function parseSmartJson(text) {
  // One JSON document per disk, separated by a marker line.
  const out = [];
  for (const chunk of text.split('@@FW@@').map((c) => c.trim()).filter(Boolean)) {
    let j;
    try { j = JSON.parse(chunk); } catch { continue; }
    const dev = (j.device && j.device.name) || '';
    if (!dev || /zram|loop/.test(dev)) continue;
    const nv = j.nvme_smart_health_information_log;
    let wear = null, written = null, mediaErr = null;
    if (nv) {
      wear = nv.percentage_used;
      written = nv.data_units_written != null ? (nv.data_units_written * 512000) / 1e12 : null;
      mediaErr = nv.media_errors;
    } else if (j.ata_smart_attributes) {
      const attr = (id) => (j.ata_smart_attributes.table || []).find((a) => a.id === id);
      const life = attr(231) || attr(233) || attr(177) || attr(202);
      if (life && life.value != null) wear = Math.max(0, 100 - life.value);
      const lbas = attr(241);
      if (lbas && lbas.raw) written = (lbas.raw.value * 512) / 1e12;
      const re = attr(187) || attr(5);
      mediaErr = re && re.raw ? re.raw.value : null;
    }
    out.push({
      id: j.serial_number || dev, name: j.model_name || dev, type: nv ? 'NVMe' : (j.rotation_rate ? 'HDD' : 'SSD'),
      health: j.smart_status ? (j.smart_status.passed ? 'PASSED' : 'FAILED') : '?', ok: j.smart_status ? !!j.smart_status.passed : null,
      wearPct: wear, tempC: j.temperature ? j.temperature.current : null, powerOnHours: j.power_on_time ? j.power_on_time.hours : null,
      mediaErrors: mediaErr, writtenTB: written != null ? Math.round(written * 10) / 10 : null,
      sizeGB: j.user_capacity ? Math.round(j.user_capacity.bytes / 1e9) : null,
    });
  }
  return out;
}

async function readDiskWear() {
  if (!(await exists('smartctl'))) throw new Error(L('smartctl not found. Install the “smartmontools” package (see the setup checklist in Settings).', 'Fant ikke smartctl. Installer pakken «smartmontools» (se oppsettslisten i Innstillinger).'));
  // One password prompt for all disks: a fixed script, no user input in it.
  const script = 'for d in $(lsblk -dn -o NAME,TYPE | awk \'$2=="disk"{print $1}\' | grep -Ev "^(zram|loop)"); do smartctl -j -a /dev/$d; echo "@@FW@@"; done';
  const r = await pkexec('sh', ['-c', script], { timeout: 2 * 60 * 1000 });
  if (r.code === 126 || r.code === 127) throw new Error(L('Permission was not granted.', 'Tillatelse ble ikke gitt.'));
  return parseSmartJson(r.stdout);
}

// ---------- running game (game mode) ----------

const games = require('./games');
let cachedLib = null;
async function runningGame() {
  if (!cachedLib || Date.now() - cachedLib.t > 10 * 60e3) cachedLib = { t: Date.now(), lib: games.steamLibrary() };
  return games.runningGameLinux('/proc', cachedLib.lib.games);
}

// ---------- setup checklist ----------

async function setupChecks() {
  const fstype = (await run('findmnt', ['-n', '-o', 'FSTYPE', '/'])).stdout.trim();
  const hasSnapper = await exists('snapper');
  const snapperConfigured = hasSnapper && fs.existsSync('/etc/snapper/configs/root');
  const hasTimeshift = await exists('timeshift');
  const isPacman = await exists('pacman');
  const items = [
    { id: 'snapshots', label: L('Snapshots (snapper or Timeshift)', 'Øyeblikksbilder (snapper eller Timeshift)'), required: true,
      ok: snapperConfigured || hasTimeshift,
      installable: isPacman && fstype === 'btrfs' && !hasTimeshift && !snapperConfigured && !fs.existsSync('/.snapshots'),
      description: snapperConfigured || hasTimeshift
        ? L(`Ready (${snapperConfigured ? 'snapper' : 'Timeshift'}).`, `Klar (${snapperConfigured ? 'snapper' : 'Timeshift'}).`)
        : fstype === 'btrfs'
          ? (fs.existsSync('/.snapshots')
            ? L('A /.snapshots folder already exists but snapper has no “root” config. Your distro may use another snapshot tool; set up snapper or Timeshift yourself so nothing is overwritten.', 'Det finnes allerede en /.snapshots-mappe, men snapper har ingen «root»-konfigurasjon. Distribusjonen din kan bruke et annet verktøy; sett opp snapper eller Timeshift selv så ingenting overskrives.')
            : L('Root is Btrfs, so Fjordwatch can install snapper and create a “root” config. Snapshots are cheap on Btrfs.', 'Rot er Btrfs, så Fjordwatch kan installere snapper og lage en «root»-konfigurasjon. Øyeblikksbilder er billige på Btrfs.'))
          : L(`Root is ${fstype || 'not Btrfs'}. Install Timeshift (rsync mode) and set it up in its own window.`, `Rot er ${fstype || 'ikke Btrfs'}. Installer Timeshift (rsync-modus) og sett det opp i Timeshift-vinduet.`) },
  ];
  const pkgs = [
    ['pacman-contrib', 'checkupdates', L('Lets Fjordwatch check for updates without your password.', 'Lar Fjordwatch se etter oppdateringer uten passord.'), true],
    ['smartmontools', 'smartctl', L('Disk health and wear tracking.', 'Diskhelse og slitasjesporing.'), false],
    ['fwupd', 'fwupdmgr', L('Firmware update checks for SSDs and other devices.', 'Sjekk av fastvareoppdateringer for SSD-er og andre enheter.'), false],
  ];
  for (const [pkg, bin, desc, req] of pkgs) items.push({ id: 'pkg:' + pkg, label: pkg, ok: await exists(bin), required: req, installable: isPacman, description: desc });
  return items;
}

async function setupInstall(id, log) {
  if (id.startsWith('pkg:')) {
    const pkg = id.slice(4);
    if (!/^(pacman-contrib|smartmontools|fwupd)$/.test(pkg)) throw new Error('Unknown package');
    log(L(`Installing ${pkg} — enter your password in the dialog…`, `Installerer ${pkg} — skriv inn passordet i dialogen…`));
    return pkexec('pacman', ['-S', '--needed', '--noconfirm', pkg], { timeout: 20 * 60 * 1000 });
  }
  if (id === 'snapshots') {
    const fstype = (await run('findmnt', ['-n', '-o', 'FSTYPE', '/'])).stdout.trim();
    if (fstype !== 'btrfs' || fs.existsSync('/.snapshots') || fs.existsSync('/etc/snapper/configs/root')) throw new Error(L('Automatic setup is only done on a Btrfs root without existing snapshots.', 'Automatisk oppsett gjøres bare på Btrfs-rot uten eksisterende øyeblikksbilder.'));
    log(L('Installing snapper and creating the “root” config — enter your password…', 'Installerer snapper og lager «root»-konfigurasjonen — skriv inn passordet…'));
    return pkexec('sh', ['-c', 'pacman -S --needed --noconfirm snapper && snapper -c root create-config / && snapper -c root create --description "Fjordwatch: first snapshot"'], { timeout: 20 * 60 * 1000 });
  }
  throw new Error('Unknown item');
}

// ---------- companion apps (Nightdock, Runfjord) ----------

async function findCompanions(names) {
  const dirs = [path.join(os.homedir(), '.local', 'share', 'applications'), '/usr/share/applications', '/usr/local/share/applications'];
  const re = new RegExp(`^(${names.join('|')})\\b`, 'i');
  const out = [];
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(d).filter((f) => f.endsWith('.desktop')); } catch {}
    for (const f of files) {
      const e = parseDesktop(readFile(path.join(d, f)));
      if (e.Name && re.test(e.Name) && e.Exec && !out.find((o) => o.name === e.Name.split(' ')[0])) {
        out.push({ name: e.Name.split(' ')[0], exec: e.Exec.replace(/\s%[a-zA-Z]/g, '').trim(), desktop: path.join(d, f) });
      }
    }
  }
  return out;
}

function launchCompanion(app) {
  const { spawn } = require('child_process');
  const parts = (app.exec.match(/"[^"]+"|\S+/g) || []).map((x) => x.replace(/^"|"$/g, ''));
  if (!parts.length) return;
  spawn(parts[0], parts.slice(1), { detached: true, stdio: 'ignore' }).unref();
}

const FIXES = () => ({
  'linux.paccache': {
    label: L('Clean package cache', 'Rydd pakkehurtigbuffer'),
    description: L('Removes old package downloads, keeping the two newest versions of each so you can still downgrade (paccache -rk2).', 'Fjerner gamle pakkenedlastinger, men beholder de to nyeste versjonene av hver så du fortsatt kan nedgradere (paccache -rk2).'),
    snapshot: false,
    run: () => pkexec('paccache', ['-rk2']),
  },
  'linux.journal': {
    label: L('Shrink system logs', 'Krymp systemlogger'),
    description: L('Limits the systemd journal to 500 MB by deleting the oldest logs.', 'Begrenser systemd-journalen til 500 MB ved å slette de eldste loggene.'),
    snapshot: false,
    run: () => pkexec('journalctl', ['--vacuum-size=500M']),
  },
  'linux.orphans': {
    label: L('Remove unused dependencies', 'Fjern ubrukte avhengigheter'),
    description: L('Removes packages that were installed as dependencies but nothing needs any more (pacman -Qdtq). The list is shown in the log first.', 'Fjerner pakker som ble installert som avhengigheter men som ingenting trenger lenger (pacman -Qdtq). Listen vises i loggen først.'),
    snapshot: true,
    async run(_arg, log) {
      const q = await run('pacman', ['-Qdtq']);
      const pkgs = q.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
      if (!pkgs.length) return { code: 0, stdout: L('No unused packages found.', 'Fant ingen ubrukte pakker.') };
      log(L('Removing: ', 'Fjerner: ') + pkgs.join(', '));
      return pkexec('pacman', ['-Rns', '--noconfirm', ...pkgs]);
    },
  },
  'linux.restartunit': {
    label: L('Restart failed service', 'Start feilet tjeneste på nytt'),
    description: L('Clears the failed state of a system service and starts it again.', 'Nullstiller feiltilstanden til en systemtjeneste og starter den igjen.'),
    snapshot: false,
    needsArg: true,
    async run(unit) {
      if (!/^[\w@.:-]+\.(service|socket|timer|mount)$/.test(unit || '')) return { code: 1, stderr: 'Invalid unit name' };
      await pkexec('systemctl', ['reset-failed', unit]);
      return pkexec('systemctl', ['restart', unit]);
    },
  },
  'linux.smart': {
    label: L('Check disk health (SMART)', 'Sjekk diskhelse (SMART)'),
    description: L('Reads the self-reported health of every disk with smartctl (needs the smartmontools package).', 'Leser helsen hver disk rapporterer selv med smartctl (krever pakken smartmontools).'),
    snapshot: false,
    async run() {
      if (!(await exists('smartctl'))) return { code: 1, stderr: L('smartctl not found. Install the “smartmontools” package.', 'Fant ikke smartctl. Installer pakken «smartmontools».') };
      const l = await run('lsblk', ['-dn', '-o', 'NAME,TYPE']);
      const devs = l.stdout.split('\n').map((x) => x.trim().split(/\s+/)).filter((p) => p[1] === 'disk' && !/^zram|^loop/.test(p[0])).map((p) => '/dev/' + p[0]);
      let out = '';
      for (const d of devs) {
        const r = await pkexec('smartctl', ['-H', d]);
        const line = r.stdout.split('\n').find((x) => /overall-health|Health Status/i.test(x)) || r.stderr.trim();
        out += `${d}: ${line.trim()}\n`;
      }
      return { code: 0, stdout: out };
    },
  },
  'linux.mirrors': {
    label: L('Refresh fastest mirrors', 'Finn raskeste speil'),
    description: L('Ranks package mirrors by speed (cachyos-rate-mirrors on CachyOS). Helps when updates are slow or fail to download.', 'Rangerer pakkespeil etter hastighet (cachyos-rate-mirrors på CachyOS). Hjelper når oppdateringer går tregt eller ikke lastes ned.'),
    snapshot: false,
    async run() {
      if (await exists('cachyos-rate-mirrors')) return pkexec('cachyos-rate-mirrors', []);
      return { code: 1, stderr: L('cachyos-rate-mirrors not found. On Arch, use reflector instead.', 'Fant ikke cachyos-rate-mirrors. På Arch, bruk reflector i stedet.') };
    },
  },
});

module.exports = {
  parseArrowUpdates, parseJournal, parseCoredumps, parsePacmanLog, parseRss, parseDesktop,
  getOverview,
  listUpdates,
  installUpdates,
  async installAllApps(log) {
    if (!(await exists('flatpak'))) return [];
    log(L('Updating Flatpak apps…', 'Oppdaterer Flatpak-apper…'));
    const r = await run('flatpak', ['update', '-y', '--noninteractive'], { timeout: 60 * 60 * 1000 });
    log(r.code === 0 ? L('✔ Flatpak apps updated', '✔ Flatpak-apper oppdatert') : L(`✖ Flatpak update failed (code ${r.code})`, `✖ Flatpak-oppdatering feilet (kode ${r.code})`));
    return [{ id: 'flatpak', title: L('Flatpak apps', 'Flatpak-apper'), ok: r.code === 0 }];
  },
  getUpdateHistory,
  getEvents,
  createRestorePoint,
  listRestorePoints,
  rollback,
  rollbackNote: () => L('With snapper, Fjordwatch undoes every system file change made after the chosen snapshot (snapper undochange), then you restart. A new snapshot is made first, so the undo can itself be undone. /home is not touched. With Timeshift, its own restore window opens.', 'Med snapper angrer Fjordwatch alle endringer i systemfiler etter valgt øyeblikksbilde (snapper undochange), og så starter du på nytt. Et nytt øyeblikksbilde lages først, så angringen kan også angres. /home berøres ikke. Med Timeshift åpnes Timeshift sitt eget gjenopprettingsvindu.'),
  listStartup,
  setStartup,
  startupNote: () => L('These are desktop autostart entries (~/.config/autostart). Turning one off writes a user override; system files are not changed.', 'Dette er autostart-oppføringer for skrivebordet (~/.config/autostart). Å slå én av skriver en brukeroverstyring; systemfiler endres ikke.'),
  getFirmware,
  getAmdDriverStatus: async () => null,
  readMinidumps: async () => null,
  sampleSensors,
  getNews,
  getWakeBoots,
  readDiskWear,
  setUpdateHidden: async () => { throw new Error('Not available on Linux'); },
  setAppSkipped: async () => { throw new Error('Not available on Linux'); },
  listSkippedApps: async () => [],
  listHiddenUpdates: async () => [],
  runningGame,
  setupChecks,
  setupInstall,
  findCompanions,
  launchCompanion,
  parseSmartJson,
  parseBootList,
  pacmanProgress,
  FIXES,
};
