import { cfg } from './config.js';

const API = 'https://www.call2all.co.il/ym/api/';

// הערך שחוזר מהקלטה הוא נתיב הקובץ בשלוחה. מנרמלים לפורמט ש-DownloadFile מכיר.
function normalize(path) {
  let p = String(path).trim();
  if (!p.startsWith('/')) p = '/' + p;
  if (!/\.(wav|mp3|ogg)$/i.test(p)) p += '.wav';
  return p;
}

// כמה מערכות ימות על אותו שרת: YEMOT_TOKEN יכול להכיל כמה טוקנים מופרדים בפסיק.
// לכל שיחה בוחרים את הטוקן של המערכת שאליה חייגו (ApiDID), ואם אין התאמה את הראשון
const digits = (x) => String(x || '').replace(/\D/g, '').replace(/^972/, '0');
export const tokens = () => String(cfg.yemotToken || '').split(/[,\s]+/).filter((t) => /^\d{8,11}:/.test(t));
export function tokenFor(call) {
  const did = digits(call?.values?.ApiDID || call?.did || '');
  const list = tokens();
  const hit = did && list.find((t) => digits(t.split(':')[0]).slice(-9) === did.slice(-9));
  return hit || list[0] || call?.values?.token || call?.values?.ApiYemotToken || '';
}
export const systemOf = (token) => String(token || '').split(':')[0];

async function api(method, params, post = false) {
  if (cfg.mock) return (globalThis.__yemotApi ||= []).push({ method, ...params }) && { responseStatus: 'OK' };
  const body = new URLSearchParams(params);
  const r = await fetch(`${API}${method}${post ? '' : `?${body}`}`, { method: post ? 'POST' : 'GET', ...(post ? { body } : {}), signal: AbortSignal.timeout(20000) });
  const t = await r.text();
  try {
    return JSON.parse(t);
  } catch {
    return { responseStatus: 'ERR', message: t.slice(0, 150) };
  }
}
export const uploadText = (token, what, contents) => api('UploadTextFile', { token, what, contents }, true);
export const getText = (token, what) => api('GetTextFile', { token, what });
// צינתוק חינמי לרשימה (המתקשר נרשם אליה פעם אחת בעצמו, בשלוחת צינתוקים)
export const runTzintuk = (token, list) => api('RunTzintuk', { token, phones: `tzl:${list}`, TzintukTimeOut: '6' });

export async function downloadRecording(path, token) {
  if (cfg.mock) return Buffer.from('RIFF-mock');
  if (!token) throw new Error('חסר טוקן ימות המשיח');
  const url = `${API}DownloadFile?token=${encodeURIComponent(token)}&path=${encodeURIComponent('ivr2:' + normalize(path))}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`הורדת הקלטה נכשלה (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
}

// מחיקת ההקלטה אחרי התמלול (פרטיות + ניקיון). אם נכשל, לא קריטי.
export async function deleteRecording(path, token) {
  if (cfg.mock || !token) return;
  try {
    const url = `${API}FileAction?token=${encodeURIComponent(token)}&action=delete&what=${encodeURIComponent('ivr2:' + normalize(path))}`;
    await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch {
    /* לא קריטי */
  }
}
