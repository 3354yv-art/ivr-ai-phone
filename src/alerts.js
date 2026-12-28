// צינתוקים: צלצול קצר לטלפון כשמגיע מייל חדש או הודעה חדשה בצ'אט.
// הצינתוק חינמי: כל מתקשר נרשם פעם אחת לרשימה אישית משלו (שלוחת צינתוקים שהקו יוצר לו),
// והקו מצנתק לרשימה הזו. מיילים מזוהים מהסנכרון של הסקריפט (כל דקה), צ'אט נבדק כל כמה דקות.
import * as users from './users.js';
import * as gchat from './gchat.js';
import { runTzintuk, uploadText, tokens } from './yemot.js';

const state = new Map(); // phoneKey -> { mail:Set, chat:{space:time}, chatAt, lastTz, chatNew }
const S = (k) => {
  if (!state.has(k)) state.set(k, { mail: null, chat: null, chatAt: 0, lastTz: 0, chatNew: 0 });
  return state.get(k);
};

export const listOf = (k) => `ym${k}`;
export const regFolder = (k) => `tzreg/${k}`;
const settingsOf = (k) => users.getSettings(k) || {};
// הטוקן של המערכת שבה המתקשר נרשם לצינתוקים (נשמר בהרשמה), או הראשון
const tokenOf = (k) => {
  const sys = settingsOf(k).tzSystem;
  return tokens().find((t) => t.startsWith(`${sys}:`)) || tokens()[0] || '';
};

// יוצר למתקשר שלוחת הרשמה לצינתוקים במערכת של הקו. מחזיר את הנתיב, או '' אם נכשל
export async function prepareRegistration(k, token) {
  if (!token) return '';
  const r = await uploadText(token, `ivr2:${regFolder(k)}/ext.ini`, ['type=tzintuk', `list_tzintuk=${listOf(k)}`, 'title=הרשמה לצינתוקים של קו המייל והצ\'אט'].join('\n'));
  if (r?.responseStatus !== 'OK') return '';
  users.setSetting(k, 'tzSystem', String(token).split(':')[0]);
  return `/${regFolder(k)}`;
}

async function ring(k, why) {
  const s = S(k);
  if (Date.now() - s.lastTz < 120000) return; // לכל היותר צינתוק אחד בשתי דקות
  s.lastTz = Date.now();
  try {
    const r = await runTzintuk(tokenOf(k), listOf(k));
    if (r?.responseStatus !== 'OK') console.warn('צינתוק נכשל', why, r?.message || r?.responseStatus);
  } catch (e) {
    console.warn('צינתוק נכשל', e.message);
  }
}

export const test = (k) => ((S(k).lastTz = 0), ring(k, 'test'));
export const chatNewCount = (k) => S(k).chatNew;
export const chatSeen = (k) => {
  S(k).chatNew = 0;
};

// נקרא בכל סנכרון של הסקריפט עם רשימת המיילים שלא נקראו
export function onSnapshot(k, unread) {
  const s = S(k);
  const ids = new Set((unread || []).map((m) => m.id));
  const fresh = s.mail ? [...ids].filter((id) => !s.mail.has(id)) : [];
  s.mail = ids;
  if (fresh.length && settingsOf(k).tzMail) ring(k, 'mail');
  if (settingsOf(k).tzChat && Date.now() - s.chatAt > 3 * 60000) {
    s.chatAt = Date.now();
    checkChat(k).catch(() => {});
  }
}

// בודק אם יש פעילות חדשה בצ'אט מאז הבדיקה הקודמת (הודעה שלא אני כתבתי)
async function checkChat(k) {
  const g = users.getGScript(k);
  if (!g) return;
  const st = settingsOf(k);
  const s = S(k);
  const list = await gchat.spaces(g, 8);
  const prev = s.chat;
  s.chat = Object.fromEntries(list.map((x) => [x.id, x.last]));
  s.chatNew = list.filter((x) => x.unread).length;
  if (!prev || !st.tzChat) return;
  const moved = list.filter((x) => x.last && prev[x.id] !== undefined && Date.parse(x.last) > Date.parse(prev[x.id] || 0));
  for (const sp of moved) {
    const [m] = (await gchat.messages(g, sp.id, 1)).slice(-1);
    if (m && !m.self) return ring(k, 'chat');
  }
}
