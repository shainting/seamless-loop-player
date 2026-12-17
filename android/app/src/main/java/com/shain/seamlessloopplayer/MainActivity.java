package com.shain.seamlessloopplayer;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    private static final int REQ_POST_NOTIFICATIONS = 5001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(BackgroundAudioPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        // 允許程式直接控制 Web Audio 恢復播放（方便從鎖屏通知列點按「播放」）
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().getSettings().setMediaPlaybackRequiresUserGesture(false);
        }

        // Android 13+ 請求通知權限以顯示鎖屏與通知列媒體控制卡
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(
                    this,
                    new String[]{Manifest.permission.POST_NOTIFICATIONS},
                    REQ_POST_NOTIFICATIONS
                );
            }
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        keepWebAudioAliveIfPlaying();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebAudioAliveIfPlaying();
    }

    /** 當正在背景播放音樂時，避免系統暫停 WebView 引擎導致無縫循環中斷 */
    private void keepWebAudioAliveIfPlaying() {
        if (MediaPlaybackService.isActivelyPlaying()
                && getBridge() != null
                && getBridge().getWebView() != null) {
            WebView webView = getBridge().getWebView();
            webView.onResume();
            webView.resumeTimers();
        }
    }
}
