// הודעות קוליות לצ'אט: ההקלטה נשמרת בשרת של הקו, ובצ'אט נשלח קישור לשמיעה יחד עם התמלול.
// הקישור ארוך ואקראי (אי אפשר לנחש אותו), וההקלטה נמחקת לבד אחרי 60 יום.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { cfg } from './config.js';

const KEEP_MS = 60 * 86400_000;
const dir = () => path.join(process.env.DATA_DIR || './data', 'voice');
const okId = (id) => /^[\w-]{16}$/.test(String(id || ''));
const fileOf = (id) => path.join(dir(), `${id}.wav`);

function cleanup() {
  try {
    for (const f of fs.readdirSync(dir())) {
      const p = path.join(dir(), f);
      if (Date.now() - fs.statSync(p).mtimeMs > KEEP_MS) fs.unlinkSync(p);
    }
  } catch { /* אין תיקייה עדיין */ }
}

export function saveVoice(wav) {
  fs.mkdirSync(dir(), { recursive: true, mode: 0o700 });
  const id = crypto.randomBytes(12).toString('base64url');
  fs.writeFileSync(fileOf(id), wav, { mode: 0o600 });
  cleanup();
  return id;
}

// הכתובת הציבורית של הקו. אם לא הוגדרה (localhost), לוקחים את הכתובת שאליה ימות פונה בשיחה
export const voiceUrl = (id, req) => {
  const base = /\/\/(localhost|127\.0\.0\.1)(:|$)/.test(cfg.baseUrl) && req?.get?.('host') ? `${req.protocol}://${req.get('host')}` : cfg.baseUrl;
  return `${base}/a/${id}`;
};

export function loadVoice(id) {
  if (!okId(id)) return null;
  try {
    return fs.readFileSync(fileOf(id));
  } catch {
    return null;
  }
}

// מזהים של הודעות קוליות מהקו שמופיעות בטקסט (כדי להשמיע אותן בטלפון במקום להקריא קישור)
export function voiceIdsIn(text) {
  return [...String(text || '').matchAll(/\/a\/([\w-]{16})(?![\w-])/g)].map((m) => m[1]).filter((id) => fs.existsSync(fileOf(id)));
}

export function addVoiceRoutes(app) {
  app.get('/a/:id/audio.wav', (req, res) => {
    const wav = loadVoice(req.params.id);
    if (!wav) return res.status(404).send('not found');
    res.set({ 'content-type': 'audio/wav', 'cache-control': 'private, max-age=86400', 'x-robots-tag': 'noindex' }).send(wav);
  });
  app.get('/a/:id', (req, res) => {
    const id = req.params.id;
    if (!loadVoice(id)) return res.status(404).send('<!doctype html><meta charset="utf-8"><p dir="rtl" style="font-family:Arial">ההודעה הקולית לא נמצאה או שפג תוקפה.</p>');
    res.set({ 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex' }).send(`<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>הודעה קולית</title>
<style>body{font-family:Arial,sans-serif;background:#f4f6f8;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}.c{background:#fff;border-radius:16px;padding:32px;box-shadow:0 2px 14px #0002;text-align:center;max-width:420px;width:90%}h1{font-size:24px;margin-top:0}audio{width:100%;margin-top:12px}a{color:#1a73e8}</style></head>
<body><div class="c"><h1>🎤 הודעה קולית</h1><audio controls autoplay src="/a/${id}/audio.wav"></audio><p><a href="/a/${id}/audio.wav" download="הודעה קולית.wav">הורדה</a></p></div></body></html>`);
  });
}
