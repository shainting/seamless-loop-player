const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktopApi', {
  isElectron: true,
  openFiles: () => ipcRenderer.invoke('dialog:openFiles'),
  openFolder: () => ipcRenderer.invoke('dialog:openFolder'),
  expandPaths: (paths) => ipcRenderer.invoke('fs:expandPaths', paths),
  readAudioFile: (filePath) => ipcRenderer.invoke('fs:readAudioFile', filePath),
  loadPresets: () => ipcRenderer.invoke('presets:load'),
  savePresets: (presets) => ipcRenderer.invoke('presets:save', presets),
  loadLibrary: () => ipcRenderer.invoke('library:load'),
  saveLibrary: (library) => ipcRenderer.invoke('library:save', library),
  saveWav: (defaultFileName, bytes) => ipcRenderer.invoke('dialog:saveWav', defaultFileName, bytes),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
});
