export {
  NOTE_NAMES,
  frequencyToNote,
  noteToFrequency,
  getValidOctavesForNote,
  resolveNoteToTargetHz,
  parseNoteInput,
  evaluateTuning,
  evaluateChromaticTuning,
  type NoteName,
  type NoteInfo,
  type ResolvedNote,
  type TuningStatus,
  type TuningEvaluation,
  type ChromaticTuningEvaluation,
} from './note.ts';

export {
  BiquadFilter,
  CascadedBandpassFilter,
  computeBandpassRange,
  computeLugBandpassRange,
  DEFAULT_DRUM_BAND,
  LUG_DRUM_BAND,
  type BiquadFilterType,
  type BandpassRange,
  type TargetBandOptions,
} from './biquad.ts';

export {
  detectDrumPitch,
  extractSpectralPeaks,
  type PitchDetectionOptions,
  type PitchDetectionResult,
  type SpectralPeak,
  type SpectralPeakOptions,
} from './pitch.ts';

export {
  DrumHitAnalyzer,
  linearToDb,
  dbToLinear,
  type DrumHitAnalyzerConfig,
  type DrumHitAnalyzerUpdate,
  type HitStatus,
  type DrumHitResult,
  type CalibrationResult,
  type FrameAnalysisResult,
} from './hitDetector.ts';

export {
  analyzeDrumAudio,
  type DetectedDrumCandidate,
  type AudioAnalysisResult,
  type AudioAnalysisOptions,
} from './audioAnalyzer.ts';

export {
  LUG_COUNTS,
  DRUM_SIZE_RECOMMENDATIONS,
  getStarPatternOrder,
  getNextStarLug,
  evaluateLugMeasurements,
  getRecommendationsByDrumType,
  type LugCount,
  type LugReferenceMode,
  type LugTuningStatus,
  type LugEvaluationItem,
  type EvaluateLugMeasurementsOptions,
  type LugMeasurementsEvaluation,
  type DrumSizeRecommendation,
} from './lugTuning.ts';

export {
  KIT_TEMPLATES,
  TOM_INTERVALS,
  RESO_FEELS,
  calculateDrumKitPlan,
  type KitTemplateId,
  type TomIntervalId,
  type ResoFeelId,
  type KitDrumSlotSpec,
  type KitTemplateSpec,
  type TomIntervalSpec,
  type ResoFeelSpec,
  type CalculateDrumKitPlanOptions,
  type CalculatedKitDrum,
} from './kitCalculator.ts';
