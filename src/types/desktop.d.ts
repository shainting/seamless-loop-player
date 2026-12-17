import type { LibraryState, SavedLoopPreset } from './audio';

export interface DesktopAudioFileEntry {
  filePath: string;
  name: string;
  size: number;
}

export interface DesktopFolderResult {
  folderName: string;
  entries: DesktopAudioFileEntry[];
}

export interface DesktopApi {
  isElectron: true;
  openFiles: () => Promise<DesktopAudioFileEntry[]>;
  openFolder: () => Promise<DesktopFolderResult | null>;
  expandPaths: (paths: string[]) => Promise<DesktopAudioFileEntry[]>;
  readAudioFile: (filePath: string) => Promise<Uint8Array>;
  loadPresets: () => Promise<Record<string, SavedLoopPreset>>;
  savePresets: (presets: Record<string, SavedLoopPreset>) => Promise<boolean>;
  loadLibrary: () => Promise<LibraryState | null>;
  saveLibrary: (library: LibraryState) => Promise<boolean>;
  saveWav: (
    defaultFileName: string,
    bytes: Uint8Array,
  ) => Promise<{ saved: boolean; filePath: string | null }>;
  getPathForFile: (file: File) => string;
}

declare global {
  interface Window {
    desktopApi?: DesktopApi;
  }
}

export {};
