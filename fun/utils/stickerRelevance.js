import { compareFrames } from './stickerAnalysis.js';
import { resolveStickerWindow, STICKER_FORMAT } from './stickerLimits.js';

const DEFAULT_PROFILE = Object.freeze({
  quietRms: 0.003,
  speechThreshold: 0.5,
  possibleSpeechThreshold: 0.2,
  staticMotionThreshold: 0.015,
  localizedMotionWeight: 0.75,
  strongNarrativeThreshold: 0.9,
  edgeMarginSeconds: 0.15,
  minimumWindowSeconds: STICKER_FORMAT.minAudioSeconds,
  narrativeIntervals: [],
});

// Any frame that passes the default stillness test has at most this local change.
export const MAX_STATIC_LOCALIZED_MOTION = DEFAULT_PROFILE.staticMotionThreshold / DEFAULT_PROFILE.localizedMotionWeight;

const TIME_EPSILON = 1e-9;

function overlapSeconds(left, right) {
  return Math.max(0, Math.min(left.to, right.to) - Math.max(left.from, right.from));
}

function covers(intervals, window, qualifies) {
  let coveredUntil = window.from;
  for (const interval of intervals) {
    if (!overlapSeconds(interval, window)) continue;
    if (interval.from > coveredUntil + TIME_EPSILON || !qualifies(interval)) return false;
    coveredUntil = Math.max(coveredUntil, interval.to);
  }
  return coveredUntil >= window.to - TIME_EPSILON;
}

function mergeIntervals(intervals) {
  const merged = [];
  for (const { from, to } of intervals) {
    const last = merged.at(-1);
    if (last && from <= last.to + TIME_EPSILON) {
      last.to = Math.max(last.to, to);
    } else {
      merged.push({ from, to });
    }
  }
  return merged;
}

function motionValue({ diff, blockMax }, profile) {
  return Math.max(diff, blockMax * profile.localizedMotionWeight);
}

function markAccumulatedMotion(frames, profile) {
  let anchor = 0;
  let movementStart = null;
  for (let index = 1; index < frames.length; index += 1) {
    const frame = frames[index];
    if (frame.motionState !== 'still') {
      anchor = index;
      movementStart = null;
      continue;
    }

    // Keep an anchor through small steps so a slow fade or pan cannot be mistaken for a hold.
    const drift = index === anchor + 1
      ? frame.temporal
      : motionValue(compareFrames(frame.source, frames[anchor].source), profile);
    if (drift === 0) {
      movementStart = null;
      continue;
    }
    movementStart ??= index;
    if (drift <= profile.staticMotionThreshold) continue;

    for (let changed = movementStart; changed <= index; changed += 1) {
      frames[changed].motionState = 'moving';
      frames[changed].temporal = Math.max(frames[changed].temporal, profile.staticMotionThreshold);
    }
    frame.temporal = drift;
    anchor = index;
    movementStart = null;
  }
}

function measureNarrative(frame, analysisFrame, observedAudio, profile) {
  // A quiet, motionless frame can carry narrative information with no observable cue.
  let importance = analysisFrame.cut ? 0.9 : 0.5;
  for (const audio of observedAudio) {
    if (audio.speechConfirmed) return 1;
    if (audio.state === 'active') importance = Math.max(importance, 0.7);
  }
  for (const evidence of profile.narrativeIntervals) {
    if (overlapSeconds(evidence, frame)) importance = Math.max(importance, evidence.importance);
  }
  return importance;
}

function firstPossibleOverlap(ends, time) {
  let low = 0;
  let high = ends.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ends[middle] <= time) low = middle + 1;
    else high = middle;
  }
  return low;
}

function summarizeFeatures(relevance, window) {
  const length = window.to - window.from;
  let movingSeconds = 0;
  let stillSeconds = 0;
  let localizedMotion = 0;
  let textDensity = 0;
  for (const frame of relevance.frames) {
    const duration = overlapSeconds(frame, window);
    if (!duration) continue;
    if (frame.motionState === 'moving') movingSeconds += duration;
    if (frame.motionState === 'still') stillSeconds += duration;
    localizedMotion += frame.localizedMotion * duration;
    textDensity += frame.spatial * duration;
  }
  const intervalRatio = (intervals) => Math.min(1,
    intervals.reduce((total, interval) => total + overlapSeconds(interval, window), 0) / length);
  const staticRatio = stillSeconds >= length - TIME_EPSILON ? 1 : stillSeconds / length;
  const conservativeProfile = relevance.profile.staticMotionThreshold <= DEFAULT_PROFILE.staticMotionThreshold
    && relevance.profile.localizedMotionWeight >= DEFAULT_PROFILE.localizedMotionWeight;
  return {
    motionCoverage: Math.min(1, movingSeconds / length),
    localizedMotion: localizedMotion / length,
    // Spatial detail is a proxy for small text until a text detector supplies evidence.
    textDensity: textDensity / length,
    staticRatio,
    completeStillCoverage: staticRatio === 1 && (localizedMotion === 0 || conservativeProfile)
      && covers(relevance.frames, window, (frame) => frame.motionState === 'still'),
    audioActivityRatio: relevance.intervals.audioObserved.some((interval) => overlapSeconds(interval, window))
      ? intervalRatio(relevance.intervals.audioActivity)
      : null,
    speechRatio: relevance.intervals.speechObserved.some((interval) => overlapSeconds(interval, window))
      ? intervalRatio(relevance.intervals.speech)
      : null,
  };
}

/**
 * Build separate time-aligned measurements for narrative, spatial detail and motion.
 * Audio windows carry normalized linear RMS and optionally independent speech confidence.
 * Kept-frame differences depend on a selection snapshot and are evaluated separately.
 */
export function buildRelevance(analysis, profileOverrides = {}) {
  const { durationSeconds, frames, audio = [] } = analysis;
  const profile = { ...DEFAULT_PROFILE, ...profileOverrides };
  const window = resolveStickerWindow({ durationSeconds, maxSeconds: durationSeconds });
  const observedAudio = audio.map(({ from, to, rms, speech }) => ({
    from,
    to,
    state: Number.isFinite(rms) ? (rms > profile.quietRms ? 'active' : 'quiet') : 'unknown',
    speechObserved: Number.isFinite(speech),
    speechConfirmed: Number.isFinite(speech) && speech >= profile.speechThreshold,
    possibleSpeech: Number.isFinite(speech) && speech >= profile.possibleSpeechThreshold,
  }));
  let furthestAudioEnd = 0;
  const audioEnds = observedAudio.map(({ to }) => {
    furthestAudioEnd = Math.max(furthestAudioEnd, to);
    return furthestAudioEnd;
  });
  const relevanceFrames = frames.map((source, position) => {
    const { timeSeconds, diffPrev, blockMax, detail, noise, cut } = source;
    const range = {
      from: timeSeconds,
      to: frames[position + 1]?.timeSeconds ?? Math.min(durationSeconds, timeSeconds + source.durationSeconds),
    };
    const matchingAudio = [];
    for (let index = firstPossibleOverlap(audioEnds, range.from);
      index < observedAudio.length && observedAudio[index].from < range.to;
      index += 1) {
      if (observedAudio[index].to > range.from) matchingAudio.push(observedAudio[index]);
    }
    const motionObserved = Number.isFinite(diffPrev) && Number.isFinite(blockMax);
    const motion = motionObserved ? motionValue({ diff: diffPrev, blockMax }, profile) : 0;
    const spatial = Number.isFinite(detail) ? detail : 0;
    return {
      ...range,
      source,
      narrative: measureNarrative(range, source, matchingAudio, profile),
      spatial,
      temporal: cut ? 1 : motion,
      localizedMotion: motionObserved ? Math.max(0, blockMax - diffPrev) : 0,
      noise,
      cut: Boolean(cut),
      motionState: cut || motion > profile.staticMotionThreshold ? 'moving' : motionObserved ? 'still' : 'unknown',
    };
  });
  markAccumulatedMotion(relevanceFrames, profile);

  const relevance = {
    durationSeconds,
    profile,
    frames: relevanceFrames,
    audio: observedAudio,
    intervals: {
      audioObserved: mergeIntervals(observedAudio.filter(({ state }) => state !== 'unknown')),
      audioActivity: mergeIntervals(observedAudio.filter(({ state }) => state === 'active')),
      speechObserved: mergeIntervals(observedAudio.filter(({ speechObserved }) => speechObserved)),
      speech: mergeIntervals(observedAudio.filter(({ speechConfirmed }) => speechConfirmed)),
      motion: mergeIntervals(relevanceFrames.filter(({ motionState }) => motionState === 'moving')),
      cuts: relevanceFrames.filter(({ cut }) => cut).map(({ from }) => from),
      narrative: profile.narrativeIntervals,
    },
  };
  return { ...relevance, features: summarizeFeatures(relevance, window) };
}

function safelyDiscardable(relevance, evidence) {
  if (relevance.intervals.narrative.some((interval) => overlapSeconds(interval, evidence))) return false;
  return covers(relevance.audio, evidence, (window) => window.state === 'quiet' && !window.possibleSpeech)
    && covers(relevance.frames, evidence, (frame) => frame.motionState === 'still' && !frame.cut)
    // Pairwise motion can accumulate during a slow pan, even when each adjacent step looks still.
    && stableAcrossInterval(relevance, evidence);
}

function stableAcrossInterval(relevance, interval) {
  const frames = relevance.frames.filter((frame) => overlapSeconds(frame, interval));
  const [first, ...rest] = frames;
  return rest.every((frame) => motionValue(compareFrames(frame.source, first.source), relevance.profile)
    <= relevance.profile.staticMotionThreshold);
}

function prefixBoundary(relevance, evidence) {
  const latest = evidence.to - relevance.profile.edgeMarginSeconds;
  return relevance.frames.findLast((frame) => frame.from <= latest)?.from;
}

function recoverContentBeyondCap(relevance, baseline, evidence) {
  const cap = baseline.to - baseline.from;
  const prefixes = evidence.filter(({ from }) => from === baseline.from)
    .sort((left, right) => left.to - right.to);
  for (const prefix of prefixes) {
    const from = prefixBoundary(relevance, prefix);
    if (!(from > baseline.from)) continue;
    const to = Math.min(relevance.durationSeconds, from + cap);
    if (to - from < relevance.profile.minimumWindowSeconds) continue;
    const fullyRecovered = (range) => range.from >= from && range.from < range.to
      && range.to > baseline.to && range.to <= to;
    const speech = relevance.intervals.speech.find(fullyRecovered);
    const narrative = relevance.intervals.narrative.find((range) =>
      range.importance >= relevance.profile.strongNarrativeThreshold && range.importance <= 1
      && fullyRecovered(range));
    const recovered = speech ?? narrative;
    if (!recovered || !safelyDiscardable(relevance, prefix)) continue;

    return {
      window: { from, to },
      trim: { removed: [{ from: baseline.from, to: from, reason: prefix.reason }] },
      recovered: { from: recovered.from, to: recovered.to, kind: speech ? 'speech' : 'narrative' },
    };
  }
  return null;
}

/**
 * Choose a continuous window. Edge evidence must describe a known disposable
 * prefix or suffix, such as recording padding. Audio and image observations
 * can veto that evidence. Explicit requests keep their original endpoints.
 * Above the cap, a disposable prefix only moves the window when the new
 * window recovers a complete interval of strongly relevant content.
 */
export function chooseWindow(analysis, {
  explicitWindow,
  maxSeconds,
  edgeEvidence = [],
  profile,
} = {}) {
  const baseline = resolveStickerWindow({ durationSeconds: analysis.durationSeconds, explicitWindow, maxSeconds });
  const relevance = buildRelevance(analysis, profile);
  let { from, to } = baseline;
  const removed = [];
  const { edgeMarginSeconds, minimumWindowSeconds } = relevance.profile;
  const evidence = explicitWindow ? [] : edgeEvidence.filter((edge) =>
    Number.isFinite(edge?.from) && Number.isFinite(edge.to)
    && edge.from >= baseline.from && edge.to <= analysis.durationSeconds
    && edge.to - edge.from > edgeMarginSeconds
    && typeof edge.reason === 'string' && edge.reason.trim());

  if (baseline.to < analysis.durationSeconds) {
    const shifted = recoverContentBeyondCap(relevance, baseline, evidence);
    if (shifted) return { ...shifted, features: summarizeFeatures(relevance, shifted.window) };
  } else {
    const evidenceOrder = evidence.sort((left, right) => (right.to - right.from) - (left.to - left.from));
    for (const edge of evidenceOrder) {
      const head = edge.from === baseline.from && from === baseline.from;
      const tail = edge.to === baseline.to && to === baseline.to;
      if (head === tail || !safelyDiscardable(relevance, edge)) continue;

      if (head) {
        const end = prefixBoundary(relevance, edge);
        if (!(end > from && to - end >= minimumWindowSeconds)) continue;
        removed.push({ from, to: end, reason: edge.reason });
        from = end;
      } else {
        const start = relevance.frames.find((frame) => frame.from >= edge.from + edgeMarginSeconds)?.from;
        if (!(start < to && start - from >= minimumWindowSeconds)) continue;
        removed.push({ from: start, to, reason: edge.reason });
        to = start;
      }
    }
  }

  const window = { from, to };
  return {
    window,
    trim: { removed: removed.sort((left, right) => left.from - right.from) },
    features: summarizeFeatures(relevance, window),
  };
}

/**
 * Evaluate inserting a frame into the current set of kept source positions.
 * During a hold the player displays the preceding kept frame. Inserting a frame
 * only changes the displayed image until the next kept frame or the window end.
 * The signed benefit is the reduction in time-integrated visual error, before
 * accounting for encoding costs. Recompute it when either kept neighbor changes.
 * A planner can provide a pair comparator backed by a cache for repeated evaluations.
 */
export function evaluateFrameAddition({
  relevance,
  candidateIndex,
  kept,
  window = { from: 0, to: relevance.durationSeconds },
  compareFramePair = compareFrames,
}) {
  const { frames, profile } = relevance;
  const candidate = frames[candidateIndex];
  if (!Number.isInteger(candidateIndex) || !candidate || candidate.from < window.from
    || candidate.from >= window.to || kept.includes(candidateIndex)) {
    throw new RangeError('sticker-relevance-invalid-candidate');
  }

  let previousIndex = -1;
  let nextIndex = frames.length;
  for (const index of kept) {
    if (!Number.isInteger(index) || !frames[index]) throw new RangeError('sticker-relevance-invalid-kept-frame');
    if (index < candidateIndex) previousIndex = Math.max(previousIndex, index);
    if (index > candidateIndex) nextIndex = Math.min(nextIndex, index);
  }
  if (previousIndex < 0) throw new RangeError('sticker-relevance-missing-preceding-frame');
  const previous = frames[previousIndex];
  const to = Math.min(window.to, frames[nextIndex]?.from ?? window.to);
  const affected = { from: candidate.from, to };
  const anchorDifference = compareFramePair(candidate.source, previous.source);
  let baselineError = 0;
  let errorWithCandidate = 0;

  for (let index = candidateIndex; index < nextIndex && frames[index].from < to; index += 1) {
    const frame = frames[index];
    const duration = overlapSeconds(frame, affected);
    if (frame === candidate) {
      baselineError += duration * motionValue(anchorDifference, profile);
    } else {
      baselineError += duration * motionValue(compareFramePair(frame.source, previous.source), profile);
      errorWithCandidate += duration * motionValue(compareFramePair(frame.source, candidate.source), profile);
    }
  }

  return {
    affected,
    previousIndex,
    nextIndex: nextIndex === frames.length ? null : nextIndex,
    diffKept: anchorDifference.diff,
    blockMaxKept: anchorDifference.blockMax,
    baselineError,
    errorWithCandidate,
    benefit: baselineError - errorWithCandidate,
  };
}
