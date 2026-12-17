const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const AUDIO_EXTS = new Set(['.mp3', '.wav', '.flac', '.ogg', '.m4a', '.aac', '.opus']);
const naturalCollator = new Intl.Collator('zh-Hant', { numeric: true, sensitivity: 'base' });

function isAudioFile(filePath) {
  return AUDIO_EXTS.has(path.extname(filePath).toLowerCase());
}

/** 遞迴掃描資料夾內支援的音訊檔案，並依自然檔名順序排列 */
async function collectAudioFiles(inputPaths) {
  const results = [];
  const seen = new Set();

  async function walk(targetPath) {
    let stat;
    try {
      stat = await fsp.stat(targetPath);
    } catch {
      return;
    }

    if (stat.isDirectory()) {
      let entries;
      try {
        entries = await fsp.readdir(targetPath, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => naturalCollator.compare(a.name, b.name));
      for (const entry of entries) {
        await walk(path.join(targetPath, entry.name));
      }
    } else if (stat.isFile() && isAudioFile(targetPath)) {
      const normalized = path.resolve(targetPath);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        results.push({
          filePath: normalized,
          name: path.basename(normalized),
          size: stat.size,
        });
      }
    }
  }

  for (const p of inputPaths) {
    if (typeof p === 'string' && p.length > 0) {
      await walk(p);
    }
  }

  return results;
}

function getPresetsFilePath() {
  return path.join(app.getPath('userData'), 'loop-presets.json');
}

function getLibraryFilePath() {
  return path.join(app.getPath('userData'), 'library.json');
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1340,
    height: 880,
    minWidth: 960,
    minHeight: 640,
    title: '無縫循環播放器',
    backgroundColor: '#070b14',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  return win;
}

app.whenReady().then(() => {
  // 1. 原生開啟單個或多個音檔
  ipcMain.handle('dialog:openFiles', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win ?? undefined, {
      title: '選擇音訊檔案',
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: '音訊檔案',
          extensions: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'opus'],
        },
        { name: '所有檔案', extensions: ['*'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    return await collectAudioFiles(res.filePaths);
  });

  // 2. 原生開啟整個專輯資料夾（支援遞迴掃描，並回傳資料夾名稱以便分類）
  ipcMain.handle('dialog:openFolder', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showOpenDialog(win ?? undefined, {
      title: '選擇包含音訊的資料夾',
      properties: ['openDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const folderPath = res.filePaths[0];
    const entries = await collectAudioFiles([folderPath]);
    return {
      folderName: path.basename(folderPath),
      entries,
    };
  });

  // 3. 展開拖放進視窗的檔案與資料夾路徑
  ipcMain.handle('fs:expandPaths', async (_event, paths) => {
    if (!Array.isArray(paths)) return [];
    return await collectAudioFiles(paths);
  });

  // 4. 按需讀取本機音訊檔內容
  ipcMain.handle('fs:readAudioFile', async (_event, filePath) => {
    if (typeof filePath !== 'string' || !filePath) {
      throw new Error('無效的檔案路徑');
    }
    const buf = await fsp.readFile(filePath);
    // 回傳 Uint8Array 讓 Electron IPC 高效傳輸
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  });

  // 5. 讀取本機 userData 持久化 Loop 設定
  ipcMain.handle('presets:load', async () => {
    const p = getPresetsFilePath();
    if (!fs.existsSync(p)) return {};
    try {
      const text = await fsp.readFile(p, 'utf-8');
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  // 6. 寫入本機 userData 持久化 Loop 設定
  ipcMain.handle('presets:save', async (_event, presetsObj) => {
    const p = getPresetsFilePath();
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, JSON.stringify(presetsObj, null, 2), 'utf-8');
    return true;
  });

  // 6b. 讀取本機 userData 持久化歌單與分類
  ipcMain.handle('library:load', async () => {
    const p = getLibraryFilePath();
    if (!fs.existsSync(p)) return null;
    try {
      const text = await fsp.readFile(p, 'utf-8');
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  });

  // 6c. 寫入本機 userData 持久化歌單與分類
  ipcMain.handle('library:save', async (_event, libraryObj) => {
    const p = getLibraryFilePath();
    await fsp.mkdir(path.dirname(p), { recursive: true });
    await fsp.writeFile(p, JSON.stringify(libraryObj, null, 2), 'utf-8');
    return true;
  });

  // 7. 原生另存 WAV 對話框
  ipcMain.handle('dialog:saveWav', async (event, defaultFileName, wavBytes) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = await dialog.showSaveDialog(win ?? undefined, {
      title: '匯出無縫循環 WAV 音檔',
      defaultPath: defaultFileName,
      filters: [{ name: 'WAV 音訊檔 (*.wav)', extensions: ['wav'] }],
    });
    if (res.canceled || !res.filePath) {
      return { saved: false, filePath: null };
    }
    const buffer = Buffer.from(wavBytes.buffer ?? wavBytes, wavBytes.byteOffset ?? 0, wavBytes.byteLength);
    await fsp.writeFile(res.filePath, buffer);
    return { saved: true, filePath: res.filePath };
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
