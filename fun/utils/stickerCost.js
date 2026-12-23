import { STICKER_FORMAT } from './stickerLimits.js';

// The bench measurements near q20 suggest roughly 2% of the probe size per quality point.
const PROBE_GROWTH_PER_QUALITY = 0.02;
const CALIBRATION_SAMPLE_LIMIT = 24;

function readChunk(buffer, offset, end) {
  if (offset + 8 > end) return null;
  const size = buffer.readUInt32LE(offset + 4);
  const data = offset + 8;
  const next = data + size + (size & 1);
  if (next > end || ((size & 1) && buffer[next - 1] !== 0)) return null;
  return { tag: buffer.toString('latin1', offset, offset + 4), size, data, next };
}

function hasFrameBitstream(buffer, offset, end) {
  let alpha = false;
  let image = false;
  while (offset < end) {
    const chunk = readChunk(buffer, offset, end);
    if (!chunk) return false;

    if (chunk.tag === 'ALPH') {
      if (alpha || image || !chunk.size) return false;
      alpha = true;
    } else if (chunk.tag === 'VP8 ' || chunk.tag === 'VP8L') {
      if (image || !chunk.size || (alpha && chunk.tag === 'VP8L')) return false;
      image = true;
    }
    offset = chunk.next;
  }
  return image;
}

/** Read container measurements. The compressed frame data still needs a decoder. */
export function inspectAnimatedWebp(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12
    || buffer.toString('latin1', 0, 4) !== 'RIFF' || buffer.toString('latin1', 8, 12) !== 'WEBP'
    || buffer.readUInt32LE(4) + 8 !== buffer.length) return null;

  const extended = readChunk(buffer, 12, buffer.length);
  if (extended?.tag !== 'VP8X' || extended.size !== 10 || !(buffer[extended.data] & 0x02)) return null;

  const frameSizes = [];
  const frameOffsets = [];
  const intervalsMs = [];
  let durationMs = 0;
  let animation = false;
  let offset = extended.next;

  while (offset < buffer.length) {
    const chunk = readChunk(buffer, offset, buffer.length);
    if (!chunk) return null;

    if (chunk.tag === 'ANIM') {
      if (animation || chunk.size !== 6) return null;
      animation = true;
    } else if (chunk.tag === 'ANMF') {
      const frameEnd = chunk.data + chunk.size;
      if (!animation || chunk.size < 16 || !hasFrameBitstream(buffer, chunk.data + 16, frameEnd)) return null;
      const duration = buffer.readUIntLE(chunk.data + 12, 3);
      if (duration === 0) return null;
      durationMs += duration;
      frameSizes.push(chunk.next - offset);
      frameOffsets.push(offset);
      intervalsMs.push(duration);
    } else if (chunk.tag === 'VP8X' || chunk.tag === 'VP8 ' || chunk.tag === 'VP8L' || chunk.tag === 'ALPH') {
      return null;
    }
    offset = chunk.next;
  }

  if (frameSizes.length === 0) return null;
  return { frameSizes, frameOffsets, intervalsMs, durationSeconds: durationMs / STICKER_FORMAT.webpTicksPerSecond };
}

/** Measured bytes per ANMF, including the chunk header and its RIFF padding. */
export function readFrameSizes(buffer) {
  return inspectAnimatedWebp(buffer)?.frameSizes ?? null;
}

function isEncodingQuality(quality) {
  return Number.isFinite(quality) && quality >= 0 && quality <= 100;
}

function validateSample(sample) {
  if (!Number.isInteger(sample?.quality) || !isEncodingQuality(sample.quality)
    || !Number.isSafeInteger(sample.bytes) || sample.bytes < 1) {
    throw new RangeError('invalid-sticker-cost-sample');
  }
}

/** Fit bytes = intercept + slope × quality for samples from one encoding profile. */
export function fitCostCurve(samples) {
  if (!Array.isArray(samples) || samples.length === 0) throw new RangeError('empty-sticker-cost-samples');

  let meanQuality = 0;
  let meanBytes = 0;
  for (const sample of samples) {
    validateSample(sample);
    meanQuality += sample.quality / samples.length;
    meanBytes += sample.bytes / samples.length;
  }

  // Repeats at one quality improve the anchor without giving any evidence of a slope.
  let slope = meanBytes * PROBE_GROWTH_PER_QUALITY;
  if (samples.some(({ quality }) => quality !== samples[0].quality)) {
    let covariance = 0;
    let qualityVariance = 0;
    for (const { quality, bytes } of samples) {
      const delta = quality - meanQuality;
      covariance += delta * (bytes - meanBytes);
      qualityVariance += delta ** 2;
    }
    slope = Math.max(0, covariance / qualityVariance);
  }

  return { intercept: meanBytes - slope * meanQuality, slope };
}

export function predictBytes(curve, quality) {
  if (!Number.isFinite(curve?.intercept) || !Number.isFinite(curve.slope) || curve.slope < 0
    || !isEncodingQuality(quality)) throw new RangeError('invalid-sticker-cost-prediction');

  const estimated = Math.round(curve.intercept + curve.slope * quality);
  return Math.min(Number.MAX_SAFE_INTEGER, Math.max(1, estimated));
}

/** Add a measured point, preserving the order and multiplicity of recent observations. */
export function updateCalibration(samples, sample) {
  if (!Array.isArray(samples)) throw new TypeError('invalid-sticker-cost-calibration');
  const retained = samples.slice(-(CALIBRATION_SAMPLE_LIMIT - 1));
  retained.push(sample);
  return retained.map((point) => {
    validateSample(point);
    return { ...point };
  });
}
