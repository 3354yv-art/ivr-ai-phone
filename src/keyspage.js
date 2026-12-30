// דף המפתחות: מדביקים כמה מפתחות API שרוצים (Groq, Gemini, Cerebras, Google Cloud), כל אחד בשורה.
// הסוג מזוהה לבד, כל מפתח נבדק מול הספק לפני שמירה, והקו מתחלף ביניהם אוטומטית.
// הדף פתוח רק עם המילה הסודית של הקו (IVR_KEY), כמו דף ההגדרות.
import express from 'express';
import { cfg, adminKeyOk, onceOk, useOnce } from './config.js';
import { KINDS, addKeys, keysOf, listKeys, removeKey } from './keys.js';

const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (body) => `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>מפתחות הקו</title>
<style>body{font-family:Arial,sans-serif;background:#f4f6f8;display:flex;justify-content:center;padding:20px}.c{background:#fff;border-radius:12px;padding:24px;max-width:640px;width:100%;box-shadow:0 2px 10px #0002}
textarea{width:100%;box-sizing:border-box;min-height:160px;font-size:15px;padding:10px;direction:ltr}select{font-size:16px;padding:6px}button{background:#1a73e8;color:#fff;border:0;border-radius:6px;padding:10px 22px;font-size:16px;cursor:pointer}
table{width:100%;border-collapse:collapse;margin-top:8px}td,th{border-bottom:1px solid #eee;padding:6px;text-align:right}.del{background:#c62828;padding:4px 10px;font-size:13px}.ok{background:#e6f4ea;padding:10px;border-radius:8px}</style></head><body><div class="c">${body}</div></body></html>`;

const guard = (req, res) => {
  const k = String(req.query.key || req.body?.key || '');
  if (!adminKeyOk(k) && !onceOk(k)) {
    res.status(403).send(page('<p>הקישור לא תקין.</p>'));
    return false;
  }
  return true;
};

function view(ak, msg = '') {
  const once = !adminKeyOk(ak);
  const counts = Object.entries(KINDS).map(([k, name]) => `<li>${esc(name)}: <b>${keysOf(k).length}</b> מפתחות</li>`).join('');
  const rows = once ? '' : listKeys().map((k) => `<tr><td>${esc(KINDS[k.kind] || k.kind)}</td><td dir="ltr">…${esc(k.tail)}</td><td>${new Date(k.t).toLocaleDateString('he-IL')}</td><td><form method="post" action="/keys/del"><input type="hidden" name="key" value="${esc(ak)}"><input type="hidden" name="kind" value="${esc(k.kind)}"><input type="hidden" name="tail" value="${esc(k.tail)}"><button class="del">מחק</button></form></td></tr>`).join('');
  return page(`<h2 style="margin-top:0">מפתחות API של הקו</h2>${msg}
<p>מדביקים כאן כמה מפתחות שרוצים, כל מפתח בשורה (או מופרדים בפסיק). הסוג מזוהה לבד, וכל מפתח נבדק לפני שהוא נשמר. הקו מתחלף בין המפתחות אוטומטית, כך שיותר מפתחות = יותר שיחות במקביל ופחות הגבלות.</p>
<form method="post" action="/keys"><input type="hidden" name="key" value="${esc(ak)}">
<textarea name="keys" placeholder="gsk_...&#10;AIza...&#10;csk-..."></textarea>
<p>סוג: <select name="kind"><option value="auto">זיהוי אוטומטי</option>${Object.entries(KINDS).map(([k, n]) => `<option value="${k}">${esc(n)}</option>`).join('')}</select></p>
<button>שמור מפתחות</button></form>
<h3>מה יש עכשיו</h3><ul>${counts}</ul>
${rows ? `<table><tr><th>סוג</th><th>סוף המפתח</th><th>נוסף</th><th></th></tr>${rows}</table>` : ''}
${once ? '<p style="color:#666;font-size:13px">זה קישור חד-פעמי: אחרי שמירה מוצלחת הוא מפסיק לעבוד.</p>' : ''}<p style="color:#666;font-size:13px">מפתחות שהוגדרו בקובץ ההגדרות של השרת נספרים למעלה, אבל לא מוצגים ברשימה. המפתחות לא מוצגים אף פעם במלואם.</p>`);
}

export function addKeyRoutes(app) {
  const form = express.urlencoded({ extended: false, limit: '200kb' });
  app.get('/keys', (req, res) => {
    if (!guard(req, res)) return;
    res.set('cache-control', 'no-store').send(view(String(req.query.key)));
  });
  app.post('/keys', form, async (req, res) => {
    if (!guard(req, res)) return;
    const r = await addKeys(req.body?.keys, String(req.body?.kind || 'auto'));
    const ak = String(req.body?.key || req.query.key || '');
    if (!adminKeyOk(ak) && r.added.length) {
      useOnce(ak);
      return res.set('cache-control', 'no-store').send(page(`<h2 style="margin-top:0">נשמר ✔</h2><p class="ok">נוספו ${r.added.length} מפתחות. הקו כבר משתמש בהם.</p><p>הקישור הזה כבר לא פעיל. אפשר לסגור את הדף.</p>`));
    }
    const by = Object.entries(KINDS).map(([k, n]) => [n, r.added.filter((x) => x === k).length]).filter(([, c]) => c).map(([n, c]) => `${c} של ${n}`).join(', ');
    res.set('cache-control', 'no-store').send(view(ak, `<p class="ok">נוספו ${r.added.length} מפתחות${by ? ` (${esc(by)})` : ''}.${r.dup ? ` ${r.dup} כבר היו קיימים.` : ''}${r.bad ? ` ${r.bad} לא עבדו או שהסוג לא זוהה, ולא נשמרו.` : ''}</p>`));
  });
  app.post('/keys/del', form, (req, res) => {
    if (!guard(req, res)) return;
    if (!adminKeyOk(String(req.body?.key || req.query.key || ''))) return res.status(403).send(page('<p>אין גישה.</p>'));
    removeKey(String(req.body?.kind || ''), String(req.body?.tail || ''));
    res.redirect(303, `/keys?key=${encodeURIComponent(String(req.body.key))}`);
  });
}
