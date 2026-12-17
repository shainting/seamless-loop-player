import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import {
  AudioLines,
  BookmarkCheck,
  Check,
  Copy,
  Download,
  FolderOpen,
  FolderPlus,
  FolderUp,
  ListMusic,
  Lock,
  Magnet,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Scissors,
  SkipBack,
  SkipForward,
  Unlock,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type {
  LoopAnalysisResult,
  LoopCandidate,
  SavedLoopPreset,
  TrackCategory,
  TrackItem,
} from './types/audio';
import type { DesktopAudioFileEntry } from './types/desktop';
import type { WorkerAnalyzeRequest, WorkerAnalyzeResponse } from './audio/analyzerWorker';
import { snapLoopEndSample } from './audio/loopAnalyzer';
import {
  computeWaveformPeaks,
  SeamlessLoopPlayer,
  type PlaybackSnapshot,
  type WaveformPeaks,
} from './audio/seamlessPlayer';
import {
  buildOggTagSnippet,
  exportExtendedLoopWav,
  exportSeamlessLoopWav,
  triggerBlobDownload,
} from './audio/exporter';
import {
  deletePreset,
  exportPresetsAsJson,
  hydrateDesktopPresets,
  importPresetsFromFile,
  loadAllPresets,
  makeTrackKey,
  savePreset,
} from './storage/presetStorage';
import {
  hydrateLibraryState,
  pickNextCategoryColor,
  saveLibraryState,
  serializeTrackToEntry,
} from './storage/libraryStorage';
import {
  cacheImportedAudio,
  deleteCachedAudio,
  isNativeMobile,
  readCachedAudio,
  shareWavOnAndroid,
} from './storage/mobileAudioStore';
import {
  stopBackgroundPlaybackService,
  subscribeMediaRemoteActions,
  syncBackgroundPlaybackState,
} from './native/backgroundAudio';
import { WaveformView } from './components/WaveformView';
import { SeamInspector } from './components/SeamInspector';
import { PlaylistSidebar, TRACK_DRAG_MIME } from './components/PlaylistSidebar';
import { formatNumber, formatTime } from './utils/format';

const DEFAULT_SNAPSHOT: PlaybackSnapshot = {
  isPlaying: false,
  currentTimeSec: 0,
  currentSample: 0,
  durationSec: 0,
  loopCount: 0,
  loopEnabled: true,
  inLoopRegion: false,
};

interface FolderImportSuggestion {
  folderName: string;
  trackIds: string[];
}

export const App: React.FC = () => {
  const isElectron = Boolean(window.desktopApi?.isElectron);
  const isAndroidNative = isNativeMobile();

  const playerRef = useRef<SeamlessLoopPlayer | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const audioBufferCacheRef = useRef<Map<string, AudioBuffer>>(new Map());
  const peaksCacheRef = useRef<Map<string, WaveformPeaks>>(new Map());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const presetImportRef = useRef<HTMLInputElement | null>(null);
  const libraryHydratedRef = useRef(false);

  const [tracks, setTracks] = useState<TrackItem[]>([]);
  const [categories, setCategories] = useState<TrackCategory[]>([]);
  const [selectedCategoryFilter, setSelectedCategoryFilter] = useState<string>('all');
  const [activeTrackId, setActiveTrackId] = useState<string | null>(null);
  const [presets, setPresets] = useState<Record<string, SavedLoopPreset>>(() => loadAllPresets());
  const [folderSuggestion, setFolderSuggestion] = useState<FolderImportSuggestion | null>(null);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const [snapshot, setSnapshot] = useState<PlaybackSnapshot>(DEFAULT_SNAPSHOT);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [loopEnabled, setLoopEnabled] = useState(true);
  const [lockLoopLength, setLockLoopLength] = useState(true);
  const [leadInSec, setLeadInSec] = useState(3);
  const [isDragOver, setIsDragOver] = useState(false);

  // 匯出設定
  const [exportRepeats, setExportRepeats] = useState(2);
  const [exportFadeSec, setExportFadeSec] = useState(6);
  const [isExporting, setIsExporting] = useState(false);
  const [copiedSnippet, setCopiedSnippet] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const activeTrack = useMemo(
    () => tracks.find((t) => t.id === activeTrackId) ?? null,
    [tracks, activeTrackId],
  );

  // 目前分類篩選下的可切換曲目序列（供上一首／下一首與鎖屏按鈕使用）
  const filteredNavTracks = useMemo(() => {
    const validIds = new Set(categories.map((c) => c.id));
    return tracks.filter((t) => {
      const eff = t.categoryId && validIds.has(t.categoryId) ? t.categoryId : null;
      if (selectedCategoryFilter === 'all') return true;
      if (selectedCategoryFilter === 'uncategorized') return eff === null;
      return eff === selectedCategoryFilter;
    });
  }, [tracks, categories, selectedCategoryFilter]);

  const activeBuffer = activeTrack ? audioBufferCacheRef.current.get(activeTrack.id) ?? null : null;
  const activePeaks = activeTrack ? peaksCacheRef.current.get(activeTrack.id) ?? null : null;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
  }, []);

  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 3000);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  // 60fps 追蹤播放狀態
  useEffect(() => {
    let rafId = 0;
    const tick = () => {
      if (playerRef.current) {
        const next = playerRef.current.getSnapshot();
        setSnapshot((prev) => {
          if (
            prev.isPlaying === next.isPlaying &&
            Math.abs(prev.currentTimeSec - next.currentTimeSec) < 0.008 &&
            prev.loopCount === next.loopCount &&
            prev.loopEnabled === next.loopEnabled
          ) {
            return prev;
          }
          return next;
        });
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, []);

  // 同步音量與 Loop 開關至播放核心
  useEffect(() => {
    playerRef.current?.setVolume(muted ? 0 : volume);
  }, [volume, muted]);

  useEffect(() => {
    playerRef.current?.setLoopEnabled(loopEnabled);
  }, [loopEnabled]);

  // 同步系統媒體通知列與 Android 背景前景服務
  useEffect(() => {
    if (!activeTrack) {
      void stopBackgroundPlaybackService();
      return;
    }
    const subtitle = loopEnabled
      ? snapshot.loopCount > 0
        ? `無縫循環中 · 第 ${snapshot.loopCount + 1} 輪`
        : '無縫循環模式'
      : '原曲完整模式';
    void syncBackgroundPlaybackState({
      title: activeTrack.name,
      subtitle,
      isPlaying: snapshot.isPlaying,
    });
  }, [activeTrack, snapshot.isPlaying, snapshot.loopCount, loopEnabled]);

  // 只要歌單、分類、篩選或選中曲目變動，就持久化至本機 library.json / localStorage
  useEffect(() => {
    if (!libraryHydratedRef.current) return;
    const persistableTracks = tracks
      .filter((t) => Boolean(t.filePath || t.cachedAudioKey))
      .map(serializeTrackToEntry);

    saveLibraryState({
      version: 1,
      categories,
      tracks: persistableTracks,
      lastActiveTrackId: activeTrackId,
      selectedCategoryFilter,
      updatedAt: new Date().toISOString(),
    });
  }, [tracks, categories, activeTrackId, selectedCategoryFilter]);

  // 執行背景 Worker 分析
  const runWorkerAnalysis = useCallback(
    (trackId: string, buffer: AudioBuffer): Promise<LoopAnalysisResult> => {
      return new Promise((resolve, reject) => {
        if (!workerRef.current) {
          workerRef.current = new Worker(
            new URL('./audio/analyzerWorker.ts', import.meta.url),
            { type: 'module' },
          );
        }
        const worker = workerRef.current;
        const jobId = `${trackId}-${Date.now()}`;

        const handleMessage = (ev: MessageEvent<WorkerAnalyzeResponse>) => {
          const msg = ev.data;
          if (msg.jobId !== jobId) return;
          if (msg.type === 'progress') {
            setTracks((prev) =>
              prev.map((t) =>
                t.id === trackId
                  ? { ...t, progress: msg.payload.progress, progressStage: msg.payload.stage }
                  : t,
              ),
            );
          } else if (msg.type === 'done') {
            worker.removeEventListener('message', handleMessage);
            resolve(msg.payload);
          } else if (msg.type === 'error') {
            worker.removeEventListener('message', handleMessage);
            reject(new Error(msg.error));
          }
        };

        worker.addEventListener('message', handleMessage);

        const channels: Float32Array[] = [];
        const transferables: ArrayBuffer[] = [];
        const chCount = Math.min(2, buffer.numberOfChannels);
        for (let c = 0; c < chCount; c++) {
          const copy = new Float32Array(buffer.getChannelData(c));
          channels.push(copy);
          transferables.push(copy.buffer);
        }

        const req: WorkerAnalyzeRequest = {
          type: 'analyze',
          jobId,
          sampleRate: buffer.sampleRate,
          channels,
        };
        worker.postMessage(req, transferables);
      });
    },
    [],
  );

  // 寫入本機記憶
  const persistTrackLoop = useCallback(
    (track: TrackItem, startSample: number, endSample: number, crossfadeMs: number) => {
      if (!track.sampleRate || !track.durationSec) return;
      const preset: SavedLoopPreset = {
        trackKey: track.trackKey,
        fileName: track.name,
        sampleRate: track.sampleRate,
        durationSec: track.durationSec,
        loopStartSample: startSample,
        loopEndSample: endSample,
        crossfadeMs,
        fadeOutStartSec: track.analysis?.fadeOutStartSec ?? null,
        updatedAt: new Date().toISOString(),
      };
      const updated = savePreset(preset);
      setPresets(updated);
    },
    [],
  );

  // 載入並分析指定曲目
  const activateAndPrepareTrack = useCallback(
    async (track: TrackItem, forceReanalyze = false, autoPlayAfterLoad = false) => {
      setActiveTrackId(track.id);
      setMobileDrawerOpen(false);
      const player = playerRef.current;
      if (!player) return;

      let buffer = audioBufferCacheRef.current.get(track.id);

      if (!buffer) {
        setTracks((prev) =>
          prev.map((t) =>
            t.id === track.id
              ? { ...t, status: 'decoding', progress: 0, progressStage: '正在解碼音訊檔案...', errorMessage: undefined }
              : t,
          ),
        );

        try {
          let arrayBuf: ArrayBuffer;
          let size = track.fileSize;
          let cachedKey = track.cachedAudioKey;

          if (track.filePath && window.desktopApi) {
            const bytes = await window.desktopApi.readAudioFile(track.filePath);
            arrayBuf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
            size = bytes.byteLength;
          } else if (track.file) {
            arrayBuf = await track.file.arrayBuffer();
            size = track.file.size;
            // 自動快取至 Android App 內部儲存（或瀏覽器 IndexedDB），讓重開 App 可還原
            if (!cachedKey && !window.desktopApi) {
              try {
                cachedKey = await cacheImportedAudio(track.id, track.name, arrayBuf);
              } catch {
                // 儲存空間不足時仍可當次播放
              }
            }
          } else if (cachedKey) {
            const restored = await readCachedAudio(cachedKey);
            if (!restored) {
              throw new Error('內部快取音檔已遺失，請重新匯入此曲目');
            }
            arrayBuf = restored;
            size = restored.byteLength;
          } else {
            throw new Error('找不到本機音檔（檔案可能已移動或刪除）');
          }

          const decodedBuffer = await player.decodeArrayBuffer(arrayBuf);
          buffer = decodedBuffer;
          audioBufferCacheRef.current.set(track.id, decodedBuffer);
          peaksCacheRef.current.set(track.id, computeWaveformPeaks(decodedBuffer, 1800));

          const resolvedKey = makeTrackKey(track.name, size);
          track = {
            ...track,
            fileSize: size,
            trackKey: resolvedKey,
            cachedAudioKey: cachedKey,
            durationSec: decodedBuffer.duration,
            sampleRate: decodedBuffer.sampleRate,
            channels: decodedBuffer.numberOfChannels,
          };

          setTracks((prev) =>
            prev.map((t) =>
              t.id === track.id
                ? {
                    ...t,
                    fileSize: size,
                    trackKey: resolvedKey,
                    cachedAudioKey: cachedKey,
                    durationSec: decodedBuffer.duration,
                    sampleRate: decodedBuffer.sampleRate,
                    channels: decodedBuffer.numberOfChannels,
                  }
                : t,
            ),
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : '音檔解碼失敗';
          setTracks((prev) =>
            prev.map((t) =>
              t.id === track.id ? { ...t, status: 'error', errorMessage: msg } : t,
            ),
          );
          return;
        }
      }

      const savedPreset = !forceReanalyze ? loadAllPresets()[track.trackKey] : undefined;

      if (!forceReanalyze && track.analysis && track.activeLoopStartSample !== undefined && track.activeLoopEndSample !== undefined) {
        player.loadBuffer(buffer, track.activeLoopStartSample, track.activeLoopEndSample, track.crossfadeMs);
        setSnapshot(player.getSnapshot());
        if (autoPlayAfterLoad) {
          await player.play(0);
        }
        return;
      }

      const initStart = savedPreset && savedPreset.loopEndSample <= buffer.length ? savedPreset.loopStartSample : 0;
      const initEnd = savedPreset && savedPreset.loopEndSample <= buffer.length ? savedPreset.loopEndSample : buffer.length;
      const initFade = savedPreset ? savedPreset.crossfadeMs : 0;
      player.loadBuffer(buffer, initStart, initEnd, initFade);
      setSnapshot(player.getSnapshot());
      if (autoPlayAfterLoad) {
        await player.play(0);
      }

      setTracks((prev) =>
        prev.map((t) =>
          t.id === track.id
            ? {
                ...t,
                status: 'analyzing',
                progress: 5,
                progressStage: savedPreset ? '已套用記憶點，正在背景補全候選區間...' : '啟動自動 Loop 偵測...',
                activeLoopStartSample: initStart,
                activeLoopEndSample: initEnd,
                crossfadeMs: initFade,
              }
            : t,
        ),
      );

      try {
        const analysis = await runWorkerAnalysis(track.id, buffer);
        const topCandidate: LoopCandidate | undefined = analysis.candidates[0];

        let chosenStart = topCandidate ? topCandidate.loopStartSample : 0;
        let chosenEnd = topCandidate ? topCandidate.loopEndSample : buffer.length;
        let chosenFade = topCandidate ? topCandidate.suggestedCrossfadeMs : 0;
        let chosenCandId: string | undefined = topCandidate?.id;

        if (savedPreset && savedPreset.loopEndSample <= buffer.length) {
          chosenStart = savedPreset.loopStartSample;
          chosenEnd = savedPreset.loopEndSample;
          chosenFade = savedPreset.crossfadeMs;
          chosenCandId = undefined;
        } else if (topCandidate) {
          const updatedTrack: TrackItem = {
            ...track,
            durationSec: buffer.duration,
            sampleRate: buffer.sampleRate,
            analysis,
          };
          persistTrackLoop(updatedTrack, chosenStart, chosenEnd, chosenFade);
        }

        setTracks((prev) =>
          prev.map((t) =>
            t.id === track.id
              ? {
                  ...t,
                  status: 'ready',
                  progress: 100,
                  progressStage: '分析完成',
                  analysis,
                  activeLoopStartSample: chosenStart,
                  activeLoopEndSample: chosenEnd,
                  activeCandidateId: chosenCandId,
                  crossfadeMs: chosenFade,
                }
              : t,
          ),
        );

        setActiveTrackId((currentActive) => {
          if (currentActive === track.id) {
            player.setLoopPoints(chosenStart, chosenEnd, chosenFade);
          }
          return currentActive;
        });

        if (savedPreset) {
          showToast(`已套用記憶的 Loop 點：${track.name}`);
        } else if (topCandidate) {
          showToast(
            `自動分析完成（${analysis.elapsedMs}ms）：匹配度 ${topCandidate.confidenceScore} 分`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '分析失敗';
        setTracks((prev) =>
          prev.map((t) =>
            t.id === track.id ? { ...t, status: 'error', errorMessage: msg } : t,
          ),
        );
      }
    },
    [persistTrackLoop, runWorkerAnalysis, showToast],
  );

  // 初始化播放器、本機記憶與還原上次匯入的歌單和分類
  useEffect(() => {
    const player = new SeamlessLoopPlayer();
    playerRef.current = player;

    let cancelled = false;
    void (async () => {
      const [mergedPresets, savedLib] = await Promise.all([
        hydrateDesktopPresets(),
        hydrateLibraryState(),
      ]);
      if (cancelled) return;

      setPresets(mergedPresets);
      setCategories(savedLib.categories);

      const validCategoryIds = new Set(savedLib.categories.map((c) => c.id));
      const restoredFilter =
        savedLib.selectedCategoryFilter === 'all' ||
        savedLib.selectedCategoryFilter === 'uncategorized' ||
        validCategoryIds.has(savedLib.selectedCategoryFilter)
          ? savedLib.selectedCategoryFilter
          : 'all';
      setSelectedCategoryFilter(restoredFilter);

      const restoredTracks: TrackItem[] = savedLib.tracks.map((entry) => {
        const preset = mergedPresets[entry.trackKey];
        return {
          id: entry.id,
          trackKey: entry.trackKey,
          name: entry.name,
          fileSize: entry.fileSize,
          filePath: entry.filePath,
          cachedAudioKey: entry.cachedAudioKey,
          categoryId:
            entry.categoryId && validCategoryIds.has(entry.categoryId)
              ? entry.categoryId
              : null,
          status: 'idle',
          durationSec: entry.durationSec ?? preset?.durationSec,
          sampleRate: entry.sampleRate ?? preset?.sampleRate,
          channels: entry.channels,
          activeLoopStartSample: preset?.loopStartSample,
          activeLoopEndSample: preset?.loopEndSample,
          crossfadeMs: preset?.crossfadeMs ?? 0,
        };
      });

      setTracks(restoredTracks);
      libraryHydratedRef.current = true;

      if (restoredTracks.length > 0) {
        const target =
          restoredTracks.find((t) => t.id === savedLib.lastActiveTrackId) ?? restoredTracks[0];
        if (target && (target.filePath || target.cachedAudioKey)) {
          void activateAndPrepareTrack(target);
        }
      }
    })();

    return () => {
      cancelled = true;
      player.dispose();
      workerRef.current?.terminate();
      void stopBackgroundPlaybackService();
    };
  }, [activateAndPrepareTrack]);

  // Android 返回鍵處理：先收合抽屜，否則縮到背景繼續播歌不中斷
  useEffect(() => {
    if (!isAndroidNative) return;
    let disposed = false;
    let handle: { remove: () => Promise<void> } | null = null;

    void CapacitorApp.addListener('backButton', () => {
      if (mobileDrawerOpen) {
        setMobileDrawerOpen(false);
        return;
      }
      if (playerRef.current?.getSnapshot().isPlaying) {
        void CapacitorApp.minimizeApp();
      } else {
        void CapacitorApp.exitApp();
      }
    }).then((h) => {
      if (disposed) {
        void h.remove();
      } else {
        handle = h;
      }
    });

    return () => {
      disposed = true;
      if (handle) void handle.remove();
    };
  }, [isAndroidNative, mobileDrawerOpen]);

  // 取得目前匯入新曲目時應套用的預設分類
  const getDefaultCategoryForImport = useCallback((): string | null => {
    if (
      selectedCategoryFilter !== 'all' &&
      selectedCategoryFilter !== 'uncategorized' &&
      categories.some((c) => c.id === selectedCategoryFilter)
    ) {
      return selectedCategoryFilter;
    }
    return null;
  }, [categories, selectedCategoryFilter]);

  // 分類 CRUD
  const handleCreateCategory = useCallback(
    (name: string, color?: string): TrackCategory | null => {
      const trimmed = name.trim();
      if (!trimmed) return null;
      const existing = categories.find((c) => c.name.toLowerCase() === trimmed.toLowerCase());
      if (existing) {
        showToast(`分類「${existing.name}」已存在`);
        return existing;
      }
      const created: TrackCategory = {
        id: `cat-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: trimmed,
        color: color ?? pickNextCategoryColor(categories),
        createdAt: new Date().toISOString(),
      };
      setCategories((prev) => [...prev, created]);
      showToast(`已建立分類「${created.name}」`);
      return created;
    },
    [categories, showToast],
  );

  const handleRenameCategory = useCallback(
    (categoryId: string, newName: string) => {
      const trimmed = newName.trim();
      if (!trimmed) return;
      setCategories((prev) =>
        prev.map((c) => (c.id === categoryId ? { ...c, name: trimmed } : c)),
      );
      showToast(`已將分類重新命名為「${trimmed}」`);
    },
    [showToast],
  );

  const handleDeleteCategory = useCallback(
    (categoryId: string) => {
      const target = categories.find((c) => c.id === categoryId);
      setCategories((prev) => prev.filter((c) => c.id !== categoryId));
      setTracks((prev) =>
        prev.map((t) => (t.categoryId === categoryId ? { ...t, categoryId: null } : t)),
      );
      if (selectedCategoryFilter === categoryId) {
        setSelectedCategoryFilter('all');
      }
      if (target) {
        showToast(`已刪除分類「${target.name}」（原有曲目已保留為未分類）`);
      }
    },
    [categories, selectedCategoryFilter, showToast],
  );

  const handleAssignTracksCategory = useCallback(
    (trackIds: string[], categoryId: string | null) => {
      if (trackIds.length === 0) return;
      const idSet = new Set(trackIds);
      setTracks((prev) =>
        prev.map((t) => (idSet.has(t.id) ? { ...t, categoryId } : t)),
      );
      const catName =
        categoryId === null
          ? '未分類'
          : categories.find((c) => c.id === categoryId)?.name ?? '指定分類';
      showToast(`已將 ${trackIds.length} 首曲目移至「${catName}」`);
    },
    [categories, showToast],
  );

  // 加入 Electron 本機路徑清單
  const addDesktopEntries = useCallback(
    (entries: DesktopAudioFileEntry[], folderName?: string) => {
      if (entries.length === 0) {
        showToast('未在選取項目中找到支援的音訊檔案');
        return;
      }
      const targetCatId = getDefaultCategoryForImport();
      const existingByPath = new Map(
        tracks.filter((t) => t.filePath).map((t) => [t.filePath!, t]),
      );

      const addedItems: TrackItem[] = [];
      const affectedIds: string[] = [];

      for (let idx = 0; idx < entries.length; idx++) {
        const entry = entries[idx];
        const dup = existingByPath.get(entry.filePath);
        if (dup) {
          affectedIds.push(dup.id);
          continue;
        }
        const item: TrackItem = {
          id: `track-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          trackKey: makeTrackKey(entry.name, entry.size),
          name: entry.name,
          fileSize: entry.size,
          filePath: entry.filePath,
          categoryId: targetCatId,
          status: 'idle',
          crossfadeMs: 0,
        };
        addedItems.push(item);
        affectedIds.push(item.id);
      }

      if (addedItems.length > 0) {
        setTracks((prev) => [...prev, ...addedItems]);
      }

      const firstToActivate = addedItems[0] ?? existingByPath.get(entries[0].filePath);
      if (firstToActivate) {
        void activateAndPrepareTrack(firstToActivate);
      }

      if (folderName && targetCatId === null && affectedIds.length > 0) {
        setFolderSuggestion({ folderName, trackIds: affectedIds });
      } else {
        setFolderSuggestion(null);
      }

      if (addedItems.length > 0) {
        showToast(
          addedItems.length > 1
            ? `已匯入 ${addedItems.length} 首新曲目至播放清單`
            : `已匯入：${addedItems[0].name}`,
        );
      } else {
        showToast('選取的曲目已在播放清單中');
      }
    },
    [activateAndPrepareTrack, getDefaultCategoryForImport, showToast, tracks],
  );

  // 新增 Android / 網頁 File 物件清單，並自動寫入內部快取讓重開 App 可還原
  const addFiles = useCallback(
    async (files: FileList | File[]) => {
      const audioFiles = Array.from(files).filter((f) =>
        f.type.startsWith('audio/') || /\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i.test(f.name),
      );
      if (audioFiles.length === 0) {
        showToast('請選擇支援的音訊檔案（MP3 / WAV / FLAC / OGG / M4A）');
        return;
      }

      const collator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });
      audioFiles.sort((a, b) => collator.compare(a.name, b.name));

      const targetCatId = getDefaultCategoryForImport();
      const existingKeys = new Set(tracks.map((t) => t.trackKey));

      const newItems: TrackItem[] = [];
      for (let idx = 0; idx < audioFiles.length; idx++) {
        const file = audioFiles[idx];
        const key = makeTrackKey(file.name, file.size);
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);

        const id = `track-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
        newItems.push({
          id,
          trackKey: key,
          name: file.name,
          fileSize: file.size,
          file,
          categoryId: targetCatId,
          status: 'idle',
          crossfadeMs: 0,
        });
      }

      if (newItems.length === 0) {
        showToast('選取的曲目已在播放清單中');
        return;
      }

      setTracks((prev) => [...prev, ...newItems]);
      void activateAndPrepareTrack(newItems[0]);

      if (newItems.length > 1) {
        showToast(`已匯入 ${newItems.length} 首曲目，正在背景快取供離線記憶...`);
      }

      // 背景將其餘匯入的曲目也寫入 App 內部儲存（第 0 首已由 activateAndPrepareTrack 寫入）
      for (let i = 1; i < newItems.length; i++) {
        const item = newItems[i];
        if (!item.file) continue;
        try {
          const ab = await item.file.arrayBuffer();
          const cachedKey = await cacheImportedAudio(item.id, item.name, ab);
          setTracks((prev) =>
            prev.map((t) => (t.id === item.id ? { ...t, cachedAudioKey: cachedKey } : t)),
          );
        } catch {
          // 忽略單檔快取錯誤
        }
      }
    },
    [activateAndPrepareTrack, getDefaultCategoryForImport, showToast, tracks],
  );

  // 開啟音檔
  const handleOpenFilesClick = async () => {
    if (window.desktopApi) {
      const entries = await window.desktopApi.openFiles();
      if (entries.length > 0) addDesktopEntries(entries);
    } else {
      fileInputRef.current?.click();
    }
  };

  // 開啟專輯資料夾
  const handleOpenFolderClick = async () => {
    if (window.desktopApi) {
      const result = await window.desktopApi.openFolder();
      if (result && result.entries.length > 0) {
        addDesktopEntries(result.entries, result.folderName);
      } else if (result) {
        showToast('此資料夾內找不到支援的音訊檔案');
      }
    } else if (isAndroidNative) {
      // Android WebView 不支援 webkitdirectory，改開多選音檔選擇器
      fileInputRef.current?.click();
    } else {
      folderInputRef.current?.click();
    }
  };

  // 套用「依資料夾名稱自動建分類」建議
  const handleAcceptFolderSuggestion = () => {
    if (!folderSuggestion) return;
    const cat = handleCreateCategory(folderSuggestion.folderName);
    if (cat) {
      handleAssignTracksCategory(folderSuggestion.trackIds, cat.id);
      setSelectedCategoryFilter(cat.id);
    }
    setFolderSuggestion(null);
  };

  // 處理外部檔案／資料夾拖放
  const handleDropFiles = async (fileList: FileList) => {
    if (window.desktopApi) {
      const rawPaths = Array.from(fileList)
        .map((f) => window.desktopApi!.getPathForFile(f))
        .filter((p) => p.length > 0);
      if (rawPaths.length > 0) {
        const expanded = await window.desktopApi.expandPaths(rawPaths);
        const folderHint =
          rawPaths.length === 1 && expanded.length > 1
            ? rawPaths[0].split(/[\\/]/).filter(Boolean).pop()
            : undefined;
        addDesktopEntries(expanded, folderHint);
        return;
      }
    }
    await addFiles(fileList);
  };

  // 更新目前曲目的 Loop 點與 Crossfade
  const updateActiveLoop = useCallback(
    (newStartSample: number, newEndSample: number, newCrossfadeMs?: number, candidateId?: string) => {
      if (!activeTrack || !activeBuffer) return;
      const sr = activeBuffer.sampleRate;
      const total = activeBuffer.length;
      const clampedStart = Math.max(0, Math.min(total - Math.round(sr * 0.5), Math.round(newStartSample)));
      const clampedEnd = Math.max(clampedStart + Math.round(sr * 0.5), Math.min(total, Math.round(newEndSample)));
      const fade = newCrossfadeMs ?? activeTrack.crossfadeMs;

      playerRef.current?.setLoopPoints(clampedStart, clampedEnd, fade);
      setTracks((prev) =>
        prev.map((t) =>
          t.id === activeTrack.id
            ? {
                ...t,
                activeLoopStartSample: clampedStart,
                activeLoopEndSample: clampedEnd,
                crossfadeMs: fade,
                activeCandidateId: candidateId,
              }
            : t,
        ),
      );
      persistTrackLoop(activeTrack, clampedStart, clampedEnd, fade);
    },
    [activeBuffer, activeTrack, persistTrackLoop],
  );

  // 微調 Start 或 End（毫秒）
  const nudgeLoopPoint = (target: 'start' | 'end', deltaMs: number) => {
    if (!activeTrack || !activeBuffer) return;
    const sr = activeBuffer.sampleRate;
    const curStart = activeTrack.activeLoopStartSample ?? 0;
    const curEnd = activeTrack.activeLoopEndSample ?? activeBuffer.length;
    const deltaSamples = Math.round((deltaMs / 1000) * sr);

    if (lockLoopLength) {
      const len = curEnd - curStart;
      const nextStart = Math.max(0, Math.min(activeBuffer.length - len, curStart + deltaSamples));
      updateActiveLoop(nextStart, nextStart + len);
    } else if (target === 'start') {
      updateActiveLoop(curStart + deltaSamples, curEnd);
    } else {
      updateActiveLoop(curStart, curEnd + deltaSamples);
    }
  };

  // 一鍵吸附最佳波形接縫（Snap LoopEnd）
  const handleSnapSeam = () => {
    if (!activeTrack || !activeBuffer) return;
    const curStart = activeTrack.activeLoopStartSample ?? 0;
    const curEnd = activeTrack.activeLoopEndSample ?? activeBuffer.length;
    const chData: Float32Array[] = [];
    for (let c = 0; c < Math.min(2, activeBuffer.numberOfChannels); c++) {
      chData.push(activeBuffer.getChannelData(c));
    }
    const { snappedEndSample, correlation } = snapLoopEndSample(
      chData,
      activeBuffer.sampleRate,
      curStart,
      curEnd,
      60,
    );
    const diffSamples = snappedEndSample - curEnd;
    const suggestedFade = correlation >= 0.95 ? 0 : activeTrack.crossfadeMs;
    updateActiveLoop(curStart, snappedEndSample, suggestedFade);
    showToast(
      `已自動吸附接縫（移動 ${diffSamples >= 0 ? '+' : ''}${diffSamples} samples，波形相關度 ${(correlation * 100).toFixed(2)}%）`,
    );
  };

  // 套用候選區間
  const handleSelectCandidate = (cand: LoopCandidate) => {
    updateActiveLoop(
      cand.loopStartSample,
      cand.loopEndSample,
      cand.suggestedCrossfadeMs,
      cand.id,
    );
    showToast(`已切換候選區間（${formatTime(cand.loopStartSec, true)} → ${formatTime(cand.loopEndSec, true)}）`);
  };

  // 播放與上下首切換
  const handleTogglePlay = useCallback(() => {
    const player = playerRef.current;
    if (!player || !activeBuffer) return;
    if (player.getSnapshot().isPlaying) {
      player.pause();
    } else {
      void player.play();
    }
  }, [activeBuffer]);

  const handleRestartIntro = useCallback(() => {
    if (!playerRef.current || !activeBuffer) return;
    void playerRef.current.play(0);
  }, [activeBuffer]);

  const handlePreviewSeam = useCallback(() => {
    if (!playerRef.current || !activeBuffer) return;
    setLoopEnabled(true);
    void playerRef.current.previewLoopSeam(leadInSec);
  }, [activeBuffer, leadInSec]);

  const handleStepTrack = useCallback(
    (delta: 1 | -1) => {
      const list = filteredNavTracks.length > 0 ? filteredNavTracks : tracks;
      if (list.length <= 1) return;
      const curIdx = list.findIndex((t) => t.id === activeTrackId);
      const nextIdx =
        curIdx < 0 ? 0 : (curIdx + delta + list.length) % list.length;
      const shouldAutoPlay = Boolean(playerRef.current?.getSnapshot().isPlaying);
      void activateAndPrepareTrack(list[nextIdx], false, shouldAutoPlay);
    },
    [activateAndPrepareTrack, activeTrackId, filteredNavTracks, tracks],
  );

  // 監聽鎖屏／通知列媒體控制按鈕事件
  useEffect(() => {
    return subscribeMediaRemoteActions((action) => {
      const player = playerRef.current;
      if (action === 'play') {
        void player?.play();
      } else if (action === 'pause') {
        player?.pause();
      } else if (action === 'stop') {
        player?.pause();
        void stopBackgroundPlaybackService();
      } else if (action === 'next') {
        handleStepTrack(1);
      } else if (action === 'previous') {
        handleStepTrack(-1);
      }
    });
  }, [handleStepTrack]);

  // 鍵盤快捷鍵（Space 播放暫停、P 試聽接點）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        handleTogglePlay();
      } else if (e.key === 'p' || e.key === 'P') {
        e.preventDefault();
        handlePreviewSeam();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handlePreviewSeam, handleTogglePlay]);

  // 儲存 WAV Blob（Electron 原生另存 / Android 原生分享儲存 / 網頁下載）
  const saveWavBlob = async (blob: Blob, defaultName: string, successLabel: string) => {
    if (window.desktopApi) {
      const ab = await blob.arrayBuffer();
      const res = await window.desktopApi.saveWav(defaultName, new Uint8Array(ab));
      if (res.saved && res.filePath) {
        showToast(`${successLabel}：${res.filePath}`);
      }
    } else if (isAndroidNative) {
      await shareWavOnAndroid(blob, defaultName);
      showToast(`${successLabel}（已開啟系統儲存／分享）`);
    } else {
      triggerBlobDownload(blob, defaultName);
      showToast(successLabel);
    }
  };

  const handleExportSeamlessWav = () => {
    if (!activeTrack || !activeBuffer) return;
    const startS = activeTrack.activeLoopStartSample ?? 0;
    const endS = activeTrack.activeLoopEndSample ?? activeBuffer.length;
    setIsExporting(true);
    setTimeout(() => {
      void (async () => {
        try {
          const blob = exportSeamlessLoopWav(activeBuffer, startS, endS, {
            crossfadeMs: activeTrack.crossfadeMs,
            title: activeTrack.name,
          });
          const base = activeTrack.name.replace(/\.[^.]+$/, '');
          await saveWavBlob(blob, `${base}_seamless_loop.wav`, '已匯出無縫循環母帶 WAV');
        } finally {
          setIsExporting(false);
        }
      })();
    }, 30);
  };

  const handleExportExtendedWav = () => {
    if (!activeTrack || !activeBuffer) return;
    const startS = activeTrack.activeLoopStartSample ?? 0;
    const endS = activeTrack.activeLoopEndSample ?? activeBuffer.length;
    setIsExporting(true);
    setTimeout(() => {
      void (async () => {
        try {
          const blob = exportExtendedLoopWav(activeBuffer, startS, endS, {
            repeatCount: exportRepeats,
            fadeOutSec: exportFadeSec,
            crossfadeMs: activeTrack.crossfadeMs,
            title: activeTrack.name,
          });
          const base = activeTrack.name.replace(/\.[^.]+$/, '');
          await saveWavBlob(blob, `${base}_${exportRepeats}loops.wav`, `已匯出 ${exportRepeats} 輪延長版 WAV`);
        } finally {
          setIsExporting(false);
        }
      })();
    }, 30);
  };

  // 移除單首或多首曲目（同步釋放內部音檔快取）
  const handleRemoveTracks = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      const idSet = new Set(ids);
      for (const t of tracks) {
        if (idSet.has(t.id) && t.cachedAudioKey) {
          void deleteCachedAudio(t.cachedAudioKey);
        }
      }
      for (const id of ids) {
        audioBufferCacheRef.current.delete(id);
        peaksCacheRef.current.delete(id);
      }
      if (activeTrackId && idSet.has(activeTrackId)) {
        playerRef.current?.stop();
        setActiveTrackId(null);
      }
      setTracks((prev) => prev.filter((t) => !idSet.has(t.id)));
      showToast(ids.length > 1 ? `已從清單移除 ${ids.length} 首曲目` : '已從清單移除曲目');
    },
    [activeTrackId, showToast, tracks],
  );

  // 清除記憶並重新自動分析
  const handleResetAndReanalyze = () => {
    if (!activeTrack) return;
    const nextPresets = deletePreset(activeTrack.trackKey);
    setPresets(nextPresets);
    void activateAndPrepareTrack(activeTrack, true);
  };

  // 匯出 / 匯入記憶設定 JSON
  const handleExportPresetsJson = () => {
    const blob = exportPresetsAsJson(presets);
    triggerBlobDownload(blob, 'bgm_loop_presets.json');
    showToast(`已匯出 ${Object.keys(presets).length} 筆曲目 Loop 記憶設定`);
  };

  const handleImportPresetsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const merged = await importPresetsFromFile(file);
      setPresets(merged);
      showToast(`已成功匯入設定（目前共 ${Object.keys(merged).length} 筆記憶）`);
    } catch {
      showToast('匯入失敗：JSON 格式不正確');
    } finally {
      e.target.value = '';
    }
  };

  const sr = activeTrack?.sampleRate ?? 44100;
  const curStartSample = activeTrack?.activeLoopStartSample ?? 0;
  const curEndSample = activeTrack?.activeLoopEndSample ?? (activeBuffer?.length ?? 0);
  const curStartSec = curStartSample / sr;
  const curEndSec = curEndSample / sr;
  const curLoopLenSec = Math.max(0, curEndSec - curStartSec);
  const isPresetSaved = activeTrack ? Boolean(presets[activeTrack.trackKey]) : false;
  const progressPct =
    activeTrack?.durationSec && activeTrack.durationSec > 0
      ? Math.min(100, (snapshot.currentTimeSec / activeTrack.durationSec) * 100)
      : 0;

  const oggSnippet = useMemo(() => {
    if (!activeTrack || curEndSample <= curStartSample) return '';
    return buildOggTagSnippet(activeTrack.name, curStartSample, curEndSample, sr);
  }, [activeTrack, curEndSample, curStartSample, sr]);

  return (
    <div
      className={`app-shell ${isDragOver ? 'drag-over' : ''} ${activeTrack ? 'has-mobile-bar' : ''}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(TRACK_DRAG_MIME)) return;
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDragOver(false);
      }}
      onDrop={(e) => {
        if (e.dataTransfer.types.includes(TRACK_DRAG_MIME)) return;
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length) {
          void handleDropFiles(e.dataTransfer.files);
        }
      }}
    >
      {/* 頂部導覽列 */}
      <header className="topbar">
        <div className="brand">
          <button
            className="btn btn-secondary mobile-drawer-toggle"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label="開啟播放清單與分類"
          >
            <ListMusic size={17} />
            <span>歌單 ({tracks.length})</span>
          </button>

          <div className="brand-icon">
            <AudioLines size={20} />
          </div>
          <div>
            <h1>
              無縫循環播放器
              {isElectron && <span className="desktop-pill">Desktop</span>}
              {isAndroidNative && <span className="desktop-pill">Android</span>}
            </h1>
            <p className="brand-sub">自動偵測 Intro + Loop Body · Sample 級精準無縫循環 · 歌單與分類本機記憶</p>
          </div>
        </div>

        <div className="topbar-actions">
          {!isAndroidNative && (
            <button className="btn btn-accent desktop-only-btn" onClick={() => void handleOpenFolderClick()}>
              <FolderOpen size={15} />
              <span className="btn-label-full">開啟專輯資料夾</span>
            </button>
          )}
          <button className="btn btn-primary" onClick={() => void handleOpenFilesClick()}>
            <FolderUp size={15} />
            <span>匯入音檔</span>
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.flac,.ogg,.m4a,.opus"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            webkitdirectory=""
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) void addFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            className="btn btn-ghost desktop-only-btn"
            onClick={handleExportPresetsJson}
            title="將所有記憶的 Loop 點匯出為 JSON 備份"
          >
            <Download size={15} />
            匯出設定 ({Object.keys(presets).length})
          </button>
          <button
            className="btn btn-ghost desktop-only-btn"
            onClick={() => presetImportRef.current?.click()}
            title="匯入先前備份的 Loop 點 JSON 設定"
          >
            <Upload size={15} />
            匯入設定
          </button>
          <input
            ref={presetImportRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(e) => void handleImportPresetsJson(e)}
          />
        </div>
      </header>

      {/* 資料夾匯入一鍵建分類提示條 */}
      {folderSuggestion && (
        <div className="folder-suggest-banner">
          <span>
            剛從資料夾 <strong>「{folderSuggestion.folderName}」</strong> 匯入 {folderSuggestion.trackIds.length} 首曲目，要建立同名分類並一次歸類嗎？
          </span>
          <div className="folder-suggest-actions">
            <button className="btn btn-xs btn-accent" onClick={handleAcceptFolderSuggestion}>
              <FolderPlus size={12} /> 建立「{folderSuggestion.folderName}」分類
            </button>
            <button className="icon-btn-subtle" onClick={() => setFolderSuggestion(null)} title="關閉提示">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 手機抽屜遮罩 */}
      {mobileDrawerOpen && (
        <div
          className="drawer-backdrop"
          onClick={() => setMobileDrawerOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* 主體雙欄（手機上側邊欄轉為左滑抽屜） */}
      <div className="main-layout">
        <div className={`sidebar-container ${mobileDrawerOpen ? 'is-open' : ''}`}>
          <div className="mobile-drawer-header">
            <span>分類與播放清單</span>
            <button
              className="icon-btn"
              onClick={() => setMobileDrawerOpen(false)}
              aria-label="關閉清單"
            >
              <X size={18} />
            </button>
          </div>
          <PlaylistSidebar
            tracks={tracks}
            categories={categories}
            selectedCategoryFilter={selectedCategoryFilter}
            activeTrackId={activeTrackId}
            presets={presets}
            onSelectCategoryFilter={setSelectedCategoryFilter}
            onCreateCategory={handleCreateCategory}
            onRenameCategory={handleRenameCategory}
            onDeleteCategory={handleDeleteCategory}
            onAssignTracksCategory={handleAssignTracksCategory}
            onRemoveTracks={handleRemoveTracks}
            onSelectTrack={(t) => void activateAndPrepareTrack(t)}
            onOpenFiles={() => void handleOpenFilesClick()}
            onOpenFolder={() => void handleOpenFolderClick()}
          />
        </div>

        {/* 右側：波形、控制列、微調與候選、匯出 */}
        <main className="workspace">
          {!activeTrack ? (
            <section className="hero-empty">
              <div className="hero-card">
                <AudioLines size={44} className="hero-icon" />
                <h2>歡迎使用無縫循環播放器</h2>
                <p>
                  匯入音檔即可自動分析 <strong>Intro → Loop Body</strong>，避開商業專輯尾端的 Fade-out，
                  並自動記住你的歌單、自訂分類與每首曲目的循環點。
                </p>
                <div className="hero-actions">
                  {!isAndroidNative && (
                    <button className="btn btn-accent btn-lg" onClick={() => void handleOpenFolderClick()}>
                      <FolderOpen size={17} /> 開啟專輯資料夾
                    </button>
                  )}
                  <button className="btn btn-primary btn-lg" onClick={() => void handleOpenFilesClick()}>
                    <FolderUp size={17} /> 選擇音檔匯入
                  </button>
                </div>
              </div>
            </section>
          ) : (
            <>
              {/* 曲目狀態與波形卡片 */}
              <section className="card">
                <div className="track-header">
                  <div>
                    <h2 className="active-title">{activeTrack.name}</h2>
                    <div className="active-specs">
                      {activeTrack.sampleRate && <span>{activeTrack.sampleRate} Hz</span>}
                      {activeTrack.channels && <span>{activeTrack.channels === 2 ? '立體聲' : `${activeTrack.channels} 聲道`}</span>}
                      {activeTrack.durationSec && <span>總長 {formatTime(activeTrack.durationSec, true)}</span>}
                      {activeTrack.analysis && (
                        <span>分析耗時 {activeTrack.analysis.elapsedMs} ms</span>
                      )}
                      {isPresetSaved && (
                        <span className="saved-pill">
                          <BookmarkCheck size={13} /> 已自動記憶設定
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={handleResetAndReanalyze}
                    disabled={activeTrack.status === 'decoding' || activeTrack.status === 'analyzing'}
                    title="清除本曲記憶點並重新執行自動分析"
                  >
                    <RefreshCw size={14} /> 重新自動分析
                  </button>
                </div>

                {(activeTrack.status === 'decoding' || activeTrack.status === 'analyzing') && (
                  <div className="progress-banner">
                    <div className="progress-text">
                      <span>{activeTrack.progressStage ?? '處理中...'}</span>
                      <span>{activeTrack.progress ?? 0}%</span>
                    </div>
                    <div className="progress-bar">
                      <div className="progress-fill" style={{ width: `${activeTrack.progress ?? 10}%` }} />
                    </div>
                  </div>
                )}

                {activeTrack.status === 'error' && (
                  <div className="error-banner">無法處理此音檔：{activeTrack.errorMessage}</div>
                )}

                <WaveformView
                  peaks={activePeaks}
                  durationSec={activeTrack.durationSec ?? 0}
                  sampleRate={sr}
                  currentTimeSec={snapshot.currentTimeSec}
                  loopStartSample={curStartSample}
                  loopEndSample={curEndSample}
                  fadeOutStartSec={activeTrack.analysis?.fadeOutStartSec ?? null}
                  introEndSec={activeTrack.analysis?.candidates[0]?.introEndSec}
                  loopEnabled={loopEnabled}
                  onSeek={(sec) => playerRef.current?.seek(sec)}
                  onChangeLoopSamples={(s, e) => updateActiveLoop(s, e)}
                />

                {/* 播放控制列 */}
                <div className="transport-bar">
                  <div className="transport-left">
                    <button
                      className="btn btn-secondary btn-icon-square"
                      onClick={() => handleStepTrack(-1)}
                      disabled={tracks.length <= 1}
                      title="上一首"
                    >
                      <SkipBack size={16} />
                    </button>

                    <button
                      className="btn-play"
                      onClick={handleTogglePlay}
                      disabled={!activeBuffer}
                      title="播放 / 暫停 (Space)"
                    >
                      {snapshot.isPlaying ? <Pause size={20} /> : <Play size={20} />}
                    </button>

                    <button
                      className="btn btn-secondary btn-icon-square"
                      onClick={() => handleStepTrack(1)}
                      disabled={tracks.length <= 1}
                      title="下一首"
                    >
                      <SkipForward size={16} />
                    </button>

                    <button
                      className="btn btn-secondary"
                      onClick={handleRestartIntro}
                      disabled={!activeBuffer}
                      title="從 00:00 Intro 開頭播放"
                    >
                      <RotateCcw size={15} /> 從 Intro 重播
                    </button>

                    <div className="seam-preview-group">
                      <button
                        className="btn btn-accent"
                        onClick={handlePreviewSeam}
                        disabled={!activeBuffer || curEndSample <= curStartSample}
                        title={`跳到 LoopEnd 前 ${leadInSec} 秒並試聽無縫跳回 LoopStart (快捷鍵 P)`}
                      >
                        <Scissors size={15} /> 試聽接點（前 {leadInSec} 秒→跳轉）
                      </button>
                      <select
                        className="mini-select"
                        value={leadInSec}
                        onChange={(e) => setLeadInSec(Number(e.target.value))}
                        title="試聽接點前置秒數"
                      >
                        <option value={2}>2s</option>
                        <option value={3}>3s</option>
                        <option value={5}>5s</option>
                      </select>
                    </div>

                    <button
                      className={`btn ${loopEnabled ? 'btn-loop-on' : 'btn-ghost'}`}
                      onClick={() => setLoopEnabled((v) => !v)}
                      title="關閉可對照聆聽原曲尾端 Fade-out"
                    >
                      <Repeat size={15} />
                      {loopEnabled ? '無縫循環：開' : '無縫循環：關（播原曲尾奏）'}
                    </button>
                  </div>

                  <div className="transport-right">
                    <div className="time-readout">
                      <span className="time-main">{formatTime(snapshot.currentTimeSec, true)}</span>
                      <span className="time-sep">/</span>
                      <span className="time-total">{formatTime(activeTrack.durationSec ?? 0, true)}</span>
                      {loopEnabled && snapshot.loopCount > 0 && (
                        <span className="loop-counter">第 {snapshot.loopCount + 1} 輪</span>
                      )}
                    </div>

                    <div className="volume-box">
                      <button className="icon-btn" onClick={() => setMuted((m) => !m)}>
                        {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
                      </button>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={muted ? 0 : volume}
                        onChange={(e) => {
                          setMuted(false);
                          setVolume(Number(e.target.value));
                        }}
                      />
                    </div>
                  </div>
                </div>
              </section>

              {/* 雙欄：微調控制 + 候選區間 */}
              <div className="grid-two">
                <section className="card">
                  <div className="card-header">
                    <h3>精準 Loop 點微調（Sample 級）</h3>
                    <div className="header-tools">
                      <button
                        className={`btn btn-xs ${lockLoopLength ? 'btn-loop-on' : 'btn-ghost'}`}
                        onClick={() => setLockLoopLength((v) => !v)}
                        title="鎖定循環長度：微調時 Start 與 End 同步平移，絕不跑拍"
                      >
                        {lockLoopLength ? <Lock size={12} /> : <Unlock size={12} />}
                        {lockLoopLength ? '鎖定循環長度' : '獨立微調兩端'}
                      </button>
                      <button
                        className="btn btn-xs btn-secondary"
                        onClick={handleSnapSeam}
                        disabled={!activeBuffer}
                        title="在 ±60ms 內自動將 LoopEnd 吸附到與 LoopStart 波形最吻合的 Sample"
                      >
                        <Magnet size={12} /> 一鍵吸附接縫
                      </button>
                    </div>
                  </div>

                  <div className="nudge-grid">
                    <div className="nudge-row">
                      <div className="nudge-label">
                        <span className="tag-start">LOOP START</span>
                        <strong>{formatTime(curStartSec, true)}</strong>
                        <small>{formatNumber(curStartSample)} samples</small>
                      </div>
                      <div className="nudge-buttons">
                        {[-100, -10, -1, 1, 10, 100].map((ms) => (
                          <button
                            key={ms}
                            className="btn-nudge"
                            onClick={() => nudgeLoopPoint('start', ms)}
                          >
                            {ms > 0 ? `+${ms}` : ms}ms
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="nudge-row">
                      <div className="nudge-label">
                        <span className="tag-end">LOOP END</span>
                        <strong>{formatTime(curEndSec, true)}</strong>
                        <small>{formatNumber(curEndSample)} samples</small>
                      </div>
                      <div className="nudge-buttons">
                        {[-100, -10, -1, 1, 10, 100].map((ms) => (
                          <button
                            key={ms}
                            className="btn-nudge"
                            onClick={() => nudgeLoopPoint('end', ms)}
                          >
                            {ms > 0 ? `+${ms}` : ms}ms
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="loop-stats-row">
                    <div>
                      <span>循環主體長度</span>
                      <strong>{formatTime(curLoopLenSec, true)}</strong>
                      <small>{formatNumber(Math.max(0, curEndSample - curStartSample))} samples</small>
                    </div>
                    <div className="crossfade-control">
                      <label>
                        接縫微淡化（Crossfade）：<strong>{activeTrack.crossfadeMs} ms</strong>
                        {activeTrack.crossfadeMs === 0 && <em className="perfect-tag">純母帶零失真硬切</em>}
                      </label>
                      <input
                        type="range"
                        min={0}
                        max={80}
                        step={1}
                        value={activeTrack.crossfadeMs}
                        onChange={(e) =>
                          updateActiveLoop(curStartSample, curEndSample, Number(e.target.value))
                        }
                      />
                    </div>
                  </div>

                  <SeamInspector
                    buffer={activeBuffer}
                    loopStartSample={curStartSample}
                    loopEndSample={curEndSample}
                  />
                </section>

                <section className="card">
                  <div className="card-header">
                    <h3>自動偵測候選 Loop 區間</h3>
                    <span className="muted-tiny">點擊一鍵切換並試聽</span>
                  </div>

                  {!activeTrack.analysis ? (
                    <div className="cand-empty">分析完成後將顯示所有候選循環點...</div>
                  ) : activeTrack.analysis.candidates.length === 0 ? (
                    <div className="cand-empty">
                      未偵測到明顯的重複段落（可能為純劇情曲或單輪結尾曲），您仍可在波形圖手動拖曳設定循環區間。
                    </div>
                  ) : (
                    <div className="cand-list">
                      {activeTrack.analysis.candidates.map((cand, idx) => {
                        const isSelected =
                          activeTrack.activeCandidateId === cand.id ||
                          (Math.abs(curStartSample - cand.loopStartSample) <= 2 &&
                            Math.abs(curEndSample - cand.loopEndSample) <= 2);
                        return (
                          <button
                            key={cand.id}
                            className={`cand-item ${isSelected ? 'selected' : ''}`}
                            onClick={() => handleSelectCandidate(cand)}
                          >
                            <div className="cand-top">
                              <span className="cand-rank">#{idx + 1}</span>
                              <span className="cand-label">{cand.label}</span>
                              <span
                                className={`cand-score ${
                                  cand.confidenceScore >= 90
                                    ? 'high'
                                    : cand.confidenceScore >= 70
                                      ? 'mid'
                                      : 'low'
                                }`}
                              >
                                {cand.confidenceScore} 分
                              </span>
                            </div>
                            <div className="cand-times">
                              <span>
                                {formatTime(cand.loopStartSec, true)} → {formatTime(cand.loopEndSec, true)}
                              </span>
                              <span>週期 {formatTime(cand.loopDurationSec, true)}</span>
                            </div>
                            <div className="cand-metrics">
                              <span>波形相關 {(cand.waveformCorrelation * 100).toFixed(2)}%</span>
                              <span>頻譜相似 {(cand.spectralSimilarity * 100).toFixed(1)}%</span>
                              <span>音量比 {cand.gainRatio.toFixed(3)}</span>
                              <span>建議淡化 {cand.suggestedCrossfadeMs}ms</span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>

              {/* 無縫音檔匯出面板 */}
              <section className="card">
                <div className="card-header">
                  <h3>匯出無縫循環音檔與 Loop 標籤</h3>
                  <span className="muted-tiny">所有轉檔皆於本機完成，不需上傳檔案</span>
                </div>

                <div className="export-grid">
                  <div className="export-box">
                    <h4>1. 遊戲無縫母帶 WAV（含 smpl Loop 標籤）</h4>
                    <p>
                      自動裁切掉 {formatTime(curEndSec, true)} 之後的 Fade-out，並寫入標準 RIFF <code>smpl</code> 循環標記，
                      可直接用於 Unity / Godot / Unreal / vgmstream / foobar2000。
                    </p>
                    <button
                      className="btn btn-primary"
                      disabled={!activeBuffer || isExporting || curEndSample <= curStartSample}
                      onClick={handleExportSeamlessWav}
                    >
                      <Download size={15} />
                      {isExporting ? '正在封裝 WAV...' : '匯出無縫循環 WAV'}
                    </button>
                  </div>

                  <div className="export-box">
                    <h4>2. 自訂重複次數聆聽版 WAV</h4>
                    <p>將 Intro + Loop Body 無縫串接重複指定輪數，方便放入手機或作業用播放。</p>
                    <div className="export-inline-controls">
                      <label>
                        循環次數
                        <select
                          value={exportRepeats}
                          onChange={(e) => setExportRepeats(Number(e.target.value))}
                        >
                          <option value={2}>2 輪</option>
                          <option value={3}>3 輪</option>
                          <option value={5}>5 輪</option>
                        </select>
                      </label>
                      <label>
                        結尾淡出
                        <select
                          value={exportFadeSec}
                          onChange={(e) => setExportFadeSec(Number(e.target.value))}
                        >
                          <option value={0}>不淡出</option>
                          <option value={5}>5 秒漸弱</option>
                          <option value={8}>8 秒漸弱</option>
                        </select>
                      </label>
                      <button
                        className="btn btn-secondary"
                        disabled={!activeBuffer || isExporting || curEndSample <= curStartSample}
                        onClick={handleExportExtendedWav}
                      >
                        <Download size={15} /> 匯出延長版 WAV
                      </button>
                    </div>
                  </div>
                </div>

                {oggSnippet && (
                  <div className="ogg-snippet-box">
                    <div className="ogg-snippet-header">
                      <span>OGG Vorbis / RPG Maker <code>LOOPSTART</code> &amp; <code>LOOPLENGTH</code> 標籤與 FFmpeg 轉檔指令</span>
                      <button
                        className="btn btn-xs btn-ghost"
                        onClick={() => {
                          void navigator.clipboard.writeText(oggSnippet);
                          setCopiedSnippet(true);
                          setTimeout(() => setCopiedSnippet(false), 1800);
                        }}
                      >
                        {copiedSnippet ? <Check size={12} /> : <Copy size={12} />}
                        {copiedSnippet ? '已複製' : '複製標籤指令'}
                      </button>
                    </div>
                    <pre>{oggSnippet}</pre>
                  </div>
                )}
              </section>
            </>
          )}
        </main>
      </div>

      {/* 手機版固定底部迷你播放條（窄螢幕顯示） */}
      {activeTrack && (
        <div className="mobile-mini-player">
          <div className="mobile-mini-progress">
            <div className="mobile-mini-progress-fill" style={{ width: `${progressPct}%` }} />
          </div>
          <div className="mobile-mini-content">
            <div
              className="mobile-mini-info"
              onClick={() => setMobileDrawerOpen(true)}
            >
              <strong className="mobile-mini-title">{activeTrack.name}</strong>
              <span className="mobile-mini-time">
                {formatTime(snapshot.currentTimeSec)} / {formatTime(activeTrack.durationSec ?? 0)}
                {loopEnabled && snapshot.loopCount > 0 ? ` · 第 ${snapshot.loopCount + 1} 輪` : ''}
              </span>
            </div>
            <div className="mobile-mini-actions">
              <button
                className="mobile-ctrl-btn"
                onClick={() => handleStepTrack(-1)}
                disabled={tracks.length <= 1}
                aria-label="上一首"
              >
                <SkipBack size={18} />
              </button>
              <button
                className="mobile-ctrl-btn mobile-ctrl-play"
                onClick={handleTogglePlay}
                disabled={!activeBuffer}
                aria-label={snapshot.isPlaying ? '暫停' : '播放'}
              >
                {snapshot.isPlaying ? <Pause size={20} /> : <Play size={20} />}
              </button>
              <button
                className="mobile-ctrl-btn"
                onClick={() => handleStepTrack(1)}
                disabled={tracks.length <= 1}
                aria-label="下一首"
              >
                <SkipForward size={18} />
              </button>
              <button
                className="mobile-ctrl-btn mobile-ctrl-accent"
                onClick={handlePreviewSeam}
                disabled={!activeBuffer || curEndSample <= curStartSample}
                aria-label="試聽接點"
              >
                <Scissors size={17} />
              </button>
            </div>
          </div>
        </div>
      )}

      {isDragOver && (
        <div className="drop-overlay">
          <div className="drop-overlay-inner">
            <FolderUp size={42} />
            <p>放開滑鼠即可匯入音檔或資料夾並自動分析 Loop Body</p>
          </div>
        </div>
      )}

      {toastMsg && <div className="toast">{toastMsg}</div>}
    </div>
  );
};
