import type { LoopAnalysisResult, LoopCandidate } from '../types/audio';

export interface AnalyzeProgress {
  progress: number; // 0 ~ 100
  stage: string;
}

export interface AnalyzeOptions {
  /** 最短允許的循環長度（秒），預設 10 秒 */
  minLoopSec?: number;
  /** 最多回傳幾個候選循環點，預設 6 個 */
  maxCandidates?: number;
  /** 進度回呼 */
  onProgress?: (p: AnalyzeProgress) => void;
}

/** 預計算位元反轉與旋轉因子的 Radix-2 FFT */
class FastFFT {
  readonly size: number;
  private readonly bitRev: Uint32Array;
  private readonly cosTable: Float32Array;
  private readonly sinTable: Float32Array;

  constructor(size: number) {
    this.size = size;
    this.bitRev = new Uint32Array(size);
    const bits = Math.round(Math.log2(size));
    for (let i = 0; i < size; i++) {
      let x = i;
      let y = 0;
      for (let b = 0; b < bits; b++) {
        y = (y << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = y;
    }
    this.cosTable = new Float32Array(size >> 1);
    this.sinTable = new Float32Array(size >> 1);
    for (let i = 0; i < size >> 1; i++) {
      const ang = (-2 * Math.PI * i) / size;
      this.cosTable[i] = Math.cos(ang);
      this.sinTable[i] = Math.sin(ang);
    }
  }

  transform(re: Float32Array, im: Float32Array): void {
    const n = this.size;
    const bitRev = this.bitRev;
    for (let i = 0; i < n; i++) {
      const j = bitRev[i];
      if (i < j) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }
    const cosTable = this.cosTable;
    const sinTable = this.sinTable;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let j = 0; j < half; j++) {
          const twIdx = j * step;
          const wRe = cosTable[twIdx];
          const wIm = sinTable[twIdx];
          const idx1 = i + j;
          const idx2 = idx1 + half;
          const vRe = re[idx2] * wRe - im[idx2] * wIm;
          const vIm = re[idx2] * wIm + im[idx2] * wRe;
          re[idx2] = re[idx1] - vRe;
          im[idx2] = im[idx1] - vIm;
          re[idx1] += vRe;
          im[idx1] += vIm;
        }
      }
    }
  }
}

interface CoarseLagPeak {
  lagFrames: number;
  lagSec: number;
  runScore: number;
  meanSim: number;
  runStartFrame: number;
  runEndFrame: number;
  runStartSec: number;
  runEndSec: number;
  runDurSec: number;
}

/**
 * 兩階段自動 Loop Body 偵測引擎：
 * 1. Z-Score 正規化對數頻帶特徵 + 自相似對角線掃描（抗音量變化與 Fade-out）
 * 2. 雙聲道原始 PCM Sample 級互相關對齊 + 避開殘響差異區與尾端漸弱區的最佳接縫挑選
 */
export function analyzeAudioLoops(
  channelData: Float32Array[],
  sampleRate: number,
  options: AnalyzeOptions = {},
): LoopAnalysisResult {
  const t0 = performance.now();
  const minLoopSec = options.minLoopSec ?? 10;
  const maxCandidates = options.maxCandidates ?? 6;
  const emit = options.onProgress;

  const channels = channelData.length;
  const totalSamples = channelData[0]?.length ?? 0;
  const durationSec = totalSamples / sampleRate;

  if (totalSamples < sampleRate * 5) {
    return {
      sampleRate,
      totalSamples,
      durationSec,
      channels,
      fadeOutStartSec: null,
      lastAudibleSec: durationSec,
      candidates: [],
      elapsedMs: performance.now() - t0,
    };
  }

  emit?.({ progress: 5, stage: '混音並計算頻譜特徵...' });

  const ch0 = channelData[0];
  const ch1 = channelData[1] ?? channelData[0];
  const mono = new Float32Array(totalSamples);
  if (channels >= 2) {
    for (let i = 0; i < totalSamples; i++) {
      mono[i] = 0.5 * (ch0[i] + ch1[i]);
    }
  } else {
    mono.set(ch0);
  }

  // ---- 階段一：提取 36 維對數頻帶特徵（50ms 解析度）----
  const fftSize = 4096;
  const hopSec = 0.05;
  const hopSize = Math.max(256, Math.round(sampleRate * hopSec));
  const numFrames = Math.floor((totalSamples - fftSize) / hopSize);
  const numBands = 36;
  const minFreq = 65;
  const maxFreq = Math.min(6000, sampleRate * 0.45);

  const bandEdges = new Int32Array(numBands + 1);
  for (let b = 0; b <= numBands; b++) {
    const f = minFreq * Math.pow(maxFreq / minFreq, b / numBands);
    bandEdges[b] = Math.round((f * fftSize) / sampleRate);
  }

  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  const fft = new FastFFT(fftSize);
  const re = new Float32Array(fftSize);
  const im = new Float32Array(fftSize);
  const rawFeat = new Float32Array(numFrames * numBands);
  const frameRms = new Float32Array(numFrames);

  for (let f = 0; f < numFrames; f++) {
    if (f % 400 === 0) {
      emit?.({
        progress: 5 + Math.round((f / numFrames) * 35),
        stage: '提取頻譜與能量特徵...',
      });
    }
    const offset = f * hopSize;
    let eSum = 0;
    for (let i = 0; i < fftSize; i++) {
      const v = mono[offset + i];
      eSum += v * v;
      re[i] = v * hann[i];
      im[i] = 0;
    }
    frameRms[f] = Math.sqrt(eSum / fftSize);
    fft.transform(re, im);

    const base = f * numBands;
    for (let b = 0; b < numBands; b++) {
      const lo = Math.max(1, bandEdges[b]);
      const hi = Math.max(lo + 1, Math.min(fftSize >> 1, bandEdges[b + 1]));
      let sum = 0;
      for (let k = lo; k < hi; k++) {
        sum += re[k] * re[k] + im[k] * im[k];
      }
      rawFeat[base + b] = Math.log(1e-6 + Math.sqrt(sum / (hi - lo)));
    }
  }

  // 計算典型音量（活躍幀的中位數 RMS）與粗略 Fade-out 位置
  let maxRms = 0;
  for (let f = 0; f < numFrames; f++) {
    if (frameRms[f] > maxRms) maxRms = frameRms[f];
  }
  const audibleRms: number[] = [];
  for (let f = 0; f < numFrames; f++) {
    if (frameRms[f] > maxRms * 0.05) audibleRms.push(frameRms[f]);
  }
  audibleRms.sort((a, b) => a - b);
  const typicalRms =
    audibleRms.length > 0 ? audibleRms[Math.floor(audibleRms.length * 0.5)] : maxRms * 0.3;

  const smoothWin = Math.round(2.0 / hopSec);
  const smoothRms = new Float32Array(numFrames);
  let rmsAcc = 0;
  for (let f = 0; f < numFrames; f++) {
    rmsAcc += frameRms[f];
    if (f >= smoothWin) rmsAcc -= frameRms[f - smoothWin];
    smoothRms[f] = rmsAcc / Math.min(smoothWin, f + 1);
  }

  let lastAudibleFrame = numFrames - 1;
  while (lastAudibleFrame > 0 && smoothRms[lastAudibleFrame] < typicalRms * 0.03) {
    lastAudibleFrame--;
  }
  const lastAudibleSec = Math.min(durationSec, (lastAudibleFrame * hopSize) / sampleRate);

  let coarseFadeFrame = lastAudibleFrame;
  while (coarseFadeFrame > 0 && smoothRms[coarseFadeFrame] < typicalRms * 0.65) {
    coarseFadeFrame--;
  }
  let fadeOutStartSec: number | null =
    lastAudibleFrame - coarseFadeFrame >= Math.round(2.5 / hopSec)
      ? (coarseFadeFrame * hopSize) / sampleRate
      : null;

  // 每幀去直流（抗音量漸弱）+ 全曲活躍幀 Z-Score 標準化（去除樂器固定頻譜偏置）
  const feat = new Float32Array(numFrames * numBands);
  const activeIndices: number[] = [];
  for (let f = 0; f < numFrames; f++) {
    if (frameRms[f] > typicalRms * 0.05) activeIndices.push(f);
    const base = f * numBands;
    let mean = 0;
    for (let b = 0; b < numBands; b++) mean += rawFeat[base + b];
    mean /= numBands;
    for (let b = 0; b < numBands; b++) feat[base + b] = rawFeat[base + b] - mean;
  }

  const activeCount = Math.max(1, activeIndices.length);
  for (let b = 0; b < numBands; b++) {
    let mean = 0;
    for (let idx = 0; idx < activeIndices.length; idx++) {
      mean += feat[activeIndices[idx] * numBands + b];
    }
    mean /= activeCount;
    let varSum = 0;
    for (let idx = 0; idx < activeIndices.length; idx++) {
      const d = feat[activeIndices[idx] * numBands + b] - mean;
      varSum += d * d;
    }
    const std = Math.sqrt(varSum / activeCount) + 1e-6;
    for (let f = 0; f < numFrames; f++) {
      feat[f * numBands + b] = (feat[f * numBands + b] - mean) / std;
    }
  }

  for (let f = 0; f < numFrames; f++) {
    const base = f * numBands;
    let norm = 0;
    for (let b = 0; b < numBands; b++) norm += feat[base + b] * feat[base + b];
    const inv = norm > 1e-12 ? 1 / Math.sqrt(norm) : 0;
    for (let b = 0; b < numBands; b++) feat[base + b] *= inv;
  }

  // ---- 階段一（續）：自相似 Lag 掃描 ----
  emit?.({ progress: 45, stage: '掃描全曲重複段落與循環週期...' });

  const effectiveMinLoopSec = Math.min(minLoopSec, Math.max(5, durationSec * 0.15));
  const minLag = Math.max(10, Math.round(effectiveMinLoopSec / hopSec));
  const maxLag = Math.min(numFrames - Math.round(2.0 / hopSec), Math.round(numFrames * 0.94));
  const rawPeaks: CoarseLagPeak[] = [];
  const validRmsThreshold = typicalRms * 0.04;

  for (let lag = minLag; lag <= maxLag; lag++) {
    if ((lag - minLag) % 250 === 0) {
      emit?.({
        progress: 45 + Math.round(((lag - minLag) / Math.max(1, maxLag - minLag)) * 30),
        stage: '掃描全曲重複段落與循環週期...',
      });
    }

    const len = numFrames - lag;
    let bestRunScore = 0;
    let bestStart = 0;
    let bestEnd = 0;
    let curScore = 0;
    let curStart = 0;

    for (let i = 0; i < len; i++) {
      const valid = frameRms[i] > validRmsThreshold && frameRms[i + lag] > validRmsThreshold;
      let step = -0.25;
      if (valid) {
        const a = i * numBands;
        const b = (i + lag) * numBands;
        let dot = 0;
        for (let k = 0; k < numBands; k++) {
          dot += feat[a + k] * feat[b + k];
        }
        step = dot - 0.62;
      }
      if (curScore + step > 0) {
        if (curScore === 0) curStart = i;
        curScore += step;
        if (curScore > bestRunScore) {
          bestRunScore = curScore;
          bestStart = curStart;
          bestEnd = i;
        }
      } else {
        curScore = 0;
      }
    }

    if (bestRunScore > 3.5 && bestEnd - bestStart >= Math.round(2.0 / hopSec)) {
      let sumDot = 0;
      let cnt = 0;
      for (let i = bestStart; i <= bestEnd; i++) {
        const a = i * numBands;
        const b = (i + lag) * numBands;
        let dot = 0;
        for (let k = 0; k < numBands; k++) dot += feat[a + k] * feat[b + k];
        sumDot += dot;
        cnt++;
      }
      const meanSim = sumDot / Math.max(1, cnt);
      if (meanSim >= 0.64) {
        rawPeaks.push({
          lagFrames: lag,
          lagSec: (lag * hopSize) / sampleRate,
          runScore: bestRunScore,
          meanSim,
          runStartFrame: bestStart,
          runEndFrame: bestEnd,
          runStartSec: (bestStart * hopSize) / sampleRate,
          runEndSec: (bestEnd * hopSize) / sampleRate,
          runDurSec: ((bestEnd - bestStart) * hopSize) / sampleRate,
        });
      }
    }
  }

  // 非極大值抑制（NMS）：同一個 Lag ±1.5 秒內只留最強尖峰
  rawPeaks.sort((a, b) => b.runScore - a.runScore);
  const coarsePeaks: CoarseLagPeak[] = [];
  for (const peak of rawPeaks) {
    if (coarsePeaks.every((p) => Math.abs(p.lagSec - peak.lagSec) > 1.5)) {
      coarsePeaks.push(peak);
    }
    if (coarsePeaks.length >= 12) break;
  }

  // ---- 階段二：雙聲道 Sample 級精準互相關對齊與接縫最佳化 ----
  emit?.({ progress: 78, stage: '進行 Sample 級波形精準對齊與接縫評分...' });

  const candidates: LoopCandidate[] = [];
  let refinedFadeOutSec: number | null = fadeOutStartSec;

  for (let pIdx = 0; pIdx < coarsePeaks.length; pIdx++) {
    const peak = coarsePeaks[pIdx];
    emit?.({
      progress: 78 + Math.round(((pIdx + 1) / Math.max(1, coarsePeaks.length)) * 20),
      stage: `精準校準候選區間 (${pIdx + 1}/${coarsePeaks.length})...`,
    });

    const refined = refineCandidate(
      mono,
      ch0,
      ch1,
      sampleRate,
      peak,
      fadeOutStartSec,
      lastAudibleSec,
      pIdx,
    );
    if (refined) {
      candidates.push(refined.candidate);
      if (refined.detectedFadeStartSec !== null) {
        // 如果從高相關母帶增益比偵測到精準的 Fade-out 起點，以它為準
        if (
          refinedFadeOutSec === null ||
          refined.candidate.waveformCorrelation > 0.94
        ) {
          refinedFadeOutSec = refined.detectedFadeStartSec;
        }
      }
    }
  }

  // 依照綜合品質排序，移除過度重複的候選（LoopStart 與 LoopEnd 都在 1 秒內）
  candidates.sort((a, b) => b.confidenceScore - a.confidenceScore);
  const deduped: LoopCandidate[] = [];
  for (const c of candidates) {
    const dup = deduped.some(
      (x) =>
        Math.abs(x.loopDurationSec - c.loopDurationSec) < 0.8 &&
        Math.abs(x.loopStartSec - c.loopStartSec) < 1.5,
    );
    if (!dup) deduped.push(c);
    if (deduped.length >= maxCandidates) break;
  }

  // 標記語意化標籤
  deduped.forEach((c, idx) => {
    if (idx === 0) {
      c.label =
        c.waveformCorrelation >= 0.95
          ? '最佳推薦 · 波形級無縫母帶循環'
          : '最佳推薦 · 結構最長無縫循環';
    } else if (c.waveformCorrelation >= 0.95) {
      c.label = '波形吻合候選';
    } else if (c.loopDurationSec < (deduped[0]?.loopDurationSec ?? 0) * 0.6) {
      c.label = '樂段局部重複';
    } else {
      c.label = '結構相似候選';
    }
  });

  emit?.({ progress: 100, stage: '分析完成' });

  return {
    sampleRate,
    totalSamples,
    durationSec,
    channels,
    fadeOutStartSec: refinedFadeOutSec,
    lastAudibleSec,
    candidates: deduped,
    elapsedMs: Math.round(performance.now() - t0),
  };
}

interface RefineResult {
  candidate: LoopCandidate;
  detectedFadeStartSec: number | null;
}

function refineCandidate(
  mono: Float32Array,
  ch0: Float32Array,
  ch1: Float32Array,
  sampleRate: number,
  peak: CoarseLagPeak,
  coarseFadeOutSec: number | null,
  lastAudibleSec: number,
  index: number,
): RefineResult | null {
  const totalSamples = mono.length;
  const approxLagSamples = Math.round(peak.lagSec * sampleRate);

  // 在重複區內挑選最多 3 個不同位置的參考模板進行互相關，避免剛好選到殘響差異點或 Fade-out 點
  const templateLen = Math.min(
    Math.round(1.8 * sampleRate),
    Math.max(Math.round(0.6 * sampleRate), Math.round(peak.runDurSec * 0.35 * sampleRate)),
  );
  const searchRadius = Math.round(0.14 * sampleRate); // ±140ms

  const refFractions = [0.22, 0.45, 0.68];
  let bestLagSamples = approxLagSamples;
  let bestLagCorr = -Infinity;

  for (const frac of refFractions) {
    const refA = Math.round((peak.runStartSec + peak.runDurSec * frac) * sampleRate);
    if (refA < 0 || refA + approxLagSamples + searchRadius + templateLen >= totalSamples) {
      continue;
    }

    // 8x 降採樣粗搜
    const ds = 8;
    let bestOffCoarse = 0;
    let bestCorrCoarse = -Infinity;
    for (let off = -searchRadius; off <= searchRadius; off += ds) {
      const refB = refA + approxLagSamples + off;
      if (refB < 0 || refB + templateLen >= totalSamples) continue;
      let dot = 0;
      let nA = 0;
      let nB = 0;
      for (let i = 0; i < templateLen; i += ds) {
        const a = mono[refA + i];
        const b = mono[refB + i];
        dot += a * b;
        nA += a * a;
        nB += b * b;
      }
      const denom = Math.sqrt(nA * nB);
      if (denom < 1e-8) continue;
      const corr = dot / denom;
      if (corr > bestCorrCoarse) {
        bestCorrCoarse = corr;
        bestOffCoarse = off;
      }
    }

    // 1x 單一樣本精搜
    let bestOffFine = bestOffCoarse;
    let bestCorrFine = -Infinity;
    for (let off = bestOffCoarse - ds * 2; off <= bestOffCoarse + ds * 2; off++) {
      const refB = refA + approxLagSamples + off;
      if (refB < 0 || refB + templateLen >= totalSamples) continue;
      let dot = 0;
      let nA = 0;
      let nB = 0;
      for (let i = 0; i < templateLen; i++) {
        const a = mono[refA + i];
        const b = mono[refB + i];
        dot += a * b;
        nA += a * a;
        nB += b * b;
      }
      const denom = Math.sqrt(nA * nB);
      if (denom < 1e-8) continue;
      const corr = dot / denom;
      if (corr > bestCorrFine) {
        bestCorrFine = corr;
        bestOffFine = off;
      }
    }

    if (bestCorrFine > bestLagCorr) {
      bestLagCorr = bestCorrFine;
      bestLagSamples = approxLagSamples + bestOffFine;
    }
  }

  // 如果波形本身未完全鎖相（如現場錄音），改以 RMS 能量包絡互相關確認 Lag 拍點對齊
  if (bestLagCorr < 0.7) {
    const envWin = Math.round(0.01 * sampleRate); // 10ms
    const refA = Math.round((peak.runStartSec + peak.runDurSec * 0.3) * sampleRate);
    const envLen = Math.min(Math.round(4.0 * sampleRate), Math.round(peak.runDurSec * 0.6 * sampleRate));
    if (refA >= 0 && refA + approxLagSamples + searchRadius + envLen < totalSamples) {
      const step = envWin;
      const blocks = Math.floor(envLen / step);
      const envA = new Float32Array(blocks);
      for (let b = 0; b < blocks; b++) {
        let s = 0;
        const base = refA + b * step;
        for (let i = 0; i < step; i += 4) s += mono[base + i] * mono[base + i];
        envA[b] = Math.sqrt(s);
      }
      let bestEnvOff = 0;
      let bestEnvCorr = -Infinity;
      for (let off = -searchRadius; off <= searchRadius; off += Math.round(0.005 * sampleRate)) {
        const refB = refA + approxLagSamples + off;
        if (refB < 0 || refB + envLen >= totalSamples) continue;
        let dot = 0;
        let nA = 0;
        let nB = 0;
        for (let b = 0; b < blocks; b++) {
          let s = 0;
          const base = refB + b * step;
          for (let i = 0; i < step; i += 4) s += mono[base + i] * mono[base + i];
          const eb = Math.sqrt(s);
          dot += envA[b] * eb;
          nA += envA[b] * envA[b];
          nB += eb * eb;
        }
        const c = dot / (Math.sqrt(nA * nB) + 1e-12);
        if (c > bestEnvCorr) {
          bestEnvCorr = c;
          bestEnvOff = off;
        }
      }
      if (bestEnvCorr > 0.85) {
        bestLagSamples = approxLagSamples + bestEnvOff;
      }
    }
  }

  // 沿著 bestLagSamples 逐 0.1s 掃描重疊區，找出：
  // 1) 真正的安全高相關平台（避開前奏殘響差異 & 避開尾端 Fade-out）
  // 2) 精準的 Fade-out 起點（若 rmsB/rmsA 從 1.0 開始單調遞減）
  const scanStartSec = Math.max(0, peak.runStartSec - 2.0);
  const maxAllowedStartSec = (totalSamples - bestLagSamples) / sampleRate - 0.35;
  const scanEndSec = Math.min(maxAllowedStartSec, peak.runEndSec + 2.0);
  if (scanEndSec <= scanStartSec + 0.3) return null;

  const evalWin = Math.round(0.2 * sampleRate);
  interface EvalPoint {
    tSec: number;
    sampleA: number;
    corr: number;
    gainRatio: number;
    rmsA: number;
  }
  const points: EvalPoint[] = [];
  for (let t = scanStartSec; t <= scanEndSec; t += 0.1) {
    const sA = Math.round(t * sampleRate);
    const sB = sA + bestLagSamples;
    if (sA < 0 || sB + evalWin >= totalSamples) continue;
    let dot = 0;
    let nA = 0;
    let nB = 0;
    for (let i = 0; i < evalWin; i++) {
      const aL = ch0[sA + i];
      const bL = ch0[sB + i];
      const aR = ch1[sA + i];
      const bR = ch1[sB + i];
      dot += aL * bL + aR * bR;
      nA += aL * aL + aR * aR;
      nB += bL * bL + bR * bR;
    }
    const denom = Math.sqrt(nA * nB);
    const corr = denom > 1e-9 ? dot / denom : 0;
    const gainRatio = nA > 1e-9 ? Math.sqrt(nB / nA) : 0;
    const rmsA = Math.sqrt(nA / (2 * evalWin));
    points.push({ tSec: t, sampleA: sA, corr, gainRatio, rmsA });
  }

  if (points.length === 0) return null;

  // 從增益比精準偵測商業母帶開始 Fade-out 的時刻
  let detectedFadeStartSec: number | null = null;
  let peakCorr = -1;
  for (const pt of points) {
    if (pt.corr > peakCorr) peakCorr = pt.corr;
  }

  if (peakCorr >= 0.92) {
    // 以 0.2s 步距檢查 gainRatio 是否從 ~1.0 開始連續穩定遞減，精準定位母帶 Fade-out 起點
    for (let i = 1; i < points.length - 6; i++) {
      const p0 = points[i];
      const p2 = points[i + 2];
      const p4 = points[i + 4];
      const p6 = points[i + 6];
      if (
        p0.corr > 0.9 &&
        p0.gainRatio >= 0.97 &&
        p0.gainRatio <= 1.03 &&
        p2.gainRatio < p0.gainRatio - 0.01 &&
        p4.gainRatio < p2.gainRatio - 0.01 &&
        p6.gainRatio < p4.gainRatio - 0.01 &&
        p6.gainRatio < 0.94
      ) {
        detectedFadeStartSec = p0.tSec + bestLagSamples / sampleRate;
        break;
      }
    }
  }

  // 選擇此 Lag 的最佳切點（優先落在安全平台區：高相關 + 音量比接近 1 + 未開始 Fade-out）
  const effectiveFadeSec = detectedFadeStartSec ?? coarseFadeOutSec ?? lastAudibleSec;
  let selectedPoint: EvalPoint;

  if (peakCorr >= 0.92) {
    const safePoints = points.filter((p) => {
      const endSec = p.tSec + bestLagSamples / sampleRate;
      return (
        p.corr >= Math.max(0.92, peakCorr - 0.015) &&
        Math.abs(p.gainRatio - 1.0) <= 0.035 &&
        endSec <= effectiveFadeSec - 0.15
      );
    });

    if (safePoints.length > 0) {
      // 在安全平台區內，挑第 25% ~ 60% 之間波形誤差最小者（既已遠離 Intro 殘響，也遠離 Fade-out）
      const loIdx = Math.floor(safePoints.length * 0.2);
      const hiIdx = Math.max(loIdx, Math.floor(safePoints.length * 0.65));
      let bestPt = safePoints[loIdx];
      let bestScore = -Infinity;
      for (let i = loIdx; i <= hiIdx; i++) {
        const p = safePoints[i];
        const score = p.corr - Math.abs(p.gainRatio - 1.0) * 2;
        if (score > bestScore) {
          bestScore = score;
          bestPt = p;
        }
      }
      selectedPoint = bestPt;
    } else {
      // 退而求其次：找 (corr - 音量落差懲罰) 最高且盡量不在 fade-out 的點
      selectedPoint = points.reduce((best, p) => {
        const sBest = best.corr - Math.abs(best.gainRatio - 1.0) * 1.5;
        const sCur = p.corr - Math.abs(p.gainRatio - 1.0) * 1.5;
        return sCur > sBest ? p : best;
      }, points[0]);
    }
  } else {
    // 非鎖相母帶：選重複區偏前且未進入 Fade-out 的最佳點
    const nonFadePoints = points.filter(
      (p) => p.tSec + bestLagSamples / sampleRate <= effectiveFadeSec - 0.5,
    );
    const pool = nonFadePoints.length > 0 ? nonFadePoints : points;
    const targetIdx = Math.min(pool.length - 1, Math.floor(pool.length * 0.25));
    selectedPoint = pool[targetIdx];
  }

  // 在 selectedPoint 附近 ±2048 samples（約 ±46ms）微調切點，找接縫兩側瞬時誤差最小且靠近過零點的 Sample
  const seamSearch = Math.round(0.045 * sampleRate);
  const seamWin = 64;
  let bestCutA = selectedPoint.sampleA;
  let bestSeamCost = Infinity;

  for (let off = -seamSearch; off <= seamSearch; off++) {
    const sA = selectedPoint.sampleA + off;
    const sB = sA + bestLagSamples;
    if (sA < seamWin || sB + seamWin >= totalSamples) continue;

    // 計算「從 sB-1 跳到 sA」與「原本繼續播 sB」之間的連續性誤差（雙聲道 + 一階斜率）
    const diffL = ch0[sA] - ch0[sB];
    const diffR = ch1[sA] - ch1[sB];
    const slopeAL = ch0[sA] - ch0[sA - 1];
    const slopeBL = ch0[sB] - ch0[sB - 1];
    const slopeAR = ch1[sA] - ch1[sA - 1];
    const slopeBR = ch1[sB] - ch1[sB - 1];
    const ampPenalty = (Math.abs(ch0[sA]) + Math.abs(ch1[sA])) * 0.08; // 輕微偏好過零點附近
    const cost =
      diffL * diffL +
      diffR * diffR +
      (slopeAL - slopeBL) * (slopeAL - slopeBL) * 0.5 +
      (slopeAR - slopeBR) * (slopeAR - slopeBR) * 0.5 +
      ampPenalty * ampPenalty;

    if (cost < bestSeamCost) {
      bestSeamCost = cost;
      bestCutA = sA;
    }
  }

  const loopStartSample = bestCutA;
  const loopEndSample = bestCutA + bestLagSamples;
  const loopStartSec = loopStartSample / sampleRate;
  const loopEndSec = loopEndSample / sampleRate;
  const loopDurationSec = bestLagSamples / sampleRate;

  // 綜合信心分數（0~100）：
  // - 波形相關係數權重最高（若母帶波形鎖相 r > 0.98 直接衝上 95+）
  // - 頻譜平均相似度 + 重疊區長度 + 涵蓋曲目比例（大廠 OST 主循環通常佔全曲 40% ~ 90%）
  // - 若接點已掉入明顯 Fade-out 則扣分
  const corrScore = Math.max(0, selectedPoint.corr) * 48;
  const specScore = Math.max(0, peak.meanSim) * 24;
  const durCoverage = Math.min(1, loopDurationSec / Math.max(1, lastAudibleSec * 0.75));
  const coverageScore = durCoverage * 18;
  const overlapScore = Math.min(1, peak.runDurSec / 8) * 10;
  const gainPenalty = Math.min(25, Math.abs(selectedPoint.gainRatio - 1.0) * 45);
  const fadePenalty =
    effectiveFadeSec > 0 && loopEndSec > effectiveFadeSec + 0.2 ? 18 : 0;

  const confidenceScore = Math.max(
    1,
    Math.min(100, Math.round(corrScore + specScore + coverageScore + overlapScore - gainPenalty - fadePenalty)),
  );

  // 決定建議的微交叉淡化長度：波形極度吻合時完全不需要 crossfade（0ms 零失真硬切）
  const suggestedCrossfadeMs =
    selectedPoint.corr >= 0.95 && Math.abs(selectedPoint.gainRatio - 1.0) <= 0.05
      ? 0
      : selectedPoint.corr >= 0.85
        ? 8
        : 20;

  // 估算 Intro 結束位置（高相關真正開始上升的邊界）
  let introEndSec = peak.runStartSec;
  if (peakCorr >= 0.9) {
    const firstRise = points.find((p) => p.corr >= 0.6);
    if (firstRise) introEndSec = firstRise.tSec;
  }

  return {
    candidate: {
      id: `cand-${index}-${loopStartSample}-${loopEndSample}`,
      loopStartSample,
      loopEndSample,
      loopStartSec,
      loopEndSec,
      loopDurationSec,
      loopLengthSamples: bestLagSamples,
      introEndSec,
      spectralSimilarity: Number(peak.meanSim.toFixed(4)),
      waveformCorrelation: Number(selectedPoint.corr.toFixed(5)),
      gainRatio: Number(selectedPoint.gainRatio.toFixed(4)),
      confidenceScore,
      suggestedCrossfadeMs,
      label: '',
    },
    detectedFadeStartSec,
  };
}

/**
 * 手動微調輔助：固定 loopStartSample，在 loopEndSample 附近 ±radiusMs 內
 * 尋找與 loopStartSample 波形最吻合的精準 Sample 位置（讓手動微調也能一鍵無縫吸附）
 */
export function snapLoopEndSample(
  channelData: Float32Array[],
  sampleRate: number,
  loopStartSample: number,
  approxLoopEndSample: number,
  radiusMs = 60,
): { snappedEndSample: number; correlation: number } {
  const ch0 = channelData[0];
  const ch1 = channelData[1] ?? ch0;
  const totalSamples = ch0.length;
  const radius = Math.round((radiusMs / 1000) * sampleRate);
  const win = Math.round(0.15 * sampleRate);

  const safeStart = Math.max(0, Math.min(totalSamples - win - 1, loopStartSample));
  let bestEnd = approxLoopEndSample;
  let bestCorr = -Infinity;

  // 先每 4 sample 搜一次，再細搜
  for (let off = -radius; off <= radius; off += 4) {
    const sB = approxLoopEndSample + off;
    if (sB <= safeStart + sampleRate || sB + win >= totalSamples) continue;
    let dot = 0;
    let nA = 0;
    let nB = 0;
    for (let i = 0; i < win; i += 2) {
      const a = ch0[safeStart + i] + ch1[safeStart + i];
      const b = ch0[sB + i] + ch1[sB + i];
      dot += a * b;
      nA += a * a;
      nB += b * b;
    }
    const corr = dot / (Math.sqrt(nA * nB) + 1e-12);
    if (corr > bestCorr) {
      bestCorr = corr;
      bestEnd = sB;
    }
  }

  let fineEnd = bestEnd;
  let fineCorr = -Infinity;
  for (let sB = bestEnd - 8; sB <= bestEnd + 8; sB++) {
    if (sB <= safeStart + sampleRate || sB + win >= totalSamples) continue;
    let dot = 0;
    let nA = 0;
    let nB = 0;
    for (let i = 0; i < win; i++) {
      const aL = ch0[safeStart + i];
      const bL = ch0[sB + i];
      const aR = ch1[safeStart + i];
      const bR = ch1[sB + i];
      dot += aL * bL + aR * bR;
      nA += aL * aL + aR * aR;
      nB += bL * bL + bR * bR;
    }
    const corr = dot / (Math.sqrt(nA * nB) + 1e-12);
    if (corr > fineCorr) {
      fineCorr = corr;
      fineEnd = sB;
    }
  }

  return { snappedEndSample: fineEnd, correlation: fineCorr };
}
