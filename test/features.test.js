const test = require('node:test');
const assert = require('node:assert');
const { parsePacmanLog, parseRss, parseDesktop } = require('../src/core/linux');
const { parseMinidumpHeader } = require('../src/core/minidump');
const { buildTimeline, healthScore, weeklyReport, problemReport } = require('../src/core/insights');
const i18n = require('../src/core/i18n');

test('pacman.log history and last full upgrade', () => {
  const log = `[2026-11-30T12:00:00+0100] [PACMAN] starting full system upgrade
[2026-11-30T12:00:05+0100] [ALPM] upgraded mesa (1:25.2.6-1 -> 1:25.3.0-1)
[2026-11-30T12:00:06+0100] [ALPM] upgraded htop (3.3-1 -> 3.4-1)
[2026-11-30T12:00:07+0100] [ALPM] installed linux-cachyos-lts (6.12.60-1)
[2026-11-30T12:00:08+0100] [ALPM] transaction completed`;
  const { entries, lastFullUpgrade } = parsePacmanLog(log, 0);
  assert.equal(entries.length, 3);
  assert.equal(lastFullUpgrade, '2026-11-30T11:00:00.000Z');
  assert.ok(entries.find((e) => e.pkg === 'mesa').important);
  assert.ok(!entries.find((e) => e.pkg === 'htop').important);
  assert.ok(entries.find((e) => e.pkg === 'linux-cachyos-lts').important);
});

test('Arch news RSS', () => {
  const xml = `<rss><channel><item><title>Manual intervention for foo &amp; bar</title><link>https://archlinux.org/news/foo/</link><pubDate>Mon, 01 Dec 2026 10:00:00 +0000</pubDate></item>
<item><title><![CDATA[Older item]]></title><link>https://archlinux.org/news/old/</link><pubDate>Tue, 01 Jul 2025 10:00:00 +0000</pubDate></item></channel></rss>`;
  const items = parseRss(xml);
  assert.equal(items.length, 2);
  assert.equal(items[0].title, 'Manual intervention for foo & bar');
  assert.equal(items[1].title, 'Older item');
  assert.equal(items[0].time, '2026-12-01T10:00:00.000Z');
});

test('autostart .desktop parsing', () => {
  const d = parseDesktop('[Desktop Entry]\nName=Discord\nExec=discord\nHidden=true\n[Desktop Action x]\nName=Other');
  assert.equal(d.Name, 'Discord');
  assert.equal(d.Hidden, 'true');
});

test('minidump header (64-bit)', () => {
  const b = Buffer.alloc(0x100);
  b.write('PAGEDU64', 0, 'ascii');
  b.writeUInt32LE(0x116, 0x38);
  b.writeBigUInt64LE(0xffffc0012345n, 0x40);
  const r = parseMinidumpHeader(b);
  assert.equal(r.codeHex, '0x00000116');
  assert.equal(r.name, 'VIDEO_TDR_FAILURE');
  assert.equal(r.params[0], '0xFFFFC0012345');
  assert.equal(parseMinidumpHeader(Buffer.from('MDMP' + 'x'.repeat(200))), null);
});

test('timeline links crashes to earlier changes', () => {
  const tl = buildTimeline({
    crashes: [
      { time: '2026-12-01T20:00:00Z', severity: 'high', title: 'GPU hung', key: 'gpuhang' },
      { time: '2026-12-01T21:00:00Z', severity: 'high', title: 'GPU hung', key: 'gpuhang' },
    ],
    changes: [
      { time: '2026-12-01T10:00:00Z', kind: 'driver', title: 'upgraded mesa' },
      { time: '2026-11-20T10:00:00Z', kind: 'update', title: 'too old to matter' },
    ],
    actions: [],
  });
  assert.equal(tl.suspects.length, 1);
  assert.equal(tl.suspects[0].changes.length, 1);
  assert.equal(tl.suspects[0].changes[0].title, 'upgraded mesa');
  const day = tl.days.find((d) => d.day === '2026-12-01');
  assert.equal(day.items.find((i) => i.type === 'crash').count, 2);
});

test('health score and Norwegian text', () => {
  i18n.setLang('en');
  const good = healthScore({ overview: { warnings: [], freePct: 0.5 }, problems: [], updates: { groups: [] } });
  assert.equal(good.score, 100);
  const bad = healthScore({ overview: { warnings: ['x'], freePct: 0.05 }, problems: [{ severity: 'high' }, { severity: 'medium' }], updates: { groups: [{ items: [1, 2, 3] }] } });
  assert.ok(bad.score < 75);
  i18n.setLang('nb');
  assert.equal(healthScore({ overview: { warnings: [], freePct: 0.5 }, problems: [], updates: null }).label, 'Utmerket');
  i18n.setLang('en');
});

test('weekly report and export', () => {
  const now = new Date().toISOString();
  const r = weeklyReport({
    problems: [{ title: 'Steam crashed', count: 2, severity: 'medium' }, { title: 'noise', count: 9, severity: 'info', noise: true }],
    history: [{ time: now, title: 'upgraded mesa', ok: true }],
    actions: [{ time: now, type: 'fix', title: 'Clean temp', ok: true }],
  });
  assert.deepEqual(r.installed, ['upgraded mesa']);
  assert.equal(r.crashes.length, 1);
  assert.match(r.summary, /1 update/);
  const md = problemReport({
    appVersion: '0.2.0',
    overview: { rows: [['System', 'CachyOS']], gpus: [], disks: [], warnings: [] },
    problems: [{ rule: 'lx.gpuhang', severity: 'high', title: 'GPU hung', count: 1, first: now, last: now, explanation: 'x', sample: 'amdgpu ring timeout' }],
    history: [],
  });
  assert.match(md, /# Fjordwatch problem report/);
  assert.match(md, /\[HIGH\] GPU hung/);
});
