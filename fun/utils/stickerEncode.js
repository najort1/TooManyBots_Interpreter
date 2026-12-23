import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { cropFilters } from './stickerCrop.js';
import { inspectAnimatedWebp } from './stickerCost.js';
import { assertAnalysisActive, runAnalysisProcess } from './stickerAnalysisProcess.js';
import { stickerInputArgs } from './stickerInput.js';
import { STICKER_FORMAT, STICKER_LIMITS } from './stickerLimits.js';
import { parseMaxVolumeDb, SILENT_AUDIO_MAX_DB } from './videoAudioTrack.js';

const OGG_UNSET_GRANULE = 0xffffffffffffffffn;

function encodingError(code) {
  return Object.assign(new Error(code), { code });
}

function absoluteWindow(analysis, { window }, ticksPerSecond) {
  const origin = analysis?.originSeconds;
  const fromTick = Math.round(window?.from * ticksPerSecond);
  const toTick = Math.round(window?.to * ticksPerSecond);
  if (!Number.isFinite(origin) || !(window?.from >= 0) || !Number.isSafeInteger(fromTick) || !Number.isSafeInteger(toTick)
    || fromTick < 0 || toTick <= fromTick) throw encodingError('sticker-encode-window');
  return { origin, fromTick, toTick, ticksPerSecond };
}

function sourceArgs({ inputPath, inputFormat }, loglevel = 'error') {
  return ['-hide_banner', '-nostdin', '-nostats', '-loglevel', loglevel, '-copyts',
    ...stickerInputArgs(inputFormat), '-i', path.resolve(inputPath)];
}

async function run(context, args, onStderr) {
  const { deadline, signal, ffmpegPath = 'ffmpeg', runFfmpegImpl = runAnalysisProcess } = context;
  assertAnalysisActive(deadline, signal);
  const result = await runFfmpegImpl(ffmpegPath, args, { deadline, signal, onStderr });
  assertAnalysisActive(deadline, signal);
  return result;
}

async function withOutput(context, extension, encode) {
  const filename = path.resolve(context.workDir, `${randomUUID()}.${extension}`);
  try {
    return await encode(filename);
  } finally {
    await rm(filename, { force: true });
  }
}

function videoWindowHolds(analysis, window, { explicit, syncToleranceSeconds }) {
  const first = analysis.frames?.[0];
  const last = analysis.frames?.at(-1);
  const halfTick = 0.5 / window.ticksPerSecond;
  const start = window.fromTick / window.ticksPerSecond;
  const end = window.toTick / window.ticksPerSecond;
  const uncoveredLead = first?.timeSeconds - start;
  const uncoveredTail = end - (last?.timeSeconds + last?.durationSeconds);
  const tolerance = Math.max(halfTick, syncToleranceSeconds + Number.EPSILON);
  // A source container can start video shortly after audio (MPEG-TS muxing offset
  // or an MP4 written without an edit list). With start_time=0, the fps filter
  // displays the first frame through that gap without moving either track.
  const leadLimit = explicit ? halfTick : tolerance;
  const tailLimit = explicit ? halfTick : tolerance;
  if (!Number.isFinite(uncoveredLead) || !Number.isFinite(uncoveredTail)
    || uncoveredLead > leadLimit || uncoveredTail > tailLimit) {
    throw encodingError('sticker-encode-video-coverage');
  }
  return {
    heldLeadSeconds: uncoveredLead > halfTick ? uncoveredLead : 0,
    heldTailSeconds: uncoveredTail > halfTick ? uncoveredTail : 0,
  };
}

function validVideoSettings(plan, limits) {
  const within = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
  return plan.framePlan?.mode === 'cbr' && within(plan.framePlan.fps, 1, limits.fps.max)
    && within(plan.size, limits.size.min, STICKER_FORMAT.canvasSize)
    && within(plan.quality, limits.quality.min, limits.quality.max) && within(plan.effort, 0, 6);
}

function scaleForFraming(size, flags) {
  // Fit the display aspect ratio into a square with even dimensions for 4:2:0.
  const dimension = (ratio) => `min(${size},max(2,2*round(${size}*(${ratio})/2)))`;
  return `scale=w='${dimension('dar')}':h='${dimension('1/dar')}':flags=${flags}`;
}

function fitAnimationEnd(buffer, fps, slots, durationMs) {
  const metadata = inspectAnimatedWebp(buffer);
  if (!metadata || metadata.intervalsMs.length !== Math.max(2, slots)) {
    throw encodingError('sticker-encode-webp-timing');
  }

  let lastStart = 0;
  for (let slot = 1; slot < slots; slot += 1) {
    lastStart += metadata.intervalsMs[slot - 1];
    // The WebP muxer may choose either tick surrounding a fractional grid point.
    if (Math.abs(lastStart * fps - slot * STICKER_FORMAT.webpTicksPerSecond) >= fps) {
      throw encodingError('sticker-encode-webp-timing');
    }
  }
  const lastDuration = durationMs - lastStart;
  if (lastDuration <= 0 || lastDuration > 0xffffff) throw encodingError('sticker-encode-webp-timing');

  const { frameOffsets } = metadata;
  // The WebP muxer needs two packets to emit ANIM. A one-slot recipe discards
  // the second packet, leaving the original first frame and one exact hold.
  const output = slots === 1 ? buffer.subarray(0, frameOffsets[1]) : buffer;
  output.writeUInt32LE(output.length - 8, 4);
  output.writeUIntLE(lastDuration, frameOffsets[slots - 1] + 20, 3);
  return output;
}

async function encodeWebp(context, plan, verifyDecode) {
  const { analysis, limits = STICKER_LIMITS } = context;
  if (!validVideoSettings(plan, limits)) throw encodingError('sticker-encode-settings');
  const timing = absoluteWindow(analysis, plan, STICKER_FORMAT.webpTicksPerSecond);
  const holds = videoWindowHolds(analysis, timing, {
    explicit: plan.explicitWindow != null, syncToleranceSeconds: limits.syncToleranceSeconds,
  });
  const { ticksPerSecond, origin, fromTick, toTick } = timing;
  const { fps } = plan.framePlan;
  const durationMs = toTick - fromTick;
  // Count grid points whose rounded millisecond PTS precedes the requested end.
  const slots = Math.ceil(((2 * durationMs - 1) * fps) / (2 * ticksPerSecond));
  const tailSlots = Math.max(slots === 1 ? 1 : 0, Math.ceil(holds.heldTailSeconds * fps));
  const absoluteStart = origin + fromTick / ticksPerSecond;
  const { canvasSize } = STICKER_FORMAT;
  const detailSize = Math.max(2, plan.size - plan.size % 2);
  const filters = [
    'settb=AVTB',
    `setpts=PTS-(${absoluteStart})/TB`,
    `fps=fps=${fps}:start_time=0:round=up:eof_action=pass`,
    ...(tailSlots > 0 ? [`tpad=stop_mode=clone:stop=${tailSlots}`] : []),
    'format=yuva420p',
    ...cropFilters(analysis.crop),
    // A known input SAR lets scale retain the source DAR through intermediate rounding.
    "setsar=sar='if(gt(sar,0),sar,1)':max=2147483647",
    scaleForFraming(detailSize, 'lanczos'),
    ...(detailSize === canvasSize ? [] : [scaleForFraming(canvasSize, 'bilinear')]),
    `pad=${canvasSize}:${canvasSize}:-1:-1:color=black@0`,
    'setsar=1',
  ];

  return withOutput(context, 'webp', async (filename) => {
    const encoded = await run(context, [...sourceArgs(context), '-map', '0:v:0', '-an', '-sn', '-dn',
      '-vf', filters.join(','), '-frames:v', String(Math.max(2, slots)), '-fps_mode', 'passthrough',
      '-c:v', 'libwebp', '-quality', String(plan.quality), '-compression_level', String(plan.effort),
      '-preset', plan.preset ?? 'none', '-loop', '0', '-f', 'webp', filename]);
    if (encoded.code !== 0) throw encodingError('sticker-encode-webp-failed');
    const webp = fitAnimationEnd(await readFile(filename), fps, slots, durationMs);
    const { frameSizes, intervalsMs, durationSeconds } = inspectAnimatedWebp(webp);
    let decodable = false;
    if (verifyDecode) {
      // FFmpeg can select webp_pipe for an animation and reject valid ANMF frames.
      const { default: sharp } = await import('sharp');
      decodable = await sharp(webp, { pages: 1, failOn: 'error' }).raw().toBuffer()
        .then(() => true, () => false);
      assertAnalysisActive(context.deadline, context.signal);
    }
    return {
      webp, frameSizes,
      video: {
        bytes: webp.length, intervalsMs, durationSeconds, decodable, ...holds,
        window: { from: fromTick / ticksPerSecond, to: (fromTick + Math.round(durationSeconds * ticksPerSecond)) / ticksPerSecond },
      },
    };
  });
}

export async function encodeProbe(context, plan) {
  const { frameSizes, video } = await encodeWebp(context, plan, false);
  return { bytes: video.bytes, frameSizes };
}

export async function encodeFinal(context, plan) {
  return encodeWebp(context, plan, true);
}

/** Measured playback duration of one complete Ogg Opus stream, after pre-skip. */
export function measureStickerOpusDuration(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  let offset = 0;
  let serial;
  let preSkip;
  while (offset + 27 <= buffer.length) {
    if (buffer.toString('ascii', offset, offset + 4) !== 'OggS' || buffer[offset + 4] !== 0) return null;
    const flags = buffer[offset + 5];
    const stream = buffer.readUInt32LE(offset + 14);
    const segmentEnd = offset + 27 + buffer[offset + 26];
    if (segmentEnd > buffer.length) return null;
    const lacing = buffer.subarray(offset + 27, segmentEnd);
    const end = segmentEnd + lacing.reduce((total, bytes) => total + bytes, 0);
    if (end > buffer.length) return null;
    if (offset === 0) {
      if ((flags & 3) !== 2 || (lacing[0] ?? 0) < 19
        || buffer.toString('ascii', segmentEnd, segmentEnd + 8) !== 'OpusHead') return null;
      preSkip = buffer.readUInt16LE(segmentEnd + 10);
      serial = stream;
    } else if (stream !== serial || (flags & 2) !== 0) {
      return null;
    }
    if ((flags & 4) !== 0) {
      const granule = buffer.readBigUInt64LE(offset + 6);
      if (end !== buffer.length || granule === OGG_UNSET_GRANULE || granule <= BigInt(preSkip)) return null;
      const samples = Number(granule - BigInt(preSkip));
      return Number.isSafeInteger(samples) ? samples / STICKER_FORMAT.opusTicksPerSecond : null;
    }
    offset = end;
  }
  return null;
}

function observeAudioTiming(prefix, absoluteStart, maxLeadSamples, { maxStep = 0, maxTotal = 0, jitterSamples = 0 } = {}) {
  let pending = '';
  let first;
  let last;
  let discontinuity = 0;
  let jitter = 0;
  function onStderr(chunk) {
    const lines = (pending + chunk.toString()).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith(prefix)) continue;
      const record = line.match(/\bpts:\s*(-?\d+)\s+pts_time:.*\bnb_samples:\s*(\d+)/u);
      if (!record) throw encodingError('sticker-encode-audio-timing');
      const [, start, samples] = record.map(Number);
      if (first !== undefined) {
        // Millisecond timestamps round adjacent AAC packets in opposite directions.
        // Let those errors cancel within one tick, but count larger gaps in full.
        const step = start - last;
        if (Math.abs(step) <= jitterSamples && Math.abs(jitter + step) <= jitterSamples) {
          jitter += step;
        } else {
          discontinuity += Math.abs(jitter) + Math.abs(step);
          jitter = 0;
        }
      }
      const followsSourceClock = first === undefined
        ? start >= absoluteStart && start - absoluteStart <= maxLeadSamples
        : Math.abs(start - last) <= maxStep && discontinuity + Math.abs(jitter) <= maxTotal;
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(start + samples)
        || samples <= 0 || !followsSourceClock) {
        throw encodingError('sticker-encode-audio-coverage');
      }
      first ??= start;
      last = start + samples;
    }
  }
  return { onStderr, coverage: () => ({ first, last }) };
}

export async function encodeAudio(context, plan) {
  const { analysis, limits = STICKER_LIMITS } = context;
  const { ticksPerSecond, origin, fromTick, toTick } = absoluteWindow(analysis, plan, STICKER_FORMAT.opusTicksPerSecond);
  if (!analysis.audio?.length) throw encodingError('sticker-encode-no-audio');
  const originTick = Math.round(origin * ticksPerSecond);
  const absoluteStart = originTick + fromTick;
  const absoluteEnd = originTick + toTick;
  if (!Number.isSafeInteger(absoluteStart) || !Number.isSafeInteger(absoluteEnd)) {
    throw encodingError('sticker-encode-window');
  }
  const explicit = plan.explicitWindow != null;
  const toleranceSamples = Math.floor(limits.syncToleranceSeconds * ticksPerSecond);
  const expectedLeadSamples = Math.round(analysis.audio[0].from * ticksPerSecond) - fromTick;
  const padLead = !explicit && plan.window.from === 0
    && expectedLeadSamples > 0 && expectedLeadSamples <= toleranceSamples;
  const maxLeadSamples = padLead ? toleranceSamples : 0;
  // Source timestamps may carry small priming/edit-list artifacts (Opus/AAC in MP4,
  // fragmented files). Verify they stay within sync tolerance, then let aresample
  // fill short gaps or drop short overlaps so the encoded track stays continuous.
  const sourceTiming = observeAudioTiming('[ashowinfo@sticker_source ', absoluteStart, maxLeadSamples,
    { maxStep: toleranceSamples, maxTotal: toleranceSamples, jitterSamples: Math.ceil(ticksPerSecond / 1000) });
  const outputTiming = observeAudioTiming('[ashowinfo@sticker_output ', absoluteStart, maxLeadSamples);
  const onStderr = (chunk) => {
    sourceTiming.onStderr(chunk);
    outputTiming.onStderr(chunk);
  };
  const filters = [`aresample=${ticksPerSecond}`, `asettb=1/${ticksPerSecond}`,
    `atrim=start_pts=${absoluteStart}:end_pts=${absoluteEnd}`, 'ashowinfo@sticker_source',
    `aresample=${ticksPerSecond}:async=1:min_hard_comp=0`, `asettb=1/${ticksPerSecond}`,
    'aformat=channel_layouts=mono', 'ashowinfo@sticker_output', `asetpts=PTS-(${absoluteStart})`];
  if (padLead) filters.push(`aresample=${ticksPerSecond}:first_pts=0`, `atrim=end_sample=${toTick - fromTick}`);
  filters.push('volumedetect');

  return withOutput(context, 'ogg', async (filename) => {
    const encoded = await run(context, [...sourceArgs(context, 'info'), '-map', '0:a:0', '-vn', '-sn', '-dn',
      '-af', filters.join(','), '-ac', '1', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg', filename], onStderr);
    if (encoded.code !== 0) throw encodingError('sticker-encode-audio-failed');
    const ogg = await readFile(filename);
    const durationSeconds = measureStickerOpusDuration(ogg);
    const { first, last } = outputTiming.coverage();
    if (durationSeconds === null || last > absoluteEnd || (explicit && last !== absoluteEnd)
      || Math.round(durationSeconds * ticksPerSecond) !== last - absoluteStart) {
      throw encodingError('sticker-encode-audio-coverage');
    }
    const peakLine = [...encoded.stderr.matchAll(/^\[Parsed_volumedetect_\d+ @ [^\]\r\n]+\]\s+max_volume:.*$/gmu)].at(-1)?.[0];
    const maxVolumeDb = parseMaxVolumeDb(peakLine);
    if (maxVolumeDb === null) throw encodingError('sticker-encode-audio-volume');
    if (maxVolumeDb <= SILENT_AUDIO_MAX_DB) throw encodingError('sticker-encode-audio-silent');
    const leadSamples = first - absoluteStart;
    return { ogg, audio: { bytes: ogg.length, durationSeconds,
      ...(leadSamples > 0 ? { paddedLeadSeconds: leadSamples / ticksPerSecond } : {}),
      window: { from: (first - originTick) / ticksPerSecond, to: (last - originTick) / ticksPerSecond } } };
  });
}
