# 無縫循環播放器（Seamless Loop Player）

一款針對遊戲原聲帶（OST）與背景音樂設計的桌面／網頁無縫循環播放器。丟入音檔即可自動分析 **Intro（前奏）+ Loop Body（循環主體）**，於播完主體後以 Sample 級精度無縫跳回循環起點，自動避開商業專輯尾端的 Fade-out 漸弱。

## 核心功能
- **兩階段自動 Loop 偵測（Web Worker 背景運算）**：
  1. 36 維對數頻帶 Z-Score 正規化自相似掃描，自動定位多組候選重複週期。
  2. 雙聲道原始 PCM Sample 級互相關對齊，自動避開前奏殘響差異區與尾端 Fade-out。
- **Sample 級無縫循環播放**：基於 Web Audio API 原生底層循環，並支援可調式等功率微交叉淡化（Pre-loop Crossfade）。
- **互動波形與接縫微調**：支援波形拖曳 `START`/`END`、一鍵「試聽接點（前 3 秒 → 跳轉）」、±1ms～±100ms 鎖定長度平移、一鍵吸附最佳波形接縫，以及 ±15ms 接縫微觀波形重疊對比圖。
- **歌單記憶與手動分類**：Electron 桌面版會自動持久化播放清單、自訂分類與每首曲目的 Loop 記憶點；支援拖曳歸類、批次分類、資料夾一鍵建分類與曲名搜尋。
- **無縫音檔匯出**：支援匯出含標準 `smpl` Loop Chunk 的無縫母帶 WAV、自訂循環輪數延長版 WAV，以及 OGG Vorbis `LOOPSTART`/`LOOPLENGTH` 標籤與 FFmpeg 指令。

## 開發與打包指令
```bash
# 安裝依賴
npm install

# 網頁開發模式
npm run dev

# Electron 桌面開發模式
npm run electron:dev

# TypeScript 檢查與前端建置
npm run build

# 打包 Windows 免安裝可攜版執行檔（輸出至 release/）
npm run electron:dist

# 同步前端至 Android Capacitor 專案
npm run android:sync

# 使用本機 Android Studio 開啟 Android 專案
npm run android:open
```

## Android APK 編譯方式
- **雲端自動編譯（免本機裝 Android Studio / JDK）**：專案已內建 [.github/workflows/build-android.yml](.github/workflows/build-android.yml)，推送至 GitHub 後即可在 Actions 頁面直接下載 `seamless-loop-player-android-apk`（內含 `無縫循環播放器-debug.apk`）。
- **本機編譯**：安裝 JDK 21 與 Android Studio 後，執行 `npm run android:sync` 再以 Android Studio 開啟 `android/` 即可建置 APK。
