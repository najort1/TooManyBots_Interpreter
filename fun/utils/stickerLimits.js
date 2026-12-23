export const STICKER_FORMAT = Object.freeze({
  canvasSize: 512,
  minAudioSeconds: 0.5,
  webpTicksPerSecond: 1_000,
  opusTicksPerSecond: 48_000,
});

export const STICKER_LIMITS = Object.freeze({
  maxSeconds: 30,
  maxWebpBytes: 900 * 1_024,
  maxAudioBytes: 900 * 1_024,
  searchBudgetMs: 8_000,
  size: Object.freeze({ min: 256, normalMin: 320, max: STICKER_FORMAT.canvasSize }),
  quality: Object.freeze({ min: 6, max: 40 }),
  fps: Object.freeze({ minForMotion: 4, max: 30 }),
  durationToleranceSeconds: 0.1,
  syncToleranceSeconds: 0.1,
});

export const STICKER_PLAN_ERRORS = Object.freeze({
  INVALID_WINDOW: 'invalid-sticker-window',
  INVALID_PLAN: 'invalid-sticker-plan',
  WEBP_BYTES: 'sticker-webp-byte-limit',
  AUDIO_BYTES: 'sticker-audio-byte-limit',
  AUDIO_DURATION: 'sticker-audio-duration',
  WINDOW_MISMATCH: 'sticker-window-mismatch',
  DURATION_MISMATCH: 'sticker-duration-mismatch',
  AV_SYNC: 'sticker-audio-video-sync',
  WEBP_DECODE: 'sticker-webp-decode',
  CADENCE: 'sticker-cadence-mismatch',
});

function withinSourceDuration(end, duration) {
  if (end <= duration) return true;

  // Clock conversions may put equivalent endpoints one floating-point step apart.
  // For positive finite doubles, incrementing the bits yields the next representable value.
  const next = Float64Array.of(duration);
  const bits = new BigUint64Array(next.buffer);
  bits[0] += 1n;
  return end === next[0];
}

/** Resolve an unquantized half-open window in seconds relative to the media origin. */
export function resolveStickerWindow({ durationSeconds, explicitWindow, maxSeconds = STICKER_LIMITS.maxSeconds }) {
  if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
    if (explicitWindow != null) {
      const { from, to } = explicitWindow;
      if (Number.isFinite(from) && Number.isFinite(to) && from >= 0 && from < to && withinSourceDuration(to, durationSeconds)) {
        return { from, to };
      }
    } else if (Number.isFinite(maxSeconds) && maxSeconds > 0) {
      return { from: 0, to: Math.min(durationSeconds, maxSeconds) };
    }
  }

  throw Object.assign(new RangeError(STICKER_PLAN_ERRORS.INVALID_WINDOW), {
    code: STICKER_PLAN_ERRORS.INVALID_WINDOW,
  });
}
