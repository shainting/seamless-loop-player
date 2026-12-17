import fs from 'node:fs';
import path from 'node:path';
import { MPEGDecoder } from 'mpg123-decoder';
import { analyzeAudioLoops } from '../src/audio/loopAnalyzer.ts';

const filePath = path.resolve('67_未来へ。.mp3');
const raw = fs.readFileSync(filePath);

const decoder = new MPEGDecoder();
await decoder.ready;
const { channelData, sampleRate } = decoder.decode(raw);
decoder.free();

const result = analyzeAudioLoops(channelData, sampleRate);

console.log(`分析完成，耗時: ${result.elapsedMs} ms`);
console.log(`取樣率: ${result.sampleRate} Hz | 聲道: ${result.channels} | 總時長: ${result.durationSec.toFixed(3)}s (${result.totalSamples} samples)`);
console.log(`推測 Fade-out 起點: ${result.fadeOutStartSec !== null ? result.fadeOutStartSec.toFixed(2) + 's' : '無明顯漸弱'} | 最後有聲處: ${result.lastAudibleSec.toFixed(2)}s`);
console.log(`\n共找到 ${result.candidates.length} 組候選循環區間：`);
for (const [i, c] of result.candidates.entries()) {
  console.log(
    `#${i + 1} [${c.confidenceScore}分] ${c.label}\n` +
      `    LoopStart: ${c.loopStartSec.toFixed(4)}s (${c.loopStartSample} samples) | Intro結束參考: ~${c.introEndSec.toFixed(2)}s\n` +
      `    LoopEnd  : ${c.loopEndSec.toFixed(4)}s (${c.loopEndSample} samples) | 循環長度: ${c.loopDurationSec.toFixed(4)}s (${c.loopLengthSamples} samples)\n` +
      `    波形相關 r=${c.waveformCorrelation} | 頻譜相似=${c.spectralSimilarity} | 音量比=${c.gainRatio} | 建議 Crossfade=${c.suggestedCrossfadeMs}ms`,
  );
}
