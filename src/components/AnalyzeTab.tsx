import { useRef, useState, type ChangeEvent } from 'react';
import {
  analyzeDrumAudio,
  type AudioAnalysisResult,
  type DetectedDrumCandidate,
} from '../dsp/index.ts';

export interface AnalyzeTabProps {
  onPreviewCandidate: (candidate: DetectedDrumCandidate) => void;
  onApplyCandidateToTuner: (candidate: DetectedDrumCandidate) => void;
  onSaveCandidatePreset: (candidate: DetectedDrumCandidate) => string | null;
  simError?: string | null;
}

const DRUM_TYPE_LABELS: Record<DetectedDrumCandidate['drumType'], string> = {
  kick: '킥',
  tom: '탐',
  snare: '스네어',
};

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

export function AnalyzeTab({
  onPreviewCandidate,
  onApplyCandidateToTuner,
  onSaveCandidatePreset,
  simError = null,
}: AnalyzeTabProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const analysisSeqRef = useRef(0);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [fileName, setFileName] = useState<string | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [result, setResult] = useState<AudioAnalysisResult | null>(null);
  const [savedIds, setSavedIds] = useState<Set<string>>(() => new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  const [ytGuideOpen, setYtGuideOpen] = useState(false);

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

  return (
    <div className="tab-stack">
      <header className="page-header">
        <h1>오디오 분석</h1>
        <p className="page-subtitle">
          녹음·음원 파일에서 드럼 타격을 오프라인으로 분석해 주파수 후보를 추출합니다.
        </p>
      </header>

      <section className="card analyze-upload-card" aria-label="오디오 파일 선택">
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
          className="btn btn-primary btn-analyze-upload"
          disabled={isAnalyzing}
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
              모바일 앱·브라우저에서는 플랫폼 정책 및 CORS 제한으로 유튜브 오디오 스트림을 직접
              다운로드할 수 없습니다. PC에서 아래 명령으로 구간을 분석하거나{' '}
              <code>.wav</code> 파일을 저장한 뒤, 위 버튼으로 불러와 바로 튜너에 적용하세요.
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
