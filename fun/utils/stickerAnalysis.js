import { stat } from 'node:fs/promises';
import path from 'node:path';
import { STICKER_LIMITS } from './stickerLimits.js';
import { assertAnalysisActive, runAnalysisProcess } from './stickerAnalysisProcess.js';
import { stickerInputArgs } from './stickerInput.js';
import { BORDER_FILTER, createBorderDetector } from './stickerCrop.js';

const ANALYSIS_SIZE = 96;
const BLOCK_SIZE = 8;
const MAX_FRAMES = 7200;
const MAX_AUDIO_WINDOWS = 24000;
const AUDIO_WINDOWS_PER_SECOND = 50;
const PCM_SAMPLE_BYTES = 4;
const MAX_PENDING_PCM_BYTES = 8 * 1024 * 1024;

function seconds(ticks, { numerator, denominator }) {
  return ticks * numerator / denominator;
}

function relativeSeconds(pts, timeBase, origin) {
  if (timeBase.numerator === origin.timeBase.numerator && timeBase.denominator === origin.timeBase.denominator) {
    return seconds(pts - origin.pts, timeBase);
  }
  const fromScale = BigInt(timeBase.denominator);
  const originScale = BigInt(origin.timeBase.denominator);
  const from = BigInt(pts) * BigInt(timeBase.numerator) * originScale;
  const start = BigInt(origin.pts) * BigInt(origin.timeBase.numerator) * fromScale;
  return Number(from - start) / Number(fromScale * originScale);
}

function analysisError(code) {
  return Object.assign(new Error(code), { code });
}

function describeLuma(luma, width, height) {
  if (!(luma instanceof Uint8Array) || luma.length !== width * height) {
    throw new TypeError('invalid-analysis-luma');
  }

  const scaledWidth = Math.ceil(width / 2);
  const scaledHeight = Math.ceil(height / 2);
  const pixels = new Uint8Array(scaledWidth * scaledHeight);
  const columns = Math.ceil(width / BLOCK_SIZE);
  const blocks = columns * Math.ceil(height / BLOCK_SIZE);
  const gradients = new Float32Array(blocks);
  const counts = new Uint16Array(blocks);
  // Keep the four repeating 2x2 positions per block so averaging does not erase their phase.
  const phaseMeans = new Float32Array(blocks * 4);
  const phaseCounts = new Uint8Array(blocks * 4);

  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const block = Math.floor(y / BLOCK_SIZE) * columns + Math.floor(x / BLOCK_SIZE);
      let sum = 0;
      let count = 0;
      for (let dy = y; dy < Math.min(y + 2, height); dy++) {
        for (let dx = x; dx < Math.min(x + 2, width); dx++) {
          const i = dy * width + dx;
          const value = luma[i];
          sum += value;
          count++;
          const phase = block * 4 + (dy - y) * 2 + dx - x;
          phaseMeans[phase] += value;
          phaseCounts[phase]++;
          if (dx > 0) { gradients[block] += Math.abs(value - luma[i - 1]); counts[block]++; }
          if (dy > 0) { gradients[block] += Math.abs(value - luma[i - width]); counts[block]++; }
        }
      }
      pixels[y / 2 * scaledWidth + x / 2] = Math.round(sum / count);
    }
  }

  for (let phase = 0; phase < phaseMeans.length; phase++) {
    if (phaseCounts[phase]) phaseMeans[phase] /= phaseCounts[phase];
  }
  const detail = gradients.reduce((max, gradient, i) =>
    Math.max(max, counts[i] ? gradient / (counts[i] * 255) : 0), 0);
  return { detail, visual: { width: scaledWidth, height: scaledHeight, pixels, phaseMeans, phaseCounts } };
}

function locallyFlat({ width, height, pixels }, x, y) {
  const i = y * width + x;
  const value = pixels[i];
  const limit = 36;
  return (x === 0 || Math.abs(value - pixels[i - 1]) <= limit)
    && (x + 1 === width || Math.abs(value - pixels[i + 1]) <= limit)
    && (y === 0 || Math.abs(value - pixels[i - width]) <= limit)
    && (y + 1 === height || Math.abs(value - pixels[i + width]) <= limit);
}

// Grain changes around a locally stable signal. Remove the coarse change before measuring residuals.
function fineGrainResidual(current, previous, width, height, blocks) {
  const { visual } = current;
  const columns = Math.ceil(width / BLOCK_SIZE);
  let sum = 0;
  let count = 0;
  for (let y = 0; y < visual.height; y++) {
    for (let x = 0; x < visual.width; x++) {
      if (!locallyFlat(visual, x, y) || !locallyFlat(previous.visual, x, y)) continue;
      const i = y * visual.width + x;
      const coarse = visual.pixels[i] - previous.visual.pixels[i];
      const block = Math.floor(2 * y / BLOCK_SIZE) * columns + Math.floor(2 * x / BLOCK_SIZE);
      const fine = blocks[block].phaseChange;
      for (let dy = 2 * y; dy < Math.min(2 * y + 2, height); dy++) {
        for (let dx = 2 * x; dx < Math.min(2 * x + 2, width); dx++) {
          const offset = dy * width + dx;
          const phase = (dy - 2 * y) * 2 + dx - 2 * x;
          sum += Math.abs(current.luma[offset] - previous.luma[offset] - coarse - fine[phase]);
          count++;
        }
      }
    }
  }
  return count ? Math.min(1, sum / (count * 255)) : 0;
}

function measureBlockChange({ width, height, pixels, phaseMeans, phaseCounts }, reference) {
  if (reference.width !== width || reference.height !== height) {
    throw new TypeError('incompatible-analysis-frames');
  }

  const blockSize = BLOCK_SIZE / 2;
  const blocks = [];
  for (let top = 0; top < height; top += blockSize) {
    for (let left = 0; left < width; left += blockSize) {
      let absolute = 0;
      let signed = 0;
      let count = 0;
      for (let y = top; y < Math.min(top + blockSize, height); y++) {
        for (let x = left; x < Math.min(left + blockSize, width); x++) {
          const i = y * width + x;
          const delta = pixels[i] - reference.pixels[i];
          absolute += Math.abs(delta);
          signed += delta;
          count++;
        }
      }
      const phaseChange = [0, 0, 0, 0];
      let phaseTotal = 0;
      let phaseSamples = 0;
      const offset = blocks.length * 4;
      if (phaseMeans && reference.phaseMeans) {
        for (let phase = 0; phase < 4; phase++) {
          const samples = phaseCounts[offset + phase];
          phaseChange[phase] = phaseMeans[offset + phase] - reference.phaseMeans[offset + phase];
          phaseTotal += samples * phaseChange[phase];
          phaseSamples += samples;
        }
      }
      let fine = 0;
      if (phaseSamples) {
        const mean = phaseTotal / phaseSamples;
        for (let phase = 0; phase < 4; phase++) {
          phaseChange[phase] -= mean;
          fine += phaseCounts[offset + phase] * Math.abs(phaseChange[phase]);
        }
        fine /= 255 * phaseSamples;
      }
      blocks.push({ count, absolute: absolute / (255 * count), coherent: Math.abs(signed) / (255 * count), fine, phaseChange });
    }
  }
  return blocks;
}

function coarseGrainResidual(blocks) {
  // Coarse grain can be coherent within one sampled cell. Estimate how much change
  // cancels between neighboring cells, using the median to exclude isolated actions.
  const residuals = blocks.filter(({ count }) => count >= 8)
    .map(({ absolute, coherent }) => absolute - coherent)
    .sort((a, b) => a - b);
  return residuals[Math.floor(residuals.length / 2)] ?? 0;
}

function directionalCoherence({ width, height, pixels }, reference) {
  // Alternating changes in a patterned surface can cancel within a block while remaining structured.
  const deltas = Int16Array.from(pixels, (value, index) => value - reference.pixels[index]);
  let coherence = 0;
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [-1, 1]]) {
    const firstX = Math.max(0, -dx);
    const endX = width - Math.max(0, dx);
    const endY = height - dy;
    const offset = dx + dy * width;
    let correlation = 0;
    let energy = 0;
    for (let y = 0; y < endY; y++) {
      for (let x = firstX; x < endX; x++) {
        const i = y * width + x;
        const current = deltas[i];
        const neighbor = deltas[i + offset];
        correlation += 2 * current * neighbor;
        energy += current ** 2 + neighbor ** 2;
      }
    }
    if (energy) coherence = Math.max(coherence, Math.abs(correlation) / energy);
  }
  return coherence;
}

function scoreMotion(blocks, floor) {
  let diff = 0;
  let blockMax = 0;
  let pixels = 0;
  for (const { count, absolute, coherent, fine } of blocks) {
    // Small samples fluctuate more, especially when choosing the maximum among blocks.
    // Signed changes cancel grain, while absolute changes include the grain level itself.
    const variation = 5 / Math.sqrt(count);
    const adjusted = Math.max(0, absolute - floor * (1 + variation), coherent - floor * variation, fine - floor * variation);
    diff += adjusted * count;
    blockMax = Math.max(blockMax, adjusted);
    pixels += count;
  }
  return { diff: diff / pixels, blockMax };
}

/** Computes `diffKept` against whichever frame currently supplies the hold. */
export function compareFrames(frame, kept) {
  const floor = Math.max(frame.visual.noiseFloor ?? frame.noise, kept.visual.noiseFloor ?? kept.noise);
  return scoreMotion(measureBlockChange(frame.visual, kept.visual), floor);
}

function createLumaAnalyzer(width, height) {
  if (![width, height].every((size) => Number.isInteger(size) && size >= 2 && size <= ANALYSIS_SIZE)) {
    throw new RangeError('invalid-analysis-resolution');
  }

  let previous;
  const recent = [];
  return (luma) => {
    const descriptor = describeLuma(luma, width, height);
    if (!previous) {
      descriptor.visual.noiseFloor = 0;
      const frame = { ...descriptor, noise: 0, diffPrev: 0, blockMax: 0, cut: false };
      previous = { ...frame, luma };
      return frame;
    }
    const blocks = measureBlockChange(descriptor.visual, previous.visual);
    const fine = fineGrainResidual({ ...descriptor, luma }, previous, width, height, blocks);
    const coarse = coarseGrainResidual(blocks);
    const independent = 1 - directionalCoherence(descriptor.visual, previous.visual);
    const noise = Math.max(fine, coarse * independent);
    // The averaged 2x2 descriptor already reduces the amplitude of independent pixel grain.
    descriptor.visual.noiseFloor = Math.max(fine / 2, coarse) * independent;
    const { diff, blockMax } = scoreMotion(blocks, Math.max(descriptor.visual.noiseFloor, previous.visual.noiseFloor));
    const baseline = [...recent].sort((a, b) => a - b)[Math.floor(recent.length / 2)] ?? 0;
    const cut = diff >= Math.max(0.18, 3 * baseline);
    if (!cut) {
      recent.push(diff);
      if (recent.length > 7) recent.shift();
    }
    previous = { ...descriptor, noise, luma };
    return { ...descriptor, noise, diffPrev: diff, blockMax, cut };
  };
}

function summarizeFeatures(frames, audio, durationSeconds) {
  let moving = 0;
  let local = 0;
  let detail = 0;
  let noise = 0;
  let videoDuration = 0;
  for (const frame of frames) {
    const span = frame.durationSeconds;
    videoDuration += span;
    if (frame.diffPrev >= 0.025 || frame.blockMax >= 0.075) moving += span;
    local += Math.max(0, frame.blockMax - frame.diffPrev) * span;
    detail += frame.detail * span;
    noise += frame.noise * span;
  }
  let analyzedSpeech = false;
  let speaking = 0;
  let speechEnd = 0;
  for (const { from, to, speech } of audio) {
    if (speech === undefined) continue;
    analyzedSpeech = true;
    if (speech < 0.5) continue;
    speaking += Math.max(0, to - Math.max(from, speechEnd));
    speechEnd = Math.max(to, speechEnd);
  }
  return {
    motionCoverage: moving / videoDuration,
    localizedMotion: local / videoDuration,
    detailDensity: detail / videoDuration,
    speechRatio: analyzedSpeech ? speaking / durationSeconds : null,
    staticRatio: 1 - moving / videoDuration,
    noiseScore: noise / videoDuration,
  };
}

function finishAnalysis(descriptors, { timeBase, audio, originSeconds, originTime, nextVideoPts }) {
  if (!descriptors.length) throw analysisError('sticker-analysis-no-video');
  if (![timeBase?.numerator, timeBase?.denominator].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new TypeError('invalid-analysis-time-base');
  }
  const originPts = descriptors[0].pts;
  if (!Number.isSafeInteger(originPts)) throw analysisError('sticker-analysis-invalid-pts');
  const exactOrigin = originTime ?? (originSeconds === undefined ? { pts: originPts, timeBase } : null);
  originSeconds ??= seconds(exactOrigin.pts, exactOrigin.timeBase);
  const videoTime = exactOrigin
    ? (pts) => relativeSeconds(pts, timeBase, exactOrigin)
    : (pts) => seconds(originPts, timeBase) - originSeconds + seconds(pts - originPts, timeBase);
  const videoOffset = videoTime(originPts);
  if (!Number.isFinite(videoOffset) || videoOffset < 0) throw new TypeError('invalid-analysis-origin');
  const frames = descriptors.map((frame, index) => {
    const { pts, durationTicks = null } = frame;
    const nextPts = descriptors[index + 1]?.pts ?? nextVideoPts;
    // Packet duration is source evidence. A displayed frame holds until the next presentation.
    const presentationTicks = nextPts === undefined ? durationTicks : nextPts - pts;
    if (!Number.isSafeInteger(pts) || (index && pts <= descriptors[index - 1].pts)) {
      throw analysisError('sticker-analysis-invalid-pts');
    }
    if (!(Number.isSafeInteger(presentationTicks) && presentationTicks > 0)) {
      throw analysisError(nextPts === undefined ? 'sticker-analysis-duration-unknown' : 'sticker-analysis-invalid-pts');
    }
    if (durationTicks !== null && !(Number.isSafeInteger(durationTicks) && durationTicks > 0)) {
      throw new RangeError('invalid-analysis-frame-duration');
    }
    return {
      ...frame, index, pts, durationTicks,
      timeSeconds: videoTime(pts),
      durationSeconds: seconds(presentationTicks, timeBase),
    };
  });

  const last = frames.at(-1);
  let durationSeconds = videoTime(nextVideoPts ?? last.pts + last.durationTicks);
  let lastAudioStart = 0;
  for (const { from, to, rms, speech } of audio) {
    if (!Number.isFinite(from) || from < lastAudioStart || !Number.isFinite(to) || to <= from
      || !(Number.isFinite(rms) && rms >= 0 && rms <= 1)
      || (speech !== undefined && !(Number.isFinite(speech) && speech >= 0 && speech <= 1))) {
      throw new RangeError('invalid-analysis-audio-window');
    }
    lastAudioStart = from;
    durationSeconds = Math.max(durationSeconds, to);
  }
  const features = summarizeFeatures(frames, audio, durationSeconds);
  const videoSpan = frames.at(-1).timeSeconds - frames[0].timeSeconds;
  return {
    durationSeconds, timeBase, originSeconds, originTime: exactOrigin, frames, audio,
    sourceFps: videoSpan > 0 ? (frames.length - 1) / videoSpan : null,
    cuts: frames.filter(({ cut }) => cut).map(({ timeSeconds }) => timeSeconds),
    noiseScore: features.noiseScore,
    features,
  };
}

/** Analyzes luminance samples and optional already-aligned audio; no I/O or encoder. */
export function analyzeFrames({ frames, width, height, timeBase, audio = [], originSeconds }) {
  const describe = createLumaAnalyzer(width, height);
  const descriptors = frames.map(({ pts, durationTicks, luma }) => ({
    ...describe(luma), pts, durationTicks,
  }));
  return finishAnalysis(descriptors, { timeBase, audio, originSeconds });
}

function readLines(consume) {
  let pending = '';
  return (chunk) => {
    const lines = (pending + chunk.toString()).split('\n');
    pending = lines.pop();
    if (pending.length > 65536) throw analysisError('sticker-analysis-log-limit');
    for (const line of lines) consume(line.trimEnd());
  };
}

function appendBounded(items, item, limit) {
  if (items.length >= limit) throw analysisError('sticker-analysis-sample-limit');
  items.push(item);
}

async function readAudio(inputArgs, ffmpegPath, processOptions, prefixLimitSeconds) {
  const observed = [];
  const packets = new Map();
  let nextPacket = 0;
  let packetCount = 0;
  let windowCount = 0;
  let sourceSamples = 0;
  let analyzedSamples = 0;
  let pending = Buffer.alloc(0);

  function consumePcm() {
    let offset = 0;
    let packet = packets.get(nextPacket);
    while (packet) {
      const samples = Math.min(packet.windowSamples, packet.samples - packet.consumed);
      const values = samples * packet.channels;
      const end = offset + values * PCM_SAMPLE_BYTES;
      if (end > pending.length) break;
      let squares = 0;
      for (; offset < end; offset += PCM_SAMPLE_BYTES) {
        const value = pending.readFloatLE(offset);
        squares += value * value;
      }
      observed.push({
        pts: packet.pts + packet.consumed,
        rate: packet.rate,
        samples,
        rms: Math.min(1, Math.sqrt(squares / values)),
      });
      packet.consumed += samples;
      if (packet.consumed === packet.samples) {
        packets.delete(nextPacket++);
        packet = packets.get(nextPacket);
      }
    }
    pending = pending.subarray(offset);
  }

  const onStderr = readLines((line) => {
    const source = line.startsWith('[ashowinfo@sticker_source ');
    if (!source && !line.startsWith('[Parsed_ashowinfo_')) return;
    const record = line.match(/\]\s+n:(\d+)\s+pts:(\S+).*\bfmt:flt\s+channels:(\d+).*\brate:(\d+)\s+nb_samples:(\d+)/u);
    if (!record) return;
    const [, index, pts, channels, rate, samples] = record.map(Number);
    if (source) {
      sourceSamples += samples;
      return;
    }
    const windowSamples = Math.floor(rate / AUDIO_WINDOWS_PER_SECOND);
    const bytes = channels * samples * PCM_SAMPLE_BYTES;
    if (!Number.isSafeInteger(pts) || !Number.isSafeInteger(pts + samples)
      || index !== packetCount || !(samples > 0 && channels > 0 && windowSamples > 0)
      || !Number.isSafeInteger(bytes)) throw analysisError('sticker-analysis-audio-timing');
    windowCount += Math.ceil(samples / windowSamples);
    if (windowCount > MAX_AUDIO_WINDOWS) throw analysisError('sticker-analysis-sample-limit');
    analyzedSamples += samples;
    // Restart each window at a decoded packet's own PTS. No window crosses a timestamp gap.
    packets.set(packetCount++, { pts, channels, rate, samples, windowSamples, consumed: 0 });
    consumePcm();
  });
  function onStdout(chunk) {
    if (pending.length + chunk.length > MAX_PENDING_PCM_BYTES) throw analysisError('sticker-analysis-audio-buffer-limit');
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    consumePcm();
  }

  const filters = ['aformat=sample_fmts=flt', 'asettb=1/sr'];
  // Inspect each stream before its filter trims the prefix, so early EOF is distinguishable from a cut.
  if (prefixLimitSeconds !== undefined) filters.push('ashowinfo@sticker_source', `atrim=duration=${prefixLimitSeconds}`);
  filters.push('ashowinfo');
  const result = await runAnalysisProcess(ffmpegPath, [
    ...inputArgs, '-map', '0:a:0', '-vn', '-sn', '-dn',
    '-af', filters.join(','),
    '-c:a', 'pcm_f32le', '-f', 'f32le', 'pipe:1',
  ], { ...processOptions, onStderr, onStdout });
  const noAudio = /^Stream map '(?:0:a:0)?' matches no streams\./mu.test(result.stderr);
  if (result.code !== 0 && !noAudio) throw analysisError('sticker-analysis-audio-failed');
  if (pending.length || packets.size || (prefixLimitSeconds !== undefined && sourceSamples < analyzedSamples)) {
    throw analysisError('sticker-analysis-audio-timing');
  }
  return { samples: observed, truncated: sourceSamples > analyzedSamples };
}

async function readVideo(inputArgs, ffmpegPath, processOptions, prefixLimitSeconds, detect = true) {
  const borders = createBorderDetector();
  const timing = [];
  const descriptors = [];
  const describe = createLumaAnalyzer(ANALYSIS_SIZE, ANALYSIS_SIZE);
  let timeBase;
  const bytesPerFrame = ANALYSIS_SIZE ** 2;
  let frame = Buffer.allocUnsafe(bytesPerFrame);
  let bytesRead = 0;
  function readPixels(chunk) {
    for (let offset = 0; offset < chunk.length;) {
      const copied = chunk.copy(frame, bytesRead, offset, offset + bytesPerFrame - bytesRead);
      bytesRead += copied;
      offset += copied;
      if (bytesRead !== bytesPerFrame) continue;
      appendBounded(descriptors, describe(frame), MAX_FRAMES);
      frame = Buffer.allocUnsafe(bytesPerFrame);
      bytesRead = 0;
    }
  }

  const onStderr = readLines((line) => {
    borders.read(line);
    if (!line.startsWith('[Parsed_showinfo_')) return;
    const config = line.match(/config in time_base:\s*(\d+)\/(\d+)/u);
    if (config) {
      const [, numerator, denominator] = config.map(Number);
      if (timeBase && (timeBase.numerator !== numerator || timeBase.denominator !== denominator)) {
        throw analysisError('sticker-analysis-time-base-changed');
      }
      timeBase = { numerator, denominator };
      return;
    }
    const record = line.match(/\]\s+n:\s*\d+\s+pts:\s*(\S+)/u);
    if (!record) return;
    const pts = Number(record[1]);
    if (!Number.isSafeInteger(pts)) throw analysisError('sticker-analysis-invalid-pts');
    const duration = Number(line.match(/\bduration:\s*(\d+)/u)?.[1]);
    appendBounded(timing, { pts, durationTicks: duration > 0 ? duration : null },
      prefixLimitSeconds === undefined ? MAX_FRAMES : MAX_FRAMES + 1);
  });

  const prefix = prefixLimitSeconds === undefined ? '' : `trim=duration=${prefixLimitSeconds},`;
  const result = await runAnalysisProcess(ffmpegPath, [
    ...inputArgs, '-map', '0:v:0', '-an',
    '-vf', `showinfo=checksum=0,${prefix}${detect ? BORDER_FILTER + ',' : ''}scale=${ANALYSIS_SIZE}:${ANALYSIS_SIZE}:force_original_aspect_ratio=decrease:flags=area,pad=${ANALYSIS_SIZE}:${ANALYSIS_SIZE}:(ow-iw)/2:(oh-ih)/2,format=gray`,
    '-c:v', 'rawvideo', '-threads:v', '1', '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1',
  ], { ...processOptions, onStderr, onStdout: readPixels });
  if (result.code !== 0 && detect && result.stderr.includes('cropdetect')) {
    return readVideo(inputArgs, ffmpegPath, processOptions, prefixLimitSeconds, false);
  }
  if (result.code !== 0) throw analysisError('sticker-analysis-video-failed');
  if (!descriptors.length || !timeBase) throw analysisError('sticker-analysis-no-video');
  const nextVideoPts = timing[descriptors.length]?.pts;
  const frameBeyondPrefix = nextVideoPts !== undefined && prefixLimitSeconds !== undefined
    && seconds(nextVideoPts - timing[0].pts, timeBase) >= prefixLimitSeconds - 1e-6;
  if (bytesRead || timing.length < descriptors.length || (nextVideoPts !== undefined && !frameBeyondPrefix)) {
    throw analysisError('sticker-analysis-frame-mismatch');
  }
  return {
    descriptors: descriptors.map((frame, index) => ({ ...frame, ...timing[index] })),
    crop: borders.result(),
    timeBase,
    // The first frame beyond trim still proves the end of the preceding frame's presentation.
    nextVideoPts,
  };
}

function probePath(ffmpegPath) {
  const parsed = path.parse(ffmpegPath);
  const program = `ffprobe${parsed.ext.toLowerCase() === '.exe' ? '.exe' : ''}`;
  return parsed.dir ? path.join(parsed.dir, program) : program;
}

async function readLastDuration(inputPath, demuxArgs, ffprobePath, lastPts, processOptions, probeEndSeconds) {
  let durationTicks = null;
  const onStdout = readLines((line) => {
    const pts = Number(line.match(/\bbest_effort_timestamp=(-?\d+)/u)?.[1]);
    const duration = Number(line.match(/\b(?:pkt_)?duration=(\d+)/u)?.[1]);
    if (pts === lastPts && duration > 0) durationTicks = duration;
  });
  try {
    const result = await runAnalysisProcess(ffprobePath, [
      '-v', 'error', ...demuxArgs,
      ...(probeEndSeconds === undefined ? [] : ['-read_intervals', `%${probeEndSeconds}`]),
      '-select_streams', 'v:0', '-show_frames', '-show_entries', 'frame=best_effort_timestamp,pkt_duration,duration',
      '-of', 'compact=p=0:nk=0', '-i', inputPath,
    ], { ...processOptions, onStdout });
    return result.code === 0 ? durationTicks : null;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

/** Decode a local media file under one absolute wall-clock deadline. */
export async function analyzeVideo(inputPath, {
  ffmpegPath = 'ffmpeg', ffprobePath = probePath(ffmpegPath), inputFormat, prefixLimitSeconds,
  deadline = Date.now() + STICKER_LIMITS.searchBudgetMs, signal,
} = {}) {
  if (typeof inputPath !== 'string' || inputPath.length === 0) throw new TypeError('invalid-analysis-input');
  if (!Number.isFinite(deadline)) throw new TypeError('invalid-analysis-deadline');
  if (prefixLimitSeconds !== undefined && !(Number.isFinite(prefixLimitSeconds) && prefixLimitSeconds > 0)) {
    throw new TypeError('invalid-analysis-prefix');
  }
  assertAnalysisActive(deadline, signal);
  const input = path.resolve(inputPath);
  const demuxArgs = stickerInputArgs(inputFormat);
  if (!(await stat(input)).isFile()) throw new TypeError('invalid-analysis-input');
  const processOptions = { deadline, signal };
  const inputArgs = ['-hide_banner', '-nostdin', '-nostats', '-loglevel', 'info', '-copyts',
    ...demuxArgs, '-i', input];
  // FFmpeg may interleave partial showinfo/ashowinfo lines when both filters share stderr.
  const { descriptors, timeBase, nextVideoPts, crop } = await readVideo(inputArgs, ffmpegPath, processOptions, prefixLimitSeconds);
  const lastFrame = descriptors.at(-1);
  if (nextVideoPts === undefined && !lastFrame.durationTicks) {
    // Leave room for packet reordering at the already observed last frame without walking later streams.
    const probeEnd = prefixLimitSeconds === undefined ? undefined : seconds(lastFrame.pts, timeBase) + 1;
    lastFrame.durationTicks = await readLastDuration(input, demuxArgs, ffprobePath, lastFrame.pts, processOptions, probeEnd);
    if (!lastFrame.durationTicks) throw analysisError('sticker-analysis-duration-unknown');
  }
  const { samples: audioSamples, truncated: audioTruncated } = await readAudio(inputArgs, ffmpegPath, processOptions, prefixLimitSeconds);
  const videoOrigin = { pts: descriptors[0].pts, timeBase };
  const firstSample = audioSamples[0];
  const audioOrigin = firstSample && { pts: firstSample.pts, timeBase: { numerator: 1, denominator: firstSample.rate } };
  const originTime = audioOrigin && relativeSeconds(videoOrigin.pts, timeBase, audioOrigin) > 0
    ? audioOrigin : videoOrigin;
  const audio = audioSamples.map(({ pts, rate: sampleRate, samples: sampleCount, rms }) => {
    const sampleClock = { numerator: 1, denominator: sampleRate };
    return {
      pts, sampleRate, sampleCount, rms,
      from: relativeSeconds(pts, sampleClock, originTime),
      to: relativeSeconds(pts + sampleCount, sampleClock, originTime),
    };
  });
  const analysis = finishAnalysis(descriptors, { timeBase, audio, originTime, nextVideoPts });
  if (crop) analysis.crop = crop;
  assertAnalysisActive(deadline, signal);
  if (nextVideoPts !== undefined || audioTruncated) return { ...analysis, prefixTruncated: true };
  return analysis;
}
