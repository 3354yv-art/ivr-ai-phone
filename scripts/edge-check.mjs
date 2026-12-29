// בדיקה קצרה שהקול החינמי עובד מהשרת: מסנתז משפט ומדפיס את גודל הקובץ
import { synth, EDGE_VOICE } from '../src/voice.js';
try {
  const t = Date.now();
  const b = await synth('שלום, יש לך שני מיילים חדשים', EDGE_VOICE, 1.15);
  console.log(`EDGE=ok bytes=${b.length} ms=${Date.now() - t}`);
} catch (e) {
  console.log(`EDGE=fail ${e.message}`);
}
process.exit(0);
