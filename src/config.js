// כל ההגדרות נקראות ממשתני סביבה (קובץ .env בשרת)
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { keysOf, pick } from './keys.js';
const list = (s) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);

export const cfg = {
  port: Number(process.env.PORT || 3000),
  // מפתח סודי שנכנס לכתובת השלוחה בימות המשיח (api_link=.../ivr?key=...)
  key: process.env.IVR_KEY || '',
  aiProvider: process.env.AI_PROVIDER || 'chain',
  // אפשר כמה מפתחות מכל סוג (בקובץ, מופרדים בפסיק, או בדף המפתחות); מתחלפים ביניהם אוטומטית
  get groqKey() { return keysOf('groq')[0] || ''; },
  get groqKeys() { return keysOf('groq'); },
  groqModel: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
  groqSttModel: process.env.GROQ_STT_MODEL || 'whisper-large-v3',
  get googleCloudKey() { return pick('gcloud'); },
  gsWebApp: (process.env.GS_WEBAPP || '').match(/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/)?.[0] || '',
  searxUrl: (process.env.SEARX_URL || '').replace(/\/$/, ''),
  gsTemplate: (process.env.GS_TEMPLATE || '').match(/[\w-]{25,}/)?.[0] || '',
  get cerebrasKey() { return pick('cerebras'); },
  cerebrasModel: process.env.CEREBRAS_MODEL || 'gpt-oss-120b',
  cfAccountId: process.env.CLOUDFLARE_ACCOUNT_ID || '',
  cfToken: process.env.CLOUDFLARE_API_TOKEN || '',
  cfModel: process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  // סדר ניסיון הספקים. מוותרים אוטומטית על ספק בלי מפתח
  hedgeMs: Number(process.env.HEDGE_MS || 900),
  llmTimeoutMs: Number(process.env.LLM_TIMEOUT_MS || 2800),
  searchTimeoutMs: Number(process.env.SEARCH_TIMEOUT_MS || 6000),
  groqSearchModel: process.env.GROQ_SEARCH_MODEL || 'groq/compound-mini',
  yemotStt: process.env.YEMOT_STT === '1',
  chain: (process.env.AI_CHAIN || 'groq,cerebras,cloudflare,local').split(',').map((x) => x.trim()),
  sttChain: (process.env.STT_CHAIN || 'groq,cloudflare,local').split(',').map((x) => x.trim()),
  ollamaUrl: process.env.OLLAMA_URL || 'http://127.0.0.1:11434',
  localModel: process.env.LOCAL_MODEL || 'qwen2.5:3b',
  localOn: process.env.LOCAL_LLM === '1',
  localTimeoutMs: Number(process.env.LOCAL_TIMEOUT_MS || 8000),
  sttUrl: process.env.STT_URL || 'http://127.0.0.1:8123',
  get geminiKey() { return pick('gemini'); },
  geminiModel: process.env.GEMINI_MODEL || 'gemini-flash-latest',
  // טוקן ימות המשיח: מספר מערכת:סיסמה
  yemotToken: process.env.YEMOT_TOKEN || '',
  // רשימת מספרי טלפון מותרים (ריק = כולם). נועד למנוע שימוש זר שעולה כסף
  allowedPhones: list(process.env.ALLOWED_PHONES),
  mailUser: process.env.MAIL_USER || '',
  mailPass: process.env.MAIL_APP_PASSWORD || '',
  music: process.env.MUSIC_NAME || 'ztomao',
  // כתובת ציבורית של השרת (https) - נכנסת לקישור שנשלח במייל ולחיבור גוגל
  baseUrl: (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/$/, ''),
  dataDir: process.env.DATA_DIR || './data',
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
  // שליחת מיילי הקישור. ברירת מחדל: אותו ג'ימייל של MAIL_USER
  smtpHost: process.env.SMTP_HOST || 'smtp.gmail.com',
  smtpPort: Number(process.env.SMTP_PORT || 465),
  smtpUser: process.env.SMTP_USER || process.env.MAIL_USER || '',
  brevoKey: process.env.BREVO_API_KEY || '',
  brevoSender: process.env.BREVO_SENDER || process.env.MAIL_USER || '',
  smtpPass: process.env.SMTP_PASS || process.env.MAIL_APP_PASSWORD || '',
  mock: process.env.MOCK === '1',
  debug: process.env.DEBUG === '1',
};

// מפתח ניהול לדפי ההגדרות: המילה הסודית של הקו, או מפתח שני שרק טביעת האצבע שלו (sha256) שמורה בשרת
export function adminKeyOk(k) {
  k = String(k || '');
  if (!k) return false;
  if (cfg.key && k === cfg.key) return true;
  const h = process.env.IVR_KEY2_HASH || '';
  return !!h && crypto.createHash('sha256').update(k).digest('hex') === h.toLowerCase();
}

// קישור חד-פעמי לדף המפתחות: IVR_ONCE=<טביעת אצבע>:<עד מתי, במילישניות>.
// עובד פעם אחת בלבד (אחרי שמירה מוצלחת) ורק עד הזמן שנקבע.
const onceFile = () => path.join(process.env.DATA_DIR || './data', 'once-used.json');
const onceUsed = () => { try { return JSON.parse(fs.readFileSync(onceFile(), 'utf8')); } catch { return []; } };
export function onceOk(k) {
  k = String(k || '');
  const [h, until] = String(process.env.IVR_ONCE || '').split(':');
  if (!k || !h || !(Number(until) > Date.now())) return false;
  const kh = crypto.createHash('sha256').update(k).digest('hex');
  return kh === h.toLowerCase() && !onceUsed().includes(kh);
}
export function useOnce(k) {
  const kh = crypto.createHash('sha256').update(String(k || '')).digest('hex');
  try { fs.mkdirSync(path.dirname(onceFile()), { recursive: true }); fs.writeFileSync(onceFile(), JSON.stringify([...onceUsed(), kh])); } catch {}
}
