export const NOTE_NAMES = [
  'C',
  'C#',
  'D',
  'D#',
  'E',
  'F',
  'F#',
  'G',
  'G#',
  'A',
  'A#',
  'B',
] as const;

export type NoteName = (typeof NOTE_NAMES)[number];

export interface NoteInfo {
  name: NoteName;
  octave: number;
  label: string;
  cents: number;
}

export interface ResolvedNote {
  name: NoteName;
  octave: number;
  label: string;
  frequencyHz: number;
}

export type TuningStatus = 'low' | 'in-tune' | 'high';

export interface TuningEvaluation {
  deltaHz: number;
  status: TuningStatus;
  normalizedOffset: number;
  measuredNote: NoteInfo;
  targetNote: NoteInfo;
}

export interface ChromaticTuningEvaluation extends TuningEvaluation {
  nearestTargetHz: number;
  cents: number;
}

const A4_HZ = 440;
const A4_MIDI = 69;
const DEFAULT_MIN_HZ = 30;
const DEFAULT_MAX_HZ = 600;
const DEFAULT_PREFERRED_OCTAVE = 3;

const LETTER_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

function roundToOneDecimal(hz: number): number {
  return Math.round(hz * 10) / 10;
}

function validateHzRange(minHz: number, maxHz: number): void {
  if (!Number.isFinite(minHz) || minHz <= 0) {
    throw new RangeError(`minHz must be a finite positive number, received: ${minHz}`);
  }
  if (!Number.isFinite(maxHz) || maxHz < minHz) {
    throw new RangeError(`maxHz must be a finite number >= minHz, received: ${maxHz}`);
  }
}

/**
 * Converts an equal-tempered musical note name and octave (A4 = 440 Hz) to Hz (rounded to 1 decimal place).
 */
export function noteToFrequency(name: NoteName, octave: number): number {
  const semitone = NOTE_NAMES.indexOf(name);
  if (semitone === -1) {
    throw new RangeError(`Unknown note name: ${String(name)}`);
  }
  if (!Number.isFinite(octave) || !Number.isInteger(octave)) {
    throw new RangeError(`Octave must be a finite integer, received: ${octave}`);
  }

  const midi = (octave + 1) * 12 + semitone;
  const hz = A4_HZ * Math.pow(2, (midi - A4_MIDI) / 12);
  return roundToOneDecimal(hz);
}

/**
 * Returns valid octaves (ascending) for a given note whose frequency falls within [minHz, maxHz].
 */
export function getValidOctavesForNote(
  name: NoteName,
  minHz: number = DEFAULT_MIN_HZ,
  maxHz: number = DEFAULT_MAX_HZ,
): number[] {
  const semitone = NOTE_NAMES.indexOf(name);
  if (semitone === -1) {
    throw new RangeError(`Unknown note name: ${String(name)}`);
  }
  validateHzRange(minHz, maxHz);

  const minMidi = Math.floor(A4_MIDI + 12 * Math.log2(minHz / A4_HZ)) - 2;
  const maxMidi = Math.ceil(A4_MIDI + 12 * Math.log2(maxHz / A4_HZ)) + 2;
  const startOctave = Math.floor(minMidi / 12) - 1;
  const endOctave = Math.floor(maxMidi / 12) - 1;

  const octaves: number[] = [];
  for (let octave = startOctave; octave <= endOctave; octave++) {
    const hz = noteToFrequency(name, octave);
    if (hz >= minHz && hz <= maxHz) {
      octaves.push(octave);
    }
  }
  return octaves;
}

/**
 * Resolves a note name and preferred octave into a valid target frequency within [minHz, maxHz].
 * If preferredOctave is outside the valid range, selects the closest valid octave.
 */
export function resolveNoteToTargetHz(
  name: NoteName,
  preferredOctave: number,
  minHz: number = DEFAULT_MIN_HZ,
  maxHz: number = DEFAULT_MAX_HZ,
): ResolvedNote {
  const validOctaves = getValidOctavesForNote(name, minHz, maxHz);
  if (validOctaves.length === 0) {
    throw new RangeError(
      `No valid octave for note ${name} within [${minHz}, ${maxHz}] Hz`,
    );
  }

  let chosenOctave = validOctaves[0];
  if (Number.isFinite(preferredOctave)) {
    let bestDistance = Math.abs(chosenOctave - preferredOctave);
    for (let i = 1; i < validOctaves.length; i++) {
      const candidate = validOctaves[i];
      const distance = Math.abs(candidate - preferredOctave);
      if (distance < bestDistance) {
        chosenOctave = candidate;
        bestDistance = distance;
      }
    }
  } else {
    chosenOctave = validOctaves[Math.floor(validOctaves.length / 2)];
  }

  const frequencyHz = noteToFrequency(name, chosenOctave);
  return {
    name,
    octave: chosenOctave,
    label: `${name}${chosenOctave}`,
    frequencyHz,
  };
}

/**
 * Parses user note input (e.g., "C#", "c#3", "Db3", "Bb2", "E#", "Cb4") into a canonical note and Hz.
 * - Explicit octave out of [minHz, maxHz] returns null.
 * - Omitted octave resolves using preferredOctave (clamped to closest valid octave).
 * - Unrecognized strings return null.
 */
export function parseNoteInput(
  raw: string,
  preferredOctave: number = DEFAULT_PREFERRED_OCTAVE,
  minHz: number = DEFAULT_MIN_HZ,
  maxHz: number = DEFAULT_MAX_HZ,
): ResolvedNote | null {
  if (typeof raw !== 'string') {
    return null;
  }
  validateHzRange(minHz, maxHz);

  const compact = raw.replace(/\s+/g, '');
  if (compact.length === 0) {
    return null;
  }

  const match = /^([a-gA-G])([#♯b♭]?)(-?\d+)?$/.exec(compact);
  if (!match) {
    return null;
  }

  const letter = match[1].toUpperCase();
  const accidental = match[2];
  const octaveStr = match[3];

  const baseSemitone = LETTER_TO_SEMITONE[letter];
  let accidentalOffset = 0;
  if (accidental === '#' || accidental === '♯') {
    accidentalOffset = 1;
  } else if (accidental === 'b' || accidental === '♭') {
    accidentalOffset = -1;
  }

  const rawSemitone = baseSemitone + accidentalOffset;
  const octaveShift = Math.floor(rawSemitone / 12);
  const normalizedSemitone = ((rawSemitone % 12) + 12) % 12;
  const name = NOTE_NAMES[normalizedSemitone];

  if (octaveStr !== undefined) {
    const parsedOctave = Number(octaveStr);
    if (!Number.isSafeInteger(parsedOctave) || parsedOctave < -10 || parsedOctave > 20) {
      return null;
    }
    const octave = parsedOctave + octaveShift;
    const frequencyHz = noteToFrequency(name, octave);
    if (frequencyHz < minHz || frequencyHz > maxHz) {
      return null;
    }
    return {
      name,
      octave,
      label: `${name}${octave}`,
      frequencyHz,
    };
  }

  const validOctaves = getValidOctavesForNote(name, minHz, maxHz);
  if (validOctaves.length === 0) {
    return null;
  }
  return resolveNoteToTargetHz(name, preferredOctave, minHz, maxHz);
}

/**
 * Converts a positive frequency in Hz to its nearest equal-tempered musical note (A4 = 440 Hz).
 */
export function frequencyToNote(hz: number): NoteInfo {
  if (!Number.isFinite(hz) || hz <= 0) {
    throw new RangeError(`Frequency must be a finite positive number, received: ${hz}`);
  }

  const midiFloat = A4_MIDI + 12 * Math.log2(hz / A4_HZ);
  const midiRounded = Math.round(midiFloat);
  const rawCents = Math.round((midiFloat - midiRounded) * 100);
  const cents = rawCents === 0 ? 0 : rawCents;

  const noteIndex = ((midiRounded % 12) + 12) % 12;
  const octave = Math.floor(midiRounded / 12) - 1;
  const name = NOTE_NAMES[noteIndex];

  return {
    name,
    octave,
    label: `${name}${octave}`,
    cents,
  };
}

/**
 * Evaluates a measured drum fundamental frequency against a target frequency and tolerance.
 */
export function evaluateTuning(
  measuredHz: number,
  targetHz: number,
  toleranceHz: number,
): TuningEvaluation {
  if (!Number.isFinite(measuredHz) || measuredHz <= 0) {
    throw new RangeError(`measuredHz must be positive, received: ${measuredHz}`);
  }
  if (!Number.isFinite(targetHz) || targetHz <= 0) {
    throw new RangeError(`targetHz must be positive, received: ${targetHz}`);
  }
  if (!Number.isFinite(toleranceHz) || toleranceHz < 0) {
    throw new RangeError(`toleranceHz must be non-negative, received: ${toleranceHz}`);
  }

  const deltaHz = measuredHz - targetHz;
  let status: TuningStatus;
  if (Math.abs(deltaHz) <= toleranceHz) {
    status = 'in-tune';
  } else if (deltaHz < 0) {
    status = 'low';
  } else {
    status = 'high';
  }

  // Scale gauge span gracefully across low kicks (60 Hz) and high snares (250+ Hz).
  const fullScaleHz = Math.max(toleranceHz * 8, targetHz * 0.12, 8);
  const normalizedOffset = Math.max(-1, Math.min(1, deltaHz / fullScaleHz));

  return {
    deltaHz,
    status,
    normalizedOffset: normalizedOffset === 0 ? 0 : normalizedOffset,
    measuredNote: frequencyToNote(measuredHz),
    targetNote: frequencyToNote(targetHz),
  };
}

/**
 * Evaluates a measured frequency in free/chromatic mode against its nearest
 * 12-tone equal-tempered note without requiring an explicit target frequency.
 */
export function evaluateChromaticTuning(
  measuredHz: number,
  toleranceHz: number = 1.0,
): ChromaticTuningEvaluation {
  if (!Number.isFinite(measuredHz) || measuredHz <= 0) {
    throw new RangeError(`measuredHz must be positive, received: ${measuredHz}`);
  }
  if (!Number.isFinite(toleranceHz) || toleranceHz < 0) {
    throw new RangeError(`toleranceHz must be non-negative, received: ${toleranceHz}`);
  }

  const nearestNote = frequencyToNote(measuredHz);
  const nearestTargetHz = noteToFrequency(nearestNote.name, nearestNote.octave);
  const evaluation = evaluateTuning(measuredHz, nearestTargetHz, toleranceHz);

  return {
    ...evaluation,
    nearestTargetHz,
    cents: evaluation.measuredNote.cents,
  };
}
