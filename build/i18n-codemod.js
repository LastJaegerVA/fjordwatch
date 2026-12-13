// One-off codemod: turns L(`English ${x}`, `Norsk ${x}`) template calls in the
// main process into L.t('English {0}', 'Norsk {0}', [x]) so every text has a
// stable key that other languages can translate.
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');
const walk = require('acorn-walk');
const MagicString = require('magic-string');

const files = [path.join(__dirname, '..', 'src', 'main.js'), ...fs.readdirSync(path.join(__dirname, '..', 'src', 'core')).filter((f) => f.endsWith('.js')).map((f) => path.join(__dirname, '..', 'src', 'core', f))];
let changed = 0;
for (const file of files) {
  const src = fs.readFileSync(file, 'utf8');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true }); } catch (e) { console.error('skip', file, e.message); continue; }
  const calls = [];
  walk.full(ast, (n) => {
    if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'L' && n.arguments.length >= 1 && n.arguments.some((a) => a.type === 'TemplateLiteral' && a.expressions.length)) calls.push(n);
  });
  if (!calls.length) continue;
  calls.sort((a, b) => (a.end - a.start) - (b.end - b.start)); // inner first
  const ms = new MagicString(src);
  for (const c of calls) {
    const exprs = []; // source texts
    const build = (arg) => {
      if (!arg) return null;
      if (arg.type === 'Literal') return String(arg.value);
      if (arg.type !== 'TemplateLiteral') return null;
      let out = '';
      arg.quasis.forEach((q, i) => {
        out += q.value.cooked.replace(/\{/g, '{{').replace(/\}/g, '}}');
        if (i < arg.expressions.length) {
          const e = arg.expressions[i];
          const code = ms.slice(e.start, e.end);
          let idx = exprs.indexOf(code);
          if (idx < 0) { exprs.push(code); idx = exprs.length - 1; }
          out += '{' + idx + '}';
        }
      });
      return out;
    };
    const en = build(c.arguments[0]);
    const nb = build(c.arguments[1]);
    if (en == null) continue;
    const q = (s) => JSON.stringify(s);
    ms.overwrite(c.start, c.end, `L.t(${q(en)}, ${nb == null ? 'null' : q(nb)}, [${exprs.join(', ')}])`);
    changed++;
  }
  fs.writeFileSync(file, ms.toString());
}
console.log('converted', changed, 'template calls');
