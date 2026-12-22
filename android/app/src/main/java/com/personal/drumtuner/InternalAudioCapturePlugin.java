package com.personal.drumtuner;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import android.view.Window;
import android.view.WindowManager;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "InternalAudioCapture",
    permissions = {
        @Permission(alias = "microphone", strings = { Manifest.permission.RECORD_AUDIO }),
    }
)
public class InternalAudioCapturePlugin extends Plugin {
    private final ExecutorService ioExecutor = Executors.newSingleThreadExecutor();
    private final AtomicBoolean startInProgress = new AtomicBoolean(false);

    @PluginMethod
    public void isSupported(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("supported", Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q);
        ret.put("sdkInt", Build.VERSION.SDK_INT);
        call.resolve(ret);
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        AudioCaptureService.StatusSnapshot snapshot = AudioCaptureService.getStatusSnapshot();
        JSObject ret = new JSObject();
        ret.put("isCapturing", snapshot.isCapturing);
        ret.put("elapsedSec", snapshot.elapsedSec);
        ret.put("maxDurationSec", snapshot.maxDurationSec);
        call.resolve(ret);
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            call.reject("Android 10 이상에서만 내부 오디오 캡처를 지원합니다.");
            return;
        }

        if (AudioCaptureService.isCurrentlyCapturing()) {
            call.reject("이미 내부 오디오 캡처가 진행 중입니다.");
            return;
        }

        if (!startInProgress.compareAndSet(false, true)) {
            call.reject("오디오 캡처 권한 요청이 이미 진행 중입니다.");
            return;
        }

        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micPermissionCallback");
            return;
        }

        launchMediaProjectionIntent(call);
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        if (call == null) {
            startInProgress.set(false);
            return;
        }

        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            startInProgress.set(false);
            call.reject("내부 오디오 캡처를 위해 오디오 권한(RECORD_AUDIO)이 필요합니다.");
            return;
        }

        launchMediaProjectionIntent(call);
    }

    private void launchMediaProjectionIntent(PluginCall call) {
        Context context = getContext();
        MediaProjectionManager projectionManager = context != null
            ? (MediaProjectionManager) context.getSystemService(Context.MEDIA_PROJECTION_SERVICE)
            : null;
        if (projectionManager == null) {
            startInProgress.set(false);
            call.reject("이 기기에서는 내부 오디오 캡처(MediaProjection)를 사용할 수 없습니다.");
            return;
        }

        try {
            Intent captureIntent;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                captureIntent = projectionManager.createScreenCaptureIntent(
                    MediaProjectionConfig.createConfigForDefaultDisplay()
                );
            } else {
                captureIntent = projectionManager.createScreenCaptureIntent();
            }
            startActivityForResult(call, captureIntent, "mediaProjectionCallback");
        } catch (Exception ex) {
            startInProgress.set(false);
            call.reject("화면/오디오 캡처 권한 창을 열 수 없습니다: " + ex.getMessage());
        }
    }

    @ActivityCallback
    private void mediaProjectionCallback(PluginCall call, ActivityResult result) {
        if (call == null) {
            startInProgress.set(false);
            return;
        }

        if (result == null || result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            startInProgress.set(false);
            call.reject("내부 오디오 캡처 권한이 취소되었습니다.");
            return;
        }

        Context context = getContext();
        if (context == null) {
            startInProgress.set(false);
            call.reject("앱 컨텍스트를 찾을 수 없어 캡처를 시작할 수 없습니다.");
            return;
        }

        AtomicBoolean settled = new AtomicBoolean(false);
        AudioCaptureService.prepareStart(new AudioCaptureService.StartCallback() {
            @Override
            public void onStarted(int sampleRate, int maxDurationSec) {
                startInProgress.set(false);
                if (settled.compareAndSet(false, true)) {
                    JSObject ret = new JSObject();
                    ret.put("started", true);
                    ret.put("sampleRate", sampleRate);
                    ret.put("maxDurationSec", maxDurationSec);
                    call.resolve(ret);
                }
            }

            @Override
            public void onFailed(String errorMessage) {
                startInProgress.set(false);
                if (settled.compareAndSet(false, true)) {
                    call.reject(
                        errorMessage != null && !errorMessage.isEmpty()
                            ? errorMessage
                            : "내부 오디오 캡처를 시작하지 못했습니다."
                    );
                }
            }
        });

        try {
            Intent serviceIntent = new Intent(context, AudioCaptureService.class);
            serviceIntent.putExtra(AudioCaptureService.EXTRA_RESULT_CODE, result.getResultCode());
            serviceIntent.putExtra(AudioCaptureService.EXTRA_RESULT_DATA, result.getData());
            ContextCompat.startForegroundService(context, serviceIntent);
        } catch (Exception ex) {
            AudioCaptureService.clearPendingStartCallback();
            startInProgress.set(false);
            if (settled.compareAndSet(false, true)) {
                call.reject("오디오 캡처 서비스를 시작하지 못했습니다: " + ex.getMessage());
            }
        }
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        Context context = getContext();
        ioExecutor.execute(() -> {
            try {
                AudioCaptureService.CaptureResult captured = AudioCaptureService.stopAndCollect(context);
                if (captured == null || captured.wavBytes == null || captured.wavBytes.length < 44) {
                    call.reject("수집된 내부 오디오 캡처 데이터가 없습니다.");
                    return;
                }

                String wavBase64 = Base64.encodeToString(captured.wavBytes, Base64.NO_WRAP);
                JSObject ret = new JSObject();
                ret.put("wavBase64", wavBase64);
                ret.put("sampleRate", captured.sampleRate);
                ret.put("durationSec", captured.durationSec);
                ret.put("peakLevel", captured.peakLevel);
                ret.put("truncated", captured.truncated);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("내부 오디오 캡처 종료 중 오류가 발생했습니다: " + ex.getMessage());
            }
        });
    }

    @PluginMethod
    public void setKeepScreenOn(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final Activity activity = getActivity();
        if (activity == null) {
            JSObject ret = new JSObject();
            ret.put("enabled", false);
            call.resolve(ret);
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                Window window = activity.getWindow();
                if (window == null) {
                    JSObject ret = new JSObject();
                    ret.put("enabled", false);
                    call.resolve(ret);
                    return;
                }
                if (enabled) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                }
                JSObject ret = new JSObject();
                ret.put("enabled", enabled);
                call.resolve(ret);
            } catch (Exception ex) {
                JSObject ret = new JSObject();
                ret.put("enabled", false);
                call.resolve(ret);
            }
        });
    }

    @PluginMethod
    public void saveJsonFile(PluginCall call) {
        String rawFilename = call.getString("filename", "drum-tuner-backup.json");
        String filename = (rawFilename != null && !rawFilename.trim().isEmpty())
            ? rawFilename.trim()
            : "drum-tuner-backup.json";
        String content = call.getString("content");
        if (content == null || content.isEmpty()) {
            call.reject("저장할 백업 데이터가 비어 있습니다.");
            return;
        }

        try {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType("application/json");
            intent.putExtra(Intent.EXTRA_TITLE, filename);
            startActivityForResult(call, intent, "handleSaveJsonFileResult");
        } catch (Exception ex) {
            call.reject("백업 파일을 저장하지 못했습니다.", ex);
        }
    }

    @ActivityCallback
    private void handleSaveJsonFileResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }

        if (
            result == null ||
            result.getResultCode() != Activity.RESULT_OK ||
            result.getData() == null ||
            result.getData().getData() == null
        ) {
            JSObject ret = new JSObject();
            ret.put("saved", false);
            ret.put("cancelled", true);
            call.resolve(ret);
            return;
        }

        final Uri uri = result.getData().getData();
        final String content = call.getString("content", "");
        final Context context = getContext();
        if (context == null) {
            call.reject("백업 파일을 저장하지 못했습니다.");
            return;
        }

        ioExecutor.execute(() -> {
            try (OutputStream out = context.getContentResolver().openOutputStream(uri)) {
                if (out == null) {
                    throw new IOException("출력 스트림을 열 수 없습니다.");
                }
                out.write(content.getBytes(StandardCharsets.UTF_8));
                out.flush();
                JSObject ret = new JSObject();
                ret.put("saved", true);
                call.resolve(ret);
            } catch (Exception ex) {
                call.reject("백업 파일을 저장하지 못했습니다.", ex);
            }
        });
    }

    @Override
    protected void handleOnDestroy() {
        startInProgress.set(false);
        AudioCaptureService.abortIfRunning(getContext());
        ioExecutor.shutdownNow();
        super.handleOnDestroy();
    }
}
