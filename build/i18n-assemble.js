// Builds src/locales/<code>.json from numbered translation files (N|text per line),
// matched against src/locales/_keys.json. Keeps leading/trailing spaces of the English text.
//   node build/i18n-assemble.js <code> <file>...
const fs = require('fs');
const path = require('path');
const [code, ...files] = process.argv.slice(2);
const keys = process.env.I18N_KEYS ? require(process.env.I18N_KEYS) : require('../src/locales/_keys.json');
const out = path.join(__dirname, '..', 'src', 'locales', code + '.json');
const d = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};
let n = 0;
for (const f of files) {
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^(\d+)\|(.*)$/);
    if (!m) continue;
    const key = keys[Number(m[1])];
    if (key == null) { console.error('no key', m[1]); continue; }
    let v = m[2].replace(/\\n/g, '\n').trim();
    const lead = key.match(/^\s*/)[0], trail = key.match(/\s*$/)[0];
    v = lead + v + trail;
    d[key] = v; n++;
  }
}
const ordered = {};
for (const k of keys) if (k in d) ordered[k] = d[k];
fs.writeFileSync(out, JSON.stringify(ordered, null, 1) + '\n');
console.log(code, '+' + n, Object.keys(ordered).length + '/' + keys.length);
