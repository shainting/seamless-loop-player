/** 單一候選循環點結果 */
export interface LoopCandidate {
  id: string;
  /** 循環起點（Sample 索引，0-based） */
  loopStartSample: number;
  /** 循環終點（Sample 索引，播到此處無縫跳回 loopStartSample） */
  loopEndSample: number;
  /** 循環起點（秒） */
  loopStartSec: number;
  /** 循環終點（秒） */
  loopEndSec: number;
  /** 循環長度（秒） */
  loopDurationSec: number;
  /** 循環長度（Samples） */
  loopLengthSamples: number;
  /** 推測的樂句重疊起點（Intro 結束位置，僅供視覺參考） */
  introEndSec: number;
  /** 頻譜結構平均相似度（0~1） */
  spectralSimilarity: number;
  /** 接點附近原始 PCM 波形相關係數（-1~1，商業母帶通常 > 0.98） */
  waveformCorrelation: number;
  /** 接點兩側音量增益比 rmsB / rmsA（越接近 1.0 越無音量落差） */
  gainRatio: number;
  /** 綜合品質分數（0~100） */
  confidenceScore: number;
  /** 建議的微交叉淡化毫秒數（波形極度吻合時為 0ms） */
  suggestedCrossfadeMs: number;
  /** 簡短說明標籤 */
  label: string;
}

/** 整首曲目的分析結果 */
export interface LoopAnalysisResult {
  sampleRate: number;
  totalSamples: number;
  durationSec: number;
  channels: number;
  /** 推測尾端 Fade-out 開始時間（秒），若無明顯漸弱則為 null */
  fadeOutStartSec: number | null;
  /** 推測最後可聽見聲音的時間（秒） */
  lastAudibleSec: number;
  /** 依推薦度排序的候選循環區間（Top-K） */
  candidates: LoopCandidate[];
  /** 分析耗時（毫秒） */
  elapsedMs: number;
}

/** 使用者儲存的單曲循環設定（會持久化至 localStorage / JSON） */
export interface SavedLoopPreset {
  /** 檔案識別指紋（檔名 + 大小 + 時長） */
  trackKey: string;
  fileName: string;
  sampleRate: number;
  durationSec: number;
  loopStartSample: number;
  loopEndSample: number;
  crossfadeMs: number;
  fadeOutStartSec: number | null;
  updatedAt: string;
}

/** 使用者自訂的曲目分類 */
export interface TrackCategory {
  id: string;
  name: string;
  color: string;
  createdAt: string;
}

/** 持久化儲存於本機的單一曲目紀錄 */
export interface PersistedTrackEntry {
  id: string;
  trackKey: string;
  name: string;
  fileSize: number;
  filePath?: string;
  /** Android App 內部儲存或瀏覽器 IndexedDB 的快取鍵值 */
  cachedAudioKey?: string;
  categoryId: string | null;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
}

/** 持久化儲存於本機的完整歌單與分類狀態 */
export interface LibraryState {
  version: number;
  categories: TrackCategory[];
  tracks: PersistedTrackEntry[];
  lastActiveTrackId: string | null;
  selectedCategoryFilter: string;
  updatedAt: string;
}

/** 播放清單內的曲目項目 */
export interface TrackItem {
  id: string;
  trackKey: string;
  name: string;
  fileSize: number;
  /** 所屬分類 ID（null 表示未分類） */
  categoryId: string | null;
  /** 瀏覽器 File 物件（網頁或拖放模式） */
  file?: File;
  /** Electron 本機檔案絕對路徑（按需讀取以節省記憶體） */
  filePath?: string;
  /** Android App 內部儲存或瀏覽器 IndexedDB 的快取鍵值 */
  cachedAudioKey?: string;
  status: 'idle' | 'decoding' | 'analyzing' | 'ready' | 'error';
  progress?: number;
  progressStage?: string;
  errorMessage?: string;
  durationSec?: number;
  sampleRate?: number;
  channels?: number;
  analysis?: LoopAnalysisResult;
  /** 目前啟用的循環設定（可由候選切換或手動微調） */
  activeLoopStartSample?: number;
  activeLoopEndSample?: number;
  activeCandidateId?: string;
  crossfadeMs: number;
}
