#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeDrumAudio } from '../src/dsp/audioAnalyzer.ts';

const TARGET_SAMPLE_RATE = 48000;
const DEFAULT_START_SEC = 0;
const DEFAULT_DURATION_SEC = 60;

const DRUM_TYPE_KR = {
  kick: '킥',
  tom: '탐',
  snare: '스네어',
};

function printUsage() {
  console.log(`
드럼 튜너 PC 오디오/유튜브 조율 분석 CLI

사용법:
  npm run analyze:yt -- <YouTube URL 또는 로컬 오디오 경로> [옵션]
  node scripts/analyze-youtube.mjs <YouTube URL 또는 로컬 오디오 경로> [옵션]

옵션:
  --start <초>        분석 시작 위치 (기본값: ${DEFAULT_START_SEC})
  --duration <초>     분석 길이, 초 단위 (기본값: ${DEFAULT_DURATION_SEC})
  --save-wav <경로>   추출한 모노 WAV 파일을 지정 경로에 저장
  -h, --help          도움말 출력

예시:
  npm run analyze:yt -- "https://www.youtube.com/watch?v=..." --start 10 --duration 45
  npm run analyze:yt -- ./drum-solo.wav --duration 30 --save-wav ./clip.wav

참고:
  YouTube URL 분석 및 MP3/M4A 등 비-WAV 포맷 디코딩에는 yt-dlp 및 ffmpeg가 필요합니다.
  Windows 설치: winget install yt-dlp.yt-dlp Gyan.FFmpeg
  (로컬 .wav 파일은 ffmpeg 미설치 환경에서도 직접 파싱하여 분석할 수 있습니다.)

주의: 개인 학습·드럼 조율 참고 목적 및 이용 권한이 있는 음원에 한해 사용해 주세요.
`.trim());
}

function printDependencyInstallGuide(missingTools) {
  console.error(`\n[오류] 필요한 외부 도구가 설치되어 있지 않습니다: ${missingTools.join(', ')}`);
  console.error('아래 명령으로 설치한 뒤 터미널을 재시작해 다시 실행해 주세요:\n');
  console.error('  Windows (winget): winget install yt-dlp.yt-dlp Gyan.FFmpeg');
  console.error('  macOS (Homebrew): brew install yt-dlp ffmpeg');
  console.error('  Linux (apt):      sudo apt install yt-dlp ffmpeg\n');
}

function parseArgs(argv) {
  let target = null;
  let startSec = DEFAULT_START_SEC;
  let durationSec = DEFAULT_DURATION_SEC;
  let saveWav = null;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
      continue;
    }
    if (arg === '--start') {
      const next = argv[++i];
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error(`--start 값은 0 이상의 숫자여야 합니다 (입력값: ${next ?? '없음'})`);
      }
      startSec = parsed;
      continue;
    }
    if (arg === '--duration') {
      const next = argv[++i];
      const parsed = Number(next);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`--duration 값은 0보다 큰 숫자여야 합니다 (입력값: ${next ?? '없음'})`);
      }
      durationSec = parsed;
      continue;
    }
    if (arg === '--save-wav') {
      const next = argv[++i];
      if (!next || next.startsWith('-')) {
        throw new Error('--save-wav 뒤에 저장할 파일 경로를 지정해 주세요.');
      }
      saveWav = next;
      continue;
    }
    if (arg.startsWith('-')) {
      throw new Error(`알 수 없는 옵션입니다: ${arg}`);
    }
    if (target === null) {
      target = arg;
    } else {
      throw new Error(`입력이 중복되었습니다: ${arg}`);
    }
  }

  return { target, startSec, durationSec, saveWav, help };
}

function hasCommand(cmd, versionFlag = '--version') {
  const res = spawnSync(cmd, [versionFlag], { stdio: 'ignore' });
  return !res.error && res.status === 0;
}

function isRemoteUrl(value) {
  return /^https?:\/\//i.test(value) || /^(www\.)?(youtube\.com|youtu\.be)\//i.test(value);
}

function isSameLocalPath(pathA, pathB) {
  const resolvedA = path.resolve(pathA);
  const resolvedB = path.resolve(pathB);
  if (resolvedA === resolvedB) {
    return true;
  }
  if (process.platform === 'win32' && resolvedA.toLowerCase() === resolvedB.toLowerCase()) {
    return true;
  }
  return false;
}

function decodeWithFfmpeg(inputPath, startSec, durationSec, saveWavPath) {
  const baseArgs = ['-hide_banner', '-loglevel', 'error'];
  if (startSec > 0) {
    baseArgs.push('-ss', String(startSec));
  }
  baseArgs.push('-i', inputPath, '-t', String(durationSec), '-ac', '1', '-ar', String(TARGET_SAMPLE_RATE));

  if (saveWavPath) {
    if (isSameLocalPath(inputPath, saveWavPath)) {
      throw new Error(
        `원본 파일 훼손 방지를 위해 입력 파일과 동일한 경로로 --save-wav를 저장할 수 없습니다: ${path.resolve(saveWavPath)}`,
      );
    }
    const resolvedOut = path.resolve(saveWavPath);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    const wavRes = spawnSync('ffmpeg', [...baseArgs, '-y', '-c:a', 'pcm_s16le', resolvedOut], {
      encoding: 'utf8',
    });
    if (wavRes.error) {
      throw new Error(`WAV 저장 중 ffmpeg 실행 오류: ${wavRes.error.message}`);
    }
    if (wavRes.status !== 0) {
      throw new Error(`WAV 저장 중 ffmpeg 오류: ${(wavRes.stderr || '').trim()}`);
    }
  }

  const pcmRes = spawnSync('ffmpeg', [...baseArgs, '-f', 'f32le', 'pipe:1'], {
    maxBuffer: 256 * 1024 * 1024,
  });
  if (pcmRes.error) {
    throw new Error(`오디오 디코딩 중 ffmpeg 실행 오류: ${pcmRes.error.message}`);
  }
  if (pcmRes.status !== 0) {
    const errText = pcmRes.stderr ? pcmRes.stderr.toString('utf8').trim() : '알 수 없는 오류';
    throw new Error(`오디오 디코딩 중 ffmpeg 오류: ${errText}`);
  }

  const rawBuf = pcmRes.stdout;
  const alignedBytes = rawBuf.byteLength - (rawBuf.byteLength % 4);
  const sampleCount = alignedBytes / 4;
  const samples = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = rawBuf.readFloatLE(i * 4);
  }
  return { samples, sampleRate: TARGET_SAMPLE_RATE };
}

function parseWavBuffer(buffer, startSec, durationSec) {
  if (
    buffer.byteLength < 44 ||
    buffer.toString('ascii', 0, 4) !== 'RIFF' ||
    buffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('유효한 RIFF/WAVE 파일이 아닙니다.');
  }

  let audioFormat = null;
  let numChannels = null;
  let sampleRate = null;
  let bitsPerSample = null;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;

    if (chunkId === 'fmt ' && chunkSize >= 16 && bodyStart + 16 <= buffer.byteLength) {
      audioFormat = buffer.readUInt16LE(bodyStart);
      numChannels = buffer.readUInt16LE(bodyStart + 2);
      sampleRate = buffer.readUInt32LE(bodyStart + 4);
      bitsPerSample = buffer.readUInt16LE(bodyStart + 14);
      if (audioFormat === 0xfffe && chunkSize >= 40 && bodyStart + 26 <= buffer.byteLength) {
        audioFormat = buffer.readUInt16LE(bodyStart + 24);
      }
    } else if (chunkId === 'data') {
      dataOffset = bodyStart;
      dataSize = Math.min(chunkSize, buffer.byteLength - bodyStart);
    }

    if (audioFormat !== null && dataOffset !== -1) {
      break;
    }

    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat === null || numChannels === null || sampleRate === null || bitsPerSample === null) {
    throw new Error('WAV 파일에서 fmt 청크를 찾을 수 없습니다.');
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    throw new Error(`유효하지 않은 WAV 샘플레이트입니다 (sampleRate=${sampleRate}).`);
  }
  if (!Number.isFinite(numChannels) || numChannels <= 0) {
    throw new Error(`유효하지 않은 WAV 채널 수입니다 (numChannels=${numChannels}).`);
  }
  if (dataOffset === -1 || dataSize <= 0) {
    throw new Error('WAV 파일에서 오디오 data 청크를 찾을 수 없습니다.');
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(
      `지원하지 않는 WAV 압축 포맷입니다 (format=${audioFormat}). ffmpeg 설치 후 다시 시도해 주세요.`,
    );
  }

  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = bytesPerSample * numChannels;
  if (!Number.isInteger(bytesPerSample) || blockAlign <= 0) {
    throw new Error(`유효하지 않은 WAV 비트 심도입니다 (${bitsPerSample}-bit).`);
  }

  const totalFrames = Math.floor(dataSize / blockAlign);
  const startFrame = Math.min(totalFrames, Math.floor(startSec * sampleRate));
  const maxFrames = Math.floor(durationSec * sampleRate);
  const frameCount = Math.max(0, Math.min(totalFrames - startFrame, maxFrames));

  const samples = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) {
    const frameByteOffset = dataOffset + (startFrame + f) * blockAlign;
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const samplePos = frameByteOffset + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitsPerSample === 32) {
        val = buffer.readFloatLE(samplePos);
      } else if (audioFormat === 1 && bitsPerSample === 8) {
        val = (buffer.readUInt8(samplePos) - 128) / 128;
      } else if (audioFormat === 1 && bitsPerSample === 16) {
        val = buffer.readInt16LE(samplePos) / 32768;
      } else if (audioFormat === 1 && bitsPerSample === 24) {
        const b0 = buffer.readUInt8(samplePos);
        const b1 = buffer.readUInt8(samplePos + 1);
        const b2 = buffer.readInt8(samplePos + 2);
        val = ((b2 << 16) | (b1 << 8) | b0) / 8388608;
      } else if (audioFormat === 1 && bitsPerSample === 32) {
        val = buffer.readInt32LE(samplePos) / 2147483648;
      } else {
        throw new Error(`지원하지 않는 WAV 비트 심도입니다 (${bitsPerSample}-bit, format=${audioFormat}).`);
      }
      sum += val;
    }
    samples[f] = sum / numChannels;
  }

  return { samples, sampleRate };
}

function writeMonoPcm16Wav(filePath, samples, sampleRate) {
  const resolvedOut = path.resolve(filePath);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });

  const dataByteLength = samples.length * 2;
  const buf = Buffer.alloc(44 + dataByteLength);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataByteLength, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM fmt chunk size
  buf.writeUInt16LE(1, 20); // PCM integer
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataByteLength, 40);

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  fs.writeFileSync(resolvedOut, buf);
}

function formatResult(target, startSec, sampleRate, result, saveWavPath) {
  console.log('\n============================================================');
  console.log(' 드럼 튜너 오디오 주파수 분석 결과');
  console.log('============================================================');
  console.log(` 대상: ${target}`);
  console.log(
    ` 분석 구간: ${startSec.toFixed(1)}s ~ ${(startSec + result.durationSec).toFixed(1)}s (${result.durationSec.toFixed(2)}초, ${sampleRate} Hz)`,
  );
  console.log(` 탐지 온셋: ${result.totalOnsets}회 / 유효 드럼 타격: ${result.validHitCount}회`);

  if (saveWavPath) {
    console.log(` 저장된 WAV: ${path.resolve(saveWavPath)}`);
  }

  if (result.hasStrongAccompaniment && result.accompanimentNotice) {
    console.log('\n [주의] ' + result.accompanimentNotice);
  }

  if (result.candidates.length === 0) {
    console.log('\n 분석 가능한 드럼 타격을 찾지 못했습니다.');
    console.log(' - 드럼 솔로나 반주가 적은 구간(--start, --duration)을 지정해 다시 시도해 보세요.\n');
    return;
  }

  console.log('\n 추정 드럼 목록:');
  result.candidates.forEach((cand, idx) => {
    const typeLabel = DRUM_TYPE_KR[cand.drumType] ?? cand.drumType;
    const confidencePct = Math.round(cand.confidence * 100);
    const times = cand.sampleTimestampsSec.map((t) => `${(startSec + t).toFixed(2)}s`).join(', ');
    console.log(
      `  ${idx + 1}. ${cand.suggestedLabel} (${typeLabel}) — ${cand.estimatedHz.toFixed(1)} Hz (${cand.noteLabel}) | 타격 ${cand.hitCount}회 | 신뢰도 ${confidencePct}%`,
    );
    if (
      cand.drumType === 'snare' &&
      cand.suggestedBatterHz !== undefined &&
      cand.suggestedResoHz !== undefined
    ) {
      console.log(
        `     └ 스네어 양면 참고 비율: 상피(Batter) ~${cand.suggestedBatterHz} Hz / 하피(Reso) ~${cand.suggestedResoHz} Hz`,
      );
    }
    if (times) {
      console.log(`     └ 대표 타격 시각: ${times}`);
    }
  });
  console.log('');
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[오류] ${err instanceof Error ? err.message : String(err)}`);
    printUsage();
    process.exit(1);
  }

  if (args.help) {
    printUsage();
    process.exit(0);
  }

  if (!args.target) {
    console.error('[오류] 분석할 YouTube URL 또는 로컬 오디오 파일 경로를 입력해 주세요.');
    printUsage();
    process.exit(1);
  }

  const remote = isRemoteUrl(args.target);
  if (!remote && args.saveWav && isSameLocalPath(args.target, args.saveWav)) {
    throw new Error(
      `원본 파일 훼손 방지를 위해 입력 파일과 동일한 경로로 --save-wav를 저장할 수 없습니다: ${path.resolve(args.saveWav)}`,
    );
  }

  const ffmpegAvailable = hasCommand('ffmpeg', '-version');

  if (remote) {
    const ytDlpAvailable = hasCommand('yt-dlp', '--version');
    const missing = [];
    if (!ytDlpAvailable) missing.push('yt-dlp');
    if (!ffmpegAvailable) missing.push('ffmpeg');
    if (missing.length > 0) {
      printDependencyInstallGuide(missing);
      process.exit(1);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'drum-tuner-yt-'));
    try {
      console.log('[1/2] yt-dlp로 오디오 스트림을 다운로드하는 중...');
      const outputTemplate = path.join(tmpDir, 'source.%(ext)s');
      const dlRes = spawnSync(
        'yt-dlp',
        ['-x', '--no-playlist', '-o', outputTemplate, args.target],
        { stdio: 'inherit' },
      );
      if (dlRes.error) {
        throw new Error(`yt-dlp 실행 오류: ${dlRes.error.message}`);
      }
      if (dlRes.status !== 0) {
        throw new Error('yt-dlp 오디오 다운로드에 실패했습니다.');
      }

      const files = fs.readdirSync(tmpDir);
      if (files.length === 0) {
        throw new Error('다운로드된 오디오 파일을 찾을 수 없습니다.');
      }
      const downloadedPath = path.join(tmpDir, files[0]);

      console.log('[2/2] ffmpeg로 48 kHz 모노 PCM 변환 및 드럼 주파수 분석 중...');
      const { samples, sampleRate } = decodeWithFfmpeg(
        downloadedPath,
        args.startSec,
        args.durationSec,
        args.saveWav,
      );
      const result = analyzeDrumAudio(samples, sampleRate, { maxDurationSec: args.durationSec });
      formatResult(args.target, args.startSec, sampleRate, result, args.saveWav);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    return;
  }

  // Local audio file
  const localPath = path.resolve(args.target);
  if (!fs.existsSync(localPath)) {
    console.error(`[오류] 파일을 찾을 수 없습니다: ${localPath}`);
    process.exit(1);
  }

  let decoded;
  if (ffmpegAvailable) {
    decoded = decodeWithFfmpeg(localPath, args.startSec, args.durationSec, args.saveWav);
  } else if (path.extname(localPath).toLowerCase() === '.wav') {
    const rawBuffer = fs.readFileSync(localPath);
    decoded = parseWavBuffer(rawBuffer, args.startSec, args.durationSec);
    if (args.saveWav) {
      writeMonoPcm16Wav(args.saveWav, decoded.samples, decoded.sampleRate);
    }
  } else {
    printDependencyInstallGuide(['ffmpeg']);
    process.exit(1);
  }

  const result = analyzeDrumAudio(decoded.samples, decoded.sampleRate, {
    maxDurationSec: args.durationSec,
  });
  formatResult(localPath, args.startSec, decoded.sampleRate, result, args.saveWav);
}

try {
  main();
} catch (err) {
  console.error(`\n[오류] ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
}
