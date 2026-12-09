// יכולות מיידיות בלי AI: מחשבון, זמני היום, פרשה ודף יומי, מטבעות
const NUM = { אפס: 0, אחד: 1, אחת: 1, שניים: 2, שתיים: 2, שני: 2, שתי: 2, שלוש: 3, שלושה: 3, ארבע: 4, ארבעה: 4, חמש: 5, חמישה: 5, שש: 6, שישה: 6, שבע: 7, שבעה: 7, שמונה: 8, תשע: 9, תשעה: 9, עשר: 10, עשרה: 10, עשרים: 20, שלושים: 30, ארבעים: 40, חמישים: 50, שישים: 60, שבעים: 70, שמונים: 80, תשעים: 90, מאה: 100, מאתיים: 200, אלף: 1000 };
const toNum = (s) => {
  const t = String(s).replace(/,/g, '').replace(/^ו/, '').trim();
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return NUM[t] ?? NaN;
};
const say = (n) => (Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000));

export function calc(q) {
  let t = String(q).replace(/[?!,]/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(תחשב לי|תחשב|חשב|כמה זה|כמה יוצא|כמה הוא|כמה)\s+/, '');
  let m = t.match(/^(-?[\d.]+|\S+) (אחוז|%) מ-? ?(?:ה)?(-?[\d.]+|\S+)$/);
  if (m) {
    const a = toNum(m[1]), b = toNum(m[3]);
    if (!isNaN(a) && !isNaN(b)) return `${say(a)} אחוז מ${say(b)} זה ${say((a * b) / 100)}`;
  }
  m = t.match(/^(-?[\d.]+|\S+) (ועוד|פלוס|\+|ועוד|ועוד|פחות|מינוס|-|כפול|על|x|\*|חלקי|לחלק ל|\/|ב) ?(-?[\d.]+|\S+)$/);
  if (!m) {
    m = t.match(/^(-?[\d.]+) ?([+\-*x/]) ?(-?[\d.]+)$/);
    if (!m) return null;
  }
  const a = toNum(m[1]), b = toNum(m[3]);
  if (isNaN(a) || isNaN(b)) return null;
  const op = m[2];
  let r, w;
  if (/ועוד|פלוס|\+/.test(op)) [r, w] = [a + b, 'ועוד'];
  else if (/פחות|מינוס|^-$/.test(op)) [r, w] = [a - b, 'פחות'];
  else if (/חלקי|לחלק|\//.test(op)) {
    if (b === 0) return 'אי אפשר לחלק באפס';
    [r, w] = [a / b, 'חלקי'];
  } else [r, w] = [a * b, 'כפול'];
  return `${say(a)} ${w} ${say(b)} זה ${say(r)}`;
}

const hm = (d) => new Date(d).toLocaleTimeString('he-IL', { timeZone: 'Asia/Jerusalem', hour: 'numeric', minute: '2-digit', hour12: false });
const ZM = [
  [/עלות השחר|עלות/, 'alotHaShachar', 'עלות השחר'],
  [/משיכיר|טלית ותפילין/, 'misheyakir', 'זמן טלית ותפילין'],
  [/הנץ|זריחה/, 'sunrise', 'הנץ החמה'],
  [/קריאת שמע|קר.?ש/, 'sofZmanShma', 'סוף זמן קריאת שמע לפי הגר״א'],
  [/זמן תפילה|סוף זמן תפילה/, 'sofZmanTfilla', 'סוף זמן תפילה'],
  [/חצות/, 'chatzot', 'חצות היום'],
  [/מנחה גדולה/, 'minchaGedola', 'מנחה גדולה'],
  [/שקיעה|שקיעת/, 'sunset', 'השקיעה'],
  [/צאת הכוכבים|צאת|כוכבים/, 'tzeit85deg', 'צאת הכוכבים'],
];
export async function zmanim(q) {
  const hit = ZM.find(([re]) => re.test(q));
  if (!hit) return null;
  const r = await fetch('https://www.hebcal.com/zmanim?cfg=json&latitude=31.6967&longitude=35.1197&tzid=Asia/Jerusalem', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const t = (await r.json()).times || {};
  if (!t[hit[1]]) return null;
  return `${hit[2]} היום בביתר עילית בשעה ${hm(t[hit[1]])}`;
}
export const isZmanimQ = (q) => /^(מתי|באיזו שעה|מה השעה של|מה זמן)\s/.test(q) && ZM.some(([re]) => re.test(q)) && !/שבת/.test(q);

export async function dafYomi() {
  const d = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
  const r = await fetch(`https://www.hebcal.com/hebcal?v=1&cfg=json&F=on&lg=he&start=${d}&end=${d}`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const it = ((await r.json()).items || []).find((i) => i.category === 'dafyomi');
  return it ? `הדף היומי היום: ${it.hebrew || it.title}` : null;
}
export async function parsha() {
  const r = await fetch('https://www.hebcal.com/shabbat?cfg=json&latitude=31.6967&longitude=35.1197&tzid=Asia/Jerusalem&b=40&M=on&lg=he', { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const p = ((await r.json()).items || []).find((i) => i.category === 'parashat');
  return p ? `פרשת השבוע: ${p.hebrew || p.title}` : null;
}

const CUR = { דולר: 'USD', דולרים: 'USD', אירו: 'EUR', יורו: 'EUR', פאונד: 'GBP', לירה: 'GBP', ליש: 'GBP', שקל: 'ILS', שקלים: 'ILS' };
export async function currency(q) {
  const m = String(q).match(/^(?:כמה (?:שווה|שווים|זה)|מה השער של|שער)\s*(\d+)?\s*(דולר|דולרים|אירו|יורו|פאונד|לירה שטרלינג)(?: בשקלים| בשקל)?$/);
  if (!m) return null;
  const c = CUR[m[2].split(' ')[0]];
  const n = Number(m[1] || 1);
  const r = await fetch(`https://open.er-api.com/v6/latest/${c}`, { signal: AbortSignal.timeout(4000) });
  if (!r.ok) return null;
  const rate = (await r.json()).rates?.ILS;
  return rate ? `${n} ${m[2]} שווים בערך ${say(Math.round(n * rate * 100) / 100)} שקלים` : null;
}
