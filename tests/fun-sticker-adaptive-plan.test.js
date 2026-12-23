import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveStickerWindow, STICKER_FORMAT, STICKER_LIMITS, STICKER_PLAN_ERRORS } from '../fun/utils/stickerLimits.js';
import { planCandidates, scorePlan, validateStickerCandidate } from '../fun/utils/stickerPlan.js';

const STILL_TEXT = { motionCoverage: 0, localizedMotion: 0, staticRatio: 1, textDensity: 1 };
const ACTION = { motionCoverage: 1, localizedMotion: 0, staticRatio: 0, textDensity: 0 };

test('a janela padrão preserva o início e o recorte explícito pode ultrapassar 30 s', () => {
  const explicitWindow = { from: 7.0013, to: 42.3325 };
  assert.deepEqual(resolveStickerWindow({ durationSeconds: 60 }), { from: 0, to: 30 });
  assert.deepEqual(resolveStickerWindow({ durationSeconds: 14 }), { from: 0, to: 14 });
  assert.deepEqual(resolveStickerWindow({ durationSeconds: 60, explicitWindow }), explicitWindow);
  assert.throws(
    () => resolveStickerWindow({ durationSeconds: 40, explicitWindow }),
    { code: STICKER_PLAN_ERRORS.INVALID_WINDOW },
  );
});

test('recorte explícito no fim da fonte preserva os endpoints com diferença de um ULP', () => {
  const durationSeconds = 0.073 + 0.727;
  const explicitWindow = { from: 0, to: 0.8 };
  assert.ok(durationSeconds < explicitWindow.to);
  assert.deepEqual(resolveStickerWindow({ durationSeconds, explicitWindow }), explicitWindow);
  assert.deepEqual(planCandidates({ durationSeconds, explicitWindow })[0].window, explicitWindow);

  for (const to of [0.8000000000000002, 0.801]) {
    assert.throws(() => resolveStickerWindow({ durationSeconds, explicitWindow: { from: 0, to } }),
      { code: STICKER_PLAN_ERRORS.INVALID_WINDOW });
  }
});

test('a fundação só aceita recorte automático contínuo nas bordas e preserva o pedido explícito', () => {
  const selection = {
    window: { from: 0.5, to: 28 },
    trim: { removed: [
      { from: 0, to: 0.5, reason: 'head-padding' },
      { from: 28, to: 30, reason: 'tail-padding' },
    ] },
  };
  const [candidate] = planCandidates({ durationSeconds: 30, selection });
  assert.deepEqual(candidate.window, selection.window);
  assert.deepEqual(candidate.trim, selection.trim);
  assert.equal(candidate.durationSeconds, 27.5);

  const explicitWindow = { from: 2, to: 32 };
  const [explicit] = planCandidates({ durationSeconds: 40, explicitWindow, selection });
  assert.deepEqual(explicit.window, explicitWindow);
  assert.deepEqual(explicit.trim.removed, []);

  assert.throws(() => planCandidates({
    durationSeconds: 40,
    selection: { window: { from: 0, to: 30 }, trim: { removed: [{ from: 4, to: 5, reason: 'silence' }] } },
  }), { message: STICKER_PLAN_ERRORS.INVALID_WINDOW });
});

test('a janela longa só desliza pelo prefixo evidenciado até o próximo teto ou fim da fonte', () => {
  const durationSeconds = 40;
  const retained = { from: 6, to: 36 };
  const discardedPrefix = { from: 0, to: 6, reason: 'head-padding' };
  const recovered = { from: 29, to: 33, kind: 'speech' };
  const selection = { window: retained, trim: { removed: [discardedPrefix] }, recovered };
  assert.deepEqual(planCandidates({ durationSeconds })[0].window, { from: 0, to: 30 });
  const [shifted] = planCandidates({ durationSeconds, selection });
  assert.deepEqual(shifted.window, retained);
  assert.deepEqual(shifted.trim.removed, [discardedPrefix]);
  assert.deepEqual(shifted.recovered, recovered);

  const [throughEnd] = planCandidates({ durationSeconds: 34, selection: { ...selection, window: { from: 6, to: 34 } } });
  assert.deepEqual(throughEnd.window, { from: 6, to: 34 });

  const invalidSelections = [
    { ...selection, window: { from: 6, to: 36.001 } },
    { ...selection, window: { from: 6, to: 35 } },
    { ...selection, trim: { removed: [] } },
    { ...selection, trim: { removed: [{ ...discardedPrefix, from: 1 }] } },
    { ...selection, trim: { removed: [discardedPrefix, { from: 10, to: 11, reason: 'silence' }] } },
    { ...selection, recovered: undefined },
    { ...selection, recovered: { ...recovered, kind: 'rms' } },
    { ...selection, recovered: { ...recovered, from: 5 } },
    { ...selection, recovered: { ...recovered, to: 30 } },
    { ...selection, recovered: { ...recovered, to: 37 } },
  ];
  for (const invalid of invalidSelections) {
    assert.throws(() => planCandidates({ durationSeconds, selection: invalid }), {
      message: STICKER_PLAN_ERRORS.INVALID_WINDOW,
    });
  }
});

test('detalhe estático pesa no score espacial e movimento exige cadência maior', () => {
  const [stills] = planCandidates({ durationSeconds: 12, features: STILL_TEXT });
  const [action] = planCandidates({ durationSeconds: 12, features: ACTION });
  assert.ok(stills.weights.spatial > action.weights.spatial);
  assert.ok(action.weights.temporal > stills.weights.temporal);
  assert.ok(action.framePlan.minFps > stills.framePlan.minFps);
  assert.ok(action.framePlan.fps > stills.framePlan.fps);

  const preservedDetail = { spatial: 1, temporal: 0.7, narrative: 1 };
  const preservedCadence = { spatial: 0.7, temporal: 1, narrative: 1 };
  assert.ok(scorePlan(preservedDetail, stills.weights) > scorePlan(preservedCadence, stills.weights));
  assert.ok(scorePlan(preservedCadence, action.weights) > scorePlan(preservedDetail, action.weights));
  assert.throws(() => scorePlan({ ...preservedDetail, spatial: NaN }, stills.weights), RangeError);
});

test('só usa a cadência estática com resíduo coerente e evidência de cobertura completa', () => {
  const inconsistent = [
    { ...STILL_TEXT, localizedMotion: 0.002 },
    { ...STILL_TEXT, completeStillCoverage: false },
    { ...STILL_TEXT, completeStillCoverage: true, localizedMotion: 0.5 },
    { ...STILL_TEXT, completeStillCoverage: true, localizedMotion: -0.002 },
    { ...STILL_TEXT, completeStillCoverage: true, localizedMotion: 0.002, motionCoverage: 0.01 },
  ];
  for (const features of inconsistent) {
    const [candidate] = planCandidates({ durationSeconds: 2, features });
    assert.equal(candidate.framePlan.allowMergedHolds, false);
    assert.ok(candidate.framePlan.fps >= STICKER_LIMITS.fps.minForMotion);
  }
});

test('a opção de 256 px exige evidência e é considerada antes de baixar a cadência', () => {
  const options = { durationSeconds: 12, features: ACTION };
  assert.ok(planCandidates(options).every(({ size }) => size >= STICKER_LIMITS.size.normalMin));
  const plans = planCandidates({ ...options, allowSmallSize: true });
  const compactIndex = plans.findIndex(({ size }) => size === STICKER_LIMITS.size.min);
  const lowerRateIndex = plans.findIndex(({ framePlan }) => framePlan.fps < plans[0].framePlan.fps);
  assert.ok(compactIndex >= 0 && lowerRateIndex > compactIndex);
  assert.ok(plans.every(({ window }) => window.from === 0 && window.to === 12));
});

function fakeEncode(plan, overrides = {}) {
  const quantize = (seconds, rate) => Math.round(seconds * rate) / rate;
  const measure = (rate) => ({
    bytes: 3_000,
    durationSeconds: (Math.round(plan.window.to * rate) - Math.round(plan.window.from * rate)) / rate,
    window: {
      from: quantize(plan.window.from, rate),
      to: quantize(plan.window.to, rate),
    },
  });
  const webp = measure(STICKER_FORMAT.webpTicksPerSecond);
  return {
    webp: {
      ...webp,
      decodable: true,
      intervalsMs: [Math.round(webp.durationSeconds * STICKER_FORMAT.webpTicksPerSecond)],
      ...overrides.webp,
    },
    audio: { ...measure(STICKER_FORMAT.opusTicksPerSecond), ...overrides.audio },
  };
}

test('recorte explícito compara a cobertura e a duração na resolução própria de cada formato', () => {
  const explicitWindow = { from: 33.0006, to: 34.0104 };
  const [plan] = planCandidates({ durationSeconds: 40, explicitWindow, features: STILL_TEXT });
  assert.deepEqual(plan.window, explicitWindow);
  const measured = fakeEncode(plan);
  assert.equal(measured.webp.durationSeconds, 1.009);
  assert.deepEqual(validateStickerCandidate(plan, measured), { constraintsOk: true, errors: [] });

  const shiftedWebp = fakeEncode(plan, { webp: { window: { from: 33.003, to: 34.012 } } });
  const shiftedAudio = fakeEncode(plan, { audio: { window: { from: 33.0007, to: 34.0105 } } });
  const wrongWebpDuration = fakeEncode(plan, { webp: { durationSeconds: 1.01, intervalsMs: [1010] } });
  const shorterAudio = fakeEncode(plan, { audio: { durationSeconds: 1.009 } });
  assert.deepEqual(validateStickerCandidate(plan, shiftedWebp).errors, [STICKER_PLAN_ERRORS.WINDOW_MISMATCH]);
  assert.deepEqual(validateStickerCandidate(plan, shiftedAudio).errors, [STICKER_PLAN_ERRORS.WINDOW_MISMATCH]);
  assert.deepEqual(validateStickerCandidate(plan, wrongWebpDuration).errors, [STICKER_PLAN_ERRORS.DURATION_MISMATCH]);
  assert.deepEqual(validateStickerCandidate(plan, shorterAudio).errors, [STICKER_PLAN_ERRORS.DURATION_MISMATCH]);
});

test('o mesmo hold longo cabe em conteúdo estático e falha com movimento', () => {
  const [stills] = planCandidates({ durationSeconds: 2, features: STILL_TEXT });
  const [moving] = planCandidates({ durationSeconds: 2, features: ACTION, profile: { motionFps: 10 } });
  assert.equal(validateStickerCandidate(stills, fakeEncode(stills)).constraintsOk, true);
  assert.deepEqual(validateStickerCandidate(moving, fakeEncode(moving)).errors, [STICKER_PLAN_ERRORS.CADENCE]);

  const evenlySpaced = fakeEncode(moving, { webp: { intervalsMs: Array(20).fill(100) } });
  assert.equal(validateStickerCandidate(moving, evenlySpaced).constraintsOk, true);
});

test('a cadência CBR aceita quantização de limites intermediários em milissegundos', () => {
  const [plan] = planCandidates({ durationSeconds: 1, features: ACTION, profile: { motionFps: 12 } });
  const intervalsMs = [83, 83, 84, 83, 83, 84, 83, 83, 84, 83, 83, 84];
  assert.equal(validateStickerCandidate(plan, fakeEncode(plan, { webp: { intervalsMs } })).constraintsOk, true);

  const drift = [83, 82, 85, 83, 83, 84, 83, 83, 84, 83, 83, 84];
  assert.deepEqual(validateStickerCandidate(plan, fakeEncode(plan, { webp: { intervalsMs: drift } })).errors,
    [STICKER_PLAN_ERRORS.CADENCE]);
});

test('a cadência CBR limita o fim pelo próximo instante quantizado', () => {
  const intervalsBeforeLast = [142, 143, 143, 143, 143, 143, 143, 142];
  const options = { durationSeconds: 2, features: ACTION, profile: { motionFps: 7 } };
  const [atBoundary] = planCandidates({ ...options, explicitWindow: { from: 0, to: 1.286 } });
  const [pastBoundary] = planCandidates({ ...options, explicitWindow: { from: 0, to: 1.287 } });

  assert.deepEqual(validateStickerCandidate(atBoundary, fakeEncode(atBoundary, {
    webp: { intervalsMs: [...intervalsBeforeLast, 144] },
  })), { constraintsOk: true, errors: [] });
  assert.deepEqual(validateStickerCandidate(pastBoundary, fakeEncode(pastBoundary, {
    webp: { intervalsMs: [...intervalsBeforeLast, 145] },
  })).errors, [STICKER_PLAN_ERRORS.CADENCE]);
});

test('a validação rejeita de forma independente os limites e medições inválidas do encoder', () => {
  const [plan] = planCandidates({ durationSeconds: 2, features: STILL_TEXT });
  const cases = [
    [STICKER_PLAN_ERRORS.WEBP_BYTES, { webp: { bytes: STICKER_LIMITS.maxWebpBytes + 1 } }],
    [STICKER_PLAN_ERRORS.AUDIO_BYTES, { audio: { bytes: 0 } }],
    [STICKER_PLAN_ERRORS.AUDIO_DURATION, { audio: { durationSeconds: 0.2 } }],
    [STICKER_PLAN_ERRORS.AV_SYNC, { audio: { durationSeconds: 2.2 } }],
    [STICKER_PLAN_ERRORS.WEBP_DECODE, { webp: { decodable: false } }],
    [STICKER_PLAN_ERRORS.CADENCE, { webp: { intervalsMs: [499, 1501] } }],
    [STICKER_PLAN_ERRORS.CADENCE, { webp: { intervalsMs: [1500] } }],
    [STICKER_PLAN_ERRORS.DURATION_MISMATCH, { webp: { durationSeconds: 1.85, intervalsMs: [1850] } }],
  ];
  for (const [expectedError, overrides] of cases) {
    const validation = validateStickerCandidate(plan, fakeEncode(plan, overrides));
    assert.equal(validation.constraintsOk, false, expectedError);
    assert.ok(validation.errors.includes(expectedError), expectedError);
  }
  const atTolerance = fakeEncode(plan, { webp: { durationSeconds: 2.1, intervalsMs: [2100] } });
  assert.deepEqual(validateStickerCandidate(plan, atTolerance), { constraintsOk: true, errors: [] });
});
