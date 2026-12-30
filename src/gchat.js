// גוגל צ'אט בטלפון: רשימת שיחות, הקראת הודעות ושליחה. עובר דרך חשבון הגוגל המחובר של המתקשר
// (הסקריפט שאישר), עם ממשק ה-Chat הרגיל של גוגל. עובד גם בחשבון ג'ימייל רגיל.
import crypto from 'crypto';
import { api, apiRaw } from './gscript.js';

const CHAT = 'https://chat.googleapis.com/v1';
const PEOPLE = 'https://people.googleapis.com/v1';

// שמות אנשים לפי המזהה שלהם (users/123 -> "דוד כהן"), למשך השעה הקרובה
const names = new Map(); // `${email}|${id}` -> { n, t }
const me = new Map(); // email -> users/123

async function get(g, url) {
  const r = await api(g, 'get', url);
  if (r?.status === 401 || r?.status === 403) {
    const e = new Error('NOCHAT');
    e.code = 'scope';
    throw e;
  }
  if (!r || r.status >= 400) throw new Error(`צ'אט ${r?.status || ''}`);
  return r.data || {};
}

async function myId(g) {
  if (me.has(g.email)) return me.get(g.email);
  try {
    const p = await get(g, `${PEOPLE}/people/me?personFields=names`);
    const id = String(p.resourceName || '').replace(/^people\//, 'users/');
    if (id) me.set(g.email, id);
    return id;
  } catch {
    return '';
  }
}

async function nameOf(g, userId) {
  const k = `${g.email}|${userId}`;
  const c = names.get(k);
  if (c && Date.now() - c.t < 3600_000) return c.n;
  let n = '';
  try {
    const p = await get(g, `${PEOPLE}/${userId.replace(/^users\//, 'people/')}?personFields=names`);
    n = p.names?.[0]?.displayName || '';
  } catch { /* אין שם ציבורי */ }
  names.set(k, { n, t: Date.now() });
  return n;
}

// השם של שיחה: לקבוצה יש שם; לשיחה פרטית לוקחים את שם האדם השני
async function spaceName(g, s, mine) {
  if (s.displayName) return s.displayName;
  try {
    const m = await get(g, `${CHAT}/${s.name}/members?pageSize=10`);
    const other = (m.memberships || []).map((x) => x.member?.name).find((id) => id && id !== mine);
    if (other) return (await nameOf(g, other)) || 'שיחה פרטית';
  } catch { /* ממשיכים בלי שם */ }
  return 'שיחה פרטית';
}

// השיחות האחרונות, החדשות ראשונות. unread = יש הודעה שעוד לא נקראה
export async function spaces(g, n = 9) {
  const mine = await myId(g);
  const d = await get(g, `${CHAT}/spaces?pageSize=50`);
  const list = (d.spaces || [])
    .filter((s) => ['DIRECT_MESSAGE', 'GROUP_CHAT', 'SPACE'].includes(s.spaceType || s.type))
    .sort((a, b) => Date.parse(b.lastActiveTime || 0) - Date.parse(a.lastActiveTime || 0))
    .slice(0, n);
  return Promise.all(
    list.map(async (s) => {
      let unread = false;
      let lastRead = '';
      try {
        const rs = await get(g, `${CHAT}/users/me/${s.name}/spaceReadState`);
        lastRead = rs.lastReadTime || '';
        unread = !!s.lastActiveTime && Date.parse(s.lastActiveTime) > Date.parse(lastRead || 0);
      } catch { /* בלי מצב קריאה */ }
      return { id: s.name, kind: s.spaceType === 'DIRECT_MESSAGE' ? 'dm' : 'group', name: await spaceName(g, s, mine), last: s.lastActiveTime || '', lastRead, unread };
    }),
  );
}

// ההודעות האחרונות בשיחה, מהישנה לחדשה
export async function messages(g, spaceId, n = 5) {
  const mine = await myId(g);
  const d = await get(g, `${CHAT}/${spaceId}/messages?pageSize=${n}&orderBy=${encodeURIComponent('createTime desc')}`);
  const list = (d.messages || []).reverse();
  return Promise.all(
    list.map(async (m) => {
      const sid = m.sender?.name || '';
      const self = !!mine && sid === mine;
      const audio = (m.attachment || []).filter((a) => /^audio\//.test(a.contentType || '') && a.attachmentDataRef?.resourceName).map((a) => ({ ref: a.attachmentDataRef.resourceName, type: a.contentType }));
      return {
        name: m.name || '',
        audio,
        text: String(m.text || m.formattedText || (audio.length ? 'הודעה קולית' : m.attachment?.length ? 'שלח קובץ מצורף' : '')).trim(),
        who: self ? 'אתה' : m.sender?.displayName || (sid ? await nameOf(g, sid) : '') || 'מישהו',
        self,
        t: m.createTime || '',
      };
    }),
  );
}

export async function send(g, spaceId, text) {
  const r = await api(g, 'post', `${CHAT}/${spaceId}/messages`, { text: String(text).slice(0, 4000) });
  if (!r || r.status >= 400) throw new Error(r?.status === 403 ? 'אין הרשאה לשלוח בשיחה הזו' : `השליחה נכשלה (${r?.status || ''})`);
  return true;
}

// הקלטה כקובץ מצורף רגיל בצ'אט (כמו שמצרפים קובץ שמע). זורק שגיאה אם הסקריפט הישן לא תומך בהעלאה
export async function sendAudio(g, spaceId, audio, mime, filename, text = '') {
  const boundary = `ivr${crypto.randomBytes(8).toString('hex')}`;
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ filename })}\r\n--${boundary}\r\nContent-Type: ${mime}\r\n\r\n`),
    audio,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const up = await apiRaw(g, 'post', `https://chat.googleapis.com/upload/v1/${spaceId}/attachments:upload?uploadType=multipart`, { raw: body.toString('base64'), contentType: `multipart/related; boundary=${boundary}` });
  const ref = up?.data?.attachmentDataRef;
  if (!up || up.status >= 400 || !ref) throw new Error(`upload ${up?.status || ''}`);
  const r = await api(g, 'post', `${CHAT}/${spaceId}/messages`, { text: String(text).slice(0, 4000), attachment: [{ attachmentDataRef: ref }] });
  if (!r || r.status >= 400) throw new Error(`השליחה נכשלה (${r?.status || ''})`);
  return true;
}

// מוריד קובץ מצורף (הודעה קולית שקיבלנו). מחזיר Buffer, או null
export async function downloadMedia(g, ref) {
  const r = await apiRaw(g, 'get', `${CHAT}/media/${ref}?alt=media`, { b64: true });
  if (!r || r.status >= 400 || !r.b64) return null;
  return Buffer.from(r.b64, 'base64');
}

// מסמן שהשיחה נקראה
export async function markRead(g, spaceId) {
  try {
    await api(g, 'patch', `${CHAT}/users/me/${spaceId}/spaceReadState?updateMask=lastReadTime`, { lastReadTime: new Date().toISOString() });
  } catch { /* לא קריטי */ }
}

// ממתין להודעה חדשה מאדם אחר בשיחה (אחרי הזמן since), עד maxMs. מחזיר את ההודעות החדשות, או [] אם לא הגיע כלום
export async function waitNew(g, spaceId, since, maxMs = 115000) {
  const end = Date.now() + maxMs;
  const t0 = Date.parse(since || 0) || 0;
  while (Date.now() < end) {
    const list = await messages(g, spaceId, 5);
    const fresh = list.filter((m) => !m.self && Date.parse(m.t) > t0);
    if (fresh.length) return fresh;
    await new Promise((r) => setTimeout(r, globalThis.__gscript ? 50 : 5000));
  }
  return [];
}

// שיחה פרטית עם איש קשר לפי שם: מוצאים את המייל שלו באנשי הקשר, ואז את השיחה איתו
export async function findDm(g, name) {
  const q = String(name || '').replace(/^(עם |ל|את )/, '').trim();
  if (!q) return null;
  let person;
  try {
    const x = await get(g, `${PEOPLE}/people:searchContacts?readMask=names,emailAddresses&query=${encodeURIComponent(q)}`);
    person = (x.results || []).map((h) => h.person).find((p) => p?.emailAddresses?.length);
  } catch {
    return null;
  }
  if (!person) return null;
  const email = person.emailAddresses[0].value;
  const r = await api(g, 'get', `${CHAT}/spaces:findDirectMessage?name=${encodeURIComponent(`users/${email}`)}`);
  if (!r || r.status >= 400 || !r.data?.name) return null;
  return { id: r.data.name, kind: 'dm', name: person.names?.[0]?.displayName || q, last: r.data.lastActiveTime || '', lastRead: '', unread: false };
}

// מוצא שיחה לפי שם שנאמר ("דוד", "הקבוצה של העבודה")
export function findByName(list, name) {
  const q = String(name || '').replace(/^(עם |את |של |ה|ל)/, '').trim();
  if (!q) return null;
  return list.find((s) => s.name === q) || list.find((s) => s.name.includes(q) || q.includes(s.name)) || null;
}
