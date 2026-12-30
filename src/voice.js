// דיבור בקול של גוגל קלאוד (ברור יותר מהקול הרגיל של ימות).
// הטקסט הופך לקובץ שמע, עולה לתיקייה במערכת של ימות, ומושמע משם. קבצים נשמרים במטמון לפי התוכן.
import crypto from 'crypto';
import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { cfg } from './config.js';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';

// קולות גבריים בעברית
export const VOICES = [
  { id: 'yemot', name: 'הקול הרגיל של המערכת' },
  // קול טבעי בחינם, בלי מפתח (הקולות של מיקרוסופט אדג')
  { id: 'edge:he-IL-AvriNeural', name: 'קול אבי, טבעי ומהיר' },
  { id: 'he-IL-Wavenet-D', name: 'קול גברי ברור' },
  { id: 'he-IL-Wavenet-B', name: 'קול גברי עמוק' },
  { id: 'he-IL-Chirp3-HD-Charon', name: 'קול גברי טבעי במיוחד' },
  { id: 'he-IL-Chirp3-HD-Puck', name: 'קול גברי צעיר' },
  { id: 'he-IL-Standard-D', name: 'קול גברי פשוט' },
  { id: 'he-IL-Standard-B', name: 'קול גברי רגוע' },
  // קולות טבעיים נוספים (Chirp3 HD), בשמות פשוטים כדי שיהיה קל לבקש אותם בקול
  ...[['Achird', 'אברהם'], ['Algenib', 'יצחק'], ['Algieba', 'יעקב'], ['Alnilam', 'משה'], ['Enceladus', 'אהרן'], ['Fenrir', 'דוד'],
    ['Iapetus', 'שלמה'], ['Orus', 'יוסף'], ['Rasalgethi', 'שמואל'], ['Sadachbia', 'בנימין'], ['Sadaltager', 'אליהו'], ['Schedar', 'נתן'],
    ['Umbriel', 'מרדכי'], ['Zubenelgenubi', 'יהושע']].map(([v, n]) => ({ id: `he-IL-Chirp3-HD-${v}`, name: `קול ${n}` })),
];
// קטגוריות קולות: לפי סוג הקול
export const VOICE_CATS = [
  { id: 'natural', name: 'קולות טבעיים במיוחד', test: (v) => /Chirp3-HD/.test(v.id) },
  { id: 'clear', name: 'קולות ברורים', test: (v) => /Wavenet/.test(v.id) },
  { id: 'simple', name: 'קולות פשוטים', test: (v) => /Standard/.test(v.id) || v.id === 'yemot' },
  { id: 'free', name: 'קולות חינמיים', test: (v) => v.id.startsWith('edge:') },
];
export const catOf = (v) => VOICE_CATS.find((c) => c.test(v)) || VOICE_CATS[2];
export const voicesIn = (catId) => VOICES.filter((v) => catOf(v).id === catId);
export const DEFAULT_VOICE = 'he-IL-Wavenet-D';
export const EDGE_VOICE = 'edge:he-IL-AvriNeural';
// רגיל = קצת מהר מהקצב הטבעי, כדי שהקו לא יישמע איטי
export const RATES = { slow: 0.95, normal: 1.15, fast: 1.35 };
export const googleVoiceOn = () => !!cfg.googleCloudKey && !cfg.mock;
// הקול החינמי של מיקרוסופט כבוי כברירת מחדל: הם חוסמים שרתי ענן אחרי כמה בקשות, והקו היה נתקע.
// אפשר להפעיל אותו עם EDGE_TTS=1. אם הוא נכשל, חוזרים לבד לקול הרגיל של ימות
export const edgeVoiceOn = () => !cfg.mock && process.env.EDGE_TTS === '1';
const isEdge = (v) => String(v || '').startsWith('edge:');
export const voiceAvailable = (v) => v === 'yemot' || (isEdge(v) ? edgeVoiceOn() : googleVoiceOn());
// הקול ברירת המחדל: גוגל אם יש מפתח, אחרת הקול החינמי, אחרת ימות
export const defaultVoice = () => (googleVoiceOn() ? DEFAULT_VOICE : edgeVoiceOn() ? EDGE_VOICE : 'yemot');

// קול חינמי. השירות של מיקרוסופט לא מקבל הגדרת מהירות, אז מאיצים את ההקלטה עצמה עם ffmpeg
// (ובאותה הזדמנות ממירים לקובץ שמע של טלפון). בלי ffmpeg מחזירים mp3, וימות ממירה אותו בהעלאה
let ffmpegOk = null;
function ffmpeg(args, input) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const out = [];
    p.on('error', reject);
    p.stdout.on('data', (c) => out.push(c));
    p.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${code}`))));
    p.stdin.on('error', () => {});
    p.stdin.end(input);
  });
}
async function edgeSynth(text, voice, rate) {
  const tts = new MsEdgeTTS();
  await tts.setMetadata(voice.slice(5), OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(text);
  const parts = [];
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('edge timeout')), 9000);
    audioStream.on('data', (c) => parts.push(c));
    audioStream.on('end', () => (clearTimeout(t), res()));
    audioStream.on('close', () => (clearTimeout(t), res()));
    audioStream.on('error', (e) => (clearTimeout(t), rej(e)));
  });
  try { tts.close(); } catch { /* כבר נסגר */ }
  const mp3 = Buffer.concat(parts);
  if (mp3.length < 500) throw new Error('edge empty');
  if (ffmpegOk !== false) {
    try {
      const wav = await ffmpeg(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-filter:a', `atempo=${Math.min(2, Math.max(0.5, rate || 1))}`, '-ar', '8000', '-ac', '1', '-sample_fmt', 's16', '-f', 'wav', 'pipe:1'], mp3);
      ffmpegOk = true;
      return { wav };
    } catch {
      ffmpegOk = false;
    }
  }
  return { mp3 };
}

// ---------- מונה שימוש חודשי: מגן מפני חיוב. מעבר למכסה -> חוזרים לקול הרגיל של ימות ----------
// המכסה החינמית של גוגל: WaveNet ו-Standard יחד (אותו פריט חיוב) 4 מיליון תווים בחודש, Chirp3 HD מיליון.
// כאן נעצרים הרבה לפניה. קול מסוג אחר (Studio, Neural2 וכו') חסום לגמרי כי הוא יקר.
const LIMITS = {
  basic: Number(process.env.TTS_LIMIT_BASIC || 3_000_000),
  chirp: Number(process.env.TTS_LIMIT_CHIRP || 800_000),
};
export const tierOf = (v) => (/Chirp3-HD/i.test(v) ? 'chirp' : /Wavenet|Standard/i.test(v) ? 'basic' : 'blocked');
const usageFile = () => path.join(cfg.dataDir, 'tts-usage.json');
const monthKey = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }).slice(0, 7);
function readUsage() {
  try {
    const u = JSON.parse(fs.readFileSync(usageFile(), 'utf8'));
    if (u.month === monthKey()) {
      // קובץ ישן ספר WaveNet ו-Standard בנפרד: מחברים, כי גוגל סופרת אותם יחד
      if (u.basic === undefined) u.basic = (u.wavenet || 0) + (u.standard || 0);
      return u;
    }
  } catch { /* חדש */ }
  return { month: monthKey(), basic: 0, chirp: 0 };
}
// מוסיף למונה ומחזיר false אם זה חורג מהמכסה (ואז לא שולחים לגוגל)
export function chargeTts(voice, chars) {
  const tier = tierOf(voice);
  if (tier === 'blocked') return false;
  const u = readUsage();
  if (u[tier] + chars > LIMITS[tier]) return false;
  u[tier] += chars;
  try {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(usageFile(), JSON.stringify(u), { mode: 0o600 });
  } catch { /* לא קריטי */ }
  return true;
}
export const ttsUsage = () => readUsage();

const cache = new Map(); // hash -> path בימות
const pending = new Map();

export async function synth(text, voice, rate) {
  if (isEdge(voice)) return edgeSynth(text, voice, rate);
  if (!chargeTts(voice, text.length)) throw new Error('quota-guard: monthly TTS limit reached');
  const body = {
    input: { text },
    voice: { languageCode: 'he-IL', name: voice },
    audioConfig: { audioEncoding: 'LINEAR16', sampleRateHertz: 8000, speakingRate: rate },
  };
  const r = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': cfg.googleCloudKey }, body: JSON.stringify(body), signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error(`google tts ${r.status}: ${(await r.text()).slice(0, 120)}`);
  return Buffer.from((await r.json()).audioContent, 'base64');
}

async function upload(token, name, wav, mp3 = false) {
  const fd = new FormData();
  fd.append('token', token);
  fd.append('path', `ivr2:/ai_tts/${name}.${mp3 ? 'mp3' : 'wav'}`);
  fd.append('convertAudio', mp3 ? '1' : '0');
  fd.append('file', new Blob([wav], { type: mp3 ? 'audio/mpeg' : 'audio/wav' }), `${name}.${mp3 ? 'mp3' : 'wav'}`);
  const r = await fetch('https://www.call2all.co.il/ym/api/UploadFile', { method: 'POST', body: fd, signal: AbortSignal.timeout(10000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.responseStatus !== 'OK') throw new Error(`upload ${r.status} ${j.message || ''}`);
}

// מעלה הקלטה מוכנה (wav, או mp3 שימות ממירה) לימות ומחזיר נתיב להשמעה
export async function uploadAudio(token, name, wav, mp3 = false) {
  await upload(token, name, wav, mp3);
  return `/ai_tts/${name}`;
}

// הקלטה מהטלפון -> mp3 קטן לשליחה בצ'אט. בלי ffmpeg מחזיר null (ואז שולחים את ה-wav כמו שהוא)
export async function toMp3(wav) {
  try {
    return await ffmpeg(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-f', 'mp3', 'pipe:1'], wav);
  } catch {
    return null;
  }
}
// כל קובץ שמע (mp3, m4a, ogg...) -> wav של טלפון להשמעה בימות. בלי ffmpeg מחזיר null
export async function toPhoneWav(audio) {
  try {
    return await ffmpeg(['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '8000', '-acodec', 'pcm_s16le', '-f', 'wav', 'pipe:1'], audio);
  } catch {
    return null;
  }
}

// מחזיר נתיב קובץ להשמעה בימות, או null אם אין קול של גוגל / נכשל (ואז מקריאים בקול הרגיל)
export async function voiceFile(text, voice, rate, token) {
  if (!token || !voice || voice === 'yemot' || !text || !voiceAvailable(voice)) return null;
  let v = voice;
  const name = crypto.createHash('sha1').update(`${v}|${rate}|${text}`).digest('hex').slice(0, 20);
  if (cache.has(name)) return cache.get(name);
  if (!pending.has(name)) {
    pending.set(name, (async () => {
      let wav;
      try {
        wav = await synth(text, v, rate);
      } catch (e) {
        // קול שלא קיים בעברית: חוזרים לקול ברירת המחדל
        if (v !== DEFAULT_VOICE && !/quota-guard/.test(e.message) && /400|404|not exist|not available/i.test(e.message)) wav = await synth(text, DEFAULT_VOICE, rate);
        else throw e;
      }
      // הקול החינמי מחזיר { wav } או { mp3 }; גוגל מחזיר wav ישר
      let isMp3 = false;
      if (wav && !Buffer.isBuffer(wav)) {
        isMp3 = !wav.wav;
        wav = wav.wav || wav.mp3;
      }
      await upload(token, name, wav, isMp3);
      const p = `/ai_tts/${name}`;
      cache.set(name, p);
      if (cache.size > 3000) cache.delete(cache.keys().next().value);
      return p;
    })().finally(() => pending.delete(name)));
  }
  try {
    // לא מחכים יותר מ-2.5 שניות: אם הקול עוד לא מוכן, ההודעה הזו נשמעת בקול של ימות,
    // והקובץ ממשיך להיווצר ברקע, כך שבפעם הבאה הוא כבר מוכן מיד
    const job = pending.get(name);
    if (!job) return cache.get(name) || null;
    const r = await Promise.race([job, new Promise((res) => setTimeout(() => res(null), Number(process.env.VOICE_WAIT_MS || 2500)))]);
    if (!r) job.catch(() => {});
    return r;
  } catch (e) {
    console.warn('קול נכשל, חוזרים לקול של ימות:', e.message);
    return null;
  }
}

// דוגמה קצרה של קול, להשמעה באתר
const samples = new Map();
export async function voiceSample(voice) {
  if (!VOICES.some((x) => x.id === voice) || voice === 'yemot' || !voiceAvailable(voice)) return null;
  if (!samples.has(voice)) samples.set(voice, synth('שלום, ככה אני נשמע. במה אפשר לעזור?', voice, 1).then((x) => (Buffer.isBuffer(x) ? x : x.wav || x.mp3)).catch(() => (samples.delete(voice), null)));
  return samples.get(voice);
}
