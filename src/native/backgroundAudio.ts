import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export type MediaRemoteAction = 'play' | 'pause' | 'next' | 'previous' | 'stop';

interface BackgroundAudioPlugin {
  updateNotification(options: {
    title: string;
    subtitle: string;
    isPlaying: boolean;
  }): Promise<void>;
  stopService(): Promise<void>;
  addListener(
    eventName: 'mediaAction',
    listenerFunc: (event: { action: MediaRemoteAction }) => void,
  ): Promise<PluginListenerHandle>;
}

const NativeBackgroundAudio = registerPlugin<BackgroundAudioPlugin>('BackgroundAudio');

/**
 * 同步更新系統媒體通知列與鎖屏播放控制：
 * - Android 原生：啟動 Foreground Service（mediaPlayback）避免切背景／關螢幕斷音，並顯示通知列控制按鈕
 * - 瀏覽器／Electron：透過標準 Web MediaSession API 提供系統媒體鍵支援
 */
export async function syncBackgroundPlaybackState(options: {
  title: string;
  subtitle: string;
  isPlaying: boolean;
}): Promise<void> {
  // 1. 標準 Web MediaSession（桌面與瀏覽器皆適用）
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: options.title,
        artist: options.subtitle,
        album: '無縫循環播放器',
      });
      navigator.mediaSession.playbackState = options.isPlaying ? 'playing' : 'paused';
    } catch {
      // ignore
    }
  }

  // 2. Android 原生前景服務與鎖屏通知控制
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      await NativeBackgroundAudio.updateNotification(options);
    } catch {
      // 若外掛尚未就緒時靜默略過
    }
  }
}

export async function stopBackgroundPlaybackService(): Promise<void> {
  if ('mediaSession' in navigator) {
    try {
      navigator.mediaSession.playbackState = 'none';
    } catch {
      // ignore
    }
  }
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    try {
      await NativeBackgroundAudio.stopService();
    } catch {
      // ignore
    }
  }
}

export function subscribeMediaRemoteActions(
  onAction: (action: MediaRemoteAction) => void,
): () => void {
  let nativeHandle: PluginListenerHandle | null = null;
  let disposed = false;

  if ('mediaSession' in navigator) {
    const safeSet = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // 部分平台不支援特定 action
      }
    };
    safeSet('play', () => onAction('play'));
    safeSet('pause', () => onAction('pause'));
    safeSet('nexttrack', () => onAction('next'));
    safeSet('previoustrack', () => onAction('previous'));
    safeSet('stop', () => onAction('stop'));
  }

  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
    void NativeBackgroundAudio.addListener('mediaAction', (ev) => {
      if (!disposed && ev?.action) {
        onAction(ev.action);
      }
    }).then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        nativeHandle = handle;
      }
    });
  }

  return () => {
    disposed = true;
    if (nativeHandle) {
      void nativeHandle.remove();
    }
    if ('mediaSession' in navigator) {
      for (const act of ['play', 'pause', 'nexttrack', 'previoustrack', 'stop'] as const) {
        try {
          navigator.mediaSession.setActionHandler(act, null);
        } catch {
          // ignore
        }
      }
    }
  };
}
