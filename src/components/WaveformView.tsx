import React, { useEffect, useRef, useState } from 'react';
import type { WaveformPeaks } from '../audio/seamlessPlayer';
import { formatTime } from '../utils/format';

interface WaveformViewProps {
  peaks: WaveformPeaks | null;
  durationSec: number;
  sampleRate: number;
  currentTimeSec: number;
  loopStartSample: number;
  loopEndSample: number;
  fadeOutStartSec: number | null;
  introEndSec?: number;
  loopEnabled: boolean;
  onSeek: (sec: number) => void;
  onChangeLoopSamples: (startSample: number, endSample: number) => void;
}

type DragMode = 'none' | 'start' | 'end' | 'seek';

export const WaveformView: React.FC<WaveformViewProps> = ({
  peaks,
  durationSec,
  sampleRate,
  currentTimeSec,
  loopStartSample,
  loopEndSample,
  fadeOutStartSec,
  introEndSec,
  loopEnabled,
  onSeek,
  onChangeLoopSamples,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dragMode, setDragMode] = useState<DragMode>('none');
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const [width, setWidth] = useState(340);

  const height = 172;
  const loopStartSec = sampleRate > 0 ? loopStartSample / sampleRate : 0;
  const loopEndSec = sampleRate > 0 ? loopEndSample / sampleRate : durationSec;

  // 追蹤容器寬度（不設超過手機螢幕的最小寬度，防止撐爆）
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const w = Math.max(200, Math.floor(el.getBoundingClientRect().width));
      if (w > 0) setWidth(w);
    };
    measure();
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(200, Math.floor(entry.contentRect.width));
        if (w > 0) setWidth(w);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 繪製多段波形與時間標尺
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const rulerH = 22;
    const waveTop = rulerH;
    const waveH = height - rulerH;
    const midY = waveTop + waveH / 2;

    // 背景
    ctx.fillStyle = '#0c111d';
    ctx.fillRect(0, 0, width, height);

    // 標尺底色
    ctx.fillStyle = '#111827';
    ctx.fillRect(0, 0, width, rulerH);

    if (!peaks || durationSec <= 0) {
      ctx.fillStyle = '#64748b';
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('請載入或拖放音檔以檢視波形與 Loop 結構', width / 2, midY + 4);
      return;
    }

    const secToX = (s: number) => Math.max(0, Math.min(width, (s / durationSec) * width));
    const xStart = secToX(loopStartSec);
    const xEnd = secToX(loopEndSec);
    const xFade = fadeOutStartSec !== null ? secToX(fadeOutStartSec) : null;

    // 1. 區域背景色塊
    // Intro 區（琥珀微光）
    ctx.fillStyle = 'rgba(245, 158, 11, 0.08)';
    ctx.fillRect(0, waveTop, xStart, waveH);

    // Loop Body 區（翡翠青綠高光）
    ctx.fillStyle = loopEnabled ? 'rgba(16, 185, 129, 0.13)' : 'rgba(100, 116, 139, 0.10)';
    ctx.fillRect(xStart, waveTop, Math.max(0, xEnd - xStart), waveH);

    // LoopEnd 之後略過區（暗紅陰影）
    if (xEnd < width) {
      ctx.fillStyle = 'rgba(239, 68, 68, 0.10)';
      ctx.fillRect(xEnd, waveTop, width - xEnd, waveH);
    }

    // 2. 中心參考線
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.15)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    // 3. 波形柱狀繪製（依區段著色）
    const buckets = peaks.buckets;
    const ampScale = (waveH * 0.44);
    for (let x = 0; x < width; x++) {
      const bIdx = Math.min(buckets - 1, Math.floor((x / width) * buckets));
      const lo = peaks.min[bIdx];
      const hi = peaks.max[bIdx];
      const y1 = midY - hi * ampScale;
      const y2 = midY - lo * ampScale;
      const barH = Math.max(1, y2 - y1);

      if (x < xStart) {
        ctx.fillStyle = '#f59e0b';
      } else if (x <= xEnd) {
        ctx.fillStyle = loopEnabled ? '#34d399' : '#94a3b8';
      } else {
        ctx.fillStyle = 'rgba(248, 113, 113, 0.42)';
      }
      ctx.fillRect(x, y1, 1, barH);
    }

    // 4. 時間刻度標尺
    const stepChoices = [5, 10, 15, 20, 30, 60];
    const approxTicks = Math.max(4, Math.floor(width / 95));
    const rawStep = durationSec / approxTicks;
    const tickStep = stepChoices.find((s) => s >= rawStep) ?? 60;

    ctx.fillStyle = '#94a3b8';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
    ctx.font = '10px ui-monospace, SFMono-Regular, monospace';
    ctx.textAlign = 'left';
    for (let s = 0; s <= durationSec; s += tickStep) {
      const tx = secToX(s);
      ctx.beginPath();
      ctx.moveTo(tx, rulerH - 6);
      ctx.lineTo(tx, rulerH);
      ctx.stroke();
      if (tx < width - 36) {
        ctx.fillText(formatTime(s), tx + 3, 14);
      }
    }

    // 5. Intro 參考虛線（若與 LoopStart 有明顯殘響偏移）
    if (introEndSec !== undefined && introEndSec > 1 && Math.abs(introEndSec - loopStartSec) > 0.6) {
      const xIntro = secToX(introEndSec);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(xIntro, waveTop);
      ctx.lineTo(xIntro, height);
      ctx.stroke();
      ctx.restore();
    }

    // 6. 推測 Fade-out 起點標記
    if (xFade !== null && xFade < width - 2) {
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = 'rgba(248, 113, 113, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(xFade, waveTop);
      ctx.lineTo(xFade, height);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = 'rgba(248, 113, 113, 0.9)';
      ctx.font = '10px system-ui, sans-serif';
      ctx.textAlign = xFade > width - 80 ? 'right' : 'left';
      ctx.fillText('Fade-out', xFade > width - 80 ? xFade - 4 : xFade + 4, height - 8);
    }

    // 7. LoopStart 與 LoopEnd 標記線與可拖曳旗標
    const drawMarker = (x: number, color: string, label: string, alignRight: boolean) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, waveTop);
      ctx.lineTo(x, height);
      ctx.stroke();

      const tagW = 52;
      const tagH = 18;
      const tagX = alignRight ? Math.max(0, x - tagW) : Math.min(width - tagW, x);
      ctx.fillStyle = color;
      ctx.fillRect(tagX, waveTop, tagW, tagH);
      ctx.fillStyle = '#071019';
      ctx.font = 'bold 10px ui-monospace, SFMono-Regular, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, tagX + tagW / 2, waveTop + 13);
    };

    drawMarker(xStart, '#10b981', 'START', false);
    drawMarker(xEnd, '#38bdf8', 'END', true);

    // 8. 滑鼠懸停指示線
    if (hoverSec !== null) {
      const hx = secToX(hoverSec);
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, waveTop);
      ctx.lineTo(hx, height);
      ctx.stroke();
    }

    // 9. 即時播放頭（Playhead）
    const px = secToX(currentTimeSec);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, height);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.closePath();
    ctx.fill();
  }, [
    peaks,
    durationSec,
    width,
    currentTimeSec,
    loopStartSec,
    loopEndSec,
    fadeOutStartSec,
    introEndSec,
    loopEnabled,
    hoverSec,
  ]);

  const xToSec = (clientX: number): number => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || durationSec <= 0) return 0;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return ratio * durationSec;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!peaks || durationSec <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = e.clientX - rect.left;
    const xStart = (loopStartSec / durationSec) * rect.width;
    const xEnd = (loopEndSec / durationSec) * rect.width;

    e.currentTarget.setPointerCapture(e.pointerId);

    // 檢查是否點中 START 或 END 把手附近（±12px）
    if (Math.abs(relX - xStart) <= 12) {
      setDragMode('start');
      return;
    }
    if (Math.abs(relX - xEnd) <= 12) {
      setDragMode('end');
      return;
    }
    setDragMode('seek');
    onSeek(xToSec(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!peaks || durationSec <= 0) return;
    const sec = xToSec(e.clientX);
    setHoverSec(sec);

    if (dragMode === 'none') return;
    const sample = Math.round(sec * sampleRate);
    if (dragMode === 'seek') {
      onSeek(sec);
    } else if (dragMode === 'start') {
      const clamped = Math.max(0, Math.min(loopEndSample - Math.round(sampleRate * 1.0), sample));
      onChangeLoopSamples(clamped, loopEndSample);
    } else if (dragMode === 'end') {
      const maxS = Math.round(durationSec * sampleRate);
      const clamped = Math.max(loopStartSample + Math.round(sampleRate * 1.0), Math.min(maxS, sample));
      onChangeLoopSamples(loopStartSample, clamped);
    }
  };

  const handlePointerUp = () => {
    setDragMode('none');
  };

  return (
    <div ref={containerRef} className="waveform-wrapper">
      <div className="waveform-legend">
        <span className="legend-item">
          <i className="dot dot-intro" /> Intro 前奏（0:00 → {formatTime(loopStartSec, true)}）
        </span>
        <span className="legend-item">
          <i className="dot dot-loop" /> Loop Body（循環主體 {formatTime(Math.max(0, loopEndSec - loopStartSec), true)}）
        </span>
        <span className="legend-item">
          <i className="dot dot-fade" /> 尾端略過／漸弱區
          {fadeOutStartSec !== null ? `（Fade-out ≈ ${formatTime(fadeOutStartSec)}）` : ''}
        </span>
        {hoverSec !== null && (
          <span className="legend-hover">游標：{formatTime(hoverSec, true)}</span>
        )}
      </div>
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: `${height}px` }}
        className={`waveform-canvas ${dragMode !== 'none' ? 'is-dragging' : ''}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          setHoverSec(null);
          setDragMode('none');
        }}
      />
      <div className="waveform-hint">
        點擊任意位置跳轉播放 · 直接左右拖曳 <strong>START</strong> / <strong>END</strong> 標記可粗調循環區間
      </div>
    </div>
  );
};
