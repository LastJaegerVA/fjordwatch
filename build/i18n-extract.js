// Collects every translatable English text in the app into src/locales/_keys.json,
// and reports what each language file is missing.
//   node build/i18n-extract.js           write _keys.json and report
//   node build/i18n-extract.js --check   exit 1 if a language is missing texts or breaks a placeholder
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const acorn = require('acorn');
const walk = require('acorn-walk');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'src');
const keys = new Map(); // text -> where
const add = (k, where) => { if (typeof k === 'string' && /[A-Za-z]/.test(k) && !keys.has(k)) keys.set(k, where); };

// Main process: L('English', ...) and L.t('English {0}', ...)
const mainFiles = [path.join(SRC, 'main.js'), ...fs.readdirSync(path.join(SRC, 'core')).filter((f) => f.endsWith('.js')).map((f) => path.join(SRC, 'core', f))];
for (const f of mainFiles) {
  const ast = acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true });
  walk.full(ast, (n) => {
    if (n.type !== 'CallExpression') return;
    const c = n.callee;
    const isL = (c.type === 'Identifier' && c.name === 'L') || (c.type === 'MemberExpression' && c.object.name === 'L' && c.property.name === 't');
    if (isL && n.arguments[0] && n.arguments[0].type === 'Literal') add(n.arguments[0].value, 'main:' + path.basename(f));
  });
}

// Window: t('...') calls, the Norwegian dictionary, and data-t / data-tp in the HTML.
const R = path.join(SRC, 'renderer');
for (const f of fs.readdirSync(R).filter((x) => x.endsWith('.js') && x !== 'i18n.js')) {
  const ast = acorn.parse(fs.readFileSync(path.join(R, f), 'utf8'), { ecmaVersion: 'latest', sourceType: 'script' });
  walk.full(ast, (n) => {
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 't' && n.arguments[0] && n.arguments[0].type === 'Literal') add(n.arguments[0].value, 'ui:' + f);
  });
}
const ctx = { document: { documentElement: {}, querySelectorAll: () => [] }, window: {} };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(R, 'i18n.js'), 'utf8') + ';this.__NB = NB;', ctx);
for (const k of Object.keys(ctx.__NB)) add(k, 'ui:nb');
const html = fs.readFileSync(path.join(R, 'index.html'), 'utf8');
for (const m of html.matchAll(/<([a-z0-9]+)[^>]*\sdata-t(?:=""|\s|>)[^>]*>([^<]*)</g)) add(m[2].trim().replace(/\s+/g, ' '), 'ui:html');
for (const m of html.matchAll(/data-tp="([^"]+)"/g)) add(m[1], 'ui:html');

const list = [...keys.keys()];
fs.mkdirSync(path.join(SRC, 'locales'), { recursive: true });
fs.writeFileSync(path.join(SRC, 'locales', '_keys.json'), JSON.stringify(list, null, 1));

// Placeholders that must survive translation: {name} in the window, {0} in the main process.
const ph = (s) => (String(s).match(/\{\{|\}\}|\{[A-Za-z0-9_]+\}/g) || []).filter((x) => x !== '{{' && x !== '}}').sort();
let bad = 0;
for (const f of fs.readdirSync(path.join(SRC, 'locales')).filter((x) => /^[a-z]{2}\.json$/.test(x))) {
  const d = JSON.parse(fs.readFileSync(path.join(SRC, 'locales', f), 'utf8'));
  const missing = list.filter((k) => !(k in d));
  // A translation may leave out an English-only placeholder (such as a plural "s"), but must not invent one.
  const broken = list.filter((k) => k in d && ph(d[k]).some((p) => !ph(k).includes(p)));
  console.log(`${f}: ${list.length - missing.length}/${list.length} translated${missing.length ? `, ${missing.length} missing` : ''}${broken.length ? `, ${broken.length} with unknown placeholders: ${broken.slice(0, 3).map((k) => JSON.stringify(d[k])).join(' | ')}` : ''}`);
  if (missing.length || broken.length) bad++;
}
console.log(`${list.length} texts in total.`);
if (process.argv.includes('--check') && bad) process.exit(1);
