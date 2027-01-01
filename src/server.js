import express from 'express';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { YemotRouter, CallError } from 'yemot-router2';
import { cfg, adminKeyOk } from './config.js';
import { clean, chunk } from './tts.js';
import * as ai from './ai.js';
import { warmUp as llmWarm } from './llm.js';
import { downloadRecording, deleteRecording, tokenFor } from './yemot.js';
import { fetchPage } from './web.js';
import * as web from './browser.js';
import { forumFor, dropForum, isForumHost, probeForum, FORUMS, ago } from './nodebb.js';
import * as mail from './mail.js';
import * as gmail from './gmail.js';
import { calc, zmanim, isZmanimQ, dafYomi, parsha, currency } from './extras.js';
import * as users from './users.js';
import { sendLoginEmail } from './notify.js';
import { addPoolRoutes, allKeys, isDonor } from './pool.js';
import { withCaller } from './ctx.js';
import * as gscript from './gscript.js';
import * as gchat from './gchat.js';
import * as alerts from './alerts.js';
import { tokens as yemotTokens, uploadText, getText } from './yemot.js';
import { addKeyRoutes } from './keyspage.js';
import { EMOJI_MENU, emojify, spokenEmoji } from './emoji.js';
import { saveVoice, voiceUrl, voiceIdsIn, loadVoice, addVoiceRoutes } from './voicemsg.js';
import { voiceFile, uploadAudio, toMp3, toPhoneWav, googleVoiceOn, DEFAULT_VOICE, RATES, VOICES, VOICE_CATS, voicesIn, catOf, voiceAvailable, defaultVoice, edgeVoiceOn } from './voice.js';
import { getSetting, setSetting as setLineSetting, addRule, listRules, removeRule } from './rules.js';
import { addMyRoutes } from './my.js';
import { addHomeRoutes } from './home.js';
import { addAdminRoutes, blockInfo, roleOf, blockPhone, unblockPhone, recentAll, phoneSummary, createAdminCode, addStaff, removeStaff, staffList, showPhone, isBlocked, logQuery, logAnswer, recentFor, qaFor, lineContext } from './admin.js';
import { adminChat } from './ai.js';

// הקו מיועד רק למייל, לצ'אט ולעוזר שלהם
const MAIL_CHAT_ONLY = process.env.MAIL_CHAT_ONLY !== '0';
const T = (data) => ({ type: 'text', data: clean(data) });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// שגיאות "בקרה" של הספרייה (ניתוק, יציאה) חייבות לעבור הלאה ולא להיבלע
const isControl = (e) => e instanceof CallError;

// ---------- כלי עזר לשיחה ----------

// הקול של המתקשר: קול גוגל שבחר (או ברירת המחדל), או הקול הרגיל של ימות
const voiceOf = (call) => {
  const s = users.getSettings(call.phone);
  return { voice: s.voice && voiceAvailable(s.voice) ? s.voice : defaultVoice(), rate: RATES[s.speed] || RATES.normal };
};
// הודעה להשמעה: קובץ בקול של גוגל אם אפשר, אחרת טקסט בקול של ימות
async function say(call, text) {
  const t = clean(text);
  const { voice, rate } = voiceOf(call);
  const f = await voiceFile(t, voice, rate, tokenFor(call));
  return f ? { type: 'file', data: f } : T(t);
}

// שואל שאלה עם הקשה אחת
async function ask(call, text, allowed, opts = {}) {
  return call.read([await say(call, text)], 'tap', {
    max_digits: 1,
    min_digits: 1,
    sec_wait: 7,
    digits_allowed: allowed,
    ...opts,
  });
}

// פקודה קולית במקום הקשה: מקשיבים, ומתאימים את מה שנאמר לאחת האפשרויות. מחזיר את המקש, או null
async function voicePick(call, options) {
  const t = await listen(call, 'מה לעשות?', 8, null);
  const hit = t && options.find(([re]) => re.test(t));
  if (!hit) {
    await speak(call, t ? `לא הבנתי: ${t}` : 'לא שמעתי');
    return null;
  }
  return hit[1];
}

// ממתין לפעולה ארוכה (ג'מיני, אתר) ומשמיע מוזיקה. ימות לא מחכה יותר מכמה שניות לתשובה,
// לכן כל שנייה-שתיים חוזרים אליה עם הודעת המתנה קצרה עד שהפעולה מסתיימת.
// משפטי המתנה טבעיים במקום "אנא המתן" קבוע
const WAITS = ['רגע, אני בודק', 'שנייה', 'רק רגע', 'בודק ומיד חוזר', 'רגע אחד'];

async function waitFor(call, promise, maxMs = 90000) {
  let state = 'pending';
  let value;
  let error;
  promise.then(
    (v) => ((state = 'ok'), (value = v)),
    (e) => ((state = 'err'), (error = e)),
  );
  await Promise.race([promise.catch(() => {}), sleep(allKeys().length || cfg.cerebrasKey || cfg.cfToken ? 2000 : 300)]);
  const started = Date.now();
  let first = true;
  while (state === 'pending') {
    if (Date.now() - started > maxMs) throw new Error('הפעולה לקחה יותר מדי זמן');
    await call.read(
      first ? [T(WAITS[Math.floor(Math.random() * WAITS.length)])] : [{ type: 'music_on_hold', data: { musicName: cfg.music, maxSec: 3 } }],
      'tap',
      { max_digits: 1, min_digits: 1, sec_wait: 1, allow_empty: true, empty_val: 'None', digits_allowed: [] },
    );
    first = false;
    await Promise.race([promise.catch(() => {}), sleep(100)]);
  }
  if (state === 'err') throw error;
  return value;
}

// מקליט את המחייג ומתמלל. מחזיר טקסט (ריק אם לא נשמע דבר)
async function listen(call, prompt, maxLen = 25, kind = 'דיבור') {
  const txt = await listenRaw(call, prompt, maxLen);
  if (kind) logQuery(call.phone, kind, txt);
  return txt;
}

async function listenRaw(call, prompt, maxLen = 25) {
  // זיהוי דיבור של ימות עצמה: בלי הורדת הקלטה ובלי תמלול נוסף. אם לא הובן, חוזרים להקלטה
  if (cfg.yemotStt && !cfg.mock) {
    try {
      const t = await call.read([T(prompt)], 'stt', { lang: 'iw-IL', max_length: maxLen, quiet_max: 2, use_records_recognition_engine: true, block_typing: undefined, allow_empty: true });
      const txt = String(t ?? '').trim();
      if (txt && txt !== 'None') return txt;
      prompt = 'לא הבנתי, אמור שוב';
    } catch (e) {
      // שגיאת הגדרה (לא ניתוק שיחה): ממשיכים להקלטה רגילה
      if (isControl(e) && !/option|mode|invalid/i.test(String(e.message))) throw e;
      console.warn('stt של ימות נכשל:', e.message);
    }
  }
  const path = await call.read([await say(call, prompt)], 'record', {
    no_confirm_menu: true,
    min_length: 1,
    max_length: maxLen,
    file_name: `q${Date.now() % 100000000}`,
  });
  if (!path || path === 'None') return '';
  const token = tokenFor(call);
  const job = (async () => {
    const wav = await downloadRecording(path, token);
    deleteRecording(path, token);
    return ai.transcribe(wav);
  })();
  return (await waitFor(call, job)).trim();
}

// מקריא טקסט בקטעים. 1 או 0 = עצירה, 4 = אחורה, 6 = דילוג
async function speak(call, text, anyKey = false) {
  // כל מה שהקו אומר נרשם לתיק, חוץ מתוכן מיילים
  if (!call.noLog && text) logAnswer(call.phone, 'הקו אמר', String(text).slice(0, 2000));
  const parts = chunk(text);
  if (!parts.length) {
    await call.read([T('אין מה להקריא')], 'tap', { max_digits: 1, sec_wait: 1, allow_empty: true, empty_val: 'None', digits_allowed: [] });
    return 'done';
  }
  // מכינים מראש את הקבצים של כמה קטעים, כדי שלא יהיו הפסקות
  const msgs = parts.map((p, j) => (j < 6 ? say(call, p) : null));
  let i = 0;
  while (i < parts.length) {
    const k = await call.read([await (msgs[i] || say(call, parts[i]))], 'tap', {
      max_digits: 1,
      min_digits: 1,
      sec_wait: 1,
      allow_empty: true,
      empty_val: 'None',
      digits_allowed: anyKey ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] : [0, 1, 4, 6],
    });
    if (k === '0' || k === '1' || (anyKey && /^\d$/.test(k || '') && k !== '4' && k !== '6')) return 'stop';
    if (k === '4') i = Math.max(0, i - 1);
    else i += 1;
  }
  return 'done';
}

// מכסת שאלות יומית למי שלא תרם מפתח (0 = ללא הגבלה, נקבע באתר הניהול)
const daily = new Map();
async function quotaOk(call) {
  const limit = Number(getSetting('dailyLimit', 0));
  if (!limit || !call.phone || isDonor(call.phone)) return true;
  const k = `${new Date().toISOString().slice(0, 10)}|${call.phone}`;
  const n = (daily.get(k) || 0) + 1;
  daily.set(k, n);
  if (daily.size > 5000) daily.clear();
  if (n <= limit) return true;
  await speak(call, 'הגעת למכסת השאלות להיום. אפשר להמשיך מחר');
  return false;
}

// כתובת אתר כמו שאומרים אותה בטלפון: 129.159.151.3:6080 -> 129 נקודה 159 ... נקודתיים 6080
const spokenSite = (p) => `${(cfg.baseUrl || '').replace(/^https?:\/\//, '').replace(/\./g, ' נקודה ').replace(/:/g, ' נקודתיים ')} לוכסן ${p}`;


// ---------- היסטוריה: שומעים שאלות ותשובות קודמות, ואפשר להמשיך מכל אחת ----------
const spokenWhen = (t) => new Date(t).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
async function historyMode(call) {
  if (!call.phone) return speak(call, 'אין היסטוריה לשיחה ממספר חסוי');
  const items = qaFor(call.phone, 15);
  if (!items.length) return speak(call, 'עדיין אין היסטוריה');
  let i = 0;
  while (true) {
    const it = items[i];
    const c = await ask(call, `${i + 1} מתוך ${items.length}. ${spokenWhen(it.t)}. שאלת: ${it.q}. לשמיעת התשובה הקש 1, להבאה אחריה 2, לקודמת 4, להמשך שיחה מהנושא הזה 5, לחזרה 0`, [0, 1, 2, 4, 5], { sec_wait: 8, allow_empty: true, empty_val: '2' });
    if (c === '0') return;
    if (c === '1') await speak(call, it.a || 'לא נשמרה תשובה');
    else if (c === '4') i = Math.max(0, i - 1);
    else if (c === '5') {
      users.saveLastChat(call.phone, [{ role: 'user', text: it.q }, { role: 'model', text: it.a || '' }]);
      return chatMode(call, { prompt: 'ממשיכים מהנושא הזה. מה תרצו לשאול?' });
    } else if (c === '2') {
      if (i + 1 >= items.length) {
        await speak(call, 'זו הייתה האחרונה');
        return;
      }
      i += 1;
    }
  }
}

// מזג אוויר מ-open-meteo (חינם, בלי מפתח). ברירת מחדל: ירושלים
const WCODE = { 0: 'בהיר', 1: 'בהיר ברובו', 2: 'מעונן חלקית', 3: 'מעונן', 45: 'ערפל', 48: 'ערפל', 51: 'טפטוף קל', 53: 'טפטוף', 55: 'טפטוף חזק', 61: 'גשם קל', 63: 'גשם', 65: 'גשם חזק', 71: 'שלג קל', 73: 'שלג', 75: 'שלג כבד', 80: 'ממטרים קלים', 81: 'ממטרים', 82: 'ממטרים חזקים', 95: 'סופת רעמים', 96: 'סופת רעמים וברד', 99: 'סופת רעמים וברד' };
async function weatherFor(city) {
  let lat = 31.78, lon = 35.22, name = 'ירושלים';
  const known = { 'ביתר עילית': [31.696, 35.116], 'בני ברק': [32.084, 34.834], 'מודיעין עילית': [31.933, 35.041], 'בית שמש': [31.745, 34.988], 'אלעד': [32.052, 34.951], 'צפת': [32.965, 35.496], 'תל אביב': [32.085, 34.781], 'חיפה': [32.794, 34.99], 'אשדוד': [31.804, 34.655], 'נתניה': [32.332, 34.86], 'פתח תקווה': [32.087, 34.887], 'טבריה': [32.795, 35.531], 'ערד': [31.259, 35.212], 'אופקים': [31.317, 34.62], 'רכסים': [32.75, 35.1], 'חריש': [32.46, 35.04], 'קרית ספר': [31.933, 35.041], 'באר שבע': [31.252, 34.791], 'ירושלים': [31.78, 35.22] };
  const k = Object.keys(known).find((n) => city && (city.includes(n) || n.includes(city)));
  if (k) [lat, lon, name] = [...known[k], k];
  else if (city) {
    const g = await fetch(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=he&name=${encodeURIComponent(city)}`, { signal: AbortSignal.timeout(4000) }).then((r) => r.json()).catch(() => null);
    const p = g?.results?.[0];
    if (!p) return `לא מצאתי את ${city}`;
    ({ latitude: lat, longitude: lon, name } = p);
  }
  const w = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code&timezone=Asia%2FJerusalem&forecast_days=2`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
  const c = w.current, d = w.daily;
  const day = (i) => `${WCODE[d.weather_code[i]] || 'משתנה'}, בין ${Math.round(d.temperature_2m_min[i])} ל-${Math.round(d.temperature_2m_max[i])} מעלות${d.precipitation_probability_max[i] >= 30 ? `, סיכוי לגשם ${d.precipitation_probability_max[i]} אחוז` : ''}`;
  return `ב${name} עכשיו ${Math.round(c.temperature_2m)} מעלות, ${WCODE[c.weather_code] || 'משתנה'}. היום ${day(0)}. מחר ${day(1)}`;
}

// זמני שבת (ביתר עילית, הדלקה 40 דקות לפני השקיעה) מ-hebcal
async function shabbatTimes() {
  const r = await fetch('https://www.hebcal.com/shabbat?cfg=json&latitude=31.6967&longitude=35.1197&tzid=Asia/Jerusalem&b=40&M=on&lg=he', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const items = (await r.json()).items || [];
  const hm = (d) => new Date(d).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: 'numeric', minute: '2-digit', hour12: false });
  const c = items.find((i) => i.category === 'candles');
  const h = items.find((i) => i.category === 'havdalah');
  const p = items.find((i) => i.category === 'parashat');
  if (!c && !h) return null;
  return `${p?.hebrew ? `${p.hebrew}. ` : ''}${c ? `הדלקת נרות בירושלים והסביבה בשעה ${hm(c.date)}` : ''}${c && h ? ', ' : ''}${h ? `צאת השבת בשעה ${hm(h.date)}` : ''}. הזמנים לפי לוח ירושלים, כדאי לבדוק בלוח המקומי`;
}

// שעה ותאריך לפי שעון ישראל, בלי לפנות ל-AI
function quickAnswer(q) {
  const t = String(q).replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  const f = (o, loc = 'he-IL') => new Intl.DateTimeFormat(loc, { timeZone: 'Asia/Jerusalem', ...o }).format(new Date());
  if (/^(מה |כמה )?(השעה|השעה עכשיו|שעה)( עכשיו| כרגע)?$/.test(t) || /^כמה השעה/.test(t)) return `השעה ${f({ hour: 'numeric', minute: '2-digit', hour12: false })}`;
  if (/^(איזה|מה) יום (היום|זה היום|הלילה)?$/.test(t)) return `היום יום ${f({ weekday: 'long' })}`;
  if (/^(מה |איזה )?(התאריך העברי|התאריך היום העברי|תאריך עברי)( היום)?$/.test(t) || /^מה התאריך העברי/.test(t)) return `התאריך העברי היום, ${f({ day: 'numeric', month: 'long', year: 'numeric' }, 'he-u-ca-hebrew')}`;
  if (/^(מה |איזה )?(התאריך|תאריך)( היום| הלועזי)?$/.test(t)) return `היום ${f({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}`;
  return null;
}

// ---------- שלוחה 1: צ'אט ----------
// שיחה רציפה עם העוזר: מדברים, הוא עונה, ומיד אפשר לדבר שוב. בלי תפריטים באמצע.
// לחיצה על 1 באמצע תשובה עוצרת אותה. "די" / "תפריט" / שתי שתיקות - חזרה לתפריט.
// העוזר גם מבצע פעולות: חיפוש עדכני, כניסה לאתר, פורום, מייל, זיכרון, הגדרות.
async function chatMode(call, opts = {}) {
  // ממשיכים את השיחה הקודמת אם היא הייתה ב-3 הימים האחרונים
  const prev = users.getLastChat(call.phone);
  const history = prev ? [...prev] : [];
  const persona = () => users.personaOf(call.phone);
  let prompt = opts.prompt || (call.chatHintGiven ? 'כן?' : 'דברו אחרי הצליל, וסולמית בסוף');
  let sources = [];
  let lastQuery = '';
  let searchPage = 1;
  call.chatHintGiven = true;
  let silent = 0;
  let last = '';
  // אומרים את התשובה, ואת המשפט האחרון שלה משמיעים כהודעה שלפני הצליל. כך הצליל נשמע מיד בסופה, בלי "כן?" מיותר
  const sayThenListen = async (text) => {
    const parts = chunk(text);
    const lastPart = parts.pop() || '';
    const sents = lastPart.split(/(?<=[.!?])\s+/).filter(Boolean);
    const tail = sents.pop() || '';
    const head = [...parts, sents.join(' ')].filter(Boolean).join(' ');
    if (head) {
      const nl = call.noLog;
      if (!nl && text) logAnswer(call.phone, 'הקו אמר', String(text).slice(0, 2000));
      call.noLog = true;
      try {
        // הקשה על מקש כלשהו באמצע ההקראה עוצרת אותה ועוברת ישר להאזנה לפקודה
        if ((await speak(call, head, true)) === 'stop') {
          prompt = 'כן, מה הפקודה?';
          return;
        }
      } finally {
        call.noLog = nl;
      }
    } else if (!call.noLog && text) logAnswer(call.phone, 'הקו אמר', String(text).slice(0, 2000));
    prompt = tail || 'כן?';
  };
  let firstQ = opts.first || '';
  while (true) {
    const q = firstQ || (await listen(call, prompt, 30, 'שיחה עם AI'));
    firstQ = '';
    prompt = 'כן?';
    if (!q) {
      if (++silent >= 2) return;
      prompt = 'לא שמעתי. אפשר לדבר שוב, או לומר תפריט';
      continue;
    }
    silent = 0;
    if (/^\s*(תחזור על זה|שוב|עוד פעם|לא שמעתי)\s*[.?!]*\s*$/.test(q) && last) {
      await sayThenListen(last);
      continue;
    }
    if (/^\s*(היסטוריה|ההיסטוריה|מה שאלתי|מה דיברנו|שיחות קודמות)[^.?!]{0,15}[.?!]?\s*$/.test(q)) {
      await historyMode(call);
      await speak(call, 'חזרנו לשיחה. מה עוד?');
      continue;
    }
    // פקודות מהירות שלא צריכות AI: מהירות דיבור, עזרה, תשובות קצרות
    const qq = q.replace(/[?.!,]/g, '').trim();
    let cmd = null;
    if (/^(תדבר|דבר|תקריא)? ?(יותר )?(לאט|לאט יותר|יותר לאט)$/.test(qq)) {
      users.setSetting(call.phone, 'speed', 'slow');
      cmd = 'בסדר, אדבר לאט יותר';
    } else if (/^(תדבר|דבר|תקריא)? ?(יותר )?(מהר|מהר יותר|יותר מהר)$/.test(qq)) {
      users.setSetting(call.phone, 'speed', 'fast');
      cmd = 'בסדר, אדבר מהר יותר';
    } else if (/^(תדבר|דבר)? ?(במהירות|בקצב) רגיל[הא]?$/.test(qq)) {
      users.setSetting(call.phone, 'speed', 'normal');
      cmd = 'חזרתי לקצב רגיל';
    } else if (/^(תחליף|החלף|תשנה|שנה) (את ה)?קול|^קול אחר$/.test(qq)) {
      const vs = VOICES.filter((x) => x.id !== 'yemot' && voiceAvailable(x.id));
      if (vs.length < 2) cmd = 'בקו יש כרגע קול אחד';
      else {
        const named = vs.find((x) => qq.includes(x.name.replace(/^קול /, '')));
        const cur = users.getSettings(call.phone).voice || defaultVoice();
        // "תחליף קול טבעי" / "ברור" / "פשוט": מסתובבים רק בתוך הקטגוריה
        const wantCat = /טבעי/.test(qq) ? 'natural' : /ברור/.test(qq) ? 'clear' : /פשוט/.test(qq) ? 'simple' : null;
        const pool = wantCat ? vs.filter((x) => catOf(x).id === wantCat) : vs;
        const next = named || pool[(pool.findIndex((x) => x.id === cur) + 1) % pool.length] || vs[0];
        users.setSetting(call.phone, 'voice', next.id);
        cmd = `עברתי ל${next.name}, מה${catOf(next).name}. ככה אני נשמע עכשיו. אפשר לומר שוב תחליף קול`;
      }
    } else if (/^(איזה|אילו) קולות( יש)?$/.test(qq)) {
      const cats = VOICE_CATS.map((c) => [c, voicesIn(c.id).filter((x) => voiceAvailable(x.id))]).filter(([, v]) => v.length);
      cmd = cats.length > 1 ? `${cats.map(([c, v]) => `${c.name}: ${v.map((x) => x.name).join(', ')}`).join('. ')}. כדי לעבור, אמרו תחליף קול` : 'בקו יש כרגע קול אחד';
    } else if (/^(עזרה|מה אתה יודע לעשות|מה אפשר לעשות|מה אפשר לבקש|מה אתה יכול לעשות)$/.test(qq)) {
      cmd = 'אני עוזר במייל ובצ׳אט. אפשר לומר למשל: תקריא לי את המיילים, תסכם לי מה חשוב, תענה לדוד שאני מגיע, תכתוב מייל לדוד ותצרף את החוזה מהדרייב, מה יש לי בצ׳אט, או תכתוב לדוד בצ׳אט שאני בדרך. אפשר גם לומר תחליף קול, תדבר לאט, תדבר מהר, תחזור על זה, או תפריט';
    } else if (/^(תענה|תדבר)? ?(בקצרה|קצר|יותר קצר|תקצר)( מעכשיו| תמיד)?$/.test(qq)) {
      users.addPref(call.phone, 'מעדיף תשובות קצרות מאוד, משפט או שניים');
      cmd = 'בסדר, מעכשיו אענה בקצרה';
    }
    // הקו הוא רק למייל ולצ'אט: בלי מזג אוויר, זמנים, מחשבון ופתקים
    if (!MAIL_CHAT_ONLY) {
      if (!cmd && /^(מה )?(מזג ה?אוויר|התחזית)( היום| עכשיו| מחר| בחוץ)?$/.test(qq)) cmd = await waitFor(call, weatherFor('').catch(() => null));
      if (!cmd && /(נכנסת|יוצאת|כניסת|יציאת|הדלקת נרות|זמני) ?(ה)?שבת|הדלקת נרות|מוצאי שבת|הבדלה/.test(qq)) cmd = await waitFor(call, shabbatTimes().catch(() => null));
      if (!cmd) {
        const mathAns = calc(qq);
        if (mathAns) cmd = mathAns;
      }
      if (!cmd && /^(מה )?(פרשת השבוע|הפרשה)( של השבוע)?$/.test(qq)) cmd = await waitFor(call, parsha().catch(() => null));
      if (!cmd && /^(מה )?(הדף היומי|דף יומי)( היום)?$/.test(qq)) cmd = await waitFor(call, dafYomi().catch(() => null));
      if (!cmd && isZmanimQ(qq)) cmd = await waitFor(call, zmanim(qq).catch(() => null));
      if (!cmd && /^(כמה (שווה|שווים|זה)|מה השער|שער)/.test(qq)) cmd = await waitFor(call, currency(qq).catch(() => null));
      if (!cmd && call.phone) {
        let nm;
        if ((nm = qq.match(/^(?:תרשום|תכתוב|תשמור)(?: לי)?(?: פתק)?(?: ש| ל)?\s+(.+)$/)) && !/רשימת קניות/.test(qq) && !/מייל|אימייל|צ['׳]?אט|צאט|הודעה|תשובה/.test(qq)) {
          cmd = users.addNote(call.phone, nm[1]) ? `רשמתי פתק: ${nm[1]}` : 'לא הצלחתי לרשום';
        } else if ((nm = qq.match(/^תוסיף (?:לי )?(?:ל)?רשימת (?:ה)?קניות\s+(.+)$/) || qq.match(/^תוסיף (.+) ל(?:רשימת )?(?:ה)?קניות$/))) {
          cmd = users.addNote(call.phone, nm[1], 'shop') ? `הוספתי לרשימת הקניות: ${nm[1]}` : 'לא הצלחתי להוסיף';
        } else if (/^(תקריא|תשמיע|מה יש|מה) ?(לי )?(את )?(ה)?(פתקים|רשימת הקניות|רשימת קניות|בפתקים|ברשימת הקניות|ברשימת קניות)$/.test(qq)) {
          const list = /קניות/.test(qq) ? 'shop' : 'notes';
          const it = users.getNotes(call.phone, list);
          cmd = it.length ? `${list === 'shop' ? 'ברשימת הקניות' : 'בפתקים'} יש ${it.length}. ${it.map((x, i) => `${i + 1}, ${x}`).join('. ')}` : list === 'shop' ? 'רשימת הקניות ריקה' : 'אין לך פתקים';
        } else if (/^תנקה (לי )?(את )?(ה)?(פתקים|רשימת הקניות|רשימת קניות)$/.test(qq)) {
          users.clearNotes(call.phone, /קניות/.test(qq) ? 'shop' : 'notes');
          cmd = /קניות/.test(qq) ? 'רשימת הקניות נוקתה' : 'הפתקים נמחקו';
        }
      }
    }
    if (cmd) {
      last = cmd;
      await sayThenListen(cmd);
      continue;
    }
    // תשובות מיידיות בלי AI: שעה, יום ותאריך (עברי ולועזי)
    const quick = MAIL_CHAT_ONLY ? null : quickAnswer(q);
    if (quick) {
      history.push({ role: 'user', text: q }, { role: 'model', text: quick });
      users.saveLastChat(call.phone, history);
      last = quick;
      await sayThenListen(quick);
      continue;
    }
    if (!(await quotaOk(call))) return;
    // "תיכנס לתוצאה השנייה" אחרי חיפוש
    const ord = sources.length && q.match(/(?:תיכנס|תפתח|כנס|פתח)[^\d]*(ראשונ|שני|שלישי|רביעי|1|2|3|4)/) || (sources.length && /^\s*(?:ת?יכנס|תפתח|פתח|כנס)(?:\s+(?:לשם|אליו|אליה|לאתר|לתוצאה))?\s*[.!?]*\s*$/.test(q) ? [0, 'ראשונ'] : null);
    if (ord) {
      const n = { ראשונ: 0, שני: 1, שלישי: 2, רביעי: 3, 1: 0, 2: 1, 3: 2, 4: 3 }[ord[1]];
      if (sources[n]) {
        await speak(call, `נכנס ל${sources[n].title}`);
        await browse(call, sources[n].url);
        await sayThenListen('חזרנו. מה עוד?');
        continue;
      }
    }
    if (/^\s*(מקורות|איפה מצאת|מאיפה זה)\s*[?.!]*\s*$/.test(q) && sources.length) {
      await speak(call, `מצאתי ב: ${sources.slice(0, 4).map((s, i) => `${i + 1}, ${s.title}`).join('. ')}. כדי להיכנס, אמרו למשל תיכנס לראשון`);
      continue;
    }
    if (sources.length && /^\s*(תקריא|תקרא|תשמיע|מה)\s*(לי\s*)?(את\s*)?(ה)?תוצאות\s*[?.!]*\s*$/.test(q)) {
      await speak(call, `${sources.slice(0, 6).map((x, i) => `${i + 1}, ${x.title}, מאתר ${hostOf(x.url).replace(/\./g, ' נקודה ')}`).join('. ')}. כדי לשמוע תוכן של תוצאה אמרו למשל תסכם את השנייה, ואם רוצים להיכנס, תיכנס לשלישית`);
      continue;
    }
    const sum = sources.length && q.match(/^\s*(?:תסכם|תקריא|תקרא|ספר לי על|מה כתוב ב)[^\d]{0,12}(ראשונ|שני|שלישי|רביעי|חמישי|1|2|3|4|5)/);
    if (sum) {
      const n = { ראשונ: 0, שני: 1, שלישי: 2, רביעי: 3, חמישי: 4, 1: 0, 2: 1, 3: 2, 4: 3, 5: 4 }[sum[1]];
      if (sources[n]) {
        let t = 'לא הצלחתי לקרוא את הדף הזה';
        try {
          const pg = await waitFor(call, fetchPage(sources[n].url));
          t = await waitFor(call, ai.summarize(pg.text));
        } catch (e) {
          if (isControl(e)) throw e;
        }
        history.push({ role: 'user', text: q }, { role: 'model', text: t });
        last = t;
        await sayThenListen(`${t}. אפשר לבקש תסכם את התוצאה הבאה, או תיכנס אליה`);
        continue;
      }
    }
    if (lastQuery && /^\s*(עוד תוצאות|תחפש עוד|עוד חיפוש|תמשיך לחפש|עוד מקורות|תראה עוד)\s*[?.!]*\s*$/.test(q)) {
      searchPage++;
      const more = await waitFor(call, ai.search(lastQuery, persona(), { page: searchPage }));
      sources = more.sources || [];
      last = more.answer;
      await sayThenListen(`${more.answer}${sources.length ? '. אפשר לומר תקריא תוצאות' : ''}`);
      continue;
    }
    const always = false; // העוזר עוזר רק במייל ובצ'אט: בלי חיפוש ברשת
    // שיחה פשוטה עם AI: בלי פעולות בחשבון, רק שאלות ותשובות
    if (opts.plain && /^(די|תפריט|יציאה|ביי|זהו|תודה זהו)[\s.!?]*$/.test(qq)) {
      await speak(call, 'חוזרים לתפריט');
      return;
    }
    const r = opts.plain ? { text: await waitFor(call, ai.chat(history, q, persona(), false, false)) } : await waitFor(call, ai.chat(history, q, [persona(), liveContext(call)].filter(Boolean).join('. '), true, always));
    let privateAnswer = false;
    history.push({ role: 'user', text: q });
    let answer = '';
    switch (r.action) {
      case 'menu':
        await speak(call, 'חוזרים לתפריט');
        return;
      case 'search': {
        const res = await waitFor(call, ai.search(await waitFor(call, ai.fixQuery(r.query || q)), persona()));
        answer = res.answer;
        sources = res.sources || [];
        lastQuery = r.query || q;
        searchPage = 1;
        if (r.enter === true && /מתמחים|mitmachim/i.test(r.query || q)) {
          await forumMode(call, 'mitmachim.top');
          answer = 'חזרנו. מחכה להוראות';
          break;
        }
        if (r.enter === true && sources[0]) {
          await speak(call, `נכנס ל${sources[0].title}`);
          await browse(call, sources[0].url);
          answer = 'חזרנו. מחכה להוראות';
          break;
        }
        if (sources.length && !call.sourcesHinted) {
          call.sourcesHinted = true;
          answer += ' אפשר גם לומר תיכנס לשם, כדי לפתוח את התוצאה הראשונה, או מקורות, כדי לשמוע מאיפה זה.';
        }
        break;
      }
      case 'site': {
        const name = r.name || q;
        const sc = findShortcut(call, name);
        const url = sc ? sc.url : /מתמחים|mitmachim/i.test(name) ? 'https://mitmachim.top' : await waitFor(call, ai.findSite(name));
        if (url) {
          await browse(call, url);
          answer = 'חזרנו לשיחה. מה עוד?';
        } else answer = 'לא מצאתי את האתר הזה';
        break;
      }
      case 'account': {
        if (!call.phone) {
          answer = 'אי אפשר לנהל חשבון משיחה ממספר חסוי';
          break;
        }
        const ph = call.phone;
        const kb = { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' };
        const typed = async (prompt) => {
          const t = await call.read([await say(call, prompt)], 'tap', kb);
          return t && t !== 'None' ? String(t).trim() : '';
        };
        const u = users.getUser(ph);
        const sites = users.siteAccounts(ph);
        const hasG = !!users.getGScript(ph);
        const hasMail = !!(u?.google?.refresh || u?.app);
        switch (r.op) {
          case 'status':
            answer = `${hasG ? 'חשבון גוגל מחובר' : 'חשבון גוגל לא מחובר'}. ${hasMail ? 'מייל מחובר' : 'מייל נפרד לא מחובר'}. ${sites.length ? `פורומים מחוברים: ${sites.map((x) => `${FORUMS[x.host] || x.host} בשם ${x.username}`).join(', ')}` : 'אין פורומים מחוברים'}. ${users.hasWebPassword(ph) ? 'יש לך סיסמה קבועה לאתר' : 'אין סיסמה קבועה לאתר'}`;
            break;
          case 'memory_list': {
            const p = users.getPrefs(ph);
            answer = p.length ? `אני זוכר עליך ${p.length} דברים. ${p.map((x, i) => `${i + 1}, ${x}`).join('. ')}. כדי למחוק אמרו תשכח, ואת הנושא` : 'אני עדיין לא זוכר עליך כלום';
            break;
          }
          case 'memory_forget': {
            const p = users.getPrefs(ph);
            const t = String(r.text || '').trim();
            if (!p.length) answer = 'אין מה למחוק, אני לא זוכר עליך כלום';
            else if (t === 'הכל' || /^(את )?(הכל|כל מה שזכרת)$/.test(t)) {
              if ((await ask(call, `למחוק את כל ${p.length} הדברים שאני זוכר עליך? לאישור הקישו 1, לביטול 2`, [1, 2], { sec_wait: 8, allow_empty: true, empty_val: '2' })) === '1') {
                users.clearPrefs(ph);
                answer = 'מחקתי הכל';
              } else answer = 'בוטל';
            } else {
              const words = t.split(/\s+/).filter((w) => w.length > 1);
              const i = p.findIndex((x) => words.some((w) => x.includes(w)));
              if (i < 0) answer = 'לא מצאתי משהו כזה ברשימה. אפשר לומר מה אתה זוכר עליי, ואז לבחור מה למחוק';
              else {
                const gone = p[i];
                users.removePref(ph, i);
                answer = `שכחתי: ${gone}`;
              }
            }
            break;
          }
          case 'disconnect': {
            const t = String(r.text || '');
            let what = '';
            if (/גוגל|google/i.test(t)) what = 'google';
            else if (/מייל|ג.ימייל|gmail/i.test(t)) what = 'mail';
            else what = sites.find((x) => (FORUMS[x.host] || '').includes(t) || t.includes(FORUMS[x.host] || '\u0000') || x.host.includes(t))?.host || '';
            if (!what) answer = 'לא הבנתי מה לנתק. אפשר לומר למשל תנתק את גוגל, או תנתק את מתמחים טופ';
            else if ((await ask(call, `לנתק את ${what === 'google' ? 'חשבון גוגל' : what === 'mail' ? 'המייל' : FORUMS[what] || what}? לאישור הקישו 1, לביטול 2`, [1, 2], { sec_wait: 8, allow_empty: true, empty_val: '2' })) !== '1') answer = 'בוטל';
            else {
              if (what === 'google') users.removeGScript(ph);
              else if (what === 'mail') users.disconnectMail(ph);
              else {
                users.removeSiteAccount(ph, what);
                dropForum(ph, what);
              }
              answer = 'נותק';
            }
            break;
          }
          case 'set_password': {
            const a = await typed('הקלידו סיסמה קבועה לאתר, לפחות שישה תווים, ובסיום סולמית');
            if (a.length < 6) {
              answer = 'הסיסמה קצרה מדי, לא שונה כלום';
              break;
            }
            const b = await typed('הקלידו אותה שוב לאימות');
            if (a !== b) answer = 'הסיסמאות לא זהות, לא שונה כלום';
            else answer = users.setWebPassword(ph, a) ? 'הסיסמה נקבעה. עכשיו אפשר להיכנס לאתר עם מספר הטלפון והסיסמה, בלי קוד' : 'לא הצלחתי לקבוע סיסמה';
            break;
          }
          case 'set_username': {
            let name = String(r.text || '').trim();
            if (!name) name = (await listen(call, 'אמרו איזה שם משתמש לקבוע', 10, null)) || '';
            name = name.replace(/[.,!?]+$/, '').trim();
            if (!name) answer = 'לא שמעתי שם';
            else {
              const res = users.setUsername(ph, name);
              answer = res === 'ok' ? `שם המשתמש נקבע: ${name}. אפשר להיכנס איתו לאתר` : res === 'taken' ? 'השם הזה תפוס, אפשר לנסות שם אחר' : 'השם לא תקין, צריך בין שניים לשלושים תווים ולא רק ספרות';
            }
            break;
          }
          case 'web_code': {
            const code = users.createWebCode(ph).split('').join(', ');
            answer = `הקוד שלך הוא: ${code}. אחזור שוב: ${code}. תקף לרבע שעה. נכנסים לאתר ${spokenSite('my')}, ומזינים את מספר הטלפון ואת הקוד`;
            break;
          }
          case 'connect_google': {
            const code = users.gsLinkCode(ph).split('').join(', ');
            answer = `חיבור חשבון גוגל דורש פעם אחת דפדפן, כי גוגל מבקשת אישור בעצמה ואי אפשר לתת אותו בטלפון. קוד החיבור שלך הוא: ${code}. במחשב או בטלפון חכם נכנסים לאיזור האישי באתר ${spokenSite('my')}, ולוחצים על לחצו כאן להתחברות. אחרי שמאשרים הפעם, הכל עובד בטלפון בלי האתר`;
            break;
          }
          default:
            answer = 'לא הבנתי מה לעשות בחשבון';
        }
        break;
      }
      case 'forum_account': {
        const nm = String(r.name || '').replace(/^(ה)?(אתר|פורום)\s+/, '').trim();
        let host = Object.keys(FORUMS).find((h) => FORUMS[h] === nm || nm.includes(FORUMS[h]) || (nm.length > 3 && h.includes(nm)));
        if (!host && /מתמחים/.test(nm)) host = 'mitmachim.top';
        if (!host) {
          const u = await waitFor(call, ai.findSite(nm)).catch(() => null);
          const h = u ? hostOf(u) : '';
          if (h && (await waitFor(call, probeForum(h)))) host = h;
        }
        if (!host) answer = `לא מצאתי פורום בשם ${nm || 'הזה'}. אפשר לומר למשל תירשם למתמחים טופ`;
        else {
          if (r.mode === 'register') await forumRegister(call, host);
          else await forumConnect(call, host);
          answer = 'חזרנו לשיחה. מה עוד?';
        }
        break;
      }
      case 'forum':
        await forumMode(call, 'mitmachim.top');
        answer = 'חזרנו לשיחה. מה עוד?';
        break;
      case 'weather':
        try {
          answer = await waitFor(call, weatherFor(String(r.city || '').trim()));
        } catch (e) {
          if (isControl(e)) throw e;
          answer = 'לא הצלחתי לבדוק את מזג האוויר כרגע';
        }
        break;
      case 'mail_search': {
        const g = users.getGScript(call.phone);
        if (!g) {
          answer = 'חיפוש במיילים עובד עם חשבון גוגל מחובר. מחברים באיזור האישי באתר';
          break;
        }
        privateAnswer = true;
        try {
          const base = 'https://gmail.googleapis.com/gmail/v1/users/me/messages';
          const l = await waitFor(call, gscript.api(g, 'get', `${base}?maxResults=5&q=${encodeURIComponent(r.query || '')}`));
          const ids = (l.data?.messages || []).map((m) => m.id);
          const found = [];
          for (const id of ids) {
            const m = await waitFor(call, gscript.api(g, 'get', `${base}/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`));
            const h = (n) => (m.data?.payload?.headers || []).find((x) => x.name === n)?.value || '';
            found.push({ uid: id, from: h('From').replace(/\s*<[^>]+>/, '').replace(/"/g, '') || 'לא ידוע', fromAddr: h('From'), subject: h('Subject') || 'בלי נושא', text: String(m.data?.snippet || '').replace(/&#39;/g, "'").replace(/&quot;/g, '"') });
          }
          call.mailList = found;
          answer = found.length ? `מצאתי ${found.length} מיילים. ${found.map((m, i) => `${i + 1}, מאת ${m.from}, בנושא ${m.subject}. ${m.text.slice(0, 120)}`).join('. ')}` : 'לא מצאתי מיילים כאלה';
        } catch (e) {
          if (isControl(e)) throw e;
          answer = `לא הצלחתי לחפש במיילים: ${String(e.message).slice(0, 80)}`;
        }
        break;
      }
      // מיילים ישר מתוך השיחה: מקריא את החדשים, פותח מייל מסוים, עונה או שולח חדש
      case 'mail':
      case 'mail_open':
      case 'mail_reply':
      case 'mail_send': {
        const prov = providerFor(call);
        if (!prov) {
          await mailMode(call);
          answer = 'חזרנו לשיחה. מה עוד?';
          break;
        }
        privateAnswer = true;
        try {
          if (r.action === 'mail' || !call.mailList) call.mailList = await waitFor(call, prov.unread(8));
          const list = call.mailList || [];
          const pick = list[Math.max(0, Number(r.index || 1) - 1)];
          if (r.action === 'mail') {
            const snip = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 140);
            answer = list.length
              ? `יש ${list.length} מיילים חדשים. ${list.map((m, i) => `${i + 1}, מאת ${m.from}, בנושא ${m.subject}. ${snip(m.text)}`).join('. ')}. אפשר לומר למשל תקריא את הראשון, או תענה לשני ש...`
              : 'אין מיילים חדשים';
          } else if (r.action === 'mail_open') {
            if (!pick) answer = 'לא מצאתי את המייל הזה ברשימה';
            else {
              answer = `המייל מאת ${pick.from}, בנושא ${pick.subject}. ${pick.text || 'המייל ריק'}`;
              prov.markRead(pick.uid).catch(() => {});
            }
          } else if (r.action === 'mail_reply') {
            if (!pick || !r.text) answer = 'לא הבנתי על איזה מייל לענות או מה לכתוב';
            else {
              const ok = await ask(call, `לענות ל${pick.from}: ${r.text}. לשליחה הקישו 1, לביטול 2`, [1, 2], { sec_wait: 10 });
              if (ok === '1') {
                await waitFor(call, prov.sendReply(pick, r.text));
                prov.markRead(pick.uid).catch(() => {});
                answer = 'התשובה נשלחה';
              } else answer = 'בוטל, לא נשלח';
            }
          } else {
            answer = await richMailFlow(call, r);
          }
        } catch (e) {
          if (isControl(e)) throw e;
          answer = `לא הצלחתי לגשת למייל: ${String(e.message).slice(0, 80)}`;
        }
        break;
      }
      // גוגל צ'אט מתוך השיחה: רשימת שיחות, הקראה, ושליחה (תמיד עם אישור)
      case 'chat_list':
      case 'chat_open':
      case 'chat_send': {
        const g = users.getGScript(call.phone);
        if (!g) {
          answer = 'בשביל הצ׳אט צריך לחבר את חשבון הגוגל. אפשר לחבר מהתפריט הראשי: איזור אישי בהקשה 6, ואז 2 ו-1';
          break;
        }
        privateAnswer = true;
        try {
          if (r.action === 'chat_list' || !call.chatList) call.chatList = await waitFor(call, gchat.spaces(g, 9));
          const list = call.chatList || [];
          let pick = r.name ? gchat.findByName(list, r.name) : list[Math.max(0, Number(r.index || 1) - 1)];
          if (!pick && r.name && r.action !== 'chat_list') pick = await waitFor(call, gchat.findDm(g, r.name)).catch(() => null);
          if (r.action === 'chat_list') {
            const nu = list.filter((x) => x.unread).length;
            answer = list.length ? `${nu ? `יש ${nu} שיחות עם הודעות חדשות. ` : ''}${list.map((x, i) => `${i + 1}, ${x.name}${x.unread ? ', חדש' : ''}`).join('. ')}. אפשר לומר למשל תקריא את השיחה עם דוד, או תשלח לשני ש...` : 'אין שיחות בצ׳אט';
          } else if (!pick) answer = 'לא מצאתי את השיחה הזו ברשימה';
          else if (r.action === 'chat_open') {
            const ms = await waitFor(call, gchat.messages(g, pick.id, 6));
            gchat.markRead(g, pick.id);
            answer = ms.length ? `השיחה עם ${pick.name}. ${spokenChat(ms)}` : 'אין הודעות בשיחה הזו';
          } else if (!r.text) answer = 'לא הבנתי מה לשלוח';
          else {
            const ok = await ask(call, `לשלוח ל${pick.name}: ${spokenEmoji(r.text)}. לשליחה הקישו 1, לביטול 2`, [1, 2], { sec_wait: 10 });
            if (ok === '1') {
              await waitFor(call, gchat.send(g, pick.id, r.text));
              answer = 'ההודעה נשלחה';
            } else answer = 'בוטל, לא נשלח';
          }
        } catch (e) {
          if (isControl(e)) throw e;
          answer = e.code === 'scope' ? 'הצ׳אט עוד לא מאושר בחשבון שלך. צריך לפתוח שוב את קישור החיבור ולאשר' : `לא הצלחתי לגשת לצ׳אט: ${String(e.message).slice(0, 80)}`;
        }
        break;
      }
      case 'remember':
        if (call.phone && r.text) {
          users.addPref(call.phone, r.text);
          answer = 'רשמתי, אזכור את זה';
        } else answer = 'לא יכולתי לשמור את זה';
        break;
      case 'calendar':
      case 'add_event':
      case 'drive':
      case 'contacts':
      case 'tasks':
      case 'add_task':
      case 'done_task':
      case 'add_contact':
      case 'read_sheet':
      case 'files':
      case 'youtube_mine': {
        const g = users.getGScript(call.phone);
        if (!g) {
          answer = 'בשביל זה צריך לחבר את חשבון הגוגל שלך. עושים את זה באיזור האישי באתר, בכרטיס חיבור חשבון גוגל';
          break;
        }
        try {
          if (r.action === 'calendar') {
            const evs = await waitFor(call, gscript.call(g.url, g.secret, 'events', { date: r.date }));
            const t = (x) => new Date(x).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
            answer = evs.length ? `ביומן יש ${evs.length} אירועים. ${evs.map((e) => `${e.allDay ? 'כל היום' : `בשעה ${t(e.start)}`}, ${e.title}`).join('. ')}` : 'אין אירועים ביומן ביום הזה';
          } else if (r.action === 'contacts') {
            const u = 'https://people.googleapis.com/v1/people:searchContacts?readMask=names,phoneNumbers&query=' + encodeURIComponent(r.query || '');
            const x = await waitFor(call, gscript.api(g, 'get', u));
            const hits = (x.data?.results || []).map((h) => h.person).filter((p) => p?.phoneNumbers?.length).slice(0, 3);
            answer = hits.length ? hits.map((p) => `${p.names?.[0]?.displayName || ''}: ${p.phoneNumbers[0].value.replace(/\D/g, '').split('').join(' ')}`).join('. ') : 'לא מצאתי איש קשר כזה';
          } else if (r.action === 'files') {
            const mt = { slides: 'presentation', forms: 'form', sheets: 'spreadsheet', docs: 'document' }[r.kind] || 'document';
            const nm = String(r.query || '').replace(/['\\]/g, '').slice(0, 60);
            const q = `mimeType='application/vnd.google-apps.${mt}' and trashed=false${nm ? ` and name contains '${nm}'` : ''}`;
            const x = await waitFor(call, gscript.api(g, 'get', 'https://www.googleapis.com/drive/v3/files?pageSize=8&orderBy=modifiedTime%20desc&fields=files(name)&q=' + encodeURIComponent(q)));
            const fl = (x.data?.files || []).map((f) => f.name).filter(Boolean);
            const kindName = { slides: 'מצגות', forms: 'טפסים', sheets: 'גיליונות', docs: 'מסמכים' }[r.kind] || 'קבצים';
            answer = fl.length ? `מצאתי ${fl.length} ${kindName}, מהחדש לישן: ${fl.join('. ')}` : `לא מצאתי ${kindName}`;
          } else if (r.action === 'youtube_mine') {
            const subs = r.what === 'subscriptions';
            const u = subs ? 'https://www.googleapis.com/youtube/v3/subscriptions?mine=true&part=snippet&maxResults=15' : 'https://www.googleapis.com/youtube/v3/playlists?mine=true&part=snippet&maxResults=15';
            const x = await waitFor(call, gscript.api(g, 'get', u));
            const it = (x.data?.items || []).map((i) => i.snippet?.title).filter(Boolean);
            answer = it.length ? `${subs ? 'אתה עוקב אחרי' : 'יש לך רשימות השמעה'}: ${it.join('. ')}` : (subs ? 'לא מצאתי ערוצים שאתה עוקב אחריהם' : 'לא מצאתי רשימות השמעה');
          } else if (r.action === 'tasks') {
            const x = await waitFor(call, gscript.api(g, 'get', 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=20'));
            const ts = (x.data?.items || []).map((t) => t.title).filter(Boolean);
            answer = ts.length ? `יש ${ts.length} משימות. ${ts.join('. ')}` : 'אין משימות פתוחות';
          } else if (r.action === 'add_task') {
            await waitFor(call, gscript.api(g, 'post', 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks', { title: String(r.title || '').slice(0, 200) }));
            answer = 'הוספתי את המשימה';
          } else if (r.action === 'done_task') {
            const x = await waitFor(call, gscript.api(g, 'get', 'https://tasks.googleapis.com/tasks/v1/lists/@default/tasks?showCompleted=false&maxResults=50'));
            const want = String(r.title || '').trim();
            const t = (x.data?.items || []).find((i) => i.title && (i.title.includes(want) || want.includes(i.title)));
            if (!t) answer = `לא מצאתי משימה בשם ${want}`;
            else {
              await waitFor(call, gscript.api(g, 'patch', `https://tasks.googleapis.com/tasks/v1/lists/@default/tasks/${encodeURIComponent(t.id)}`, { status: 'completed' }));
              answer = `סימנתי שהמשימה ${t.title} בוצעה. כל הכבוד`;
            }
          } else if (r.action === 'add_contact') {
            const num = String(r.phone || '').replace(/[^\d+]/g, '');
            if (!r.name || num.length < 7) answer = 'כדי לשמור איש קשר צריך שם ומספר טלפון';
            else {
              const ok = await ask(call, `לשמור את ${r.name}, במספר ${num.split('').join(' ')}? לאישור הקישו 1, לביטול 2`, [1, 2]);
              if (ok === '1') {
                await waitFor(call, gscript.api(g, 'post', 'https://people.googleapis.com/v1/people:createContact', { names: [{ givenName: String(r.name).slice(0, 80) }], phoneNumbers: [{ value: num }] }));
                answer = `שמרתי את ${r.name} באנשי הקשר`;
              } else answer = 'בוטל';
            }
          } else if (r.action === 'read_sheet') {
            const nm = String(r.query || '').replace(/['\\]/g, '').slice(0, 60);
            const fq = `mimeType='application/vnd.google-apps.spreadsheet' and trashed=false${nm ? ` and name contains '${nm}'` : ''}`;
            const f = await waitFor(call, gscript.api(g, 'get', 'https://www.googleapis.com/drive/v3/files?pageSize=1&orderBy=modifiedTime%20desc&fields=files(id,name)&q=' + encodeURIComponent(fq)));
            const file = f.data?.files?.[0];
            if (!file) answer = 'לא מצאתי גיליון כזה';
            else {
              const v = await waitFor(call, gscript.api(g, 'get', `https://sheets.googleapis.com/v4/spreadsheets/${file.id}/values/A1:H25`));
              const rows = (v.data?.values || []).filter((row) => row.some((c) => String(c).trim()));
              answer = rows.length ? `הגיליון ${file.name}. ${rows.slice(0, 15).map((row) => row.filter((c) => String(c).trim()).join(', ')).join('. ')}${rows.length > 15 ? '. ויש עוד שורות' : ''}` : `הגיליון ${file.name} ריק`;
            }
          } else if (r.action === 'add_event') {
            const ok = await ask(call, `לקבוע ביומן: ${r.title}, ב-${new Date(r.start).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}? לאישור הקישו 1, לביטול 2`, [1, 2], { sec_wait: 8, allow_empty: true, empty_val: '2' });
            if (ok === '1') {
              await waitFor(call, gscript.call(g.url, g.secret, 'addEvent', { title: r.title, start: r.start, end: r.end }));
              answer = 'נקבע ביומן';
            } else answer = 'בוטל';
          } else {
            const doc = await waitFor(call, gscript.call(g.url, g.secret, 'readDoc', { q: r.query }));
            if (doc) {
              answer = `המסמך ${doc.name}. ${await waitFor(call, ai.summarize(doc.text))}`;
            } else {
              const fs2 = await waitFor(call, gscript.call(g.url, g.secret, 'drive', { q: r.query }));
              answer = fs2.length ? `מצאתי בדרייב: ${fs2.map((f) => f.name).join(', ')}` : 'לא מצאתי קבצים כאלה בדרייב';
            }
          }
        } catch (e) {
          if (isControl(e)) throw e;
          answer = `לא הצלחתי לגשת לחשבון גוגל: ${String(e.message).slice(0, 80)}`;
        }
        break;
      }
      case 'settings':
        await settingsMode(call);
        answer = 'חזרנו לשיחה. מה עוד?';
        break;
      default:
        answer = r.text || 'לא הבנתי, אפשר לומר במילים אחרות?';
    }
    history.push({ role: 'model', text: answer, ...(privateAnswer ? { priv: true } : {}) });
    if (history.length > (isDonor(call.phone) ? 40 : 20)) history.splice(0, 2);
    // תוכן מיילים לא נשמר בהיסטוריה הקבועה ולא נרשם לתיק
    users.saveLastChat(call.phone, history.map((h) => (h.priv ? { role: h.role, text: '(הוקראו מיילים)' } : { role: h.role, text: h.text })));
    last = answer;
    const nl = call.noLog;
    if (privateAnswer) call.noLog = true;
    try {
      await sayThenListen(answer);
    } finally {
      call.noLog = nl;
    }
  }
}

// פקודה קולית לסוכן. מחזיר את הפעולה שהסוכן הבין, או null אם לא נשמע דבר
async function agentCommand(call, page, history = []) {
  const cmd = await listen(call, 'העוזר החכם. אמור מה לעשות', 25, 'פקודה לסוכן');
  if (!cmd) {
    await speak(call, 'לא שמעתי');
    return null;
  }
  const act = await waitFor(call, ai.agent(page, cmd, history, users.personaOf(call.phone)));
  if (act?.action === 'open') logAnswer(call.phone, 'העוזר פתח', act.title || act.url);
  return act;
}

// ---------- דפדוף באתר: שיחה עם עוזר על הדף ----------
const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

// מאזין לבקשה. אחרי שתי שתיקות מציע תפריט מקשים קצר. מחזיר טקסט, או null ליציאה
async function hear(call, prompt, kind) {
  for (let miss = 0; miss < 2; miss++) {
    const t = await listen(call, miss ? 'לא שמעתי, אפשר לומר שוב' : prompt, 25, kind);
    if (t) return t;
  }
  const c = await ask(call, 'לא שמעתי. כדי לומר משהו הקש 1, ליציאה הקש 0', [0, 1], { sec_wait: 7, allow_empty: true, empty_val: '0' });
  return c === '1' ? hear(call, prompt, kind) : null;
}

// אם המתקשר אמר "תלחץ על X" ו-X הוא בדיוק שם של כפתור או קישור בדף, לוחצים מיד בלי לשאול את ה-AI
const nrm = (s) => String(s || '').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
// פקודות גלילה ורענון שברור מה הן, בלי לשאול את ה-AI
function quickPageCmd(cmd) {
  const c = String(cmd).replace(/[?.!,]/g, ' ').replace(/\s+/g, ' ').trim();
  if (/^(תרד|רד|תגלול|גלול|תגלול למטה|גלול למטה|תרד למטה|עוד למטה|הלאה)$/.test(c)) return { action: 'scroll', dir: 'down' };
  if (/^(תעלה|עלה|תגלול למעלה|גלול למעלה|תעלה למעלה)$/.test(c)) return { action: 'scroll', dir: 'up' };
  if (/^(תעלה|לך|תחזור|תרד)? ?(לראש הדף|להתחלה|לתחילת הדף|למעלה)$/.test(c)) return { action: 'scroll', dir: 'top' };
  if (/^(תרד|לך|תגלול)? ?(לסוף הדף|לסוף|לתחתית|לתחתית הדף)$/.test(c)) return { action: 'scroll', dir: 'bottom' };
  if (/^(תרענן|רענן|תטען מחדש|טען מחדש)( את הדף)?$/.test(c)) return { action: 'reload' };
  if (/^(מה יש בדף|מה אפשר לעשות|תקריא את הכפתורים|מה הכפתורים|אילו כפתורים יש|מה יש לעשות כאן)$/.test(c)) return { action: 'list' };
  return null;
}

// הקראה קצרה של מה שאפשר לעשות בדף עכשיו
function briefElements(page, n = 8) {
  const els = (page.els || []).slice(0, n);
  if (!els.length) return 'לא רואה כפתורים או שדות בחלק הזה של הדף. אפשר לומר תרד';
  return `אפשר ללחוץ על: ${els.map((e) => `${e.kind === 'שדה' ? 'שדה ' : ''}${e.text}`).join(', ')}. מה לעשות?`;
}

function directClick(page, cmd) {
  const m = String(cmd).match(/^\s*(?:תלחץ|לחץ|תלחצי|תקיש|תיכנס|כנס|תפתח|פתח)\s+(?:על\s+|ל|את\s+)?(.{2,60})$/);
  if (!m) return null;
  const want = nrm(m[1]);
  const els = (page.els || []).filter((e) => e.kind !== 'שדה');
  const exact = els.filter((e) => nrm(e.text) === want);
  const pick = exact.length === 1 ? exact[0] : (() => { const c = els.filter((e) => nrm(e.text).includes(want) && want.length >= 3); return c.length === 1 ? c[0] : null; })();
  return pick ? { action: 'click', index: pick.i, title: pick.text } : null;
}

// דפדפן אמיתי: העוזר לוחץ על כפתורים וממלא שדות
// התחברות לאתר כללי בדפדפן: ממלא שם משתמש וסיסמה בשדות הדף. פרטים שמורים נלקחים אוטומטית, ואחרת מקלידים בטלפון
async function siteLogin(call, id, page) {
  const fields = (page.els || []).filter((e) => e.kind === 'שדה');
  const pass = fields.find((e) => e.ftype === 'password');
  if (!pass) {
    await speak(call, 'לא מצאתי בדף הזה שדה סיסמה. צריך להגיע קודם לדף ההתחברות');
    return null;
  }
  const userField = [...fields].reverse().find((e) => e.i < pass.i && e.ftype !== 'password');
  const host = hostOf(page.url);
  let creds = call.phone ? users.getSiteAccount(call.phone, host) : null;
  let fresh = false;
  if (!creds) {
    if (!call.phone) {
      await speak(call, 'אי אפשר להתחבר לאתר משיחה ממספר חסוי');
      return null;
    }
    const kb = { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' };
    const u = await call.read([await say(call, 'הקלידו את שם המשתמש או המייל לאתר, ובסיום סולמית')], 'tap', kb);
    if (!u || u === 'None') return null;
    const p = await call.read([await say(call, 'עכשיו הקלידו את הסיסמה, ובסיום סולמית')], 'tap', kb);
    if (!p || p === 'None') return null;
    creds = { username: String(u).trim(), password: String(p) };
    fresh = true;
  }
  let next = page;
  if (userField) next = { ...(await waitFor(call, web.act(id, { type: 'fill', index: userField.i, text: creds.username }))), interactive: true };
  const pf = (next.els || []).filter((e) => e.kind === 'שדה' && e.ftype === 'password')[0] || pass;
  next = { ...(await waitFor(call, web.act(id, { type: 'fill', index: pf.i, text: creds.password, submit: true }))), interactive: true };
  const stillLogin = (next.els || []).some((e) => e.kind === 'שדה' && e.ftype === 'password');
  if (fresh && !stillLogin && call.phone) {
    const keep = await ask(call, 'נראה שהתחברתי. לשמור את הפרטים לפעם הבאה, הקישו 1. לא לשמור, 2', [1, 2], { sec_wait: 7, allow_empty: true, empty_val: '2' });
    if (keep === '1') {
      users.setSiteAccount(call.phone, host, creds.username, creds.password);
      await speak(call, 'נשמר. בפעם הבאה אפשר לומר רק תתחבר');
    }
  } else if (stillLogin) {
    await speak(call, 'נראה שההתחברות לא הצליחה, אולי הפרטים לא נכונים');
  }
  return next;
}

async function browseLive(call, startUrl) {
  const id = String(call.callId || call.phone || Math.random());
  const persona = users.personaOf(call.phone);
  let page;
  try {
    page = { ...(await waitFor(call, web.open(id, startUrl))), interactive: true };
  } catch (e) {
    if (isControl(e)) throw e;
    console.error('browser open', startUrl, e.message);
    return 'fallback';
  }
  const history = [];
  let depth = 0;
  try {
    const guide = await waitFor(call, ai.pageGuide(page, persona));
    history.push({ role: 'model', text: guide });
    await speak(call, guide);
    if (call.phone && users.getSiteAccount(call.phone, hostOf(page.url)) && (page.els || []).some((e) => e.ftype === 'password')) await speak(call, 'יש לי פרטי התחברות שמורים לאתר הזה. כדי להתחבר, אמרו תתחבר');
    while (true) {
      if (isForumHost(hostOf(page.url))) {
        await forumMode(call, hostOf(page.url));
        return;
      }
      const cmd = await hear(call, 'אני מקשיב', 'פקודה לסוכן');
      if (cmd === null) return;
      history.push({ role: 'user', text: cmd });
      if (/^\s*(תתחבר|התחבר|תתחבר בשבילי|תכניס את הפרטים שלי|תמלא את הפרטים שלי|תמלא פרטי התחברות)\s*[?.!]*\s*$/.test(cmd)) {
        const after = await siteLogin(call, id, page);
        if (after) {
          page = after;
          await speak(call, await waitFor(call, ai.pageGuide(page, persona)));
        }
        continue;
      }
      let act = directClick(page, cmd) || quickPageCmd(cmd) || (await waitFor(call, ai.agent(page, cmd, history, persona)));
      let note = '';
      let steps = 0;
      try {
        while (true) {
          steps++;
          let again = false;
          if (act.action === 'click') {
            logAnswer(call.phone, 'העוזר לחץ', act.title);
            const before = page.url;
            page = { ...(await waitFor(call, web.act(id, { type: 'click', index: act.index }))), interactive: true };
            if (page.url !== before) depth++;
            again = act.more;
            note = again ? '' : await waitFor(call, ai.pageGuide(page, persona));
          } else if (act.action === 'fill') {
            logAnswer(call.phone, 'העוזר כתב בשדה', act.text);
            const before = page.url;
            page = { ...(await waitFor(call, web.act(id, { type: 'fill', index: act.index, text: act.text, submit: act.submit }))), interactive: true };
            if (page.url !== before) depth++;
            again = act.more;
            note = again ? '' : act.submit ? await waitFor(call, ai.pageGuide(page, persona)) : `כתבתי ${act.text}. מה עכשיו?`;
          } else if (act.action === 'check') {
            logAnswer(call.phone, act.value ? 'העוזר סימן' : 'העוזר ביטל סימון', act.title);
            page = { ...(await waitFor(call, web.act(id, { type: 'check', index: act.index, value: act.value }))), interactive: true };
            again = act.more;
            note = again ? '' : 'בוצע. מה עוד?';
          } else if (act.action === 'scroll') {
            page = { ...(await waitFor(call, web.act(id, { type: 'scroll', dir: act.dir }))), interactive: true };
            again = act.more;
            note = again ? '' : `${act.dir === 'up' || act.dir === 'top' ? (page.atTop ? 'הגעתי לראש הדף. ' : '') : page.atBottom ? 'הגעתי לסוף הדף. ' : ''}${briefElements(page, 8)}`;
          } else if (act.action === 'press') {
            page = { ...(await waitFor(call, web.act(id, { type: 'press', key: act.key }))), interactive: true };
            again = act.more;
            note = again ? '' : await waitFor(call, ai.pageGuide(page, persona));
          } else if (act.action === 'reload') {
            page = { ...(await waitFor(call, web.act(id, { type: 'reload' }))), interactive: true };
            note = await waitFor(call, ai.pageGuide(page, persona));
          } else if (act.action === 'goto') {
            const url = findShortcut(call, act.site)?.url || (await waitFor(call, ai.findSite(act.site)));
            if (!url) {
              note = 'לא מצאתי את האתר הזה';
            } else {
              logAnswer(call.phone, 'העוזר עבר לאתר', url);
              page = { ...(await waitFor(call, web.act(id, { type: 'goto', url }))), interactive: true };
              depth++;
              again = act.more;
              note = again ? '' : await waitFor(call, ai.pageGuide(page, persona));
            }
          } else if (act.action === 'list') {
            note = briefElements(page, 15);
          } else if (act.action === 'back') {
            if (depth <= 0) {
              await speak(call, 'יוצא מהאתר');
              return;
            }
            depth--;
            page = { ...(await waitFor(call, web.act(id, { type: 'back' }))), interactive: true };
            note = await waitFor(call, ai.pageGuide(page, persona));
          } else if (act.action === 'read') {
            const from = act.from ? page.text.indexOf(act.from) : -1;
            await speak(call, page.text.slice(Math.max(0, from)));
            note = 'זהו. מה עוד?';
          } else if (act.action === 'summary') {
            note = await waitFor(call, ai.summarize(page.text));
          } else if (act.action === 'search' && act.query) {
            note = (await waitFor(call, ai.search(act.query, persona))).answer;
          } else {
            note = act.text || 'לא הבנתי, אפשר לומר במילים אחרות?';
          }
          if (!again) break;
          if (steps >= 6) {
            note = `עשיתי ${steps} צעדים. ${await waitFor(call, ai.pageGuide(page, persona))}`;
            break;
          }
          if (steps === 1) await speak(call, 'רגע, עובד על זה');
          history.push({ role: 'model', text: `בוצע: ${act.action} ${act.title || act.text || ''}` });
          act = await waitFor(call, ai.agent(page, `המשך במשימה שביקש המתקשר: ${cmd}. אם כבר הושלמה, החזר answer שמסכם מה נעשה`, history, persona));
        }
      } catch (e) {
        if (isControl(e)) throw e;
        console.error('browser act', act.action, e.message);
        note = 'לא הצלחתי לעשות את זה בדף. אפשר לנסות במילים אחרות';
      }
      history.push({ role: 'model', text: note });
      await speak(call, note);
    }
  } finally {
    web.close(id);
  }
}

async function browse(call, startUrl) {
  await probeForum(hostOf(startUrl));
  if (isForumHost(hostOf(startUrl))) return forumMode(call, hostOf(startUrl));
  if (!cfg.mock && (await web.available()) && (await browseLive(call, startUrl)) !== 'fallback') return;
  const persona = users.personaOf(call.phone);
  const stack = [];
  let url = startUrl;
  while (url) {
    await probeForum(hostOf(url));
    if (isForumHost(hostOf(url))) {
      await forumMode(call, hostOf(url));
      url = stack.pop() ?? null;
      continue;
    }
    let page;
    try {
      page = await waitFor(call, fetchPage(url));
    } catch (e) {
      if (isControl(e)) throw e;
      console.error('fetchPage', url, e.message);
      await speak(call, 'לא הצלחתי לפתוח את הדף');
      url = stack.pop() ?? null;
      continue;
    }
    const history = [];
    const guide = await waitFor(call, ai.pageGuide(page, persona));
    history.push({ role: 'model', text: guide });
    await speak(call, guide);
    let next;
    while (next === undefined) {
      const cmd = await hear(call, 'אני מקשיב', 'פקודה לסוכן');
      if (cmd === null) {
        next = stack.pop() ?? null;
        break;
      }
      const act = await waitFor(call, ai.agent(page, cmd, history, persona));
      history.push({ role: 'user', text: cmd });
      if (act.action === 'open') {
        logAnswer(call.phone, 'העוזר פתח', act.title || act.url);
        history.push({ role: 'model', text: `נכנס ל${act.title}` });
        await speak(call, `נכנס ל${act.title}`);
        stack.push(url);
        next = act.url;
      } else if (act.action === 'back') {
        next = stack.pop() ?? null;
        if (next === null) await speak(call, 'יוצא מהאתר');
      } else if (act.action === 'read') {
        const from = act.from ? page.text.indexOf(act.from) : -1;
        history.push({ role: 'model', text: 'הקראתי את הדף' });
        await speak(call, page.text.slice(Math.max(0, from)));
        await speak(call, 'זהו. מה עוד?');
      } else if (act.action === 'summary') {
        const s = await waitFor(call, ai.summarize(page.text));
        history.push({ role: 'model', text: s });
        await speak(call, s);
      } else if (act.action === 'search' && act.query) {
        const res = await waitFor(call, ai.search(act.query, persona));
        history.push({ role: 'model', text: res.answer });
        await speak(call, res.answer);
      } else {
        const t = act.text || 'לא הבנתי, אפשר לומר במילים אחרות?';
        history.push({ role: 'model', text: t });
        await speak(call, t);
      }
    }
    url = next;
  }
}

// חיבור חשבון בפורום דרך הטלפון: שם משתמש בקול או מייל בהקלדה, וסיסמה בהקלדה. נבדק מול הפורום לפני שמירה
async function forumConnect(call, host) {
  const name = FORUMS[host] || host;
  if (!call.phone) return speak(call, 'אי אפשר לחבר חשבון משיחה ממספר חסוי');
  const kb = { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' };
  for (let attempt = 0; attempt < 3; attempt++) {
    const how = await ask(call, `חיבור החשבון ב${name}. כדי להקליד את כתובת המייל של החשבון באנגלית, הקישו 1. כדי לומר את שם המשתמש בקול, 2. לחזרה, 0`, [0, 1, 2], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    if (how === '0') return;
    let user = '';
    if (how === '1') {
      const t = await call.read([await say(call, 'הקלידו את כתובת המייל, ובסיום סולמית')], 'tap', kb);
      user = t && t !== 'None' ? String(t).trim() : '';
    } else {
      const t = await listen(call, 'אמרו את שם המשתמש שלכם בפורום', 10, null);
      if (t) {
        const ok = await ask(call, `שמעתי: ${t}. אם נכון, הקישו 1. לנסות שוב, 2`, [1, 2], { sec_wait: 7, allow_empty: true, empty_val: '2' });
        if (ok === '1') user = t.replace(/[.,!?]+$/, '').trim();
      }
    }
    if (!user) continue;
    const p = await call.read([await say(call, 'עכשיו הקלידו את הסיסמה, ובסיום סולמית')], 'tap', kb);
    const pw = p && p !== 'None' ? String(p) : '';
    if (!pw) continue;
    try {
      const f = new (await import('./nodebb.js')).Forum(host);
      const me = await waitFor(call, f.login(user, pw));
      users.setSiteAccount(call.phone, host, user, pw);
      dropForum(call.phone, host);
      return speak(call, `החשבון חובר בהצלחה, בתור ${me.username || user}`);
    } catch (e) {
      if (isControl(e)) throw e;
      const nx = await ask(call, 'ההתחברות נכשלה. כנראה שם המשתמש או הסיסמה לא נכונים. לניסיון נוסף הקישו 1. אם שכחתם סיסמה, הקישו 2 ונשלח קישור לאיפוס למייל. לחזרה, 0', [0, 1, 2], { sec_wait: 8, allow_empty: true, empty_val: '0' });
      if (nx === '2') {
        await forumReset(call, host);
        return;
      }
      if (nx !== '1') return;
    }
  }
}

// איפוס סיסמה בפורום: מקלידים את המייל של החשבון, והפורום שולח אליו קישור
async function forumReset(call, host) {
  const name = FORUMS[host] || host;
  const kb = { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' };
  const t = await call.read([await say(call, `הקלידו את כתובת המייל של החשבון ב${name}, באנגלית, ובסיום סולמית`)], 'tap', kb);
  const email = t && t !== 'None' ? String(t).trim().toLowerCase() : '';
  if (!EMAIL_RE.test(email)) return speak(call, 'הכתובת לא נראית תקינה, לא נשלח כלום');
  try {
    const f = new (await import('./nodebb.js')).Forum(host);
    await waitFor(call, f.resetPassword(email));
    await speak(call, `אם יש חשבון עם הכתובת הזו, נשלח אליה מייל מ${name} עם קישור לבחירת סיסמה חדשה. אחרי שתבחרו סיסמה, חזרו וחברו את החשבון בטלפון`);
  } catch (e) {
    if (isControl(e)) throw e;
    await speak(call, 'לא הצלחתי לשלוח בקשת איפוס כרגע');
  }
}

// הרשמה לפורום דרך הטלפון: שם משתמש, כתובת מייל וסיסמה (בהקשה), ואז התחברות אוטומטית
async function forumRegister(call, host) {
  const name = FORUMS[host] || host;
  if (!call.phone) return speak(call, 'אי אפשר להירשם משיחה ממספר חסוי');
  const kb = { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' };
  const typed = async (prompt) => {
    const t = await call.read([await say(call, prompt)], 'tap', kb);
    return t && t !== 'None' ? String(t).trim() : '';
  };
  let username = '';
  for (let i = 0; i < 3 && !username; i++) {
    const how = await ask(call, `הרשמה ל${name}. לבחירת שם משתמש בקול, הקישו 1. להקלדה באנגלית, 2. לחזרה, 0`, [0, 1, 2], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    if (how === '0') return;
    if (how === '2') username = await typed('הקלידו את שם המשתמש, ובסיום סולמית');
    else {
      const t = await listen(call, 'אמרו את שם המשתמש שתרצו', 10, null);
      if (t) {
        const ok = await ask(call, `שמעתי: ${t}. אם נכון, הקישו 1. לנסות שוב, 2`, [1, 2], { sec_wait: 7, allow_empty: true, empty_val: '2' });
        if (ok === '1') username = t.replace(/[.,!?]+$/, '').trim();
      }
    }
  }
  if (!username) return speak(call, 'לא הצלחתי לקלוט שם משתמש, ההרשמה בוטלה');
  let email = '';
  for (let i = 0; i < 3 && !email; i++) {
    const e = (await typed('הקלידו את כתובת המייל שלכם, ובסיום סולמית')).toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e)) {
      await speak(call, 'כתובת המייל לא נראית תקינה');
      continue;
    }
    const ok = await call.read([T('הכתובת שהוקשה היא'), ...spellEmail(e), T('אם נכון, הקש 1. להקשה מחדש, 2')], 'tap', { max_digits: 1, min_digits: 1, sec_wait: 10, digits_allowed: [1, 2], allow_empty: true, empty_val: '2' });
    if (ok === '1') email = e;
  }
  if (!email) return speak(call, 'ההרשמה בוטלה');
  let pw = '';
  for (let i = 0; i < 3 && !pw; i++) {
    const a = await typed('הקלידו סיסמה, לפחות שישה תווים, ובסיום סולמית');
    if (a.length < 6) {
      await speak(call, 'הסיסמה קצרה מדי');
      continue;
    }
    const b = await typed('הקלידו את הסיסמה שוב, לאימות');
    if (a === b) pw = a;
    else await speak(call, 'הסיסמאות לא זהות');
  }
  if (!pw) return speak(call, 'ההרשמה בוטלה');
  if ((await ask(call, `להירשם ל${name} בשם ${username}? לאישור הקישו 1, לביטול 2`, [1, 2], { sec_wait: 8, allow_empty: true, empty_val: '2' })) !== '1') return speak(call, 'בוטל');
  try {
    const f = new (await import('./nodebb.js')).Forum(host);
    const res = await waitFor(call, f.register(username, email, pw));
    if (res.queued) {
      users.setSiteAccount(call.phone, host, username, pw);
      return speak(call, 'נרשמת. ההרשמה ממתינה לאישור מנהל הפורום. כשיאשרו, התחברו בטלפון בלי שום פעולה נוספת');
    }
    try {
      const f2 = new (await import('./nodebb.js')).Forum(host);
      const me = await waitFor(call, f2.login(username, pw));
      users.setSiteAccount(call.phone, host, username, pw);
      dropForum(call.phone, host);
      return speak(call, `נרשמת בהצלחה, ומחוברת בתור ${me.username || username}`);
    } catch (e2) {
      if (isControl(e2)) throw e2;
      users.setSiteAccount(call.phone, host, username, pw);
      return speak(call, 'נרשמת. כנראה שצריך לאשר את כתובת המייל. פתחו את המייל שהפורום שלח ולחצו על הקישור, ואז הכל יעבוד בטלפון');
    }
  } catch (e) {
    if (isControl(e)) throw e;
    console.error('register', host, e.message);
    return speak(call, `ההרשמה לא הצליחה. ${String(e.message).slice(0, 120)}`);
  }
}

// תפריט חשבון בפורום: חיבור לחשבון קיים או הרשמה חדשה
async function forumAccount(call, host) {
  const name = FORUMS[host] || host;
  const c = await ask(call, `לחיבור לחשבון קיים ב${name}, הקישו 1. להרשמה חדשה, 2. להמשך כאורח, 3`, [1, 2, 3], { sec_wait: 6, allow_empty: true, empty_val: '3' });
  if (c === '1') await forumConnect(call, host);
  else if (c === '2') await forumRegister(call, host);
  return c === '1' || c === '2';
}

// ---------- פורום (מתמחים טופ ודומיו): קריאה, כתיבה, צ'אטים ----------
const nums = ['אחד', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע', 'עשר', 'אחת עשרה', 'שתים עשרה'];

async function confirm(call, what) {
  const c = await ask(call, `${what}. לשליחה הקש 1, לביטול הקש 2`, [1, 2], { sec_wait: 10, allow_empty: true, empty_val: '2' });
  return c === '1';
}

async function forumMode(call, host) {
  const name = FORUMS[host] || host;
  const persona = users.personaOf(call.phone);
  const creds = call.phone ? users.getSiteAccount(call.phone, host) : null;
  let f;
  try {
    f = await waitFor(call, forumFor(call.phone || 'x', host, creds));
  } catch (e) {
    if (isControl(e)) throw e;
    console.error('forum', host, e.message);
    if (creds) {
      await speak(call, `לא הצלחתי להתחבר לחשבון שלך ב${name}. ${/סיסמה|נכשלה/.test(e.message) ? 'כנראה שם המשתמש או הסיסמה השתנו' : 'האתר לא ענה'}. נכנס כאורח`);
      try {
        f = await waitFor(call, forumFor(call.phone || 'x', host, null));
      } catch (e2) {
        if (isControl(e2)) throw e2;
      }
    }
    if (!f) {
      await speak(call, `לא הצלחתי להיכנס ל${name} כרגע`);
      return;
    }
  }
  if (!f.loggedIn && call.phone && !call.forumOffered?.[host]) {
    call.forumOffered = { ...(call.forumOffered || {}), [host]: true };
    if (await forumAccount(call, host)) {
      const c2 = users.getSiteAccount(call.phone, host);
      if (c2) {
        try {
          f = await waitFor(call, forumFor(call.phone, host, c2));
        } catch (e) {
          if (isControl(e)) throw e;
        }
      }
    }
  }
  const state = { forum: name, where: 'דף ראשי', list: [], detail: '' };
  let items = [];
  let kind = 'topics'; // topics | chats
  let topic = null;
  let pos = 0;
  let room = null;
  const history = [];
  const say = async (t) => {
    history.push({ role: 'model', text: t.slice(0, 400) });
    return speak(call, t);
  };
  const needLogin = async () => {
    if (f.loggedIn) return false;
    const c = await ask(call, `בשביל זה צריך חשבון ב${name}. לחיבור לחשבון קיים, הקישו 1. להרשמה חדשה, 3. להמשך בלי, 2`, [1, 2, 3], { sec_wait: 7, allow_empty: true, empty_val: '2' });
    if (c === '1' || c === '3') {
      if (c === '3') await forumRegister(call, host);
      else await forumConnect(call, host);
      const creds2 = users.getSiteAccount(call.phone, host);
      if (creds2) {
        try {
          f = await waitFor(call, forumFor(call.phone, host, creds2));
          if (f.loggedIn) {
            await say('מחובר. אפשר לבקש שוב');
            return true;
          }
        } catch (e) {
          if (isControl(e)) throw e;
        }
      }
    }
    return true;
  };
  const showTopics = async (list, title) => {
    items = list;
    kind = 'topics';
    state.where = title;
    state.list = list.map((t) => `${t.title} (מאת ${t.by}, ${t.posts} הודעות, ${ago(t.last)}${t.cat ? `, ב${t.cat}` : ''})`);
    if (!list.length) return say(`אין כרגע ${title}`);
    const top = list.slice(0, 7).map((t, i) => `${nums[i]}: ${t.title}, של ${t.by}, ${ago(t.last)}`).join('. ');
    return say(`${title}. ${top}. איזה נושא לפתוח?`);
  };
  const readPosts = async (n) => {
    const part = topic.posts.slice(pos, pos + n);
    if (!part.length) return say('אין עוד הודעות בנושא. אפשר להגיב, או לבקש נושאים אחרים');
    pos += part.length;
    const txt = part.map((p) => `${p.by} כתב ${ago(p.at)}: ${p.text}`).join('. ');
    const left = topic.posts.length - pos;
    const r = await say(`${txt}. ${left > 0 ? `יש עוד ${left} תגובות. להמשך אמור תמשיך` : 'זה הכל בנושא. אפשר להגיב'}`);
    return r;
  };

  await say(f.loggedIn ? `נכנסת ל${name}, בחשבון ${f.user.username}` : `נכנסת ל${name} כאורח. כדי לכתוב ולקרוא צ'אטים צריך לחבר את החשבון באיזור האישי באתר`);
  try {
    await showTopics(await waitFor(call, f.topics(f.loggedIn ? 'unread' : 'recent')), f.loggedIn ? 'נושאים שלא קראת' : 'הנושאים האחרונים');
  } catch (e) {
    if (isControl(e)) throw e;
    await say('לא הצלחתי לטעון את הנושאים');
  }

  while (true) {
    const cmd = await hear(call, 'מה לעשות?', `פורום ${name}`);
    if (cmd === null) return;
    history.push({ role: 'user', text: cmd });
    const act = await waitFor(call, ai.forumAgent(state, cmd, history, persona));
    try {
      switch (act.action) {
        case 'recent':
        case 'popular':
          await showTopics(await waitFor(call, f.topics(act.action)), act.action === 'popular' ? 'הנושאים החמים' : 'הנושאים האחרונים');
          break;
        case 'unread':
          if (await needLogin()) break;
          await showTopics(await waitFor(call, f.topics('unread')), 'נושאים שלא קראת');
          break;
        case 'search': {
          const r = await waitFor(call, f.searchPosts(act.query || cmd));
          await showTopics(r.map((x) => ({ ...x, posts: '', last: '', cat: '' })), `תוצאות חיפוש על ${act.query || cmd}`);
          break;
        }
        case 'open': {
          const it = items[Number(act.index) - 1];
          if (!it) {
            await say('לא מצאתי פריט כזה ברשימה');
            break;
          }
          if (kind === 'chats') {
            room = it;
            const msgs = await waitFor(call, f.chatMessages(it.roomId));
            state.where = `צ'אט עם ${it.name}`;
            state.detail = msgs.map((m) => `${m.mine ? 'אני' : m.by}: ${m.text}`).join('\n');
            logAnswer(call.phone, 'פורום: צ׳אט', it.name);
            await say(msgs.length ? `הצ'אט עם ${it.name}. ${msgs.slice(-8).map((m) => `${m.mine ? 'אתה כתבת' : `${m.by} כתב`} ${ago(m.at)}: ${m.text}`).join('. ')}. אפשר להגיד מה לענות` : `הצ'אט עם ${it.name} ריק. מה לכתוב?`);
          } else {
            topic = await waitFor(call, f.topic(it.tid));
            pos = 0;
            state.where = `נושא: ${topic.title}`;
            state.detail = topic.posts.map((p) => `${p.by}: ${p.text}`).join('\n');
            logAnswer(call.phone, 'פורום: נכנס לנושא', topic.title);
            await say(`${topic.title}. ${topic.posts.length} הודעות`);
            await readPosts(3);
          }
          break;
        }
        case 'more':
          if (topic) await readPosts(3);
          else await say('אין נושא פתוח');
          break;
        case 'summary':
          if (topic) await say(await waitFor(call, ai.narrate('סכם למתקשר בקצרה ובשפה מדוברת את הדיון הזה בפורום: על מה שואלים, מה ענו, והאם נפתרה הבעיה.', state.detail, persona)));
          else await say('אין נושא פתוח לסכם');
          break;
        case 'reply': {
          if (await needLogin()) break;
          if (!topic) {
            await say('קודם צריך לפתוח נושא כדי להגיב בו');
            break;
          }
          if (!act.text) {
            await say('מה לכתוב בתגובה?');
            break;
          }
          if (await confirm(call, `התגובה שתישלח לנושא ${topic.title}: ${act.text}`)) {
            await waitFor(call, f.reply(topic.tid, act.text));
            logAnswer(call.phone, 'פורום: נשלחה תגובה', `${topic.title}: ${act.text}`);
            await say('התגובה פורסמה');
          } else await say('בוטל. מה לשנות?');
          break;
        }
        case 'new_topic': {
          if (await needLogin()) break;
          const cats = await waitFor(call, f.categories());
          let cat = cats.find((c) => act.category && (c.name.includes(act.category) || act.category.includes(c.name)));
          if (!cat) {
            const list = cats.slice(0, 9);
            const n = await ask(call, `באיזו קטגוריה? ${list.map((c, i) => `${c.name} הקש ${i + 1}`).join(', ')}`, list.map((_, i) => i + 1), { sec_wait: 10, allow_empty: true, empty_val: '0' });
            cat = list[Number(n) - 1];
          }
          if (!cat || !act.title || !act.text) {
            await say('לא היה לי מספיק מידע כדי לפתוח נושא. אמור מה הכותרת ומה לכתוב');
            break;
          }
          if (await confirm(call, `נושא חדש בקטגוריה ${cat.name}. הכותרת: ${act.title}. התוכן: ${act.text}`)) {
            await waitFor(call, f.newTopic(cat.cid, act.title, act.text));
            logAnswer(call.phone, 'פורום: נפתח נושא', `${act.title}: ${act.text}`);
            await say('הנושא פורסם');
          } else await say('בוטל. מה לשנות?');
          break;
        }
        case 'chats': {
          if (await needLogin()) break;
          const rooms = await waitFor(call, f.chats());
          items = rooms;
          kind = 'chats';
          state.where = 'רשימת צ׳אטים';
          state.list = rooms.map((r) => `${r.name}${r.unread ? ' (חדש)' : ''}: ${r.last.slice(0, 60)}`);
          await say(rooms.length ? `יש לך ${rooms.length} צ'אטים. ${rooms.slice(0, 7).map((r, i) => `${nums[i]}: ${r.name}${r.unread ? ', יש הודעה חדשה' : ''}`).join('. ')}. איזה לפתוח?` : 'אין לך צ׳אטים');
          break;
        }
        case 'send_chat': {
          if (await needLogin()) break;
          if (!room) {
            await say('קודם צריך לפתוח צ׳אט');
            break;
          }
          if (act.text && (await confirm(call, `ההודעה ל${room.name}: ${act.text}`))) {
            await waitFor(call, f.sendChat(room.roomId, act.text));
            logAnswer(call.phone, 'פורום: נשלחה הודעה', `${room.name}: ${act.text}`);
            await say('נשלח');
          } else await say('לא נשלח');
          break;
        }
        case 'notifications': {
          if (await needLogin()) break;
          const ns = await waitFor(call, f.notifications());
          await say(ns.length ? ns.slice(0, 6).map((n) => `${n.read ? '' : 'חדש: '}${n.text}, ${ago(n.at)}`).join('. ') : 'אין התראות');
          break;
        }
        case 'exit':
          await speak(call, `יוצא מ${name}`);
          return;
        default:
          await say(act.text || 'לא הבנתי, אפשר לומר במילים אחרות?');
      }
    } catch (e) {
      if (isControl(e)) throw e;
      console.error('forum action', act.action, e.message);
      await say(/נכשל/.test(e.message) ? e.message : 'משהו השתבש מול הפורום, נסה שוב');
      if (/401|403/.test(e.message)) dropForum(call.phone || 'x', host);
    }
  }
}

// ---------- שלוחה 3: חיפוש ----------
async function searchMode(call) {
  // חיפוש כשיחה: אומרים מה לחפש, שומעים תשובה, ומיד אפשר לשאול עוד או לומר "תיכנס לראשון", "מקורות", "די"
  return chatMode(call, { forceSearch: true, prompt: 'מה לחפש? אחרי הצליל, ובסיום סולמית' });
}

// קיצורים: של המתקשר, ושל המנהל לכולם
const allShortcuts = (call) => [...users.getShortcuts(call.phone), ...(getSetting('shortcuts', []) || [])];
function findShortcut(call, name) {
  const n = String(name).replace(/[^\p{L}\p{N} ]/gu, '').trim();
  return allShortcuts(call).find((s) => n && (n.includes(s.name) || s.name.includes(n)));
}

async function shortcutsMode(call) {
  const list = allShortcuts(call).slice(0, 9);
  if (!list.length) {
    await speak(call, 'עדיין אין קיצורים. אפשר להוסיף קיצורים באיזור האישי, בהקשה 9, או באתר האישי');
    return;
  }
  const n = await ask(call, `${list.map((s, i) => `ל${s.name}, ${i + 1}`).join('. ')}. לחזרה, 0`, [0, ...list.map((_, i) => i + 1)], { sec_wait: 8, allow_empty: true, empty_val: '0' });
  const s = list[Number(n) - 1];
  if (s) await browse(call, s.url);
}

// ---------- שלוחה 4: כניסה לאתר לפי שם ----------
async function siteMode(call) {
  while (true) {
    const name = await listen(call, 'אמור את שם האתר', 25, 'כניסה לאתר');
    if (!name) {
      const c = await ask(call, 'לא שמעתי. לנסות שוב הקש 1, לתפריט הראשי הקש 0', [0, 1], { allow_empty: true, empty_val: '0' });
      if (c === '1') continue;
      return;
    }
    const sc = findShortcut(call, name);
    const url = sc ? sc.url : /מתמחים|mitmachim/i.test(name) ? 'https://mitmachim.top' : await waitFor(call, ai.findSite(name));
    if (!url) {
      await speak(call, 'לא מצאתי את האתר');
      continue;
    }
    await browse(call, url);
    const c = await ask(call, 'לכניסה לאתר אחר הקש 1, לתפריט הראשי הקש 0', [0, 1], { allow_empty: true, empty_val: '0' });
    if (c !== '1') return;
  }
}

// ---------- שלוחה 2: מייל ----------
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ספק המייל של המתקשר: ג'ימייל שחובר דרך הקישור, או תיבת השרת אם זה המייל של בעל המערכת
function providerFor(call) {
  const g = users.getGScript(call.phone);
  if (g) return gscript.mailProvider(g.url, g.secret);
  const u = users.getUser(call.phone);
  if (u?.google?.refresh) return gmail.provider(u.google.refresh);
  const app = users.getAppAccount(call.phone);
  if (app) return mail.accountProvider(app.user, app.pass);
  if (u?.email && cfg.mailUser && u.email === cfg.mailUser.toLowerCase() && mail.mailEnabled()) return mail;
  return null;
}

// מקריא כתובת מייל תו אחר תו: אותיות באנגלית, ספרות, ושמות לסימנים
function spellEmail(email) {
  const names = { '@': 'שטרודל', '.': 'נקודה', '-': 'מקף', _: 'קו תחתון', '+': 'פלוס' };
  const out = [];
  for (const run of email.match(/[a-z]+|\d+|./gi) || []) {
    if (/^[a-z]+$/i.test(run)) out.push({ type: 'alpha', data: run.toLowerCase() });
    else if (/^\d+$/.test(run)) out.push({ type: 'digits', data: run });
    else if (names[run]) out.push({ type: 'text', data: names[run] });
  }
  return out;
}

// הרשמה: מקישים מייל בטלפון, מקבלים מייל עם כפתור, והקישור מחבר את הג'ימייל
async function registerFlow(call) {
  if (!call.phone) {
    await speak(call, 'לא ניתן לחבר מייל משיחה ממספר חסוי');
    return;
  }
  await speak(call, 'המייל שלך עדיין לא מחובר. נחבר אותו עכשיו');
  if (cfg.gsWebApp) return connectGoogleFlow(call);
  const how = await ask(call, 'לחיבור מיידי בהקשת כתובת הג׳ימייל וסיסמת אפליקציה הקש 1, לקבלת קישור במייל הקש 2, לביטול הקש 0', [0, 1, 2], { sec_wait: 10, allow_empty: true, empty_val: '0' });
  if (how === '1') return appPasswordFlow(call);
  if (how !== '2') return;
  return linkFlow(call);
}

// חיבור בהקשה: כתובת ג׳ימייל + סיסמת אפליקציה (16 אותיות). נבדק מול ג׳ימייל לפני שמירה
async function appPasswordFlow(call) {
  const kb = { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' };
  for (let attempt = 0; attempt < 3; attempt++) {
    const typed = await call.read([T('הקש את כתובת הג׳ימייל שלך באנגלית, ובסיום הקש סולמית')], 'tap', kb);
    if (!typed || typed === 'None') return;
    const email = String(typed).trim().toLowerCase();
    if (!/^[^\s@]+@(gmail|googlemail)\.com$/.test(email)) {
      await speak(call, 'הכתובת צריכה להיות כתובת ג׳ימייל תקינה');
      continue;
    }
    const pw = await call.read([T('עכשיו הקש את סיסמת האפליקציה, שש עשרה אותיות, ובסיום הקש סולמית')], 'tap', kb);
    if (!pw || pw === 'None') return;
    const pass = String(pw).replace(/\s/g, '').toLowerCase();
    if (!/^[a-z]{16}$/.test(pass)) {
      await speak(call, 'סיסמת אפליקציה היא שש עשרה אותיות באנגלית');
      continue;
    }
    const ok = await waitFor(call, mail.verifyAccount(email, pass));
    if (!ok) {
      await speak(call, 'ההתחברות לג׳ימייל נכשלה. בדוק את הכתובת והסיסמה');
      continue;
    }
    users.setAppPassword(call.phone, email, pass);
    await speak(call, 'הג׳ימייל חובר בהצלחה. אפשר לשמוע את ההודעות מהתפריט הראשי בהקשה 1');
    return;
  }
}

async function linkFlow(call) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const typed = await call.read([T('הקש את כתובת המייל שלך באנגלית, ובסיום הקש סולמית')], 'tap', {
      typing_playback_mode: 'EmailKeyboard',
      min_digits: 1,
      sec_wait: 30,
      allow_empty: true,
      empty_val: 'None',
    });
    if (!typed || typed === 'None') return;
    const email = String(typed).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      await speak(call, 'הכתובת לא נראית תקינה');
      continue;
    }
    const c = await call.read([T('הכתובת שהוקשה היא'), ...spellEmail(email), T('לשליחת הקישור הקש 1, להקשה מחדש הקש 2, לביטול הקש 0')], 'tap', {
      max_digits: 1,
      min_digits: 1,
      sec_wait: 10,
      digits_allowed: [0, 1, 2],
      allow_empty: true,
      empty_val: '0',
    });
    if (c === '2') continue;
    if (c !== '1') return;
    let token;
    try {
      token = users.createLoginToken(call.phone, email);
    } catch (e) {
      if (e.code !== 'rate') throw e;
      await speak(call, 'נשלחו יותר מדי בקשות, נסה שוב בעוד שעה');
      return;
    }
    await waitFor(call, sendLoginEmail(email, `${cfg.baseUrl}/connect?t=${token}`));
    await speak(call, 'נשלח אליך מייל עם כפתור. פתח אותו וחבר את הג׳ימייל, ואחר כך חזור לכאן ללא צורך בשום דבר נוסף');
    return;
  }
}

async function mailMode(call) {
  // תוכן מיילים לא נרשם לתיק
  call.noLog = true;
  try {
    return await mailModeInner(call);
  } finally {
    call.noLog = false;
  }
}

async function mailModeInner(call, ready = null) {
  const prov = providerFor(call);
  if (!prov) return registerFlow(call);
  const msgs = ready || (await waitFor(call, prov.unread(5)));
  if (!msgs.length) {
    const c = await ask(call, 'אין מיילים חדשים. מייל חדש 1, חזרה 0', [0, 1], { sec_wait: 7, allow_empty: true, empty_val: '0' });
    if (c === '1') await composeFlow(call);
    return;
  }
  await speak(call, msgs.length === 1 ? 'מייל חדש אחד' : `${msgs.length} מיילים חדשים`);
  let fullMenu = true;
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    let stay = true;
    // מייל קצר מוקרא מיד עם הכותרת (אפשר להקיש באמצע כדי לדלג). מייל ארוך: קודם שואלים
    const body = spokenEmoji(m.text || '').trim();
    const short = body.length > 0 && body.length <= 500;
    let intro = `${i + 1}, מ${m.from}, ${spokenEmoji(m.subject)}. ${short ? `${body}. ` : body ? 'מייל ארוך, לסיכום 4. ' : ''}`;
    if (short) prov.markRead(m.uid).catch(() => {});
    while (stay) {
      const menu = fullMenu ? `מענה 2, הבא 3, ${short ? 'שוב 1' : 'שמיעה 1'}, סיכום 4, מייל חדש 7, פקודה קולית 9, תפריט 0` : 'מענה 2, הבא 3';
      fullMenu = false;
      let c = await ask(call, `${intro}${menu}`, [0, 1, 2, 3, 4, 7, 9], { sec_wait: 8, allow_empty: true, empty_val: '3' });
      intro = '';
      if (c === '9') c = (await voicePick(call, [[/סכם|סיכום|בקצרה/, '4'], [/תקריא|תשמיע|שמיעה|מה כתוב/, '1'], [/תענה|תשובה|להשיב|מענה/, '2'], [/הבא|הבאה|דלג|תמשיך/, '3'], [/חדש|תשלח|לכתוב/, '7'], [/תפריט|יציאה|די|חזרה/, '0']])) || '';
      if (c === '0') return;
      if (c === '4') {
        const sum = await waitFor(call, ai.chat([], `סכם בעברית, בשניים או שלושה משפטים קצרים, את המייל הבא. כתוב רק את הסיכום.\nמאת: ${m.from}\nנושא: ${m.subject}\n${String(m.text || '').slice(0, 6000)}`, '', false));
        await speak(call, `בקצרה: ${sum}`);
      } else if (c === '1') {
        await speak(call, spokenEmoji(m.text) || 'ההודעה ריקה');
        prov.markRead(m.uid).catch(() => {});
      } else if (c === '2') {
        // אחרי שענו, ממשיכים למייל הבא
        if (await replyFlow(call, prov, m)) stay = false;
      } else if (c === '7') {
        await composeFlow(call);
      } else {
        stay = false;
      }
    }
  }
  await speak(call, 'זה הכל');
}

// תשובות מוכנות: 4 משפטים קבועים שכל מתקשר יכול לשנות באיזור האישי
const DEFAULT_REPLIES = ['תודה, קיבלתי', 'מאושר', 'אחזור אליך בהקדם', 'נא לתאם איתי טלפונית'];
const repliesOf = (call) => {
  const r = users.getSettings(call.phone).replies;
  return DEFAULT_REPLIES.map((d, i) => (Array.isArray(r) && r[i]) || d);
};

// מקליט ומחזיר את ההקלטה עצמה (wav). עם withText גם מתמלל אותה
async function recordWav(call, prompt, maxLen = 120, withText = false) {
  const path = await call.read([await say(call, prompt)], 'record', { no_confirm_menu: false, min_length: 1, max_length: maxLen, file_name: `r${Date.now() % 100000000}` });
  if (!path || path === 'None') return null;
  const token = tokenFor(call);
  const job = (async () => {
    const wav = await downloadRecording(path, token);
    deleteRecording(path, token);
    const text = withText ? String((await ai.transcribe(wav)) || '').trim() : '';
    return { wav, text };
  })();
  return waitFor(call, job);
}

// בוחר איך לכתוב את ההודעה: תשובה מוכנה, דיבור שהופך לטקסט, ההקלטה עצמה, או טקסט יחד עם ההקלטה.
// מחזיר { text, wav } או null בביטול. audio=false כשאי אפשר לצרף הקלטה (צ'אט, או חיבור ישן)
async function composeBody(call, audio = true) {
  const rp = repliesOf(call);
  const c = await ask(call, `תשובה מוכנה 1, דיבור שנכתב 2${audio ? ', הקלטה 3, טקסט והקלטה 4' : ''}, ביטול 0`, audio ? [0, 1, 2, 3, 4] : [0, 1, 2], { sec_wait: 9, allow_empty: true, empty_val: '0' });
  if (c === '1') {
    const n = await ask(call, `${rp.map((x, i) => `${x}, ${i + 1}`).join('. ')}. ביטול 0`, [0, 1, 2, 3, 4], { sec_wait: 9, allow_empty: true, empty_val: '0' });
    return rp[Number(n) - 1] ? { text: rp[Number(n) - 1] } : null;
  }
  if (c === '2') {
    const text = await dictate(call);
    return text ? { text } : null;
  }
  if (c === '3' || c === '4') {
    const r = await recordWav(call, 'הקליטו אחרי הצליל, וסולמית בסוף', 180, c === '4');
    if (!r) return null;
    return { text: c === '4' ? r.text || '' : '', wav: r.wav };
  }
  return null;
}

async function replyFlow(call, prov, m) {
  const g = users.getGScript(call.phone);
  const body = await composeBody(call, !!g);
  if (!body) return speak(call, 'בוטל, לא נשלח');
  if (body.wav) {
    await waitFor(call, gscript.call(g.url, g.secret, 'replyAudio', { id: m.uid, body: body.text || 'מצורפת הודעה קולית', b64: body.wav.toString('base64') }));
  } else await waitFor(call, prov.sendReply(m, body.text));
  prov.markRead(m.uid).catch(() => {});
  await speak(call, 'נשלח');
  return true;
}

// מייל חדש: כתובת בהקשה או איש קשר בדיבור, נושא בדיבור, ותוכן בכל אחת מהדרכים
async function composeFlow(call) {
  const g = users.getGScript(call.phone);
  if (!g) return speak(call, 'שליחת מייל חדש עובדת עם חשבון גוגל מחובר. מחברים מהתפריט הראשי: איזור אישי בהקשה 6, ואז 2 ו-1');
  const how = await ask(call, 'למי? איש קשר בדיבור 1, הקשת כתובת 2, ביטול 0', [0, 1, 2], { sec_wait: 8, allow_empty: true, empty_val: '0' });
  let to = '';
  if (how === '1') {
    const name = await listen(call, 'אמרו את שם איש הקשר', 8, null);
    if (!name) return speak(call, 'לא שמעתי');
    const x = await waitFor(call, gscript.api(g, 'get', 'https://people.googleapis.com/v1/people:searchContacts?readMask=names,emailAddresses&query=' + encodeURIComponent(name)));
    const hit = (x?.data?.results || []).map((h) => h.person).find((p) => p?.emailAddresses?.length);
    if (!hit) return speak(call, `לא מצאתי לאיש הקשר ${name} כתובת מייל`);
    to = hit.emailAddresses[0].value;
    const ok = await ask(call, `לשלוח ל${hit.names?.[0]?.displayName || name}? לאישור 1, לביטול 0`, [0, 1], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    if (ok !== '1') return;
  } else if (how === '2') {
    const typed = await call.read([T('הקישו את כתובת המייל באנגלית, ובסיום סולמית')], 'tap', { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' });
    to = String(typed || '').trim().toLowerCase();
    if (!EMAIL_RE.test(to)) return speak(call, 'הכתובת לא תקינה');
  } else return;
  const subject = (await listen(call, 'נושא? או סולמית לדילוג', 15, null)) || '';
  const body = await composeBody(call, true);
  if (!body) return speak(call, 'בוטל, לא נשלח');
  if (body.wav) await waitFor(call, gscript.call(g.url, g.secret, 'sendAudio', { to, subject, body: body.text || 'מצורפת הודעה קולית', b64: body.wav.toString('base64') }));
  else await waitFor(call, gscript.call(g.url, g.secret, 'send', { to, subject, body: body.text }));
  await speak(call, 'נשלח');
}

// ---------- מייל מלא מהעוזר: נמען לפי שם, שורות, וקבצים מצורפים מהדרייב ----------
async function findRecipient(g, who) {
  const w = String(who || '').trim();
  const email = w.replace(/\s/g, '').toLowerCase();
  if (EMAIL_RE.test(email)) return { email, name: '' };
  if (!w) return null;
  const x = await gscript.api(g, 'get', 'https://people.googleapis.com/v1/people:searchContacts?readMask=names,emailAddresses&query=' + encodeURIComponent(w.replace(/^ל/, '')));
  const p = (x?.data?.results || []).map((h) => h.person).find((q) => q?.emailAddresses?.length);
  return p ? { email: p.emailAddresses[0].value, name: p.names?.[0]?.displayName || w } : null;
}
// שולח מייל דרך ממשק ג'ימייל עצמו (בלי לשנות את הסקריפט): עברית מימין לשמאל, עם מעברי השורות כמו שנאמרו,
// וקבצים מהדרייב כקישורים בסוף המייל
async function gmailSend(g, { to, subject, body, links = [] }) {
  const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px">${esc(body).split('\n').join('<br>')}${links.length ? `<br><br>${links.map((l) => `📎 <a href="${esc(l.url)}">${esc(l.name)}</a>`).join('<br>')}` : ''}</div>`;
  const text = `${body}${links.length ? `\n\n${links.map((l) => `${l.name}: ${l.url}`).join('\n')}` : ''}`;
  const b64 = (t) => Buffer.from(t, 'utf8').toString('base64');
  const boundary = `b${Date.now()}`;
  const mime = [
    `To: ${to}`,
    `Subject: =?UTF-8?B?${b64(subject || '')}?=`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`, 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(text),
    `--${boundary}`, 'Content-Type: text/html; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', b64(html),
    `--${boundary}--`, '',
  ].join('\r\n');
  const raw = Buffer.from(mime, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const r = await gscript.api(g, 'post', 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { raw });
  if (!r || r.status >= 300) throw new Error(`ג'ימייל ${r?.status || ''}`);
  return true;
}

async function findDriveFile(g, name) {
  const q = `name contains '${String(name).replace(/['\\]/g, ' ').trim()}' and trashed = false`;
  const x = await gscript.api(g, 'get', `https://www.googleapis.com/drive/v3/files?pageSize=3&orderBy=modifiedTime desc&fields=files(id,name,mimeType,webViewLink)&q=${encodeURIComponent(q)}`);
  return (x?.data?.files || [])[0] || null;
}
async function richMailFlow(call, r) {
  const g = users.getGScript(call.phone);
  if (!g) return 'שליחת מייל חדש עובדת עם חשבון גוגל מחובר';
  const rec = await waitFor(call, findRecipient(g, r.to));
  if (!rec) return `לא מצאתי כתובת מייל ל${r.to || 'נמען'}. אפשר לומר את הכתובת עצמה, או את השם כמו שהוא שמור באנשי הקשר`;
  let subject = String(r.subject || '').trim();
  let text = String(r.text || '').replace(/\\n/g, '\n').trim();
  const files = [];
  for (const nm of (Array.isArray(r.attach) ? r.attach : r.attach ? [r.attach] : []).slice(0, 5)) {
    const f = await waitFor(call, findDriveFile(g, nm));
    if (!f) return `לא מצאתי בדרייב קובץ בשם ${nm}. לא שלחתי כלום`;
    files.push(f);
  }
  for (let round = 0; round < 4; round++) {
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const c = await ask(call, `מייל ל${rec.name || ''} ${rec.name ? '' : spellEmail(rec.email)}, בנושא ${subject || 'בלי נושא'}. ${lines.map((l, i) => (i ? l : `שורה ראשונה: ${l}`)).join('. ')}.${files.length ? ` מצורף כקישור לדרייב: ${files.map((f) => f.name).join(', ')}. הקישור ייפתח לכל מי שמקבל אותו.` : ''} לשליחה 1, לתיקון 2, ביטול 0`, [0, 1, 2], { sec_wait: 12, allow_empty: true, empty_val: '0' });
    if (c === '1') {
      // קבצים מצורפים: פותחים לצפייה למי שיש לו את הקישור (רק אחרי שהמתקשר אישר בהקשה 1)
      const links = [];
      for (const f of files) {
        await waitFor(call, gscript.api(g, 'post', `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(f.id)}/permissions`, { role: 'reader', type: 'anyone' }));
        links.push({ name: f.name, url: f.webViewLink || `https://drive.google.com/file/d/${f.id}/view` });
      }
      await waitFor(call, gmailSend(g, { to: rec.email, subject, body: text, links }));
      return 'נשלח';
    }
    if (c !== '2') return 'בוטל, לא נשלח';
    const fix = await listen(call, 'מה לשנות?', 20, null);
    if (!fix) continue;
    const out = await waitFor(call, ai.chat([], `זה מייל שנכתב לפי בקשה. תקן אותו לפי ההוראה, ושמור על כל השאר. החזר רק JSON בצורה {"subject":"...","text":"..."} כש-\\n הוא מעבר שורה.\nנושא: ${subject}\nתוכן:\n${text}\nההוראה: ${fix}`, '', false));
    try {
      const j = JSON.parse(String(out).match(/\{[\s\S]*\}/)[0]);
      if (j.text) text = String(j.text).replace(/\\n/g, '\n');
      if (j.subject) subject = String(j.subject);
    } catch {
      await speak(call, 'לא הצלחתי לתקן, נסו לומר את זה אחרת');
    }
  }
  return 'בוטל, לא נשלח';
}

// ---------- סיכום מהיר של המיילים: מה צריך תשומת לב ומה לא ----------
async function mailBriefMode(call) {
  const prov = providerFor(call);
  if (!prov) return registerFlow(call);
  const msgs = await waitFor(call, prov.unread(15));
  if (!msgs.length) return speak(call, 'אין מיילים חדשים');
  const list = msgs.map((m, i) => `#${i + 1} מאת: ${m.from} | נושא: ${m.subject} | ${String(m.text || '').replace(/\s+/g, ' ').slice(0, 500)}`).join('\n');
  const out = await waitFor(call, ai.chat([], `אלה המיילים שלא נקראו. לכל מייל קבע אם הוא צריך תשומת לב (דורש תשובה, פעולה, תשלום, מועד, או נשלח מאדם אמיתי באופן אישי) או לא (פרסומת, ניוזלטר, התראה אוטומטית, קבלה רגילה), ותאר במשפט קצר מאוד במה מדובר. החזר רק JSON: [{"n":1,"important":true,"about":"..."}]\n${list}`, '', false));
  let items = [];
  try {
    items = JSON.parse(String(out).match(/\[[\s\S]*\]/)[0]).filter((x) => msgs[Number(x.n) - 1]);
  } catch { /* בלי סיכום חכם: מקריאים לפי הסדר */ }
  if (!items.length) items = msgs.map((m, i) => ({ n: i + 1, important: true, about: m.subject }));
  const imp = items.filter((x) => x.important);
  const rest = items.filter((x) => !x.important);
  const line = (x) => `מ${msgs[x.n - 1].from}: ${/[א-תa-z0-9]/i.test(String(x.about || '')) ? x.about : msgs[x.n - 1].subject}`;
  await speak(call, `${msgs.length === 1 ? 'מייל אחד' : `${msgs.length} מיילים`}. ${imp.length ? `צריך תשומת לב: ${imp.map(line).join('. ')}.` : 'אין משהו דחוף.'} ${rest.length ? `לא דחוף: ${rest.map(line).join('. ')}.` : ''}`);
  const c = await ask(call, `${imp.length ? 'לשמיעת המיילים החשובים 1, ' : ''}לכל המיילים 2, לעוזר 3, חזרה 0`, [0, 1, 2, 3], { sec_wait: 8, allow_empty: true, empty_val: '0' });
  if (c === '1' && imp.length) return mailModeInner(call, imp.map((x) => msgs[x.n - 1]));
  if (c === '2') return mailModeInner(call, msgs);
  if (c === '3') return chatMode(call);
}

// ---------- צינתוקים ----------
async function tzintukSettings(call) {
  const k = users.normPhone(call.phone);
  while (true) {
    const st = users.getSettings(call.phone);
    const c = await ask(call, `צינתוק על מייל חדש ${st.tzMail ? 'פעיל' : 'כבוי'}, לשינוי 1. צינתוק על צ׳אט חדש ${st.tzChat ? 'פעיל' : 'כבוי'}, לשינוי 2. צינתוק בדיקה 3. חזרה 0`, [0, 1, 2, 3], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    if (c === '0') return;
    if (c === '3') {
      await alerts.test(k);
      await speak(call, 'שלחתי צינתוק בדיקה. אם הטלפון לא צלצל, צריך להירשם לצינתוקים: מפעילים אחד מהם, והקו מעביר אתכם להרשמה');
      continue;
    }
    const key = c === '1' ? 'tzMail' : 'tzChat';
    const on = !st[key];
    users.setSetting(call.phone, key, on);
    if (!on) {
      await speak(call, 'כובה');
      continue;
    }
    if (!users.getGScript(call.phone)) await speak(call, 'שימו לב: הצינתוקים עובדים אחרי חיבור חשבון הגוגל');
    if (st.tzReg) {
      await speak(call, 'הופעל');
      continue;
    }
    // הרשמה חד פעמית לרשימת הצינתוקים האישית: ימות מחייבת שהמתקשר יירשם בעצמו
    const folder = await waitFor(call, alerts.prepareRegistration(k, tokenFor(call)));
    if (!folder) {
      await speak(call, 'הופעל, אבל ההרשמה לצינתוקים לא הצליחה כרגע. נסו שוב מאוחר יותר');
      continue;
    }
    users.setSetting(call.phone, 'tzReg', true);
    return call.id_list_message([await say(call, 'הופעל. עכשיו עוברים להרשמה חד פעמית לצינתוקים. אחרי ההרשמה אפשר לנתק ולהתקשר שוב'), { type: 'go_to_folder', data: folder }]);
  }
}

// ---------- גוגל צ'אט ----------
const chatErr = (e) => (e.code === 'scope' ? 'הצ׳אט עוד לא מאושר בחשבון שלך. צריך לפתוח שוב את קישור החיבור ולאשר את ההרשאות החדשות. אפשר לקבל קישור חדש מהתפריט הראשי: איזור אישי בהקשה 6, ואז 2 ו-1' : `לא הצלחתי לגשת לצ׳אט: ${String(e.message).slice(0, 80)}`);

// ---------- גוגל צ'אט בטלפון ----------
// נכנסים, ואם יש חדש הוא מוקרא מיד: רק ההודעות שעוד לא נשמעו, מקובצות לפי מי שכתב, עם "לפני כמה זמן".
// אחרי זה: מענה בדיבור, תשובה מוכנה, השיחה החדשה הבאה, או לחכות לתשובה בקו (כמו שיחה חיה).
const jlmDay = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(d);
const jlmTime = (d) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }).format(d);
function chatAgo(t) {
  const d = new Date(t);
  if (!t || isNaN(d)) return '';
  const min = Math.round((Date.now() - d) / 60000);
  if (min < 1) return 'עכשיו';
  if (min < 60) return min === 1 ? 'לפני דקה' : `לפני ${min} דקות`;
  if (jlmDay(d) === jlmDay(new Date())) return `היום ב-${jlmTime(d)}`;
  if (jlmDay(d) === jlmDay(new Date(Date.now() - 86400000))) return `אתמול ב-${jlmTime(d)}`;
  return `ב-${new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric' }).format(d)}`;
}
// טקסט של הודעה כמו שנוח לשמוע: בלי קישורים ארוכים, בלי סמלונים
function chatText(t) {
  let x = spokenEmoji(String(t || '')
    .replace(/\s*לשמיעה:?\s*https?:\/\/\S+\/a\/[\w-]{16}/g, '')
    .replace(/https?:\/\/\S+/g, ' קישור '))
    .replace(/[*_~`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (x.length > 600) x = `${x.slice(0, 600)}, וההודעה ממשיכה`;
  return x || 'הודעה בלי טקסט';
}
// הודעות רצופות של אותו אדם מוקראות יחד: "שמעון לוי, לפני 3 דקות: מתי נפגשים. ואיפה?"
function spokenChat(ms) {
  const groups = [];
  for (const m of ms) {
    const who = m.self ? 'אתה' : m.who;
    const g = groups[groups.length - 1];
    if (g && g.who === who && Date.parse(m.t) - Date.parse(g.last) < 30 * 60000) {
      g.parts.push(chatText(m.text));
      g.last = m.t;
    } else groups.push({ who, t: m.t, last: m.t, parts: [chatText(m.text)] });
  }
  return groups.map((g) => `${g.who}${chatAgo(g.t) ? `, ${chatAgo(g.t)}` : ''}: ${g.parts.join('. ')}`).join('. ');
}
const newestT = (ms) => ms.reduce((a, m) => (Date.parse(m.t) > Date.parse(a || 0) ? m.t : a), '');

// "תענה לו שאני מגיע" -> "אני מגיע". מחזיר את התוכן, או ריק אם נאמרה רק פקודה
function replyFromVoice(t) {
  const m = String(t || '').trim().match(/^(?:תענה|תכתוב|תשלח|תגיד|תמסור|תשיב)(?: ל?(?:ו|ה|הם|הן|כולם))?(?:\s*:)?\s+(.+)$/);
  if (!m) return '';
  let body = m[1].trim();
  body = body.replace(/^ש(?=(?:אני|אנחנו|אתה|את |הוא|היא|זה|יש|אין|כן|לא |אגיע|אחזור|אתקשר|נדבר|נפגש|אבוא|תודה|הכל))/, '');
  body = body.replace(/^(?:כי|ש)\s+/, '');
  return body.length >= 2 ? body : '';
}

// בחירת סמלון בהקשה. מחזיר את הסמלון, או ריק בביטול
async function pickEmoji(call) {
  const k = await ask(call, `${EMOJI_MENU.map(([, n], i) => `${n} ${i + 1}`).join(', ')}, ביטול 0`, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], { sec_wait: 9, allow_empty: true, empty_val: '0' });
  return EMOJI_MENU[Number(k) - 1]?.[0] || '';
}

// דיבור שהופך לטקסט, עם אישור לפני שליחה. "אימוג׳י לב" בדיבור הופך ל-❤️, ואפשר להוסיף סמלון בהקשה
async function dictate(call, prompt = 'דברו אחרי הצליל, וסולמית בסוף') {
  for (let k = 0; k < 3; k++) {
    let text = emojify(await listen(call, prompt, 90, null));
    if (!text) {
      await speak(call, 'לא שמעתי דבר');
      return null;
    }
    while (true) {
      const ok = await ask(call, `${spokenEmoji(text)}. לשלוח 1, מחדש 2, להוסיף סמלון 3, ביטול 0`, [0, 1, 2, 3], { sec_wait: 10, allow_empty: true, empty_val: '0' });
      if (ok === '1') return text;
      if (ok === '3') {
        const e = await pickEmoji(call);
        if (e) text = `${text} ${e}`;
        continue;
      }
      if (ok !== '2') return null;
      break;
    }
  }
  return null;
}

async function chatGoogleMode(call) {
  call.noLog = true;
  try {
    const g = users.getGScript(call.phone);
    if (!g) {
      await speak(call, 'כדי להשתמש בצ׳אט צריך לחבר את חשבון הגוגל. נחבר אותו עכשיו');
      return connectGoogleFlow(call);
    }
    let first = true;
    while (true) {
      let list;
      try {
        list = await waitFor(call, gchat.spaces(g, 9));
      } catch (e) {
        if (isControl(e)) throw e;
        return speak(call, chatErr(e));
      }
      alerts.chatSeen(users.normPhone(call.phone));
      if (!list.length) return speak(call, 'אין עדיין שיחות בצ׳אט');
      const fresh = list.filter((x) => x.unread);
      // בכניסה: אם יש חדש, מקריאים אותו מיד, שיחה אחרי שיחה
      if (first && fresh.length) {
        first = false;
        await speak(call, fresh.length === 1 ? `הודעה חדשה מ${fresh[0].name}` : `${fresh.length} שיחות חדשות: ${fresh.map((x) => x.name).join(', ')}`);
        for (let i = 0; i < fresh.length; i++) {
          const r = await chatSpace(call, g, fresh[i]);
          if (r !== 'next') break;
          if (i === fresh.length - 1) await speak(call, 'אין עוד שיחות חדשות');
        }
        continue;
      }
      const head = first ? 'אין הודעות חדשות. ' : '';
      first = false;
      const order = [...fresh, ...list.filter((x) => !x.unread)].slice(0, 8);
      const c = await call.read([await say(call, `${head}${order.map((x, i) => `${x.name}${x.unread ? ', חדש' : ''}, ${i + 1}`).join('. ')}. שיחה לפי שם 9, חזרה 0`)], 'tap', { max_digits: 1, min_digits: 1, sec_wait: 9, digits_allowed: [0, 9, ...order.map((_, i) => i + 1)], allow_empty: true, empty_val: '0' });
      if (c === '9') {
        const name = await listen(call, 'עם מי?', 8, null);
        if (!name) {
          await speak(call, 'לא שמעתי');
          continue;
        }
        let sp = gchat.findByName(list, name);
        if (!sp) {
          try {
            sp = await waitFor(call, gchat.findDm(g, name));
          } catch (e) {
            if (isControl(e)) throw e;
          }
        }
        if (!sp) {
          await speak(call, `לא מצאתי שיחה עם ${name}`);
          continue;
        }
        await chatSpace(call, g, sp, { intro: true });
        continue;
      }
      let idx = Number(c) - 1;
      if (!order[idx]) return;
      // "הבאה" ממשיכה לשיחה הבאה ברשימה
      while (order[idx] && (await chatSpace(call, g, order[idx], { intro: true })) === 'next') idx++;
    }
  } finally {
    call.noLog = false;
  }
}

// שיחה אחת. מחזיר 'next' (לשיחה הבאה) או 'back' (לרשימה)
async function chatSpace(call, g, sp, { intro = false } = {}) {
  let n = 5;
  let read = true; // להקריא בתחילת הסיבוב
  let onlyNew = !!sp.unread;
  let seen = ''; // הזמן של ההודעה האחרונה ששמענו
  let prefix = '';
  const MENU = 'מענה 1, תשובה מוכנה 2, שוב 3, קודמות 4, הבאה 5, לחכות לתשובה 6, הקלטה 7, סמלון 8, פקודה קולית 9, חזרה 0';
  // הודעות קוליות שנשלחו מהקו: משמיעים את ההקלטה עצמה במקום קישור
  const playVoices = async (ms) => {
    const token = tokenFor(call);
    if (!token) return;
    const play = async (who, job) => {
      try {
        const p = await waitFor(call, job);
        if (p) await call.read([T(`ההודעה הקולית של ${who}`), { type: 'file', data: p }], 'tap', { max_digits: 1, min_digits: 1, sec_wait: 1, allow_empty: true, empty_val: 'None', digits_allowed: [] });
      } catch (e) {
        if (isControl(e)) throw e;
        console.warn('השמעת הודעה קולית נכשלה:', e.message);
      }
    };
    for (const m of ms.filter((x) => !x.self)) {
      for (const id of voiceIdsIn(m.text).slice(0, 3)) await play(m.who, uploadAudio(token, `vm_${id}`, loadVoice(id)));
      // קובץ שמע שצורף בצ'אט: מורידים, ממירים לטלפון ומשמיעים
      for (const a of (m.audio || []).slice(0, 3)) {
        await play(m.who, (async () => {
          const raw = await gchat.downloadMedia(g, a.ref);
          if (!raw) return null;
          const name = `ca_${crypto.createHash('sha1').update(a.ref).digest('hex').slice(0, 16)}`;
          const wav = await toPhoneWav(raw);
          return wav ? uploadAudio(token, name, wav) : uploadAudio(token, name, raw, true);
        })());
      }
    }
  };
  const sendText = async (text) => {
    try {
      await waitFor(call, gchat.send(g, sp.id, text));
      prefix = 'נשלח. ';
    } catch (e) {
      if (isControl(e)) throw e;
      await speak(call, chatErr(e));
    }
  };
  while (true) {
    if (read) {
      let ms;
      try {
        ms = await waitFor(call, gchat.messages(g, sp.id, onlyNew ? 10 : n));
      } catch (e) {
        if (isControl(e)) throw e;
        await speak(call, chatErr(e));
        return 'back';
      }
      gchat.markRead(g, sp.id);
      let txt;
      const lastRead = Date.parse(sp.lastRead || 0);
      const news = onlyNew ? ms.filter((m) => !m.self && Date.parse(m.t) > lastRead) : [];
      if (news.length) txt = `${news.length === 1 ? '' : `${news.length} הודעות חדשות. `}${spokenChat(news)}`;
      else txt = ms.length ? spokenChat(ms) : 'אין הודעות בשיחה';
      const title = sp.kind === 'group' ? `בקבוצה ${sp.name}. ` : intro && !ms.some((m) => !m.self) ? `השיחה עם ${sp.name}. ` : '';
      await speak(call, `${title}${txt}`);
      await playVoices(news.length ? news : ms);
      seen = newestT(ms) || seen;
      sp.unread = false;
      onlyNew = false;
      intro = false;
      read = false;
    }
    // את כל האפשרויות שומעים פעם אחת בשיחה. אחר כך רק מה שמתאים עכשיו (שאר המקשים עובדים כרגיל)
    const menu = !call.chatMenuHeard ? MENU : prefix === 'נשלח. ' ? 'לחכות לתשובה 6, הבא 5, חזרה 0' : 'מענה 1, הבא 5, חזרה 0';
    call.chatMenuHeard = true;
    let c = await ask(call, `${prefix}${menu}`, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    prefix = '';
    if (c === '9') {
      const t = await listen(call, 'מה לעשות? למשל: תענה לו שאני בדרך', 15, null);
      const body = emojify(replyFromVoice(t));
      if (body) {
        const ok = await ask(call, `${spokenEmoji(body)}. לשלוח 1, ביטול 0`, [0, 1], { sec_wait: 8, allow_empty: true, empty_val: '0' });
        if (ok === '1') await sendText(body);
        else prefix = 'בוטל. ';
        continue;
      }
      const hit = t && [
        [/תענה|תשובה|להשיב|תכתוב|תשלח/, '1'],
        [/מוכנה|מוכנות/, '2'],
        [/שוב|עוד פעם|תחזור/, '3'],
        [/קודמות|ישנות|קודם/, '4'],
        [/הבאה|הבא|הלאה|אחרת/, '5'],
        [/תחכה|לחכות|חכה|המתן/, '6'],
        [/הקלטה|להקליט|תקליט|קולית/, '7'],
        [/סמלון|אימוג|סמיילי/, '8'],
        [/רשימה|שיחות|חזרה|די|יציאה/, '0'],
      ].find(([re]) => re.test(t));
      if (!hit) {
        prefix = t ? `לא הבנתי: ${t}. ` : 'לא שמעתי. ';
        continue;
      }
      c = hit[1];
    }
    if (c === '0') return 'back';
    if (c === '5') return 'next';
    if (c === '3') read = true;
    if (c === '4') {
      n = Math.min(n + 5, 25);
      read = true;
    }
    if (c === '1') {
      const text = await dictate(call);
      if (text) await sendText(text);
      else prefix = 'לא נשלח. ';
    }
    if (c === '7') {
      const r = await recordWav(call, 'הקליטו אחרי הצליל, וסולמית בסוף', 180, true);
      if (!r?.wav) prefix = 'לא נשלח. ';
      else {
        const caption = `🎤 הודעה קולית${r.text ? `: ${r.text}` : ''}`;
        // קודם כקובץ שמע רגיל בצ'אט. אם החיבור הישן לא תומך בזה, שולחים קישור לשמיעה
        let native = false;
        try {
          await waitFor(call, (async () => {
            const mp3 = await toMp3(r.wav);
            await gchat.sendAudio(g, sp.id, mp3 || r.wav, mp3 ? 'audio/mpeg' : 'audio/wav', mp3 ? 'הודעה קולית.mp3' : 'הודעה קולית.wav', caption);
          })());
          native = true;
          prefix = 'נשלח. ';
        } catch (e) {
          if (isControl(e)) throw e;
          console.warn('הקלטה בצ׳אט כקובץ נכשלה, שולחים קישור:', e.message);
        }
        if (!native) await sendText(`${caption}\nלשמיעה: ${voiceUrl(saveVoice(r.wav), call.req)}`);
      }
    }
    if (c === '8') {
      const e = await pickEmoji(call);
      if (e) await sendText(e);
    }
    if (c === '2') {
      const rp = repliesOf(call);
      const k = await ask(call, `${rp.map((x, i) => `${x}, ${i + 1}`).join('. ')}. ביטול 0`, [0, 1, 2, 3, 4], { sec_wait: 9, allow_empty: true, empty_val: '0' });
      if (rp[Number(k) - 1]) await sendText(rp[Number(k) - 1]);
    }
    if (c === '6') {
      await speak(call, 'מחכה לתשובה, עד שתי דקות');
      let fresh = [];
      try {
        fresh = await waitFor(call, gchat.waitNew(g, sp.id, seen || new Date().toISOString(), 115000), 125000);
      } catch (e) {
        if (isControl(e)) throw e;
      }
      if (fresh.length) {
        gchat.markRead(g, sp.id);
        seen = newestT(fresh);
        await speak(call, spokenChat(fresh));
        await playVoices(fresh);
      } else prefix = 'עדיין אין תשובה. ';
    }
  }
}

// חיבור חשבון גוגל במייל: המתקשר מקיש את המייל שלו, מקבל קישור, לוחץ ומאשר. זה הכל
async function connectGoogleFlow(call) {
  if (!call.phone) return speak(call, 'אי אפשר לחבר חשבון משיחה ממספר חסוי');
  if (!cfg.gsWebApp) {
    const code = users.gsLinkCode(call.phone).split('').join(', ');
    return speak(call, `קוד החיבור שלך הוא: ${code}. אחזור שוב: ${code}. נכנסים לאיזור האישי באתר ${spokenSite('my')}, ולוחצים על הקישור לחיבור חשבון גוגל`);
  }
  const link = `${cfg.gsWebApp}?phone=${encodeURIComponent(users.normPhone(call.phone))}&code=${encodeURIComponent(users.gsLinkCode(call.phone))}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    const typed = await call.read([T('הקישו את כתובת הג׳ימייל שלכם באנגלית, ובסיום סולמית')], 'tap', { typing_playback_mode: 'EmailKeyboard', min_digits: 1, sec_wait: 40, allow_empty: true, empty_val: 'None' });
    if (!typed || typed === 'None') return;
    const email = String(typed).trim().toLowerCase();
    if (!EMAIL_RE.test(email)) {
      await speak(call, 'הכתובת לא נראית תקינה');
      continue;
    }
    const c = await call.read([T('הכתובת שהוקשה היא'), ...spellEmail(email), T('לשליחת הקישור הקישו 1, להקשה מחדש 2, לביטול 0')], 'tap', { max_digits: 1, min_digits: 1, sec_wait: 10, digits_allowed: [0, 1, 2], allow_empty: true, empty_val: '0' });
    if (c === '2') continue;
    if (c !== '1') return;
    try {
      await waitFor(call, sendLoginEmail(email, link, {
        subject: 'חיבור המייל והצ׳אט לקו הטלפון',
        text: 'לחצו על הכפתור, בחרו את חשבון הגוגל שלכם ואשרו. זה הכל, ומאותו רגע הקו מזהה אתכם כשאתם מתקשרים.',
        note: 'אם גוגל כותבת <b>"Google לא אימתה את האפליקציה"</b>: לוחצים על <b>"מתקדם"</b>, ואז על <b>"מעבר אל..."</b>, ובסוף על <b>"אישור"</b> או <b>"המשך"</b>.',
      }));
    } catch (e) {
      if (isControl(e)) throw e;
      return speak(call, 'שליחת המייל נכשלה. נסו שוב מאוחר יותר');
    }
    return speak(call, 'נשלח אליכם מייל. פותחים אותו, לוחצים על הכפתור, ומאשרים לגוגל. אחרי זה המייל והצ׳אט מוכנים, בלי שום דבר נוסף');
  }
}

// ---------- איזור אישי ----------
async function personalMode(call) {
  while (true) {
    const c = await ask(call, 'הגדרות. היסטוריה 1, חיבור גוגל 2, לספר לעוזר משהו 3, מה העוזר זוכר 4, מחיקת הזיכרון 5, קוד כניסה לאתר 7, קול, מהירות וצינתוקים 8, חזרה 0', [0, 1, 2, 3, 4, 5, 7, 8], { sec_wait: 9, allow_empty: true, empty_val: '0' });
    if (c === '0') return;
    if (c === '1') {
      await historyMode(call);
    } else if (c === '2') {
      const w = await ask(call, 'חיבור גוגל בקישור למייל 1, כתובת הדף לחיבור מהמחשב 4, ג׳ימייל בסיסמת אפליקציה 3, חזרה 0', [0, 1, 3, 4], { sec_wait: 7, allow_empty: true, empty_val: '0' });
      if (w === '4') await speak(call, `נכנסים במחשב לכתובת ${spokenSite('google')}, באנגלית. מכניסים את מספר הטלפון, ומחברים את חשבון הגוגל`);
      if (w === '1') await connectGoogleFlow(call);
      else if (w === '3') await registerFlow(call);
      else if (w === '2') await forumConnect(call, 'mitmachim.top');
    } else if (c === '3') {
      if (!call.phone) {
        await speak(call, 'לא ניתן לשמור התאמה אישית משיחה ממספר חסוי');
        continue;
      }
      const t = await listen(call, 'אמור מה העוזר צריך לדעת עליך או איך לענות לך. למשל: קוראים לי משה, או: תענה לי תמיד בקצרה', 30, 'התאמה אישית');
      if (t) {
        users.addPref(call.phone, t);
        await speak(call, `רשמתי: ${t}`);
      } else await speak(call, 'לא שמעתי');
    } else if (c === '4') {
      const p = users.getPrefs(call.phone);
      await speak(call, p.length ? p.map((x, i) => `${i + 1}, ${x}`).join('. ') : 'העוזר עדיין לא זוכר עליך כלום');
    } else if (c === '8') {
      await settingsMode(call);
    } else if (c === '9') {
      await shortcutEdit(call);
    } else if (c === '7') {
      if (!call.phone) {
        await speak(call, 'אי אפשר להיכנס לאתר משיחה ממספר חסוי');
        continue;
      }
      const code = users.createWebCode(call.phone);
      const spaced = code.split('').join(', ');
      const site = spokenSite('my');
      await speak(call, `הקוד שלך הוא: ${spaced}. אחזור שוב: ${spaced}. הקוד תקף לרבע שעה. נכנסים לאתר ${site}, באנגלית, ומזינים את מספר הטלפון ואת הקוד. אחרי זה נשארים מחוברים. שם אפשר לחבר מייל וחשבון בפורום, ולראות מה העוזר זוכר עליך`);
    } else if (c === '5') {
      users.clearPrefs(call.phone);
      await speak(call, 'נמחק');
    }
  }
}

// הגדרות אישיות בטלפון: קול, אורך תשובות, מהירות דיבור
async function settingsMode(call) {
  if (!call.phone) return speak(call, 'אי אפשר לשמור הגדרות משיחה ממספר חסוי');
  while (true) {
    const owner = roleOf(call.phone) === 'owner';
    let c = await ask(call, `קול 1, אורך התשובות 2, מהירות הדיבור 3, תשובות מוכנות 4, צינתוקים 5${owner ? ', חיבור מספר ימות נוסף 6' : ''}, חזרה 0`, owner ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4, 5], { sec_wait: 7, allow_empty: true, empty_val: '0' });
    // מספור פנימי: 5 תשובות מוכנות, 6 צינתוקים, 7 מספר ימות
    c = { 4: '5', 5: '6', 6: '7' }[c] || c;
    if (c === '0') return;
    if (c === '7' && roleOf(call.phone) === 'owner') {
      await connectLineFlow(call);
      continue;
    }
    if (c === '6') {
      await tzintukSettings(call);
      continue;
    }
    if (c === '5') {
      const rp = repliesOf(call);
      const n = await ask(call, `${rp.map((x, i) => `לשינוי ${x}, ${i + 1}`).join('. ')}. לחזרה, 0`, [0, 1, 2, 3, 4], { sec_wait: 9, allow_empty: true, empty_val: '0' });
      if (!rp[Number(n) - 1]) continue;
      const t = await listen(call, 'אמרו את התשובה המוכנה החדשה', 15, null);
      if (!t) {
        await speak(call, 'לא שמעתי');
        continue;
      }
      rp[Number(n) - 1] = t;
      users.setSetting(call.phone, 'replies', rp);
      await speak(call, `נשמר: ${t}`);
      continue;
    }
    if (c === '1') {
      const cats = VOICE_CATS.filter((c) => voicesIn(c.id).some((x) => voiceAvailable(x.id)));
      const cn = cats.length > 1 ? await ask(call, `${cats.map((c, i) => `${c.name}, ${i + 1}`).join('. ')}. חזרה, 0`, [0, ...cats.map((_, i) => i + 1)], { sec_wait: 8, allow_empty: true, empty_val: '0' }) : '1';
      const cat = cats[Number(cn) - 1];
      if (!cat) continue;
      const vs = voicesIn(cat.id).filter((x) => voiceAvailable(x.id));
      const n = await call.read([await say(call, `${vs.map((x, i) => `ל${x.name}, ${i + 1}`).join('. ')}. הקישו את המספר וסולמית. לחזרה, 0 וסולמית`)], 'tap', { max_digits: 2, min_digits: 1, sec_wait: 10, allow_empty: true, empty_val: '0' });
      const pick = vs[Number(n) - 1];
      if (pick) {
        users.setSetting(call.phone, 'voice', pick.id);
        await speak(call, `נבחר ${pick.name}. ככה אני נשמע עכשיו`);
      }
    } else if (c === '2') {
      const n = await ask(call, 'לתשובות קצרות, 1. בינוניות, 2. מפורטות, 3', [1, 2, 3], { sec_wait: 7, allow_empty: true, empty_val: '2' });
      users.setSetting(call.phone, 'length', { 1: 'short', 2: 'medium', 3: 'long' }[n]);
      await speak(call, 'נשמר');
    } else if (c === '3') {
      if (voiceOf(call).voice === 'yemot') {
        await speak(call, 'שינוי מהירות לא זמין בקול הרגיל של המערכת. בחרו קול אחר בהקשה 1');
        continue;
      }
      const n = await ask(call, 'איטי, 1. רגיל, 2. מהיר, 3', [1, 2, 3], { sec_wait: 7, allow_empty: true, empty_val: '2' });
      users.setSetting(call.phone, 'speed', { 1: 'slow', 2: 'normal', 3: 'fast' }[n]);
      await speak(call, 'נשמר. ככה אני מדבר עכשיו');
    }
  }
}

// קיצורי אתרים אישיים: אומרים שם קצר ואיזה אתר, ואחר כך נכנסים אליו מיד
async function shortcutEdit(call) {
  if (!call.phone) return speak(call, 'אי אפשר לשמור קיצורים משיחה ממספר חסוי');
  while (true) {
    const list = users.getShortcuts(call.phone);
    const c = await ask(call, `יש לך ${list.length} קיצורים. לשמיעתם, הקישו 1. להוספת קיצור, 2. למחיקת קיצור, 3. לחזרה, 0`, [0, 1, 2, 3], { sec_wait: 7, allow_empty: true, empty_val: '0' });
    if (c === '0') return;
    if (c === '1') await speak(call, list.length ? list.map((s, i) => `${i + 1}, ${s.name}`).join('. ') : 'אין עדיין קיצורים');
    else if (c === '2') {
      const site = await listen(call, 'איזה אתר? אמרו את שם האתר', 25, 'הוספת קיצור');
      if (!site) continue;
      const url = /מתמחים|mitmachim/i.test(site) ? 'https://mitmachim.top' : await waitFor(call, ai.findSite(site));
      if (!url) {
        await speak(call, 'לא מצאתי את האתר');
        continue;
      }
      const name = (await listen(call, 'ואיך לקרוא לקיצור? למשל: חדשות', 10, 'הוספת קיצור')) || site;
      users.addShortcut(call.phone, name, url);
      await speak(call, `נשמר הקיצור ${name}. בחיפוש ואתרים, בהקשה 4, או כשאומרים את השם בכניסה לאתר`);
    } else if (c === '3') {
      if (!list.length) continue;
      const n = await ask(call, `${list.slice(0, 9).map((s, i) => `למחיקת ${s.name}, ${i + 1}`).join('. ')}`, list.slice(0, 9).map((_, i) => i + 1), { sec_wait: 8, allow_empty: true, empty_val: '0' });
      if (list[Number(n) - 1]) {
        users.removeShortcut(call.phone, Number(n) - 1);
        await speak(call, 'נמחק');
      }
    }
  }
}

// ---------- ניהול בקו: למנהל הקו ולצוות הפיקוח ----------
// הקשת מספר טלפון בסולמית
async function typePhone(call, prompt) {
  const t = await call.read([await say(call, prompt)], 'tap', { min_digits: 9, max_digits: 10, sec_wait: 15, allow_empty: true, empty_val: 'X', typing_playback_mode: 'Digits' });
  const p = String(t || '').replace(/\D/g, '');
  return p.length >= 9 ? p : '';
}
const spellPhone = (p) => showPhone(String(p).replace(/\D/g, '').slice(-9)).split('').join(' ');
const durKey = { 1: 'hour', 2: 'day', 3: 'week', 4: 'month', 5: 'forever' };
const durSpoken = { hour: 'לשעה', day: 'ליום', week: 'לשבוע', month: 'לחודש', forever: 'לצמיתות' };

async function manageMode(call) {
  while (true) {
    const role = roleOf(call.phone);
    if (!role) return;
    const owner = role === 'owner';
    const c = await ask(call, `תפריט ניהול${owner ? '' : ' לצוות הפיקוח'}. לחסימת מספר, 1. לשחרור חסימה, 2. לשמיעת הפעילות האחרונה, 3. לבדיקת מספר, 4. לקוד כניסה לאתר הניהול, 5.${owner ? ' להוראות ל-AI, 6. לצוות הפיקוח, 7. למכסת שאלות יומית, 8. לשיחה עם עוזר הניהול, 9.' : ''} לחזרה, 0`, owner ? [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] : [0, 1, 2, 3, 4, 5], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    if (c === '0') return;
    if (c === '1') {
      const p = await typePhone(call, 'הקישו את המספר לחסימה, ובסיום סולמית');
      if (!p) continue;
      if (roleOf(p) === 'owner') {
        await speak(call, 'אי אפשר לחסום את מנהל הקו');
        continue;
      }
      const dk = durKey[await ask(call, 'לכמה זמן? לשעה, 1. ליום, 2. לשבוע, 3. לחודש, 4. לצמיתות, 5', [1, 2, 3, 4, 5], { sec_wait: 8, allow_empty: true, empty_val: '2' })] || 'day';
      const reason = await listen(call, 'אמרו את סיבת החסימה, כפי שתוקרא למתקשר. אפשר גם לשתוק', 15, 'ניהול: סיבת חסימה');
      blockPhone(p, reason, dk, call.phone);
      logAnswer(call.phone, 'ניהול: חסימה', `${showPhone(p.slice(-9))} ${durSpoken[dk]}${reason ? `: ${reason}` : ''}`);
      await speak(call, `המספר ${spellPhone(p)} נחסם ${durSpoken[dk]}${reason ? `. הסיבה: ${reason}` : ''}`);
    } else if (c === '2') {
      const p = await typePhone(call, 'הקישו את המספר לשחרור, ובסיום סולמית');
      if (!p) continue;
      const ok = unblockPhone(p);
      logAnswer(call.phone, 'ניהול: שחרור חסימה', showPhone(p.slice(-9)));
      await speak(call, ok ? `החסימה של ${spellPhone(p)} שוחררה` : 'המספר הזה לא היה חסום');
    } else if (c === '3') {
      const r = recentAll(8);
      await speak(call, r.length ? r.map((x) => `ממספר שמסתיים ב ${x.p.slice(-3).split('').join(' ')}, ${x.k}: ${x.q}`).join('. ') : 'אין פעילות');
    } else if (c === '4') {
      const p = await typePhone(call, 'הקישו את המספר לבדיקה, ובסיום סולמית');
      if (!p) continue;
      const s = phoneSummary(p);
      await speak(call, `המספר ${spellPhone(p)}. ${s.calls} שיחות. ${s.blocked ? 'המספר חסום' + (s.blocked.reason ? `, בגלל ${s.blocked.reason}` : '') + '.' : ''} ${s.recent.length ? `הדברים האחרונים שאמר: ${s.recent.map((x) => x.q).join('. ')}` : 'אין רישומים'}`);
      if (!s.blocked && roleOf(p) !== 'owner') {
        const b = await ask(call, 'לחסימת המספר הזה, 1. לחזרה, 0', [0, 1], { sec_wait: 6, allow_empty: true, empty_val: '0' });
        if (b === '1') {
          const dk = durKey[await ask(call, 'לכמה זמן? לשעה, 1. ליום, 2. לשבוע, 3. לחודש, 4. לצמיתות, 5', [1, 2, 3, 4, 5], { sec_wait: 8, allow_empty: true, empty_val: '2' })] || 'day';
          const reason = await listen(call, 'אמרו את סיבת החסימה. אפשר גם לשתוק', 15, 'ניהול: סיבת חסימה');
          blockPhone(p, reason, dk, call.phone);
          await speak(call, `נחסם ${durSpoken[dk]}`);
        }
      }
    } else if (c === '5') {
      const code = createAdminCode(call.phone).split('').join(', ');
      await speak(call, `הקוד שלך לאתר הניהול הוא: ${code}. אחזור: ${code}. תקף לרבע שעה. נכנסים לכתובת ${spokenSite(owner ? 'admin' : 'staff')}, ומזינים את מספר הטלפון ואת הקוד`);
    } else if (owner && c === '6') {
      const r = await ask(call, 'להוספת הוראה, 1. לשמיעת ההוראות, 2. למחיקת הוראה, 3', [1, 2, 3], { sec_wait: 7, allow_empty: true, empty_val: '2' });
      const rules = listRules();
      if (r === '1') {
        const t = await listen(call, 'אמרו את ההוראה ל-AI. למשל: אל תדבר על ספורט', 25, 'ניהול: הוראה');
        if (t && addRule(t)) await speak(call, `נוספה הוראה: ${t}`);
      } else if (r === '2') {
        await speak(call, rules.length ? rules.map((x, i) => `${i + 1}, ${x.text}`).join('. ') : 'אין הוראות');
      } else if (rules.length) {
        const n = await ask(call, `${rules.slice(0, 9).map((x, i) => `למחיקת ${x.text}, ${i + 1}`).join('. ')}`, rules.slice(0, 9).map((_, i) => i + 1), { sec_wait: 10, allow_empty: true, empty_val: '0' });
        const x = rules[Number(n) - 1];
        if (x && removeRule(x.id)) await speak(call, 'ההוראה נמחקה');
      }
    } else if (owner && c === '7') {
      const r = await ask(call, 'להוספת איש צוות, 1. לשמיעת הצוות, 2. להסרת איש צוות, 3', [1, 2, 3], { sec_wait: 7, allow_empty: true, empty_val: '2' });
      if (r === '1') {
        const p = await typePhone(call, 'הקישו את המספר של איש הצוות, ובסיום סולמית');
        if (p && addStaff(p)) await speak(call, `המספר ${spellPhone(p)} נוסף לצוות הפיקוח. מעכשיו יש לו תפריט ניהול בהקשה 9`);
      } else if (r === '2') {
        const st = staffList();
        await speak(call, st.length ? st.map((x) => `${x.name ? `${x.name}, ` : ''}${spellPhone(x.phone)}`).join('. ') : 'אין עדיין צוות פיקוח');
      } else {
        const p = await typePhone(call, 'הקישו את המספר להסרה מהצוות, ובסיום סולמית');
        if (p) await speak(call, removeStaff(p) ? 'הוסר מהצוות' : 'המספר הזה לא בצוות');
      }
    } else if (owner && c === '8') {
      const t = await call.read([await say(call, `המכסה היום ${Number(getSetting('dailyLimit', 0)) || 'ללא הגבלה'}. הקישו מספר שאלות ליום למי שאינו תומך, אפס לללא הגבלה, ובסיום סולמית`)], 'tap', { min_digits: 1, max_digits: 4, sec_wait: 10, allow_empty: true, empty_val: 'X' });
      if (/^\d+$/.test(String(t))) {
        setLineSetting('dailyLimit', Number(t));
        await speak(call, Number(t) ? `נשמר: ${t} שאלות ליום` : 'נשמר: ללא הגבלה');
      }
    } else if (owner && c === '9') {
      await ownerChat(call);
    }
  }
}

// שיחה קולית של מנהל הקו בלבד עם עוזר הניהול: מוסיף ומסיר הוראות ל-AI ועונה על שאלות על הקו
async function ownerChat(call) {
  const hist = [];
  let first = true;
  while (true) {
    if (roleOf(call.phone) !== 'owner') return;
    const q = await listen(call, first ? 'שיחה עם עוזר הניהול. אמרו מה תרצו, ולסיום אמרו סיום' : 'מה עוד', 30, 'ניהול: שיחה');
    first = false;
    if (!q || /^\s*(סיום|די|תפסיק|חזרה|ביי)\s*[.!]*\s*$/.test(q)) {
      await speak(call, 'חוזרים לתפריט הניהול');
      return;
    }
    let r;
    try {
      r = await waitFor(call, adminChat(hist, q, lineContext()));
    } catch (e) {
      if (isControl(e)) throw e;
      r = { reply: 'לא הצלחתי לענות כרגע, נסו שוב', add: [], remove: [] };
    }
    const notes = [];
    for (const t of r.add) if (addRule(t)) notes.push(`נוספה הוראה: ${t}`);
    for (const id of r.remove) {
      const old = listRules().find((x) => x.id === id);
      if (old && removeRule(id)) notes.push(`הוסרה הוראה: ${old.text}`);
    }
    hist.push({ role: 'admin', text: q }, { role: 'ai', text: r.reply });
    if (hist.length > 16) hist.splice(0, 2);
    logAnswer(call.phone, 'ניהול: שיחה', notes.join('; ') || r.reply.slice(0, 80));
    await speak(call, `${r.reply}${notes.length ? `. ${notes.join('. ')}` : ''}`);
  }
}

// ---------- חיפוש וכניסה לאתרים ----------
async function webMode(call) {
  while (true) {
    const c = await ask(call, 'לחיפוש, הקישו 1. לכניסה לאתר לפי שם, 2. לפורום מתמחים טופ, 3. לקיצורים שלכם, 4. לתפריט הראשי, 0', [0, 1, 2, 3, 4], { sec_wait: 8, allow_empty: true, empty_val: '0' });
    if (c === '1') await searchMode(call);
    else if (c === '2') await siteMode(call);
    else if (c === '3') await forumMode(call, 'mitmachim.top');
    else if (c === '4') await shortcutsMode(call);
    else return;
  }
}

// מה העוזר יודע עכשיו על המצב של המתקשר, כדי להבין בקשות כמו "תענה לדוד" או "מה חדש?" בלי לשאול שוב
function liveContext(call) {
  if (!call.phone) return '';
  const parts = [];
  const nm = users.getSettings(call.phone).name;
  if (nm) parts.push(`שם המתקשר: ${nm}`);
  const un = (gscript.snapshotOf(users.normPhone(call.phone))?.unread || []).slice(0, 6);
  if (un.length) parts.push(`מיילים שלא נקראו עכשיו (לפי הסדר, כדי שאפשר יהיה לבחור מספר): ${un.map((m, i) => `${i + 1}) מ${m.from || m.fromAddr || 'לא ידוע'}: ${String(m.subject || '').slice(0, 60)}`).join('; ')}`);
  else if (users.getGScript(call.phone)) parts.push('אין כרגע מיילים שלא נקראו');
  if (call.chatList?.length) parts.push(`שיחות בצ'אט (לפי הסדר): ${call.chatList.map((x, i) => `${i + 1}) ${x.name}${x.unread ? ' (חדש)' : ''}`).join('; ')}`);
  parts.push('אתה בקו טלפון: עונים קצר וברור, בלי רשימות ארוכות, ומציעים את הצעד הבא בכמה מילים');
  return parts.join('. ');
}

// מה חדש אצל המתקשר, לברכה: מיילים שלא נקראו (מהסנכרון) והודעות חדשות בצ'אט
function newsLine(call) {
  if (!users.getGScript(call.phone)) return users.getUser(call.phone) ? '' : 'לחיבור המייל, 6 ואז 2. ';
  const k = users.normPhone(call.phone);
  const mails = (gscript.snapshotOf(k)?.unread || []).length;
  const chats = alerts.chatNewCount(k);
  const parts = [mails ? (mails === 1 ? 'מייל חדש אחד' : `${mails} מיילים חדשים`) : '', chats ? (chats === 1 ? 'שיחה אחת עם הודעות חדשות בצ׳אט' : `${chats} שיחות עם הודעות חדשות בצ׳אט`) : ''].filter(Boolean);
  return parts.length ? `${parts.join(', ')}. ` : '';
}

// ---------- התפריט הראשי ----------
function authorized(call) {
  if (cfg.key && call.req.query.key !== cfg.key) return false;
  if (cfg.allowedPhones.length && !roleOf(call.phone)) {
    const p = String(call.phone || '').replace(/\D/g, '');
    const ok = cfg.allowedPhones.some((a) => a.replace(/\D/g, '').slice(-9) === p.slice(-9) && p.length >= 9);
    if (!ok) return false;
  }
  return true;
}

function handler(call) {
  return withCaller(call.phone, () => handlerInner(call));
}

async function handlerInner(call) {
  if (!authorized(call)) {
    console.warn('שיחה לא מורשית מ', call.phone, cfg.key && call.req.query.key !== cfg.key ? `(מפתח בכתובת לא תואם: ${call.req.query.key ? 'אחר' : 'חסר'})` : '(לא ברשימת המספרים המורשים)');
    return call.id_list_message([T('אין הרשאה'), { type: 'go_to_folder', data: 'hangup' }]);
  }
  const bi = blockInfo(call.phone);
  if (bi) {
    const left = bi.until ? bi.until - Date.now() : 0;
    const howLong = !bi.until ? 'לצמיתות' : left < 3600_000 * 2 ? `לעוד ${Math.max(1, Math.round(left / 60000))} דקות` : left < 86400_000 * 2 ? `לעוד ${Math.round(left / 3600_000)} שעות` : `לעוד ${Math.round(left / 86400_000)} ימים`;
    return call.id_list_message([T(`המספר שלך נחסם ${howLong}. ${bi.reason ? `הסיבה: ${bi.reason}.` : ''} להתראות`), { type: 'go_to_folder', data: 'hangup' }]);
  }
  console.log('שיחה נכנסת מ', call.phone || 'מספר חסוי');
  // חשבון גוגל שחובר מהאתר: בעל המספר מאשר פעם אחת, בהקשה, שזה באמת הוא
  if (users.getPendingGs(call.phone)) {
    const c = await ask(call, 'חובר מהאתר חשבון גוגל למספר הזה. אם זה אתה, הקש 1. אם לא, הקש 2', [1, 2], { sec_wait: 10, allow_empty: true, empty_val: '0' });
    if (c === '1') {
      users.confirmPendingGs(call.phone);
      gscript.touch(users.normPhone(call.phone));
      await speak(call, 'מחובר');
    } else if (c === '2') {
      users.rejectPendingGs(call.phone);
      await speak(call, 'בוטל');
    }
  }
  // פעם אחת: להציע צינתוק כשמגיע מייל חדש (למי שחשבון הגוגל שלו מחובר ועוד לא הפעיל)
  {
    const st = call.phone ? users.getSettings(call.phone) : {};
    if (call.phone && !st.tzMail && !st.tzAsked && users.getGScript(call.phone)) {
      const c = await ask(call, 'רוצה שהטלפון יקבל צינתוק כשמגיע מייל חדש? להפעלה 1, לא תודה 2', [1, 2], { sec_wait: 8, allow_empty: true, empty_val: '0' });
      if (c === '2') users.setSetting(call.phone, 'tzAsked', true);
      if (c === '1') {
        users.setSetting(call.phone, 'tzAsked', true);
        users.setSetting(call.phone, 'tzMail', true);
        if (!st.tzReg) {
          const folder = await waitFor(call, alerts.prepareRegistration(users.normPhone(call.phone), tokenFor(call)));
          if (folder) {
            users.setSetting(call.phone, 'tzReg', true);
            return call.id_list_message([await say(call, 'הופעל. עכשיו עוברים להרשמה חד פעמית לצינתוקים, ואחר כך אפשר להתקשר שוב'), { type: 'go_to_folder', data: folder }]);
          }
          await speak(call, 'הופעל, אבל ההרשמה לצינתוקים לא הצליחה כרגע. אפשר לנסות שוב מההגדרות');
        } else await speak(call, 'הופעל');
      }
    }
  }
  if (users.getGScript(call.phone)) gscript.touch(users.normPhone(call.phone));
  logAnswer(call.phone, 'שיחה התחילה', '', true);
  // ברכה קצרה שאפשר לקטוע בהקשה. נכנסים לשיחה עם העוזר רק בהקשה על 1
  let first = true;
  let silent = 0;
  while (true) {
    const nm = users.nameOf(call.phone);
    const hello = first ? `שלום${nm ? ` ${nm}` : ''}. ` : '';
    const news = first ? newsLine(call) : '';
    let d = await ask(call, `${hello}${news}מיילים 1, סיכום 2, העוזר 3, צ׳אט 4, הגדרות 6, דיבור 9, יציאה 0`, [0, 1, 2, 3, 4, 6, 9], { sec_wait: 6, allow_empty: true, empty_val: 'E' });
    // לא הקישו כלום בפעם הראשונה? אפשר פשוט לדבר
    const spoke = d === 'E' && silent === 0;
    if (spoke) d = '9';
    if (d === '9') {
      // פקודה קולית מהתפריט הראשי: מייל וצ'אט ישר, וכל דבר אחר עובר לעוזר שמבצע פעולות
      const t = await listen(call, spoke ? 'אפשר גם פשוט לומר מה לעשות' : 'אמרו מה לעשות. למשל: תקריא לי את המיילים, או תכתוב לדוד בצ׳אט שאני מאחר', spoke ? 8 : 15, null);
      if (!t) {
        if (spoke) silent++;
        first = false;
        continue;
      }
      silent = 0;
      if (/^(מייל|מיילים|תיבת הדואר|תקריא (לי )?(את )?(ה)?מיילים|מה חדש במייל)[.!? ]*$/.test(t)) d = '1';
      else if (/^(צ׳?'?אט|צאט|צ'אטים|צאטים|(תקריא|תפתח) (לי )?(את )?(ה)?צ׳?'?אט(ים)?)[.!? ]*$/.test(t)) d = '4';
      else if (/^(סיכום|תסכם|מה חשוב|מה דחוף)/.test(t)) d = '2';
      else if (/^(הגדרות|איזור אישי|אזור אישי)[.!? ]*$/.test(t)) d = '6';
      else if (/^(להתראות|ביי|יציאה|לנתק|תנתק)[.!? ]*$/.test(t)) d = '0';
      else {
        try {
          await chatMode(call, { first: t });
        } catch (e) {
          if (isControl(e)) throw e;
          await speak(call, 'אירעה תקלה, חוזרים לתפריט הראשי');
        }
        continue;
      }
    }
    first = false;
    if (d === 'E') {
      if (++silent >= 3) return call.id_list_message([T('להתראות'), { type: 'go_to_folder', data: 'hangup' }]);
      continue;
    }
    silent = 0;
    if (d === '0') {
      return call.id_list_message([T('להתראות'), { type: 'go_to_folder', data: 'hangup' }]);
    }
    const fn = { 1: mailMode, 2: mailBriefMode, 3: chatMode, 4: chatGoogleMode, 6: personalMode }[d];
    if (!fn) continue;
    try {
      await fn(call);
    } catch (e) {
      if (isControl(e)) throw e;
      console.error(`שגיאה בשלוחה ${d}:`, e);
      await speak(call, e.message === 'BUSY' ? 'כל הקווים עסוקים כרגע, נסה שוב בעוד רגע. חוזרים לתפריט הראשי' : 'אירעה תקלה, חוזרים לתפריט הראשי');
    }
  }
}

// ---------- דפי החיבור (נפתחים מהמייל) ----------
const esc = (x) => String(x).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (title, body) => `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:Arial,sans-serif;background:#f4f6f8;margin:0;display:flex;min-height:100vh;align-items:center;justify-content:center}
.card{background:#fff;border-radius:14px;padding:32px;max-width:420px;box-shadow:0 2px 14px #0002;text-align:center}
h1{margin-top:0;font-size:24px}p{font-size:17px;line-height:1.6}
.btn{display:inline-block;background:#1a73e8;color:#fff;padding:14px 30px;border-radius:8px;text-decoration:none;font-size:18px;margin-top:10px}</style></head>
<body><div class="card"><h1>${esc(title)}</h1>${body}</div></body></html>`;

// ---------- דף הגדרות חד-פעמי: המנהל מדביק מפתחות בדפדפן במקום לערוך קבצים ----------
const SETUP_FIELDS = [
  ['GROQ_API_KEY', 'מפתח Groq (חינמי, מהיר)'],
  ['CEREBRAS_API_KEY', 'מפתח Cerebras (גיבוי, אופציונלי)'],
  ['CLOUDFLARE_ACCOUNT_ID', 'Cloudflare Account ID (גיבוי, אופציונלי)'],
  ['CLOUDFLARE_API_TOKEN', 'Cloudflare API Token (גיבוי, אופציונלי)'],
  ['GEMINI_API_KEY', 'מפתח Gemini (אופציונלי)'],
  ['YEMOT_TOKEN', 'טוקן ימות המשיח (מספר מערכת:סיסמה)'],
  ['BREVO_API_KEY', 'מפתח API של Brevo לשליחת מיילי החיבור (מומלץ)'],
  ['BREVO_SENDER', 'כתובת השולח שאושרה ב-Brevo (בדרך כלל המייל שאיתו נרשמת)'],
  ['GS_FIXED_CODES', 'קודי חיבור קבועים לגוגל (טלפון:קוד, מופרדים בפסיק)'],
  ['GS_WEBAPP', 'כתובת הסקריפט המאושר בנטפרי (מסתיימת ב-exec)'],
  ['GS_TEMPLATE', 'הקישור לקובץ גוגל המוכן לחיבור חשבונות (נוצר פעם אחת)'],
  ['GOOGLE_CLOUD_KEY', 'מפתח API של גוגל קלאוד: קולות ברורים וזיהוי דיבור מדויק (אופציונלי)'],
  ['MAIL_USER', 'ג׳ימייל לשליחת מיילי החיבור (אופציונלי)'],
  ['MAIL_APP_PASSWORD', 'סיסמת אפליקציה של הג׳ימייל (אופציונלי)'],
  ['BASE_URL', 'כתובת ציבורית של השרת (אופציונלי)'],
  ['GOOGLE_CLIENT_ID', 'Google Client ID (אופציונלי)'],
  ['GOOGLE_CLIENT_SECRET', 'Google Client Secret (אופציונלי)'],
];
const envFile = () => process.env.ENV_FILE || './.env';

function saveEnv(values) {
  const lines = fs.existsSync(envFile()) ? fs.readFileSync(envFile(), 'utf8').split('\n') : [];
  for (const [k, v] of Object.entries(values)) {
    const i = lines.findIndex((l) => l.startsWith(`${k}=`));
    if (i >= 0) lines[i] = `${k}=${v}`;
    else lines.push(`${k}=${v}`);
  }
  fs.writeFileSync(envFile(), lines.filter((l, i, a) => l !== '' || i < a.length - 1).join('\n') + '\n', { mode: 0o600 });
}

// מחבר מערכת ימות לקו: בודק את הסיסמה, שומר גיבוי של השלוחה הראשית, ומגדיר אותה לקו
async function connectYemotSystem(sys, pw, origin) {
  const token = `${sys}:${pw}`;
  const old = await getText(token, 'ivr2:ext.ini').catch(() => null);
  if (!old || /password|token|login|סיסמ/i.test(String(old.message || '')) || (old.responseStatus !== 'OK' && !/not.?exist|לא קיים/i.test(String(old.message || '')))) {
    return { error: `ימות המשיח לא אישרו את מספר המערכת והסיסמה. ${String(old?.message || '').slice(0, 120)}` };
  }
  try {
    fs.mkdirSync(cfg.dataDir, { recursive: true });
    fs.writeFileSync(`${cfg.dataDir}/ext-backup-${sys}-${Date.now()}.ini`, String(old.contents || ''), { mode: 0o600 });
  } catch { /* לא קריטי */ }
  const ini = ['type=api', "title=קו המייל והצ'אט", `api_link=${origin}/ivr?key=${cfg.key}`, 'api_url_post=yes'].join('\n');
  const up = await uploadText(token, 'ivr2:ext.ini', ini).catch((e) => ({ message: e.message }));
  if (up?.responseStatus !== 'OK') return { error: `לא הצלחתי לעדכן את השלוחה: ${String(up?.message || '').slice(0, 120)}` };
  saveEnv({ YEMOT_TOKEN: [token, ...yemotTokens().filter((t) => !t.startsWith(`${sys}:`))].join(',') });
  return { ok: true };
}

// חיבור מספר ימות נוסף ישר מהטלפון: רק לבעל הקו
async function connectLineFlow(call) {
  const kb = { min_digits: 8, max_digits: 11, sec_wait: 20, allow_empty: true, empty_val: 'X' };
  const sys = String((await call.read([T('הקישו את מספר המערכת בימות המשיח שאותה מחברים לקו, ובסיום סולמית')], 'tap', kb)) || '').replace(/\D/g, '');
  if (!/^0\d{8,10}$/.test(sys)) return speak(call, 'המספר לא תקין');
  const pw = String((await call.read([T('הקישו את הסיסמה של המערכת, ובסיום סולמית')], 'tap', { min_digits: 1, max_digits: 20, sec_wait: 30, allow_empty: true, empty_val: 'X' })) || '').replace(/\D/g, '');
  if (!pw) return;
  const ok = await call.read([T('לחבר את הקו לשלוחה הראשית של המערכת'), { type: 'digits', data: sys }, T('? ההגדרות הקודמות שלה יישמרו בגיבוי. לאישור הקישו 1, לביטול 0')], 'tap', { max_digits: 1, min_digits: 1, sec_wait: 10, digits_allowed: [0, 1], allow_empty: true, empty_val: '0' });
  if (ok !== '1') return speak(call, 'בוטל');
  const r = await waitFor(call, connectYemotSystem(sys, pw, `${call.req.protocol}://${call.req.get('host')}`));
  if (r.error) return speak(call, `החיבור נכשל. ${r.error}`);
  await speak(call, 'הקו מחובר למספר החדש. השרת מתעדכן, ותוך כמה שניות אפשר להתקשר אליו');
  if (process.env.NO_RESTART !== '1') setTimeout(() => process.exit(0), 3000);
}

function addSetupRoutes(app) {
  const guard = (req, res) => {
    const k = String(req.query.key || req.body?.key || '');
    if (!adminKeyOk(k)) {
      res.status(403).send(page('אין גישה', '<p>הקישור לא תקין.</p>'));
      return false;
    }
    return true;
  };
  // חיבור מערכת ימות לקו: מקלידים מספר מערכת וסיסמה, והשרת מגדיר את השלוחה הראשית בעצמו.
  // ההגדרות הקודמות של השלוחה נשמרות בגיבוי בשרת לפני השינוי
  app.get('/line', (req, res) => {
    if (!guard(req, res)) return;
    const sys = yemotTokens().map((t) => esc(t.split(':')[0])).join(', ') || 'אין עדיין';
    res.set('cache-control', 'no-store').send(page('חיבור מספר טלפון לקו', `<p>מערכות מחוברות: <b dir="ltr">${sys}</b></p>
<form method="post" action="/line"><input type="hidden" name="key" value="${esc(String(req.query.key))}">
<p style="text-align:right"><label>מספר המערכת בימות המשיח<br><input name="sys" inputmode="tel" required dir="ltr" style="width:100%;padding:8px;font-size:16px" placeholder="0773202844"></label></p>
<p style="text-align:right"><label>הסיסמה של המערכת<br><input name="pw" type="password" autocomplete="off" required style="width:100%;padding:8px;font-size:16px"></label></p>
<p style="text-align:right"><label><input type="checkbox" name="ok" value="1" required> לחבר את הקו לשלוחה הראשית של המערכת (ההגדרות הקודמות שלה נשמרות בגיבוי)</label></p>
<button class="btn" style="border:0;cursor:pointer">חבר את הקו</button></form>`));
  });
  app.post('/line', async (req, res) => {
    if (!guard(req, res)) return;
    const sys = String(req.body?.sys || '').replace(/\D/g, '');
    const pw = String(req.body?.pw || '').trim();
    if (!/^0\d{8,10}$/.test(sys) || !pw || /[,:\s]/.test(pw) || req.body?.ok !== '1') return res.status(400).send(page('חסרים פרטים', '<p>צריך מספר מערכת, סיסמה, ולסמן את האישור. חזרו אחורה ונסו שוב.</p>'));
    const r = await connectYemotSystem(sys, pw, `${req.protocol}://${req.get('host')}`);
    if (r.error) return res.status(400).send(page('החיבור נכשל', `<p>${esc(r.error)}</p>`));
    res.send(page('הקו מחובר!', `<p>המספר <b dir="ltr">${esc(sys)}</b> מחובר עכשיו לקו המייל והצ׳אט. אפשר להתקשר אליו. השרת מופעל מחדש, ותוך כמה שניות הכל מוכן.</p>`));
    if (process.env.NO_RESTART !== '1') setTimeout(() => process.exit(0), 800);
  });
  app.get('/setup', (req, res) => {
    if (!guard(req, res)) return;
    const rows = SETUP_FIELDS.map(([k, label]) => {
      const set = process.env[k] ? ' (כבר מוגדר, השאר ריק כדי לא לשנות)' : '';
      return `<p style="text-align:right"><label>${esc(label)}${set}<br><input name="${k}" type="password" autocomplete="off" style="width:100%;padding:8px;font-size:16px"></label></p>`;
    }).join('');
    res.send(page('הגדרת קו הטלפון', `<form method="post" action="/setup"><input type="hidden" name="key" value="${esc(String(req.query.key))}">${rows}<button class="btn" style="border:0;cursor:pointer">שמור</button></form>`));
  });
  app.post('/setup', (req, res) => {
    if (!guard(req, res)) return;
    const values = {};
    for (const [k] of SETUP_FIELDS) {
      const v = String(req.body?.[k] || '').trim();
      if (v && !/[\r\n]/.test(v)) values[k] = v;
    }
    if (Object.keys(values).length) saveEnv(values);
    res.send(page('נשמר', '<p>ההגדרות נשמרו. השרת מופעל מחדש, ותוך כמה שניות הכל מוכן.</p>'));
    if (Object.keys(values).length && process.env.NO_RESTART !== '1') setTimeout(() => process.exit(0), 800);
  });
}

function addWebRoutes(app) {
  addSetupRoutes(app);
  addKeyRoutes(app);
  addHomeRoutes(app);
  // הסקריפט בחשבון הגוגל של המשתמש נרשם כאן לבד, כשהמשתמש פותח את הקישור שלו
  app.post('/gs-register', express.json({ limit: '10kb' }), async (req, res) => {
    const { secret, url, email } = req.body || {};
    const phone = secret ? users.phoneByGsSecret(String(secret)) : '';
    if (!phone || !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(String(url))) return res.status(403).send('forbidden');
    try {
      await gscript.call(url, String(secret), 'ping');
    } catch (e) {
      // ייתכן שהסקריפט עוד לא סיים להיפרס; נשמור בכל זאת, הבדיקה תיעשה בשימוש
      console.warn('gs ping', e.message);
    }
    users.setGScript(phone, String(url), String(email || ''));
    res.send('ok');
  });
  // חיבור פשוט: הסקריפט שבעותק הקובץ מתחבר עם מספר טלפון וקוד חיבור
  app.post('/gs-link', express.json({ limit: '10kb' }), (req, res) => {
    const { phone, code, email } = req.body || {};
    const token = gscript.newSecret();
    const k = users.linkGsPull(String(phone || ''), String(code || '').replace(/\D/g, ''), token, String(email || '').slice(0, 120));
    if (!k) return res.json({ error: 'מספר הטלפון או קוד החיבור לא נכונים. את הקוד מקבלים באיזור האישי באתר או בקו' });
    res.json({ token });
  });
  app.post('/gs-poll', express.json({ limit: '2mb' }), async (req, res) => {
    const token = String(req.body?.token || '');
    const k = token ? users.phoneByGsSecret(token) : '';
    if (!k && token && users.pendingBySecret(token)) return res.json({ jobs: [] }); // ממתין לאישור בטלפון
    if (!k) return res.json({ error: 'unlinked' });
    res.json(await gscript.poll(k, req.body));
  });
  addAdminRoutes(app);
  addMyRoutes(app);
  addPoolRoutes(app);
  addVoiceRoutes(app);
  app.use((_req, res, next) => {
    res.set({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
    next();
  });
  // דף חיבור חשבון גוגל: מספר טלפון, לחיצה, אישור בגוגל. בשיחה הבאה מאשרים בהקשה שזה אתם
  const googleTries = new Map();
  app.get('/google', (req, res) => {
    res.set({ 'cache-control': 'no-store', 'x-frame-options': 'DENY' }).send(page('חיבור חשבון גוגל לקו', `<p>מכניסים את מספר הטלפון שממנו מתקשרים לקו, ומחברים את חשבון הגוגל. ככה הקו יקריא לכם את המיילים והצ׳אט.</p>
<form method="post" action="/google" style="margin-top:14px"><input name="phone" type="tel" inputmode="tel" placeholder="מספר הטלפון, למשל 0501234567" required style="width:100%;box-sizing:border-box;padding:12px;font-size:18px;border:1px solid #ccc;border-radius:8px;direction:ltr;text-align:center">
<button class="btn" style="border:0;cursor:pointer;width:100%">המשך</button></form>`));
  });
  app.post('/google', express.urlencoded({ extended: false, limit: '4kb' }), (req, res) => {
    const ip = req.ip || '';
    const tries = (googleTries.get(ip) || []).filter((t) => Date.now() - t < 3600_000);
    if (tries.length >= 15) return res.status(429).send(page('רגע', '<p>יותר מדי ניסיונות. נסו שוב בעוד שעה.</p>'));
    googleTries.set(ip, [...tries, Date.now()]);
    const raw = String(req.body?.phone || '').replace(/[\s-]/g, '');
    if (!/^(\+?972|0)?5\d{8}$|^0[2-9]\d{7,8}$|^07\d{8}$/.test(raw)) return res.status(400).send(page('המספר לא תקין', '<p>צריך מספר טלפון ישראלי, למשל 0501234567.</p><a class="btn" href="/google">חזרה</a>'));
    if (!cfg.gsWebApp) return res.status(503).send(page('עוד לא מוכן', '<p>החיבור לגוגל עוד לא הוגדר בקו.</p>'));
    const k = users.normPhone(raw);
    const code = users.webLinkCode(k);
    const link = `${cfg.gsWebApp}?phone=${encodeURIComponent(k)}&code=${encodeURIComponent(code)}&hl=iw`;
    res.set({ 'cache-control': 'no-store', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' }).send(page('כמעט סיימנו', `<p>לוחצים על הכפתור, בוחרים את חשבון הגוגל ומאשרים.</p>
<a class="btn" href="${esc(link)}" rel="noreferrer">חבר את חשבון הגוגל</a>
<div style="font-size:15px;color:#444;margin-top:18px;text-align:right;line-height:1.7;background:#f7f9fc;border-radius:10px;padding:12px 14px">
<b>אם גוגל מציגה מסך אזהרה</b> (לפעמים באנגלית), זה תקין. לוחצים לפי הסדר:<br>
1. <b>מתקדם</b> <span dir="ltr" style="color:#777">(Advanced)</span><br>
2. <b>מעבר אל העוזר החכם בטלפון</b> <span dir="ltr" style="color:#777">(Go to ...)</span><br>
3. <b>המשך</b> או <b>אישור</b> <span dir="ltr" style="color:#777">(Continue / Allow)</span></div>
<p style="font-size:15px;color:#555">בפעם הבאה שתתקשרו לקו מהמספר <span dir="ltr">${esc(raw)}</span>, הקו ישאל פעם אחת אם זה אתם. מקישים 1, וזהו. ככה אף אחד אחר לא יכול לחבר חשבון למספר שלכם.</p>`));
  });
  app.get('/connect', (req, res) => {
    const r = users.consumeLoginToken(String(req.query.t || ''));
    if (!r) {
      return res.status(400).send(page('הקישור לא תקף', '<p>הקישור פג תוקף או שכבר נעשה בו שימוש. אפשר לחזור לטלפון ולבקש קישור חדש.</p>'));
    }
    users.setEmailVerified(r.phone, r.email);
    const sid = users.createSession(r.phone);
    const g = gmail.googleEnabled()
      ? `<p>עוד צעד אחד: לאשר לקו הטלפון לקרוא ולענות להודעות בג׳ימייל שלך.</p><a class="btn" href="/auth/google?s=${encodeURIComponent(sid)}">חבר את הג׳ימייל</a><hr>`
      : '';
    const f = `<p>אפשר גם לחבר בסיסמת אפליקציה של ג׳ימייל (שש עשרה אותיות, נוצרת בהגדרות החשבון של גוגל תחת "סיסמאות אפליקציה").</p>
<form method="post" action="/connect/app"><input type="hidden" name="s" value="${esc(sid)}">
<input name="email" type="email" value="${esc(r.email)}" dir="ltr" placeholder="Gmail" required>
<input name="pass" type="password" dir="ltr" placeholder="סיסמת אפליקציה" autocomplete="off" required>
<button class="btn" type="submit">חבר</button></form>`;
    res.send(page('הטלפון חובר', `<p>הטלפון שלך חובר לכתובת ${esc(r.email)}.</p>${g}${f}`));
  });
  app.post('/connect/app', async (req, res) => {
    const sess = users.getSession(String(req.body.s || ''));
    const email = String(req.body.email || '').trim().toLowerCase();
    const pass = String(req.body.pass || '').replace(/\s/g, '').toLowerCase();
    if (!sess) return res.status(400).send(page('הפעולה לא תקפה', '<p>חזור לקישור שבמייל.</p>'));
    if (!/^[^\s@]+@(gmail|googlemail)\.com$/.test(email) || !/^[a-z]{16}$/.test(pass)) {
      return res.status(400).send(page('פרטים לא תקינים', '<p>צריך כתובת ג׳ימייל וסיסמת אפליקציה בת שש עשרה אותיות. חזור אחורה ונסה שוב.</p>'));
    }
    if (!(await mail.verifyAccount(email, pass))) return res.status(400).send(page('ההתחברות נכשלה', '<p>ג׳ימייל לא קיבל את הפרטים. בדוק ונסה שוב.</p>'));
    users.setAppPassword(sess.phone, email, pass);
    users.dropSession(String(req.body.s));
    res.send(page('הג׳ימייל חובר', '<p>הכל מוכן. אפשר לחזור לטלפון ולהקיש 3 כדי לשמוע את המייל.</p>'));
  });
  app.get('/auth/google', (req, res) => {
    const s = String(req.query.s || '');
    if (!users.getSession(s) || !gmail.googleEnabled()) return res.status(400).send(page('הפעולה לא תקפה', '<p>חזור לקישור שבמייל.</p>'));
    res.redirect(gmail.authUrl(s));
  });
  app.get('/auth/google/callback', async (req, res) => {
    const s = String(req.query.state || '');
    const sess = users.getSession(s);
    if (!sess || !req.query.code) return res.status(400).send(page('החיבור נכשל', '<p>נסה שוב דרך הקישור שבמייל.</p>'));
    try {
      const g = await gmail.exchangeCode(String(req.query.code));
      users.setGoogle(sess.phone, g);
      users.dropSession(s);
      res.send(page('הג׳ימייל חובר', `<p>הכל מוכן. אפשר לחזור לטלפון, ללחוץ 2 ולשמוע את המייל של ${esc(g.email)}.</p>`));
    } catch (e) {
      console.error('google callback', e.message);
      res.status(500).send(page('החיבור נכשל', '<p>משהו השתבש בחיבור מול גוגל. נסה שוב.</p>'));
    }
  });
}

// ---------- השרת ----------
export function createApp() {
  gscript.setSnapshotHook(alerts.onSnapshot);
  const app = express();
  app.use(express.urlencoded({ extended: true }));
  const router = YemotRouter({
    printLog: cfg.debug,
    timeout: '15m',
    defaults: { removeInvalidChars: true },
    uncaughtErrorHandler: (error, call) => {
      console.error('שגיאה לא מטופלת:', error);
      return call.id_list_message([T('אירעה תקלה, נסה שוב מאוחר יותר'), { type: 'go_to_folder', data: 'hangup' }]);
    },
  });
  router.get('/', handler);
  router.post('/', handler);
  app.use('/ivr', router);
  addWebRoutes(app);
  app.get('/health', (_req, res) => res.send('ok'));
  return app;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!cfg.key) console.warn('אזהרה: IVR_KEY לא מוגדר, השרת פתוח לכל מי שמכיר את הכתובת');
  if (cfg.aiProvider === 'gemini' && !cfg.geminiKey && !cfg.mock) console.warn('אזהרה: חסר GEMINI_API_KEY');
  console.log(`מנוע AI: ${cfg.aiProvider}`);
  // שגיאה בשיחה אחת (למשל ניתוק באמצע בקשה) לא מפילה את השרת ואת שאר השיחות
  process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e?.stack || e));
  process.on('uncaughtException', (e) => console.error('uncaughtException:', e?.stack || e));
  const app = createApp();
  app.listen(cfg.port, () => console.log(`IVR server on :${cfg.port}`));
  // פורט נוסף (למשל 6080) לכניסה מהדפדפן כשחומת האש של השרת סוגרת את 3000
  if (process.env.EXTRA_PORT) app.listen(Number(process.env.EXTRA_PORT), () => console.log(`גם על :${process.env.EXTRA_PORT}`));
  // כתובת זמנית ישנה (trycloudflare) או localhost לא עובדות בקישורים במייל: עוברים לכתובת ה-IP הציבורית של השרת
  if (process.env.EXTRA_PORT && /trycloudflare|localhost/.test(cfg.baseUrl)) {
    fetch('https://api.ipify.org', { signal: AbortSignal.timeout(8000) }).then((r) => r.text()).then((ip) => {
      if (/^\d+\.\d+\.\d+\.\d+$/.test(ip.trim())) {
        cfg.baseUrl = `http://${ip.trim()}:${process.env.EXTRA_PORT}`;
        console.log('כתובת לקישורים:', cfg.baseUrl);
      }
    }).catch(() => {});
  }
  llmWarm();
  setInterval(llmWarm, 4 * 60 * 1000).unref();
}
