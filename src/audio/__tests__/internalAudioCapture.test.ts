import { describe, expect, it } from 'vitest';
import {
  buildYouTubeEmbedUrl,
  decodePcm16WavBase64,
  extractYouTubeVideoId,
  saveNativeJsonFile,
} from '../internalAudioCapture.ts';

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function createPcm16MonoWavBytes(
  samples: Float32Array,
  sampleRate: number,
  extraChunk?: { id: string; payload: Uint8Array },
): Uint8Array {
  const dataLength = samples.length * 2;
  const extraSize = extraChunk
    ? 8 + extraChunk.payload.length + (extraChunk.payload.length % 2)
    : 0;
  const totalLength = 44 + extraSize + dataLength;
  const bytes = new Uint8Array(totalLength);
  const view = new DataView(bytes.buffer);

  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) {
      bytes[offset + i] = text.charCodeAt(i);
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, totalLength - 8, true);
  writeAscii(8, 'WAVE');

  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byteRate
  view.setUint16(32, 2, true); // blockAlign
  view.setUint16(34, 16, true); // bitsPerSample

  let offset = 36;
  if (extraChunk) {
    writeAscii(offset, extraChunk.id);
    view.setUint32(offset + 4, extraChunk.payload.length, true);
    bytes.set(extraChunk.payload, offset + 8);
    offset += 8 + extraChunk.payload.length + (extraChunk.payload.length % 2);
  }

  writeAscii(offset, 'data');
  view.setUint32(offset + 4, dataLength, true);
  const dataOffset = offset + 8;

  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(dataOffset + i * 2, int16, true);
  }

  return bytes;
}

describe('extractYouTubeVideoId', () => {
  it('extracts video IDs from all 7 supported YouTube URL formats and direct ID', () => {
    const expectedId = 'dQw4w9WgXcQ';
    const cases = [
      `https://www.youtube.com/watch?v=${expectedId}`,
      `https://m.youtube.com/watch?v=${expectedId}&feature=youtu.be`,
      `https://youtu.be/${expectedId}`,
      `https://www.youtube.com/shorts/${expectedId}`,
      `https://www.youtube.com/embed/${expectedId}`,
      `https://www.youtube.com/live/${expectedId}`,
      expectedId,
    ];

    for (const input of cases) {
      expect(extractYouTubeVideoId(input)).toEqual({
        videoId: expectedId,
        startSeconds: 0,
      });
    }
  });

  it('parses start timestamps in h/m/s, seconds, and start query formats', () => {
    expect(
      extractYouTubeVideoId('https://www.youtube.com/watch?v=abcDEF_1234&t=1m25s'),
    ).toEqual({
      videoId: 'abcDEF_1234',
      startSeconds: 85,
    });

    expect(extractYouTubeVideoId('https://youtu.be/abcDEF_1234?t=90s')).toEqual({
      videoId: 'abcDEF_1234',
      startSeconds: 90,
    });

    expect(extractYouTubeVideoId('https://youtu.be/abcDEF_1234?t=90')).toEqual({
      videoId: 'abcDEF_1234',
      startSeconds: 90,
    });

    expect(
      extractYouTubeVideoId('https://www.youtube.com/embed/abcDEF_1234?start=30'),
    ).toEqual({
      videoId: 'abcDEF_1234',
      startSeconds: 30,
    });

    expect(
      extractYouTubeVideoId('youtube.com/watch?v=abcDEF_1234&t=1h2m3s'),
    ).toEqual({
      videoId: 'abcDEF_1234',
      startSeconds: 3723,
    });
  });

  it('returns null for invalid URLs, non-YouTube domains, or malformed video IDs', () => {
    const invalidCases = [
      '',
      '   ',
      'https://example.com/watch?v=dQw4w9WgXcQ',
      'https://www.youtube.com/watch?v=short',
      'https://www.youtube.com/watch?v=tooLongVideoId123',
      'https://www.youtube.com/channel/UC1234567890',
      'https://youtu.be/',
      'not a youtube link',
      'ftp://youtube.com/watch?v=dQw4w9WgXcQ',
    ];

    for (const input of invalidCases) {
      expect(extractYouTubeVideoId(input)).toBeNull();
    }
  });

  it('builds youtube-nocookie embed URL with playsinline and optional start', () => {
    expect(buildYouTubeEmbedUrl('dQw4w9WgXcQ')).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1&rel=0',
    );
    expect(buildYouTubeEmbedUrl('dQw4w9WgXcQ', 85)).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1&rel=0&start=85',
    );
    expect(buildYouTubeEmbedUrl('dQw4w9WgXcQ', -10)).toBe(
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?playsinline=1&rel=0',
    );
  });
});

describe('decodePcm16WavBase64', () => {
  it('round-trips a 44-byte RIFF/WAVE 16-bit mono PCM signal via Base64 accurately', () => {
    const sampleRate = 48000;
    const count = 480; // 10ms at 48kHz
    const original = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      original[i] = 0.75 * Math.sin((2 * Math.PI * 180 * i) / sampleRate);
    }

    const wavBytes = createPcm16MonoWavBytes(original, sampleRate);
    expect(wavBytes.byteLength).toBe(44 + count * 2);

    const decoded = decodePcm16WavBase64(encodeBytesToBase64(wavBytes));
    expect(decoded.sampleRate).toBe(sampleRate);
    expect(decoded.samples.length).toBe(count);

    let maxErr = 0;
    for (let i = 0; i < count; i++) {
      const err = Math.abs(decoded.samples[i] - original[i]);
      if (err > maxErr) {
        maxErr = err;
      }
    }
    expect(maxErr).toBeLessThan(0.0001);
  });

  it('skips non-data chunks before locating the data chunk', () => {
    const original = new Float32Array([0, 0.5, -0.5, 0.25]);
    const wavBytes = createPcm16MonoWavBytes(original, 48000, {
      id: 'JUNK',
      payload: new Uint8Array([1, 2, 3]), // odd length tests RIFF word alignment
    });

    const decoded = decodePcm16WavBase64(encodeBytesToBase64(wavBytes));
    expect(decoded.sampleRate).toBe(48000);
    expect(decoded.samples.length).toBe(4);
    expect(decoded.samples[1]).toBeCloseTo(0.5, 3);
    expect(decoded.samples[2]).toBeCloseTo(-0.5, 3);
  });

  it('rejects corrupted WAV headers, unsupported formats, and invalid Base64', () => {
    // Invalid Base64
    expect(() => decodePcm16WavBase64('not-valid-base64!!!')).toThrow();

    // Too short
    expect(() => decodePcm16WavBase64(encodeBytesToBase64(new Uint8Array(12)))).toThrow();

    // Bad RIFF magic
    const valid = createPcm16MonoWavBytes(new Float32Array([0, 0.25]), 48000);
    const badRiff = new Uint8Array(valid);
    badRiff[0] = 'X'.charCodeAt(0);
    expect(() => decodePcm16WavBase64(encodeBytesToBase64(badRiff))).toThrow();

    // Bad WAVE magic
    const badWave = new Uint8Array(valid);
    badWave[8] = 'X'.charCodeAt(0);
    expect(() => decodePcm16WavBase64(encodeBytesToBase64(badWave))).toThrow();

    // Non-PCM format (IEEE float = 3)
    const badFormat = new Uint8Array(valid);
    new DataView(badFormat.buffer).setUint16(20, 3, true);
    expect(() => decodePcm16WavBase64(encodeBytesToBase64(badFormat))).toThrow();

    // Truncated data payload
    const truncated = valid.slice(0, valid.length - 2);
    expect(() => decodePcm16WavBase64(encodeBytesToBase64(truncated))).toThrow();
  });
});

describe('saveNativeJsonFile', () => {
  it('returns { saved: false } safely on non-Android environments', async () => {
    await expect(saveNativeJsonFile('backup.json', '{"version":1}')).resolves.toEqual({
      saved: false,
    });
  });
});
