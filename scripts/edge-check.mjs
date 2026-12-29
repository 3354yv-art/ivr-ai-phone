// בדיקה קצרה שהקול החינמי עובד מהשרת: סינתוז, האצה והמרה לקובץ טלפון
import { synth, EDGE_VOICE } from '../src/voice.js';
for (const rate of [1.15, 1]) {
  const t = Date.now();
  try {
    const r = await synth('שלום, יש לך שני מיילים חדשים. מייל ראשון מדוד כהן, בנושא פגישה מחר', EDGE_VOICE, rate);
    console.log(`EDGE rate=${rate} ${r.wav ? `wav=${r.wav.length}` : `mp3=${r.mp3.length}`} ms=${Date.now() - t}`);
  } catch (e) {
    console.log(`EDGE rate=${rate} fail ${e.message}`);
  }
}
process.exit(0);
