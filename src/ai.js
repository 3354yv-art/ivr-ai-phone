// נקודת הכניסה ל-AI. כברירת מחדל: שרשרת גיבוי של ספקים (Groq, Cerebras, Cloudflare, מקומי).
// AI_PROVIDER=gemini מפעיל את Gemini בלבד. במצב בדיקה (MOCK) נשאר המדמה.
import * as gemini from './gemini.js';
import { ddg, wiki } from './local.js';
import { cfg } from './config.js';
import { fetchPage } from './web.js';
import { SYSTEM as BASE, complete, transcribeChain, webAnswer } from './llm.js';
import { rulesPrompt, listRules } from './rules.js';
import { callerPhone } from './ctx.js';
import { isDonor } from './pool.js';
import { getSettings } from './users.js';
import { roleOf } from './admin.js';
const rp = () => rulesPrompt(roleOf(callerPhone()));

// ההנחיה הבסיסית + הוראות המנהל (מתעדכן מיד כשהמנהל משנה)
const LEN = { short: ' המתקשר ביקש תשובות קצרות: משפט או שניים.', long: ' המתקשר ביקש תשובות מפורטות: עד שמונה משפטים.' };
const sys = (persona = '') => BASE + (LEN[getSettings(callerPhone()).length] || '') + (isDonor(callerPhone()) ? ' המתקשר הוא מתומכי הקו: כשזה מועיל, אפשר לענות בהרחבה ובפירוט רב יותר, עד חמישה משפטים.' : '') + (persona ? ` מידע והעדפות שהמתקשר ביקש שתזכור ותתאים אליהם את התשובות (אלא אם הם סותרים את הוראות המנהל): ${persona}.` : '') + rp();

// מחכה עד ms; אם לא הסתיים מחזיר fallback (בלי לבטל)
const within = (p, ms, fallback) => Promise.race([p.catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);
const cache = new Map();
const cached = (k) => { const c = cache.get(k); return c && Date.now() - c.t < 10 * 60_000 ? c.v : null; };
const remember = (k, v) => { cache.set(k, { t: Date.now(), v }); if (cache.size > 300) cache.delete(cache.keys().next().value); };

const legacy = cfg.mock || cfg.aiProvider === 'gemini';

export async function transcribe(wav) {
  return legacy ? gemini.transcribe(wav) : transcribeChain(wav);
}

// שיחה חופשית עם העוזר. העוזר יכול גם לבקש לבצע פעולה: אז הוא מחזיר שורה אחת שמתחילה ב-@@ ואחריה JSON
const ACTIONS = ` אתה גם יכול לבצע פעולות בשביל המתקשר. כשהוא מבקש אחת מהן, אל תענה במילים אלא החזר רק שורה אחת: @@ ואחריה JSON:
@@{"action":"search","query":"...","enter":false} - (enter:true רק אם ביקש במפורש גם להיכנס לתוצאה, למשל "תחפש ותכנס לשם"; אחרת false, ואל תיכנס לשום אתר מעצמך) - כשביקש לחפש, כשהשאלה צריכה מידע עדכני (חדשות, מחירים, שעות פתיחה, מזג אוויר, אירועים), וגם בכל שאלה על אדם מסוים, מקום, ארגון, מוצר, אתר, ספר, שיר או אירוע, אלא אם אתה בטוח לגמרי בתשובה. לעולם אל תמציא פרטים על אנשים או דברים שאינך בטוח בהם - חפש
@@{"action":"site","name":"שם האתר"} - כשביקש להיכנס לאתר
@@{"action":"forum"} - רק כשביקש במפורש להיכנס לפורום מתמחים טופ, לקרוא בו, להגיב או לראות צ'אטים. "תחפש מתמחים טופ" זה חיפוש בלבד ולא כניסה
@@{"action":"forum_account","mode":"connect|register","name":"שם האתר או הפורום"} - כשביקש להתחבר (connect) לחשבון שלו באתר או פורום כמו מתמחים טופ או בינה טופ, או להירשם (register) אליו
@@{"action":"account","op":"status|memory_list|memory_forget|disconnect|set_password|set_username|web_code|connect_google","text":"..."} - ניהול החשבון בטלפון: status="מה מחובר אצלי"; memory_list="מה אתה זוכר עליי"; memory_forget="תשכח ש..." (text=מה לשכוח, או "הכל"); disconnect="תנתק את ..." (text=google|mail|שם הפורום); set_password="תקבע לי סיסמה לאתר"; set_username="תקבע לי שם משתמש" (text=השם); web_code="קוד כניסה לאתר"; connect_google="תחבר את חשבון הגוגל שלי"
@@{"action":"mail"} - כשביקש לשמוע את המיילים החדשים שלו ("תקריא לי את המיילים", "יש לי מיילים?")
@@{"action":"mail_open","index":מספר} - כשביקש לשמוע במלואו מייל מהרשימה שהקראת ("תקריא את השני", "מה כתוב במייל של דוד")
@@{"action":"mail_reply","index":מספר,"text":"תוכן התשובה"} - כשביקש לענות על מייל מהרשימה, עם מה שאמר לכתוב
@@{"action":"mail_search","query":"מילות חיפוש בסגנון ג'ימייל, למשל from:דוד או נושא"} - כשביקש לחפש במיילים שלו (גם ישנים)
@@{"action":"chat_list"} - כשביקש לשמוע את השיחות שלו בגוגל צ'אט ("מה יש לי בצ'אט", "יש לי הודעות בצ'אט?")
@@{"action":"chat_open","index":מספר,"name":"שם השיחה או האדם, אם נאמר"} - כשביקש לשמוע הודעות משיחה בצ'אט ("תקריא את הצ'אט עם דוד", "מה כתבו בשיחה השנייה")
@@{"action":"chat_send","index":מספר,"name":"שם השיחה או האדם, אם נאמר","text":"תוכן ההודעה"} - כשביקש לשלוח הודעה בצ'אט לאדם או לשיחה ("תכתוב לדוד בצ'אט שאני מאחר"). אם ביקש סמלון או אימוג'י (לב, לייק, חיוך, צחוק, תודה, מזל טוב), כתוב בטקסט את הסמלון עצמו (❤️ 👍 😊 😂 🙏 🎉)
@@{"action":"weather","city":"שם העיר בעברית כפי שנאמר, או ריק"} - כשביקש מזג אוויר או תחזית
@@{"action":"mail_send","to":"כתובת מייל, או שם איש הקשר כמו שנאמר","subject":"נושא קצר","text":"תוכן המייל המלא, בדיוק לפי ההוראות: \\n במקום שאמר לעבור שורה, ומה שביקש לכתוב בשורה הראשונה (למשל בס\"ד) בשורה הראשונה","attach":["שם קובץ מהדרייב לצרף, אם ביקש"]} - כשביקש לכתוב או לשלוח מייל חדש. כתוב את התוכן מסודר ומנוסח יפה, אבל שמור על כל מה שביקש במפורש (שורות, ברכות, חתימה, סמלונים שביקש). אם לא אמר נושא, תן נושא קצר מתאים
@@{"action":"remember","text":"..."} - כשביקש שתזכור משהו עליו
@@{"action":"calendar","date":"YYYY-MM-DD"} - כשביקש לדעת מה יש לו ביומן (היום, מחר, יום מסוים)
@@{"action":"add_event","title":"...","start":"YYYY-MM-DDTHH:MM:00+02:00","end":"..."} - כשביקש לקבוע משהו ביומן
@@{"action":"drive","query":"שם הקובץ"} - כשביקש קובץ או מסמך מהדרייב שלו
@@{"action":"contacts","query":"שם"} - כשביקש מספר טלפון של איש קשר מהחשבון שלו
@@{"action":"tasks"} - כשביקש לשמוע את רשימת המשימות שלו
@@{"action":"add_task","title":"..."} - כשביקש להוסיף משימה
@@{"action":"done_task","title":"..."} - כשאמר שסיים משימה או ביקש לסמן משימה כבוצעה או למחוק משימה
@@{"action":"add_contact","name":"...","phone":"ספרות בלבד"} - כשביקש לשמור איש קשר חדש עם מספר טלפון
@@{"action":"read_sheet","query":"שם הגיליון"} - כשביקש לשמוע מה כתוב בגיליון (Google Sheets) מסוים שלו
@@{"action":"files","kind":"slides|forms|sheets|docs","query":"חלק משם, או ריק"} - כשביקש לשמוע אילו מצגות, טפסים, גיליונות או מסמכים יש לו (לפי סוג, אפשר עם שם)
@@{"action":"youtube_mine","what":"playlists|subscriptions"} - כשביקש לשמוע את רשימות ההשמעה או הערוצים שהוא עוקב אחריהם ביוטיוב
@@{"action":"settings"} - כשביקש לשנות קול, מהירות או אורך תשובות
@@{"action":"menu"} - כשביקש לחזור לתפריט, לצאת, או סיים ("די", "תודה, זהו", "ביי")
דוגמאות: "תחפש מתמחים טופ" -> @@{"action":"search","query":"מתמחים טופ","enter":false}. "תחפש לי את מתמחים טופ ותיכנס לשם" -> @@{"action":"search","query":"מתמחים טופ","enter":true}. "מה יש לי מחר" -> calendar עם התאריך של מחר. "תזכיר לי לקנות חלב" -> add_task. "תזכור שאני אוהב תשובות קצרות" -> remember. "כמה זה חמישה עשר אחוז משמונים" -> תשובה רגילה: שתים עשרה.
בכל מקרה אחר ענה כרגיל, בלי @@.`;

// העוזר עוזר רק במייל ובצ'אט. פעולות אחרות (חיפוש ברשת, אתרים, יומן, משימות...) לא מוצעות לו ולא מבוצעות
export const ALLOWED = new Set(['mail', 'mail_open', 'mail_reply', 'mail_search', 'mail_send', 'chat_list', 'chat_open', 'chat_send', 'remember', 'account', 'settings', 'menu']);
const ACTIONS_MC = ACTIONS.split('\n')
  .filter((l) => {
    const a = l.match(/^@@\{"action":"(\w+)"/)?.[1];
    if (a) return ALLOWED.has(a);
    return !/^דוגמאות:/.test(l);
  })
  .join('\n')
  .replace('בכל מקרה אחר ענה כרגיל, בלי @@.', 'דוגמאות: "תקריא לי את המיילים" -> mail. "תכתוב לדוד בצ\'אט שאני מאחר" -> chat_send. "תזכור שאני אוהב תשובות קצרות" -> remember.\nבכל מקרה אחר ענה כרגיל, בלי @@.');
const FOCUS = ' אתה העוזר של המתקשר למייל ולצ\'אט שלו בלבד: קריאה, סיכום, חיפוש במיילים, ניסוח ושליחה של מיילים והודעות. אם שואלים אותך על משהו אחר (ידע כללי, חדשות, מזג אוויר, אתרים, יומן, משימות), אמור במשפט אחד שאתה עוזר רק במייל ובצ\'אט, ושאל במה לעזור שם.';
const keep = (r) => (r && r.action && !ALLOWED.has(r.action) ? null : r);

const nowLine = () => ` עכשיו ${new Date().toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' })} (שעון ישראל).`;

// כשהחיפוש ברשת בכל שאלה פעיל: כמעט כל שאלה הופכת לחיפוש, עם שאילתה שלמה שכוללת את ההקשר מהשיחה
const ALWAYS = ` המתקשר ביקש שתחפש ברשת בכל שאלה של מידע. לכן על כל שאלה או בקשה למידע כללי החזר @@{"action":"search","query":"..."}, כשהשאילתה שלמה ועומדת בפני עצמה (השלם מההקשר של השיחה, למשל "ומה עם אחיו?" -> שם האח המלא). חשוב: פעולות אחרות קודמות לחיפוש. בקשה על היומן, המשימות, אנשי הקשר, הקבצים, המייל, הצ'אט, כניסה לאתר, הפורום, הגדרות, זיכרון, או חזרה לתפריט - מבצעים בפעולה המתאימה ולא מחפשים. ענה בלי חיפוש על ברכות, תודות ושיחת חולין קצרה.`;

// זיהוי מיידי של פקודות ברורות, בלי להסתמך על המודל. מהיר יותר, ולא טועה בפורמט.
const ILS = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
export function quickRoute(text) {
  const c = String(text || '').replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  let m;
  if (/^(תקריא|תשמיע|תקרא)( לי)? את (ה)?(מיילים|מיילים החדשים|מייל החדש|הודעות)( החדשים| החדשות)?$|^יש לי מיילים( חדשים)?$|^מה יש לי במייל$/.test(c)) return { action: 'mail' };
  if ((m = c.match(/^תקריא( לי)? את (ה)?(מייל )?(ראשון|שני|שלישי|רביעי|חמישי|\d)$/))) return { action: 'mail_open', index: { ראשון: 1, שני: 2, שלישי: 3, רביעי: 4, חמישי: 5 }[m[4]] || Number(m[4]) };
  if ((m = c.match(/^תחפש (לי )?במיילים (.+)$/))) return { action: 'mail_search', query: m[2] };
  if (/^(מה יש לי ב|תקריא לי את ה|יש לי הודעות ב)(צ׳אט|צ'אט|צאט|צ׳אטים|צ'אטים|צאטים)$/.test(c)) return { action: 'chat_list' };
  if ((m = c.match(/^תקריא( לי)? את (ה)?(צ׳אט|צ'אט|צאט|שיחה) (עם|של) (.+)$/))) return { action: 'chat_open', name: m[5] };
  if (/^(מה )?(המשימות שלי|יש לי משימות|רשימת המשימות)( שלי)?$|^מה ברשימת המשימות( שלי)?$/.test(c)) return { action: 'tasks' };
  if ((m = c.match(/^(תוסיף|תוסיפי|תרשום|תזכיר לי) (לי )?(משימה )?(ל|ש)?(.+)$/)) && /^(תוסיף|תוסיפי|תרשום) (לי )?משימה|^תזכיר לי/.test(c)) return { action: 'add_task', title: c.replace(/^(תוסיף|תוסיפי|תרשום) (לי )?משימה |^תזכיר לי /, '').trim() };
  if ((m = c.match(/^(מה )?(המספר|הטלפון) של (.+)$/))) return { action: 'contacts', query: m[3] };
  if (/^(מה )?(מזג האוויר|התחזית)( היום| עכשיו| מחר| בחוץ)?$/.test(c)) return { action: 'weather', city: '' };
  if ((m = c.match(/^(מה )?(מזג האוויר|התחזית) ב(.+)$/))) return { action: 'weather', city: m[3] };
  if ((m = c.match(/^(מה )?(יש לי|אירועים|מה) ביומן( שלי)?( (היום|מחר|מחרתיים))?$/))) {
    const add = { מחר: 1, מחרתיים: 2 }[m[5]] || 0;
    return { action: 'calendar', date: ILS(Date.now() + add * 86400000) };
  }
  if (/^מה (מחובר|חובר)( אצלי| לי)?$|^לְמה אני מחובר$|^מה החשבונות שלי$/.test(c)) return { action: 'account', op: 'status' };
  if (/^(מה )?(אתה )?(זוכר|יודע) עליי$|^מה רשום עליי$/.test(c)) return { action: 'account', op: 'memory_list' };
  if ((m = c.match(/^(תשכח|תמחק|תמחק את הזיכרון)( ש| את| על)?\s*(.*)$/)) && !/^תמחק (את )?(ה)?(מייל|הודעה)/.test(c)) return { action: 'account', op: 'memory_forget', text: m[3].trim() || 'הכל' };
  if ((m = c.match(/^(תנתק|תסיר|תמחק) (לי )?(את )?(החשבון )?(ה)?(.+)$/))) return { action: 'account', op: 'disconnect', text: m[6] };
  if (/^(תקבע|תגדיר|תשנה|תחליף) (לי )?סיסמה( לאתר| קבועה)?$/.test(c)) return { action: 'account', op: 'set_password' };
  if ((m = c.match(/^(תקבע|תגדיר) (לי )?שם משתמש( ל)?\s*(.*)$/))) return { action: 'account', op: 'set_username', text: m[4].trim() };
  if (/^(תן לי )?קוד( כניסה)?( לאתר)?$/.test(c)) return { action: 'account', op: 'web_code' };
  if (/^תחבר( לי)?( את)? (חשבון )?(ה)?גוגל( שלי)?$/.test(c)) return { action: 'account', op: 'connect_google' };
  if (/^(תיכנס|כנס|תפתח|פתח) (ל)?(פורום )?(מתמחים טופ|מתמחים)$/.test(c)) return { action: 'forum' };
  if ((m = c.match(/^(תיכנס|תכנס|כנס|תפתח|פתח|תיכנסי|תיקח אותי|קח אותי) (לי )?(ל|אל |את |ל-)?(אתר )(.+)$/)) || (m = String(text || '').trim().match(/^(תיכנס|תכנס|כנס|תפתח|פתח|קח אותי) (לי )?(ל-|ל ?|אל )?()([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:\/\S*)?)$/))) return { action: 'site', name: m[5].trim() };
  if ((m = c.match(/^(אני רוצה )?(ל)?(תירשם|תרשום אותי|להירשם|תעשה לי הרשמה|תפתח לי חשבון) (ל|ב|אל )?(.+)$/))) return { action: 'forum_account', mode: 'register', name: m[5] };
  if ((m = c.match(/^(אני רוצה )?(ל)?(תתחבר|תחבר אותי|להתחבר|תכניס אותי) (ל|ב|אל )?(.+)$/))) return { action: 'forum_account', mode: 'connect', name: m[5] };
  if ((m = c.match(/^תחפש (לי )?(בגוגל )?(.+?) (ו)?(תיכנס|תפתח) (לי )?(לשם|אליו|לאתר)( ו.*)?$/))) return { action: 'search', query: m[3], enter: true };
  return null;
}

export async function chat(history, userText, persona = '', withActions = false, alwaysSearch = false) {
  const r = await chatAny(history, userText, persona, withActions, alwaysSearch);
  if (withActions && r?.action && !ALLOWED.has(r.action)) return { text: 'אני עוזר רק במייל ובצ׳אט. במה לעזור שם?' };
  return r;
}
async function chatAny(history, userText, persona = '', withActions = false, alwaysSearch = false) {
  if (legacy) {
    if (withActions) {
      const c = String(userText);
      if (/^(די|יציאה|תפריט|ביי)/.test(c)) return { action: 'menu' };
      const ms = c.match(/^תחפש במיילים\s*(.+)/);
      if (ms) return { action: 'mail_search', query: ms[1] };
      if (/^תחפש /.test(c)) return { action: 'search', query: c.slice(5) };
      if (/^מה מחובר אצלי/.test(c)) return { action: 'account', op: 'status' };
      if (/^מה אתה זוכר עליי/.test(c)) return { action: 'account', op: 'memory_list' };
      if (/^תשכח /.test(c)) return { action: 'account', op: 'memory_forget', text: c.slice(5) };
      if (/^תקבע לי סיסמה/.test(c)) return { action: 'account', op: 'set_password' };
      if (/^תנתק את /.test(c)) return { action: 'account', op: 'disconnect', text: c.slice(8) };
      if (/^תירשם למתמחים/.test(c)) return { action: 'forum_account', mode: 'register', name: 'מתמחים טופ' };
      if (/מתמחים/.test(c)) return { action: 'forum' };
      if (/^תקריא לי את המיילים/.test(c)) return { action: 'mail' };
      if (/^מה יש לי ב(צאט|צ'אט|צ׳אט)/.test(c)) return { action: 'chat_list' };
      const co = c.match(/^תקריא את הצאט עם (.+)/);
      if (co) return { action: 'chat_open', name: co[1] };
      const rm2 = c.match(/^תכתוב (?:מייל )?ל(\S+) (?:מייל )?(.+?)(?: ותצרף את (.+))?$/);
      if (rm2) return { action: 'mail_send', to: rm2[1], subject: 'בדיקה', text: rm2[2].replace(/ שורה חדשה /g, '\\n'), attach: rm2[3] ? [rm2[3]] : [] };
      const cs = c.match(/^תשלח בצאט ל(\S+) (.+)/);
      if (cs) return { action: 'chat_send', name: cs[1], text: cs[2] };
      if (/מזג האוויר/.test(c)) return { action: 'weather', city: '' };
      const mo = c.match(/^תקריא את המייל (\d)/);
      if (mo) return { action: 'mail_open', index: Number(mo[1]) };
      const mr = c.match(/^תענה למייל (\d) (.+)/);
      if (mr) return { action: 'mail_reply', index: Number(mr[1]), text: mr[2] };
      const at = c.match(/^תוסיף משימה\s*(.+)/);
      if (at) return { action: 'add_task', title: at[1].trim() };
      const dt = c.match(/^סיימתי את המשימה\s*(.+)/);
      if (dt) return { action: 'done_task', title: dt[1].trim() };
      const ac = c.match(/^תשמור איש קשר\s*(\S+)\s*([\d-]+)/);
      if (ac) return { action: 'add_contact', name: ac[1], phone: ac[2] };
      const rs = c.match(/^תקריא את הגיליון\s*(.+)/);
      if (rs) return { action: 'read_sheet', query: rs[1].trim() };
      if (/משימות/.test(c)) return { action: 'tasks' };
      const ct = c.match(/המספר של\s*(.+)/);
      if (ct) return { action: 'contacts', query: ct[1].trim() };
      const fl = c.match(/אילו (מצגות|טפסים|גיליונות|מסמכים)/);
      if (fl) return { action: 'files', kind: { מצגות: 'slides', טפסים: 'forms', גיליונות: 'sheets', מסמכים: 'docs' }[fl[1]], query: '' };
      if (/רשימות השמעה/.test(c)) return { action: 'youtube_mine', what: 'playlists' };
      const rm = c.match(/^תזכור\s*ש?(.+)/);
      if (rm) return { action: 'remember', text: rm[1].trim() };
      if (alwaysSearch && !/^(שלום|תודה)/.test(c)) {
        if (globalThis.__mockDelay) await new Promise((r) => setTimeout(r, globalThis.__mockDelay));
        return { action: 'search', query: c };
      }
    }
    const t = await gemini.chat(history, userText);
    return withActions ? { text: t } : t;
  }
  if (withActions) {
    const qr = keep(quickRoute(userText));
    if (qr) return qr;
  }
  const messages = [
    { role: 'system', content: sys(persona) + nowLine() + (withActions ? FOCUS + ACTIONS_MC : '') },
    ...history.slice(-20).map((m) => ({ role: m.role === 'model' ? 'assistant' : 'user', content: m.text })),
    { role: 'user', content: userText },
  ];
  // שאלות ארוכות או מורכבות, ובקשות לעוזר שמבצע פעולות: המודל חושב יותר לפני שהוא עונה. רק שיחת חולין קצרה עונה מיד
  const effort = String(userText).length > 35 || /למה|איך|תסביר|תשווה|מה ההבדל|כמה|תענה|תשלח|תכתוב|תסכם/.test(userText) || (withActions && String(userText).length > 15) ? 'medium' : 'low';
  const out = (await complete(messages, 600, effort)) || 'לא הצלחתי לענות על זה';
  if (!withActions) return out;
  const m = String(out).match(/@@\s*(\{[\s\S]*\})/);
  if (m) {
    try {
      return JSON.parse(m[1]);
    } catch {
      /* לא JSON תקין: מתייחסים כתשובה */
    }
  }
  return { text: String(out).replace(/@@.*$/s, '').trim() || 'לא הצלחתי לענות על זה' };
}

// מתקן שאילתת חיפוש שהגיעה מזיהוי דיבור: מילים משובשות או חסרות -> השאילתה שהמתקשר כנראה התכוון אליה
export async function fixQuery(q) {
  if (legacy || String(q).length < 3) return q;
  try {
    const out = await complete([
      { role: 'system', content: 'אתה מקבל טקסט מזיהוי דיבור בעברית שעלול להכיל מילים משובשות, חסרות או דומות בצליל. החזר רק את מה שהדובר כנראה התכוון לומר, מתוקן ושלם, כשאילתת חיפוש קצרה. בלי הסברים, בלי מרכאות. אם הטקסט תקין, החזר אותו כמו שהוא. אל תשנה שמות פרטיים, שמות של אנשים ושמות של אתרים. שמות שכדאי להכיר: מתמחים טופ (פורום), ימות המשיח, נטפרי, גוגל, יוטיוב.' },
      { role: 'user', content: String(q) },
    ], 60);
    const f = String(out || '').trim().replace(/^["'״]+|["'״]+$/g, '');
    return f && f.length < 200 ? f : q;
  } catch {
    return q;
  }
}

// חיפוש: ויקיפדיה ומנועי חיפוש במקביל; אם אין תוצאות - חיפוש ברשת דרך גרוק; ולבסוף ידע המודל.
// תשובות זהות נשמרות 10 דקות כדי לענות מיד.
// מנוע חיפוש מקומי (SearXNG) שרץ על השרת ומשלב כמה מנועי חיפוש. בכשל חוזרים לחיפוש הרגיל, ומנסים שוב אחרי דקה
let searxBlockedUntil = 0;
const hostName = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
// חיפוש חדשות: קטגוריית החדשות של המנוע, מהשבוע האחרון. עמוד נוסף: pageno
async function searxSearch(query, { news = false, page = 1 } = {}) {
  const extra = news ? '&categories=news&time_range=week' : '';
  const u = `${cfg.searxUrl}/search?format=json&language=he&safesearch=1&pageno=${page}${extra}&q=${encodeURIComponent(query)}`;
  const r = await fetch(u, { signal: AbortSignal.timeout(3800) });
  if (!r.ok) throw new Error(`searx ${r.status}`);
  const j = await r.json();
  const seen = new Set();
  const out = [];
  for (const x of j.results || []) {
    if (!x.title || !x.url) continue;
    const key = `${hostName(x.url)}|${String(x.title).slice(0, 30)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title: x.title, url: x.url, snippet: x.content || '' });
    if (out.length >= 8) break;
  }
  return out;
}
export const isNewsQuery = (q) => /חדשות|עדכונים אחרונים|מה קרה|מה חדש ב|כותרות/.test(q);

export async function search(query, persona = '', opts = {}) {
  if (legacy) return gemini.search(query);
  const news = opts.news ?? isNewsQuery(query);
  const page = opts.page || 1;
  const key = `${query}|${persona}|${news ? 'n' : ''}${page}`.trim().toLowerCase();
  const hit = cached(key);
  if (hit) return hit;
  let google = [];
  if (cfg.searxUrl && Date.now() >= searxBlockedUntil) {
    try {
      google = await searxSearch(query, { news, page });
      if (!google.length && news) google = await searxSearch(query, { page });
      if (!google.length) searxBlockedUntil = Date.now() + 15000;
    } catch {
      searxBlockedUntil = Date.now() + 60000;
    }
  }
  const [web, wk] = google.length ? [[], []] : await Promise.all([within(ddg(query), 1800, []), within(wiki(query), 1800, [])]);
  const results = google.length ? google : [...web.slice(0, 4), ...wk.slice(0, 2)];
  let out;
  if (results.length) {
    // כשהקטעים קצרים: מביאים גם את תחילת התוכן של שתי התוצאות הראשונות (עד שתי שניות), כדי שהתשובה תהיה מדויקת יותר
    const thin = results.reduce((n, x) => n + x.snippet.length, 0) < 900;
    const extra = thin && google.length ? await Promise.all(results.slice(0, 2).map((x) => within(fetchPage(x.url).then((p) => p.text.replace(/\s+/g, ' ').slice(0, 1200)), 2000, ''))) : [];
    const ctx = results.map((x, i) => `${i + 1}. ${x.title} (${(() => { try { return new URL(x.url).hostname.replace(/^www\./, ''); } catch { return ''; } })()}). ${x.snippet.slice(0, 500)}${extra[i] ? ` תוכן מהדף: ${extra[i]}` : ''}`).join('\n');
    const answer = await complete([
      { role: 'system', content: sys(persona) },
      { role: 'user', content: `שאלה: ${query}\n\nתוצאות חיפוש:\n${ctx}\n\nהתחל בתשובה הישירה לשאלה במשפט הראשון. ענה רק על סמך התוצאות, בלי להוסיף פרטים שלא מופיעים בהן. כשהמידע עלול להשתנות או שהמקור חשוב, ציין בקצרה את שם האתר, למשל 'לפי ויקיפדיה'. היום הוא ${new Date().toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}. אם התוצאות לא עונות על השאלה, אמור בכנות שלא מצאת מידע ברור. אם הן לא עונות על השאלה, ענה מהידע שלך.` },
    ], 220);
    out = { answer: answer || 'לא מצאתי תשובה', sources: results.map((x) => ({ title: x.title, url: x.url })) };
  } else {
    // אין תוצאות: חיפוש אמיתי ברשת דרך גרוק, ובמקביל תשובה מהידע של המודל כגיבוי מהיר
    const know = complete([{ role: 'system', content: sys(persona) }, { role: 'user', content: `ענה על: ${query}\nאם אינך בטוח בתשובה, אמור בכנות שאינך יודע, ואל תמציא.` }], 320).catch(() => '');
    const live = await within(webAnswer(query, sys(persona).slice(BASE.length)), 4500, '');
    out = { answer: live || (await know) || 'לא מצאתי תוצאות', sources: [] };
  }
  remember(key, out);
  return out;
}

export async function findSite(spoken) {
  if (legacy) return gemini.findSite(spoken);
  const direct = String(spoken).trim().toLowerCase().replace(/\s+/g, '');
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+(\/\S*)?$/.test(direct)) return `https://${direct}`;
  const results = await ddg(`${spoken} אתר רשמי`);
  return results[0]?.url || null;
}

export async function summarize(text) {
  if (legacy) return gemini.summarize(text);
  const out = await complete([
    { role: 'system', content: sys() },
    { role: 'user', content: `סכם בקצרה, עד ארבעה משפטים, את הטקסט הבא מדף אינטרנט:\n\n${text.slice(0, 8000)}` },
  ], 200);
  return out || 'לא הצלחתי לסכם';
}

const parseJson = (out) => {
  try {
    return JSON.parse(String(out).match(/\{[\s\S]*\}/)[0]);
  } catch {
    return null;
  }
};
const histText = (h) => (h || []).slice(-6).map((x) => `${x.role === 'user' ? 'המתקשר' : 'העוזר'}: ${x.text}`).join('\n');

// סקירה קולית של דף שנפתח: מה זה הדף ומה יש בו, כמו שעוזר אנושי היה מספר, ושאלה מה לעשות
export async function pageGuide(page, persona = '') {
  if (legacy) return `נפתח הדף ${page.title}`;
  const links = (page.allLinks || page.links || []).slice(0, 25).map((l) => l.text).join(' | ');
  const out = await complete([
    { role: 'system', content: sys(persona) },
    { role: 'user', content: `פתחת עבור המתקשר דף אינטרנט. ספר לו בשתיים שלוש משפטים מדוברים מה הדף ומה הדברים העיקריים שיש בו (למשל הנושאים או הכותרות הבולטות), ואז שאל אותו בקצרה מה הוא רוצה: לשמוע משהו מסוים, להיכנס למשהו, או סיכום. אל תקריא את כל הדף.\n\nכותרת: ${page.title}\nתוכן: ${page.text.slice(0, 2500)}\nקישורים בולטים: ${links}` },
  ], 220);
  return out || `נפתח הדף ${page.title}. מה תרצה לעשות?`;
}

// סוכן הדף: מבין פקודה חופשית בעברית ומחליט מה לעשות בדף. זוכר את השיחה בדף.
// פועל על הטקסט והקישורים של הדף (לא לוחץ על כפתורים שדורשים הרצת קוד).
export async function agent(page, command, history = [], persona = '') {
  if (legacy) {
    const c = String(command);
    if (/חזור|צא/.test(c)) return { action: 'back' };
    if (/סכם|סיכום/.test(c)) return { action: 'summary' };
    if (/תקריא/.test(c)) return { action: 'read' };
    const l = (page.allLinks || page.links || [])[0];
    if (/תיכנס|תפתח/.test(c) && l) return { action: 'open', url: l.url, title: l.text };
    return { action: 'answer', text: 'הסוכן לא זמין במצב בדיקה' };
  }
  const links = (page.allLinks || page.links || []).map((l, i) => `${i + 1}. ${l.text}`).join('\n');
  const out = await complete([
    { role: 'system', content: `אתה עוזר חכם שמפעיל דף אינטרנט עבור מתקשר בטלפון. הבן מה הוא רוצה גם אם ניסח בחופשיות או בקיצור, לפי הקשר השיחה. החזר JSON בלבד באחד הפורמטים:
{"action":"open","index":מספר} - להיכנס לקישור מהרשימה שהכי מתאים למה שביקש (גם אם אמר רק חלק מהשם, או "הראשון", "האחרון", "זה על X")
{"action":"read","from":"מילים מהמקום בדף שממנו להתחיל, או ריק מההתחלה"} - כשביקש שתקריא את הדף או חלק ממנו
{"action":"answer","text":"תשובה מדוברת וקצרה"} - לשאלה על הדף, לבקשה לפרט מה יש בדף, או כשצריך לשאול אותו שאלת הבהרה
{"action":"summary"} - כשביקש סיכום
{"action":"back"} - כשביקש לחזור אחורה או לצאת מהדף
{"action":"search","query":"..."} - כשביקש לחפש משהו אחר ברשת${page.interactive ? `
{"action":"click","index":מספר} - ללחוץ על כפתור, קישור או רכיב מהרשימה (למשל "תלחץ על הוסף לסל", "תיכנס להתחברות")
{"action":"fill","index":מספר שדה,"text":"מה לכתוב","submit":true/false} - לכתוב בשדה או לבחור ערך בתיבת בחירה (למשל חיפוש באתר), ו-submit true כדי לשלוח אחרי הכתיבה
{"action":"check","index":מספר,"value":true/false} - לסמן או לבטל סימון של תיבת סימון
{"action":"scroll","dir":"down|up|top|bottom"} - לגלול בדף (למשל "תרד למטה", "תעלה", "לסוף הדף")
{"action":"press","key":"Enter|Escape|Tab|ArrowDown"} - ללחוץ על מקש
{"action":"goto","site":"שם אתר או כתובת"} - לעבור לאתר אחר לגמרי
{"action":"reload"} - לרענן את הדף
{"action":"list"} - כשביקש לשמוע מה יש לעשות בדף: אילו כפתורים, קישורים ושדות
בבקשה שדורשת כמה צעדים (למשל "תחפש נעליים ותכנס לראשון"), בצע רק את הצעד הראשון והוסף לפעולה "more":true, ואחריו תקבל את הדף החדש ותמשיך. כשהמשימה הושלמה אל תוסיף more.` : ''}
אם אין בדף מה שביקש, החזר answer שמסביר בקצרה מה כן יש.` + rp() + (persona ? ` על המתקשר: ${persona}` : '') },
    { role: 'user', content: `כותרת הדף: ${page.title}\nתוכן הדף: ${page.text.slice(0, 3500)}\n\nקישורים:\n${links}\n\nהשיחה עד עכשיו:\n${histText(history)}\n\nהמתקשר אמר עכשיו: ${command}` },
  ], 220);
  const j = parseJson(out);
  if (!j) return { action: 'answer', text: out ? String(out).slice(0, 400) : 'לא הבנתי, אפשר לומר במילים אחרות?' };
  const more = !!j.more;
  const valid = (i) => Number.isInteger(Number(i)) && (page.els || []).some((e) => e.i === Number(i));
  if (page.interactive && (j.action === 'click' || j.action === 'open')) return valid(j.index) ? { action: 'click', index: Number(j.index), title: (page.els || []).find((e) => e.i === Number(j.index))?.text || '', more } : { action: 'answer', text: 'לא מצאתי בדף את הרכיב הזה. אפשר לומר מה כתוב עליו?' };
  if (page.interactive && j.action === 'fill') return valid(j.index) ? { action: 'fill', index: Number(j.index), text: String(j.text || ''), submit: !!j.submit, more } : { action: 'answer', text: 'לא מצאתי את השדה הזה בדף' };
  if (page.interactive && j.action === 'check') return valid(j.index) ? { action: 'check', index: Number(j.index), value: j.value !== false, title: (page.els || []).find((e) => e.i === Number(j.index))?.text || '', more } : { action: 'answer', text: 'לא מצאתי את התיבה הזאת בדף' };
  if (page.interactive && j.action === 'scroll') return { action: 'scroll', dir: ['up', 'top', 'bottom'].includes(j.dir) ? j.dir : 'down', more };
  if (page.interactive && j.action === 'press') return { action: 'press', key: String(j.key || 'Enter'), more };
  if (page.interactive && j.action === 'goto') return j.site ? { action: 'goto', site: String(j.site), more } : { action: 'answer', text: 'לאיזה אתר?' };
  if (page.interactive && j.action === 'reload') return { action: 'reload' };
  if (page.interactive && j.action === 'list') return { action: 'list' };
  if (j.action === 'open') {
    const l = (page.allLinks || page.links)[Number(j.index) - 1];
    return l ? { action: 'open', url: l.url, title: l.text } : { action: 'answer', text: 'לא מצאתי קישור כזה בדף' };
  }
  return ['back', 'summary', 'read', 'answer', 'search'].includes(j.action) ? j : { action: 'answer', text: 'לא הבנתי, אפשר לומר במילים אחרות?' };
}

// סוכן הפורום: מבין בקשה חופשית ומחזיר פעולה בפורום
export async function forumAgent(state, command, history = [], persona = '') {
  if (legacy) {
    const c = String(command);
    if (/צ׳?'?אט|הודעות פרטיות/.test(c)) return { action: 'chats' };
    if (/תגיב|תכתוב תגובה/.test(c)) return { action: 'reply', text: c.replace(/^.*?(?:תגיב|תכתוב תגובה)\s*(ש)?/, '') || c };
    if (/^(?:תפתח|תיכנס ל)(?:\s*נושא)?\s*(\d+)/.test(c)) return { action: 'open', index: Number(c.match(/(\d+)/)[1]) };
    return { action: 'recent' };
  }
  const list = (state.list || []).map((x, i) => `${i + 1}. ${x}`).join('\n');
  const out = await complete([
    { role: 'system', content: `אתה עוזר חכם שמפעיל עבור מתקשר בטלפון את החשבון שלו בפורום "${state.forum}". הבן מה הוא רוצה גם אם ניסח בחופשיות, לפי ההקשר. החזר JSON בלבד באחד הפורמטים:
{"action":"recent"} נושאים אחרונים | {"action":"unread"} נושאים שלא נקראו | {"action":"popular"} נושאים חמים
{"action":"open","index":מספר} לפתוח פריט מהרשימה שמוצגת עכשיו (נושא או צ'אט) - בחר את המתאים לפי מה שאמר
{"action":"more"} להמשיך להקריא עוד הודעות בנושא הפתוח | {"action":"summary"} לסכם את הנושא הפתוח
{"action":"reply","text":"תוכן התגובה"} להגיב בנושא הפתוח. אם ביקש שתנסח בשבילו, נסח תגובה טובה ועניינית בגוף ראשון בשמו, בסגנון של כתיבה בפורום, בלי אימוג׳י
{"action":"new_topic","category":"שם קטגוריה","title":"כותרת","text":"תוכן"} לפתוח נושא חדש. נסח כותרת ותוכן טובים לפי מה שביקש
{"action":"chats"} רשימת הצ'אטים | {"action":"send_chat","text":"..."} לשלוח הודעה בצ'אט הפתוח
{"action":"notifications"} התראות | {"action":"search","query":"..."} חיפוש בפורום
{"action":"answer","text":"..."} תשובה או שאלת הבהרה קצרה | {"action":"exit"} לצאת מהפורום` + rp() + (persona ? ` על המתקשר: ${persona}` : '') },
    { role: 'user', content: `מצב נוכחי: ${state.where}\n${state.detail ? `תוכן פתוח: ${state.detail.slice(0, 2500)}\n` : ''}רשימה מוצגת:\n${list || 'אין'}\n\nהשיחה עד עכשיו:\n${histText(history)}\n\nהמתקשר אמר עכשיו: ${command}` },
  ], 450);
  return parseJson(out) || { action: 'answer', text: 'לא הבנתי, אפשר לומר במילים אחרות?' };
}

// הופך רשימה או שרשור לסקירה מדוברת וטבעית
export async function narrate(instruction, data, persona = '') {
  if (legacy) return String(data).slice(0, 300);
  const out = await complete([
    { role: 'system', content: sys(persona) },
    { role: 'user', content: `${instruction}\n\n${String(data).slice(0, 5000)}` },
  ], 350);
  return out || String(data).slice(0, 400);
}

// שיחה של מנהל הקו עם ה-AI באתר הניהול. ה-AI יכול להוסיף או להסיר הוראות לקו.
// מחזיר { reply, add: [טקסטים], remove: [מזהים] }
export async function adminChat(history, text, context = '') {
  const rules = listRules();
  if (legacy) {
    const m = String(text).match(/^(?:הוראה|כלל)[:\s]+(.+)$/);
    return { reply: m ? 'הבנתי, הוספתי את ההוראה' : 'הבנתי', add: m ? [m[1]] : [], remove: [] };
  }
  const sysAdmin = [
    'אתה העוזר של מנהל קו טלפון עם בינה מלאכותית. אתה מדבר עם המנהל עצמו באתר הניהול, בעברית, בשפה נקייה ומכובדת.',
    'המנהל יכול לתת לך הוראות לקו: על מה ה-AI בקו ידבר ועל מה לא, באיזה סגנון לענות וכו׳. כשהוא נותן הוראה כזו, הוסף אותה כהוראה קצרה וברורה בגוף שני (למשל: "אל תדבר על ספורט").',
    'כשהוא מבקש לבטל הוראה, הסר אותה לפי המזהה שלה. אם לא ברור לאיזו הוראה הוא מתכוון, שאל.',
    'אפשר גם לענות על שאלות על מה שקורה בקו לפי הנתונים שמצורפים.',
    'החזר JSON בלבד, בלי שום טקסט מסביב: {"reply":"תשובה למנהל","add":["הוראה חדשה"],"remove":["מזהה"]}. add ו-remove ריקים אם אין שינוי.',
    `ההוראות הנוכחיות בקו: ${rules.length ? rules.map((r) => `[${r.id}] ${r.text}`).join(' | ') : 'אין'}.`,
    context ? `נתונים על הקו: ${context}` : '',
  ].join(' ');
  const out = await complete([
    { role: 'system', content: sysAdmin },
    ...history.slice(-12).map((m) => ({ role: m.role === 'admin' ? 'user' : 'assistant', content: m.text })),
    { role: 'user', content: text },
  ], 500);
  try {
    const j = JSON.parse(String(out).match(/\{[\s\S]*\}/)[0]);
    return {
      reply: String(j.reply || 'בוצע'),
      add: Array.isArray(j.add) ? j.add.map(String).filter(Boolean).slice(0, 5) : [],
      remove: Array.isArray(j.remove) ? j.remove.map(String) : [],
    };
  } catch {
    return { reply: out ? String(out).replace(/[{}"]/g, '').slice(0, 1500) : 'לא הצלחתי לענות כרגע, נסה שוב', add: [], remove: [] };
  }
}
