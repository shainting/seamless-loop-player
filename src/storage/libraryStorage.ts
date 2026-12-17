import type { LibraryState, PersistedTrackEntry, TrackCategory, TrackItem } from '../types/audio';

const LIBRARY_STORAGE_KEY = 'jrpg_bgm_library_v1';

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
    categoryId: t.categoryId,
    durationSec: t.durationSec,
    sampleRate: t.sampleRate,
    channels: t.channels,
  };
}

export function loadLocalLibrary(): LibraryState {
  try {
    const raw = localStorage.getItem(LIBRARY_STORAGE_KEY);
    if (!raw) return createEmptyLibrary();
    const parsed = JSON.parse(raw) as Partial<LibraryState>;
    return {
      version: 1,
      categories: Array.isArray(parsed.categories) ? parsed.categories : [],
      tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
      lastActiveTrackId: typeof parsed.lastActiveTrackId === 'string' ? parsed.lastActiveTrackId : null,
      selectedCategoryFilter:
        typeof parsed.selectedCategoryFilter === 'string' ? parsed.selectedCategoryFilter : 'all',
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch {
    return createEmptyLibrary();
  }
}

export async function hydrateLibraryState(): Promise<LibraryState> {
  const local = loadLocalLibrary();
  if (!window.desktopApi?.isElectron) return local;

  try {
    const disk = await window.desktopApi.loadLibrary();
    if (!disk) {
      // 若磁碟尚無紀錄但 localStorage 有，回存一份到磁碟
      if (local.tracks.length > 0 || local.categories.length > 0) {
        void window.desktopApi.saveLibrary(local);
      }
      return local;
    }
    const normalized: LibraryState = {
      version: 1,
      categories: Array.isArray(disk.categories) ? disk.categories : [],
      tracks: Array.isArray(disk.tracks) ? disk.tracks : [],
      lastActiveTrackId: typeof disk.lastActiveTrackId === 'string' ? disk.lastActiveTrackId : null,
      selectedCategoryFilter:
        typeof disk.selectedCategoryFilter === 'string' ? disk.selectedCategoryFilter : 'all',
      updatedAt: typeof disk.updatedAt === 'string' ? disk.updatedAt : new Date().toISOString(),
    };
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
  }
}
