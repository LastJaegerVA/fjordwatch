// Versioned backups. Each run makes a dated folder; files that did not
// change since the previous run are hard-linked to it (like rsync
// --link-dest), so every snapshot looks complete but only changed files use
// space. Falls back to plain copies on drives without hard links (FAT/exFAT).
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { L } = require('./i18n');

const DEFAULT_EXCLUDE = ['node_modules', '.cache', 'Cache', 'cache2', 'GPUCache', 'Code Cache', 'shadercache', '.Trash-*', '$RECYCLE.BIN', 'System Volume Information', 'Thumbs.db', 'desktop.ini', '*.tmp', '*.part', '*.crdownload', '~$*'];

function globToRe(g) {
  return new RegExp('^' + g.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
}
function excluder(patterns) {
  const res = patterns.map(globToRe);
  return (name) => res.some((r) => r.test(name));
}

const stamp = (d = new Date()) => d.toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
const safeName = (s) => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/\s+$/, '').slice(0, 80) || 'item';

async function listSnapshots(setDir) {
  let names = [];
  try { names = await fsp.readdir(setDir); } catch { return []; }
  const out = [];
  for (const n of names.filter((x) => /^\d{8}-\d{6}$/.test(x)).sort().reverse()) {
    let manifest = null;
    try { manifest = JSON.parse(await fsp.readFile(path.join(setDir, n, 'fjordwatch-backup.json'), 'utf8')); } catch {}
    out.push({ id: n, dir: path.join(setDir, n), time: manifest ? manifest.created : null, manifest, complete: !!(manifest && manifest.finished) });
  }
  return out;
}

// sources: [{ label, path }]. Returns the manifest.
async function runBackup({ setDir, sources, keep = 10, exclude = DEFAULT_EXCLUDE, onProgress = () => {}, maxFileBytes = 0, signal }) {
  await fsp.mkdir(setDir, { recursive: true });
  const prev = (await listSnapshots(setDir)).find((s) => s.complete);
  const id = stamp();
  const target = path.join(setDir, id);
  await fsp.mkdir(target, { recursive: true });
  const skip = excluder(exclude);
  const m = { created: new Date().toISOString(), finished: null, sources: sources.map((s) => ({ label: s.label, path: s.path })), files: 0, copied: 0, linked: 0, bytesCopied: 0, bytesTotal: 0, skipped: 0, errors: [], linkFallback: false };
  let canLink = !!prev;
  let lastReport = 0;

  async function walk(src, dst, prevDst) {
    if (signal && signal.aborted) throw new Error('cancelled');
    let ents;
    try { ents = await fsp.readdir(src, { withFileTypes: true }); } catch (e) { m.errors.push(`${src}: ${e.code || e.message}`); return; }
    await fsp.mkdir(dst, { recursive: true });
    for (const e of ents) {
      if (skip(e.name)) { m.skipped++; continue; }
      const s = path.join(src, e.name);
      const d = path.join(dst, e.name);
      const p = prevDst ? path.join(prevDst, e.name) : null;
      if (e.isSymbolicLink()) { m.skipped++; continue; }
      if (e.isDirectory()) { await walk(s, d, p); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = await fsp.stat(s); } catch (err) { m.errors.push(`${s}: ${err.code}`); continue; }
      if (maxFileBytes && st.size > maxFileBytes) { m.skipped++; continue; }
      m.files++; m.bytesTotal += st.size;
      let done = false;
      if (canLink && p) {
        try {
          const ps = await fsp.stat(p);
          if (ps.size === st.size && Math.abs(ps.mtimeMs - st.mtimeMs) < 2000) {
            try { await fsp.link(p, d); m.linked++; done = true; } catch (err) {
              if (['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(err.code)) { canLink = false; m.linkFallback = true; }
            }
          }
        } catch {}
      }
      if (!done) {
        try {
          await fsp.copyFile(s, d);
          await fsp.utimes(d, st.atime, st.mtime);
          m.copied++; m.bytesCopied += st.size;
        } catch (err) { m.errors.push(`${s}: ${err.code || err.message}`); }
      }
      if (Date.now() - lastReport > 500) { lastReport = Date.now(); onProgress({ files: m.files, bytes: m.bytesTotal, current: s }); }
    }
  }

  for (const src of sources) {
    const label = safeName(src.label);
    await walk(src.path, path.join(target, label), prev ? path.join(prev.dir, label) : null);
  }
  m.finished = new Date().toISOString();
  m.errors = m.errors.slice(0, 200);
  await fsp.writeFile(path.join(target, 'fjordwatch-backup.json'), JSON.stringify(m, null, 2));
  // Keep the newest `keep` complete snapshots; remove unfinished leftovers too.
  const all = await listSnapshots(setDir);
  const complete = all.filter((s) => s.complete);
  for (const s of [...complete.slice(keep), ...all.filter((x) => !x.complete && x.id !== id)]) {
    try { await fsp.rm(s.dir, { recursive: true, force: true }); } catch {}
  }
  return { id, dir: target, ...m };
}

// Copies a snapshot (or one source inside it) to a new folder; never overwrites.
async function restoreTo(snapshotDir, label, destRoot) {
  const src = label ? path.join(snapshotDir, safeName(label)) : snapshotDir;
  const dest = path.join(destRoot, `Fjordwatch-restore-${path.basename(snapshotDir)}${label ? '-' + safeName(label) : ''}`);
  await fsp.cp(src, dest, { recursive: true, errorOnExist: true, force: false, filter: (s) => path.basename(s) !== 'fjordwatch-backup.json' });
  return dest;
}

// ---------- game save detection ----------

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const SKIP_DIRS = /^(microsoft|temp|packages|programs|google|mozilla|nvidia|amd|intel|steam|discord|spotify|code|npm|pip|electron|crashdumps|d3dscache|connecteddevicesplatform|comms|peerdistrepub|virtualstore|fontcache|wine|winetricks|fjordwatch)$/i;

async function dirBytes(dir, limit = 50000) {
  let total = 0, n = 0;
  const stack = [dir];
  while (stack.length && n < limit) {
    const d = stack.pop();
    let ents = [];
    try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) { try { total += (await fsp.stat(p)).size; n++; } catch {} }
    }
  }
  return total;
}

async function subdirs(dir) {
  try { return (await fsp.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => path.join(dir, e.name)); } catch { return []; }
}

// Find folders (max 2 levels deep) whose name matches the game's name.
async function matchUnder(roots, game) {
  const g = norm(game.name);
  const gdir = norm(path.basename(game.dir || ''));
  if (g.length < 4) return [];
  const hits = [];
  for (const r of roots) {
    for (const d1 of await subdirs(r)) {
      const n1 = norm(path.basename(d1));
      if (SKIP_DIRS.test(path.basename(d1))) continue;
      if (n1 && (n1 === g || n1 === gdir || (n1.length >= 5 && (g.startsWith(n1) || n1.startsWith(g))))) { hits.push(d1); continue; }
      for (const d2 of await subdirs(d1)) {
        const n2 = norm(path.basename(d2));
        if (n2 && (n2 === g || n2 === gdir || (n2.length >= 5 && (g.startsWith(n2) || n2.startsWith(g))))) hits.push(d2);
      }
    }
  }
  return hits;
}

// games: [{appid, name, dir, lib}] from games.steamLibrary(). steamUserdata: folders of Steam/userdata/<id>.
async function findSaves(games, { home = os.homedir(), env = process.env, steamRoots = [] } = {}) {
  const IS_WIN = process.platform === 'win32';
  const out = [];
  for (const game of games) {
    const paths = new Set();
    if (IS_WIN) {
      const roots = [
        path.join(home, 'Saved Games'), path.join(home, 'Documents', 'My Games'), path.join(home, 'Documents'),
        env.APPDATA || path.join(home, 'AppData', 'Roaming'), env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
        path.join(home, 'AppData', 'LocalLow'),
      ];
      for (const p of await matchUnder(roots, game)) paths.add(p);
    } else {
      // Proton prefix of this game: anything under the usual save roots belongs to it.
      const pfx = path.join(game.lib || '', 'steamapps', 'compatdata', String(game.appid || ''), 'pfx', 'drive_c', 'users', 'steamuser');
      for (const r of ['Saved Games', path.join('Documents', 'My Games'), path.join('AppData', 'Roaming'), path.join('AppData', 'Local'), path.join('AppData', 'LocalLow')]) {
        for (const d of await subdirs(path.join(pfx, r))) if (!SKIP_DIRS.test(path.basename(d))) paths.add(d);
      }
      // Native Linux games.
      for (const p of await matchUnder([path.join(home, '.local', 'share'), path.join(home, '.config'), path.join(home, '.config', 'unity3d')], game)) paths.add(p);
    }
    // Steam Cloud local copies.
    for (const root of steamRoots) {
      for (const u of await subdirs(path.join(root, 'userdata'))) {
        const p = path.join(u, String(game.appid), 'remote');
        try { if ((await fsp.stat(p)).isDirectory()) paths.add(p); } catch {}
      }
    }
    if (!paths.size) continue;
    const list = [...paths].filter((p, i, a) => !a.some((q, j) => j !== i && p.startsWith(q + path.sep)));
    let bytes = 0;
    for (const p of list) bytes += await dirBytes(p);
    out.push({ appid: game.appid, name: game.name, paths: list, bytes });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { runBackup, listSnapshots, restoreTo, findSaves, excluder, DEFAULT_EXCLUDE, stamp, safeName, dirBytes };
