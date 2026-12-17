package com.shain.seamlessloopplayer;

import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Capacitor 原生橋接外掛：讓前端控制 MediaPlaybackService 並接收通知列／鎖屏按鈕事件。
 */
@CapacitorPlugin(name = "BackgroundAudio")
public class BackgroundAudioPlugin extends Plugin {

    private static volatile BackgroundAudioPlugin activeInstance;

    @Override
    public void load() {
        super.load();
        activeInstance = this;
    }

    @Override
    protected void handleOnDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    public static void dispatchMediaAction(String action) {
        BackgroundAudioPlugin instance = activeInstance;
        if (instance == null) return;
        JSObject payload = new JSObject();
        payload.put("action", action);
        instance.notifyListeners("mediaAction", payload);
    }

    @PluginMethod
    public void updateNotification(PluginCall call) {
        String title = call.getString("title", "無縫循環播放器");
        String subtitle = call.getString("subtitle", "無縫循環中");
        boolean isPlaying = Boolean.TRUE.equals(call.getBoolean("isPlaying", false));

        Context ctx = getContext();
        Intent intent = new Intent(ctx, MediaPlaybackService.class);
        intent.setAction(MediaPlaybackService.ACTION_UPDATE);
        intent.putExtra(MediaPlaybackService.EXTRA_TITLE, title);
        intent.putExtra(MediaPlaybackService.EXTRA_SUBTITLE, subtitle);
        intent.putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, isPlaying);

        try {
            ContextCompat.startForegroundService(ctx, intent);
        } catch (Exception ignored) {
            // 若在受限背景情境啟動失敗則靜默略過
        }
        call.resolve();
    }

    @PluginMethod
    public void stopService(PluginCall call) {
        Context ctx = getContext();
        Intent intent = new Intent(ctx, MediaPlaybackService.class);
        intent.setAction(MediaPlaybackService.ACTION_STOP);
        try {
            ctx.startService(intent);
        } catch (Exception ignored) {
            // ignore
        }
        call.resolve();
    }
}
