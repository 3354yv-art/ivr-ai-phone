// סימולציה מלאה: שתי שיחות + דפי החיבור. מחקה את ימות המשיח מול השרת עם מוקים לג'מיני, לאתרים ולמייל
import os from 'os';
import fs from 'fs';
import path from 'path';
process.env.MOCK = '1';
process.env.IVR_KEY = 'secret';
process.env.ALLOWED_PHONES = '0501234567,0507654321';
process.env.MAIL_USER = 'owner@example.com';
process.env.GOOGLE_CLIENT_ID = 'x';
process.env.GOOGLE_CLIENT_SECRET = 'y';
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ivr-'));
process.env.ENV_FILE = path.join(process.env.DATA_DIR, 'test.env');
process.env.NO_RESTART = '1';
// מוק של פורום NodeBB (מתמחים טופ)
globalThis.__forum = { posted: [], chats: [] };
const realFetch = globalThis.fetch;
globalThis.fetch = async (u, o = {}) => {
  const url = String(u);
  if (url.startsWith('https://www.call2all.co.il/ym/api/UploadFile')) { (globalThis.__ymUploads ||= []).push(String(o.body?.get?.('path') || '')); return new Response(JSON.stringify({ responseStatus: 'OK' }), { status: 200 }); }
  if (url === 'https://api.groq.com/openai/v1/models') return new Response('{}', { status: String(o.headers?.authorization).includes('gsk_good') ? 200 : 401 });
  if (!url.startsWith('https://mitmachim.top')) return realFetch(u, o);
  const p = url.slice('https://mitmachim.top'.length);
  const ck = String(o.headers?.cookie || '');
  const logged = ck.includes('express.sid=ok');
  const J = (b, s = 200, h = {}) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json', ...h } });
  if (p.startsWith('/api/config')) return J({ csrf_token: 'tok', uid: logged ? 7 : 0, username: logged ? 'יודע ומייבין' : undefined, userslug: 'yodea' });
  if (p === '/login') return new URLSearchParams(o.body).get('password') === 'goodpass' ? J({}, 200, { 'set-cookie': 'express.sid=ok; Path=/' }) : J({ message: 'invalid-login-credentials' }, 403);
  if (p.startsWith('/api/unread') || p.startsWith('/api/recent')) return J({ topics: [{ tid: 5, title: 'איך מתקינים אנקר', user: { username: 'משה' }, postcount: 2, lastposttimeISO: new Date().toISOString() }] });
  if (p.startsWith('/api/topic/5')) return J({ tid: 5, title: 'איך מתקינים אנקר', posts: [{ pid: 1, user: { username: 'משה' }, timestampISO: new Date().toISOString(), content: '<p>מישהו יודע איך מתקינים?</p>' }, { pid: 2, user: { username: 'דוד' }, timestampISO: new Date().toISOString(), content: '<p>מורידים מהקישור</p>' }] });
  if (p === '/api/v3/topics/5' && o.method === 'POST') { if (!logged || o.headers['x-csrf-token'] !== 'tok') return J({}, 403); globalThis.__forum.posted.push(JSON.parse(o.body).content); return J({ response: { pid: 3 } }); }
  if (p === '/api/register') return J({ registrationType: 'normal', csrf_token: 'tok' });
  if (p === '/register') return J({ next: '/' });
  if (p === '/api/v3/chats') return J({ response: { rooms: [{ roomId: 1, roomName: 'שמעון', unread: true, teaser: { content: 'שלום' } }] } });
  return J({}, 404);
};
const { createApp } = await import('../src/server.js');
const users2 = await import('../src/users.js');

const server = createApp().listen(0);
const port = server.address().port;
const root = `http://127.0.0.1:${port}`;
const base = `${root}/ivr?key=secret`;
globalThis.__mockDelay = 1200;
let failures = 0;
const check = (name, ok) => { console.log((ok ? 'עבר  ' : 'נכשל ') + name); if (!ok) failures++; };

async function drive(callId, script, phone = '0501234567') {
  const __r = await drive0(callId, script, phone);
  if (process.env.DUMP && process.env.DUMP.split(',').includes(callId)) console.log(`\n=== ${callId}\n` + __r.transcript.map((l) => '  ' + l.replace(/^read=/, '').replace(/=val_\d+.*$/, '').slice(0, 400)).join('\n'));
  return __r;
}
async function drive0(callId, script, phone = '0501234567') {
  globalThis.__mockSpeech = [];
  let si = 0;
  const transcript = [];
  const hit = async (params) => {
    const q = new URLSearchParams({ ApiCallId: callId, ApiPhone: phone, ApiDID: '035551234', ApiExtension: '1', ...params });
    return (await fetch(`${base}&${q}`)).text();
  };
  let resp = await hit({});
  for (let step = 0; step < 500; step++) {
    transcript.push(resp);
    const readSeg = resp.split('&').find((x) => x.startsWith('read='));
    if (!readSeg) break;
    const opts = readSeg.slice(readSeg.lastIndexOf('=') + 1).split(',');
    let value;
    if (opts[2] === 'record') {
      const speech = script[si++];
      globalThis.__mockSpeech.push(speech);
      value = '/ApiRecords/q1';
    } else if (opts[5] !== 'EmailKeyboard' && opts[11] === 'Ok' && opts[12] === 'None') {
      value = 'None'; // המתנה או הקראה - אין הקשה
    } else {
      value = script[si++];
      if (value === undefined) { transcript.push('!! התסריט נגמר'); break; }
    }
    resp = await hit({ [opts[0]]: value });
  }
  return { transcript, used: si, total: script.length };
}
const said = (t, s) => t.some((l) => l.includes(s));
const ended = (t) => t.some((l) => /(go_to_folder=|g-)hangup/.test(l) && !l.includes('read='));

// ---- שיחה א: צ'אט, חיפוש, אתר, ואז מייל כשעדיין לא רשום -> הרשמה ----
const A = await drive('callA', [
  '3', 'מה זה אבטיח', 'די',
  '5', '1', 'אבטיח', 'תיכנס לראשון', 'תסכם לי', 'תחזור אחורה', 'די',
  '2', 'example.com', 'תחזור', '0', '0',
  '1', '2', 'david@example.com', '1',   // מייל -> הקשת כתובת -> אישור שליחה
  '0',
]);
check('שיחה א: כל ההקשות נצרכו והשיחה נותקה כראוי', A.used === A.total && ended(A.transcript));
check('שיחה א: הופעל מצב המתנה עם מוזיקה', /רגע|שנייה|בודק/.test(A.transcript.join(' ')) && said(A.transcript, 'h-ztomao'));
check('שיחה א: כתובת המייל הוקראה אות אחר אות', said(A.transcript, 'a-david') && said(A.transcript, 'שטרודל'));
check('שיחה א: אין הודעת תקלה', !said(A.transcript, 'תקלה'));

// ---- המייל עם הקישור ----
const em = (globalThis.__mockEmails || [])[0];
check('נשלח מייל עם קישור לכתובת שהוקשה', em?.to === 'david@example.com' && /\/connect\?t=/.test(em?.link || ''));
const link = em.link.replace(/^https?:\/\/[^/]+/, root);
const p1 = await fetch(link);
const h1 = await p1.text();
check('דף החיבור נפתח ומציג כפתור חיבור לג׳ימייל', p1.status === 200 && h1.includes('/auth/google?s='));
const p1b = await fetch(link);
check('הקישור חד-פעמי (שימוש שני נדחה)', p1b.status === 400);
const sid = decodeURIComponent(h1.match(/auth\/google\?s=([^"]+)"/)[1]);
const redir = await fetch(`${root}/auth/google?s=${encodeURIComponent(sid)}`, { redirect: 'manual' });
check('מעבר לגוגל עם state', redir.status === 302 && redir.headers.get('location').includes('accounts.google.com') && redir.headers.get('location').includes('state='));
const cb = await fetch(`${root}/auth/google/callback?code=mock&state=${encodeURIComponent(sid)}`);
check('חזרה מגוגל מסתיימת בהצלחה', cb.status === 200 && (await cb.text()).includes('חובר'));
const bad = await fetch(`${root}/auth/google/callback?code=mock&state=bogus`);
check('state לא מוכר נדחה', bad.status === 400);

// ---- שיחה ב: עכשיו המייל עובד ישירות ----
const B = await drive('callB', ['1', '1', '2', '2', 'תודה רבה', '1', '3', '0']);
check('שיחה ב: המייל עובד ללא הרשמה נוספת', B.used === B.total && ended(B.transcript) && said(B.transcript, '2 מיילים חדשים'));
check('שיחה ב: תשובה נשלחה דרך הג׳ימייל', (globalThis.__mockSent || []).some((x) => x.via === 'gmail' && x.body === 'תודה רבה'));

// ---- חיבור בהקשה: כתובת + סיסמת אפליקציה ----
const C = await drive('callC', ['6', '2', '3', '1', 'dina@gmail.com', 'abcdefghijklmnop', '0', '0']);
const acc = (await import('../src/users.js')).getAppAccount('0501234567');
check('חיבור בהקשה: כתובת וסיסמת אפליקציה נשמרו (מוצפן)', C.used === C.total && acc?.user === 'dina@gmail.com' && acc?.pass === 'abcdefghijklmnop' && !fs.readFileSync(path.join(process.env.DATA_DIR || '.', 'users.json'), 'utf8').includes('abcdefghijklmnop'));

// ---- התאמה אישית ----
const D = await drive('callD', ['6', '3', 'קוראים לי משה', '0', '3', 'תזכור שאני גר בירושלים', 'מה זה', 'די', '0']);
const prefs = (await import('../src/users.js')).getPrefs('0501234567');
check('התאמה אישית: נשמר מהאיזור האישי ומ"תזכור" בשיחה', ended(D.transcript) && prefs.includes('קוראים לי משה') && prefs.includes('אני גר בירושלים'));

// ---- פורום: חיבור חשבון מאתר הניהול, קריאה ותגובה בקו ----
{
  const crypto = await import('crypto');
  const salt = crypto.randomBytes(16);
  process.env.ADMIN_HASH = `${salt.toString('hex')}:${crypto.scryptSync('pass12345', salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
  const lg = await fetch(`${root}/admin/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ u: 'יהונתן', p: 'pass12345' }) });
  const cookie = (lg.headers.get('set-cookie') || '').split(';')[0];
  const post = (o) => fetch(`${root}/admin/site-account`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(o) });
  const bad = await post({ p: '0501234567', host: 'mitmachim.top', u: 'yodea', pw: 'wrong' });
  check('פורום: סיסמה שגויה נדחית ולא נשמרת', decodeURIComponent(bad.headers.get('location') || '').includes('נכשל') && !(await import('../src/users.js')).getSiteAccount('0501234567', 'mitmachim.top'));
  const ok = await post({ p: '0501234567', host: 'mitmachim.top', u: 'yodea', pw: 'goodpass' });
  check('פורום: חיבור החשבון מאתר הניהול', decodeURIComponent(ok.headers.get('location') || '').includes('מחובר') && !fs.readFileSync(path.join(process.env.DATA_DIR, 'users.json'), 'utf8').includes('goodpass'));
  const F = await drive('callF', ['5', '3', 'תפתח 1', 'תגיב שתודה רבה על העזרה', '1', 'צ׳אטים', '', '', '0', '0', '0']);
  check('פורום: נכנס בחשבון, הקריא נושא ופרסם תגובה אחרי אישור', said(F.transcript, 'בחשבון יודע ומייבין') && said(F.transcript, 'מישהו יודע איך מתקינים') && globalThis.__forum.posted.includes('תודה רבה על העזרה'));
  check('פורום: רשימת צ׳אטים מוקראת', said(F.transcript, 'שמעון') && F.used === F.total && ended(F.transcript));
}

// ---- תומכי הקו: תרומת מפתח עם מספר, הטבות ומכסה ----
{
  const { setSetting } = await import('../src/rules.js');
  setSetting('dailyLimit', 1);
  const G = await drive('callG', ['3', 'שאלה ראשונה', 'שאלה שנייה', '0']);
  check('מכסה: נעצר אחרי המכסה, בלי שום פרסומת לתומכים', said(G.transcript, 'הגעת למכסת') && !said(G.transcript, 'תומכי'));
  const don = await fetch(`${root}/donate`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ k: 'gsk_good1234567890123456789012', phone: '050-1234567', ok: '1' }) });
  check('תרומה: מפתח עם מספר טלפון נקלט', don.status === 200 && (await don.text()).includes('על שם המספר'));
  const H = await drive('callH', ['3', 'שאלה ראשונה', 'שאלה שנייה', 'די', '0']);
  check('תומך: בלי מכסה, והברכה לא מזכירה תומכים', !said(H.transcript, 'תומכי') && !said(H.transcript, 'הגעת למכסת') && H.used === H.total);
  const P6 = await drive('callP6', ['6', '0', '0']);
  check('הגדרות: בלי "הג׳ימייל שלך מחובר" ובלי תומכי הקו', said(P6.transcript, 'הגדרות') && !said(P6.transcript, 'מחובר') && !said(P6.transcript, 'תומכי') && P6.used === P6.total);
  setSetting('dailyLimit', 0);
}

// ---- איזור אישי באתר: קוד מהקו, כניסה, הוספת זיכרון ----
{
  const W = await drive('callW', ['6', '7', '0', '0']);
  const m = W.transcript.join(' ').match(/הקוד שלך הוא[:,]? ((?:\d, ){5}\d)/);
  const code = m ? m[1].replace(/\D/g, '') : '';
  check('אתר אישי: הקו מקריא קוד בן 6 ספרות', code.length === 6);
  const bad = await fetch(`${root}/my/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ phone: '0501234567', code: '000000' }) });
  check('אתר אישי: קוד שגוי נדחה', (bad.headers.get('location') || '').includes('e=wrong'));
  const ok = await fetch(`${root}/my/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ phone: '050-1234567', code }) });
  const ck = (ok.headers.get('set-cookie') || '').split(';')[0];
  await fetch(`${root}/my/pref`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ck }, body: new URLSearchParams({ t: 'אוהב תשובות קצרות' }) });
  const pg = await (await fetch(`${root}/my`, { headers: { cookie: ck } })).text();
  check('אתר אישי: כניסה, היסטוריה וזיכרון שנוסף', ck.startsWith('my=') && pg.includes('אוהב תשובות קצרות') && pg.includes('השיחות שלי') && pg.includes('0501234567'));
  const post = (u, o) => fetch(`${root}${u}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ck }, body: new URLSearchParams(o) });
  await post('/my/shortcut', { name: 'דוגמה', url: 'example.com' });
  await post('/my/settings', { length: 'short' });
  const us = (await import('../src/users.js'));
  check('אתר אישי: קיצור והגדרת אורך נשמרו', us.getShortcuts('0501234567')[0]?.url === 'https://example.com' && us.getSettings('0501234567').length === 'short');
  const S = await drive('callS', ['5', '4', '1', 'תחזור', '0', '0']);
  check('קו: נכנסים לאתר דרך קיצור', said(S.transcript, 'נפתח הדף') && S.used === S.total && ended(S.transcript));
  const again = await fetch(`${root}/my/login`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ phone: '0501234567', code }) });
  check('אתר אישי: קוד חד-פעמי', (again.headers.get('location') || '').includes('e='));
}

// (ניהול בקו הוסר: אין יותר פיקוח על המתקשרים)

// ---- סיסמה קבועה ואתר צוות נפרד ----
{
  const us = await import('../src/users.js');
  const ad = await import('../src/admin.js');
  ad.addStaff('0521111111', 'דוד');
  us.setWebPassword('0521111111', 'staffpass1');
  const F = (u, o, ck = '') => fetch(`${root}${u}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ck }, body: new URLSearchParams(o) });
  const sl = await F('/staff/login-code', { phone: '0521111111', code: 'staffpass1' });
  const sck = (sl.headers.get('set-cookie') || '').split(';')[0];
  check('צוות: כניסה לאתר הצוות עם סיסמה קבועה', sck.startsWith('stf=') && (sl.headers.get('location') || '') === '/staff');
  const sp = await (await fetch(`${root}/staff`, { headers: { cookie: sck } })).text();
  check('צוות: האתר הנפרד מציג תיקים עם קישורים ל-/staff', sp.includes('אתר צוות הפיקוח') && sp.includes('href="/staff/p/') && !sp.includes('href="/admin'));
  const sr = await fetch(`${root}/staff/rules`, { headers: { cookie: sck } });
  check('צוות: אין גישה להוראות ל-AI', sr.status === 403);
  const al = await F('/admin/login-code', { phone: '0521111111', code: 'staffpass1' });
  check('צוות: אי אפשר להיכנס לאתר המנהל', (al.headers.get('location') || '').includes('e=1'));
  const ml = await F('/my/login', { phone: '0521111111', code: 'staffpass1' });
  check('סיסמה קבועה: נכנסים גם לאיזור האישי', (ml.headers.get('set-cookie') || '').startsWith('my='));
}

// ---- אתר אחד לכולם: הרשמה וכניסה שמפנה כל אחד למקום שלו ----
{
  const us = await import('../src/users.js');
  const ad = await import('../src/admin.js');
  const P = (u, o) => fetch(`${root}${u}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(o) });
  const home = await (await fetch(`${root}/`)).text();
  check('דף ראשי: טופס כניסה אחד עם הרשמה וחיבור גוגל', home.includes('action="/login"') && home.includes('/register') && home.includes('/google'));
  const code = us.createWebCode('0533333333');
  const reg = await P('/register', { phone: '0533333333', code, user: 'משה כהן', pw: 'moshe123', pw2: 'moshe123' });
  check('הרשמה: עם קוד מהקו, שם משתמש וסיסמה', (reg.headers.get('location') || '').includes('ok=1') && us.findPhoneByUsername('משה כהן') === '533333333');
  const taken = await P('/register', { phone: '0544444444', code: us.createWebCode('0544444444'), user: 'משה כהן', pw: 'abcdef1', pw2: 'abcdef1' });
  check('הרשמה: שם תפוס נדחה', (taken.headers.get('location') || '').includes('e=taken'));
  const lu = await P('/login', { id: 'משה כהן', pw: 'moshe123' });
  check('כניסה: משתמש רגיל מגיע לאיזור האישי', lu.headers.get('location') === '/my' && (lu.headers.get('set-cookie') || '').startsWith('my='));
  ad.addStaff('0533333333', 'משה');
  const ls = await P('/login', { id: '0533333333', pw: 'moshe123' });
  check('כניסה: צוות פיקוח מגיע לאתר הצוות', ls.headers.get('location') === '/staff' && (ls.headers.get('set-cookie') || '').startsWith('stf='));
  ad.removeStaff('0533333333');
  const lo = await P('/login', { id: 'יהונתן', pw: 'pass12345' });
  check('כניסה: מנהל הקו מגיע לאתר המנהלים', lo.headers.get('location') === '/admin' && (lo.headers.get('set-cookie') || '').startsWith('adm='));
  const bad = await P('/login', { id: 'משה כהן', pw: 'nope' });
  check('כניסה: סיסמה שגויה נדחית', (bad.headers.get('location') || '').includes('e=1'));
  const dn = await (await fetch(`${root}/donate`)).text();
  check('דף מפתח: רק מפתח ומספר טלפון', dn.includes('name="k"') && dn.includes('name="phone"') && !dn.includes('הטבות'));
}

// ---- שיחה רציפה ופורום בטלפון ----
{
  const R = await drive('callR', ['3', 'מה זה אבטיח', 'מה זה מלון', 'די', '0']);
  check('שיחה רציפה: שתי שאלות ברצף בלי תפריט באמצע', R.used === R.total && !said(R.transcript, 'לשאלה נוספת') && said(R.transcript, 'חוזרים לתפריט'));
  const us = await import('../src/users.js');
  us.removeSiteAccount('0501234567', 'mitmachim.top');
  const FC = await drive('callFC', ['6', '2', '2', '1', 'yodea@example.com', 'goodpass', '0', '0']);
  check('פורום: חיבור החשבון דרך הטלפון', said(FC.transcript, 'החשבון חובר בהצלחה') && us.getSiteAccount('0501234567', 'mitmachim.top')?.username === 'yodea@example.com');
}

// ---- חיבור גוגל דרך סקריפט ----
{
  const us = await import('../src/users.js');
  const gs = await import('../src/gscript.js');
  const secret = us.gsSecret('0501234567', gs.newSecret);
  globalThis.__gscript = (action, args) => ({ ping: 'me@gmail.com', unread: [{ id: 'm1', from: 'רבקה <r@x.com>', subject: 'שלום', text: 'מה שלומך' }], events: [{ title: 'שיעור', start: '2026-11-20T18:00:00+02:00', end: '2026-11-20T19:00:00+02:00', allDay: false }] }[action]);
  check('סקריפט גוגל: קוד עם מפתח אישי', gs.scriptCode(secret).includes(secret) && secret.length > 15);
  us.setGScript('0501234567', 'https://script.google.com/macros/s/abc/exec', 'me@gmail.com');
  const prov = gs.mailProvider('u', secret);
  const un = await prov.unread(5);
  check('סקריפט גוגל: מייל דרך הסקריפט', un[0].from === 'רבקה' && un[0].fromAddr === 'r@x.com');
  const QA = await drive('callQa', ['3', 'מה השעה', 'איזה יום היום', 'די', '0']);
  check('תשובות מיידיות: שעה ויום', said(QA.transcript, 'השעה') && said(QA.transcript, 'היום יום'));
  const QC = await drive('callQc', ['3', 'תדבר לאט', 'עזרה', 'תדבר בקצב רגיל', 'די', '0']);
  check('פקודות מהירות: מהירות דיבור ועזרה', said(QC.transcript, 'אדבר לאט') && said(QC.transcript, 'חזרתי לקצב רגיל'));
  const QV = await drive('callQv', ['3', 'איזה קולות יש', 'תחליף קול', 'די', '0']);
  check('קולות: רשימה והחלפה בקול', (said(QV.transcript, 'קולות') || said(QV.transcript, 'קול אחד')) && (said(QV.transcript, 'עברתי ל') || said(QV.transcript, 'קול אחד')));
  {
    const { quickRoute } = await import('../src/ai.js');
    check('ניתוב מהיר: פקודות ברורות', quickRoute('תקריא לי את המיילים החדשים')?.action === 'mail' && quickRoute('תוסיף משימה לקנות חלב')?.title === 'לקנות חלב' && quickRoute('מה מזג האוויר בצפת')?.city === 'צפת' && quickRoute('תחפש מתמחים טופ') === null && quickRoute('תחפש מתמחים טופ ותיכנס לשם')?.enter === true);
  }
  const RG = await drive('callRg', ['3', 'תירשם למתמחים טופ', '1', 'משה כהן', '1', 'moshe@example.com', '1', 'goodpass', 'goodpass', '1', 'די', '0'], '0507654321');
  check('הרשמה לפורום בטלפון: שם, מייל, סיסמה והתחברות', said(RG.transcript, 'נרשמת בהצלחה') && !!users2.getSiteAccount('0507654321', 'mitmachim.top'));
  const AC = await drive('callAc', ['3', 'מה מחובר אצלי', 'תקבע לי סיסמה', 'newpass1', 'newpass1', 'תשכח הכל', '1', 'די', '0']);
  check('ניהול חשבון בקול: סטטוס, סיסמה ומחיקת זיכרון', said(AC.transcript, 'חשבון גוגל') && said(AC.transcript, 'הסיסמה נקבעה') && users2.checkWebPassword('0501234567', 'newpass1'));
  const XT = await drive('callXt', ['3', 'כמה זה 15 כפול 7', 'תרשום לי פתק לקנות חלב', 'תוסיף לרשימת קניות לחם', 'תקריא את רשימת הקניות', 'תקריא את הפתקים', 'די', '0']);
  check('יכולות חדשות: מחשבון, פתקים ורשימת קניות', said(XT.transcript, '105') && said(XT.transcript, 'רשמתי פתק') && said(XT.transcript, 'לחם'));
  const SR = await drive('callSr', ['5', '1', 'אבטיח', 'תקריא תוצאות', 'תסכם את הראשון', 'עוד תוצאות', 'די', '0']);
  check('חיפוש: הקראת תוצאות, סיכום תוצאה ועוד תוצאות', said(SR.transcript, 'מאתר') && SR.transcript.length > 5);
  const { isNewsQuery } = await import('../src/ai.js');
  check('חיפוש חדשות מזוהה', isNewsQuery('תחפש חדשות על הבחירות') && !isNewsQuery('מה זה אבטיח'));
  // פקודות קוליות על שירותי גוגל דרך הפעולה הכללית api
  globalThis.__gscript = (action, args) => {
    if (action === 'unread') return [{ id: 'm1', from: 'דוד <d@x.com>', subject: 'פגישה מחר', text: 'נפגשים בשעה עשר' }, { id: 'm2', from: 'משה <m@x.com>', subject: 'שלום', text: 'מה נשמע' }];
    if (action === 'reply' || action === 'markRead') return true;
    if (action === 'replyAudio' || action === 'sendAudio' || action === 'send' || action === 'sendRich') { (globalThis.__audioSent ||= []).push({ action, ...args }); return true; }
    if (action !== 'api') return undefined;
    const u = String(args.url);
    if (u.includes('gmail/v1/users/me/messages/send')) { (globalThis.__gmailSent ||= []).push(Buffer.from(args.body.raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); return { status: 200, data: { id: 'sent1' } }; }
    if (u.includes('/permissions')) { (globalThis.__shared ||= []).push(u); return { status: 200, data: {} }; }
    if (u.includes('drive/v3/files') && decodeURIComponent(u).includes('חוזה')) return { status: 200, data: { files: [{ id: 'f1', name: 'חוזה שכירות.pdf' }] } };
    if (u.endsWith('/people/me?personFields=names')) return { status: 200, data: { resourceName: 'people/111' } };
    if (u.includes('/people/222')) return { status: 200, data: { names: [{ displayName: 'שמעון לוי' }] } };
    if (u.includes('chat.googleapis.com')) {
      if (u.includes('attachments:upload')) {
        if (globalThis.__noRawUpload || !args.raw) return { status: 400, data: { error: 'no body' } };
        (globalThis.__chatUploads ||= []).push(Buffer.from(args.raw, 'base64').toString('utf8'));
        return { status: 200, data: { attachmentDataRef: { resourceName: 'up1', attachmentUploadToken: 'tok1' } } };
      }
      if (u.includes('/media/') && args.b64) return { status: 200, size: 8, b64: Buffer.from('ID3-mock').toString('base64') };
      if (u.includes('spaces:findDirectMessage')) return { status: 200, data: { name: 'spaces/C' } };
      if (u.includes('/spaceReadState')) return { status: 200, data: { lastReadTime: '2020-01-01T00:00:00Z' } };
      if (u.includes('/spaces?')) return { status: 200, data: { spaces: [{ name: 'spaces/A', spaceType: 'DIRECT_MESSAGE', lastActiveTime: new Date().toISOString() }, { name: 'spaces/B', spaceType: 'SPACE', displayName: 'העבודה', lastActiveTime: '2021-01-01T00:00:00Z' }] } };
      if (u.includes('/members')) return { status: 200, data: { memberships: [{ member: { name: 'users/111' } }, { member: { name: 'users/222' } }] } };
      if (u.includes('/messages') && args.method === 'post') { (globalThis.__chatSent ||= []).push(args.body.text); if (args.body.attachment) (globalThis.__chatAttach ||= []).push(args.body); return { status: 200, data: {} }; }
      if (u.includes('/messages')) return { status: 200, data: { messages: [...(globalThis.__chatAudioIn ? [{ text: '', sender: { name: 'users/222' }, createTime: new Date().toISOString(), attachment: [{ contentType: 'audio/mpeg', contentName: 'voice.mp3', attachmentDataRef: { resourceName: 'media-ref-1' } }] }] : []), { text: 'מתי נפגשים', sender: { name: 'users/222' }, createTime: new Date().toISOString() }, { text: 'שלום שמעון', sender: { name: 'users/111' }, createTime: '2021-01-01T00:00:00Z' }] } };
    }
    if (u.includes('/tasks/v1/')) return { status: 200, data: args.method === 'get' ? { items: [{ id: 't1', title: 'לקנות חלב' }] } : {} };
    if (u.includes('gmail.googleapis.com') && u.includes('?maxResults')) return { status: 200, data: { messages: [{ id: 'g1' }] } };
    if (u.includes('gmail.googleapis.com')) return { status: 200, data: { snippet: 'החשבונית מצורפת', payload: { headers: [{ name: 'From', value: 'חברת חשמל <a@b.com>' }, { name: 'Subject', value: 'חשבונית' }] } } };
    if (u.includes('sheets.googleapis.com')) return { status: 200, data: { values: [['שם', 'סכום'], ['חשמל', '300']] } };
    if (u.includes('/drive/v3/files') && decodeURIComponent(u).includes('spreadsheet')) return { status: 200, data: { files: [{ id: 's1', name: 'הוצאות' }] } };
    if (u.includes('/drive/v3/files')) return { status: 200, data: { files: [{ name: 'מצגת חגים' }] } };
    if (u.includes('people.googleapis.com')) return { status: 200, data: { results: [{ person: { names: [{ displayName: 'דוד כהן' }], phoneNumbers: [{ value: '050-123-4567' }], emailAddresses: [{ value: 'david@example.com' }] } }] } };
    if (u.includes('/youtube/v3/playlists')) return { status: 200, data: { items: [{ snippet: { title: 'שיעורים' } }] } };
    return { status: 404, data: {} };
  };
  const GV = await drive('callGv', ['3', 'מה ברשימת המשימות שלי', 'תוסיף משימה לקנות חלב', 'אילו מצגות יש לי', 'מה המספר של דוד', 'אילו רשימות השמעה יש לי', 'די', '0']);
  const GW = await drive('callGw', ['3', 'סיימתי את המשימה לקנות חלב', 'תקריא את הגיליון הוצאות', 'די', '0']);
  check('גוגל בקול: סימון משימה וקריאת גיליון', said(GW.transcript, 'בוצעה') && said(GW.transcript, 'חשמל'));
  const GM = await drive('callGm', ['3', 'תקריא לי את המיילים החדשים', 'תקריא את המייל 1', 'תענה למייל 1 אני אגיע', '1', 'די', '0']);
  check('מיילים מתוך השיחה: הקראה, פתיחה ומענה', said(GM.transcript, 'פגישה מחר') && said(GM.transcript, 'נפגשים בשעה עשר') && said(GM.transcript, 'התשובה נשלחה'));
  const GS2 = await drive('callGs2', ['3', 'תחפש במיילים חשבונית', 'די', '0']);
  check('חיפוש במיילים', said(GS2.transcript, 'חברת חשמל') && said(GS2.transcript, 'החשבונית מצורפת'));
  // גוגל צ'אט בתפריט: בכניסה מוקרא מיד מה שחדש, תשובה מוכנה, המתנה לתשובה, והשיחה הבאה
  const CH = await drive('callCh', ['4', '2', '1', '6', '5', '0', '0', '0']);
  check('צ׳אט: בכניסה אומר כמה שיחות חדשות ומאיפה', said(CH.transcript, 'שיחות חדשות') && said(CH.transcript, 'שמעון לוי') && said(CH.transcript, 'העבודה'));
  check('צ׳אט: מקריא רק את החדש, עם מי כתב ומתי', said(CH.transcript, 'שמעון לוי, עכשיו') && said(CH.transcript, 'מתי נפגשים') && !said(CH.transcript, 'שלום שמעון'));
  check('צ׳אט: תשובה מוכנה נשלחה, ואחרי זה "נשלח" בלי להקריא הכל מחדש', (globalThis.__chatSent || []).includes('תודה, קיבלתי') && said(CH.transcript, 'נשלח'));
  check('צ׳אט: מחכה לתשובה ועובר לשיחה הבאה', said(CH.transcript, 'מחכה לתשובה') && said(CH.transcript, 'בקבוצה העבודה') && CH.used === CH.total && ended(CH.transcript));
  // הקלטה רגילה בצ'אט: קובץ שמע מצורף, עם התמלול
  const CRN = await drive('callCrn', ['4', '7', 'הקלטה רגילה', '0', '0', '0']);
  const att = (globalThis.__chatAttach || [])[0];
  check('צ׳אט: הקלטה נשלחת כקובץ שמע רגיל עם התמלול', att?.attachment?.[0]?.attachmentDataRef?.resourceName === 'up1' && String(att.text).startsWith('🎤 הודעה קולית') && (globalThis.__chatUploads || [])[0]?.includes('RIFF-mock') && (globalThis.__chatUploads || [])[0]?.includes('multipart') === false && CRN.used === CRN.total && ended(CRN.transcript));
  // הודעה קולית שהתקבלה בצ'אט מושמעת בטלפון
  globalThis.__chatAudioIn = true;
  const { cfg: cfgT } = await import('../src/config.js');
  const oldTok = cfgT.yemotToken;
  cfgT.yemotToken = '0771111111:pw';
  const CAI = await drive('callCai', ['4', '0', '0', '0']);
  cfgT.yemotToken = oldTok;
  globalThis.__chatAudioIn = false;
  check('צ׳אט: הודעה קולית שהתקבלה מושמעת בקו', said(CAI.transcript, 'ההודעה הקולית של שמעון לוי') && (globalThis.__ymUploads || []).some((x) => x.includes('ca_')) && CAI.used === CAI.total && ended(CAI.transcript));
  // חיבור ישן שלא תומך בהעלאה: נשלח קישור לשמיעה במקום
  globalThis.__noRawUpload = true;
  const CR = await drive('callCr', ['4', '7', 'הקלטה של בדיקה', '0', '0', '0']);
  globalThis.__noRawUpload = false;
  const vm = (globalThis.__chatSent || []).find((x) => String(x).startsWith('🎤 הודעה קולית') && String(x).includes('/a/'));
  const vid = String(vm || '').match(/\/a\/([\w-]{16})/)?.[1];
  const vpage = vid ? await fetch(`${root}/a/${vid}`) : null;
  const vwav = vid ? await fetch(`${root}/a/${vid}/audio.wav`).then((r) => r.text()) : '';
  check('צ׳אט: הודעה קולית נשלחת עם קישור לשמיעה, והקישור מנגן את ההקלטה', !!vid && vpage?.status === 200 && (await vpage.text()).includes('<audio') && vwav === 'RIFF-mock' && CR.used === CR.total && ended(CR.transcript));
  check('הודעה קולית: קישור לא קיים לא נפתח', (await fetch(`${root}/a/AAAAAAAAAAAAAAAA`)).status === 404 && (await fetch(`${root}/a/..%2F..%2Fusers/audio.wav`)).status === 404);
  // סמלונים: מתפריט בהקשה, בפקודה קולית, ובתוך הודעה מוכתבת
  const CE = await drive('callCe', ['4', '8', '2', '0', '0', '0']);
  const CE2 = await drive('callCe2', ['4', '9', 'תשלח לו אימוג׳י לייק', '1', '0', '0', '0']);
  const CD = await drive('callCd', ['4', '1', 'אני מגיע', '3', '6', '1', '0', '0', '0']);
  const sent = globalThis.__chatSent || [];
  check('צ׳אט: סמלונים בהקשה, בדיבור ובתוך הודעה', sent.includes('❤️') && sent.includes('👍') && sent.includes('אני מגיע 👌') && [CE, CE2, CD].every((x) => x.used === x.total && ended(x.transcript)) && said(CD.transcript, 'סמלון מעולה'));
  {
    const { emojify, spokenEmoji } = await import('../src/emoji.js');
    check('סמלונים: דיבור הופך לסמלון, ו"תודה" לבד נשארת מילה', emojify('לב') === '❤️' && emojify('תודה') === 'תודה' && emojify('אני מגיע אימוג׳י לב') === 'אני מגיע ❤️' && emojify('שלום סמיילי צוחק') === 'שלום 😂');
    check('סמלונים: הודעה שהתקבלה מוקראת עם שם הסמלון', spokenEmoji('מגיע ❤️❤️👍').includes('לב ולייק') && spokenEmoji('😂😂') === 'סמלון צחוק.' && spokenEmoji('סתם 🦄 משהו') === 'סתם משהו');
  }
  // תשובה בפקודה קולית אחת: "תענה לו שאני מגיע"
  const CV = await drive('callCv', ['4', '9', 'תענה לו שאני מגיע בעוד חמש דקות', '1', '0', '0', '0']);
  check('צ׳אט: "תענה לו ש..." שולח את התוכן אחרי אישור', (globalThis.__chatSent || []).includes('אני מגיע בעוד חמש דקות') && CV.used === CV.total && ended(CV.transcript));
  // פתיחת שיחה לפי שם של איש קשר
  const CN = await drive('callCn', ['4', '0', '9', 'דוד', '3', '0', '0', '0']);
  check('צ׳אט: פתיחת שיחה לפי שם מאנשי הקשר', said(CN.transcript, 'שיחה לפי שם') && !said(CN.transcript, 'לא מצאתי שיחה') && CN.transcript.filter((l) => l.includes('מתי נפגשים')).length >= 3 && CN.used === CN.total && ended(CN.transcript));
  // מענה למייל עם ההקלטה עצמה כקובץ מצורף
  const MA = await drive('callMa', ['1', '2', '3', 'הקלטה', '3', '0']);
  const au = (globalThis.__audioSent || []).find((x) => x.action === 'replyAudio');
  check('מייל: מענה בהקלטה מצורפת', au?.id === 'm1' && Buffer.from(au.b64, 'base64').toString() === 'RIFF-mock' && said(MA.transcript, 'נשלח') && MA.used === MA.total);
  // מייל חדש בהקשת כתובת ודיבור שהופך לטקסט
  const MN = await drive('callMn', ['1', '7', '2', 'a@b.com', 'נושא חשוב', '2', 'תוכן המייל', '1', '3', '3', '0']);
  const sn = (globalThis.__audioSent || []).find((x) => x.action === 'send');
  check('מייל חדש: כתובת בהקשה ותוכן בדיבור', sn?.to === 'a@b.com' && sn.body === 'תוכן המייל' && sn.subject === 'נושא חשוב' && said(MN.transcript, 'נשלח'));
  // עוזר AI שמבצע פעולות בצ'אט
  const CA = await drive('callCa', ['3', 'מה יש לי בצאט', 'תקריא את הצאט עם שמעון', 'תשלח בצאט לשמעון אני בדרך', '1', 'די', '0']);
  check('עוזר AI: רשימת צ׳אטים, הקראה ושליחה אחרי אישור', said(CA.transcript, 'שמעון לוי') && said(CA.transcript, 'מתי נפגשים') && (globalThis.__chatSent || []).includes('אני בדרך'));
  check('מייל: מייל קצר מוקרא מיד עם הכותרת, ואחרי מענה עוברים לבא', said(MA.transcript, 'נפגשים בשעה עשר') && MA.transcript.filter((l) => l.includes('פגישה מחר')).length === 1);
  const SL = await drive('callSl', ['E', 'תקריא לי את המיילים', '3', '3', '0']);
  check('תפריט ראשי: בלי הקשה אפשר פשוט לדבר', said(SL.transcript, 'אפשר גם פשוט לומר') && said(SL.transcript, 'מיילים חדשים') && SL.used === SL.total && ended(SL.transcript));
  check('צ׳אט: אחרי הפעם הראשונה התפריט קצר, ואחרי שליחה מציע לחכות לתשובה', said(CH.transcript, 'נשלח, לחכות לתשובה 6') && CH.transcript.filter((l) => l.includes('סמלון 8')).length === 1);
  // סיכום AI של מייל, ופקודה קולית בתפריט המייל
  const SU = await drive('callSu', ['1', '4', '3', '3', '0']);
  check('מייל: סיכום קצר', said(SU.transcript, 'בקצרה') && SU.used === SU.total);
  const VC = await drive('callVc', ['1', '9', 'תענה לו', '1', '2', '3', '0']);
  check('מייל: פקודה קולית "תענה" ותשובה מוכנה', said(VC.transcript, 'נשלח') && VC.used === VC.total && ended(VC.transcript));
  // פקודה קולית מהתפריט הראשי עוברת לעוזר שמבצע פעולות
  const MV = await drive('callMv', ['9', 'תקריא לי את המיילים החדשים', 'די', '0']);
  check('תפריט ראשי: פקודה קולית מקריאה את המיילים', said(MV.transcript, 'פגישה מחר') && MV.used === MV.total && ended(MV.transcript));
  // סיכום מהיר של המיילים
  const BR = await drive('callBr', ['2', '0', '0']);
  check('סיכום מהיר: מה צריך תשומת לב, עם כל המיילים', said(BR.transcript, 'תשומת לב') && said(BR.transcript, 'פגישה מחר') && BR.used === BR.total && ended(BR.transcript));
  // מייל מלא מהעוזר: נמען לפי שם, שורות, וקובץ מהדרייב
  const RM = await drive('callRm', ['3', 'תכתוב לדוד מייל בס"ד שורה חדשה שלום שורה חדשה מצורף החוזה ותצרף את חוזה', '1', 'די', '0']);
  const mime = (globalThis.__gmailSent || [])[0] || '';
  const part = (type) => { const m = mime.split(`Content-Type: ${type}; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n`)[1]; return m ? Buffer.from(m.split('\r\n')[0], 'base64').toString('utf8') : ''; };
  const plain = part('text/plain');
  check('עוזר: מייל מלא עם שורות וקובץ מהדרייב כקישור', mime.includes('To: david@example.com') && plain.split('\n')[0] === 'בס"ד' && plain.split('\n')[1] === 'שלום' && plain.includes('חוזה שכירות.pdf') && part('text/html').includes('dir="rtl"') && (globalThis.__shared || []).some((u) => u.includes('/files/f1/permissions')) && said(RM.transcript, 'שורה ראשונה'));
  // צינתוקים: הפעלה, הרשמה חד פעמית, וצינתוק כשמגיע מייל חדש
  const { cfg: c3 } = await import('../src/config.js');
  c3.yemotToken = '0773202844:1234';
  const TZ = await drive('callTz', ['6', '8', '6', '1']);
  const ya = globalThis.__yemotApi || [];
  const k = us.normPhone('0501234567');
  check('צינתוק: נוצרת שלוחת הרשמה אישית והמתקשר מועבר אליה', ya.some((x) => x.method === 'UploadTextFile' && x.what === `ivr2:tzreg/${k}/ext.ini` && x.contents.includes(`list_tzintuk=ym${k}`)) && TZ.transcript.some((l) => l.includes(`/tzreg/${k}`) && !l.includes('read=')));
  const alerts = await import('../src/alerts.js');
  alerts.onSnapshot(k, [{ id: 'x1' }]);
  alerts.onSnapshot(k, [{ id: 'x1' }, { id: 'x2' }]);
  await new Promise((r) => setTimeout(r, 50));
  check('צינתוק: מייל חדש מצלצל לרשימה האישית', ya.some((x) => x.method === 'RunTzintuk' && x.phones === `tzl:ym${k}` && x.token === '0773202844:1234'));
  check('גוגל בקול: משימות, מצגות, אנשי קשר ויוטיוב', said(GV.transcript, 'לקנות חלב') && said(GV.transcript, 'הוספתי את המשימה') && said(GV.transcript, 'מצגת חגים') && said(GV.transcript, 'דוד כהן') && said(GV.transcript, 'שיעורים'));
  us.removeGScript('0501234567');
  check('סקריפט גוגל: ניתוק', !us.getGScript('0501234567'));
  const s2 = us.gsSecret('0501234567', gs.newSecret);
  const bad = await fetch(`${root}/gs-register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: 'wrong', url: 'https://script.google.com/macros/s/x/exec' }) });
  const good = await fetch(`${root}/gs-register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ secret: s2, url: 'https://script.google.com/macros/s/abc_1/exec', email: 'me@gmail.com' }) });
  check('סקריפט גוגל: נרשם לבד כשפותחים את הקישור, ומפתח שגוי נדחה', bad.status === 403 && good.status === 200 && us.getGScript('0501234567')?.url.endsWith('abc_1/exec'));
  us.removeGScript('0501234567');
}

// ---- חיבור מספר ימות לקו מהדף ----
{
  const r = await fetch(`${root}/line?key=secret`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ sys: '0773202844', pw: '5678', ok: '1' }) });
  const h = await r.text();
  const up = (globalThis.__yemotApi || []).filter((x) => x.method === 'UploadTextFile' && x.what === 'ivr2:ext.ini').pop();
  const env = fs.readFileSync(process.env.ENV_FILE, 'utf8');
  check('חיבור מספר: השלוחה הראשית מוגדרת לקו והטוקן נשמר', h.includes('הקו מחובר') && up?.token === '0773202844:5678' && up.contents.includes('/ivr?key=secret') && up.contents.includes('type=api') && env.includes('YEMOT_TOKEN=0773202844:5678'));
  const no = await fetch(`${root}/line`);
  check('חיבור מספר: הדף סגור בלי המילה הסודית', no.status === 403);
}

// ---- חיבור מספר ימות מהטלפון: רק לבעל הקו ----
{
  const rules = await import('../src/rules.js');
  rules.setSetting('owner', '0501234567');
  const before = (globalThis.__yemotApi || []).length;
  const LN = await drive('callLn', ['6', '8', '7', '0779998877', '4321', '1', '0', '0', '0']);
  const up = (globalThis.__yemotApi || []).slice(before).find((x) => x.method === 'UploadTextFile' && x.what === 'ivr2:ext.ini');
  check('חיבור מספר מהטלפון: בעל הקו מחבר מערכת חדשה', up?.token === '0779998877:4321' && said(LN.transcript, 'הקו מחובר למספר החדש') && LN.used === LN.total);
  rules.setSetting('owner', '');
  const NO = await drive('callNo', ['6', '8', '0', '0', '0']);
  check('חיבור מספר מהטלפון: מוסתר ממי שאינו בעל הקו', !said(NO.transcript, 'לחיבור מספר ימות נוסף'));
}

// ---- דף חיבור חשבון גוגל באתר: מספר טלפון, אישור בגוגל, ואישור אחד בשיחה הבאה ----
{
  const { cfg: c3 } = await import('../src/config.js');
  const oldWeb = c3.gsWebApp;
  c3.gsWebApp = 'https://script.google.com/macros/s/TEST_web/exec';
  const g0 = await fetch(`${root}/google`);
  const bad = await fetch(`${root}/google`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ phone: '12' }) });
  const p1 = await fetch(`${root}/google`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ phone: '050-7654321' }) });
  const ph = await p1.text();
  const lk = ph.match(/href="(https:\/\/script\.google\.com[^"]+)"/)?.[1]?.replace(/&amp;/g, '&') || '';
  const u = new URL(lk || 'https://x/');
  check('דף חיבור גוגל: נפתח, דוחה מספר לא תקין, ונותן קישור לאישור בגוגל', g0.status === 200 && (await g0.text()).includes('מספר הטלפון') && bad.status === 400 && u.searchParams.get('phone') === '507654321' && /^\d{8}$/.test(u.searchParams.get('code') || ''));
  const wrong = await fetch(`${root}/gs-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '507654321', code: '11111111', email: 'x@gmail.com' }) }).then((r) => r.json());
  const ln = await fetch(`${root}/gs-link`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone: '507654321', code: u.searchParams.get('code'), email: 'web@gmail.com' }) }).then((r) => r.json());
  const poll = await fetch(`${root}/gs-poll`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: ln.token }) }).then((r) => r.json());
  check('דף חיבור גוגל: קוד שגוי נדחה, והחיבור ממתין בלי להתנתק', !!wrong.error && !!ln.token && !poll.error && !users2.getGScript('0507654321'));
  const W = await drive('callWeb', ['1', '0'], '0507654321');
  check('דף חיבור גוגל: בשיחה הבאה מאשרים בהקשה 1 והחשבון מחובר', said(W.transcript, 'חובר מהאתר') && users2.getGScript('0507654321')?.email === 'web@gmail.com' && W.used === W.total && ended(W.transcript));
  const W2 = await drive('callWeb2', ['0'], '0507654321');
  check('דף חיבור גוגל: אחרי האישור לא שואלים שוב', !said(W2.transcript, 'חובר מהאתר'));
  users2.removeGScript('0507654321');
  c3.gsWebApp = oldWeb;
}

// ---- מפתח ניהול שני: נשמרת רק טביעת האצבע ----
{
  const crypto = await import('crypto');
  process.env.IVR_KEY2_HASH = crypto.createHash('sha256').update('second-key-123').digest('hex');
  const ok = await fetch(`${root}/line?key=second-key-123`);
  const okH = await ok.text();
  const bad = await fetch(`${root}/line?key=wrong`);
  check('מפתח שני: פותח את דף החיבור, ומפתח שגוי לא', ok.status === 200 && okH.includes('חבר את הקו') && !okH.includes('value="secret"') && bad.status === 403);
  delete process.env.IVR_KEY2_HASH;
}

// ---- דף המפתחות: הרבה מפתחות בבת אחת ----
{
  const no = await fetch(`${root}/keys`);
  check('מפתחות: הדף סגור בלי המילה הסודית', no.status === 403);
  const r = await fetch(`${root}/keys?key=secret`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ keys: 'gsk_good1111111111111111111111\ngsk_good2222222222222222222222, gsk_badkey3333333333333333333', kind: 'auto' }) });
  const h = await r.text();
  const { cfg: c2 } = await import('../src/config.js');
  check('מפתחות: נוספו שני מפתחות טובים ואחד נדחה', h.includes('נוספו 2') && h.includes('1 לא עבדו') && c2.groqKeys.includes('gsk_good2222222222222222222222') && !c2.groqKeys.includes('gsk_badkey3333333333333333333'));
  check('מפתחות: המפתח לא מוצג במלואו', !h.includes('gsk_good1111111111111111111111') && h.includes('…1111'));
}

// ---- קישור חד-פעמי לדף המפתחות ----
{
  const crypto = await import('crypto');
  const tok = 'once-token-abc';
  process.env.IVR_ONCE = `${crypto.createHash('sha256').update(tok).digest('hex')}:${Date.now() + 600000}`;
  const g = await fetch(`${root}/keys?key=${tok}`);
  const gh = await g.text();
  check('חד-פעמי: הדף נפתח בלי רשימת המפתחות ובלי כפתור מחיקה', g.status === 200 && gh.includes('קישור חד-פעמי') && !gh.includes('מחק</button>'));
  const del = await fetch(`${root}/keys/del`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ key: tok, kind: 'groq', tail: '1111' }), redirect: 'manual' });
  check('חד-פעמי: אי אפשר למחוק מפתחות', del.status === 403);
  const bad = await fetch(`${root}/keys`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ key: tok, keys: 'gsk_badkey4444444444444444444', kind: 'auto' }) });
  const bh = await bad.text();
  const p = await fetch(`${root}/keys`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ key: tok, keys: 'gsk_good5555555555555555555555', kind: 'auto' }) });
  const ph = await p.text();
  const again = await fetch(`${root}/keys?key=${tok}`);
  check('חד-פעמי: מפתח לא תקין לא שורף את הקישור, שמירה טובה כן', bh.includes('לא עבדו') && ph.includes('נשמר') && again.status === 403);
  process.env.IVR_ONCE = `${crypto.createHash('sha256').update('old-tok').digest('hex')}:${Date.now() - 1000}`;
  check('חד-פעמי: קישור שפג תוקפו לא נפתח', (await fetch(`${root}/keys?key=old-tok`)).status === 403);
  delete process.env.IVR_ONCE;
}

// ---- אבטחה ----
const t = (u) => fetch(u).then((r) => r.text());
check('מפתח שגוי נחסם', /hangup/.test(await t(`${root}/ivr?key=wrong&ApiCallId=b1&ApiPhone=0501234567&ApiDID=1&ApiExtension=1`)));
check('מספר זר נחסם', /hangup/.test(await t(`${base}&ApiCallId=b2&ApiPhone=0529999999&ApiDID=1&ApiExtension=1`)));
const setupBad = await fetch(`${root}/setup?key=wrong`);
check('דף ההגדרות נעול בלי מפתח נכון', setupBad.status === 403);
const setupOk = await fetch(`${root}/setup`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ key: 'secret', GEMINI_API_KEY: 'k123', YEMOT_TOKEN: '0771111111:pw' }) });
const envTxt = fs.existsSync(process.env.ENV_FILE) ? fs.readFileSync(process.env.ENV_FILE, 'utf8') : '';
check('דף ההגדרות שומר מפתחות בקובץ בהרשאות 600', setupOk.status === 200 && envTxt.includes('GEMINI_API_KEY=k123') && (fs.statSync(process.env.ENV_FILE).mode & 0o777) === 0o600);
const file = path.join(process.env.DATA_DIR, 'users.json');
check('קובץ המשתמשים נשמר בהרשאות 600', (fs.statSync(file).mode & 0o777) === 0o600);

// ---- אתר הניהול: תיקים, הוראות ושיחה עם ה-AI ----
{
  const crypto = await import('crypto');
  const salt = crypto.randomBytes(16);
  process.env.ADMIN_HASH = `${salt.toString('hex')}:${crypto.scryptSync('pass12345', salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
  const form = (o) => ({ method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie }, body: new URLSearchParams(o) });
  let cookie = '';
  const login = await fetch(`${root}/admin/login`, form({ u: 'יהונתן', p: 'pass12345' }));
  cookie = (login.headers.get('set-cookie') || '').split(';')[0];
  check('ניהול: כניסה עם הסיסמה', login.status === 302 && cookie.startsWith('adm='));
  const get = (u) => fetch(`${root}${u}`, { headers: { cookie } }).then((r) => r.text());
  const home = await get('/admin');
  check('ניהול: מספר מלא עם 0 ומופיע פעם אחת בלבד', home.includes('0501234567') && home.split('<b>0501234567</b>').length === 2);
  const folder = await get('/admin/p/501234567');
  check('בלי פיקוח: התיק לא מציג את תוכן השיחות', folder.includes('הפיקוח כבוי') && !folder.includes('מה זה אבטיח'));
  const liveP = await get('/admin/live');
  check('בלי פיקוח: גם השיחות האחרונות לא מוצגות', liveP.includes('הפיקוח כבוי') && !liveP.includes('מה זה אבטיח'));
  await fetch(`${root}/admin/rules/add`, form({ text: 'אל תדבר על ספורט' }));
  check('ניהול: הוראה נשמרה ונכנסת להנחיה של ה-AI', (await get('/admin/rules')).includes('אל תדבר על ספורט') && (await import('../src/rules.js')).rulesPrompt().includes('אל תדבר על ספורט'));
  await fetch(`${root}/admin/chat`, form({ text: 'הוראה: ענה תמיד בקצרה' }));
  const ch = await get('/admin/chat');
  check('ניהול: שיחה עם ה-AI עונה ומוסיפה הוראה', ch.includes('הבנתי') && ch.includes('נוספה הוראה') && (await get('/admin/rules')).includes('ענה תמיד בקצרה'));
  const noAuth = await fetch(`${root}/admin/p/501234567`);
  check('ניהול: תיק לא נפתח בלי כניסה', !(await noAuth.text()).includes('msg bot'));
  const blk = await fetch(`${root}/admin/block`, form({ p: '0501234567', back: '1', reason: 'חיפושים לא ראויים', d: 'week' }));
  check('ניהול: חסימה מתוך התיק חוזרת לתיק', blk.status === 302 && /\/admin\/p\/501234567/.test(blk.headers.get('location') || ''));
  const Bk = await drive('callBk', []);
  check('חסימה: המתקשר שומע את הסיבה ולכמה זמן', said(Bk.transcript, 'נחסם לעוד 7 ימים') && said(Bk.transcript, 'חיפושים לא ראויים'));
  await fetch(`${root}/admin/unblock`, form({ p: '0501234567' }));
  const Ub = await drive('callUb', ['0']);
  check('חסימה: אחרי שחרור אפשר להתקשר', !said(Ub.transcript, 'נחסם'));
}

{
  // חיבור פשוט: עותק קובץ + טלפון + קוד, והסקריפט מסנכרן מול השרת
  const users = await import('../src/users.js');
  const gsm = await import('../src/gscript.js');
  const saved = globalThis.__gscript;
  globalThis.__gscript = null;
  const post = (u, b) => fetch(`${root}${u}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then((r) => r.json());
  const code = users.gsLinkCode('0527777777');
  const bad = await post('/gs-link', { phone: '0527777777', code: '000000', email: 'a@gmail.com' });
  const ok = await post('/gs-link', { phone: '0527777777', code, email: 'a@gmail.com' });
  check('גוגל פשוט: קוד שגוי נדחה, קוד נכון מחבר', !bad.token && !!ok.token && !!users.getGScript('0527777777'));
  await post('/gs-poll', { token: ok.token, snap: { unread: [{ id: 'x1', from: 'דוד <d@x.com>', subject: 'שלום', text: 'טקסט' }], events: [], email: 'a@gmail.com' } });
  const g = users.getGScript('0527777777');
  const un = await gsm.mailProvider(g.url, g.secret).unread(5);
  check('גוגל פשוט: המיילים מגיעים מהסנכרון', un.length === 1 && un[0].from === 'דוד');
  gsm.touch('527777777');
  const pr = gsm.call(g.url, g.secret, 'drive', { q: 'חשבון' });
  const p1 = await post('/gs-poll', { token: ok.token, wait: true });
  const job = p1.jobs[0];
  await post('/gs-poll', { token: ok.token, results: [{ id: job.id, ok: true, data: [{ name: 'חשבון חשמל' }] }] });
  const res = await pr;
  check('גוגל פשוט: בקשה בזמן שיחה מבוצעת ומחזירה תשובה', job.action === 'drive' && res[0].name === 'חשבון חשמל');
  const un2 = await post('/gs-poll', { token: 'wrong' });
  check('גוגל פשוט: מפתח לא מוכר מקבל ניתוק', un2.error === 'unlinked');
  check('גוגל פשוט: קוד הסקריפט תקין', (() => { try { new Function(gsm.templateCode('http://x')); return true; } catch { return false; } })());
  globalThis.__gscript = saved;
}

// תפקידים: ה-AI מותאם למנהל ולצוות הפיקוח
{
  const rl = await import('../src/rules.js');
  const r1 = rl.addRule('אל תדבר על ספורט');
  const own = rl.rulesPrompt('owner');
  const stf = rl.rulesPrompt('staff');
  const usr = rl.rulesPrompt(null);
  check('תפקידים: מנהל מקבל הצעה לדבר בכל זאת', own.includes('מנהל הקו עצמו') && own.includes('רוצה שאני כן אוכל לדבר על זה'));
  check('תפקידים: צוות פיקוח מוכר אבל בלי לעקוף הוראות', stf.includes('צוות הפיקוח') && !stf.includes('רוצה שאני כן אוכל'));
  check('תפקידים: משתמש רגיל מקבל סירוב רגיל', usr.includes('אי אפשר לעזור') && !usr.includes('מנהל הקו עצמו'));
  if (r1) rl.removeRule(r1.id);
}

// היסטוריה: שאלות ותשובות מזווגות
{
  const ad = await import('../src/admin.js');
  ad.logQuery('0526000111', 'שיחה עם AI', 'מה מזג האוויר');
  ad.logAnswer('0526000111', 'שיחה עם AI', 'שמשי');
  ad.logQuery('0526000111', 'שיחה עם AI', 'מה השעה');
  const qa = ad.qaFor('0526000111', 5);
  check('היסטוריה: זוגות שאלה ותשובה, חדש ראשון', qa.length === 2 && qa[1].q === 'מה מזג האוויר' && qa[1].a === 'שמשי' && qa[0].q === 'מה השעה' && qa[0].a === '');
}

// הגנת חיוב: מונה חודשי לקול גוגל
{
  const v = await import('../src/voice.js');
  check('מונה קול: סוגי קולות (WaveNet ו-Standard באותה מכסה)', v.tierOf('he-IL-Wavenet-D') === 'basic' && v.tierOf('he-IL-Chirp3-HD-Puck') === 'chirp' && v.tierOf('he-IL-Standard-D') === 'basic' && v.tierOf('he-IL-Studio-B') === 'blocked');
  check('מונה קול: קול יקר נחסם', v.chargeTts('he-IL-Studio-B', 10) === false);
  const before = v.ttsUsage().basic;
  check('מונה קול: קול רגיל נספר, וגם Standard נספר באותה מכסה', v.chargeTts('he-IL-Wavenet-D', 100) === true && v.chargeTts('he-IL-Standard-D', 50) === true && v.ttsUsage().basic === before + 150);
  check('מונה קול: יחד לא עוברים 3 מיליון', v.chargeTts('he-IL-Standard-D', 2_000_000) === true && v.chargeTts('he-IL-Wavenet-D', 1_500_000) === false);
  check('מונה קול: חריגה מהמכסה נעצרת', v.chargeTts('he-IL-Wavenet-D', 5_000_000) === false);
}

server.close();
console.log(failures ? `\n${failures} בדיקות נכשלו` : '\nכל הבדיקות עברו');
process.exit(failures ? 1 : 0);
