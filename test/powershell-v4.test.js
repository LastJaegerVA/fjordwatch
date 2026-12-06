// Same structural PowerShell check as powershell.test.js, for the v0.4
// modules. The modules decide Windows vs Linux when loaded, so this file
// pretends to be Windows before requiring them (it runs in its own process).
const test = require('node:test');
const assert = require('node:assert');
Object.defineProperty(process, 'platform', { value: 'win32' });

const scripts = [];
const runPath = require.resolve('../src/core/run');
require.cache[runPath] = {
  id: runPath, filename: runPath, loaded: true,
  exports: {
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    exists: async () => true,
    ps: async (s) => { scripts.push(s); return { code: 0, stdout: '', stderr: '' }; },
    psJson: async (s) => { scripts.push(s); return []; },
    psElevated: async (s) => { scripts.push(s); return { code: 0, stdout: '', stderr: '' }; },
    pkexec: async () => ({ code: 0, stdout: '', stderr: '' }),
  },
};

const { check } = (() => {
  // Reuse the checker from the other test file without running its tests.
  const src = require('fs').readFileSync(require.resolve('./powershell.test.js'), 'utf8');
  const fnSrc = src.slice(src.indexOf('function check(src)'), src.indexOf("test('checker itself"));
  return { check: new Function(`${fnSrc}; return check;`)() };
})();

test('v0.4 Windows scripts are well-formed', async () => {
  const security = require('../src/core/security');
  const perf = require('../src/core/perf');
  const statesnap = require('../src/core/statesnap');
  const hardware = require('../src/core/hardware');
  await security.checks();
  await security.listeningPorts();
  await security.startupFindings([{ name: 'a', detail: '"C:\\Program Files\\O\'Brien\\a.exe" --x' }, { name: 'b', detail: 'C:\\Tools\\b.exe' }]);
  await perf.currentBoot();
  await perf.sample();
  await statesnap.collect();
  await hardware.peripherals(7);
  assert.ok(scripts.length >= 12, `captured ${scripts.length}`);
  const problems = scripts.map((s) => ({ s, e: check(s) })).filter((x) => x.e.length).map((x) => `${x.e.join('; ')}\n${x.s.slice(0, 200)}`);
  assert.deepEqual(problems, []);
  assert.ok(scripts.some((s) => s.includes("O''Brien")), 'apostrophes in paths are escaped');
});

test('Windows functions survive empty PowerShell output', async () => {
  const win = require('../src/core/windows');
  const ov = await win.getOverview();
  assert.ok(Array.isArray(ov.rows));
  const fw = await win.getFirmware();
  assert.ok(Array.isArray(fw.items));
  const sc = await win.setupChecks();
  assert.ok(sc.length >= 3);
  assert.equal(await win.getAmdDriverStatus(async () => ''), null);
});
