import type { LibraryState, PersistedTrackEntry, TrackCategory, TrackItem } from '../types/audio';
import { isNativeMobile, readNativeJsonFile, writeNativeJsonFile } from './mobileAudioStore';

const LIBRARY_STORAGE_KEY = 'jrpg_bgm_library_v1';
const NATIVE_LIBRARY_FILE = 'library.json';

export const CATEGORY_COLORS = [
  '#10b981', // 翡翠綠
  '#38bdf8', // 天空藍
  '#f59e0b', // 琥珀金
  '#a78bfa', // 紫羅蘭
  '#fb7185', // 玫瑰粉
  '#2dd4bf', // 青碧色
  '#fb923c', // 暖橘色
  '#60a5fa', // 鈷藍色
];

export function pickNextCategoryColor(existing: TrackCategory[]): string {
  return CATEGORY_COLORS[existing.length % CATEGORY_COLORS.length];
}

export function createEmptyLibrary(): LibraryState {
  return {
    version: 1,
    categories: [],
    tracks: [],
    lastActiveTrackId: null,
    selectedCategoryFilter: 'all',
    updatedAt: new Date().toISOString(),
  };
}

export function serializeTrackToEntry(t: TrackItem): PersistedTrackEntry {
  return {
    id: t.id,
    trackKey: t.trackKey,
    name: t.name,
    fileSize: t.fileSize,
    filePath: t.filePath,
    cachedAudioKey: t.cachedAudioKey,
    categoryId: t.categoryId,
    durationSec: t.durationSec,
    sampleRate: t.sampleRate,
    channels: t.channels,
  };
}

function normalizeLibrary(parsed: Partial<LibraryState> | null | undefined): LibraryState {
  return {
    version: 1,
    categories: Array.isArray(parsed?.categories) ? parsed.categories : [],
    tracks: Array.isArray(parsed?.tracks) ? parsed.tracks : [],
    lastActiveTrackId: typeof parsed?.lastActiveTrackId === 'string' ? parsed.lastActiveTrackId : null,
    selectedCategoryFilter:
      typeof parsed?.selectedCategoryFilter === 'string' ? parsed.selectedCategoryFilter : 'all',
    updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
  };
}

export function loadLocalLibrary(): LibraryState {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return createEmptyLibrary();
    return normalizeLibrary(JSON.parse(raw) as Partial<LibraryState>);
  } catch {
    return createEmptyLibrary();
  }
}

export async function hydrateLibraryState(): Promise<LibraryState> {
  const local = loadLocalLibrary();

  // 1. Electron 桌面版：優先從 userData/library.json 還原
  if (window.desktopApi?.isElectron) {
    try {
      const disk = await window.desktopApi.loadLibrary();
      if (!disk) {
        if (local.tracks.length > 0 || local.categories.length > 0) {
          void window.desktopApi.saveLibrary(local);
        }
        return local;
      }
      const normalized = normalizeLibrary(disk);
      try {
        localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        // ignore
      }
      return normalized;
    } catch {
      return local;
    }
  }

  // 2. Android Capacitor App：優先從 App 內部儲存 Directory.Data/library.json 還原
  if (isNativeMobile()) {
    try {
      const disk = await readNativeJsonFile<Partial<LibraryState>>(NATIVE_LIBRARY_FILE);
      if (!disk) {
        if (local.tracks.length > 0 || local.categories.length > 0) {
          void writeNativeJsonFile(NATIVE_LIBRARY_FILE, local);
        }
        return local;
      }
      const normalized = normalizeLibrary(disk);
      try {
        localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(normalized));
      } catch {
        // ignore
      }
      return normalized;
    } catch {
      return local;
    }
  }

  return local;
}

export function saveLibraryState(state: LibraryState): void {
  const payload: LibraryState = {
    ...state,
    version: 1,
    updatedAt: new Date().toISOString(),
  };
  try {
    localStorage.setItem(LIBRARY_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
  if (window.desktopApi?.isElectron) {
    void window.desktopApi.saveLibrary(payload);
  } else if (isNativeMobile()) {
    void writeNativeJsonFile(NATIVE_LIBRARY_FILE, payload);
  }
}
