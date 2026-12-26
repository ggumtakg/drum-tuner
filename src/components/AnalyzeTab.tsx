import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import {
  MAX_INTERNAL_CAPTURE_SEC,
  buildYouTubePlayerFrameSrc,
  checkInternalCaptureSupported,
  decodePcm16WavBase64,
  extractYouTubeVideoId,
  getInternalCaptureStatus,
  getNativeAppPlatform,
  startInternalCapture,
  stopInternalCapture,
  type YouTubeVideoTarget,
} from '../audio/internalAudioCapture.ts';
import {
  analyzeDrumAudio,
  type AudioAnalysisResult,
  type DetectedDrumCandidate,
} from '../dsp/index.ts';

export interface AnalyzeTabProps {
  onPreviewCandidate: (candidate: DetectedDrumCandidate) => void;
  onApplyCandidateToTuner: (candidate: DetectedDrumCandidate) => void;
  onSaveCandidatePreset: (candidate: DetectedDrumCandidate) => string | null;
  onBeforeStartCapture?: () => Promise<void> | void;
  onCaptureStateChange?: (capturing: boolean) => void;
  simError?: string | null;
}

const DRUM_TYPE_LABELS: Record<DetectedDrumCandidate['drumType'], string> = {
  kick: '킥',
  tom: '탐',
  snare: '스네어',
};

const SILENT_CAPTURE_PEAK_THRESHOLD = 0.00015;

type AudioContextCtor = typeof AudioContext;

function createDecodingAudioContext(): AudioContext | null {
  const win = window as Window & {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const Ctor = win.AudioContext ?? win.webkitAudioContext ?? null;
  if (!Ctor) {
    return null;
  }
  return new Ctor();
}

function downmixToMono(buffer: AudioBuffer): Float32Array {
  const { numberOfChannels, length } = buffer;
  if (numberOfChannels <= 0 || length <= 0) {
    return new Float32Array(0);
  }
  if (numberOfChannels === 1) {
    return new Float32Array(buffer.getChannelData(0));
  }
  const mono = new Float32Array(length);
  const scale = 1 / numberOfChannels;
  for (let ch = 0; ch < numberOfChannels; ch++) {
    const channelData = buffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += channelData[i] * scale;
    }
  }
  return mono;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return '0.0초';
  }
  if (seconds < 60) {
    return `${seconds.toFixed(1)}초`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = seconds - mins * 60;
  return `${mins}분 ${secs.toFixed(1)}초`;
}

function formatClock(seconds: number): string {
  const clamped = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

export function AnalyzeTab({
  onPreviewCandidate,
  onApplyCandidateToTuner,
  onSaveCandidatePreset,
  onBeforeStartCapture,
  onCaptureStateChange,
  simError = null,
}: AnalyzeTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const onCaptureStateChangeRef = useRef(onCaptureStateChange);
  onCaptureStateChangeRef.current = onCaptureStateChange;
  const analysisSeqRef = useRef(0);
  const isCapturingRef = useRef(false);
  const isStoppingRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);
  const pollInFlightRef = useRef(false);
  const captureStartMsRef = useRef(0);

  const nativePlatform = getNativeAppPlatform();
  const isNativeCaptureApp = nativePlatform === 'android' || nativePlatform === 'ios';
  const isIOSApp = nativePlatform === 'ios';

  // YouTube player & mobile native internal capture state
  const [ytInput, setYtInput] = useState('');
  const [ytInputError, setYtInputError] = useState<string | null>(null);
  const [loadedVideo, setLoadedVideo] = useState<YouTubeVideoTarget | null>(null);
  const [videoLoadKey, setVideoLoadKey] = useState(0);

  const [captureSupported, setCaptureSupported] = useState<boolean | null>(
    isNativeCaptureApp ? null : false,
  );
  const [isCapturing, setIsCapturing] = useState(false);
  const [isCaptureStarting, setIsCaptureStarting] = useState(false);
  const [isCaptureStopping, setIsCaptureStopping] = useState(false);
  const [captureElapsedSec, setCaptureElapsedSec] = useState(0);
  const [captureMaxSec, setCaptureMaxSec] = useState(MAX_INTERNAL_CAPTURE_SEC);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);

  // Shared analysis result state
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [result, setResult] = useState<AudioAnalysisResult | null>(null);
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [ytGuideOpen, setYtGuideOpen] = useState(false);

  const clearPollTimer = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollInFlightRef.current = false;
  };

  const finishCaptureAndAnalyze = async (autoStopped: boolean) => {
    if (isStoppingRef.current) {
      return;
    }
    isStoppingRef.current = true;
    clearPollTimer();
    isCapturingRef.current = false;
    if (mountedRef.current) {
      setIsCapturing(false);
      setIsCaptureStopping(true);
      setCaptureError(null);
      setCaptureNotice(null);
    }

    const seq = ++analysisSeqRef.current;

    try {
      const captured = await stopInternalCapture();
      if (!mountedRef.current || seq !== analysisSeqRef.current) {
        return;
      }

      if (!Number.isFinite(captured.peakLevel) || captured.peakLevel < SILENT_CAPTURE_PEAK_THRESHOLD) {
        setCaptureError(
          '캡처된 오디오 신호가 없습니다. 유튜브 영상 재생을 켜고 휴대폰 미디어 볼륨이 음소거(0)가 아닌지 확인해 주세요.',
        );
        return;
      }

      setIsAnalyzing(true);
      setAnalysisError(null);
      setSaveError(null);
      setSavedIds(new Set());

      const { samples, sampleRate } = decodePcm16WavBase64(captured.wavBase64);
      if (samples.length === 0) {
        setCaptureError(
          '캡처된 오디오 길이가 너무 짧습니다. 드럼 소리가 재생되는 구간을 몇 초 이상 캡처해 주세요.',
        );
        return;
      }

      // Yield a tick so loading state renders before CPU analysis
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });
      if (!mountedRef.current || seq !== analysisSeqRef.current) {
        return;
      }

      const analysis = analyzeDrumAudio(samples, sampleRate);
      if (!mountedRef.current || seq !== analysisSeqRef.current) {
        return;
      }

      setFileName(
        captured.truncated
          ? `유튜브 구간 캡처 (최대 ${MAX_INTERNAL_CAPTURE_SEC}초)`
          : `유튜브 구간 캡처 (${formatDuration(captured.durationSec)})`,
      );
      if (captured.truncated || autoStopped) {
        setCaptureNotice(
          `최대 캡처 길이(${MAX_INTERNAL_CAPTURE_SEC}초)에 도달해 자동으로 캡처를 마치고 분석했습니다.`,
        );
      }
      setResult(analysis);
    } catch (error) {
      if (mountedRef.current && seq === analysisSeqRef.current) {
        setCaptureError(
          getErrorMessage(
            error,
            '캡처된 오디오를 분석하지 못했습니다. 다시 시도해 주세요.',
          ),
        );
      }
    } finally {
      isStoppingRef.current = false;
      if (mountedRef.current && seq === analysisSeqRef.current) {
        setIsCaptureStopping(false);
        setIsAnalyzing(false);
      }
    }
  };

  const startCapturePolling = (initialMaxSec: number) => {
    clearPollTimer();
    let currentMaxSec =
      initialMaxSec > 0 ? initialMaxSec : MAX_INTERNAL_CAPTURE_SEC;
    pollTimerRef.current = window.setInterval(() => {
      if (!mountedRef.current || !isCapturingRef.current || isStoppingRef.current) {
        return;
      }
      const localElapsed = Math.min(
        currentMaxSec,
        Math.max(0, (Date.now() - captureStartMsRef.current) / 1000),
      );
      setCaptureElapsedSec(localElapsed);

      if (pollInFlightRef.current) {
        return;
      }
      pollInFlightRef.current = true;
      void getInternalCaptureStatus()
        .then((status) => {
          if (!mountedRef.current || !isCapturingRef.current || isStoppingRef.current) {
            return;
          }
          if (status.maxDurationSec > 0) {
            currentMaxSec = status.maxDurationSec;
            setCaptureMaxSec(status.maxDurationSec);
          }
          if (status.isCapturing) {
            captureStartMsRef.current = Date.now() - status.elapsedSec * 1000;
            setCaptureElapsedSec(status.elapsedSec);
          } else {
            // Auto-stopped at 45s cap or MediaProjection stopped by system: collect & analyze automatically
            void finishCaptureAndAnalyze(true);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          pollInFlightRef.current = false;
        });
    }, 500);
  };

  useEffect(() => {
    if (!isNativeCaptureApp) {
      return;
    }
    let cancelled = false;
    void checkInternalCaptureSupported()
      .then((res) => {
        if (!cancelled && mountedRef.current) {
          setCaptureSupported(res.supported);
        }
      })
      .catch(() => {
        if (!cancelled && mountedRef.current) {
          setCaptureSupported(false);
        }
      });

    void getInternalCaptureStatus()
      .then((status) => {
        if (
          cancelled ||
          !mountedRef.current ||
          !status.isCapturing ||
          isCapturingRef.current ||
          isStoppingRef.current
        ) {
          return;
        }
        const maxSec =
          status.maxDurationSec > 0 ? status.maxDurationSec : MAX_INTERNAL_CAPTURE_SEC;
        const elapsed =
          Number.isFinite(status.elapsedSec) && status.elapsedSec > 0
            ? status.elapsedSec
            : 0;
        setCaptureMaxSec(maxSec);
        setCaptureElapsedSec(elapsed);
        captureStartMsRef.current = Date.now() - elapsed * 1000;
        isCapturingRef.current = true;
        setIsCapturing(true);
        startCapturePolling(maxSec);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNativeCaptureApp]);

  useEffect(() => {
    onCaptureStateChange?.(isCapturing);
  }, [isCapturing, onCaptureStateChange]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearPollTimer();
      analysisSeqRef.current++;
      onCaptureStateChangeRef.current?.(false);
      if (isCapturingRef.current) {
        isCapturingRef.current = false;
        void stopInternalCapture().catch(() => undefined);
      }
    };
  }, []);

  const handleLoadYouTube = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isCapturing || isCaptureStarting || isCaptureStopping) {
      return;
    }

    const parsed = extractYouTubeVideoId(ytInput);
    if (!parsed) {
      setYtInputError(
        '올바른 유튜브 영상 링크 또는 11자리 영상 ID를 입력해 주세요. (예: https://youtu.be/...)',
      );
      return;
    }

    setYtInputError(null);
    setCaptureError(null);
    setCaptureNotice(null);
    setLoadedVideo(parsed);
    setVideoLoadKey((prev) => prev + 1);
  };

  const handleCloseVideo = () => {
    if (isCapturing || isCaptureStarting || isCaptureStopping) {
      return;
    }
    setLoadedVideo(null);
    setCaptureError(null);
    setCaptureNotice(null);
  };

  const handleStartCapture = async () => {
    if (isCapturing || isCaptureStarting || isCaptureStopping || isAnalyzing) {
      return;
    }

    setCaptureError(null);
    setCaptureNotice(null);
    setIsCaptureStarting(true);

    try {
      await onBeforeStartCapture?.();
      if (!mountedRef.current) {
        return;
      }
      const started = await startInternalCapture();
      if (!mountedRef.current) {
        void stopInternalCapture().catch(() => undefined);
        return;
      }
      const maxSec = started.maxDurationSec > 0 ? started.maxDurationSec : MAX_INTERNAL_CAPTURE_SEC;
      setCaptureMaxSec(maxSec);
      setCaptureElapsedSec(0);
      captureStartMsRef.current = Date.now();
      isCapturingRef.current = true;
      setIsCapturing(true);
      startCapturePolling(maxSec);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      isCapturingRef.current = false;
      setIsCapturing(false);
      setCaptureError(
        getErrorMessage(error, '내부 오디오 캡처를 시작하지 못했습니다. 권한 설정을 확인해 주세요.'),
      );
    } finally {
      if (mountedRef.current) {
        setIsCaptureStarting(false);
      }
    }
  };

  const handleOpenFilePicker = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset input value so re-selecting the same file triggers onChange again
    event.target.value = '';
    if (!file) {
      return;
    }

    const seq = ++analysisSeqRef.current;
    setIsAnalyzing(true);
    setFileName(file.name);
    setAnalysisError(null);
    setCaptureError(null);
    setCaptureNotice(null);
    setSaveError(null);
    setResult(null);
    setSavedIds(new Set());

    let audioCtx: AudioContext | null = null;
    try {
      audioCtx = createDecodingAudioContext();
      if (!audioCtx) {
        if (seq === analysisSeqRef.current) {
          setAnalysisError('이 브라우저에서는 오디오 디코딩(Web Audio API)을 지원하지 않습니다.');
        }
        return;
      }

      const arrayBuffer = await file.arrayBuffer();
      if (arrayBuffer.byteLength === 0) {
        if (seq === analysisSeqRef.current) {
          setAnalysisError('선택한 파일이 비어 있습니다. 다른 오디오 파일을 선택해 주세요.');
        }
        return;
      }

      const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
      if (seq !== analysisSeqRef.current) {
        return;
      }

      if (audioBuffer.length === 0 || audioBuffer.numberOfChannels === 0) {
        setAnalysisError('오디오 데이터가 비어 있어 분석할 수 없습니다.');
        return;
      }

      const mono = downmixToMono(audioBuffer);
      // Yield a tick so the loading state renders smoothly before CPU analysis
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, 0);
      });
      if (seq !== analysisSeqRef.current) {
        return;
      }

      const analysis = analyzeDrumAudio(mono, audioBuffer.sampleRate);
      if (seq !== analysisSeqRef.current) {
        return;
      }

      setResult(analysis);
    } catch {
      if (seq === analysisSeqRef.current) {
        setAnalysisError(
          '오디오 파일을 디코딩할 수 없습니다. 지원되는 형식(.mp3, .wav, .m4a 등)인지 확인해 주세요.',
        );
      }
    } finally {
      if (audioCtx && audioCtx.state !== 'closed') {
        void audioCtx.close().catch(() => undefined);
      }
      if (seq === analysisSeqRef.current) {
        setIsAnalyzing(false);
      }
    }
  };

  const handleSaveCandidate = (candidate: DetectedDrumCandidate) => {
    setSaveError(null);
    const err = onSaveCandidatePreset(candidate);
    if (err) {
      setSaveError(err);
      return;
    }
    setSavedIds((prev) => {
      const next = new Set(prev);
      next.add(candidate.id);
      return next;
    });
  };

  const captureBusy = isCapturing || isCaptureStarting || isCaptureStopping;

  return (
    <div className="tab-stack">
      <header className="page-header">
        <h1>오디오 분석</h1>
        <p className="page-subtitle">
          유튜브 드럼 영상 구간 캡처 또는 음원 파일로 드럼 조율 주파수를 오프라인 분석합니다.
        </p>
      </header>

      <section className="card yt-player-card" aria-label="유튜브 영상 재생 및 구간 분석">
        <div className="yt-card-header">
          <div>
            <h2 className="section-title">유튜브 영상 재생 &amp; 구간 분석</h2>
            <p className="setting-help">
              유튜브 링크를 불러와 원하는 드럼 구간을 재생하면서 바로 소리를 분석할 수 있습니다.
            </p>
          </div>
          {loadedVideo && (
            <button
              type="button"
              className="btn btn-ghost btn-compact"
              disabled={captureBusy}
              onClick={handleCloseVideo}
            >
              영상 닫기
            </button>
          )}
        </div>

        <form className="yt-url-form" onSubmit={handleLoadYouTube}>
          <label className="yt-url-field">
            <span className="sr-only">유튜브 영상 URL 또는 영상 ID</span>
            <input
              type="text"
              className="note-text-input"
              placeholder="유튜브 링크 또는 11자리 영상 ID 붙여넣기"
              value={ytInput}
              disabled={captureBusy}
              onChange={(e) => {
                setYtInput(e.target.value);
                if (ytInputError) {
                  setYtInputError(null);
                }
              }}
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary yt-load-btn"
            disabled={captureBusy}
          >
            영상 불러오기
          </button>
        </form>

        {ytInputError && (
          <p className="field-error" role="alert">
            {ytInputError}
          </p>
        )}

        {loadedVideo && (
          <div className="yt-player-section">
            <div className="yt-iframe-shell">
              <iframe
                key={`${loadedVideo.videoId}-${loadedVideo.startSeconds}-${videoLoadKey}`}
                className="yt-iframe"
                src={buildYouTubePlayerFrameSrc(
                  loadedVideo.videoId,
                  loadedVideo.startSeconds,
                  isIOSApp,
                )}
                title="유튜브 드럼 영상 플레이어"
                allow="autoplay; encrypted-media; picture-in-picture"
                allowFullScreen
                referrerPolicy="strict-origin-when-cross-origin"
              />
            </div>

            <div className="yt-capture-panel">
              {isNativeCaptureApp ? (
                captureSupported === false ? (
                  <p className="yt-capture-notice">
                    {isIOSApp
                      ? 'iOS 시뮬레이터 또는 화면/오디오 기록이 제한된 기기에서는 앱 내 유튜브 오디오 직접 캡처를 사용할 수 없습니다. 아래 오디오 파일 업로드 또는 PC CLI를 이용해 주세요.'
                      : 'Android 10 이상 기기에서만 앱 내 유튜브 오디오 직접 캡처를 지원합니다. 아래 오디오 파일 업로드 또는 PC CLI를 이용해 주세요.'}
                  </p>
                ) : isCapturing ? (
                  <div className="yt-capture-active">
                    <div className="yt-capture-status-row tabular" role="status" aria-live="polite">
                      <span className="yt-rec-dot" aria-hidden="true" />
                      <strong>
                        캡처 중 {formatClock(captureElapsedSec)} / 최대{' '}
                        {formatClock(captureMaxSec)}
                      </strong>
                    </div>
                    <button
                      type="button"
                      className="btn btn-capture-stop"
                      disabled={isCaptureStopping}
                      onClick={() => {
                        void finishCaptureAndAnalyze(false);
                      }}
                    >
                      ■ 캡처 중지 및 분석
                    </button>
                  </div>
                ) : (
                  <div className="yt-capture-idle">
                    <button
                      type="button"
                      className="btn btn-capture-start"
                      disabled={isCaptureStarting || isCaptureStopping || isAnalyzing}
                      onClick={() => {
                        void handleStartCapture();
                      }}
                    >
                      {isCaptureStarting
                        ? '캡처 권한 확인 중...'
                        : isCaptureStopping || isAnalyzing
                          ? '캡처 오디오 분석 중...'
                          : '● 이 구간 소리 캡처 시작'}
                    </button>
                    <p className="yt-capture-steps">
                      1) 위 영상에서 원하는 드럼 구간 재생 → 2) 캡처 시작 → 3) 몇 초 뒤 중지 및 분석
                    </p>
                  </div>
                )
              ) : (
                <p className="yt-capture-notice">
                  앱 내 유튜브 오디오 직접 캡처는 설치형 앱(Android APK / iOS IPA)에서 지원됩니다. 웹·홈 화면 앱(PWA)에서는 아래 오디오 파일 업로드 또는 PC CLI를 이용해 주세요.
                </p>
              )}

              {isNativeCaptureApp && captureSupported !== false && (
                <p className="yt-capture-steps">
                  {isIOSApp
                    ? "iOS 권한 창에 '화면 기록'으로 표시되지만, 실제로는 화면 영상을 전혀 저장하지 않으며 드럼 튜너 앱 안에서 재생되는 오디오만 분석에 사용 후 즉시 폐기됩니다."
                    : "Android 권한 창에 '화면 공유/녹화'로 표시되지만, 실제로는 화면을 전혀 캡처·저장하지 않으며 드럼 튜너 앱 안에서 재생되는 오디오만 분석에 사용 후 즉시 폐기됩니다."}
                </p>
              )}

              {captureNotice && (
                <p className="yt-capture-info" role="status">
                  {captureNotice}
                </p>
              )}

              {captureError && (
                <p className="field-error" role="alert">
                  {captureError}
                </p>
              )}

              <p className="yt-embed-note">
                ※ 게시자가 외부 임베드를 막아둔 일부 영상은 앱 내 재생이 제한될 수 있습니다.
              </p>
            </div>
          </div>
        )}
      </section>

      {result && (
        <section className="card analyze-summary-card" aria-label="분석 결과 요약">
          <div className="analyze-summary-header">
            <h2 className="section-title">분석 요약</h2>
            {fileName && <span className="analyze-filename">{fileName}</span>}
          </div>

          <div className="analyze-metrics-grid tabular">
            <div className="analyze-metric-box">
              <span className="analyze-metric-label">분석 길이</span>
              <strong>{formatDuration(result.durationSec)}</strong>
            </div>
            <div className="analyze-metric-box">
              <span className="analyze-metric-label">감지 타격</span>
              <strong>{result.validHitCount}회</strong>
            </div>
            <div className="analyze-metric-box">
              <span className="analyze-metric-label">드럼 후보</span>
              <strong>{result.candidates.length}개</strong>
            </div>
          </div>

          {result.hasStrongAccompaniment && result.accompanimentNotice && (
            <div className="accompaniment-warning" role="alert">
              <strong>반주 주의</strong>
              <p>{result.accompanimentNotice}</p>
            </div>
          )}
        </section>
      )}

      {simError && (
        <p className="field-error" role="alert">
          {simError}
        </p>
      )}

      {saveError && (
        <p className="field-error" role="alert">
          {saveError}
        </p>
      )}

      {result && result.candidates.length === 0 && (
        <section className="card empty-state" role="status">
          <p>
            감지된 드럼 타격이 없거나 주파수를 안정적으로 추출하지 못했습니다.
            <br />
            드럼 소리가 또렷한 파일이나 단독 연주 구간으로 다시 시도해 주세요.
          </p>
        </section>
      )}

      {result && result.candidates.length > 0 && (
        <section className="list-section" aria-label="감지된 드럼 후보 목록">
          <div className="list-section-header">
            <h2 className="section-title">감지된 드럼 후보 ({result.candidates.length})</h2>
          </div>

          <ul className="item-list">
            {result.candidates.map((candidate) => {
              const isSaved = savedIds.has(candidate.id);
              const confidencePct = Math.round(candidate.confidence * 100);

              return (
                <li key={candidate.id} className="card candidate-card">
                  <div className="candidate-top">
                    <div className="candidate-title-row">
                      <span className="badge badge-drum-type">
                        {DRUM_TYPE_LABELS[candidate.drumType]}
                      </span>
                      <strong className="candidate-name">{candidate.suggestedLabel}</strong>
                      {isSaved && <span className="badge badge-active">저장 완료</span>}
                    </div>

                    <div className="candidate-pitch-row tabular">
                      <span className="candidate-hz">{candidate.estimatedHz.toFixed(1)} Hz</span>
                      <span className="badge badge-note">{candidate.noteLabel}</span>
                    </div>
                  </div>

                  <div className="candidate-meta-row tabular">
                    <span>감지 {candidate.hitCount}회</span>
                    <span>·</span>
                    <span>신뢰도 {confidencePct}%</span>
                  </div>

                  {candidate.drumType === 'snare' &&
                    candidate.suggestedBatterHz !== undefined &&
                    candidate.suggestedResoHz !== undefined && (
                      <p className="candidate-snare-note tabular">
                        참고 상피 ~{candidate.suggestedBatterHz} Hz / 하피 ~
                        {candidate.suggestedResoHz} Hz (영상 소리 기반 참고 비율)
                      </p>
                    )}

                  <div className="candidate-actions">
                    <button
                      type="button"
                      className="btn btn-secondary btn-compact"
                      onClick={() => onPreviewCandidate(candidate)}
                    >
                      🥁 미리듣기
                    </button>
                    <button
                      type="button"
                      className="btn btn-primary btn-compact"
                      onClick={() => onApplyCandidateToTuner(candidate)}
                    >
                      튜너에 적용
                    </button>
                    <button
                      type="button"
                      className="btn btn-accent-outline btn-compact"
                      onClick={() => handleSaveCandidate(candidate)}
                    >
                      {isSaved ? '다시 저장' : '프리셋 저장'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="card analyze-upload-card" aria-label="오디오 파일 분석">
        <h2 className="section-title">오디오 파일 분석 (.mp3 / .wav / .m4a)</h2>
        <input
          ref={fileInputRef}
          type="file"
          accept="audio/*,.wav,.mp3,.m4a,.ogg,.flac,.aac"
          className="sr-only"
          onChange={(e) => {
            void handleFileChange(e);
          }}
        />
        <button
          type="button"
          className="btn btn-secondary btn-analyze-upload"
          disabled={isAnalyzing || captureBusy}
          onClick={handleOpenFilePicker}
        >
          {isAnalyzing ? '오디오 분석 중...' : '오디오 파일 선택 (.mp3 / .wav / .m4a 등)'}
        </button>
        <p className="setting-help">
          서버 전송 없이 기기 안에서 최대 90초 구간을 오프라인으로 분석합니다.
        </p>

        {analysisError && (
          <p className="field-error" role="alert">
            {analysisError}
          </p>
        )}
      </section>

      <section className="card settings-panel yt-guide-card" aria-label="유튜브 영상 분석 방법">
        <button
          type="button"
          className="settings-toggle-header"
          aria-expanded={ytGuideOpen}
          onClick={() => setYtGuideOpen((prev) => !prev)}
        >
          <div className="settings-toggle-info">
            <span className="setting-label">유튜브 영상 분석 방법 (PC 도구)</span>
            <span className="settings-summary-text">
              유튜브 음원 추출·분석 CLI 명령 안내
            </span>
          </div>
          <span className="settings-chevron">{ytGuideOpen ? '접기 ▲' : '펼치기 ▼'}</span>
        </button>

        {ytGuideOpen && (
          <div className="settings-body yt-guide-body">
            <p className="yt-guide-desc">
              웹 브라우저나 임베드가 제한된 영상은 PC에서 아래 명령으로 구간을 분석하거나{' '}
              <code>.wav</code> 파일을 저장한 뒤, 위 오디오 파일 분석으로 불러와 바로 튜너에
              적용할 수 있습니다.
            </p>
            <pre className="yt-command-box">
              <code>
                npm run analyze:yt -- &quot;유튜브링크&quot; --start 0 --duration 60 --save-wav
                drum.wav
              </code>
            </pre>
          </div>
        )}
      </section>
    </div>
  );
}
