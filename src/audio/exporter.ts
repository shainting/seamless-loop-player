/**
 * 無縫循環音檔匯出器：
 * 1. 標準遊戲無縫母帶 WAV：裁切尾端 Fade-out，並寫入業界標準 RIFF `smpl` Sampler Loop Chunk
 *    與 `LIST/INFO` 標籤（兼容 Unity、Godot、Unreal、vgmstream、foobar2000、DAW）。
 * 2. 自訂循環聆聽版 WAV：依指定循環次數（例如 2 輪 / 3 輪 / 5 輪）串接 Intro + N × Loop Body，
 *    並可於結尾加上平滑淡出（Fade-out）。
 * 3. 生成 Vorbis Comment（OGG / FLAC）與 FFmpeg 指令文字，方便使用者轉成壓縮 OGG 檔案。
 */

export interface SeamlessWavExportOptions {
  /** 是否保留微交叉淡化預混於 loopEnd 前方 */
  crossfadeMs: number;
  /** 曲名（寫入 INFO/INAM） */
  title: string;
}

export interface ExtendedLoopWavOptions {
  /** Loop Body 要重複幾次（例如 2 表示 Intro + Loop Body 播 2 遍） */
  repeatCount: number;
  /** 結尾額外多播幾秒並漸弱（0 表示不漸弱直接收在 LoopEnd） */
  fadeOutSec: number;
  crossfadeMs: number;
  title: string;
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i) & 0xff);
  }
}

function clampInt16(sample: number): number {
  const s = Math.max(-1, Math.min(1, sample));
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
}

/** 建立含標準 `smpl` Loop Chunk 與 `LIST/INFO` metadata 的 16-bit PCM WAV Blob */
export function exportSeamlessLoopWav(
  buffer: AudioBuffer,
  loopStartSample: number,
  loopEndSample: number,
  options: SeamlessWavExportOptions,
): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const safeStart = Math.max(0, Math.min(buffer.length - 2, Math.round(loopStartSample)));
  const safeEnd = Math.max(safeStart + 1, Math.min(buffer.length, Math.round(loopEndSample)));
  const outSamples = safeEnd; // 裁掉 loopEnd 之後的 Fade-out
  const loopLen = safeEnd - safeStart;

  const fadeSamples = Math.min(
    safeStart,
    Math.round((Math.max(0, options.crossfadeMs) / 1000) * sampleRate),
  );

  // 準備 LIST/INFO 內容（附帶標準 LOOPSTART / LOOPLENGTH 註記）
  const commentStr = `LOOPSTART=${safeStart} LOOPLENGTH=${loopLen} LOOPEND=${safeEnd}\0`;
  const titleStr = `${options.title.replace(/[^\x20-\x7e]/g, '_') || 'BGM_Loop'}\0`;
  const padEven = (n: number) => (n % 2 === 0 ? n : n + 1);
  const icmtSize = padEven(commentStr.length);
  const inamSize = padEven(titleStr.length);
  const listDataSize = 4 + (8 + inamSize) + (8 + icmtSize); // 'INFO' + INAM + ICMT

  // smpl chunk: 36 bytes header + 24 bytes (1 sample loop) = 60 bytes data
  const smplDataSize = 60;
  const dataByteSize = outSamples * numChannels * 2;

  const totalByteLength =
    12 + // RIFF header
    24 + // fmt chunk
    (8 + dataByteSize) + // data chunk
    (8 + smplDataSize) + // smpl chunk
    (8 + listDataSize); // LIST chunk

  const arrayBuffer = new ArrayBuffer(totalByteLength);
  const view = new DataView(arrayBuffer);
  let pos = 0;

  // RIFF Header
  writeAscii(view, pos, 'RIFF'); pos += 4;
  view.setUint32(pos, totalByteLength - 8, true); pos += 4;
  writeAscii(view, pos, 'WAVE'); pos += 4;

  // fmt Chunk
  writeAscii(view, pos, 'fmt '); pos += 4;
  view.setUint32(pos, 16, true); pos += 4;
  view.setUint16(pos, 1, true); pos += 2; // PCM
  view.setUint16(pos, numChannels, true); pos += 2;
  view.setUint32(pos, sampleRate, true); pos += 4;
  view.setUint32(pos, sampleRate * numChannels * 2, true); pos += 4;
  view.setUint16(pos, numChannels * 2, true); pos += 2;
  view.setUint16(pos, 16, true); pos += 2;

  // data Chunk
  writeAscii(view, pos, 'data'); pos += 4;
  view.setUint32(pos, dataByteSize, true); pos += 4;

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  const fadeStartOut = outSamples - fadeSamples;
  const fadeStartIn = safeStart - fadeSamples;

  for (let i = 0; i < outSamples; i++) {
    const inFade = fadeSamples > 0 && i >= fadeStartOut;
    const t = inFade ? (i - fadeStartOut) / fadeSamples : 0;
    const gainOut = inFade ? Math.cos(t * Math.PI * 0.5) : 1;
    const gainIn = inFade ? Math.sin(t * Math.PI * 0.5) : 0;

    for (let c = 0; c < numChannels; c++) {
      let s = channels[c][i];
      if (inFade) {
        s = s * gainOut + channels[c][fadeStartIn + (i - fadeStartOut)] * gainIn;
      }
      view.setInt16(pos, clampInt16(s), true);
      pos += 2;
    }
  }

  // smpl Chunk（標準 Sampler Loop Metadata）
  writeAscii(view, pos, 'smpl'); pos += 4;
  view.setUint32(pos, smplDataSize, true); pos += 4;
  view.setUint32(pos, 0, true); pos += 4; // Manufacturer
  view.setUint32(pos, 0, true); pos += 4; // Product
  view.setUint32(pos, Math.round(1_000_000_000 / sampleRate), true); pos += 4; // Sample Period (ns)
  view.setUint32(pos, 60, true); pos += 4; // MIDI Unity Note (C4)
  view.setUint32(pos, 0, true); pos += 4; // MIDI Pitch Fraction
  view.setUint32(pos, 0, true); pos += 4; // SMPTE Format
  view.setUint32(pos, 0, true); pos += 4; // SMPTE Offset
  view.setUint32(pos, 1, true); pos += 4; // Num Sample Loops = 1
  view.setUint32(pos, 0, true); pos += 4; // Sampler Data
  // Sample Loop Record (24 bytes)
  view.setUint32(pos, 0, true); pos += 4; // Cue Point ID
  view.setUint32(pos, 0, true); pos += 4; // Type: 0 = Forward Loop
  view.setUint32(pos, safeStart, true); pos += 4; // Start Sample
  view.setUint32(pos, safeEnd - 1, true); pos += 4; // End Sample (inclusive)
  view.setUint32(pos, 0, true); pos += 4; // Fraction
  view.setUint32(pos, 0, true); pos += 4; // Play Count (0 = infinite)

  // LIST/INFO Chunk
  writeAscii(view, pos, 'LIST'); pos += 4;
  view.setUint32(pos, listDataSize, true); pos += 4;
  writeAscii(view, pos, 'INFO'); pos += 4;

  writeAscii(view, pos, 'INAM'); pos += 4;
  view.setUint32(pos, titleStr.length, true); pos += 4;
  writeAscii(view, pos, titleStr); pos += inamSize;

  writeAscii(view, pos, 'ICMT'); pos += 4;
  view.setUint32(pos, commentStr.length, true); pos += 4;
  writeAscii(view, pos, commentStr);

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

/** 匯出「Intro + Loop Body × N 次 (+ 可選平滑淡出)」的延長聆聽版 WAV */
export function exportExtendedLoopWav(
  buffer: AudioBuffer,
  loopStartSample: number,
  loopEndSample: number,
  options: ExtendedLoopWavOptions,
): Blob {
  const numChannels = buffer.numberOfChannels;
  const sampleRate = buffer.sampleRate;
  const safeStart = Math.max(0, Math.min(buffer.length - 2, Math.round(loopStartSample)));
  const safeEnd = Math.max(safeStart + 1, Math.min(buffer.length, Math.round(loopEndSample)));
  const loopLen = safeEnd - safeStart;
  const repeats = Math.max(1, Math.min(10, Math.round(options.repeatCount)));
  const tailFadeSamples = Math.min(
    loopLen,
    Math.round(Math.max(0, options.fadeOutSec) * sampleRate),
  );
  const crossfadeSamples = Math.min(
    safeStart,
    Math.round((Math.max(0, options.crossfadeMs) / 1000) * sampleRate),
  );

  // 總長度 = Intro (0..safeStart) + repeats * loopLen + tailFadeSamples
  const totalOutSamples = safeStart + repeats * loopLen + tailFadeSamples;
  const dataByteSize = totalOutSamples * numChannels * 2;
  const totalByteLength = 44 + dataByteSize;

  const arrayBuffer = new ArrayBuffer(totalByteLength);
  const view = new DataView(arrayBuffer);
  let pos = 0;

  writeAscii(view, pos, 'RIFF'); pos += 4;
  view.setUint32(pos, totalByteLength - 8, true); pos += 4;
  writeAscii(view, pos, 'WAVE'); pos += 4;
  writeAscii(view, pos, 'fmt '); pos += 4;
  view.setUint32(pos, 16, true); pos += 4;
  view.setUint16(pos, 1, true); pos += 2;
  view.setUint16(pos, numChannels, true); pos += 2;
  view.setUint32(pos, sampleRate, true); pos += 4;
  view.setUint32(pos, sampleRate * numChannels * 2, true); pos += 4;
  view.setUint16(pos, numChannels * 2, true); pos += 2;
  view.setUint16(pos, 16, true); pos += 2;
  writeAscii(view, pos, 'data'); pos += 4;
  view.setUint32(pos, dataByteSize, true); pos += 4;

  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  const writeSample = (idx: number, gain = 1) => {
    for (let c = 0; c < numChannels; c++) {
      view.setInt16(pos, clampInt16(channels[c][idx] * gain), true);
      pos += 2;
    }
  };

  // 1. Intro (0 .. safeStart)
  for (let i = 0; i < safeStart; i++) {
    writeSample(i);
  }

  // 2. Loop Body × repeats
  for (let r = 0; r < repeats; r++) {
    const isLast = r === repeats - 1 && tailFadeSamples === 0;
    for (let i = 0; i < loopLen; i++) {
      const srcIdx = safeStart + i;
      const inSeamFade = !isLast && crossfadeSamples > 0 && i >= loopLen - crossfadeSamples;
      if (inSeamFade) {
        const k = i - (loopLen - crossfadeSamples);
        const t = k / crossfadeSamples;
        const gOut = Math.cos(t * Math.PI * 0.5);
        const gIn = Math.sin(t * Math.PI * 0.5);
        const altIdx = safeStart - crossfadeSamples + k;
        for (let c = 0; c < numChannels; c++) {
          const val = channels[c][srcIdx] * gOut + channels[c][altIdx] * gIn;
          view.setInt16(pos, clampInt16(val), true);
          pos += 2;
        }
      } else {
        writeSample(srcIdx);
      }
    }
  }

  // 3. 尾端額外平滑淡出（取 LoopStart 開頭接續並套用餘弦淡出）
  for (let i = 0; i < tailFadeSamples; i++) {
    const srcIdx = safeStart + (i % loopLen);
    const t = i / tailFadeSamples;
    const gain = Math.cos(t * Math.PI * 0.5);
    writeSample(srcIdx, gain);
  }

  return new Blob([arrayBuffer], { type: 'audio/wav' });
}

/** 產生 OGG Vorbis / RPG Maker / vgmstream 用的標準 LOOPSTART / LOOPLENGTH 標籤與 FFmpeg 轉檔指令 */
export function buildOggTagSnippet(
  fileName: string,
  loopStartSample: number,
  loopEndSample: number,
  sampleRate: number,
): string {
  const baseName = fileName.replace(/\.[^.]+$/, '');
  const loopLen = loopEndSample - loopStartSample;
  const endSec = (loopEndSample / sampleRate).toFixed(6);
  return [
    `# 標準 Vorbis Comments（適用於 OGG / FLAC / RPG Maker / vgmstream）`,
    `LOOPSTART=${loopStartSample}`,
    `LOOPLENGTH=${loopLen}`,
    `LOOPEND=${loopEndSample}`,
    ``,
    `# 若本機有安裝 FFmpeg，可直接執行以下指令將下載的無縫 WAV 轉成帶 Loop 標籤的 OGG：`,
    `ffmpeg -i "${baseName}_seamless.wav" -c:a libvorbis -q:a 7 -metadata LOOPSTART=${loopStartSample} -metadata LOOPLENGTH=${loopLen} "${baseName}_loop.ogg"`,
    ``,
    `# 或直接從原始檔案裁切並寫入標籤（精準至 ${endSec}s）：`,
    `ffmpeg -i "${fileName}" -to ${endSec} -c:a libvorbis -q:a 7 -metadata LOOPSTART=${loopStartSample} -metadata LOOPLENGTH=${loopLen} "${baseName}_loop.ogg"`,
  ].join('\n');
}

export function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
