package com.shain.seamlessloopplayer;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * 原生 Android MediaPlayback 前景服務：
 * 1. 顯示帶有 MediaSession 的系統媒體通知列與鎖屏播放控制（上一首／播放暫停／下一首）。
 * 2. 播放期間持有 PARTIAL_WAKE_LOCK，避免關螢幕或切到背景時音訊中斷。
 */
public class MediaPlaybackService extends Service {

    public static final String ACTION_UPDATE = "com.shain.seamlessloopplayer.ACTION_UPDATE";
    public static final String ACTION_PLAY = "com.shain.seamlessloopplayer.ACTION_PLAY";
    public static final String ACTION_PAUSE = "com.shain.seamlessloopplayer.ACTION_PAUSE";
    public static final String ACTION_NEXT = "com.shain.seamlessloopplayer.ACTION_NEXT";
    public static final String ACTION_PREV = "com.shain.seamlessloopplayer.ACTION_PREV";
    public static final String ACTION_STOP = "com.shain.seamlessloopplayer.ACTION_STOP";

    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_SUBTITLE = "subtitle";
    public static final String EXTRA_IS_PLAYING = "isPlaying";

    private static final String CHANNEL_ID = "seamless_loop_playback";
    private static final int NOTIFICATION_ID = 4102;

    private static volatile boolean activelyPlaying = false;

    private MediaSession mediaSession;
    private PowerManager.WakeLock wakeLock;
    private String currentTitle = "無縫循環播放器";
    private String currentSubtitle = "無縫循環播放中";
    private boolean currentIsPlaying = false;

    public static boolean isActivelyPlaying() {
        return activelyPlaying;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        createNotificationChannel();
        initMediaSession();
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        if (pm != null) {
            wakeLock = pm.newWakeLock(
                PowerManager.PARTIAL_WAKE_LOCK,
                "SeamlessLoopPlayer::AudioWakeLock"
            );
            wakeLock.setReferenceCounted(false);
        }
    }

    private void createNotificationChannel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel channel = new NotificationChannel(
            CHANNEL_ID,
            "音樂背景播放控制",
            NotificationManager.IMPORTANCE_LOW
        );
        channel.setDescription("顯示目前無縫循環播放曲目與鎖屏控制按鈕");
        channel.setShowBadge(false);
        nm.createNotificationChannel(channel);
    }

    private void initMediaSession() {
        mediaSession = new MediaSession(this, "SeamlessLoopMediaSession");
        mediaSession.setCallback(new MediaSession.Callback() {
            @Override
            public void onPlay() {
                BackgroundAudioPlugin.dispatchMediaAction("play");
            }

            @Override
            public void onPause() {
                BackgroundAudioPlugin.dispatchMediaAction("pause");
            }

            @Override
            public void onSkipToNext() {
                BackgroundAudioPlugin.dispatchMediaAction("next");
            }

            @Override
            public void onSkipToPrevious() {
                BackgroundAudioPlugin.dispatchMediaAction("previous");
            }

            @Override
            public void onStop() {
                BackgroundAudioPlugin.dispatchMediaAction("stop");
                stopSelf();
            }
        });
        mediaSession.setActive(true);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_PLAY.equals(action)) {
            BackgroundAudioPlugin.dispatchMediaAction("play");
            return START_STICKY;
        } else if (ACTION_PAUSE.equals(action)) {
            BackgroundAudioPlugin.dispatchMediaAction("pause");
            return START_STICKY;
        } else if (ACTION_NEXT.equals(action)) {
            BackgroundAudioPlugin.dispatchMediaAction("next");
            return START_STICKY;
        } else if (ACTION_PREV.equals(action)) {
            BackgroundAudioPlugin.dispatchMediaAction("previous");
            return START_STICKY;
        } else if (ACTION_STOP.equals(action)) {
            activelyPlaying = false;
            releaseWakeLock();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        String title = intent.getStringExtra(EXTRA_TITLE);
        String subtitle = intent.getStringExtra(EXTRA_SUBTITLE);
        boolean isPlaying = intent.getBooleanExtra(EXTRA_IS_PLAYING, false);

        if (title != null && !title.isEmpty()) currentTitle = title;
        if (subtitle != null) currentSubtitle = subtitle;
        currentIsPlaying = isPlaying;
        activelyPlaying = isPlaying;

        if (isPlaying) {
            acquireWakeLock();
        } else {
            releaseWakeLock();
        }

        updateMediaSessionState();
        Notification notification = buildNotification();

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                );
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ignored) {
            // 若在特定系統狀態下無法立即切換前景，仍以一般通知更新
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) {
                nm.notify(NOTIFICATION_ID, notification);
            }
        }

        return START_STICKY;
    }

    private void updateMediaSessionState() {
        if (mediaSession == null) return;
        MediaMetadata metadata = new MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, currentSubtitle)
            .putString(MediaMetadata.METADATA_KEY_ALBUM, "無縫循環播放器")
            .build();
        mediaSession.setMetadata(metadata);

        long actions = PlaybackState.ACTION_PLAY
            | PlaybackState.ACTION_PAUSE
            | PlaybackState.ACTION_PLAY_PAUSE
            | PlaybackState.ACTION_SKIP_TO_NEXT
            | PlaybackState.ACTION_SKIP_TO_PREVIOUS
            | PlaybackState.ACTION_STOP;

        int state = currentIsPlaying
            ? PlaybackState.STATE_PLAYING
            : PlaybackState.STATE_PAUSED;

        PlaybackState playbackState = new PlaybackState.Builder()
            .setActions(actions)
            .setState(state, PlaybackState.PLAYBACK_POSITION_UNKNOWN, currentIsPlaying ? 1.0f : 0.0f)
            .build();
        mediaSession.setPlaybackState(playbackState);
    }

    private PendingIntent makeServicePendingIntent(String action, int reqCode) {
        Intent intent = new Intent(this, MediaPlaybackService.class);
        intent.setAction(action);
        return PendingIntent.getService(
            this,
            reqCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
            this,
            100,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Notification.Action prevAction = new Notification.Action.Builder(
            android.R.drawable.ic_media_previous,
            "上一首",
            makeServicePendingIntent(ACTION_PREV, 101)
        ).build();

        Notification.Action playPauseAction = currentIsPlaying
            ? new Notification.Action.Builder(
                android.R.drawable.ic_media_pause,
                "暫停",
                makeServicePendingIntent(ACTION_PAUSE, 102)
            ).build()
            : new Notification.Action.Builder(
                android.R.drawable.ic_media_play,
                "播放",
                makeServicePendingIntent(ACTION_PLAY, 103)
            ).build();

        Notification.Action nextAction = new Notification.Action.Builder(
            android.R.drawable.ic_media_next,
            "下一首",
            makeServicePendingIntent(ACTION_NEXT, 104)
        ).build();

        Notification.MediaStyle mediaStyle = new Notification.MediaStyle()
            .setMediaSession(mediaSession.getSessionToken())
            .setShowActionsInCompactView(0, 1, 2);

        return new Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle(currentTitle)
            .setContentText(currentSubtitle)
            .setContentIntent(contentIntent)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setOngoing(currentIsPlaying)
            .addAction(prevAction)
            .addAction(playPauseAction)
            .addAction(nextAction)
            .setStyle(mediaStyle)
            .build();
    }

    private void acquireWakeLock() {
        if (wakeLock != null && !wakeLock.isHeld()) {
            wakeLock.acquire(4 * 60 * 60 * 1000L); // 最長單次 4 小時保護
        }
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) {
            try {
                wakeLock.release();
            } catch (Exception ignored) {
                // ignore
            }
        }
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        activelyPlaying = false;
        releaseWakeLock();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        activelyPlaying = false;
        releaseWakeLock();
        if (mediaSession != null) {
            mediaSession.setActive(false);
            mediaSession.release();
            mediaSession = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
