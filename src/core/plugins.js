// Rule packs ("plugins"): JSON files with extra known issues and log rules.
// They are data only. A plugin can never run code or commands.
const fs = require('fs');
const path = require('path');
const { L } = require('./i18n');

const MAX_BYTES = 512 * 1024;
const ID = /^[a-z0-9][a-z0-9._-]{1,63}$/i;

function validate(obj) {
  const errs = [];
  if (!obj || typeof obj !== 'object') return [L('Not a JSON object.', 'Ikke et JSON-objekt.')];
  if (!obj.name || typeof obj.name !== 'string') errs.push(L('Missing "name".', 'Mangler «name».'));
  const issues = obj.knownIssues || [];
  const rules = obj.rules || [];
  if (!Array.isArray(issues) || !Array.isArray(rules)) errs.push(L('"knownIssues" and "rules" must be lists.', '«knownIssues» og «rules» må være lister.'));
  if (!issues.length && !rules.length) errs.push(L('The plugin has no known issues or rules.', 'Utvidelsen har ingen kjente problemer eller regler.'));
  for (const x of [...issues, ...rules]) {
    if (!x || !ID.test(String(x.id || ''))) { errs.push(L.t("Invalid id: {0}", "Ugyldig id: {0}", [x && x.id])); continue; }
    if (!x.title) errs.push(L.t("{0}: missing title", "{0}: mangler tittel", [x.id]));
    if (!x.match || typeof x.match !== 'object') errs.push(L.t("{0}: missing match", "{0}: mangler match", [x.id]));
    for (const k of ['message', 'rule', 'prop0']) {
      if (x.match && x.match[k]) { try { new RegExp(x.match[k]); } catch { errs.push(L.t("{0}: invalid regular expression in {1}", "{0}: ugyldig regulært uttrykk i {1}", [x.id, k])); } }
    }
    for (const k of Object.keys(x)) if (/^(run|exec|command|script|code|fix)$/i.test(k)) errs.push(L.t("{0}: plugins cannot contain \"{1}\" — only data is allowed.", "{0}: utvidelser kan ikke inneholde «{1}» — bare data er tillatt.", [x.id, k]));
    if (x.link && !/^https:\/\//.test(x.link)) errs.push(L.t("{0}: links must start with https://", "{0}: lenker må starte med https://", [x.id]));
  }
  return errs;
}

function load(dir, disabled = []) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch {}
  const list = [];
  for (const f of files) {
    const p = path.join(dir, f);
    let obj = null, errors = [];
    try {
      if (fs.statSync(p).size > MAX_BYTES) throw new Error('too large');
      obj = JSON.parse(fs.readFileSync(p, 'utf8'));
      errors = validate(obj);
    } catch (e) { errors = [e.message]; }
    list.push({
      file: f, name: obj && obj.name ? String(obj.name) : f, version: obj && obj.version ? String(obj.version) : '', author: obj && obj.author ? String(obj.author) : '',
      description: obj && obj.description ? String(obj.description).slice(0, 300) : '',
      issues: obj && Array.isArray(obj.knownIssues) ? obj.knownIssues.length : 0, rules: obj && Array.isArray(obj.rules) ? obj.rules.length : 0,
      errors, enabled: !disabled.includes(f) && !errors.length, data: errors.length ? null : obj,
    });
  }
  return list;
}

function merged(list) {
  const on = list.filter((p) => p.enabled && p.data);
  return {
    issues: on.flatMap((p) => p.data.knownIssues || []).map((i) => ({ ...i, id: 'plugin.' + i.id })),
    rules: on.flatMap((p) => (p.data.rules || []).map((r) => ({ ...r, plugin: p.name }))),
  };
}

function install(srcFile, dir) {
  const text = fs.readFileSync(srcFile, 'utf8');
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(L('The file is too large for a rule pack.', 'Filen er for stor for en regelpakke.'));
  const obj = JSON.parse(text);
  const errs = validate(obj);
  if (errs.length) throw new Error(errs.join('\n'));
  fs.mkdirSync(dir, { recursive: true });
  const name = String(obj.name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'plugin';
  const dest = path.join(dir, name + '.json');
  fs.writeFileSync(dest, JSON.stringify(obj, null, 2));
  return { file: path.basename(dest), name: obj.name };
}

const EXAMPLE = {
  name: 'Example rule pack',
  version: '1.0',
  author: 'LastJaegerVA',
  description: 'Shows the format. Rule packs add known issues and log rules; they cannot run code.',
  knownIssues: [
    { id: 'example-issue', platform: 'any', match: { rule: 'lx.gpuhang|win.tdr' }, title: { en: 'Example known issue', nb: 'Eksempel på kjent problem' }, text: { en: 'Text shown under matching problems.', nb: 'Tekst som vises under problemer som matcher.' }, link: 'https://github.com/LastJaegerVA/fjordwatch' },
  ],
  rules: [
    { id: 'example-rule', platform: 'linux', match: { source: 'kernel', message: 'example pattern that never matches 9f3c' }, severity: 'low', title: { en: 'Example rule', nb: 'Eksempelregel' }, text: { en: 'Explains what this log message means.', nb: 'Forklarer hva denne loggmeldingen betyr.' } },
  ],
};

module.exports = { validate, load, merged, install, EXAMPLE };
