package com.personal.drumtuner;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Process;
import android.os.SystemClock;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;

public class AudioCaptureService extends Service {
    public static final int SAMPLE_RATE = 48000;
    public static final int MAX_DURATION_SEC = 45;
    private static final int NUM_CHANNELS = 1;
    private static final int BITS_PER_SAMPLE = 16;
    private static final int BYTES_PER_SAMPLE = BITS_PER_SAMPLE / 8;
    private static final int MAX_PCM_BYTES = SAMPLE_RATE * BYTES_PER_SAMPLE * MAX_DURATION_SEC;

    private static final String CHANNEL_ID = "drum_tuner_audio_capture";
    private static final int NOTIFICATION_ID = 41021;

    public static final String EXTRA_RESULT_CODE = "result_code";
    public static final String EXTRA_RESULT_DATA = "result_data";

    public interface StartCallback {
        void onStarted(int sampleRate, int maxDurationSec);

        void onFailed(String errorMessage);
    }

    public static final class StatusSnapshot {
        public final boolean isCapturing;
        public final double elapsedSec;
        public final int maxDurationSec;

        public StatusSnapshot(boolean isCapturing, double elapsedSec, int maxDurationSec) {
            this.isCapturing = isCapturing;
            this.elapsedSec = elapsedSec;
            this.maxDurationSec = maxDurationSec;
        }
    }

    public static final class CaptureResult {
        public final byte[] wavBytes;
        public final int sampleRate;
        public final double durationSec;
        public final double peakLevel;
        public final boolean truncated;

        public CaptureResult(
            byte[] wavBytes,
            int sampleRate,
            double durationSec,
            double peakLevel,
            boolean truncated
        ) {
            this.wavBytes = wavBytes;
            this.sampleRate = sampleRate;
            this.durationSec = durationSec;
            this.peakLevel = peakLevel;
            this.truncated = truncated;
        }
    }

    private static final Object STATE_LOCK = new Object();
    private static AudioCaptureService activeInstance;
    private static StartCallback pendingStartCallback;
    private static CaptureResult completedResult;
    private static boolean capturing = false;
    private static long captureStartElapsedMs = 0L;
    private static double lastElapsedSec = 0.0;

    private final Object resourceLock = new Object();
    private final Object pcmLock = new Object();
    private final ByteArrayOutputStream pcmBuffer = new ByteArrayOutputStream();

    private MediaProjection mediaProjection;
    private MediaProjection.Callback projectionCallback;
    private AudioRecord audioRecord;
    private Thread recordingThread;
    private volatile boolean stopRequested = false;
    private int peakAbsSample = 0;
    private boolean truncated = false;
    private boolean finalized = false;

    public static void prepareStart(StartCallback callback) {
        synchronized (STATE_LOCK) {
            completedResult = null;
            lastElapsedSec = 0.0;
            pendingStartCallback = callback;
        }
    }

    public static void clearPendingStartCallback() {
        synchronized (STATE_LOCK) {
            pendingStartCallback = null;
        }
    }

    public static boolean isCurrentlyCapturing() {
        synchronized (STATE_LOCK) {
            return capturing;
        }
    }

    public static StatusSnapshot getStatusSnapshot() {
        synchronized (STATE_LOCK) {
            double elapsed;
            if (capturing && captureStartElapsedMs > 0L) {
                elapsed = Math.min(
                    MAX_DURATION_SEC,
                    Math.max(0.0, (SystemClock.elapsedRealtime() - captureStartElapsedMs) / 1000.0)
                );
            } else {
                elapsed = lastElapsedSec;
            }
            return new StatusSnapshot(capturing, Math.round(elapsed * 100.0) / 100.0, MAX_DURATION_SEC);
        }
    }

    @Nullable
    public static CaptureResult stopAndCollect(Context context) {
        AudioCaptureService instance;
        Thread workerThread = null;
        synchronized (STATE_LOCK) {
            instance = activeInstance;
            if (instance != null) {
                workerThread = instance.recordingThread;
            }
        }

        if (instance != null) {
            instance.requestStopRecording();
            if (workerThread != null && workerThread != Thread.currentThread()) {
                try {
                    workerThread.join(3000L);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
            instance.finalizeAndCleanup();
        }

        CaptureResult result;
        synchronized (STATE_LOCK) {
            result = completedResult;
            completedResult = null;
            capturing = false;
            activeInstance = null;
            captureStartElapsedMs = 0L;
        }

        if (context != null) {
            try {
                context.stopService(new Intent(context, AudioCaptureService.class));
            } catch (Exception ignored) {
                // Service may already be stopped.
            }
        }

        return result;
    }

    public static void abortIfRunning(Context context) {
        clearPendingStartCallback();
        stopAndCollect(context);
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Android 14-16 (targetSdk 36): create notification channel & enter foreground FIRST
        // before calling getMediaProjection or taking any early failure exit.
        Notification notification = buildSilentNotification();
        int foregroundServiceType = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q
            ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
            : 0;
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, foregroundServiceType);
        } catch (Exception ex) {
            notifyStartFailed("내부 오디오 캡처 포그라운드 서비스를 시작할 수 없습니다: " + ex.getMessage());
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            notifyStartFailed("Android 10 이상에서만 내부 오디오 캡처를 지원합니다.");
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        if (intent == null) {
            notifyStartFailed("캡처 시작 요청 정보가 없습니다.");
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
        Intent resultData = getResultDataExtra(intent);
        if (resultCode != Activity.RESULT_OK || resultData == null) {
            notifyStartFailed("내부 오디오 캡처 권한 정보가 유효하지 않습니다.");
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        if (
            ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) !=
            PackageManager.PERMISSION_GRANTED
        ) {
            notifyStartFailed("오디오 녹음 권한(RECORD_AUDIO)이 승인되지 않았습니다.");
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        AudioCaptureService previousInstance;
        synchronized (STATE_LOCK) {
            previousInstance = activeInstance;
        }
        if (previousInstance != null && previousInstance != this) {
            previousInstance.requestStopRecording();
            previousInstance.finalizeAndCleanup();
        }

        startPlaybackCaptureQ(resultCode, resultData);
        return START_NOT_STICKY;
    }

    @SuppressWarnings("deprecation")
    @Nullable
    private static Intent getResultDataExtra(Intent intent) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent.class);
        }
        return intent.getParcelableExtra(EXTRA_RESULT_DATA);
    }

    @SuppressLint("MissingPermission")
    private void startPlaybackCaptureQ(int resultCode, Intent resultData) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            notifyStartFailed("Android 10 이상에서만 내부 오디오 캡처를 지원합니다.");
            stopSelfCleanly();
            return;
        }

        try {
            MediaProjectionManager projectionManager = (MediaProjectionManager) getSystemService(
                Context.MEDIA_PROJECTION_SERVICE
            );
            if (projectionManager == null) {
                notifyStartFailed("MediaProjectionManager를 가져올 수 없습니다.");
                stopSelfCleanly();
                return;
            }

            MediaProjection projection = projectionManager.getMediaProjection(resultCode, resultData);
            if (projection == null) {
                notifyStartFailed("MediaProjection 세션을 생성하지 못했습니다.");
                stopSelfCleanly();
                return;
            }

            MediaProjection.Callback callback = new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    requestStopRecording();
                }
            };
            // Required on Android 14+ before starting playback capture.
            projection.registerCallback(callback, new Handler(Looper.getMainLooper()));

            synchronized (resourceLock) {
                this.mediaProjection = projection;
                this.projectionCallback = callback;
            }

            AudioPlaybackCaptureConfiguration config = new AudioPlaybackCaptureConfiguration.Builder(projection)
                .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
                .addMatchingUid(Process.myUid())
                .build();

            AudioFormat audioFormat = new AudioFormat.Builder()
                .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                .setSampleRate(SAMPLE_RATE)
                .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                .build();

            int minBufferBytes = AudioRecord.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            );
            int targetBufferBytes = SAMPLE_RATE * BYTES_PER_SAMPLE / 5; // 200ms
            int bufferSize = minBufferBytes > 0
                ? Math.max(minBufferBytes * 2, targetBufferBytes)
                : Math.max(16384, targetBufferBytes);

            AudioRecord record = new AudioRecord.Builder()
                .setAudioFormat(audioFormat)
                .setBufferSizeInBytes(bufferSize)
                .setAudioPlaybackCaptureConfig(config)
                .build();

            if (record.getState() != AudioRecord.STATE_INITIALIZED) {
                record.release();
                releaseResources();
                notifyStartFailed("내부 오디오 AudioRecord 초기화에 실패했습니다.");
                stopSelfCleanly();
                return;
            }

            record.startRecording();
            if (record.getRecordingState() != AudioRecord.RECORDSTATE_RECORDING) {
                record.release();
                releaseResources();
                notifyStartFailed("내부 오디오 캡처를 시작하지 못했습니다.");
                stopSelfCleanly();
                return;
            }

            synchronized (resourceLock) {
                this.audioRecord = record;
            }

            synchronized (pcmLock) {
                pcmBuffer.reset();
                peakAbsSample = 0;
                truncated = false;
            }
            stopRequested = false;
            finalized = false;

            Thread worker = new Thread(() -> runCaptureLoop(record), "DrumTunerAudioCapture");
            this.recordingThread = worker;

            synchronized (STATE_LOCK) {
                activeInstance = this;
                capturing = true;
                captureStartElapsedMs = SystemClock.elapsedRealtime();
                lastElapsedSec = 0.0;
                completedResult = null;
            }

            worker.start();
            notifyStartSucceeded(SAMPLE_RATE, MAX_DURATION_SEC);
        } catch (Exception ex) {
            releaseResources();
            synchronized (STATE_LOCK) {
                if (activeInstance == this) {
                    activeInstance = null;
                }
                capturing = false;
                captureStartElapsedMs = 0L;
            }
            notifyStartFailed("내부 오디오 캡처 초기화 중 오류가 발생했습니다: " + ex.getMessage());
            stopSelfCleanly();
        }
    }

    private void runCaptureLoop(AudioRecord record) {
        byte[] chunk = new byte[4096];
        try {
            while (!stopRequested) {
                int bytesRead = record.read(chunk, 0, chunk.length);
                if (bytesRead > 0) {
                    int alignedBytes = bytesRead & ~1;
                    if (alignedBytes == 0) {
                        continue;
                    }
                    synchronized (pcmLock) {
                        int remaining = MAX_PCM_BYTES - pcmBuffer.size();
                        int toWrite = Math.min(alignedBytes, remaining);
                        if (toWrite > 0) {
                            pcmBuffer.write(chunk, 0, toWrite);
                            updatePeakLevel(chunk, toWrite);
                        }
                        if (pcmBuffer.size() >= MAX_PCM_BYTES) {
                            truncated = true;
                            stopRequested = true;
                            break;
                        }
                    }
                } else if (bytesRead < 0) {
                    break;
                }
            }
        } catch (Exception ignored) {
            // Recording interrupted or stopped externally.
        } finally {
            finalizeAndCleanup();
        }
    }

    private void updatePeakLevel(byte[] buffer, int length) {
        int localPeak = peakAbsSample;
        for (int i = 0; i + 1 < length; i += 2) {
            int sample = (short) ((buffer[i] & 0xFF) | (buffer[i + 1] << 8));
            int absSample = sample == Short.MIN_VALUE ? 32768 : Math.abs(sample);
            if (absSample > localPeak) {
                localPeak = absSample;
            }
        }
        peakAbsSample = localPeak;
    }

    private void requestStopRecording() {
        stopRequested = true;
        synchronized (resourceLock) {
            if (audioRecord != null) {
                try {
                    if (audioRecord.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                        audioRecord.stop();
                    }
                } catch (IllegalStateException ignored) {
                    // Already stopped.
                }
            }
        }
    }

    private void finalizeAndCleanup() {
        boolean shouldFinalize = false;
        synchronized (STATE_LOCK) {
            if (!finalized) {
                finalized = true;
                shouldFinalize = true;
            }
        }

        if (shouldFinalize) {
            byte[] pcmBytes;
            int localPeak;
            boolean localTruncated;
            synchronized (pcmLock) {
                pcmBytes = pcmBuffer.toByteArray();
                localPeak = peakAbsSample;
                localTruncated = truncated;
            }

            byte[] wavBytes = buildWavBytes(pcmBytes, SAMPLE_RATE);
            double durationSec = Math.round(
                (pcmBytes.length / (double) (SAMPLE_RATE * BYTES_PER_SAMPLE)) * 100.0
            ) / 100.0;
            double peakLevel = Math.min(1.0, localPeak / 32768.0);
            CaptureResult result = new CaptureResult(
                wavBytes,
                SAMPLE_RATE,
                durationSec,
                peakLevel,
                localTruncated
            );

            synchronized (STATE_LOCK) {
                completedResult = result;
                lastElapsedSec = durationSec;
                capturing = false;
                captureStartElapsedMs = 0L;
                if (activeInstance == this) {
                    activeInstance = null;
                }
            }
        }

        releaseResources();
        stopSelfCleanly();
    }

    private void releaseResources() {
        AudioRecord recordToRelease;
        MediaProjection projectionToStop;
        MediaProjection.Callback callbackToUnregister;

        synchronized (resourceLock) {
            recordToRelease = this.audioRecord;
            this.audioRecord = null;
            projectionToStop = this.mediaProjection;
            this.mediaProjection = null;
            callbackToUnregister = this.projectionCallback;
            this.projectionCallback = null;
        }

        if (recordToRelease != null) {
            try {
                if (recordToRelease.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    recordToRelease.stop();
                }
            } catch (Exception ignored) {
                // Ignore stop errors during cleanup.
            }
            try {
                recordToRelease.release();
            } catch (Exception ignored) {
                // Ignore release errors during cleanup.
            }
        }

        if (projectionToStop != null) {
            if (callbackToUnregister != null) {
                try {
                    projectionToStop.unregisterCallback(callbackToUnregister);
                } catch (Exception ignored) {
                    // Ignore unregister errors.
                }
            }
            try {
                projectionToStop.stop();
            } catch (Exception ignored) {
                // Ignore stop errors.
            }
        }
    }

    private void stopSelfCleanly() {
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {
            // Foreground may not have been active.
        }
        stopSelf();
    }

    @Override
    public void onDestroy() {
        requestStopRecording();
        Thread worker = this.recordingThread;
        if (worker != null && worker != Thread.currentThread()) {
            try {
                worker.join(1500L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        finalizeAndCleanup();
        super.onDestroy();
    }

    private Notification buildSilentNotification() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (manager != null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "드럼 오디오 내부 캡처",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("앱 내 유튜브 드럼 구간 오디오 캡처 진행 상태");
                channel.setSound(null, null);
                channel.enableVibration(false);
                channel.setShowBadge(false);
                manager.createNotificationChannel(channel);
            }
        }

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("드럼 튜너 오디오 캡처 중")
            .setContentText("앱 내 재생 중인 유튜브 드럼 구간을 캡처하고 있습니다.")
            .setSmallIcon(R.mipmap.ic_launcher)
            .setOngoing(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build();
    }

    private static void notifyStartSucceeded(int sampleRate, int maxDurationSec) {
        StartCallback cb;
        synchronized (STATE_LOCK) {
            cb = pendingStartCallback;
            pendingStartCallback = null;
        }
        if (cb != null) {
            cb.onStarted(sampleRate, maxDurationSec);
        }
    }

    private static void notifyStartFailed(String message) {
        StartCallback cb;
        synchronized (STATE_LOCK) {
            cb = pendingStartCallback;
            pendingStartCallback = null;
        }
        if (cb != null) {
            cb.onFailed(message);
        }
    }

    static byte[] buildWavBytes(byte[] pcmBytes, int sampleRate) {
        int dataLength = pcmBytes.length;
        int byteRate = sampleRate * NUM_CHANNELS * BYTES_PER_SAMPLE;
        short blockAlign = (short) (NUM_CHANNELS * BYTES_PER_SAMPLE);

        ByteBuffer buffer = ByteBuffer.allocate(44 + dataLength);
        buffer.order(ByteOrder.LITTLE_ENDIAN);

        // RIFF header
        buffer.put((byte) 'R');
        buffer.put((byte) 'I');
        buffer.put((byte) 'F');
        buffer.put((byte) 'F');
        buffer.putInt(36 + dataLength);
        buffer.put((byte) 'W');
        buffer.put((byte) 'A');
        buffer.put((byte) 'V');
        buffer.put((byte) 'E');

        // fmt subchunk
        buffer.put((byte) 'f');
        buffer.put((byte) 'm');
        buffer.put((byte) 't');
        buffer.put((byte) ' ');
        buffer.putInt(16); // PCM fmt chunk size
        buffer.putShort((short) 1); // AudioFormat = 1 (PCM)
        buffer.putShort((short) NUM_CHANNELS);
        buffer.putInt(sampleRate);
        buffer.putInt(byteRate);
        buffer.putShort(blockAlign);
        buffer.putShort((short) BITS_PER_SAMPLE);

        // data subchunk
        buffer.put((byte) 'd');
        buffer.put((byte) 'a');
        buffer.put((byte) 't');
        buffer.put((byte) 'a');
        buffer.putInt(dataLength);
        buffer.put(pcmBytes);

        return buffer.array();
    }
}
