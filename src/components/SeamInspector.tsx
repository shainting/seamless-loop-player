import React, { useEffect, useRef } from 'react';

interface SeamInspectorProps {
  buffer: AudioBuffer | null;
  loopStartSample: number;
  loopEndSample: number;
}

/**
 * 接縫微觀波形對比圖（±15ms）：
 * 將 LoopEnd 前後的原始 PCM 波形（藍色）與 LoopStart 前後的波形（翠綠色）重疊繪製。
 * 當兩條線高度重合時，代表跳轉瞬間相位、振幅與斜率完全一致，肉耳聽不出任何接縫！
 */
export const SeamInspector: React.FC<SeamInspectorProps> = ({
  buffer,
  loopStartSample,
  loopEndSample,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const width = 460;
    const height = 96;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, width, height);

    const midY = height / 2;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    // 中央跳轉線（t = 0）
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(width / 2, 0);
    ctx.lineTo(width / 2, height);
    ctx.stroke();
    ctx.setLineDash([]);

    if (!buffer || loopEndSample <= loopStartSample) return;

    const ch0 = buffer.getChannelData(0);
    const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
    const sr = buffer.sampleRate;
    const halfWin = Math.round(0.015 * sr); // ±15ms

    // 找出視窗內最大振幅以便自動縮放視覺
    let peak = 0.05;
    for (let i = -halfWin; i <= halfWin; i++) {
      const idxA = loopStartSample + i;
      const idxB = loopEndSample + i;
      if (idxA >= 0 && idxA < buffer.length) {
        const v = Math.abs(0.5 * (ch0[idxA] + ch1[idxA]));
        if (v > peak) peak = v;
      }
      if (idxB >= 0 && idxB < buffer.length) {
        const v = Math.abs(0.5 * (ch0[idxB] + ch1[idxB]));
        if (v > peak) peak = v;
      }
    }
    const yScale = (height * 0.42) / peak;

    const drawCurve = (centerSample: number, color: string, lineWidth: number) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      let started = false;
      for (let px = 0; px < width; px++) {
        const offset = Math.round(((px / (width - 1)) * 2 - 1) * halfWin);
        const idx = centerSample + offset;
        if (idx < 0 || idx >= buffer.length) continue;
        const val = 0.5 * (ch0[idx] + ch1[idx]);
        const y = midY - val * yScale;
        if (!started) {
          ctx.moveTo(px, y);
          started = true;
        } else {
          ctx.lineTo(px, y);
        }
      }
      ctx.stroke();
    };

    // 先畫 LoopEnd（藍色）再疊 LoopStart（翡翠綠），若幾乎疊成一條線就是完美的母帶級無縫！
    drawCurve(loopEndSample, 'rgba(56, 189, 248, 0.85)', 2);
    drawCurve(loopStartSample, 'rgba(52, 211, 153, 0.9)', 1.5);
  }, [buffer, loopStartSample, loopEndSample]);

  return (
    <div className="seam-inspector">
      <div className="seam-header">
        <span>接縫微觀波形對比（±15 ms）</span>
        <div className="seam-legend">
          <span><i className="dot dot-end" /> LoopEnd 處波形</span>
          <span><i className="dot dot-start" /> LoopStart 處波形</span>
        </div>
      </div>
      <canvas ref={canvasRef} className="seam-canvas" />
    </div>
  );
};
