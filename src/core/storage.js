// Storage: space analyzer (largest folders/files), duplicate finder and
// Btrfs health. Deleting is always "move to trash" from the UI.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { run, exists, pkexec } = require('./run');
const { L } = require('./i18n');

const SKIP = new Set(['/proc', '/sys', '/dev', '/run', '/tmp/.X11-unix']);

// Walks a folder tree once and returns a size tree, `depth` levels deep,
// with only the biggest children kept per level.
async function analyze(root, { depth = 3, keep = 14, maxEntries = 2000000, onProgress = () => {}, signal } = {}) {
  let seen = 0;
  let lastReport = 0;
  const bigFiles = [];
  async function walk(dir, level) {
    if (signal && signal.aborted) throw new Error('cancelled');
    const node = { name: path.basename(dir) || dir, path: dir, size: 0, files: 0, children: [] };
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { node.denied = true; return node; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (SKIP.has(p) || e.isSymbolicLink()) continue;
      if (++seen > maxEntries) { node.truncated = true; break; }
      if (e.isDirectory()) {
        const c = await walk(p, level + 1);
        node.size += c.size; node.files += c.files;
        if (level < depth) node.children.push(c);
      } else if (e.isFile()) {
        let st;
        try { st = await fsp.lstat(p); } catch { continue; }
        // Count allocated space, so sparse files (VM disks) are not over-reported.
        const sz = st.blocks != null ? Math.min(st.size, st.blocks * 512) : st.size;
        node.size += sz; node.files++;
        if (level < depth) node.children.push({ name: e.name, path: p, size: sz, file: true });
        if (sz > 200 * 1048576) { bigFiles.push({ path: p, size: sz, mtime: st.mtimeMs }); }
      }
      if (Date.now() - lastReport > 400) { lastReport = Date.now(); onProgress({ seen, current: dir }); }
    }
    node.children.sort((a, b) => b.size - a.size);
    if (node.children.length > keep) {
      const rest = node.children.slice(keep);
      node.children = node.children.slice(0, keep);
      node.children.push({ name: L(`${rest.length} smaller items`, `${rest.length} mindre elementer`), size: rest.reduce((a, b) => a + b.size, 0), other: true });
    }
    return node;
  }
  const tree = await walk(root, 0);
  bigFiles.sort((a, b) => b.size - a.size);
  return { tree, bigFiles: bigFiles.slice(0, 25), scanned: seen };
}

// ---------- duplicates ----------

async function hashPart(file, start, len) {
  const fh = await fsp.open(file, 'r');
  try {
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    return crypto.createHash('sha1').update(buf.subarray(0, bytesRead)).digest('hex');
  } finally { await fh.close(); }
}

function hashFull(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}

// Finds identical files >= minBytes: size -> first+last 1 MB -> full hash.
async function duplicates(root, { minBytes = 50 * 1048576, onProgress = () => {}, signal } = {}) {
  const bySize = new Map();
  let n = 0;
  async function walk(dir) {
    if (signal && signal.aborted) throw new Error('cancelled');
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink() || SKIP.has(p)) continue;
      if (e.isDirectory()) { if (!/^(\.git|node_modules|\.cache|proc|sys)$/.test(e.name)) await walk(p); continue; }
      if (!e.isFile()) continue;
      let st;
      try { st = await fsp.stat(p); } catch { continue; }
      if (st.size < minBytes) continue;
      const k = `${st.size}`;
      if (!bySize.has(k)) bySize.set(k, []);
      bySize.get(k).push({ path: p, size: st.size, ino: `${st.dev}:${st.ino}`, mtime: st.mtimeMs });
      if (++n % 200 === 0) onProgress({ files: n, current: dir });
    }
  }
  await walk(root);
  const groups = [];
  for (const list0 of bySize.values()) {
    // Hard links to the same file are not duplicates.
    const list = list0.filter((f, i, a) => a.findIndex((x) => x.ino === f.ino) === i);
    if (list.length < 2) continue;
    const quick = new Map();
    for (const f of list) {
      try {
        const k = (await hashPart(f.path, 0, 1048576)) + (await hashPart(f.path, Math.max(0, f.size - 1048576), 1048576));
        if (!quick.has(k)) quick.set(k, []);
        quick.get(k).push(f);
      } catch {}
    }
    for (const q of quick.values()) {
      if (q.length < 2) continue;
      const full = new Map();
      for (const f of q) {
        if (signal && signal.aborted) throw new Error('cancelled');
        try { const h = await hashFull(f.path); if (!full.has(h)) full.set(h, []); full.get(h).push(f); } catch {}
      }
      for (const g of full.values()) if (g.length > 1) groups.push({ size: g[0].size, wasted: g[0].size * (g.length - 1), files: g.sort((a, b) => a.mtime - b.mtime).map((f) => ({ path: f.path, mtime: new Date(f.mtime).toISOString() })) });
    }
  }
  return groups.sort((a, b) => b.wasted - a.wasted);
}

// ---------- Btrfs ----------

function parseDeviceStats(text) {
  // "[/dev/nvme0n1p2].write_io_errs    0"
  const out = {};
  for (const m of text.matchAll(/\[([^\]]+)\]\.(\w+)\s+(\d+)/g)) {
    out[m[1]] = out[m[1]] || {};
    out[m[1]][m[2]] = Number(m[3]);
  }
  return out;
}

function parseScrubStatus(text) {
  const status = (text.match(/Status:\s+(\w+)/) || [])[1] || null;
  const started = (text.match(/Scrub started:\s+(.+)/) || [])[1] || null;
  const errs = text.match(/Error summary:\s+(.+)/);
  const noErr = /no errors found/i.test(text);
  return { status, started: started ? started.trim() : null, errors: noErr ? 0 : errs ? errs[1].trim() : null, never: /no stats available/i.test(text) };
}

async function btrfsStatus(mount = '/') {
  const fstype = (await run('findmnt', ['-n', '-o', 'FSTYPE', mount])).stdout.trim();
  if (fstype !== 'btrfs') return { btrfs: false, fstype };
  if (!(await exists('btrfs'))) return { btrfs: true, missingTool: true };
  // One password prompt for everything.
  const r = await pkexec('sh', ['-c', `btrfs device stats ${mount}; echo @@FW@@; btrfs scrub status ${mount}; echo @@FW@@; btrfs filesystem usage -T ${mount} 2>/dev/null | head -n 20`], { timeout: 60000 });
  if (r.code === 126 || r.code === 127) throw new Error(L('Permission was not granted.', 'Tillatelse ble ikke gitt.'));
  const [stats, scrub, usage] = r.stdout.split('@@FW@@');
  const dev = parseDeviceStats(stats || '');
  const errorCount = Object.values(dev).reduce((n, d) => n + Object.values(d).reduce((a, b) => a + b, 0), 0);
  return { btrfs: true, devices: dev, errorCount, scrub: parseScrubStatus(scrub || ''), usage: (usage || '').trim() };
}

async function startScrub(mount = '/') {
  return pkexec('btrfs', ['scrub', 'start', mount]);
}

module.exports = { analyze, duplicates, parseDeviceStats, parseScrubStatus, btrfsStatus, startScrub };
