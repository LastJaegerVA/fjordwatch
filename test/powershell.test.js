// Captures every PowerShell script the Windows backend builds (with the
// process runner stubbed out) and checks it for structural mistakes:
// unbalanced brackets/quotes and JavaScript values leaking into the script.
// This is not a full PowerShell parser, but it catches the common breakage.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const scripts = [];
const runPath = require.resolve('../src/core/run');
require.cache[runPath] = {
  id: runPath, filename: runPath, loaded: true,
  exports: {
    run: async (cmd, args) => { if (cmd === 'powershell.exe') scripts.push({ how: 'run', script: args[args.length - 1] }); return { code: 0, stdout: '', stderr: '' }; },
    exists: async () => true,
    ps: async (s) => { scripts.push({ how: 'ps', script: s }); return { code: 0, stdout: 'OK', stderr: '' }; },
    psJson: async (s) => { scripts.push({ how: 'psJson', script: s }); return [{ GPUs: [], Disks: [], SysFreeGB: 1, SysUsedGB: 1, Board: 'X', Gpu: 'AMD Radeon', Adrenalin: '25.1.1' }]; },
    psElevated: async (s) => { scripts.push({ how: 'elevated', script: s }); return { code: 0, stdout: 'RP_OK|5\nHIDE_OK\nOK', stderr: '' }; },
    pkexec: async () => ({ code: 0, stdout: '', stderr: '' }),
  },
};
const win = require('../src/core/windows');

function check(src) {
  const errors = [];
  const stack = [];
  const pairs = { '(': ')', '{': '}', '[': ']' };
  let i = 0;
  const modes = ['code'];
  const mode = () => modes[modes.length - 1];
  while (i < src.length) {
    const c = src[i];
    const m = mode();
    if (m === 'sq') { if (c === "'" && src[i + 1] === "'") { i += 2; continue; } if (c === "'") modes.pop(); i++; continue; }
    if (m === 'dq') {
      if (c === '`') { i += 2; continue; }
      if (c === '"' && src[i + 1] === '"') { i += 2; continue; }
      if (c === '"') { modes.pop(); i++; continue; }
      if (c === '$' && src[i + 1] === '(') { modes.push('code'); stack.push({ ch: '(', at: i + 1, sub: true }); i += 2; continue; }
      i++; continue;
    }
    // code
    if (c === '#' ) { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '`') { i += 2; continue; }
    if (c === "'") { modes.push('sq'); i++; continue; }
    if (c === '"') { modes.push('dq'); i++; continue; }
    if (pairs[c]) { stack.push({ ch: c, at: i }); i++; continue; }
    if (c === ')' || c === '}' || c === ']') {
      const top = stack.pop();
      if (!top || pairs[top.ch] !== c) { errors.push(`unexpected '${c}' at ${i}: …${src.slice(Math.max(0, i - 40), i + 10)}…`); break; }
      if (top.sub) modes.pop();
      i++; continue;
    }
    i++;
  }
  if (modes.length > 1) errors.push(`unterminated ${mode()} string`);
  if (stack.length) errors.push(`unclosed '${stack[stack.length - 1].ch}' at ${stack[stack.length - 1].at}: …${src.slice(stack[stack.length - 1].at, stack[stack.length - 1].at + 50)}…`);
  for (const bad of ['undefined', '[object Object]', 'NaN']) if (src.includes(bad)) errors.push(`contains "${bad}"`);
  // \${env:...} is valid PowerShell; any other \${ is a JavaScript template leftover.
  if (/\$\{(?!env:)/.test(src)) errors.push('contains a JavaScript ${...} leftover');
  return errors;
}

test('checker itself catches mistakes', () => {
  assert.deepEqual(check(`$a = @{ x = 'it''s' }; "v $($a.x) ok"`), []);
  assert.ok(check('if ($x { 1 }').length);
  assert.ok(check("'open string").length);
  assert.ok(check('Get-Item undefined').length);
  assert.deepEqual(check('# comment with ( only\n$x = 1'), []);
  assert.deepEqual(check('Test-Path "${env:ProgramFiles(x86)}\\x"'), []);
  assert.ok(check('Get-Item ${name}').length);
});

test('every Windows PowerShell script is well-formed', async () => {
  const log = () => {};
  const calls = [
    () => win.getOverview(), () => win.listUpdates(), () => win.installUpdates(['wu:1234-abcd', 'winget:Mozilla.Firefox'], log),
    () => win.getUpdateHistory(30), () => win.getEvents(7), () => win.createRestorePoint("test: it's", log),
    () => win.listRestorePoints(), () => win.rollback('5', log), () => win.listStartup(),
    () => win.setStartup("HKCU|My App's Thing", false), () => win.setStartup('HKLM|Steam', true),
    () => win.getFirmware(), () => win.getAmdDriverStatus(async () => 'RN-RAD-WIN-25-11-1'),
    () => win.readMinidumps(log), () => win.getWakeBoots(14), () => win.readDiskWear(),
    () => win.setUpdateHidden('1234-abcd', true, log), () => win.listHiddenUpdates(), () => win.processPaths(),
    () => win.setupChecks(), () => win.setupInstall('restore', log), () => win.findCompanions(['Nightdock', 'Runfjord']),
    ...Object.entries(win.FIXES()).filter(([id]) => !['win.dns', 'win.memtest', 'win.windbg'].includes(id)).map(([, f]) => () => f.run()),
  ];
  for (const fn of calls) { try { await fn(); } catch { /* stubs return fake data; only the scripts matter */ } }
  assert.ok(scripts.length >= 25, `captured ${scripts.length} scripts`);
  const problems = [];
  for (const s of scripts) {
    const errs = check(s.script);
    if (errs.length) problems.push(`${s.how}: ${errs.join('; ')}\n---\n${s.script.slice(0, 300)}`);
  }
  assert.deepEqual(problems, []);
});

test('user-controlled names are quoted safely in startup scripts', async () => {
  scripts.length = 0;
  await win.setStartup("HKCU|Evil'; Remove-Item C:\\ -Recurse; '", false);
  const s = scripts[0].script;
  assert.match(s, /-Name 'Evil''; Remove-Item C:\\ -Recurse; '''/);
  assert.deepEqual(check(s), []);
});
