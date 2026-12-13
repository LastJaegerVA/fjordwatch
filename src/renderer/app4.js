// v0.4 window logic: hardware, backup, performance, storage, network,
// security, other PCs, phone alerts, remote page, plugins, themes and the
// command palette. Uses h(), t(), call(), confirmBox(), info() from app.js.

const gb = (b) => (b >= 1e12 ? (b / 1e12).toFixed(2) + ' TB' : b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : b >= 1e6 ? Math.round(b / 1e6) + ' MB' : Math.round(b / 1e3) + ' KB');
const ago = (iso) => { if (!iso) return t('never'); const m = Math.round((Date.now() - Date.parse(iso)) / 60000); return m < 60 ? t('{n} min ago', { n: m }) : m < 1440 ? t('{n} h ago', { n: Math.round(m / 60) }) : t('{n} days ago', { n: Math.round(m / 1440) }); };
const stateCls = (ok) => (ok === true ? 'ok' : ok === false ? 'bad' : 'warnc');
const stateIcon = (ok) => (ok === true ? '✔' : ok === false ? '✖' : '•');
// Tabs reload every time they are opened, so numbers are never stale.
const onTab = (tab, fn) => document.querySelector(`nav [data-tab=${tab}]`).addEventListener('click', () => fn());

window.fw.onProgress((p) => {
  if (p.task === 'updates') { renderUpdateProgress(p); return; }
  const el = { space: '#sp-progress', dupes: '#dp-progress', backup: '#busy span', speed: '#nt-speed-result' }[p.task];
  if (!el) return;
  if (p.task === 'speed') { $(el).textContent = p.phase === 'upload' ? t('Testing upload…') : t('Testing download…'); return; }
  $(el).textContent = p.files != null ? t('{n} files…', { n: p.files.toLocaleString() }) : p.seen != null ? t('{n} items scanned…', { n: p.seen.toLocaleString() }) : '';
});

// ---------- hardware ----------
async function loadHardware() {
  try {
    const hw = await call(window.fw.hwNow, t('Reading sensors…'));
    $('#hw-warnings').replaceChildren(...hw.warnings.map((w) => h('div', { class: 'alert high' }, w)));
    $('#hw-badge').textContent = hw.warnings.length; $('#hw-badge').classList.toggle('hidden', !hw.warnings.length);
    $('#hw-fans').replaceChildren(...(hw.fans.length ? hw.fans.map((f) => h('div', { class: 'sensor' }, h('span', {}, f.name, f.pump ? h('span', { class: 'pill' }, t('pump')) : null, f.gpu ? h('span', { class: 'pill' }, 'GPU') : null), h('b', { class: f.rpm === 0 && !f.gpu ? 'warnc' : '' }, `${f.rpm} RPM`)))
      : [h('p', { class: 'muted' }, hw.source ? t('No fan sensors found. Some motherboards need an extra driver (e.g. nct6775 or asus-ec-sensors on Linux).') : t('Fan readings on Windows need LibreHardwareMonitor (see the setup checklist).'))]));
    const p = hw.power;
    $('#hw-power').replaceChildren(
      h('div', { class: 'sensor' }, h('span', {}, t('Graphics card')), h('b', {}, p.gpuW != null ? `${p.gpuW} W` : '–')),
      h('div', { class: 'sensor' }, h('span', {}, t('Processor')), h('b', {}, p.cpuW != null ? `${p.cpuW} W` : '–')),
      h('div', { class: 'sensor' }, h('span', {}, t('Highest this week (CPU + GPU)')), h('b', {}, p.peakW != null ? `${p.peakW} W` : '–')),
      p.note ? h('p', { class: 'small' }, p.note) : h('p', { class: 'muted small' }, hw.psuWatts ? '' : t('Enter your power supply wattage in Settings to compare.')),
      p.cpuNote ? h('p', { class: 'muted small' }, p.cpuNote) : null);
  } catch (e) { errorBox($('#hw-warnings'), e); }
  try {
    const pr = await call(window.fw.hwPeripherals, t('Checking devices…'));
    const rows = [
      ...pr.usb.map((d) => h('div', { class: 'item' }, h('div', { class: 'row' }, h('strong', { class: 'grow' }, d.name), h('span', { class: 'muted small' }, t('last {d}', { d: fmtTime(d.last) }))),
        h('div', { class: 'small ' + (d.errors ? 'bad' : 'warnc') }, t('{d} disconnects, {e} errors', { d: d.disconnects, e: d.errors })),
        h('div', { class: 'small muted' }, t('Try another USB port (preferably on the motherboard, not the front panel or a hub), and another cable. For USB audio devices, turn off USB power saving.')))),
      ...pr.devices.map((d) => h('div', { class: 'item row' }, h('strong', { class: 'grow' }, d.name), h('span', { class: 'bad small' }, d.problem))),
      ...pr.driverFailures.slice(0, 5).map((d) => h('div', { class: 'item small' }, h('span', { class: 'muted' }, fmtTime(d.time) + ' — '), d.text)),
    ];
    $('#hw-periph').replaceChildren(...(rows.length ? rows : [h('p', { class: 'ok' }, t('No device problems found.'))]));
  } catch (e) { errorBox($('#hw-periph'), e); }
  try {
    const r = await call(window.fw.hwRam);
    $('#hw-ram').replaceChildren(h('ol', { class: 'small' }, r.steps.map((s) => h('li', {}, s))),
      h('div', { class: 'actions' },
        r.installable ? h('button', { class: 'primary', onclick: async () => { const x = await call(window.fw.hwRamInstall, t('Installing…')); await info(t('Memory test'), x.code === 0 ? t('Installed. Add the boot menu entry as described, then restart.') : t('It did not finish. See Activity for details.')); loadHardware(); } }, t('Install memtest86+')) : null,
        r.installed ? h('span', { class: 'ok small' }, t('memtest86+ is installed.')) : null,
        settings.platform === 'windows' ? h('button', { class: 'ghost', onclick: () => runFix('win.memtest') }, t('Quick test (Windows)')) : null,
        h('button', { class: 'ghost', onclick: () => window.fw.openUrl(r.url) }, t('Read more'))));
  } catch {}
}
$('#hw-load').onclick = loadHardware;
onTab('hardware', loadHardware);

// ---------- backup ----------
let editingSet = null;
async function loadBackups() {
  try {
    const sets = await call(window.fw.backupSets);
    $('#bk-sets').replaceChildren(...(sets.length ? sets.map((s) => {
      const snaps = h('div', { class: 'snaps' });
      return h('div', { class: 'card' },
        h('div', { class: 'row' }, h('h2', { class: 'grow' }, s.name), h('span', { class: 'pill' }, t({ manual: 'manual', daily: 'daily', weekly: 'weekly' }[s.schedule] || 'manual')),
          h('button', { class: 'primary', onclick: async () => { try { await call(window.fw.backupRun, t('Backing up…'), s.id); loadBackups(); } catch (e) { await info(t('Backup failed'), e.message); } } }, t('Run now')),
          h('button', { class: 'ghost', onclick: () => editSet(s) }, t('Edit')),
          h('button', { class: 'ghost', onclick: async () => {
            const l = await call(window.fw.backupSnapshots, t('Reading versions…'), s.id);
            snaps.replaceChildren(...(l.length ? l.map((x) => h('div', { class: 'item row small' }, h('span', { class: 'grow' }, fmtTime(x.time) || x.id, x.manifest ? h('span', { class: 'muted' }, `  ·  ${x.manifest.files.toLocaleString()} ${t('files')} · ${gb(x.manifest.bytesTotal)} (${t('new')}: ${gb(x.manifest.bytesCopied)})`) : null),
              x.dir ? h('button', { class: 'ghost small-btn', onclick: () => window.fw.openPath(x.dir) }, t('Open')) : null,
              h('button', { class: 'ghost small-btn', onclick: async () => { try { await call(window.fw.backupRestore, t('Restoring…'), s.id, x.id); } catch (e) { await info(t('Restore failed'), e.message); } } }, t('Restore a copy…')))) : [h('p', { class: 'muted' }, t('No versions yet.'))]));
          } }, t('Versions'))),
        h('div', { class: 'small muted' }, s.sources.join(' · ') + '  →  ' + s.dest),
        h('div', { class: 'small' }, t('Last run: ') + ago(s.lastRun), s.lastResult ? h('span', { class: s.lastResult.errors ? 'warnc' : 'muted' }, `  ·  ${s.lastResult.files.toLocaleString()} ${t('files')}, ${gb(s.lastResult.bytesCopied)} ${t('copied')}${s.lastResult.errors ? ', ' + s.lastResult.errors + ' ' + t('errors') : ''}`) : null),
        snaps);
    }) : [h('p', { class: 'muted' }, t('No backups set up yet. Press “New backup”.'))]));
  } catch (e) { errorBox($('#bk-sets'), e); }
}
function editSet(s) {
  editingSet = s ? { ...s, sources: [...s.sources] } : { name: t('My files'), sources: [], dest: '', keep: 10, schedule: 'weekly' };
  $('#bk-name').value = editingSet.name; $('#bk-keep').value = editingSet.keep; $('#bk-schedule').value = editingSet.schedule;
  renderEdit(); $('#bk-edit').classList.remove('hidden'); $('#bk-edit').scrollIntoView();
}
function renderEdit() {
  $('#bk-sources').replaceChildren(...editingSet.sources.map((p, i) => h('div', { class: 'item row small' }, h('span', { class: 'grow' }, p), h('button', { class: 'ghost small-btn', onclick: () => { editingSet.sources.splice(i, 1); renderEdit(); } }, t('Remove')))));
  $('#bk-dest').textContent = editingSet.dest || t('not chosen');
}
$('#bk-new').onclick = () => editSet(null);
$('#bk-cancel').onclick = () => $('#bk-edit').classList.add('hidden');
$('#bk-add-src').onclick = async () => { const p = await call(window.fw.pickFolder, '', t('Folder to back up')); if (p) { editingSet.sources.push(p); renderEdit(); } };
$('#bk-pick-dest').onclick = async () => { const p = await call(window.fw.pickFolder, '', t('Backup destination')); if (p) { editingSet.dest = p; renderEdit(); } };
$('#bk-save').onclick = async () => {
  Object.assign(editingSet, { name: $('#bk-name').value, keep: Number($('#bk-keep').value), schedule: $('#bk-schedule').value });
  try { await call(window.fw.backupSaveSet, t('Saving…'), editingSet); $('#bk-edit').classList.add('hidden'); loadBackups(); } catch (e) { await info(t('Could not save'), e.message); }
};

async function loadSaves(force) {
  try {
    const l = await call(window.fw.savesList, t('Looking for game saves…'), !!force);
    const snaps = await call(window.fw.savesSnapshots).catch(() => []);
    $('#sv-list').replaceChildren(
      ...(l.length ? l.map((g) => h('div', { class: 'item' }, h('div', { class: 'row' }, h('strong', { class: 'grow' }, g.name), h('span', { class: 'muted small' }, gb(g.bytes))), h('div', { class: 'small muted ellipsis' }, g.paths.join(' · '))))
        : [h('p', { class: 'muted' }, t('No save folders found for your Steam games.'))]),
      h('p', { class: 'small muted' }, t('Last save backup: ') + (snaps[0] ? fmtTime(snaps[0].time) : t('never')), snaps[0] && snaps[0].dir ? h('button', { class: 'ghost small-btn', onclick: () => window.fw.openPath(snaps[0].dir) }, t('Open')) : null));
  } catch (e) { errorBox($('#sv-list'), e); }
}
$('#sv-find').onclick = () => loadSaves(true);
$('#sv-backup').onclick = async () => { try { const r = await call(window.fw.savesBackup, t('Backing up game saves…')); await info(t('Game saves'), t('Backed up saves for {n} game(s).', { n: r.games })); loadSaves(); } catch (e) { await info(t('Backup failed'), e.message); } };

async function loadStateList() {
  const l = await call(window.fw.stateList).catch(() => []);
  const opt = (x) => h('option', { value: x.id }, `${fmtTime(x.time) || x.id}${x.reason && x.reason !== 'daily' ? ' (' + t(x.reason) + ')' : ''}`);
  $('#st-from').replaceChildren(...l.map(opt)); $('#st-to').replaceChildren(...l.map(opt));
  if (l.length > 1) { $('#st-from').value = l[1].id; $('#st-to').value = l[0].id; }
  if (!l.length) $('#st-diff').replaceChildren(h('p', { class: 'muted' }, t('No snapshots yet. The first one is taken automatically a few minutes after start.')));
}
$('#st-snap').onclick = async () => { await call(window.fw.stateSnapshot, t('Taking snapshot…')); loadStateList(); };
$('#st-compare').onclick = async () => {
  try {
    const d = await call(window.fw.stateCompare, t('Comparing…'), $('#st-from').value, $('#st-to').value);
    $('#st-diff').replaceChildren(...(d.length ? d.map((x) => h('details', { class: 'item', open: true },
      h('summary', {}, h('strong', {}, x.label), h('span', { class: 'muted small' }, `  ${x.changed.length + x.added.length + x.removed.length} ${t('changes')}`)),
      h('ul', { class: 'small diff' },
        ...x.changed.slice(0, 60).map((c) => h('li', { class: 'chg' }, `${c.name}: ${c.from} → ${c.to}`)),
        ...x.added.slice(0, 60).map((a) => h('li', { class: 'add' }, '+ ' + a)),
        ...x.removed.slice(0, 60).map((r) => h('li', { class: 'rem' }, '− ' + r)))))
      : [h('p', { class: 'ok' }, t('Nothing changed between these two snapshots.'))]));
  } catch (e) { errorBox($('#st-diff'), e); }
};

function fmtCode(text) {
  return text.split(/(`[^`]+`)/).map((part) => (part.startsWith('`') ? h('code', {}, part.slice(1, -1)) : part));
}
async function loadGuide() {
  const g = await call(window.fw.guide).catch(() => []);
  $('#guide').replaceChildren(...g.map((s) => h('details', { class: 'item' }, h('summary', {}, h('strong', {}, s.title)), h('ol', { class: 'small' }, s.steps.map((x) => h('li', {}, ...fmtCode(x)))))));
}
$('#guide-save').onclick = async () => { const p = await call(window.fw.guideSave); if (p) await info(t('Guide saved'), p + '\n\n' + t('Send it to your phone (for example by e-mail or a chat app) so you have it when the PC will not start.')); };
onTab('backup', () => { loadBackups(); loadSaves(); loadStateList(); loadGuide(); });

// ---------- performance ----------
function sparkline(values, { w = 260, hgt = 40, color = '#4fb3d9' } = {}) {
  const c = h('canvas', { width: w, height: hgt, class: 'spark' });
  const ctx = c.getContext('2d');
  const v = values.filter((x) => x != null);
  if (v.length < 2) return c;
  const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
  ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
  values.forEach((x, i) => { if (x == null) return; const X = (i / (values.length - 1)) * (w - 4) + 2; const Y = hgt - 4 - ((x - lo) / span) * (hgt - 8); i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
  ctx.stroke();
  return c;
}
function trendLine(label, tr, unit) {
  if (!tr) return null;
  return h('div', { class: 'sensor' }, h('span', {}, label), h('b', { class: tr.drop ? 'bad' : '' }, `${Math.round(tr.last).toLocaleString()} ${unit}`, h('span', { class: 'muted small' }, `  (${tr.change > 0 ? '+' : ''}${tr.change} % ${t('vs usual')})`)));
}
function renderBench(b) {
  const block = (title, hist, lines, key) => h('div', { class: 'bench' }, h('strong', {}, title), hist.length ? sparkline(hist.map((x) => x[key])) : h('p', { class: 'muted small' }, t('Not run yet.')), ...lines.filter(Boolean),
    lines.some((l) => l && l.querySelector('.bad')) ? h('p', { class: 'bad small' }, t('More than 10 % slower than usual. Check the Timeline for what changed, and the temperatures under Hardware.')) : null,
    hist.length && !lines.filter(Boolean).length ? h('p', { class: 'muted small' }, t('Run it a few more times to see a trend.')) : null);
  $('#pf-bench').replaceChildren(h('div', { class: 'grid3' },
    block('CPU', b.cpu.history, [trendLine(t('Single core'), b.cpu.single, t('points')), trendLine(t('All cores'), b.cpu.multi, t('points'))], 'single'),
    block(t('Disk'), b.disk.history, [trendLine(t('Write speed'), b.disk.write, 'MB/s')], 'writeMBs'),
    block('GPU', b.gpu.history, [trendLine(t('Score'), b.gpu.score, t('points'))], 'score')));
}
async function loadPerformance() {
  try {
    const bi = await call(window.fw.perfBoot, t('Reading boot time…'));
    const cur = bi.current;
    $('#pf-boot').replaceChildren(
      cur ? h('div', {}, h('div', { class: 'big-num' }, `${cur.total} s`), h('div', { class: 'small muted' }, [cur.firmware != null ? `${t('firmware')} ${cur.firmware} s` : null, cur.loader != null ? `${t('boot loader')} ${cur.loader} s` : null, cur.kernel != null ? `${t('kernel')} ${cur.kernel} s` : null, cur.initrd != null ? `initrd ${cur.initrd} s` : null, cur.userspace != null ? `${t('services')} ${cur.userspace} s` : null].filter(Boolean).join(' · '))) : null,
      bi.history && bi.history.length > 1 ? h('div', {}, sparkline(bi.history.map((x) => x.total)), h('div', { class: 'small muted' }, t('Last {n} boots', { n: bi.history.length }))) : null,
      cur && cur.firmware > 15 ? h('p', { class: 'small' }, t('Most of the time is spent in the BIOS/UEFI. On AM5 boards, memory training after a BIOS change or with “Memory Context Restore” off can add 20+ seconds.')) : null,
      bi.note ? h('p', { class: 'muted small' }, bi.note) : null);
    $('#pf-slow').replaceChildren(...(bi.slow.length ? bi.slow.map((s) => h('div', { class: 'sensor' }, h('span', { class: 'ellipsis' }, s.name), h('b', {}, `${s.seconds} s`))) : [h('p', { class: 'muted' }, '–')]),
      bi.slow.some((s) => /wait-online/.test(s.name)) ? h('p', { class: 'small muted' }, t('NetworkManager-wait-online only delays services that need the network; it does not slow down reaching the desktop.')) : null);
  } catch (e) { errorBox($('#pf-boot'), e); }
  try {
    const r = await call(window.fw.perfResources);
    $('#pf-leaks').replaceChildren(...r.leaks.map((l) => h('div', { class: 'alert medium' }, h('strong', {}, t('Possible memory leak: {n}', { n: l.name })), h('div', { class: 'small' }, t('Grew from {a} MB to {b} MB in {h} hours (about {r} MB per hour). Restarting the app frees the memory; updating it may fix the leak.', { a: l.fromMB, b: l.toMB, h: l.hours, r: l.perHourMB })))));
    $('#pf-hogs').replaceChildren(r.samples < 3 ? h('p', { class: 'muted' }, t('Collecting data. Fjordwatch samples every 2 minutes; check back in an hour.')) : h('table', { class: 'tbl' },
      h('tr', {}, h('th', {}, t('Program')), h('th', {}, t('Average CPU')), h('th', {}, t('Peak CPU')), h('th', {}, t('Peak memory')), h('th', {}, t('Running'))),
      ...r.hogs.slice(0, 12).map((x) => h('tr', {}, h('td', {}, x.name), h('td', {}, `${x.avgCpu} %`), h('td', {}, `${x.maxCpu} %`), h('td', {}, `${x.maxRssMB.toLocaleString()} MB`), h('td', {}, `${x.presence} %`)))),
      h('p', { class: 'muted small' }, t('CPU % is of one core, so 100 % = one full core. Sampled every 2 minutes, paused during games.')));
  } catch (e) { errorBox($('#pf-hogs'), e); }
  try { renderBench(await call(window.fw.perfBenchHistory)); } catch {}
  loadFrames();
}
async function loadFrames() {
  try {
    const f = await call(window.fw.perfFrames);
    $('#pf-frames-help').textContent = settings.platform === 'windows'
      ? t('Reads PresentMon or CapFrameX CSV logs from the folder you choose.')
      : t('Reads MangoHud logs. In MangoHud, set output_folder and press Shift+F2 in a game to start/stop logging. Folders: ') + f.folders.join(', ');
    $('#pf-frames').replaceChildren(...(f.logs.length ? [h('table', { class: 'tbl' },
      h('tr', {}, h('th', {}, t('Game')), h('th', {}, t('When')), h('th', {}, t('Length')), h('th', {}, t('Avg FPS')), h('th', {}, '1 % low'), h('th', {}, '0.1 % low'), h('th', {}, t('Stutters/min'))),
      ...f.logs.map((l) => h('tr', {}, h('td', {}, l.game), h('td', {}, fmtTime(l.time)), h('td', {}, `${Math.round(l.seconds / 60)} min`), h('td', {}, l.avgFps), h('td', {}, l.low1), h('td', {}, l.low01), h('td', { class: l.stutterPerMin > 5 ? 'warnc' : '' }, l.stutterPerMin)))),
    ...(f.logs.some((l) => l.stutterPerMin > 5) ? [h('p', { class: 'small' }, t('Many stutters often come from shader compilation. Clearing and rebuilding the shader cache (Games tab), or letting Steam pre-cache shaders, usually helps.'))] : [])]
      : [h('p', { class: 'muted' }, t('No frame-time logs found yet.'))]));
  } catch (e) { errorBox($('#pf-frames'), e); }
}
$('#pf-load').onclick = loadPerformance;
document.querySelectorAll('[data-bench]').forEach((b) => b.addEventListener('click', async () => {
  try { renderBench(await call(window.fw.perfBench, t('Running benchmark…'), b.dataset.bench)); } catch (e) { await info(t('Benchmark failed'), e.message); }
}));
$('#pf-frames-folder').onclick = async () => { const p = await call(window.fw.pickFolder, '', t('Frame-time log folder')); if (p) { await call(window.fw.setSettings, '', { ...settings, frameLogFolder: p }); settings.frameLogFolder = p; loadFrames(); } };
onTab('performance', loadPerformance);

// ---------- storage ----------
let spaceRoot = null;
function renderTree(node, depth = 0) {
  const total = node.size || 1;
  return h('div', { class: 'tree' }, ...(node.children || []).map((c) => {
    const pct = Math.max(0.5, (c.size / total) * 100);
    const bar = h('div', { class: 'tbar' }, h('i')); bar.firstChild.style.width = pct + '%';
    const kids = c.children && c.children.length && depth < 2 ? renderTree(c, depth + 1) : null;
    const row = h('div', { class: 'trow' }, h('span', { class: 'tname' }, (c.file ? '📄 ' : c.other ? '… ' : '📁 ') + c.name), bar, h('b', {}, gb(c.size)),
      c.path && !c.other ? h('button', { class: 'ghost small-btn', onclick: () => window.fw.openPath(c.path) }, t('Open')) : null);
    return kids ? h('details', { class: 'tnode' }, h('summary', {}, row), kids) : row;
  }));
}
async function scanSpace() {
  $('#sp-tree').replaceChildren(h('p', { class: 'muted' }, t('Scanning… this can take a minute for a big drive.')));
  $('#sp-progress').textContent = '';
  try {
    const r = await call(window.fw.storageSpace, t('Scanning…'), spaceRoot);
    $('#sp-progress').textContent = t('{p}: {s} in {n} items', { p: r.tree.path || r.tree.name, s: gb(r.tree.size), n: r.scanned.toLocaleString() });
    $('#sp-tree').replaceChildren(renderTree(r.tree));
    $('#sp-big').replaceChildren(...(r.bigFiles.length ? [h('h3', {}, t('Largest files')), ...r.bigFiles.slice(0, 10).map((f) => h('div', { class: 'item row small' }, h('span', { class: 'grow ellipsis' }, f.path), h('b', {}, gb(f.size)), h('button', { class: 'ghost small-btn', onclick: () => trashFile(f.path, scanSpace) }, t('Move to trash'))))] : []));
  } catch (e) { errorBox($('#sp-tree'), e); }
}
async function trashFile(p, after) {
  if (!(await confirmBox(t('Move to trash?'), p + '\n\n' + t('You can restore it from the trash if you change your mind.'), { okText: t('Move to trash'), danger: true }))) return;
  try { await call(window.fw.trash, t('Working…'), p); if (after) after(); } catch (e) { await info(t('Could not move it'), e.message); }
}
$('#sp-scan').onclick = () => { spaceRoot = null; scanSpace(); };
$('#sp-pick').onclick = async () => { const p = await call(window.fw.pickFolder, '', t('Folder to scan')); if (p) { spaceRoot = p; scanSpace(); } };
async function scanDupes() {
  $('#dp-list').replaceChildren(h('p', { class: 'muted' }, t('Comparing files…')));
  try {
    const g = await call(window.fw.storageDupes, t('Finding duplicates…'), spaceRoot, Number($('#dp-min').value) || 50);
    const wasted = g.reduce((n, x) => n + x.wasted, 0);
    $('#dp-progress').textContent = g.length ? t('{n} groups, {s} could be freed', { n: g.length, s: gb(wasted) }) : '';
    $('#dp-list').replaceChildren(...(g.length ? g.slice(0, 50).map((x) => h('div', { class: 'item' }, h('div', { class: 'row' }, h('strong', { class: 'grow' }, t('{n} copies of {s}', { n: x.files.length, s: gb(x.size) }))),
      ...x.files.map((f, i) => h('div', { class: 'row small' }, h('span', { class: 'grow ellipsis' }, f.path), h('span', { class: 'muted' }, fmtTime(f.mtime)), i === 0 ? h('span', { class: 'pill' }, t('oldest')) : h('button', { class: 'ghost small-btn', onclick: () => trashFile(f.path, scanDupes) }, t('Move to trash'))))))
      : [h('p', { class: 'ok' }, t('No duplicates found.'))]));
  } catch (e) { errorBox($('#dp-list'), e); }
}
$('#dp-scan').onclick = scanDupes;
$('#bt-check').onclick = async () => {
  try {
    const b = await call(window.fw.storageBtrfs, t('Checking Btrfs…'));
    if (!b.btrfs) { $('#bt-status').replaceChildren(h('p', { class: 'muted' }, t('The system drive is not Btrfs ({f}).', { f: b.fstype || '?' }))); return; }
    if (b.missingTool) { $('#bt-status').replaceChildren(h('p', { class: 'muted' }, t('Install btrfs-progs to check Btrfs health.'))); return; }
    $('#bt-status').replaceChildren(
      h('div', { class: b.errorCount ? 'alert high' : 'ok' }, b.errorCount ? t('{n} device errors recorded. Back up your files and check the drive (Disk wear on the Overview).', { n: b.errorCount }) : t('No device errors recorded.')),
      h('div', { class: 'small' }, t('Last scrub: ') + (b.scrub.never ? t('never') : `${b.scrub.started || '?'} — ${b.scrub.status || ''}${b.scrub.errors === 0 ? ', ' + t('no errors') : b.scrub.errors ? ', ' + b.scrub.errors : ''}`)));
  } catch (e) { errorBox($('#bt-status'), e); }
};
$('#bt-scrub').onclick = async () => { if (await confirmBox(t('Start a Btrfs scrub?'), t('It reads every file on the drive in the background. The PC stays usable but disk-heavy work may be slower until it finishes.'))) { const r = await call(window.fw.storageScrub, t('Starting…')); await info('Btrfs', r.code === 0 ? t('Scrub started.') : t('It did not start. See Activity for details.')); } };

// ---------- network ----------
function drawNetChart(points) {
  const c = $('#nt-chart');
  const ctx = c.getContext('2d');
  const W = c.width = c.clientWidth * devicePixelRatio, H = c.height = 160 * devicePixelRatio;
  ctx.clearRect(0, 0, W, H);
  if (points.length < 2) return;
  const vals = points.map((p) => p.ms).filter((x) => x != null);
  const hi = Math.max(20, Math.min(300, Math.max(...vals, 1) * 1.2));
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const x = (tt) => ((tt - t0) / Math.max(1, t1 - t0)) * (W - 40 * devicePixelRatio) + 36 * devicePixelRatio;
  const y = (v) => H - 14 * devicePixelRatio - (Math.min(v, hi) / hi) * (H - 24 * devicePixelRatio);
  const css = getComputedStyle(document.documentElement);
  ctx.fillStyle = css.getPropertyValue('--muted'); ctx.font = `${10 * devicePixelRatio}px sans-serif`;
  ctx.fillText(Math.round(hi) + ' ms', 2, y(hi) + 10); ctx.fillText('0', 2, y(0));
  ctx.strokeStyle = css.getPropertyValue('--accent'); ctx.lineWidth = 1.5 * devicePixelRatio; ctx.beginPath();
  let pen = false;
  for (const p of points) { if (p.ms == null) { pen = false; ctx.fillStyle = '#e5636b'; ctx.fillRect(x(p.t) - 1, y(hi), 2 * devicePixelRatio, H); continue; } if (!pen) { ctx.moveTo(x(p.t), y(p.ms)); pen = true; } else ctx.lineTo(x(p.t), y(p.ms)); }
  ctx.stroke();
}
async function loadNetwork() {
  try {
    const r = await call(window.fw.netReport, t('Reading connection log…'), Number($('#nt-hours').value));
    $('#net-badge').textContent = r.outages.length; $('#net-badge').classList.toggle('hidden', !r.outages.length);
    $('#nt-stats').replaceChildren(h('div', { class: 'stats' },
      h('div', {}, h('b', {}, r.median != null ? `${r.median} ms` : '–'), h('span', {}, t('typical latency'))),
      h('div', {}, h('b', {}, r.p95 != null ? `${r.p95} ms` : '–'), h('span', {}, t('slowest 5 %'))),
      h('div', {}, h('b', { class: r.lossPct > 1 ? 'warnc' : '' }, `${r.lossPct} %`), h('span', {}, t('lost checks'))),
      h('div', {}, h('b', { class: r.outages.length ? 'bad' : 'ok' }, r.outages.length), h('span', {}, t('outages'))),
      h('div', {}, h('b', {}, r.spikes), h('span', {}, t('lag spikes')))));
    drawNetChart(r.chart);
    $('#nt-outages').replaceChildren(...(r.samples < 5 ? [h('p', { class: 'muted' }, t('Collecting data. Checks run every 30 seconds while Fjordwatch is open or in the tray.'))] : r.outages.map((o) => h('div', { class: 'item row small' }, h('span', { class: 'bad' }, '●'), h('span', { class: 'grow' }, `${fmtTime(o.start)} — ${t('{m} min without internet', { m: o.minutes })}${o.ongoing ? ' (' + t('now') + ')' : ''}`)))),
      r.outages.length ? h('p', { class: 'muted small' }, t('If outages line up with “Network adapter problems” on the Problems tab, the cause is the PC’s network driver; otherwise it is more likely the router or provider.')) : null);
    renderSpeedHistory(r.speed, r.plan);
  } catch (e) { errorBox($('#nt-stats'), e); }
}
function renderSpeedHistory(list, plan) {
  $('#nt-speed-hist').replaceChildren(...(list.length ? [h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, t('When')), h('th', {}, t('Down')), h('th', {}, t('Up')), h('th', {}, t('Latency'))),
    ...list.slice(-10).reverse().map((s) => h('tr', {}, h('td', {}, fmtTime(s.time)), h('td', { class: plan.down && s.downMbps < plan.down * 0.7 ? 'warnc' : '' }, `${s.downMbps} Mbit/s`), h('td', { class: plan.up && s.upMbps < plan.up * 0.7 ? 'warnc' : '' }, `${s.upMbps} Mbit/s`), h('td', {}, `${s.latencyMs} ms`))))] : []));
}
$('#nt-load').onclick = loadNetwork;
$('#nt-hours').onchange = loadNetwork;
$('#nt-speed').onclick = async () => {
  if (!(await confirmBox(t('Run a speed test?'), t('It uses about 140 MB of data and takes 10–30 seconds. Close downloads and streams first for an accurate result.')))) return;
  $('#nt-speed-result').textContent = t('Measuring latency…');
  try {
    const r = await call(window.fw.netSpeed, t('Testing speed…'));
    $('#nt-speed-result').replaceChildren(h('div', { class: 'stats' }, h('div', {}, h('b', {}, r.downMbps), h('span', {}, t('Mbit/s down'))), h('div', {}, h('b', {}, r.upMbps), h('span', {}, t('Mbit/s up'))), h('div', {}, h('b', {}, r.latencyMs), h('span', {}, 'ms'))),
      r.verdict ? h('p', { class: r.verdict.low ? 'warnc' : 'ok' }, t('{d} % of your plan down', { d: r.verdict.downPct }) + (r.verdict.upPct != null ? ', ' + t('{u} % up', { u: r.verdict.upPct }) : '') + '. ' + r.verdict.text) : h('p', { class: 'muted small' }, t('Enter your plan speed in Settings to compare.')));
    loadNetwork();
  } catch (e) { $('#nt-speed-result').replaceChildren(h('div', { class: 'alert high' }, t('Speed test failed: ') + e.message)); }
};
onTab('network', loadNetwork);

// ---------- security ----------
async function loadSecurity() {
  try {
    const s = await call(window.fw.security, t('Checking security…'));
    const bad = s.checks.filter((c) => c.ok === false).length + s.startup.filter((x) => x.suspicious).length;
    $('#sec-badge').textContent = bad; $('#sec-badge').classList.toggle('hidden', !bad);
    $('#sc-checks').replaceChildren(...s.checks.map((c) => h('div', { class: 'item row' }, h('span', { class: 'setup-state ' + stateCls(c.ok) }, stateIcon(c.ok)), h('div', { class: 'grow' }, h('strong', {}, c.label), h('div', { class: 'small muted' }, ...fmtCode(c.detail))))));
    const sus = s.startup.filter((x) => x.suspicious);
    $('#sc-startup').replaceChildren(...(sus.length ? sus.map((x) => h('div', { class: 'alert medium' }, h('strong', {}, x.name), h('div', { class: 'small ellipsis' }, x.detail), h('div', { class: 'small' }, x.reasons.join(' · ')), h('div', { class: 'small muted' }, t('If you do not recognise it, turn it off under Overview → Startup programs and scan the PC with your antivirus.')))) : [h('p', { class: 'ok' }, t('Nothing suspicious among {n} startup programs.', { n: s.startup.length }))]));
    const exposure = { all: t('All networks'), lan: t('One network'), local: t('This PC only') };
    $('#sc-ports').replaceChildren(s.ports.length ? h('table', { class: 'tbl' }, h('tr', {}, h('th', {}, t('Program')), h('th', {}, t('Port')), h('th', {}, t('Reachable from'))),
      ...s.ports.slice(0, 40).map((p) => h('tr', {}, h('td', {}, p.process || '?'), h('td', {}, `${p.port}/${p.proto.replace(/\d/, '')}`), h('td', { class: p.exposure === 'all' ? 'warnc' : 'muted' }, exposure[p.exposure])))) : h('p', { class: 'muted' }, t('Could not list network ports.')));
    const fl = (await call(window.fw.companions).catch(() => [])).find((a) => a.name === 'Fjordlock');
    $('#sc-pw-app').replaceChildren(fl ? h('button', { class: 'ghost', onclick: () => window.fw.launchCompanion('Fjordlock') }, t('Open Fjordlock')) : '');
  } catch (e) { errorBox($('#sc-checks'), e); }
}
$('#sc-load').onclick = loadSecurity;
onTab('security', loadSecurity);

// ---------- other PCs ----------
async function loadPcs() {
  try {
    const l = await call(window.fw.pcsList, t('Contacting other PCs…'));
    $('#pcs-list').replaceChildren(...(l.length ? l.map((pc) => h('div', { class: 'card' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, pc.name), pc.ok && pc.status.health ? h('span', { class: 'big-num small-num ' + (pc.status.health.score >= 75 ? 'ok' : pc.status.health.score >= 50 ? 'warnc' : 'bad') }, pc.status.health.score) : null,
        h('button', { class: 'ghost small-btn', onclick: async () => { await call(window.fw.pcsRemove, '', pc.id); loadPcs(); } }, t('Remove'))),
      pc.ok ? h('div', {},
        h('div', { class: 'small muted' }, `${pc.status.host} · Fjordwatch ${pc.status.version} · ${ago(pc.status.time)}${pc.status.game ? ' · 🎮 ' + pc.status.game : ''}`),
        h('ul', { class: 'small' }, ...(pc.status.problems.length ? pc.status.problems.map((p) => h('li', {}, h('span', { class: 'sev-txt-' + p.severity }, t(p.severity)), ' ', p.title, ` ×${p.count}`)) : [h('li', { class: 'ok' }, t('No problems'))])),
        pc.status.updates ? h('div', { class: 'small' }, t('{n} update(s) waiting', { n: pc.status.updates })) : null)
        : h('div', { class: 'alert medium small' }, t('Not reachable: ') + pc.error + '. ' + t('Is the other PC on, with its remote status page turned on?'))))
      : [h('p', { class: 'muted' }, t('No other PCs added yet.'))]));
  } catch (e) { errorBox($('#pcs-list'), e); }
}
$('#pcs-load').onclick = loadPcs;
$('#pcs-add').onclick = async () => {
  try { await call(window.fw.pcsAdd, t('Saving…'), { name: $('#pcs-name').value, url: $('#pcs-url').value }); $('#pcs-name').value = ''; $('#pcs-url').value = ''; loadPcs(); } catch (e) { await info(t('Could not add it'), e.message); }
};
onTab('pcs', loadPcs);

// ---------- settings extras: phone alerts, remote page, plugins, themes ----------
function applyTheme(th) { document.documentElement.dataset.theme = th || 'fjord'; }
async function loadRemoteInfo() {
  const r = await call(window.fw.remoteStatus).catch(() => ({ running: false, urls: [] }));
  $('#remote-info').replaceChildren(...(r.running ? [
    h('p', { class: 'ok small' }, t('On. Open this address on your phone (same Wi-Fi):')),
    ...r.urls.map((u) => h('div', { class: 'small mono' }, u)),
    ...((r.tailscale || []).length ? [h('p', { class: 'ok small' }, t('From anywhere, with Tailscale on the phone:')), ...r.tailscale.map((u) => h('div', { class: 'small mono' }, u))]
      : [h('p', { class: 'muted small' }, t('To see it away from home too: install Tailscale on this PC and on your phone and sign in to both with the same account. The address appears here.'))]),
    r.qr ? h('img', { src: r.qr, class: 'qr', alt: 'QR' }) : null,
    h('p', { class: 'muted small' }, t('On iPhone: open the address in Safari, tap Share → Add to Home Screen, and it opens like an app.')),
    h('p', { class: 'muted small' }, t('Anyone with this address can see the status page, so only share it with devices you trust. Make a new token to lock out old ones.')),
  ] : [h('p', { class: 'muted small' }, t('Off.'))]));
}
$('#remote-token').onclick = async () => { await call(window.fw.remoteNewToken); loadRemoteInfo(); };
$('#push-test').onclick = async () => {
  try { const r = await call(window.fw.pushTest, t('Sending…')); $('#push-status').textContent = r.failed.length ? t('Failed: ') + r.failed.join(', ') : t('Sent! Check your phone.'); } catch (e) { $('#push-status').textContent = e.message; }
};
$('#sv-dest-pick').onclick = async () => { const p = await call(window.fw.pickFolder, '', t('Game save backup folder')); if (p) { await call(window.fw.setSettings, '', { ...settings, saveBackupDest: p }); settings.saveBackupDest = p; $('#sv-dest').textContent = p; } };
async function loadPlugins() {
  const l = await call(window.fw.pluginsList).catch(() => []);
  $('#pl-list').replaceChildren(...(l.length ? l.map((p) => {
    const sw = h('input', { type: 'checkbox', class: 'switch', checked: p.enabled, disabled: !!p.errors.length });
    sw.addEventListener('change', async () => { await call(window.fw.pluginsToggle, '', p.file, sw.checked); loadPlugins(); });
    return h('label', { class: 'item row' }, sw, h('div', { class: 'grow' }, h('strong', {}, p.name), p.version ? h('span', { class: 'muted small' }, ' ' + p.version) : null, p.author ? h('span', { class: 'muted small' }, ' · ' + p.author) : null,
      h('div', { class: 'small muted' }, p.description || t('{i} known issues, {r} rules', { i: p.issues, r: p.rules })),
      p.errors.length ? h('div', { class: 'small bad' }, p.errors.slice(0, 3).join(' · ')) : null));
  }) : [h('p', { class: 'muted small' }, t('No rule packs installed.'))]));
}
$('#pl-import').onclick = async () => { try { const r = await call(window.fw.pluginsImport); if (r) loadPlugins(); } catch (e) { await info(t('Not a valid rule pack'), e.message); } };
$('#pl-example').onclick = async () => { await call(window.fw.pluginsExample); loadPlugins(); };
$('#pl-folder').onclick = () => window.fw.pluginsFolder();
onTab('settings', () => { loadRemoteInfo(); loadPlugins(); $('#sv-dest').textContent = settings.saveBackupDest || t('Fjordwatch data folder'); });
document.querySelector('#settings').addEventListener('submit', () => setTimeout(async () => { settings = await call(window.fw.getSettings); applyTheme(settings.theme); loadRemoteInfo(); }, 400));

// ---------- command palette and shortcuts ----------
function paletteCommands() {
  const tabs = [...document.querySelectorAll('nav button[data-tab]')].map((b) => ({ label: b.querySelector('span').textContent, hint: t('Open tab'), run: () => goto(b.dataset.tab) }));
  const act = (label, tab, sel) => ({ label, hint: t('Action'), run: () => { goto(tab); setTimeout(() => { const el = document.querySelector(sel); if (el) el.click(); }, 50); } });
  return [...tabs,
    act(t('Check for updates'), 'updates', '#upd-check'), act(t('Scan for problems'), 'problems', '#prob-scan'), act(t('Ask Claude'), 'problems', '#ai-ask'),
    act(t('Create restore point'), 'overview', '#btn-rp'), act(t('Run speed test'), 'network', '#nt-speed'), act(t('Find duplicates'), 'storage', '#dp-scan'),
    act(t('Scan home folder'), 'storage', '#sp-scan'), act(t('Back up game saves'), 'backup', '#sv-backup'), act(t('Check disks now'), 'overview', '#wear-check'),
    act(t('Test CPU'), 'performance', '[data-bench=cpu]'), act(t('Test GPU'), 'performance', '[data-bench=gpu]'), act(t('Start monitoring'), 'stress', '#stress-btn'),
    act(t('Clear selected'), 'games', '#shader-load'), act(t('Check security'), 'security', '#sc-load'), act(t('Export problem report'), 'report', '#rep-export'),
    act(t('Open checklist'), 'settings', '#setup-open'), act(t('Save for my phone'), 'backup', '#guide-save'),
  ];
}
let palSel = 0, palItems = [];
function renderPalette() {
  const q = $('#palette-input').value.toLowerCase().trim();
  palItems = paletteCommands().filter((c) => !q || c.label.toLowerCase().includes(q)).slice(0, 12);
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  $('#palette-list').replaceChildren(...palItems.map((c, i) => h('div', { class: 'pal-item' + (i === palSel ? ' sel' : ''), onclick: () => { closePalette(); c.run(); } }, h('span', { class: 'grow' }, c.label), h('span', { class: 'muted small' }, c.hint))));
}
function openPalette() { $('#palette').classList.remove('hidden'); $('#palette-input').value = ''; palSel = 0; renderPalette(); $('#palette-input').focus(); }
function closePalette() { $('#palette').classList.add('hidden'); }
$('#btn-palette').onclick = openPalette;
$('#palette-input').addEventListener('input', () => { palSel = 0; renderPalette(); });
$('#palette').addEventListener('click', (e) => { if (e.target.id === 'palette') closePalette(); });
document.addEventListener('keydown', (e) => {
  const open = !$('#palette').classList.contains('hidden');
  if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || (e.shiftKey && e.key.toLowerCase() === 'p'))) { e.preventDefault(); open ? closePalette() : openPalette(); return; }
  if (open) {
    if (e.key === 'Escape') closePalette();
    else if (e.key === 'ArrowDown') { palSel = Math.min(palItems.length - 1, palSel + 1); renderPalette(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { palSel = Math.max(0, palSel - 1); renderPalette(); e.preventDefault(); }
    else if (e.key === 'Enter' && palItems[palSel]) { const c = palItems[palSel]; closePalette(); c.run(); }
    return;
  }
  if (e.key === 'Escape') { ['#modal', '#setup'].forEach((m) => { const el = $(m); if (!el.classList.contains('hidden') && m === '#modal') $('#modal-cancel').click(); }); }
  if ((e.ctrlKey || e.metaKey) && /^[1-9]$/.test(e.key) && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) {
    const b = document.querySelectorAll('nav button[data-tab]')[Number(e.key) - 1];
    if (b) { e.preventDefault(); b.click(); }
  }
  if (e.key === 'F5') {
    e.preventDefault();
    const tab = document.querySelector('.tab.active');
    const btn = tab && tab.querySelector('header .ghost, header .primary');
    if (btn) btn.click();
  }
});

// theme on start
window.fw.getSettings().then((r) => { if (r.ok) applyTheme(r.data.theme); });


// =====================================================================
// v0.4.1: update progress, built-in stress test
// =====================================================================

function renderUpdateProgress(p) {
  const card = $('#upd-progress');
  if (p.phase === 'done') { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (p.label) $('#upd-prog-label').textContent = p.label;
  const pct = p.total ? Math.round((p.n / p.total) * 100) : null;
  $('#upd-prog-count').textContent = p.total ? `${p.n} / ${p.total}` : '';
  $('#upd-prog-bar').style.width = pct != null ? pct + '%' : '100%';
  $('#upd-prog-bar').classList.toggle('indeterminate', pct == null);
  $('#upd-prog-item').textContent = p.item || '';
}

// ---------- built-in stress test ----------

const SCENARIOS = () => [
  { id: 'quick', icon: '⚡', title: t('Quick check'), when: t('A fast look before a long gaming session, or when something feels off.'), stages: [{ cpu: 1, gpu: 1, minutes: 5 }] },
  { id: 'driver', icon: '🎮', title: t('New graphics driver'), when: t('After installing or updating the GPU driver.'), stages: [{ gpu: 1, minutes: 15 }] },
  { id: 'cooling', icon: '🌡', title: t('Cooling, fans or thermal paste'), when: t('After cleaning, changing fans, cooler or thermal paste. Temperatures only settle after about 10 minutes.'), stages: [{ cpu: 1, gpu: 1, minutes: 20 }] },
  { id: 'expo', icon: '🧠', title: t('After turning on EXPO / XMP'), when: t('Memory errors are often rare, so this needs time. For full certainty, also run MemTest86 overnight.'), stages: [{ ram: 1, minutes: 90 }] },
  { id: 'cpu', icon: '⚙', title: t('After PBO, Curve Optimizer or a CPU undervolt'), when: t('Heavy CPU load first, then the whole system. Also use the PC normally for a few days: some undervolt problems only show up at idle or light load.'), stages: [{ cpu: 1, minutes: 30 }, { cpu: 1, gpu: 1, minutes: 30 }] },
  { id: 'gpu', icon: '🖥', title: t('After a GPU overclock or undervolt'), when: t('Checks that the graphics card renders correctly and stays cool at full load.'), stages: [{ gpu: 1, minutes: 25 }] },
  { id: 'psu', icon: '🔌', title: t('Power supply check'), when: t('CPU and GPU at full power together — the highest power draw your PC can reach.'), stages: [{ cpu: 1, gpu: 1, minutes: 15 }] },
  { id: 'newpc', icon: '🆕', title: t('New PC or after changing parts'), when: t('The full check: the whole system for an hour, then the memory.'), stages: [{ cpu: 1, gpu: 1, minutes: 60 }, { ram: 1, minutes: 90 }] },
  { id: 'custom', icon: '✎', title: t('Custom'), when: t('Pick the parts and the length yourself.'), stages: [{ cpu: 1, minutes: 10 }] },
];

let chosen = null;
let testPoll = null;
const partsText = (st) => [st.cpu && 'CPU', st.ram && 'RAM', st.gpu && 'GPU'].filter(Boolean).join(' + ');
const mins = (m) => (m >= 60 ? t('{h} h {m} min', { h: Math.floor(m / 60), m: m % 60 }).replace(/ 0 min$/, '') : t('{m} min', { m }));
const clock = (sec) => `${Math.floor(sec / 3600) ? Math.floor(sec / 3600) + ':' : ''}${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;

async function loadStressTab() {
  try {
    const info = await call(window.fw.testInfo);
    $('#st-sys').textContent = `${info.threads} ${t('threads')} · ${info.ramGB} GB RAM (${info.availGB} GB ${t('free')})`;
    $('#st-threads').max = info.threads;
    if (!$('#st-threads').value) $('#st-threads').value = info.threads;
  } catch {}
  $('#st-scenarios').replaceChildren(...SCENARIOS().map((sc) => h('button', { class: 'scen', onclick: () => chooseScenario(sc) },
    h('span', { class: 'scen-icon' }, sc.icon), h('strong', {}, sc.title),
    h('span', { class: 'small muted' }, sc.stages.map((st) => `${partsText(st)} ${mins(st.minutes)}`).join(' → ')))));
  const st = await call(window.fw.testStatus).catch(() => null);
  if (st && st.running) showRunning(st);
}

function chooseScenario(sc) {
  chosen = JSON.parse(JSON.stringify(sc));
  $('#st-config').classList.remove('hidden');
  $('#st-result').replaceChildren();
  const multi = chosen.stages.length > 1;
  $('#st-scen-info').replaceChildren(h('h3', {}, sc.icon + ' ' + sc.title), h('p', { class: 'muted' }, sc.when),
    multi ? h('ol', {}, chosen.stages.map((st) => h('li', {}, `${partsText(st)} — ${mins(st.minutes)}`))) : null,
    h('p', {}, t('Total: {t}', { t: mins(chosen.stages.reduce((n, x) => n + x.minutes, 0)) })));
  const one = chosen.stages[0];
  for (const k of ['cpu', 'ram', 'gpu']) { $('#st-' + k).checked = !!one[k]; $('#st-' + k).disabled = multi; }
  $('#st-min').value = one.minutes; $('#st-min').disabled = multi;
  $('#st-rampct').value = one.ram && !one.cpu && !one.gpu ? 60 : 30;
  $('#st-config').scrollIntoView({ block: 'nearest' });
}

$('#st-cancel').onclick = () => { $('#st-config').classList.add('hidden'); chosen = null; };
$('#st-start').onclick = async () => {
  if (!chosen) return;
  if (chosen.stages.length === 1) chosen.stages = [{ cpu: $('#st-cpu').checked, ram: $('#st-ram').checked, gpu: $('#st-gpu').checked, minutes: Number($('#st-min').value) || 10 }];
  const total = chosen.stages.reduce((n, x) => n + x.minutes, 0);
  if (!(await confirmBox(t('Start the stress test?'), t('It runs for {t} and puts the PC under heavy load. Save your work and close games first. The test stops by itself if a part gets too hot, and you can stop it at any time.', { t: mins(total) })))) return;
  try {
    const st = await call(window.fw.testStart, t('Starting…'), {
      scenario: chosen.id, stages: chosen.stages,
      threads: Number($('#st-threads').value), ramPct: Number($('#st-rampct').value),
      gpu: { show: $('#st-show').checked, resolution: $('#st-res').value },
      limits: { cpuMax: Number($('#st-cpumax').value), gpuMax: Number($('#st-gpumax').value) },
    });
    showRunning(st);
  } catch (e) { await info(t('Could not start the test'), e.message); }
};
$('#st-stop').onclick = async () => { const st = await call(window.fw.testStop, t('Stopping…')); showResult(st); };

function showRunning(st) {
  $('#st-config').classList.add('hidden');
  $('#st-scenarios').classList.add('hidden');
  $('#st-run').classList.remove('hidden');
  $('#st-result').replaceChildren();
  $('#stress-dot').classList.remove('hidden');
  $('#stress-btn').disabled = true; // the built-in test owns the monitoring while it runs
  clearInterval(testPoll);
  const tick = async () => {
    try {
      const s = await call(window.fw.testStatus);
      if (!s.running) { clearInterval(testPoll); showResult(s); return; }
      const sc = SCENARIOS().find((x) => x.id === s.scenario);
      $('#st-run-title').textContent = `${sc ? sc.title : t('Stress test')} — ${partsText(s.current)}${s.stages.length > 1 ? ` (${t('stage {a} of {b}', { a: s.stage + 1, b: s.stages.length })})` : ''}`;
      $('#st-run-time').textContent = `${clock(s.elapsed)} / ${clock(s.total)}`;
      $('#st-run-bar').style.width = Math.min(100, (s.elapsed / s.total) * 100) + '%';
      const r = s.runner || {};
      const stat = (big, label, bad) => h('div', {}, h('b', { class: bad ? 'bad' : '' }, big), h('span', {}, label));
      $('#st-run-stats').replaceChildren(
        r.cpu ? stat(r.cpu.opsPerSec.toLocaleString(), t('CPU calculations/s')) : null,
        r.cpu ? stat(s.totals.cpuErrors, t('CPU errors'), s.totals.cpuErrors) : null,
        r.ram ? stat(r.ram.tooLittle ? '–' : `${(r.ram.allocated / 1073741824).toFixed(1)} GB`, r.ram.allocated || r.ram.failed || r.ram.passes || r.ram.verified ? t('RAM under test') : t('Reserving memory…')) : null,
        r.ram ? stat(r.ram.passes, t('RAM passes')) : null,
        r.ram ? stat(s.totals.ramErrors, t('RAM errors'), s.totals.ramErrors) : null,
        s.gpu ? stat(s.gpu.fps, 'GPU FPS') : null,
        s.gpu ? stat(s.totals.gpuErrors, t('GPU errors'), s.totals.gpuErrors) : null,
        s.gpuInfo && s.gpuInfo.error ? h('div', { class: 'bad small' }, s.gpuInfo.error) : null,
        r.ram && (r.ram.failed || r.ram.workerError) ? h('div', { class: 'bad small' }, t('The RAM part could not run: ') + (r.ram.failed || r.ram.workerError)) : null,
        r.ram && !r.ram.failed && r.ram.allocError ? h('div', { class: 'small muted' }, t('Windows only let the test reserve {a} of {b} GB, so that much is tested.', { a: (r.ram.allocated / 1073741824).toFixed(1), b: (r.ram.bytes / 1073741824).toFixed(1) })) : null);
      renderStress(await call(window.fw.stressStatus));
    } catch {}
  };
  tick();
  testPoll = setInterval(tick, 2000);
}

function showResult(s) {
  clearInterval(testPoll);
  $('#st-run').classList.add('hidden');
  $('#st-scenarios').classList.remove('hidden');
  $('#stress-dot').classList.add('hidden');
  $('#stress-btn').disabled = false;
  const r = s.result;
  if (!r) return;
  const advice = [];
  if (r.cpuErrors) advice.push(t('The CPU made calculation errors, so it is not stable. Reduce Curve Optimizer / PBO settings (or load BIOS defaults) and test again.'));
  if (r.ramErrors) advice.push(t('Memory errors were found. EXPO/XMP is probably not stable: try a lower speed or EXPO off, and confirm with MemTest86.'));
  if (r.gpuErrors) advice.push(t('The graphics card rendered wrong results. Remove any GPU overclock or undervolt and check its temperatures.'));
  if (r.reason === 'fan') advice.push(t('The graphics card fans read 0 RPM while it was working hard ({w} W, {v} °C), so the test stopped to protect it. Look at the card: something (a cable or a GPU support bracket) may be touching the fans, or a fan has failed.', { w: r.detail.watts, v: r.detail.temp }));
  if (r.reason === 'heat') advice.push(t('{n} reached {v} °C, so the test stopped. Check fans, dust filters, the cooler mount and the fan curve.', { n: r.detail.name, v: r.detail.value }));
  if (r.systemErrors.length) advice.push(t('Windows/Linux logged errors during the test — see the list below and the Problems tab.'));
  if (r.reason === 'gpu-error') advice.push(t('The GPU test could not run: ') + (r.detail && r.detail.message));
  if (r.reason === 'incomplete') {
    if (r.detail && r.detail.gpu) advice.push(t('The GPU part could not run, so the graphics card was not tested: ') + r.detail.gpu);
    if (r.detail && r.detail.ram === 'too-little') advice.push(t('There was not enough free memory for the RAM part. Close some programs and try again.'));
    else if (r.detail && r.detail.ram) advice.push(t('The RAM part could not run: ') + r.detail.ram + ' ' + t('Close other programs and try again. If it keeps failing, test the memory with MemTest86 instead.'));
  }
  const passed = r.passed;
  const stopped = r.reason === 'stopped' || r.reason === 'closed';
  const incomplete = (r.reason === 'incomplete' || r.reason === 'gpu-error') && !r.cpuErrors && !r.ramErrors && !r.gpuErrors;

  $('#st-result').replaceChildren(h('div', { class: 'alert ' + (passed ? 'ok-bg' : stopped || incomplete ? 'medium' : 'high') },
    h('h3', {}, passed ? t('✔ Passed — no errors in {m} min', { m: r.minutes }) : stopped ? t('Stopped after {m} min', { m: r.minutes }) : incomplete ? t('Incomplete — not every part could be tested') : t('✖ Problems found')),
    passed ? h('p', {}, t('Your PC handled this test without calculation errors or system errors. It is stable for this kind of load.')) : null,
    stopped && !advice.length ? h('p', {}, t('The test was stopped early, so the result is incomplete. No errors were found up to that point.')) : null,
    advice.length ? h('ul', {}, advice.map((a) => h('li', {}, a))) : null,
    r.systemErrors.length ? h('ul', { class: 'small' }, r.systemErrors.map((e) => h('li', {}, `${e.title} ×${e.count}`))) : null,
    h('p', { class: 'small muted' }, `CPU ${r.cpuErrors} · RAM ${r.ramErrors} · GPU ${r.gpuErrors} ${t('calculation errors')}`)));
  renderStress({ running: false, start: Date.now() - r.minutes * 60000, seconds: r.minutes * 60, current: [], max: r.max || [], history: [], errors: [] });
}

onTab('stress', loadStressTab);
document.querySelector('nav [data-tab=overview]').addEventListener('click', () => loadOverview());
document.querySelector('nav [data-tab=games]').addEventListener('click', () => loadGames());
