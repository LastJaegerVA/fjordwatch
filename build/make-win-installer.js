// Builds the Windows installer: unpacked app (electron-builder "dir"), then
// NSIS with build/installer.nsi, then latest.yml for self-update.
// Works on Linux and Windows. Usage: node build/make-win-installer.js
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = require(path.join(root, 'package.json'));
const version = pkg.version;
const dist = path.join(root, 'dist');
const unpacked = path.join(dist, 'win-unpacked');

console.log('1/3 Packaging the app…');
execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['electron-builder', '--win', 'dir', '--x64', '--publish', 'never'], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(unpacked, 'LICENSE.txt'));

// makensis comes with electron-builder's NSIS download.
function findMakensis() {
  const cache = process.env.ELECTRON_BUILDER_CACHE || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache') : path.join(os.homedir(), '.cache', 'electron-builder'));
  const found = [];
  const walk = (d, depth) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && depth < 4) walk(p, depth + 1);
      else if (process.platform === 'win32' ? /^Bin$/i.test(path.basename(d)) && e.name === 'makensis.exe' : e.name === 'makensis' && path.basename(d) === (process.platform === 'darwin' ? 'mac' : 'linux')) found.push(p);
    }
  };
  walk(cache, 0);
  if (!found.length) throw new Error('makensis not found. Run "npx electron-builder --win nsis" once so electron-builder downloads NSIS.');
  return found.sort().pop();
}

function findPlugins() {
  const cache = process.env.ELECTRON_BUILDER_CACHE || (process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache') : path.join(os.homedir(), '.cache', 'electron-builder'));
  const res = fs.readdirSync(cache).filter((d) => d.startsWith('nsis-resources')).map((d) => path.join(cache, d));
  for (const r of res) for (const sub of fs.readdirSync(r)) { const p = path.join(r, sub, 'plugins', 'x86-unicode'); if (fs.existsSync(p)) return p; }
  throw new Error('NSIS plugins not found (nsis-resources).');
}

console.log('2/3 Building the installer…');
const makensis = findMakensis();
const nsisDir = path.dirname(makensis).replace(/[\\/](linux|mac|Bin)$/i, '');
const out = path.join(dist, `Fjordwatch-Setup-${version}.exe`);
const env = { ...process.env, NSISDIR: nsisDir, NSISCONFDIR: nsisDir };
execFileSync(makensis, [
  '-V2',
  `-X!addplugindir /x86-unicode "${findPlugins()}"`,
  `-DVERSION=${version}`, `-DSRC=${unpacked}`, `-DOUTFILE=${out}`,
  path.join(__dirname, 'installer.nsi'),
], { cwd: __dirname, stdio: 'inherit', env });

console.log('3/3 Writing latest.yml for self-update…');
const data = fs.readFileSync(out);
const sha512 = crypto.createHash('sha512').update(data).digest('base64');
const name = path.basename(out);
fs.writeFileSync(path.join(dist, 'latest.yml'), [
  `version: ${version}`, 'files:', `  - url: ${name}`, `    sha512: ${sha512}`, `    size: ${data.length}`,
  `path: ${name}`, `sha512: ${sha512}`, `releaseDate: '${new Date().toISOString()}'`, '',
].join('\n'));
console.log(`Done: ${out} (${Math.round(data.length / 1048576)} MB)`);
