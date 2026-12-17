import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';

const IDB_NAME = 'seamless_loop_audio_cache_v1';
const IDB_STORE = 'audio_files';
const NATIVE_TRACKS_DIR = 'tracks';

export function isNativeMobile(): boolean {
  return Capacitor.isNativePlatform();
}

/** 分塊將 Uint8Array 轉為 Base64，避免大檔造成呼叫堆疊溢位 */
function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...sub));
  }
  return btoa(parts.join(''));
}

function openAudioDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('無法開啟本機 IndexedDB'));
  });
}

async function idbPut(key: string, data: ArrayBuffer): Promise<void> {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(data, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('寫入 IndexedDB 失敗'));
  });
}

async function idbGet(key: string): Promise<ArrayBuffer | null> {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(key);
    req.onsuccess = () => resolve((req.result as ArrayBuffer | undefined) ?? null);
    req.onerror = () => reject(req.error ?? new Error('讀取 IndexedDB 失敗'));
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('刪除 IndexedDB 資料失敗'));
  });
}

function sanitizeFileExt(fileName: string): string {
  const match = fileName.match(/\.([a-zA-Z0-9]{1,8})$/);
  return match ? `.${match[1].toLowerCase()}` : '.audio';
}

/**
 * 將匯入的音檔快取至本機內部儲存：
 * - Android Capacitor：寫入 App 內部 Directory.Data/tracks/
 * - 網頁版：寫入瀏覽器 IndexedDB
 * 回傳快取鍵值（cachedAudioKey）供重開 App 後自動還原。
 */
export async function cacheImportedAudio(
  trackId: string,
  fileName: string,
  arrayBuffer: ArrayBuffer,
): Promise<string> {
  const safeId = trackId.replace(/[^a-zA-Z0-9_-]/g, '_');
  const key = `${safeId}${sanitizeFileExt(fileName)}`;

  if (isNativeMobile()) {
    const base64 = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
    await Filesystem.writeFile({
      path: `${NATIVE_TRACKS_DIR}/${key}`,
      data: base64,
      directory: Directory.Data,
      recursive: true,
    });
    return key;
  }

  await idbPut(key, arrayBuffer);
  return key;
}

/**
 * 讀取先前快取的音檔（Android 透過 convertFileSrc 直接串流 fetch，無 Base64 解碼開銷）
 */
export async function readCachedAudio(cachedAudioKey: string): Promise<ArrayBuffer | null> {
  if (isNativeMobile()) {
    try {
      const { uri } = await Filesystem.getUri({
        path: `${NATIVE_TRACKS_DIR}/${cachedAudioKey}`,
        directory: Directory.Data,
      });
      const url = Capacitor.convertFileSrc(uri);
      const resp = await fetch(url);
      if (!resp.ok) return null;
      return await resp.arrayBuffer();
    } catch {
      return null;
    }
  }

  try {
    return await idbGet(cachedAudioKey);
  } catch {
    return null;
  }
}

/** 當使用者從播放清單移除曲目時，同步清除內部快取檔釋放手機空間 */
export async function deleteCachedAudio(cachedAudioKey: string): Promise<void> {
  if (!cachedAudioKey) return;
  if (isNativeMobile()) {
    try {
      await Filesystem.deleteFile({
        path: `${NATIVE_TRACKS_DIR}/${cachedAudioKey}`,
        directory: Directory.Data,
      });
    } catch {
      // 檔案已不存在時略過
    }
    return;
  }

  try {
    await idbDelete(cachedAudioKey);
  } catch {
    // ignore
  }
}

/** Android 原生匯出 WAV：寫入快取目錄後開啟系統分享／另存選單 */
export async function shareWavOnAndroid(blob: Blob, fileName: string): Promise<boolean> {
  if (!isNativeMobile()) return false;
  const ab = await blob.arrayBuffer();
  const base64 = uint8ArrayToBase64(new Uint8Array(ab));
  const safeName = fileName.replace(/[\\/:*?"<>|]/g, '_');
  const path = `exports/${safeName}`;

  await Filesystem.writeFile({
    path,
    data: base64,
    directory: Directory.Cache,
    recursive: true,
  });

  const { uri } = await Filesystem.getUri({
    path,
    directory: Directory.Cache,
  });

  await Share.share({
    title: safeName,
    text: '無縫循環音檔（WAV）',
    url: uri,
    dialogTitle: '儲存或分享無縫循環 WAV',
  });
  return true;
}

/** Android 原生文字檔讀寫（供 library.json 與 loop-presets.json 持久化） */
export async function readNativeJsonFile<T>(fileName: string): Promise<T | null> {
  if (!isNativeMobile()) return null;
  try {
    const res = await Filesystem.readFile({
      path: fileName,
      directory: Directory.Data,
    });
    const text = typeof res.data === 'string' ? res.data : await res.data.text();
    // 若先前以 utf8 寫入則直接 parse；若為 base64 則嘗試解碼
    try {
      return JSON.parse(text) as T;
    } catch {
      const decoded = new TextDecoder().decode(
        Uint8Array.from(atob(text), (c) => c.charCodeAt(0)),
      );
      return JSON.parse(decoded) as T;
    }
  } catch {
    return null;
  }
}

export async function writeNativeJsonFile(fileName: string, data: unknown): Promise<void> {
  if (!isNativeMobile()) return;
  try {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(data, null, 2));
    await Filesystem.writeFile({
      path: fileName,
      data: uint8ArrayToBase64(jsonBytes),
      directory: Directory.Data,
      recursive: true,
    });
  } catch {
    // ignore
  }
}
