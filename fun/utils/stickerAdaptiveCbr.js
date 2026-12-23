import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { analyzeVideo } from './stickerAnalysis.js';
import { assertAnalysisActive } from './stickerAnalysisProcess.js';
import { fitCostCurve, inspectAnimatedWebp, predictBytes, updateCalibration } from './stickerCost.js';
import { encodeAudio, encodeFinal, encodeProbe, measureStickerOpusDuration } from './stickerEncode.js';
import { assertStickerInputFormat } from './stickerInput.js';
import { STICKER_FORMAT, STICKER_LIMITS, STICKER_PLAN_ERRORS } from './stickerLimits.js';
import { planCandidates, scorePlan, validateStickerCandidate } from './stickerPlan.js';
import { chooseWindow } from './stickerRelevance.js';

const PROBE_QUALITY = 8;
const PROBE_EFFORT = 2;
const QUALITY_CORRECTIONS = 2;
// Reserve time for a full encode before probing windows such as 30 s at 7 fps.
const FULL_PROBE_FRAME_LIMIT = 200;
const SEED_PROBE_SECONDS = 2;
// Read past the automatic window so the source can prove its closing frame.
const ANALYSIS_LOOKAHEAD_SECONDS = 1;
const CAPACITY_TARGET = 0.95;
const DEADLINE = 'sticker-analysis-deadline';
const ABORTED = 'sticker-analysis-aborted';

function recipesFrom(plans, normalSize) {
  const recipes = new Map();
  for (const plan of plans) {
    const key = `${plan.size}/${plan.framePlan.fps}/${plan.effort}/${plan.preset}`;
    if (!recipes.has(key)) recipes.set(key, plan);
  }

  // Try normal resolution first at the intended cadence to establish a viable result.
  const sizePreference = (size) => size === normalSize ? 0 : 1;
  return [...recipes.values()].sort((left, right) => right.framePlan.fps - left.framePlan.fps
    || sizePreference(left.size) - sizePreference(right.size) || right.size - left.size);
}

function planScore(plan, targetFps, limits) {
  return scorePlan({
    spatial: Math.sqrt((plan.size / limits.size.max) * (plan.quality / limits.quality.max)),
    temporal: plan.framePlan.allowMergedHolds ? 1 : plan.framePlan.fps / targetFps,
    narrative: 1,
  }, plan.weights);
}

function comparePlans(left, right) {
  const cadence = left.framePlan.allowMergedHolds ? 0 : left.framePlan.fps - right.framePlan.fps;
  return left.score - right.score || cadence;
}

function selectQuality(curve, { minimum, maximum, target, fallback }) {
  if (minimum > maximum) return null;
  if (!curve) return Math.max(minimum, Math.min(maximum, fallback));

  for (let quality = maximum; quality >= minimum; quality -= 1) {
    if (predictBytes(curve, quality) <= target) return quality;
  }
  return fallback == null ? null : minimum;
}

function attemptSettings(plan) {
  return { size: plan.size, fps: plan.framePlan.fps, quality: plan.quality, effort: plan.effort, preset: plan.preset };
}

function errorCode(error, fallback) {
  return typeof error?.code === 'string' ? error.code : fallback;
}

function validSize(bytes) {
  return Number.isSafeInteger(bytes) && bytes > 0;
}

function fitSeedCadence(plan, frames, bytes, targetBytes) {
  const { framePlan } = plan;
  const affordableFps = Math.floor((targetBytes * frames) / (bytes * plan.durationSeconds));
  const fps = Math.max(framePlan.minFps, Math.min(framePlan.fps, affordableFps));
  return fps === framePlan.fps ? plan : { ...plan, framePlan: { ...framePlan, fps } };
}

function measureEncodedAudio(sound) {
  const ogg = sound?.ogg;
  const paddedLeadSeconds = sound?.audio?.paddedLeadSeconds;
  return {
    ogg,
    audio: {
      bytes: Buffer.isBuffer(ogg) ? ogg.length : 0,
      durationSeconds: measureStickerOpusDuration(ogg),
      window: sound?.audio?.window,
      ...(paddedLeadSeconds > 0 ? { paddedLeadSeconds } : {}),
    },
  };
}

function prefixUnderCapacity(plan, webp, video, inspected, maxBytes) {
  let prefixBytes = 0;
  let durationMs = 0;
  let frameCount = 0;
  for (const [index, offset] of inspected.frameOffsets.entries()) {
    const end = offset + inspected.frameSizes[index];
    if (end > maxBytes) break;
    prefixBytes = end;
    durationMs += inspected.intervalsMs[index];
    frameCount += 1;
  }

  const { webpTicksPerSecond } = STICKER_FORMAT;
  const durationSeconds = durationMs / webpTicksPerSecond;
  if (durationSeconds < STICKER_FORMAT.minAudioSeconds) return null;
  const startMs = Math.round(plan.window.from * webpTicksPerSecond);
  const end = (startMs + durationMs) / webpTicksPerSecond;
  if (end >= plan.window.to) return null;

  const prefix = Buffer.from(webp.subarray(0, prefixBytes));
  prefix.writeUInt32LE(prefix.length - 8, 4);
  const window = { from: plan.window.from, to: end };
  return {
    plan: { ...plan, window, durationSeconds: end - window.from, estimatedBytes: null,
      explicitWindow: plan.explicitWindow == null ? null : window },
    webp: prefix,
    video: { ...video, bytes: prefix.length, durationSeconds, intervalsMs: video.intervalsMs.slice(0, frameCount),
      window: { from: startMs / webpTicksPerSecond, to: end },
      heldTailSeconds: Math.max(0, video.heldTailSeconds - (video.durationSeconds - durationSeconds)) },
  };
}

function coversAutomaticWindow(analysis, window, audio) {
  const opusClock = STICKER_FORMAT.opusTicksPerSecond;
  const endSample = Math.round(window.to * opusClock);
  // The encoder's coverage comes from its contiguous audio PTS, independently of Ogg duration.
  if (!Number.isFinite(audio.window?.from) || !Number.isFinite(audio.window?.to)
    || Math.round(audio.window.from * opusClock) !== 0
    || Math.round(audio.window.to * opusClock) !== endSample
    || Math.round(audio.durationSeconds * opusClock) !== endSample) return false;

  const halfVideoTick = 0.5 / STICKER_FORMAT.webpTicksPerSecond;
  let coveredTo = 0;
  for (const { timeSeconds, durationSeconds } of analysis.frames) {
    if (!Number.isFinite(timeSeconds) || !Number.isFinite(durationSeconds)
      || durationSeconds <= 0 || timeSeconds > coveredTo + halfVideoTick) return false;
    coveredTo = Math.max(coveredTo, timeSeconds + durationSeconds);
    if (coveredTo >= window.to - halfVideoTick) return true;
  }
  return false;
}

/**
 * Try the experimental CBR strategy on a local file. The default makes no media or
 * disk calls. Injections for the bench share the same absolute deadline and signal.
 * Scores are search proxies. Only validation of the emitted files can accept a plan.
 */
export async function searchAdaptiveCbr(inputPath, {
  strategy,
  budgetMs,
  deadline: requestedDeadline,
  signal,
  ffmpegPath = 'ffmpeg',
  ffprobePath,
  inputFormat,
  explicitWindow,
  edgeEvidence,
  relevanceProfile,
  cbrProfile,
  allowSmallSize,
  limits = STICKER_LIMITS,
  analyzeVideoImpl = analyzeVideo,
  runFfmpegImpl,
  encodeProbeImpl = encodeProbe,
  encodeAudioImpl = encodeAudio,
  encodeFinalImpl = encodeFinal,
} = {}) {
  const startedAt = Date.now();
  const attempts = [];
  const calibration = [];
  let sourceDurationSeconds = null;
  let sourceTruncated = false;
  let window = null;
  let fallbackAudio = null;
  let best = null;
  let sizeLimitedPair = null;
  const result = (stopReason) => {
    const sizeLimited = !best && sizeLimitedPair != null;
    const pair = best ?? sizeLimitedPair;
    return {
      status: stopReason === 'disabled' ? 'disabled' : pair ? 'ok' : 'no-valid-candidate',
      stopReason,
      sourceDurationSeconds,
      ...(sourceTruncated ? { sourceTruncated: true } : {}),
      ...(sizeLimited ? { sizeLimited: true } : {}),
      window: pair?.plan.window ?? window,
      fallbackAudio: sizeLimited ? null : fallbackAudio,
      best: pair,
      attempts,
      calibration,
    };
  };
  if (strategy !== 'adaptive-cbr') return result('disabled');
  if (typeof inputPath !== 'string' || !inputPath.trim()) throw new TypeError('invalid-sticker-search-input');
  assertStickerInputFormat(inputFormat);
  const inputOptions = inputFormat === undefined ? {} : { inputFormat };

  const durationBudget = budgetMs ?? limits.searchBudgetMs;
  const deadline = requestedDeadline === undefined
    ? startedAt + durationBudget
    : Math.min(requestedDeadline, budgetMs === undefined ? Infinity : startedAt + durationBudget);
  if (!Number.isFinite(durationBudget) || durationBudget <= 0
    || (requestedDeadline !== undefined && !Number.isFinite(requestedDeadline)) || !Number.isFinite(deadline)) {
    throw new TypeError('invalid-sticker-search-deadline');
  }

  const assertActive = () => assertAnalysisActive(deadline, signal);
  async function runStep(callback) {
    assertActive();
    const value = await callback();
    assertActive();
    return value;
  }

  function checkStop(error) {
    assertActive();
    if (error?.code === DEADLINE || error?.code === ABORTED) throw error;
  }

  let workDir;
  let stage = 'analysis';
  try {
    const source = path.resolve(inputPath);
    const readsPrefixOnly = explicitWindow == null && (edgeEvidence === undefined || edgeEvidence?.length === 0)
      && Number.isFinite(limits.maxSeconds) && limits.maxSeconds > 0;
    const analysis = await runStep(() => analyzeVideoImpl(source, {
      ffmpegPath, ffprobePath, deadline, signal, ...inputOptions,
      ...(readsPrefixOnly ? { prefixLimitSeconds: limits.maxSeconds + ANALYSIS_LOOKAHEAD_SECONDS } : {}),
    }));
    sourceDurationSeconds = analysis.prefixTruncated ? null : analysis.durationSeconds;
    if (readsPrefixOnly && analysis.prefixTruncated && analysis.durationSeconds < limits.maxSeconds) {
      // A later sample was dropped by the analysis cap and cannot prove coverage of the requested window.
      sourceTruncated = true;
      attempts.push({ stage, errors: ['sticker-analysis-prefix-coverage'] });
      return result('analysis-failed');
    }
    const selection = chooseWindow(analysis, {
      explicitWindow, maxSeconds: limits.maxSeconds, edgeEvidence, profile: relevanceProfile,
    });
    window = selection.window;
    sourceTruncated = explicitWindow == null && (analysis.prefixTruncated === true || window.to < analysis.durationSeconds);
    const plans = planCandidates({
      durationSeconds: analysis.durationSeconds,
      explicitWindow,
      selection,
      features: selection.features,
      profile: cbrProfile,
      limits,
      allowSmallSize,
    });
    const standardRecipes = recipesFrom(plans, limits.size.normalMin);
    const firstPlan = standardRecipes[0];
    const targetFps = firstPlan.framePlan.fps;
    const targetBytes = Math.floor(limits.maxWebpBytes * CAPACITY_TARGET);
    const probeQuality = Math.min(limits.quality.max, Math.max(limits.quality.min, PROBE_QUALITY));
    assertActive();
    workDir = await mkdtemp(path.join(tmpdir(), 'adaptive-sticker-'));
    const context = { inputPath: source, workDir, analysis, deadline, signal, ffmpegPath, runFfmpegImpl, limits, ...inputOptions };

    stage = 'audio';
    const { ogg, audio } = measureEncodedAudio(await runStep(() => encodeAudioImpl(context, firstPlan)));
    const audioErrors = [];
    if (!validSize(audio.bytes) || audio.bytes > limits.maxAudioBytes) audioErrors.push(STICKER_PLAN_ERRORS.AUDIO_BYTES);
    if (!Number.isFinite(audio.durationSeconds) || audio.durationSeconds < STICKER_FORMAT.minAudioSeconds) {
      audioErrors.push(STICKER_PLAN_ERRORS.AUDIO_DURATION);
    }
    attempts.push({ stage, bytes: audio.bytes, constraintsOk: !audioErrors.length, errors: audioErrors });
    if (audioErrors.length) return result('audio-invalid');
    if (firstPlan.explicitWindow == null && window.from === 0 && !audio.paddedLeadSeconds
      && coversAutomaticWindow(analysis, window, audio)) {
      assertActive();
      fallbackAudio = { ogg, audio };
    }

    const manyTargetFrames = firstPlan.durationSeconds * targetFps >= FULL_PROBE_FRAME_LIMIT;
    const timeToProbe = Date.now() - startedAt <= (deadline - startedAt) / 2;
    const needsFastStart = manyTargetFrames || !timeToProbe;
    const economical = standardRecipes.findLast(({ size }) => size === limits.size.normalMin);
    const minimumQuality = limits.quality.min;
    let fastStart = needsFastStart && economical
      ? { ...economical, quality: probeQuality, effort: PROBE_EFFORT, preset: 'none' }
      : null;

    stage = 'final';
    async function prepareSizeLimitedPair(candidate) {
      try {
        const { plan, video } = candidate;
        const { ogg, audio } = plan.window.to === sizeLimitedPair?.plan.window.to
          ? sizeLimitedPair : measureEncodedAudio(await runStep(() => encodeAudioImpl(context, plan)));
        // Even an automatic prefix needs both tracks to cover these exact endpoints.
        const playbackAudio = { ...audio, window: { from: audio.window?.from - (audio.paddedLeadSeconds ?? 0),
          to: audio.window?.to } };
        const { constraintsOk, errors } = validateStickerCandidate({ ...plan, explicitWindow: plan.window },
          { webp: video, audio: playbackAudio }, limits);
        attempts.push({ stage: 'size-limited-audio', bytes: audio.bytes, constraintsOk,
          errors: constraintsOk ? [] : ['sticker-size-limited-audio-invalid'], validationErrors: errors });
        if (constraintsOk) return { ...candidate, plan: { ...plan, constraintsOk: true }, ogg, audio };
      } catch (error) {
        checkStop(error);
        attempts.push({ stage: 'size-limited-audio', errors: ['sticker-size-limited-audio-failed'],
          cause: errorCode(error, 'sticker-encode-failed') });
      }
      return null;
    }

    if (fastStart && manyTargetFrames && timeToProbe && (fastStart.framePlan.fps > fastStart.framePlan.minFps
      || fastStart.quality > minimumQuality)) {
      const { from, to } = fastStart.window;
      const sampleEnd = Math.min(to, from + SEED_PROBE_SECONDS);
      const preview = { ...fastStart, window: { from, to: sampleEnd }, durationSeconds: sampleEnd - from };
      const settings = attemptSettings(preview);
      try {
        const probe = await runStep(() => encodeProbeImpl(context, preview));
        const frames = probe?.frameSizes?.length;
        if (!validSize(probe?.bytes) || !validSize(frames)) throw new Error('invalid-sticker-probe');

        // Project a starting recipe without treating the sample as a full-window measurement.
        fastStart = fitSeedCadence(fastStart, frames, probe.bytes, targetBytes);
        const projectedBytes = Math.round(probe.bytes * fastStart.framePlan.fps * fastStart.durationSeconds / frames);
        if (projectedBytes > limits.maxWebpBytes) {
          const curve = fitCostCurve([{ quality: fastStart.quality, bytes: projectedBytes }]);
          fastStart = { ...fastStart, quality: minimumQuality };
          if (predictBytes(curve, minimumQuality) > limits.maxWebpBytes) {
            fastStart = { ...fastStart, effort: economical.effort, preset: economical.preset };
          }
        }
        attempts.push({ stage: 'seed-probe', ...settings, bytes: probe.bytes, frames });
      } catch (error) {
        checkStop(error);
        attempts.push({ stage: 'seed-probe', ...settings, errors: [errorCode(error, 'sticker-probe-failed')] });
      }
    }

    const recipes = fastStart ? [fastStart, ...standardRecipes] : standardRecipes;
    let seedRetry;
    const rejectedPrefixEnds = new Set();
    while (recipes.length) {
      const recipe = recipes.shift();
      const isSeed = recipe === fastStart || recipe === seedRetry;
      assertActive();
      const ceiling = { ...recipe, quality: limits.quality.max };
      ceiling.score = planScore(ceiling, targetFps, limits);
      if (best && comparePlans(ceiling, best.plan) <= 0) continue;

      const probePlan = {
        ...recipe,
        quality: probeQuality,
        effort: PROBE_EFFORT,
        preset: 'none',
      };
      let curve = null;
      let samples = [];
      if (!isSeed) {
        try {
          const probe = await runStep(() => encodeProbeImpl(context, probePlan));
          if (!validSize(probe?.bytes)) throw new Error('invalid-sticker-probe');
          const settings = attemptSettings(probePlan);
          const measurement = { quality: settings.quality, bytes: probe.bytes };
          curve = fitCostCurve([measurement]);
          attempts.push({ stage: 'probe', ...settings, bytes: probe.bytes });
          calibration.push({ stage: 'probe', ...settings, bytes: probe.bytes });
          if (recipe.effort === probePlan.effort && recipe.preset === probePlan.preset) {
            samples = updateCalibration(samples, measurement);
          }
        } catch (error) {
          checkStop(error);
          attempts.push({ stage: 'probe', ...attemptSettings(probePlan), errors: [errorCode(error, 'sticker-probe-failed')] });
        }
      }

      let minimum = minimumQuality;
      let maximum = limits.quality.max;
      let fallback = recipe.quality;
      for (let correction = 0; correction <= QUALITY_CORRECTIONS; correction += 1) {
        const quality = selectQuality(curve, { minimum, maximum, target: targetBytes, fallback });
        if (quality == null) break;
        const plan = { ...recipe, quality, estimatedBytes: curve ? predictBytes(curve, quality) : null };
        plan.score = planScore(plan, targetFps, limits);
        const settings = attemptSettings(plan);
        let encoded;
        try {
          encoded = await runStep(() => encodeFinalImpl(context, plan));
        } catch (error) {
          checkStop(error);
          attempts.push({ stage, ...settings, errors: [errorCode(error, 'sticker-encode-failed')] });
          break;
        }

        const webp = encoded?.webp;
        const inspected = inspectAnimatedWebp(webp);
        const video = {
          bytes: Buffer.isBuffer(webp) ? webp.length : 0,
          durationSeconds: inspected?.durationSeconds,
          intervalsMs: inspected?.intervalsMs,
          decodable: inspected != null && encoded?.video?.decodable === true,
          window: encoded?.video?.window,
          heldLeadSeconds: encoded?.video?.heldLeadSeconds ?? 0,
          heldTailSeconds: encoded?.video?.heldTailSeconds ?? 0,
        };
        const validation = validateStickerCandidate(plan, { webp: video, audio }, limits);
        assertActive();
        attempts.push({ stage, ...settings, bytes: video.bytes, estimatedBytes: plan.estimatedBytes, ...validation });
        if (validation.constraintsOk) {
          const preference = best ? comparePlans(plan, best.plan) : 1;
          if (preference > 0 || (preference === 0 && video.bytes < best.video.bytes)) {
            best = { plan: { ...plan, constraintsOk: true }, webp, ogg, video, audio };
          }
          minimum = quality + 1;
          fallback = null;
        } else {
          const overCapacity = validation.errors.length === 1 && validation.errors[0] === STICKER_PLAN_ERRORS.WEBP_BYTES;
          if (!overCapacity || !validSize(video.bytes)) break;
          if (!best) {
            const candidate = prefixUnderCapacity(plan, webp, video, inspected, limits.maxWebpBytes);
            if (candidate && !rejectedPrefixEnds.has(candidate.plan.window.to)
              && (!sizeLimitedPair || candidate.video.durationSeconds > sizeLimitedPair.video.durationSeconds
                || candidate.video.durationSeconds === sizeLimitedPair.video.durationSeconds
                  && comparePlans(candidate.plan, sizeLimitedPair.plan) > 0)) {
              const pair = await prepareSizeLimitedPair(candidate);
              if (pair) sizeLimitedPair = pair;
              else rejectedPrefixEnds.add(candidate.plan.window.to);
            }
          }
          maximum = quality - 1;
          fallback = maximum;
        }

        calibration.push({ stage, ...settings, bytes: video.bytes });
        if (validation.constraintsOk && isSeed) break;
        samples = updateCalibration(samples, { quality, bytes: video.bytes });
        curve = fitCostCurve(samples);

        // A quiet opening can underestimate the full clip. Retry once at lower
        // cadence or with the planner's compression profile when already at the floor.
        if (!validation.constraintsOk && isSeed
          && predictBytes(curve, minimumQuality) > limits.maxWebpBytes) {
          const lowerCadence = recipe === fastStart ? fitSeedCadence(plan, video.intervalsMs.length, video.bytes, targetBytes) : plan;
          const atCadenceFloor = plan.framePlan.fps === plan.framePlan.minFps;
          const usesFastCompression = recipe.effort !== economical.effort || recipe.preset !== economical.preset;
          const retry = lowerCadence === plan && atCadenceFloor && usesFastCompression
            ? { ...plan, quality: minimumQuality, effort: economical.effort, preset: economical.preset }
            : lowerCadence;
          if (retry !== plan) {
            seedRetry = retry;
            recipes.unshift(seedRetry);
            break;
          }
        }
      }
    }

    assertActive();
    return result(best || sizeLimitedPair ? 'selected' : 'exhausted');
  } catch (error) {
    if (signal?.aborted) assertActive();
    if (error?.code === ABORTED) throw error;
    if (error?.code === DEADLINE || Date.now() >= deadline) return result('deadline');
    const reasons = { analysis: 'analysis-failed', audio: 'audio-invalid', final: 'search-failed' };
    attempts.push({ stage, errors: [errorCode(error, 'sticker-search-failed')] });
    return result(reasons[stage]);
  } finally {
    if (workDir) {
      // The directory was allocated by this invocation and is never supplied by the caller.
      await rm(workDir, { recursive: true, force: true }).catch((error) => {
        attempts.push({ stage: 'cleanup', errors: [errorCode(error, 'sticker-search-cleanup-failed')] });
      });
    }
    if (signal?.aborted) assertActive();
  }
}
