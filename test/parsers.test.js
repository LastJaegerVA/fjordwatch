const test = require('node:test');
const assert = require('node:assert');
const { parseWingetTable } = require('../src/core/windows');
const { parseArrowUpdates, parseJournal, parseCoredumps } = require('../src/core/linux');
const { analyze } = require('../src/core/rules');

test('winget table (English)', () => {
  const out = `   - \\ |
Name                         Id                       Version       Available     Source
------------------------------------------------------------------------------------------
Mozilla Firefox (x64 en-US)  Mozilla.Firefox          132.0.1       133.0         winget
Discord                      Discord.Discord          1.0.9170      1.0.9175      winget
7-Zip 24.08 (x64)            7zip.7zip                24.08         24.09         winget
3 upgrades available.
`;
  const rows = parseWingetTable(out);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { name: 'Mozilla Firefox (x64 en-US)', id: 'Mozilla.Firefox', version: '132.0.1', available: '133.0', source: 'winget' });
  assert.equal(rows[2].id, '7zip.7zip');
});

test('winget table (Norwegian headers)', () => {
  const out = `Navn     ID                   Versjon  Tilgjengelig Kilde
-----------------------------------------------------------
Steam    Valve.Steam          2.10.91  2.10.92      winget

1 oppgraderinger tilgjengelig.`;
  const rows = parseWingetTable(out);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, 'Valve.Steam');
  assert.equal(rows[0].available, '2.10.92');
});

test('winget with no updates', () => {
  assert.deepEqual(parseWingetTable('No installed package found matching input criteria.'), []);
});

test('checkupdates output', () => {
  const r = parseArrowUpdates('mesa 1:25.2.1-1 -> 1:25.2.2-1\nlinux-cachyos 6.17.1-1 -> 6.17.2-1\n', 'system', 'pacman');
  assert.equal(r.length, 2);
  assert.equal(r[0].key, 'pacman:mesa');
  assert.equal(r[1].detail, '6.17.1-1 → 6.17.2-1');
});

test('journal + coredump parsing and rules', () => {
  const j = [
    { __REALTIME_TIMESTAMP: '1764700000000000', PRIORITY: '3', SYSLOG_IDENTIFIER: 'kernel', _TRANSPORT: 'kernel', MESSAGE: 'amdgpu 0000:03:00.0: amdgpu: ring gfx_0.0.0 timeout, signaled seq=1, emitted seq=2' },
    { __REALTIME_TIMESTAMP: '1764700100000000', PRIORITY: '3', SYSLOG_IDENTIFIER: 'kernel', _TRANSPORT: 'kernel', MESSAGE: 'ACPI BIOS Error (bug): Could not resolve symbol [\\_SB.PCI0], AE_NOT_FOUND' },
    { __REALTIME_TIMESTAMP: '1764700200000000', PRIORITY: '3', SYSLOG_IDENTIFIER: 'systemd', _SYSTEMD_UNIT: 'init.scope', UNIT: 'foo.service', MESSAGE: 'foo.service: Failed with result \'exit-code\'.' },
  ].map((x) => JSON.stringify(x)).join('\n');
  const ev = parseJournal(j);
  ev.push(...parseCoredumps(JSON.stringify([{ time: 1764700300000000, pid: 42, uid: 1000, sig: 11, exe: '/usr/bin/firefox' }])));
  const p = analyze(ev, 'linux');
  const byRule = Object.fromEntries(p.map((x) => [x.rule, x]));
  assert.ok(byRule['lx.gpuhang']);
  assert.equal(byRule['noise'].noise, true);
  assert.equal(byRule['lx.unit'].fixes[0].arg, 'foo.service');
  assert.match(byRule['lx.coredump'].title, /firefox crashed/);
  assert.equal(p[0].severity, 'high');
});

test('windows rules use event data, not message language', () => {
  const ev = [
    { time: '2026-12-01T10:00:00Z', source: 'Microsoft-Windows-WER-SystemErrorReporting', id: 1001, level: 2, props: ['0x00000116 (0xffff, 0x1)'], message: 'Datamaskinen ble startet på nytt etter en feilsjekk.' },
    { time: '2026-12-01T10:05:00Z', source: 'Application Error', id: 1000, level: 2, props: ['Cyberpunk2077.exe', '2.1', '0', 'amdxx64.dll'], message: 'x' },
    { time: '2026-12-01T10:06:00Z', source: 'Application Error', id: 1000, level: 2, props: ['Cyberpunk2077.exe', '2.1', '0', 'amdxx64.dll'], message: 'y' },
    { time: '2026-12-01T10:07:00Z', source: 'Microsoft-Windows-DistributedCOM', id: 10016, level: 2, props: [], message: 'z' },
    { time: '2026-12-01T10:08:00Z', source: 'Microsoft-Windows-Kernel-Power', id: 41, level: 1, props: ['0'], message: 'k' },
  ];
  const p = analyze(ev, 'windows');
  const bsod = p.find((x) => x.rule === 'win.bsod');
  assert.match(bsod.title, /VIDEO_TDR_FAILURE/);
  const app = p.find((x) => x.rule === 'win.appcrash');
  assert.equal(app.count, 2);
  assert.match(app.explanation, /graphics driver/);
  assert.ok(p.find((x) => x.rule === 'noise').noise);
  assert.equal(p.find((x) => x.rule === 'win.kp41').severity, 'high');
});
