// בדיקה של הקול החינמי מהשרת: כמה משפטים, כמה פעמים
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { clean } from '../src/tts.js';
import { synth, EDGE_VOICE } from '../src/voice.js';
async function raw(text) {
  const t0 = Date.now();
  const tts = new MsEdgeTTS();
  await tts.setMetadata('he-IL-AvriNeural', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
  const { audioStream } = tts.toStream(text);
  const parts = [];
  try {
    await new Promise((res, rej) => { audioStream.on('data', (c) => parts.push(c)); audioStream.on('end', res); audioStream.on('error', rej); setTimeout(() => rej(new Error('timeout')), 12000); });
    return `ok bytes=${Buffer.concat(parts).length} ms=${Date.now() - t0}`;
  } catch (e) {
    return `fail after bytes=${Buffer.concat(parts).length} ms=${Date.now() - t0} ${String(e.message).slice(0, 60)}`;
  }
}
const texts = ['שלום, יש לך שני מיילים חדשים. מייל ראשון מדוד כהן, בנושא פגישה מחר', 'מייל, 1. צ׳אט, 2. הגדרות, 6', 'מייל, 1. צאט, 2. הגדרות, 6'].map(clean);
for (const t of texts) console.log(`EDGE [${t}] ${await raw(t)}`);
for (const r of [1.15]) { const t0 = Date.now(); try { const x = await synth(clean('שלום, יש לך שני מיילים חדשים. מייל ראשון מדוד'), EDGE_VOICE, r); console.log(`EDGE synth ${x.wav ? 'wav=' + x.wav.length : 'mp3=' + x.mp3.length} ms=${Date.now() - t0}`); } catch (e) { console.log('EDGE synth fail ' + e.message); } }
let ff = 'no';
try { const { execSync } = await import('child_process'); ff = execSync('ffmpeg -version').toString().split('\n')[0]; } catch {}
console.log(`EDGE ffmpeg: ${ff}`);
process.exit(0);
