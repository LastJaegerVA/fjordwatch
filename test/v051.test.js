const test = require('node:test');
const assert = require('node:assert');
const win = require('../src/core/windows');

const OUT7 = 'Usn Journal verification completed.\nWindows has found problems that must be fixed offline.\nPlease run "chkdsk /spotfix" to fix the issues.\n         0 KB in bad sectors.';

test('chkdsk /scan results are explained, and offline problems lead to spotfix', () => {
  const f = win.FIXES()['win.chkdsk'];
  for (const code of [6, 7]) {
    const ex = f.explain(code, OUT7);
    assert.strictEqual(ex.ok, true);
    assert.strictEqual(ex.next, 'win.spotfix');
  }
  assert.strictEqual(f.explain(0, 'Windows has scanned the file system and found no problems.').ok, true);
  assert.strictEqual(f.explain(3, '').ok, false);
  assert.ok(win.FIXES()['win.spotfix']);
  assert.ok(win.FIXES()['win.spotfix'].explain(0, 'Would you like to schedule this volume to be checked the next time the system restarts? (Y/N) Y\nThis volume will be checked the next time the system restarts.').restart);
});

test('winget error codes are explained', () => {
  const win = require('../src/core/windows');
  const a = win.wingetError(2316632112);
  assert.strictEqual(a.hex, '0x8A150030'); assert.ok(a.reason); assert.ok(a.skip);
  assert.strictEqual(win.wingetError(2316632107).hex, '0x8A15002B');
  assert.strictEqual(win.wingetError(2316632340).hex, '0x8A150114');
  assert.strictEqual(win.wingetError(-1978335184).hex, '0x8A150030'); // signed form
  assert.strictEqual(win.wingetError(1).reason, null);
});
