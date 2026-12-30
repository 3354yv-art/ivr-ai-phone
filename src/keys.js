// מאגר מפתחות API: אפשר להכניס כמה מפתחות שרוצים, מכל סוג, והקו מתחלף ביניהם לבד.
// נשמר בשרת בלבד (הרשאות 600). לא תלוי ב-config.js כדי שאפשר יהיה לקרוא ממנו בתוך ההגדרות.
import fs from 'fs';
import path from 'path';

export const KINDS = {
  groq: 'Groq (שיחה ותמלול)',
  gemini: 'Gemini (שיחה ותמלול)',
  cerebras: 'Cerebras (שיחה, גיבוי)',
  gcloud: 'Google Cloud (קולות וזיהוי דיבור)',
};

const dir = () => process.env.DATA_DIR || './data';
const file = () => path.join(dir(), 'keys.json');
let store = null;
function load() {
  if (store) return store;
  try {
    store = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch {
    store = [];
  }
  if (!Array.isArray(store)) store = [];
  return store;
}
function save() {
  fs.mkdirSync(dir(), { recursive: true });
  fs.writeFileSync(file(), JSON.stringify(store), { mode: 0o600 });
}

const envList = (name) => String(process.env[name] || '').split(/[,\s]+/).filter(Boolean);
const ENV = { groq: 'GROQ_API_KEY', gemini: 'GEMINI_API_KEY', cerebras: 'CEREBRAS_API_KEY', gcloud: 'GOOGLE_CLOUD_KEY' };

// כל המפתחות מסוג מסוים: מקובץ ההגדרות ומהמאגר
export function keysOf(kind) {
  const out = [...envList(ENV[kind])];
  for (const k of load()) if (k.kind === kind && !out.includes(k.key)) out.push(k.key);
  return out;
}

// מפתח אחד מסוג מסוים, בסבב: כל בקשה עוברת למפתח הבא, כך שהעומס מתחלק
const turn = {};
export function pick(kind) {
  const list = keysOf(kind);
  if (!list.length) return '';
  turn[kind] = ((turn[kind] ?? -1) + 1) % list.length;
  return list[turn[kind]];
}

export const listKeys = () => load().map((k) => ({ kind: k.kind, tail: k.key.slice(-4), t: k.t }));
export function removeKey(kind, tail) {
  load();
  store = store.filter((k) => !(k.kind === kind && k.key.slice(-4) === tail));
  save();
}

async function ok(url, opts = {}) {
  try {
    const r = await fetch(url, { ...opts, signal: AbortSignal.timeout(8000) });
    return r.ok;
  } catch {
    return false;
  }
}
const TESTS = {
  groq: (k) => ok('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${k}` } }),
  cerebras: (k) => ok('https://api.cerebras.ai/v1/models', { headers: { authorization: `Bearer ${k}` } }),
  gemini: (k) => ok('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': k } }),
  gcloud: (k) => ok('https://texttospeech.googleapis.com/v1/voices?languageCode=he-IL', { headers: { 'x-goog-api-key': k } }),
};

// איזה סוגים מתאימים למפתח לפי הצורה שלו
function guess(key) {
  if (/^gsk_/.test(key)) return ['groq'];
  if (/^csk-/.test(key)) return ['cerebras'];
  // מפתחות גוגל: הישנים מתחילים ב-AIza, והחדשים של AI Studio ב-AQ.
  if (/^AIza[\w-]{30,}$/.test(key) || /^AQ\.[\w.-]{20,}$/.test(key)) return ['gemini', 'gcloud'];
  return [];
}

// מוסיף מפתחות מטקסט חופשי (שורה לכל מפתח, או מופרדים בפסיקים). כל מפתח נבדק לפני שמירה
export async function addKeys(text, kind = 'auto') {
  load();
  const found = [...new Set(String(text || '').split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x.length >= 20 && x.length <= 200 && /^[\w.-]+$/.test(x)))];
  const res = { added: [], dup: 0, bad: 0 };
  for (const key of found.slice(0, 200)) {
    const kinds = kind === 'auto' ? guess(key) : KINDS[kind] ? [kind] : [];
    let any = false;
    for (const kd of kinds) {
      if (keysOf(kd).includes(key)) {
        res.dup++;
        any = true;
        continue;
      }
      if (await TESTS[kd](key)) {
        store.push({ kind: kd, key, t: Date.now() });
        res.added.push(kd);
        any = true;
      }
    }
    if (!any) res.bad++;
  }
  if (res.added.length) save();
  return res;
}
