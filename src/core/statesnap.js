// System state snapshots: small text files describing installed software,
// drivers, services and key config files, saved daily and before updates,
// so Fjordwatch can show exactly what changed between two days.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { run, ps } = require('./run');
const { L } = require('./i18n');

const IS_WIN = process.platform === 'win32';
const read = async (p, max = 512 * 1024) => { try { const b = await fsp.readFile(p); return b.length > max ? null : b.toString('utf8'); } catch { return null; } };

async function collect() {
  const files = {};
  if (IS_WIN) {
    const q = async (name, script) => { const r = await ps(script, { timeout: 120000 }); if (r.stdout.trim()) files[name] = r.stdout.replace(/\r/g, '').trim() + '\n'; };
    await q('installed-programs.txt', `$k='HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'; Get-ItemProperty $k -ErrorAction SilentlyContinue | Where-Object DisplayName | ForEach-Object { "$($_.DisplayName) $($_.DisplayVersion)".Trim() } | Sort-Object -Unique`);
    await q('drivers.txt', `Get-CimInstance Win32_PnPSignedDriver | Where-Object DeviceName | ForEach-Object { "$($_.DeviceName) | $($_.DriverVersion) | $($_.DriverProviderName)" } | Sort-Object -Unique`);
    await q('services-auto.txt', `Get-CimInstance Win32_Service | Where-Object { $_.StartMode -eq 'Auto' } | ForEach-Object { "$($_.Name) ($($_.State))" } | Sort-Object`);
    await q('startup.txt', `Get-CimInstance Win32_StartupCommand | ForEach-Object { "$($_.Name) | $($_.Command)" } | Sort-Object`);
    await q('power-plan.txt', `powercfg /getactivescheme`);
    await q('windows-version.txt', `$o = Get-CimInstance Win32_OperatingSystem; "$($o.Caption) $($o.Version) build $($o.BuildNumber)"`);
    const hosts = await read(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts'));
    if (hosts) files['hosts.txt'] = hosts;
  } else {
    const cmd = async (name, c, args) => { const r = await run(c, args, { timeout: 60000 }); if (r.code === 0 && r.stdout.trim()) files[name] = r.stdout; };
    await cmd('packages-explicit.txt', 'pacman', ['-Qe']);
    await cmd('packages-all.txt', 'pacman', ['-Q']);
    await cmd('services-enabled.txt', 'systemctl', ['list-unit-files', '--state=enabled', '--no-legend', '--no-pager']);
    await cmd('user-services-enabled.txt', 'systemctl', ['--user', 'list-unit-files', '--state=enabled', '--no-legend', '--no-pager']);
    await cmd('kernel.txt', 'uname', ['-a']);
    const etc = ['/etc/fstab', '/etc/mkinitcpio.conf', '/etc/default/grub', '/boot/limine.conf', '/boot/limine/limine.conf', '/etc/default/limine', '/etc/pacman.conf', '/etc/hosts', '/etc/environment', '/etc/sysctl.d/99-sysctl.conf', '/proc/cmdline'];
    for (const p of etc) { const t = await read(p); if (t) files['etc' + p.replace(/\//g, '_') + '.txt'] = t; }
    const home = os.homedir();
    for (const f of ['kwinrc', 'kdeglobals', 'plasmarc', 'kscreenlockerrc', 'mimeapps.list', 'MangoHud/MangoHud.conf']) {
      const t = await read(path.join(home, '.config', f), 256 * 1024);
      if (t) files['config_' + f.replace(/\//g, '_') + '.txt'] = t;
    }
  }
  return files;
}

async function saveSnapshot(baseDir, reason) {
  const files = await collect();
  const id = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const dir = path.join(baseDir, id);
  await fsp.mkdir(dir, { recursive: true });
  for (const [n, t] of Object.entries(files)) await fsp.writeFile(path.join(dir, n), t);
  await fsp.writeFile(path.join(dir, '_meta.json'), JSON.stringify({ created: new Date().toISOString(), reason: reason || 'daily', files: Object.keys(files) }));
  // Keep 60 snapshots.
  const all = (await fsp.readdir(baseDir)).filter((x) => /^\d{8}-\d{6}$/.test(x)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - 60))) await fsp.rm(path.join(baseDir, old), { recursive: true, force: true });
  return { id, files: Object.keys(files).length };
}

async function listSnapshots(baseDir) {
  let ids = [];
  try { ids = (await fsp.readdir(baseDir)).filter((x) => /^\d{8}-\d{6}$/.test(x)).sort().reverse(); } catch {}
  const out = [];
  for (const id of ids) {
    let meta = {};
    try { meta = JSON.parse(await fsp.readFile(path.join(baseDir, id, '_meta.json'), 'utf8')); } catch {}
    out.push({ id, time: meta.created || null, reason: meta.reason || '' });
  }
  return out;
}

// Line-level set diff: good for package/driver lists and config files alike.
function diffLines(a, b) {
  const A = (a || '').split('\n').map((x) => x.trimEnd()).filter(Boolean);
  const B = (b || '').split('\n').map((x) => x.trimEnd()).filter(Boolean);
  const setA = new Set(A), setB = new Set(B);
  return { removed: A.filter((x) => !setB.has(x)), added: B.filter((x) => !setA.has(x)) };
}

// For package lists, pair "removed old version" with "added new version".
function pairVersions(d) {
  // "Device | version | provider" -> device; "name version" -> everything but the last word.
  const key = (l) => (l.includes(' | ') ? l.split(' | ')[0] : l.includes(' ') ? l.slice(0, l.lastIndexOf(' ')) : l);
  const ver = (l) => (l.includes(' | ') ? l.split(' | ').slice(1).join(' | ') : l.slice(key(l).length).trim());
  const rem = new Map(d.removed.map((l) => [key(l), l]));
  const changed = [], added = [], removed = [];
  for (const l of d.added) {
    const k = key(l);
    if (rem.has(k)) { changed.push({ name: k, from: ver(rem.get(k)), to: ver(l) }); rem.delete(k); } else added.push(l);
  }
  for (const l of rem.values()) removed.push(l);
  return { changed, added, removed };
}

const LABELS = () => ({
  'installed-programs.txt': L('Installed programs', 'Installerte programmer'),
  'drivers.txt': L('Drivers', 'Drivere'),
  'services-auto.txt': L('Automatic services', 'Automatiske tjenester'),
  'startup.txt': L('Startup programs', 'Oppstartsprogrammer'),
  'power-plan.txt': L('Power plan', 'Strømplan'),
  'windows-version.txt': L('Windows version', 'Windows-versjon'),
  'hosts.txt': 'hosts',
  'packages-explicit.txt': L('Packages you installed', 'Pakker du har installert'),
  'packages-all.txt': L('All packages', 'Alle pakker'),
  'services-enabled.txt': L('Enabled system services', 'Aktiverte systemtjenester'),
  'user-services-enabled.txt': L('Enabled user services', 'Aktiverte brukertjenester'),
  'kernel.txt': L('Kernel', 'Kjerne'),
});

async function compare(baseDir, fromId, toId) {
  const a = path.join(baseDir, fromId), b = path.join(baseDir, toId);
  const names = new Set([...(await fsp.readdir(a).catch(() => [])), ...(await fsp.readdir(b).catch(() => []))].filter((n) => n.endsWith('.txt')));
  const out = [];
  for (const n of [...names].sort()) {
    const d = diffLines(await read(path.join(a, n)), await read(path.join(b, n)));
    if (!d.added.length && !d.removed.length) continue;
    const isList = /packages|programs|drivers|services/.test(n);
    out.push({ file: n, label: LABELS()[n] || n.replace(/^(etc|config)_/, '').replace(/_/g, '/').replace(/\.txt$/, ''), ...(isList ? pairVersions(d) : { changed: [], added: d.added, removed: d.removed }) });
  }
  return out;
}

module.exports = { collect, saveSnapshot, listSnapshots, compare, diffLines, pairVersions };
