import type { SavedLoopPreset } from '../types/audio';

const STORAGE_KEY = 'jrpg_bgm_loop_presets_v1';

export function makeTrackKey(fileName: string, fileSize: number): string {
  return `${fileName}::${fileSize}`;
}

export function loadAllPresets(): Record<string, SavedLoopPreset> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, SavedLoopPreset>;
  } catch {
    return {};
  }
}

function writePresetsEverywhere(all: Record<string, SavedLoopPreset>): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // 忽略瀏覽器儲存容量錯誤
  }
  if (window.desktopApi?.isElectron) {
    void window.desktopApi.savePresets(all);
  }
}

/** 在 Electron 桌面啟動時，從本機 userData/loop-presets.json 載入並合併既有記憶設定 */
export async function hydrateDesktopPresets(): Promise<Record<string, SavedLoopPreset>> {
  const local = loadAllPresets();
  if (!window.desktopApi?.isElectron) return local;

  try {
    const disk = await window.desktopApi.loadPresets();
    const merged: Record<string, SavedLoopPreset> = { ...local, ...disk };
    // 若兩邊都有同一首，保留較新的一筆
    for (const key of Object.keys(local)) {
      if (disk[key] && local[key].updatedAt > disk[key].updatedAt) {
        merged[key] = local[key];
      }
    }
    writePresetsEverywhere(merged);
    return merged;
  } catch {
    return local;
  }
}

export function savePreset(preset: SavedLoopPreset): Record<string, SavedLoopPreset> {
  const all = loadAllPresets();
  all[preset.trackKey] = preset;
  writePresetsEverywhere(all);
  return all;
}

export function deletePreset(trackKey: string): Record<string, SavedLoopPreset> {
  const all = loadAllPresets();
  delete all[trackKey];
  writePresetsEverywhere(all);
  return all;
}

export function exportPresetsAsJson(presets: Record<string, SavedLoopPreset>): Blob {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    presets: Object.values(presets),
  };
  return new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
}

export async function importPresetsFromFile(file: File): Promise<Record<string, SavedLoopPreset>> {
  const text = await file.text();
  const parsed = JSON.parse(text) as { presets?: SavedLoopPreset[] } | Record<string, SavedLoopPreset>;
  const existing = loadAllPresets();
  const list: SavedLoopPreset[] = Array.isArray((parsed as { presets?: SavedLoopPreset[] }).presets)
    ? (parsed as { presets: SavedLoopPreset[] }).presets
    : Object.values(parsed as Record<string, SavedLoopPreset>);

  for (const item of list) {
    if (
      item &&
      typeof item.trackKey === 'string' &&
      typeof item.loopStartSample === 'number' &&
      typeof item.loopEndSample === 'number'
    ) {
      existing[item.trackKey] = item;
    }
  }
  writePresetsEverywhere(existing);
  return existing;
}
