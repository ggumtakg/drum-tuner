import { Capacitor, registerPlugin } from '@capacitor/core';

export type NativeAppPlatform = 'android' | 'ios' | 'web';

export interface YouTubeVideoTarget {
  videoId: string;
  startSeconds: number;
}

export interface DecodedWavAudio {
  samples: Float32Array;
  sampleRate: number;
}

export interface InternalCaptureSupportResult {
  supported: boolean;
  sdkInt: number;
}

export interface InternalCaptureStatus {
  isCapturing: boolean;
  elapsedSec: number;
  maxDurationSec: number;
}

export interface StartInternalCaptureResult {
  started: boolean;
  sampleRate: number;
  maxDurationSec: number;
}

export interface StopInternalCaptureResult {
  wavBase64: string;
  sampleRate: number;
  durationSec: number;
  peakLevel: number;
  truncated: boolean;
}

export interface KeepScreenOnResult {
  enabled: boolean;
}

export interface SaveJsonFileResult {
  saved: boolean;
  cancelled?: boolean;
}

interface InternalAudioCaptureNativePlugin {
  isSupported(): Promise<InternalCaptureSupportResult>;
  getStatus(): Promise<InternalCaptureStatus>;
  startCapture(): Promise<StartInternalCaptureResult>;
  stopCapture(): Promise<StopInternalCaptureResult>;
  setKeepScreenOn(options: { enabled: boolean }): Promise<KeepScreenOnResult>;
  saveJsonFile(options: {
    filename: string;
    content: string;
  }): Promise<{ saved: boolean; cancelled?: boolean }>;
}

const InternalAudioCapture = registerPlugin<InternalAudioCaptureNativePlugin>(
  'InternalAudioCapture',
);

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_STANDARD_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);
const YOUTUBE_SHORT_HOSTS = new Set(['youtu.be', 'www.youtu.be']);
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export const MAX_INTERNAL_CAPTURE_SEC = 45;
export const IOS_YOUTUBE_RELAY_URL =
  'https://ggumtakg.github.io/drum-tuner/youtube-embed.html';

function parseYouTubeTimeParam(rawValue: string | null): number {
  if (!rawValue) {
    return 0;
  }
  const value = rawValue.trim().toLowerCase();
  if (!value) {
    return 0;
  }

  if (/^\d+$/.test(value)) {
    const secs = Number.parseInt(value, 10);
    return Number.isFinite(secs) && secs > 0 ? secs : 0;
  }

  const hmsMatch = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const hours = hmsMatch[1] ? Number.parseInt(hmsMatch[1], 10) : 0;
    const mins = hmsMatch[2] ? Number.parseInt(hmsMatch[2], 10) : 0;
    const secs = hmsMatch[3] ? Number.parseInt(hmsMatch[3], 10) : 0;
    const total = hours * 3600 + mins * 60 + secs;
    return Number.isFinite(total) && total > 0 ? total : 0;
  }

  return 0;
}

function extractStartSeconds(url: URL): number {
  const fromT = parseYouTubeTimeParam(url.searchParams.get('t'));
  if (fromT > 0) {
    return fromT;
  }
  const fromStart = parseYouTubeTimeParam(url.searchParams.get('start'));
  if (fromStart > 0) {
    return fromStart;
  }
  if (url.hash) {
    const hashQuery = url.hash.replace(/^#/, '');
    const hashParams = new URLSearchParams(hashQuery);
    const fromHashT = parseYouTubeTimeParam(hashParams.get('t') ?? hashParams.get('start'));
    if (fromHashT > 0) {
      return fromHashT;
    }
  }
  return 0;
}

/**
 * Extracts a canonical 11-character YouTube video ID and optional start timestamp
 * from standard YouTube URLs or a direct 11-character video ID.
 */
export function extractYouTubeVideoId(raw: string): YouTubeVideoTarget | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (YOUTUBE_VIDEO_ID_RE.test(trimmed)) {
    return { videoId: trimmed, startSeconds: 0 };
  }

  let candidateUrl = trimmed;
  if (!/^https?:\/\//i.test(candidateUrl)) {
    if (
      /^(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\//i.test(
        candidateUrl,
      )
    ) {
      candidateUrl = `https://${candidateUrl}`;
    } else {
      return null;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidateUrl);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split('/').filter(Boolean);
  let videoId: string | null = null;

  if (YOUTUBE_SHORT_HOSTS.has(host)) {
    videoId = segments[0] ?? null;
  } else if (YOUTUBE_STANDARD_HOSTS.has(host)) {
    if (segments[0] === 'watch') {
      videoId = parsed.searchParams.get('v');
    } else if (
      (segments[0] === 'shorts' || segments[0] === 'embed' || segments[0] === 'live') &&
      segments[1]
    ) {
      videoId = segments[1];
    }
  } else {
    return null;
  }

  if (!videoId || !YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    return null;
  }

  return {
    videoId,
    startSeconds: extractStartSeconds(parsed),
  };
}

export function buildYouTubeEmbedUrl(videoId: string, startSeconds = 0): string {
  const safeStart =
    Number.isFinite(startSeconds) && Math.floor(startSeconds) > 0
      ? Math.floor(startSeconds)
      : 0;
  const base = `https://www.youtube-nocookie.com/embed/${videoId}?playsinline=1&rel=0`;
  return safeStart > 0 ? `${base}&start=${safeStart}` : base;
}

export function buildYouTubePlayerFrameSrc(
  videoId: string,
  startSeconds = 0,
  useHostedRelay = false,
): string {
  if (typeof videoId !== 'string' || !YOUTUBE_VIDEO_ID_RE.test(videoId)) {
    return '';
  }
  if (!useHostedRelay) {
    return buildYouTubeEmbedUrl(videoId, startSeconds);
  }
  const safeStart =
    Number.isFinite(startSeconds) && Math.floor(startSeconds) > 0
      ? Math.floor(startSeconds)
      : 0;
  const base = `${IOS_YOUTUBE_RELAY_URL}?v=${videoId}`;
  return safeStart > 0 ? `${base}&start=${safeStart}` : base;
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 4 !== 0 || !BASE64_RE.test(cleaned)) {
    throw new Error('유효하지 않은 Base64 WAV 데이터입니다.');
  }

  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  throw new Error('이 환경에서는 Base64 디코딩을 지원하지 않습니다.');
}

function readAsciiFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

/**
 * Decodes a Base64-encoded PCM16 RIFF/WAVE file into normalized mono [-1, 1] Float32Array samples.
 * Works identically in Node (Vitest) and browser/Android WebView environments.
 */
export function decodePcm16WavBase64(wavBase64: string): DecodedWavAudio {
  const bytes = decodeBase64ToBytes(wavBase64);
  if (bytes.byteLength < 44) {
    throw new Error('WAV 헤더가 손상되었거나 크기가 너무 작습니다.');
  }

  if (readAsciiFourCC(bytes, 0) !== 'RIFF' || readAsciiFourCC(bytes, 8) !== 'WAVE') {
    throw new Error('유효한 RIFF/WAVE 형식의 WAV 데이터가 아닙니다.');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  let hasFmt = false;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;

  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAsciiFourCC(bytes, offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;

    if (payloadOffset + chunkSize > bytes.byteLength) {
      throw new Error(`WAV 청크(${chunkId}) 크기가 파일 길이를 초과합니다.`);
    }

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) {
        throw new Error('WAV fmt 청크 크기가 올바르지 않습니다.');
      }
      audioFormat = view.getUint16(payloadOffset, true);
      numChannels = view.getUint16(payloadOffset + 2, true);
      sampleRate = view.getUint32(payloadOffset + 4, true);
      bitsPerSample = view.getUint16(payloadOffset + 14, true);
      hasFmt = true;
    } else if (chunkId === 'data') {
      dataOffset = payloadOffset;
      dataSize = chunkSize;
      if (hasFmt) {
        break;
      }
    }

    offset = payloadOffset + chunkSize + (chunkSize % 2);
  }

  if (!hasFmt) {
    throw new Error('WAV 파일에서 fmt 청크를 찾을 수 없습니다.');
  }
  if (audioFormat !== 1) {
    throw new Error(`지원하지 않는 WAV 오디오 포맷입니다 (format=${audioFormat}).`);
  }
  if (bitsPerSample !== 16) {
    throw new Error(`16-bit PCM WAV만 지원합니다 (bitsPerSample=${bitsPerSample}).`);
  }
  if (numChannels < 1 || sampleRate <= 0) {
    throw new Error('WAV 채널 수 또는 샘플레이트가 올바르지 않습니다.');
  }
  if (dataOffset < 0) {
    throw new Error('WAV 파일에서 data 청크를 찾을 수 없습니다.');
  }

  const bytesPerFrame = numChannels * 2;
  const frameCount = Math.floor(dataSize / bytesPerFrame);
  const samples = new Float32Array(frameCount);

  if (numChannels === 1) {
    for (let i = 0; i < frameCount; i++) {
      samples[i] = view.getInt16(dataOffset + i * 2, true) / 32768;
    }
  } else {
    const scale = 1 / (numChannels * 32768);
    for (let i = 0; i < frameCount; i++) {
      let sum = 0;
      const frameBase = dataOffset + i * bytesPerFrame;
      for (let ch = 0; ch < numChannels; ch++) {
        sum += view.getInt16(frameBase + ch * 2, true);
      }
      samples[i] = sum * scale;
    }
  }

  return { samples, sampleRate };
}

export function getNativeAppPlatform(): NativeAppPlatform {
  if (!Capacitor.isNativePlatform()) {
    return 'web';
  }
  const platform = Capacitor.getPlatform();
  if (platform === 'android') {
    return 'android';
  }
  if (platform === 'ios') {
    return 'ios';
  }
  return 'web';
}

export function isAndroidNativeApp(): boolean {
  return getNativeAppPlatform() === 'android';
}

export function isIOSNativeApp(): boolean {
  return getNativeAppPlatform() === 'ios';
}

export function isMobileNativeApp(): boolean {
  const platform = getNativeAppPlatform();
  return platform === 'android' || platform === 'ios';
}

export async function checkInternalCaptureSupported(): Promise<InternalCaptureSupportResult> {
  if (!isMobileNativeApp()) {
    return { supported: false, sdkInt: 0 };
  }
  return InternalAudioCapture.isSupported();
}

export async function getInternalCaptureStatus(): Promise<InternalCaptureStatus> {
  if (!isMobileNativeApp()) {
    return {
      isCapturing: false,
      elapsedSec: 0,
      maxDurationSec: MAX_INTERNAL_CAPTURE_SEC,
    };
  }
  return InternalAudioCapture.getStatus();
}

export async function startInternalCapture(): Promise<StartInternalCaptureResult> {
  if (!isMobileNativeApp()) {
    throw new Error('내부 오디오 캡처는 모바일 앱(Android / iOS)에서만 지원됩니다.');
  }
  return InternalAudioCapture.startCapture();
}

export async function stopInternalCapture(): Promise<StopInternalCaptureResult> {
  if (!isMobileNativeApp()) {
    throw new Error('내부 오디오 캡처는 모바일 앱(Android / iOS)에서만 지원됩니다.');
  }
  return InternalAudioCapture.stopCapture();
}

export async function setNativeKeepScreenOn(enabled: boolean): Promise<boolean> {
  if (!isMobileNativeApp()) {
    return false;
  }
  try {
    const result = await InternalAudioCapture.setKeepScreenOn({ enabled: Boolean(enabled) });
    return Boolean(result?.enabled);
  } catch {
    return false;
  }
}

export async function saveNativeJsonFile(
  filename: string,
  content: string,
): Promise<{ saved: boolean; cancelled?: boolean }> {
  if (!isMobileNativeApp()) {
    return { saved: false };
  }
  return InternalAudioCapture.saveJsonFile({ filename, content });
}
