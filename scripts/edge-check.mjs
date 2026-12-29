// בדיקה קצרה שהקול החינמי עובד מהשרת, בכמה וריאציות
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
async function tryOne(voice, rate, fmt) {
  const t0 = Date.now();
  try {
    const tts = new MsEdgeTTS();
    await tts.setMetadata(voice, fmt);
    const { audioStream } = tts.toStream('שלום, יש לך שני מיילים חדשים', rate ? { rate } : undefined);
    const parts = [];
    await new Promise((res, rej) => { audioStream.on('data', (c) => parts.push(c)); audioStream.on('end', res); audioStream.on('close', res); audioStream.on('error', rej); setTimeout(() => rej(new Error('timeout')), 12000); });
    const n = Buffer.concat(parts).length;
    console.log(`EDGE ${voice} ${rate || '-'} ${fmt} bytes=${n} ms=${Date.now() - t0}`);
  } catch (e) {
    console.log(`EDGE ${voice} ${rate || '-'} ${fmt} fail ${String(e.message).slice(0, 120)}`);
  }
}
await tryOne('he-IL-AvriNeural', '', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
await tryOne('he-IL-AvriNeural', 1.15, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
await tryOne('he-IL-AvriNeural', '15%', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
await tryOne('he-IL-AvriNeural', 'fast', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
await tryOne('he-IL-AvriNeural', '+15%', OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
process.exit(0);
