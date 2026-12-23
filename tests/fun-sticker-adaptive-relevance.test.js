import assert from 'node:assert/strict';
import test from 'node:test';

import { analyzeFrames } from '../fun/utils/stickerAnalysis.js';
import { planCandidates } from '../fun/utils/stickerPlan.js';
import {
  buildRelevance,
  chooseWindow,
  evaluateFrameAddition,
} from '../fun/utils/stickerRelevance.js';

const width = 32;
const height = 32;
const timeBase = { numerator: 1, denominator: 1_000 };

function solid(value = 100) {
  return new Uint8Array(width * height).fill(value);
}

function clip(times, pictures, audio = [], finalDuration = 1_000, frameDuration) {
  const frames = times.map((pts, index) => ({
    pts,
    durationTicks: index === times.length - 1 ? finalDuration : (frameDuration ?? times[index + 1] - pts),
    luma: pictures[index],
  }));
  return analyzeFrames({ width, height, timeBase, frames, audio });
}

function closeTo(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `expected ${actual} to be close to ${expected}`);
}

test('silêncio entre fala e desfecho é preservado mesmo com imagem parada', () => {
  const times = [0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000];
  const audio = [
    { from: 0, to: 1.1, rms: 0.18, speech: 0.99 },
    { from: 1.1, to: 6.9, rms: 0 },
    { from: 6.9, to: 8, rms: 0.2, speech: 0.99 },
  ];
  const analysis = clip(times, times.map(() => solid()), audio);
  const relevance = buildRelevance(analysis);
  assert.deepEqual(relevance.intervals.speech, [{ from: 0, to: 1.1 }, { from: 6.9, to: 8 }]);
  assert.deepEqual(relevance.intervals.audioObserved, [{ from: 0, to: 8 }]);
  assert.equal(relevance.frames[3].motionState, 'still');
  assert.ok(relevance.frames[3].narrative > 0);

  const selection = chooseWindow(analysis, {
    edgeEvidence: [{ from: 1.1, to: 6.9, reason: 'intervalo supostamente descartável' }],
  });
  assert.deepEqual(selection.window, { from: 0, to: 8 });
  assert.deepEqual(selection.trim.removed, []);
  assert.deepEqual(chooseWindow(analysis).window, { from: 0, to: 8 });
});

test('fala contínua conserva o intervalo e um hold estático pode cobri-lo', () => {
  const audio = [
    { from: 0, to: 1.2, rms: 0.2, speech: 0.92 },
    { from: 1.2, to: 3, rms: 0.001, speech: 0.87 },
    { from: 3, to: 4, rms: 0.15, speech: 0.95 },
  ];
  const analysis = clip([0, 500, 1_850, 3_000], Array.from({ length: 4 }, () => solid()), audio);
  const relevance = buildRelevance(analysis);
  assert.deepEqual(relevance.intervals.speech, [{ from: 0, to: 4 }]);
  assert.deepEqual(relevance.intervals.audioActivity, [{ from: 0, to: 1.2 }, { from: 3, to: 4 }]);
  assert.equal(relevance.features.speechRatio, 1);
  assert.equal(relevance.features.staticRatio, 1);
  assert.equal(relevance.frames[2].narrative, 1);
  assert.equal(evaluateFrameAddition({ relevance, candidateIndex: 2, kept: [0] }).benefit, 0);
  assert.deepEqual(chooseWindow(analysis, {
    edgeEvidence: [{ from: 0, to: 2, reason: 'sugestão de corte' }],
  }).window, { from: 0, to: 4 });

  const soundOnly = buildRelevance(clip([0], [solid()], [{ from: 0, to: 1, rms: 0.6 }]));
  assert.equal(soundOnly.features.audioActivityRatio, 1);
  assert.equal(soundOnly.features.speechRatio, null);
  assert.deepEqual(soundOnly.intervals.speech, []);

  const overlappingAudio = buildRelevance(clip([0, 1_000, 2_000, 3_000], Array.from({ length: 4 }, () => solid()), [
    { from: 0, to: 4, rms: 0.2, speech: 0.92 },
    { from: 1, to: 2, rms: 0 },
  ]));
  assert.equal(overlappingAudio.frames[3].narrative, 1);
  assert.deepEqual(overlappingAudio.intervals.speech, [{ from: 0, to: 4 }]);
});

test('recorte opt-in aceita só bordas com cobertura, margem e evidência concordantes', () => {
  const times = [0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000];
  const audio = [
    { from: 0, to: 2.8, rms: 0 },
    { from: 2.8, to: 5.2, rms: 0.1 },
    { from: 5.2, to: 8, rms: 0 },
  ];
  const selectionOptions = {
    edgeEvidence: [
      { from: 0, to: 2.4, reason: 'prefixo comprovadamente vazio' },
      { from: 5.6, to: 8, reason: 'sufixo comprovadamente vazio' },
    ],
  };
  const analysis = clip(times, times.map(() => solid()), audio);
  const selection = chooseWindow(analysis, selectionOptions);
  assert.deepEqual(selection.window, { from: 2, to: 6 });
  assert.deepEqual(selection.trim.removed, [
    { from: 0, to: 2, reason: 'prefixo comprovadamente vazio' },
    { from: 6, to: 8, reason: 'sufixo comprovadamente vazio' },
  ]);

  const withGap = clip(times, times.map(() => solid()), [
    { from: 0, to: 0.7, rms: 0 },
    { from: 1, to: 8, rms: 0 },
  ]);
  assert.deepEqual(chooseWindow(withGap, selectionOptions).window, { from: 0, to: 6 });
  assert.deepEqual(chooseWindow(clip(times, times.map(() => solid())), selectionOptions).window, { from: 0, to: 8 });
  assert.deepEqual(chooseWindow(analysis, {
    ...selectionOptions,
    profile: { narrativeIntervals: [{ from: 1, to: 2, importance: 1 }] },
  }).window, { from: 0, to: 6 });

  const possibleSpeech = clip(times, times.map(() => solid()), [
    { from: 0, to: 8, rms: 0 },
    { from: 0.5, to: 0.6, rms: 0.002, speech: 0.35 },
  ]);
  assert.deepEqual(chooseWindow(possibleSpeech, selectionOptions).window, { from: 0, to: 6 });
  assert.deepEqual(buildRelevance(possibleSpeech).intervals.speech, []);
});

test('preserva recorte explícito e usa o início como padrão além do teto', () => {
  const analysis = clip([0, 5_000, 31_000], [solid(), solid(), solid(255)], [
    { from: 0, to: 31, rms: 0 },
    { from: 31, to: 40, rms: 0.5, speech: 0.9 },
  ], 9_000);
  const edgeEvidence = [{ from: 0, to: 10, reason: 'espera verificada' }];
  assert.deepEqual(chooseWindow(analysis, { edgeEvidence }).window, { from: 0, to: 30 });
  const requested = { from: 0.123456, to: 38.987654 };
  const selection = chooseWindow(analysis, { edgeEvidence, explicitWindow: requested });
  assert.deepEqual(selection.window, requested);
  assert.deepEqual(selection.trim.removed, []);
});

test('fonte longa desloca o início somente quando um prefixo verificado recupera fala inteira', () => {
  const times = [0, 2_500, 5_000, 9_750, 10_000, 20_000, 31_000];
  const analysis = clip(times, times.map(() => solid()), [
    { from: 0, to: 31, rms: 0 },
    { from: 31, to: 40, rms: 0.1, speech: 0.98 },
  ], 9_000);
  const reason = 'prefixo descartável comprovado';
  const initial = { from: 0, to: 30 };
  assert.deepEqual(chooseWindow(analysis).window, initial);
  assert.deepEqual(chooseWindow(analysis, {
    edgeEvidence: [{ from: 0, to: 10, reason }],
  }).window, initial);
  assert.deepEqual(chooseWindow(analysis, {
    edgeEvidence: [{ from: 2.5, to: 10.3, reason }],
  }).window, initial);

  const edgeEvidence = [{ from: 0, to: 10.3, reason }];
  const shifted = chooseWindow(analysis, { edgeEvidence });
  assert.deepEqual(shifted.window, { from: 10, to: 40 });
  assert.deepEqual(shifted.recovered, { from: 31, to: 40, kind: 'speech' });
  assert.deepEqual(shifted.trim.removed, [{ from: 0, to: 10, reason }]);
  const candidate = planCandidates({ durationSeconds: analysis.durationSeconds, selection: shifted })[0];
  assert.deepEqual(candidate.window, shifted.window);
  assert.deepEqual(candidate.recovered, shifted.recovered);

  const explicitWindow = { from: 1.1, to: 39.5 };
  const explicit = chooseWindow(analysis, { explicitWindow, edgeEvidence });
  assert.deepEqual(explicit.window, explicitWindow);
  assert.equal(explicit.recovered, undefined);
});

test('janela longa prefere o menor deslocamento suficiente e inclui fala que atravessa o teto', () => {
  const times = [0, 2_500, 5_000, 10_000, 20_000, 31_000, 38_000];
  const analysis = clip(times, times.map(() => solid()), [
    { from: 0, to: 29, rms: 0 },
    { from: 29, to: 34, rms: 0.13, speech: 1 },
    { from: 34, to: 40, rms: 0 },
  ], 2_000);
  const selection = chooseWindow(analysis, {
    edgeEvidence: [
      { from: 0, to: 10.5, reason: 'prefixo maior' },
      { from: 0, to: 5.3, reason: 'prefixo suficiente' },
    ],
  });
  assert.deepEqual(selection.window, { from: 5, to: 35 });
  assert.deepEqual(selection.recovered, { from: 29, to: 34, kind: 'speech' });
  assert.deepEqual(selection.trim.removed, [{ from: 0, to: 5, reason: 'prefixo suficiente' }]);
});

test('em fonte longa, RMS sem fala e prefixos incertos mantêm a janela inicial', () => {
  const times = [0, 2_500, 5_000, 10_000, 20_000, 31_000];
  const pictures = times.map(() => solid());
  const prefix = { from: 0, to: 10.3, reason: 'prefixo sugerido' };
  const options = { edgeEvidence: [prefix] };
  const initial = { from: 0, to: 30 };
  const activityOnly = clip(times, pictures, [
    { from: 0, to: 31, rms: 0 },
    { from: 31, to: 40, rms: 0.3 },
  ], 9_000);
  assert.deepEqual(chooseWindow(activityOnly, options).window, initial);
  const narrative = chooseWindow(activityOnly, {
    ...options,
    profile: { narrativeIntervals: [{ from: 32, to: 38, importance: 1 }] },
  });
  assert.deepEqual(narrative.window, { from: 10, to: 40 });
  assert.deepEqual(narrative.recovered, { from: 32, to: 38, kind: 'narrative' });
  assert.deepEqual(chooseWindow(activityOnly, {
    ...options,
    profile: { narrativeIntervals: [{ from: 32, to: 38, importance: 0.5 }] },
  }).window, initial);

  const speech = { from: 31, to: 38, rms: 0.1, speech: 0.9 };
  const incomplete = clip(times, pictures, [
    { from: 0, to: 2, rms: 0 },
    { from: 3, to: 31, rms: 0 },
    speech,
  ], 9_000);
  assert.deepEqual(chooseWindow(incomplete, options).window, initial);
  const movingPictures = pictures.map((picture, index) => index === 2 ? solid(200) : picture);
  const movingPrefix = clip(times, movingPictures, [{ from: 0, to: 31, rms: 0 }, speech], 9_000);
  assert.deepEqual(chooseWindow(movingPrefix, options).window, initial);
});

test('texto estático tem importância espacial sem demandar cadência adicional', () => {
  const text = solid(20);
  for (let y = 8; y < 23; y += 1) {
    for (let x = 5; x < 26; x += 1) {
      if (x < 8 || (x >= 12 && x < 15) || (y >= 14 && y < 17 && x < 15)
        || (x >= 20 && x <= 22) || ((y < 11 || y >= 20) && x >= 17)) {
        text[y * width + x] = 235;
      }
    }
  }
  const relevance = buildRelevance(clip([0, 1_000], [text, text]));
  const blank = buildRelevance(clip([0, 1_000], [solid(), solid()]));
  assert.ok(relevance.features.textDensity > blank.features.textDensity);
  assert.ok(relevance.frames[1].spatial > relevance.frames[1].temporal);
  assert.equal(relevance.frames[1].temporal, 0);
  assert.equal(relevance.features.staticRatio, 1);
  assert.equal(evaluateFrameAddition({ relevance, candidateIndex: 1, kept: [0] }).benefit, 0);
});

test('movimento localizado pesa apesar da pequena diferença média', () => {
  const patch = solid(20);
  for (let y = 8; y < 16; y += 1) patch.fill(235, y * width + 8, y * width + 16);
  const relevance = buildRelevance(clip([0, 1_000, 1_350], [solid(20), patch, patch]));
  const change = relevance.frames[1];
  assert.ok(change.source.blockMax > 2 * change.source.diffPrev);
  assert.ok(change.temporal > change.source.diffPrev);
  assert.ok(relevance.features.localizedMotion > 0);
  assert.ok(evaluateFrameAddition({ relevance, candidateIndex: 1, kept: [0] }).benefit > 0);
});

test('movimento lento acumula e veta borda com alterações pequenas entre frames vizinhos', () => {
  const times = Array.from({ length: 9 }, (_, index) => index * 350);
  const pictures = times.map((_, index) => solid(100 + index * 2));
  const analysis = clip(times, pictures, [{ from: 0, to: 3.8, rms: 0 }]);
  const relevance = buildRelevance(analysis);
  const candidate = evaluateFrameAddition({ relevance, candidateIndex: 4, kept: [0] });
  assert.ok(candidate.diffKept > 3 * relevance.frames[4].source.diffPrev);
  assert.ok(candidate.benefit > 0);
  const selection = chooseWindow(analysis, {
    edgeEvidence: [{ from: 0, to: 2.4, reason: 'espera' }],
  });
  assert.deepEqual(selection.window, { from: 0, to: analysis.durationSeconds });
});

test('cadência considera um fade acumulado e permite hold em uma região genuinamente estática', () => {
  const times = Array.from({ length: 141 }, (_, index) => index * 50);
  const fade = clip(times, times.map((_, index) => solid(20 + 2 * Math.max(0, index - 40))), [], 50);
  assert.ok(fade.frames.every(({ diffPrev }) => diffPrev < 0.015));
  const relevance = buildRelevance(fade);
  const fadeSelection = chooseWindow(fade);
  assert.ok(relevance.features.motionCoverage > 0.5);
  assert.ok(fadeSelection.features.staticRatio < 1);
  const movingPlans = planCandidates({ durationSeconds: fade.durationSeconds, selection: fadeSelection });
  assert.ok(movingPlans.length > 0);
  assert.ok(movingPlans.every(({ framePlan }) => !framePlan.allowMergedHolds && framePlan.minFps > 1));

  const staticWindow = { from: 0, to: 2 };
  const staticSelection = chooseWindow(fade, { explicitWindow: staticWindow });
  const staticPlans = planCandidates({
    durationSeconds: fade.durationSeconds,
    explicitWindow: staticWindow,
    features: staticSelection.features,
  });
  assert.ok(staticPlans.length > 0);
  assert.ok(staticPlans.every(({ framePlan }) => framePlan.allowMergedHolds && framePlan.minFps === 1));

  const text = solid(30);
  for (let y = 6; y < 24; y += 1) text.fill(220, y * width + 10, y * width + 13);
  const stillText = clip(times, times.map(() => text), [], 50);
  const textSelection = chooseWindow(stillText);
  assert.ok(textSelection.features.textDensity > 0);
  const textPlans = planCandidates({ durationSeconds: stillText.durationSeconds, selection: textSelection });
  assert.ok(textPlans.length > 0);
  assert.ok(textPlans.every(({ framePlan }) => framePlan.allowMergedHolds && framePlan.minFps === 1));
});

test('granulado leve em detalhe fixo permite 2 fps só com cobertura visual estática completa', () => {
  let seed = 107;
  const times = Array.from({ length: 20 }, (_, index) => index * 100);
  const pictures = times.map(() => Uint8Array.from({ length: width * height }, (_value, index) => {
    seed = (Math.imul(1_664_525, seed) + 1_013_904_223) >>> 0;
    const x = index % width;
    const y = Math.floor(index / width);
    const base = x >= 10 && x < 13 && y >= 6 && y < 24 ? 215 : 110;
    return base + (seed >>> 24) % 29 - 14;
  }));
  const still = clip(times, pictures, [], 100);
  const selection = chooseWindow(still);
  assert.equal(selection.features.motionCoverage, 0);
  assert.ok(selection.features.localizedMotion > 0);
  assert.ok(selection.features.textDensity > 0);

  const [stillPlan] = planCandidates({ durationSeconds: still.durationSeconds, selection });
  assert.equal(stillPlan.framePlan.fps, 2);
  assert.equal(stillPlan.framePlan.allowMergedHolds, true);

  const uncoveredTail = clip(times, pictures, [{ from: 0, to: 2.1, rms: 0.2 }], 100);
  const [uncoveredPlan] = planCandidates({
    durationSeconds: uncoveredTail.durationSeconds,
    selection: chooseWindow(uncoveredTail),
  });
  assert.ok(uncoveredPlan.framePlan.fps >= 4);
  assert.equal(uncoveredPlan.framePlan.allowMergedHolds, false);
});

test('benefício marginal é recalculado com vizinhos mantidos e integra timestamps irregulares', () => {
  const times = [0, 70, 280, 350, 700];
  const relevance = buildRelevance(clip(times, [20, 50, 80, 110, 140].map(solid), [], 1_000, 70));
  assert.equal(relevance.frames[3].source.durationTicks, 70);
  closeTo(relevance.frames[3].source.durationSeconds, 0.35);
  const sparse = evaluateFrameAddition({ relevance, candidateIndex: 2, kept: [0, 4] });
  const dense = evaluateFrameAddition({ relevance, candidateIndex: 2, kept: [0, 1, 3, 4] });
  closeTo(sparse.affected.from, 0.28);
  closeTo(sparse.affected.to, 0.7);
  closeTo(dense.affected.from, 0.28);
  closeTo(dense.affected.to, 0.35);
  assert.equal(sparse.previousIndex, 0);
  assert.equal(dense.previousIndex, 1);
  assert.ok(sparse.diffKept > dense.diffKept);
  closeTo(sparse.benefit, sparse.diffKept * 0.42);
  closeTo(dense.benefit, dense.diffKept * 0.07);
  assert.ok(sparse.benefit > 0.03 && dense.benefit < 0.03);

  const transient = buildRelevance(clip([0, 200, 400, 2_000], [20, 170, 20, 20].map(solid)));
  assert.ok(evaluateFrameAddition({ relevance: transient, candidateIndex: 1, kept: [0, 3] }).benefit < 0);
  assert.ok(evaluateFrameAddition({ relevance: transient, candidateIndex: 1, kept: [0, 2, 3] }).benefit > 0);
});

test('granulado não vira importância temporal ou corte com base no custo aparente', () => {
  let state = 107;
  const grain = () => {
    const pixels = solid(110);
    for (let index = 0; index < pixels.length; index += 1) {
      state = (Math.imul(1_664_525, state) + 1_013_904_223) >>> 0;
      pixels[index] += (state >>> 25) - 63;
    }
    return pixels;
  };
  const times = [0, 200, 410, 600, 900];
  const relevance = buildRelevance(clip(times, times.map(grain)));
  const clearMotion = buildRelevance(clip(times, [20, 80, 160, 210, 230].map(solid)));
  const noisy = evaluateFrameAddition({ relevance, candidateIndex: 2, kept: [0, 4] });
  const moving = evaluateFrameAddition({ relevance: clearMotion, candidateIndex: 2, kept: [0, 4] });
  assert.ok(relevance.frames.some(({ noise }) => noise > 0));
  assert.deepEqual(relevance.intervals.cuts, []);
  assert.equal(relevance.features.motionCoverage, 0);
  assert.ok(noisy.diffKept < moving.diffKept);
  assert.ok(Math.abs(noisy.benefit) < moving.benefit / 4);
});
