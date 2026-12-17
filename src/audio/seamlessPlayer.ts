export interface WaveformPeaks {
  min: Float32Array;
  max: Float32Array;
  buckets: number;
}

export interface PlaybackSnapshot {
  isPlaying: boolean;
  currentTimeSec: number;
  currentSample: number;
  durationSec: number;
  loopCount: number;
  loopEnabled: boolean;
  inLoopRegion: boolean;
}

/**
 * 基於 Web Audio API 的 Sample 級無縫循環播放器
 * - crossfadeMs === 0：直接使用原 AudioBuffer，交由 AudioBufferSourceNode 原生 Sample-accurate 循環
 * - crossfadeMs > 0：於記憶體內針對 loopEnd 前極短區間預混等功率交叉淡化（Pre-loop Crossfade Bake），
 *   同樣交由底層音訊執行緒零延遲執行，絕不發生 JS 排程抖動或漏拍。
 */
export class SeamlessLoopPlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;

  private rawBuffer: AudioBuffer | null = null;
  private activeBuffer: AudioBuffer | null = null;
  private bakedKey = '';

  private loopEnabled = true;
  private loopStartSample = 0;
  private loopEndSample = 0;
  private crossfadeMs = 0;
  private volume = 0.85;

  private isPlaying = false;
  private startedAtCtxTime = 0;
  private startOffsetSec = 0;
  private pausedAtSec = 0;

  private onEndedCallback: (() => void) | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.volume;
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 256;
      this.analyser.smoothingTimeConstant = 0.78;
      this.gainNode.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  async decodeArrayBuffer(data: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.ensureContext();
    // 複製一份 ArrayBuffer 避免被 decodeAudioData detach
    const copy = data.slice(0);
    return await ctx.decodeAudioData(copy);
  }

  loadBuffer(buffer: AudioBuffer, loopStartSample?: number, loopEndSample?: number, crossfadeMs = 0): void {
    this.stop();
    this.rawBuffer = buffer;
    this.activeBuffer = buffer;
    this.bakedKey = '';
    this.loopStartSample = loopStartSample ?? 0;
    this.loopEndSample = loopEndSample ?? buffer.length;
    this.crossfadeMs = crossfadeMs;
    this.pausedAtSec = 0;
    this.prepareActiveBuffer();
  }

  getRawBuffer(): AudioBuffer | null {
    return this.rawBuffer;
  }

  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  setOnEnded(cb: (() => void) | null): void {
    this.onEndedCallback = cb;
  }

  setVolume(vol: number): void {
    this.volume = Math.max(0, Math.min(1, vol));
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    }
  }

  setLoopEnabled(enabled: boolean): void {
    if (this.loopEnabled === enabled) return;
    const currentSec = this.getCurrentTimeSec();
    this.loopEnabled = enabled;
    if (this.isPlaying) {
      this.startFrom(currentSec);
    }
  }

  setLoopPoints(loopStartSample: number, loopEndSample: number, crossfadeMs: number): void {
    if (!this.rawBuffer) return;
    const maxLen = this.rawBuffer.length;
    const clampedStart = Math.max(0, Math.min(maxLen - 2, Math.round(loopStartSample)));
    const clampedEnd = Math.max(clampedStart + 1, Math.min(maxLen, Math.round(loopEndSample)));
    const clampedFade = Math.max(0, Math.min(200, Math.round(crossfadeMs)));

    const changed =
      clampedStart !== this.loopStartSample ||
      clampedEnd !== this.loopEndSample ||
      clampedFade !== this.crossfadeMs;
    if (!changed) return;

    const currentSec = this.getCurrentTimeSec();
    this.loopStartSample = clampedStart;
    this.loopEndSample = clampedEnd;
    this.crossfadeMs = clampedFade;
    this.prepareActiveBuffer();

    if (this.isPlaying) {
      // 如果更改的只有 Loop 區間且目前播放時間在新的 LoopEnd 之前，可原地無縫更新（無 Crossfade 時）
      if (
        this.sourceNode &&
        this.crossfadeMs === 0 &&
        this.activeBuffer === this.rawBuffer &&
        this.loopEnabled &&
        currentSec < clampedEnd / this.rawBuffer.sampleRate
      ) {
        this.sourceNode.loopStart = clampedStart / this.rawBuffer.sampleRate;
        this.sourceNode.loopEnd = clampedEnd / this.rawBuffer.sampleRate;
      } else {
        this.startFrom(currentSec);
      }
    }
  }

  private prepareActiveBuffer(): void {
    if (!this.rawBuffer) return;
    const sr = this.rawBuffer.sampleRate;
    const fadeSamples = Math.round((this.crossfadeMs / 1000) * sr);
    const hasValidLoop =
      this.loopEndSample > this.loopStartSample + sr * 0.5 &&
      this.loopStartSample >= fadeSamples &&
      this.loopEndSample <= this.rawBuffer.length;

    if (fadeSamples <= 0 || !hasValidLoop) {
      this.activeBuffer = this.rawBuffer;
      this.bakedKey = '';
      return;
    }

    const key = `${this.loopStartSample}:${this.loopEndSample}:${fadeSamples}`;
    if (this.bakedKey === key && this.activeBuffer) return;

    const ctx = this.ensureContext();
    const baked = ctx.createBuffer(
      this.rawBuffer.numberOfChannels,
      this.rawBuffer.length,
      sr,
    );

    // 複製原音並在 loopEndSample 前方短短 fadeSamples 做等功率預混交叉淡化
    for (let ch = 0; ch < this.rawBuffer.numberOfChannels; ch++) {
      const src = this.rawBuffer.getChannelData(ch);
      const dst = baked.getChannelData(ch);
      dst.set(src);

      const endBase = this.loopEndSample - fadeSamples;
      const startBase = this.loopStartSample - fadeSamples;
      for (let i = 0; i < fadeSamples; i++) {
        const t = i / fadeSamples; // 0 -> 1
        const gainOut = Math.cos(t * Math.PI * 0.5);
        const gainIn = Math.sin(t * Math.PI * 0.5);
        dst[endBase + i] = src[endBase + i] * gainOut + src[startBase + i] * gainIn;
      }
    }

    this.activeBuffer = baked;
    this.bakedKey = key;
  }

  async play(fromSec?: number): Promise<void> {
    if (!this.rawBuffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    const targetSec = fromSec !== undefined ? fromSec : this.pausedAtSec;
    this.startFrom(targetSec);
  }

  /** 一鍵試聽接點：跳至 LoopEnd 前 leadInSec 秒並確保開啟循環 */
  async previewLoopSeam(leadInSec = 3.0): Promise<void> {
    if (!this.rawBuffer) return;
    const sr = this.rawBuffer.sampleRate;
    const loopEndSec = this.loopEndSample / sr;
    const loopStartSec = this.loopStartSample / sr;
    const target = Math.max(loopStartSec, loopEndSec - leadInSec);
    this.loopEnabled = true;
    await this.play(target);
  }

  pause(): void {
    if (!this.isPlaying) return;
    this.pausedAtSec = this.getCurrentTimeSec();
    this.teardownSource();
    this.isPlaying = false;
  }

  stop(): void {
    this.teardownSource();
    this.isPlaying = false;
    this.pausedAtSec = 0;
  }

  seek(sec: number): void {
    if (!this.rawBuffer) return;
    const clamped = Math.max(0, Math.min(this.rawBuffer.duration - 0.01, sec));
    this.pausedAtSec = clamped;
    if (this.isPlaying) {
      this.startFrom(clamped);
    }
  }

  private startFrom(offsetSec: number): void {
    if (!this.rawBuffer || !this.activeBuffer) return;
    const ctx = this.ensureContext();
    this.teardownSource();

    const sr = this.rawBuffer.sampleRate;
    const duration = this.rawBuffer.duration;
    const safeOffset = Math.max(0, Math.min(duration - 0.005, offsetSec));

    const source = ctx.createBufferSource();
    source.buffer = this.loopEnabled ? this.activeBuffer : this.rawBuffer;

    const validLoop =
      this.loopEnabled &&
      this.loopEndSample > this.loopStartSample + sr * 0.5 &&
      safeOffset < this.loopEndSample / sr;

    if (validLoop) {
      source.loop = true;
      source.loopStart = this.loopStartSample / sr;
      source.loopEnd = this.loopEndSample / sr;
    } else {
      source.loop = false;
    }

    source.connect(this.gainNode!);
    source.onended = () => {
      if (this.sourceNode === source) {
        this.sourceNode = null;
        this.isPlaying = false;
        this.pausedAtSec = 0;
        this.onEndedCallback?.();
      }
    };

    const now = ctx.currentTime;
    source.start(now, safeOffset);
    this.sourceNode = source;
    this.startedAtCtxTime = now;
    this.startOffsetSec = safeOffset;
    this.isPlaying = true;
  }

  private teardownSource(): void {
    if (this.sourceNode) {
      const old = this.sourceNode;
      this.sourceNode = null;
      old.onended = null;
      try {
        old.stop();
      } catch {
        // 已經停止時忽略
      }
      old.disconnect();
    }
  }

  getCurrentTimeSec(): number {
    if (!this.rawBuffer) return 0;
    if (!this.isPlaying || !this.ctx) return this.pausedAtSec;

    const elapsed = Math.max(0, this.ctx.currentTime - this.startedAtCtxTime);
    const linearPos = this.startOffsetSec + elapsed;
    const sr = this.rawBuffer.sampleRate;
    const loopStartSec = this.loopStartSample / sr;
    const loopEndSec = this.loopEndSample / sr;
    const loopDur = loopEndSec - loopStartSec;

    if (
      this.loopEnabled &&
      loopDur > 0.5 &&
      this.startOffsetSec < loopEndSec &&
      linearPos >= loopEndSec
    ) {
      return loopStartSec + ((linearPos - loopStartSec) % loopDur);
    }

    return Math.min(this.rawBuffer.duration, linearPos);
  }

  getSnapshot(): PlaybackSnapshot {
    const durationSec = this.rawBuffer?.duration ?? 0;
    const sr = this.rawBuffer?.sampleRate ?? 44100;
    const currentTimeSec = this.getCurrentTimeSec();
    const currentSample = Math.round(currentTimeSec * sr);

    const loopStartSec = this.loopStartSample / sr;
    const loopEndSec = this.loopEndSample / sr;
    const loopDur = loopEndSec - loopStartSec;

    let loopCount = 0;
    if (this.isPlaying && this.ctx && this.loopEnabled && loopDur > 0.5 && this.startOffsetSec < loopEndSec) {
      const linearPos = this.startOffsetSec + Math.max(0, this.ctx.currentTime - this.startedAtCtxTime);
      if (linearPos >= loopEndSec) {
        loopCount = Math.floor((linearPos - loopStartSec) / loopDur);
      }
    }

    return {
      isPlaying: this.isPlaying,
      currentTimeSec,
      currentSample,
      durationSec,
      loopCount,
      loopEnabled: this.loopEnabled,
      inLoopRegion: currentTimeSec >= loopStartSec && currentTimeSec <= loopEndSec,
    };
  }

  dispose(): void {
    this.stop();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
      this.gainNode = null;
      this.analyser = null;
    }
  }
}

/** 計算波形繪製所需的 min/max peak 陣列 */
export function computeWaveformPeaks(buffer: AudioBuffer, buckets = 1600): WaveformPeaks {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const total = buffer.length;
  const min = new Float32Array(buckets);
  const max = new Float32Array(buckets);
  const step = total / buckets;

  for (let b = 0; b < buckets; b++) {
    const s0 = Math.floor(b * step);
    const s1 = Math.min(total, Math.floor((b + 1) * step));
    let lo = 0;
    let hi = 0;
    // 在大音檔中做適當跨步取樣，保持精度同時 < 15ms 完成
    const stride = Math.max(1, Math.floor((s1 - s0) / 128));
    for (let i = s0; i < s1; i += stride) {
      const v = 0.5 * (ch0[i] + ch1[i]);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    min[b] = lo;
    max[b] = hi;
  }

  return { min, max, buckets };
}
