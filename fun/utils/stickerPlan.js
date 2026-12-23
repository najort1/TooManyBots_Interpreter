import { resolveStickerWindow, STICKER_FORMAT, STICKER_LIMITS, STICKER_PLAN_ERRORS } from './stickerLimits.js';
import { MAX_STATIC_LOCALIZED_MOTION } from './stickerRelevance.js';

// Starting points for CBR experiments. Real measurements can replace these priors.
const CBR_PRIORS = Object.freeze({
  staticFps: 2,
  motionFps: 16,
  quality: 14,
  qualityStep: 4,
  effort: 4,
});

function fraction(value, fallback = 0) {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : fallback;
}

function contentWeights(features, durationPressure) {
  const spatial = 1 + fraction(features.textDensity);
  const temporal = 1 + fraction(features.motionCoverage) + fraction(features.localizedMotion)
    - fraction(features.staticRatio) / 2;
  const narrative = 1 + fraction(features.speechRatio) * durationPressure;
  const sum = spatial + temporal + narrative;
  return { spatial: spatial / sum, temporal: temporal / sum, narrative: narrative / sum };
}

/** Score independently measured qualities. All three dimensions must be fractions in [0, 1]. */
export function scorePlan({ spatial, temporal, narrative }, weights) {
  const qualities = [spatial, temporal, narrative];
  const importance = [weights.spatial, weights.temporal, weights.narrative];
  const total = importance.reduce((sum, value) => sum + value, 0);
  if (qualities.some((value) => !Number.isFinite(value) || value !== fraction(value)) ||
      importance.some((value) => !Number.isFinite(value) || value < 0) || !Number.isFinite(total) || total <= 0) {
    throw new RangeError('invalid-sticker-score');
  }
  return qualities.reduce((sum, value, index) => sum + value * (importance[index] / total), 0);
}

function sameWindow(left, right) {
  return left?.from === right.from && left?.to === right.to;
}

function selectedWindow(base, selection, durationSeconds) {
  if (selection == null) return { window: base, trim: { removed: [] } };

  const { window, trim, recovered } = selection;
  if (!Number.isFinite(window?.from) || !Number.isFinite(window?.to) ||
      window.from < base.from || window.from >= window.to) {
    throw new RangeError(STICKER_PLAN_ERRORS.INVALID_WINDOW);
  }

  const shifted = base.to < durationSeconds && window.from > base.from;
  // A capped window may slide if relevance already confirmed a disposable prefix.
  // Duration beyond the chosen window is excluded by the cap and carries no trim reason.
  const availableEnd = shifted ? Math.min(durationSeconds, window.from + (base.to - base.from)) : base.to;
  if (shifted ? window.to !== availableEnd : window.to > availableEnd) {
    throw new RangeError(STICKER_PLAN_ERRORS.INVALID_WINDOW);
  }
  if (shifted && (!Number.isFinite(recovered?.from) || !Number.isFinite(recovered?.to) ||
      recovered.from < window.from || recovered.to > window.to || recovered.from >= recovered.to ||
      recovered.to <= base.to || (recovered.kind !== 'speech' && recovered.kind !== 'narrative'))) {
    throw new RangeError(STICKER_PLAN_ERRORS.INVALID_WINDOW);
  }

  const edges = [{ from: base.from, to: window.from }, { from: window.to, to: availableEnd }]
    .filter(({ from, to }) => from < to);
  const removed = trim?.removed;
  if (!Array.isArray(removed) || removed.length !== edges.length ||
      edges.some((edge, index) => !sameWindow(removed[index], edge) ||
        typeof removed[index].reason !== 'string' || !removed[index].reason.trim())) {
    throw new RangeError(STICKER_PLAN_ERRORS.INVALID_WINDOW);
  }
  return {
    window: { ...window },
    trim: { removed: removed.map((edge) => ({ ...edge })) },
    recovered: shifted ? { ...recovered } : null,
  };
}

function inRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * Generate CBR requests for one continuous source window. Rate controls output cadence.
 * Source frame identities and timestamps stay in the analysis and are never reconstructed here.
 * Size controls spatial detail on the fixed display canvas. allowSmallSize is supplied
 * after an independent spatial/temporal comparison supports 256 px.
 */
export function planCandidates({
  durationSeconds,
  explicitWindow = null,
  selection = null,
  features = {},
  profile = {},
  limits = STICKER_LIMITS,
  allowSmallSize = false,
}) {
  const baseline = resolveStickerWindow({ durationSeconds, explicitWindow, maxSeconds: limits.maxSeconds });
  const { window, trim, recovered } = selectedWindow(baseline, explicitWindow == null ? selection : null, durationSeconds);
  const content = (explicitWindow == null ? selection?.features : null) ?? features;
  const priors = { ...CBR_PRIORS, ...profile };
  if (!inRange(priors.staticFps, 1, limits.fps.max) ||
      !inRange(priors.motionFps, limits.fps.minForMotion, limits.fps.max) ||
      !inRange(priors.quality, limits.quality.min, limits.quality.max) ||
      !inRange(priors.qualityStep, 1, limits.quality.max - limits.quality.min) || !inRange(priors.effort, 0, 6)) {
    throw new RangeError(STICKER_PLAN_ERRORS.INVALID_PLAN);
  }

  const { completeStillCoverage, localizedMotion } = content;
  const stillnessConfirmed = completeStillCoverage === undefined
    ? localizedMotion === 0
    : completeStillCoverage === true && Number.isFinite(localizedMotion)
      && localizedMotion >= 0 && localizedMotion <= MAX_STATIC_LOCALIZED_MOTION;
  const isStill = content.staticRatio === 1 && content.motionCoverage === 0 && stillnessConfirmed;
  const movement = Math.max(fraction(content.motionCoverage, 0.5), fraction(content.localizedMotion));
  const minFps = isStill ? 1 : limits.fps.minForMotion;
  const fps = isStill ? priors.staticFps : minFps + Math.round((priors.motionFps - minFps) * movement);
  const fallbackFps = Math.max(minFps, Math.ceil(fps / 2));
  const fallbackQuality = Math.max(limits.quality.min, priors.quality - priors.qualityStep);
  const duration = window.to - window.from;
  const weights = contentWeights(content, fraction(duration / limits.maxSeconds));
  const candidates = [];

  function add(size, rate, quality) {
    if (candidates.some((plan) => plan.size === size && plan.framePlan.fps === rate && plan.quality === quality)) return;
    candidates.push({
      durationSeconds: duration,
      window,
      explicitWindow: explicitWindow == null ? null : baseline,
      trim,
      ...(recovered ? { recovered } : {}),
      size,
      framePlan: { mode: 'cbr', fps: rate, minFps, allowMergedHolds: isStill },
      quality,
      effort: priors.effort,
      preset: 'photo',
      denoise: null,
      estimatedBytes: null,
      score: null,
      constraintsOk: null,
      weights,
    });
  }

  add(limits.size.max, fps, priors.quality);
  add(limits.size.normalMin, fps, priors.quality);
  add(limits.size.normalMin, fps, fallbackQuality);
  if (allowSmallSize === true) add(limits.size.min, fps, fallbackQuality);
  add(limits.size.normalMin, fallbackFps, fallbackQuality);
  add(limits.size.max, fallbackFps, fallbackQuality);
  return candidates;
}

function hasValidSettings(plan, limits) {
  const framePlan = plan?.framePlan;
  const minFps = framePlan?.allowMergedHolds === true ? 1 : limits.fps.minForMotion;
  return Number.isFinite(plan?.window?.from) && plan.window.from >= 0 && Number.isFinite(plan.window.to) &&
    plan.window.to > plan.window.from && plan.window.to - plan.window.from === plan.durationSeconds &&
    (plan.explicitWindow == null || sameWindow(plan.explicitWindow, plan.window)) &&
    inRange(plan.size, limits.size.min, limits.size.max) &&
    inRange(plan.quality, limits.quality.min, limits.quality.max) &&
    framePlan?.mode === 'cbr' && framePlan.minFps === minFps && inRange(framePlan.fps, minFps, limits.fps.max);
}

function sameTick(actual, expected, ticksPerSecond) {
  return Number.isFinite(actual) && Math.round(actual * ticksPerSecond) === Math.round(expected * ticksPerSecond);
}

function coversWindow(actual, expected, ticksPerSecond) {
  return Number.isFinite(actual?.from) && actual.from >= 0 && Number.isFinite(actual?.to) && actual.to > actual.from &&
    sameTick(actual.from, expected.from, ticksPerSecond) && sameTick(actual.to, expected.to, ticksPerSecond);
}

function coversDuration(actual, window, ticksPerSecond) {
  const expectedTicks = Math.round(window.to * ticksPerSecond) - Math.round(window.from * ticksPerSecond);
  return Number.isFinite(actual) && Math.round(actual * ticksPerSecond) === expectedTicks;
}

function differenceExceeds(left, right, tolerance) {
  const rounding = Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right));
  return Math.abs(left - right) > tolerance + rounding;
}

function hasValidCadence(webp, { fps, allowMergedHolds }) {
  const intervalsMs = webp?.intervalsMs;
  if (!Array.isArray(intervalsMs) || intervalsMs.length === 0) return false;

  const ticksPerSecond = STICKER_FORMAT.webpTicksPerSecond;
  let elapsed = 0;
  let previousSlot = 0;
  for (const [index, interval] of intervalsMs.entries()) {
    if (!Number.isSafeInteger(interval) || interval <= 0) return false;
    elapsed += interval;
    if (index === intervalsMs.length - 1) {
      // Bound a partial final interval by the next grid boundary rounded up to a WebP tick.
      const latestEnd = Math.ceil((previousSlot + 1) * ticksPerSecond / fps);
      if (!allowMergedHolds && elapsed > latestEnd) return false;
      continue;
    }
    const slot = Math.round(elapsed * fps / ticksPerSecond);
    // Both neighbouring ticks are representable when a CBR boundary falls between ticks.
    const onGrid = Math.abs(elapsed * fps - slot * ticksPerSecond) < fps;
    if (!onGrid || slot <= previousSlot || (!allowMergedHolds && slot !== previousSlot + 1)) return false;
    previousSlot = slot;
  }
  return elapsed === Math.round(webp.durationSeconds * ticksPerSecond);
}

/**
 * Validate observations from an encoder without doing I/O. Each media measurement carries
 * bytes and durationSeconds. WebP also carries decodable and intervalsMs from its ANMF chunks.
 * For explicit clips each media measurement supplies its source-relative coverage in window.
 * Rebased duration is the difference between endpoints snapped to the nearest tick of each format.
 */
export function validateStickerCandidate(plan, { webp, audio } = {}, limits = STICKER_LIMITS) {
  const errors = [];
  if (!hasValidSettings(plan, limits)) return { constraintsOk: false, errors: [STICKER_PLAN_ERRORS.INVALID_PLAN] };
  if (!inRange(webp?.bytes, 1, limits.maxWebpBytes)) errors.push(STICKER_PLAN_ERRORS.WEBP_BYTES);
  if (!inRange(audio?.bytes, 1, limits.maxAudioBytes)) errors.push(STICKER_PLAN_ERRORS.AUDIO_BYTES);
  if (!Number.isFinite(audio?.durationSeconds) || audio.durationSeconds < STICKER_FORMAT.minAudioSeconds) {
    errors.push(STICKER_PLAN_ERRORS.AUDIO_DURATION);
  }

  const videoDuration = webp?.durationSeconds;
  const audioDuration = audio?.durationSeconds;
  if (plan.explicitWindow != null) {
    if (!coversWindow(webp?.window, plan.explicitWindow, STICKER_FORMAT.webpTicksPerSecond) ||
        !coversWindow(audio?.window, plan.explicitWindow, STICKER_FORMAT.opusTicksPerSecond)) {
      errors.push(STICKER_PLAN_ERRORS.WINDOW_MISMATCH);
    }
    if (!coversDuration(videoDuration, plan.explicitWindow, STICKER_FORMAT.webpTicksPerSecond) ||
        !coversDuration(audioDuration, plan.explicitWindow, STICKER_FORMAT.opusTicksPerSecond)) {
      errors.push(STICKER_PLAN_ERRORS.DURATION_MISMATCH);
    }
  } else if (!Number.isFinite(videoDuration) || videoDuration <= 0 ||
      differenceExceeds(videoDuration, plan.durationSeconds, limits.durationToleranceSeconds)) {
    errors.push(STICKER_PLAN_ERRORS.DURATION_MISMATCH);
  }

  if (Number.isFinite(videoDuration) && Number.isFinite(audioDuration) &&
      differenceExceeds(videoDuration, audioDuration, limits.syncToleranceSeconds)) {
    errors.push(STICKER_PLAN_ERRORS.AV_SYNC);
  }
  if (webp?.decodable !== true) errors.push(STICKER_PLAN_ERRORS.WEBP_DECODE);
  if (!hasValidCadence(webp, plan.framePlan)) errors.push(STICKER_PLAN_ERRORS.CADENCE);
  return { constraintsOk: errors.length === 0, errors };
}
