// Text produced in the main process (notifications, the activity log, advice).
// English is written in the code and is the key. Norwegian is written next to
// it: L('English', 'Norsk'). Every other language comes from src/locales/<code>.json,
// keyed by the English text. Texts with values use L.t('Text {0}', 'Tekst {0}', [value]).
// Copyright (c) 2026 Jonas Olsen-Sund (LastJaegerVA). MIT licence.
const fs = require('fs');
const path = require('path');

const LANGS = [
  { code: 'en', name: 'English' },
  { code: 'nb', name: 'Norsk (bokmål)' },
  { code: 'sv', name: 'Svenska' },
  { code: 'da', name: 'Dansk' },
  { code: 'fi', name: 'Suomi' },
  { code: 'de', name: 'Deutsch' },
  { code: 'nl', name: 'Nederlands' },
  { code: 'fr', name: 'Français' },
  { code: 'es', name: 'Español' },
  { code: 'it', name: 'Italiano' },
  { code: 'pt', name: 'Português (Brasil)' },
  { code: 'pl', name: 'Polski' },
];
const CODES = LANGS.map((l) => l.code);
const DIR = path.join(__dirname, '..', 'locales');

// Only languages whose translation file ships with the app can be picked.
function available() { return LANGS.filter((l) => l.code === 'en' || l.code === 'nb' || fs.existsSync(path.join(DIR, l.code + '.json'))); }

let lang = 'en';
let dict = null;

function loadDict(code) {
  if (code === 'en') return null;
  try { return JSON.parse(fs.readFileSync(path.join(DIR, code + '.json'), 'utf8')); } catch { return null; }
}

// Picks a supported language from a system locale like "de-DE", "pt-BR" or "nn".
function fromLocale(loc) {
  const l = String(loc || '').toLowerCase();
  if (/^(nb|no|nn)\b/.test(l)) return 'nb';
  const c = l.slice(0, 2);
  return available().some((x) => x.code === c) ? c : 'en';
}

function L(en, nb) {
  if (lang === 'en') return en;
  if (lang === 'nb') return nb || en;
  return (dict && dict[en]) || en;
}

function fill(s, args) {
  return String(s).replace(/\{\{|\}\}|\{(\d+)\}/g, (m, i) => (m === '{{' ? '{' : m === '}}' ? '}' : args[+i] == null ? '' : String(args[+i])));
}
// Texts with values: placeholders {0}, {1}…; literal braces are written {{ }}.
L.t = (en, nb, args = []) => fill(lang === 'en' ? en : lang === 'nb' && nb != null ? nb : (dict && dict[en]) || en, args);

module.exports = {
  LANGS, CODES, available, fromLocale, L,
  setLang(l) { lang = CODES.includes(l) ? l : 'en'; dict = loadDict(lang); },
  getLang() { return lang; },
  getDict() { return dict; },
  loadDict,
};
