// מצב הקו בקצרה, בלי שום סוד: האם מוגדר מנהל, כמה מפתחות מכל סוג, כמה מחוברים. ערכים לא מודפסים
import fs from 'fs';
import path from 'path';
const env = { ...process.env };
try {
  for (const l of fs.readFileSync('.env', 'utf8').split('\n')) {
    const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch { /* אין קובץ */ }
const dir = env.DATA_DIR || './data';
const j = (f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
const owner = (j('settings.json') || {}).owner || env.OWNER_PHONE || '';
const byKind = {};
for (const k of j('keys.json') || []) byKind[k.kind] = (byKind[k.kind] || 0) + 1;
for (const [e, kind] of [['GROQ_API_KEY', 'groq'], ['GEMINI_API_KEY', 'gemini'], ['CEREBRAS_API_KEY', 'cerebras'], ['GOOGLE_CLOUD_KEY', 'gcloud']]) {
  const n = String(env[e] || '').split(/[,\s]+/).filter(Boolean).length;
  if (n) byKind[`${kind}_env`] = n;
}
const u = j('users.json') || {};
const oe = String(env.OWNER_EMAIL || '').toLowerCase().split(/[\s,]+/).filter(Boolean);
const ownerConnected = Object.values(u).some((x) => x?.gs?.secret && oe.includes(String(x.gs.email || '').toLowerCase()));
console.log(`STATUS owner_phone=${owner ? 'set' : 'none'} owner_email=${env.OWNER_EMAIL ? 'set' : 'none'} keys=${JSON.stringify(byKind)} google_connected=${Object.values(u).filter((x) => x?.gs?.secret).length} owner_google_connected=${ownerConnected ? 'yes' : 'no'} gs_webapp=${env.GS_WEBAPP ? 'set' : 'none'} yemot_tokens=${String(env.YEMOT_TOKEN || '').split(',').filter(Boolean).length}`);
