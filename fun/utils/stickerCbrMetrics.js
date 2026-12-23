import { getLogBuffer } from '../dashboard/logBuffer.js';
import { STICKER_PLAN_ERRORS } from './stickerLimits.js';

const DOMAIN = 'adaptive-cbr';
const ROUTES = new Set(['figaudio', 'tiktok', 'instagram', 'x', 'youtube']);
const STOP_REASONS = new Set([
  'selected', 'exhausted', 'deadline', 'analysis-failed', 'audio-invalid', 'search-failed',
]);
const DELIVERY_STATUSES = new Set(['sent', 'skipped', 'failed']);
const ISSUE_CODES = new Set([
  ...Object.values(STICKER_PLAN_ERRORS),
  'ffmpeg-not-found',
  'sticker-analysis-aborted',
  'sticker-analysis-audio-buffer-limit',
  'sticker-analysis-audio-failed',
  'sticker-analysis-audio-timing',
  'sticker-analysis-deadline',
  'sticker-analysis-duration-unknown',
  'sticker-analysis-frame-mismatch',
  'sticker-analysis-invalid-pts',
  'sticker-analysis-log-limit',
  'sticker-analysis-no-video',
  'sticker-analysis-prefix-coverage',
  'sticker-analysis-sample-limit',
  'sticker-analysis-time-base-changed',
  'sticker-analysis-video-failed',
  'sticker-encode-audio-coverage',
  'sticker-encode-audio-failed',
  'sticker-encode-audio-silent',
  'sticker-encode-audio-timing',
  'sticker-encode-audio-volume',
  'sticker-encode-failed',
  'sticker-encode-no-audio',
  'sticker-encode-video-coverage',
  'sticker-encode-webp-failed',
  'sticker-encode-webp-timing',
  'sticker-probe-failed',
  'sticker-search-cleanup-failed',
  'sticker-search-failed',
]);

/** Record only bounded, technical metrics. An unavailable dashboard must not affect delivery. */
export function recordStickerCbrPreparation(route, result, elapsedMs) {
  if (!ROUTES.has(route)) return;
  try {
    const { best, window, stopReason, attempts, sourceTruncated } = result ?? {};
    const status = best ? 'prepared' : 'failed';
    const details = {
      phase: 'prepare', route, status, stopReason: STOP_REASONS.has(stopReason) ? stopReason : 'unknown',
    };
    const videoSeconds = best?.video?.durationSeconds;
    const audioSeconds = best?.audio?.durationSeconds;
    const paddedLeadSeconds = best?.audio?.paddedLeadSeconds;
    const hasMeasuredDurations = Number.isFinite(videoSeconds) && Number.isFinite(audioSeconds);
    const metrics = {
      elapsedMs,
      windowMs: Number.isFinite(window?.to) && Number.isFinite(window?.from) ? (window.to - window.from) * 1_000 : undefined,
      videoMs: Number.isFinite(videoSeconds) ? videoSeconds * 1_000 : undefined,
      audioMs: Number.isFinite(audioSeconds) ? audioSeconds * 1_000 : undefined,
      avDurationDeltaMs: hasMeasuredDurations ? Math.abs(videoSeconds - audioSeconds) * 1_000 : undefined,
      paddedLeadMs: Number.isFinite(paddedLeadSeconds) ? paddedLeadSeconds * 1_000 : undefined,
      size: best?.plan?.size,
      fps: best?.plan?.framePlan?.fps,
      quality: best?.plan?.quality,
      webpBytes: best?.webp?.length,
      audioBytes: best?.ogg?.length,
    };
    for (const [key, value] of Object.entries(metrics)) {
      if (Number.isFinite(value) && value >= 0 && Number.isSafeInteger(Math.round(value))) {
        details[key] = Math.round(value);
      }
    }
    if (sourceTruncated === true) details.sourceTruncated = true;
    if (Array.isArray(attempts)) {
      details.attemptCount = attempts.length;
      const issues = new Set();
      for (const attempt of attempts) {
        if (!Array.isArray(attempt?.errors)) continue;
        for (const code of attempt.errors) {
          if (ISSUE_CODES.has(code)) issues.add(code);
        }
      }
      details.issues = [...issues];
    }
    getLogBuffer().add({ domain: DOMAIN, level: best ? 'info' : 'warn', message: 'Preparação da figurinha CBR', details });
  } catch {
    // Metrics are best effort.
  }
}

export function recordStickerCbrDelivery(route, status) {
  if (!ROUTES.has(route) || !DELIVERY_STATUSES.has(status)) return;
  try {
    getLogBuffer().add({
      domain: DOMAIN,
      level: status === 'sent' ? 'info' : 'warn',
      message: 'Envio da figurinha CBR',
      details: { phase: 'delivery', route, status },
    });
  } catch {
    // Metrics are best effort.
  }
}
