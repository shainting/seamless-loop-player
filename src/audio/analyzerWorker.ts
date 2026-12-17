import { analyzeAudioLoops, type AnalyzeProgress } from './loopAnalyzer';
import type { LoopAnalysisResult } from '../types/audio';

export interface WorkerAnalyzeRequest {
  type: 'analyze';
  jobId: string;
  sampleRate: number;
  channels: Float32Array[];
}

export type WorkerAnalyzeResponse =
  | { type: 'progress'; jobId: string; payload: AnalyzeProgress }
  | { type: 'done'; jobId: string; payload: LoopAnalysisResult }
  | { type: 'error'; jobId: string; error: string };

self.onmessage = (event: MessageEvent<WorkerAnalyzeRequest>) => {
  const msg = event.data;
  if (msg.type !== 'analyze') return;

  try {
    const result = analyzeAudioLoops(msg.channels, msg.sampleRate, {
      onProgress: (p) => {
        const resp: WorkerAnalyzeResponse = {
          type: 'progress',
          jobId: msg.jobId,
          payload: p,
        };
        self.postMessage(resp);
      },
    });
    const resp: WorkerAnalyzeResponse = {
      type: 'done',
      jobId: msg.jobId,
      payload: result,
    };
    self.postMessage(resp);
  } catch (err) {
    const resp: WorkerAnalyzeResponse = {
      type: 'error',
      jobId: msg.jobId,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
