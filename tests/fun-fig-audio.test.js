/**
 * /figaudio — figurinha com áudio (vídeo → figurinha com o som do vídeo).
 *
 * Camadas cobertas:
 * 1. parsing/registro do comando;
 * 2. extração da trilha de áudio do vídeo (ffmpeg real, quando disponível);
 * 3. montagem do proto (campos 1074 / 210) com o WAProto real do Baileys;
 * 4. handler + sender (relayMessage) com socket falso, sem rede.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { proto } from 'baileys';
import sharp from 'sharp';

import { parseFunCommand } from '../fun/index.js';
import { createSocialMediaService } from '../fun/services/socialMediaService.js';
import { measureWebpAnimationDuration } from '../fun/utils/stickerConvert.js';
import { FUN_COMMANDS } from '../fun/constants.js';
import { COMMAND_CATALOG, getDefaultDisabledCommandIds } from '../fun/commands/catalog.js';
import {
  extractQuotedAudioMessage,
  handleFigAudioCommand,
} from '../fun/commands/handlers/figAudio.js';
import {
  AUDIO_TRACK_ERRORS,
  MIN_AUDIO_STICKER_SECONDS,
  extractAudioTrack,
  measureOggOpusDuration,
} from '../fun/utils/videoAudioTrack.js';
import {
  buildAudioStickerMessage,
  stripAudioQuoteContext,
} from '../utils/audioSticker.js';
import { sendAudioStickerMessage } from '../engine/sender.js';
import { resolveFfmpegBinary } from '../utils/ffmpegBinary.js';

const ffmpeg = (await resolveFfmpegBinary({})).path || '';
const skipNoFfmpeg = ffmpeg ? false : 'ffmpeg indisponível neste ambiente';
const AUDIO_STICKER_FIELD = 134;
const AUDIO_STICKER_AUDIO_FIELD = 26;

// ── helpers ────────────────────────────────────────────────────────────────

function readVarint(buf, start) {
  let result = 0;
  let shift = 0;
  let pos = start;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return { value: result >>> 0, pos };
    shift += 7;
    if (shift > 63) throw new Error('varint-too-long');
  }
  throw new Error('varint-truncated');
}

/** Lê os campos de topo de um buffer protobuf. */
function scanFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const key = readVarint(buf, pos);
    pos = key.pos;
    const fieldNo = key.value >> 3;
    const wire = key.value & 7;
    if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.pos;
      fields.push({ fieldNo, wire, data: Buffer.from(buf.subarray(pos, pos + len.value)) });
      pos += len.value;
    } else if (wire === 0) {
      const v = readVarint(buf, pos);
      pos = v.pos;
      fields.push({ fieldNo, wire, value: v.value });
    } else if (wire === 5) {
      pos += 4;
      fields.push({ fieldNo, wire });
    } else if (wire === 1) {
      pos += 8;
      fields.push({ fieldNo, wire });
    } else {
      throw new Error(`wire-type-${wire}`);
    }
  }
  return fields;
}

function fieldData(buf, fieldNo) {
  return scanFields(buf).find((f) => f.fieldNo === fieldNo)?.data || null;
}

function makeAudioMessage(overrides = {}) {
  return proto.Message.AudioMessage.fromObject({
    url: 'https://mmg.whatsapp.net/v/t62.7117-24/audio-quoted',
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: Buffer.alloc(32, 7),
    fileLength: 12345,
    seconds: 7,
    ptt: true,
    mediaKey: Buffer.alloc(32, 3),
    fileEncSha256: Buffer.alloc(32, 5),
    directPath: '/v/t62.7117-24/audio-quoted',
    mediaKeyTimestamp: 1700000000,
    ...overrides,
  });
}

function makePreparedSticker() {
  return proto.Message.fromObject({
    stickerMessage: {
      url: 'https://mmg.whatsapp.net/v/t62/sticker',
      directPath: '/v/t62/sticker',
      mimetype: 'image/webp',
      mediaKey: Buffer.alloc(32, 9),
      fileEncSha256: Buffer.alloc(32, 11),
      fileSha256: Buffer.alloc(32, 13),
      fileLength: 554,
      mediaKeyTimestamp: 1700000000,
    },
  });
}

function quotedAudioRawMessage() {
  return {
    key: { id: 'msg-1', remoteJid: 'grupo@g.us', fromMe: false },
    message: {
      extendedTextMessage: {
        text: '/figaudio',
        contextInfo: {
          stanzaId: 'audio-1',
          participant: '5511999@s.whatsapp.net',
          quotedMessage: {
            audioMessage: {
              url: 'https://mmg.whatsapp.net/v/t62.7117-24/audio-quoted',
              mimetype: 'audio/ogg; codecs=opus',
              seconds: 7,
              ptt: true,
              mediaKey: Buffer.alloc(32, 3).toString('base64'),
              fileSha256: Buffer.alloc(32, 7).toString('base64'),
              fileEncSha256: Buffer.alloc(32, 5).toString('base64'),
              directPath: '/v/t62.7117-24/audio-quoted',
              fileLength: 12345,
            },
          },
        },
      },
    },
  };
}

function imageWithQuotedAudioRawMessage() {
  return {
    key: { id: 'f1', remoteJid: 'grupo@g.us' },
    message: {
      imageMessage: {
        caption: '/figaudio',
        mimetype: 'image/png',
        contextInfo: {
          stanzaId: 'audio-f1',
          quotedMessage: { audioMessage: { ptt: true, seconds: 3, mediaKey: Buffer.alloc(32, 2) } },
        },
      },
    },
  };
}

async function webpBuffer() {
  const png = await sharp({
    create: { width: 64, height: 64, channels: 4, background: { r: 10, g: 120, b: 200, alpha: 1 } },
  }).png().toBuffer();
  return sharp(png).webp({ quality: 80 }).toBuffer();
}

async function pngBuffer() {
  return sharp({
    create: { width: 48, height: 48, channels: 3, background: { r: 200, g: 30, b: 30 } },
  }).png().toBuffer();
}

/** Gera um vídeo curto de teste (com trilha, muda ou sem trilha) via ffmpeg. */
function makeTestVideo({ withAudio = true, silent = false, seconds = 2 } = {}) {
  if (!ffmpeg) throw new Error('ffmpeg indisponível');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'figaudio-test-'));
  const out = path.join(dir, 'clip.mp4');
  const args = [
    '-y',
    '-f', 'lavfi', '-i', `testsrc=size=160x120:rate=10:duration=${seconds}`,
  ];
  if (withAudio) {
    args.push('-f', 'lavfi', '-i', silent ? 'anullsrc=r=48000:cl=mono' : `sine=frequency=440:duration=${seconds}`);
  }
  args.push('-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p');
  if (withAudio) args.push('-c:a', 'aac', '-shortest');
  args.push(out);
  try {
    execFileSync(ffmpeg, args, { stdio: 'ignore', timeout: 60_000 });
    return fs.readFileSync(out);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // limpeza best-effort
    }
  }
}

function collector() {
  const sent = [];
  return { sent, reply: async (t) => sent.push(String(t)), replyToChat: async (t) => sent.push(String(t)) };
}

// ── registro do comando ────────────────────────────────────────────────────

test('parseFunCommand: /figaudio e aliases caem em STICKER_AUDIO', () => {
  for (const text of ['/figaudio', '/figsom', '/audiofig', '/FIGAUDIO']) {
    assert.equal(parseFunCommand(text, '/').command, FUN_COMMANDS.STICKER_AUDIO, text);
  }
  // /fig continua sendo o sticker comum
  assert.equal(parseFunCommand('/fig', '/').command, FUN_COMMANDS.STICKER);
});

test('catálogo: comando registrado, habilitado por padrão e na categoria midia', () => {
  const entry = COMMAND_CATALOG.find((c) => c.id === FUN_COMMANDS.STICKER_AUDIO);
  assert.ok(entry, 'entrada ausente no COMMAND_CATALOG');
  assert.equal(entry.category, 'midia');
  assert.equal(entry.defaultEnabled, true);
  assert.equal(entry.isNsfw, false);
  assert.ok(entry.examples.some((ex) => ex.includes('/figaudio')));
  assert.ok(!getDefaultDisabledCommandIds().includes(FUN_COMMANDS.STICKER_AUDIO));
});

// ── extração da trilha do vídeo (ffmpeg real) ──────────────────────────────

test('extractAudioTrack: vídeo com som vira OGG/Opus com duração', { skip: skipNoFfmpeg }, async () => {
  const video = makeTestVideo({ withAudio: true, seconds: 2 });
  const track = await extractAudioTrack(video, { mimeType: 'video/mp4' });

  assert.equal(track.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(track.buffer.toString('ascii', 0, 4), 'OggS');
  assert.ok(track.buffer.length > 1000);
  assert.ok(track.seconds >= 1 && track.seconds <= 3, `seconds=${track.seconds}`);
  assert.ok(track.durationSeconds > 0);
  assert.equal(track.truncated, false);
});

test('mídia social oferece só áudio audível do mesmo download e respeita a duração real da animação', { skip: skipNoFfmpeg }, async () => {
  for (const scenario of [
    { withAudio: true, seconds: 0.8, expectAudio: true },
    { withAudio: false, seconds: 0.8, expectAudio: false },
    { withAudio: true, silent: true, seconds: 0.8, expectAudio: false },
  ]) {
    const video = makeTestVideo(scenario);
    const dirs = [];
    const service = createSocialMediaService({
      resolveFfmpeg: async () => ({ path: ffmpeg }),
      runProcess: async (bin, args, { dir, timeoutMs }) => {
        if (bin === ffmpeg) {
          assert.equal(args[args.indexOf('-protocol_whitelist') + 1], 'file');
          execFileSync(bin, args, { cwd: dir, stdio: 'ignore', timeout: timeoutMs });
        } else {
          dirs.push(dir);
          const formats = args[args.indexOf('--format') + 1];
          assert.match(formats, /^b\[ext=mp4\].*\+ba\[ext=m4a\].*\/bv\[ext=mp4\]/u);
          assert.equal(args[args.indexOf('--max-filesize') + 1], String(12 * 1024 * 1024));
          fs.writeFileSync(path.join(dir, 'source.mp4'), video);
        }
        return { ok: true };
      },
    });
    const result = await service.fetchMedia({
      platform: 'youtube', url: 'https://youtu.be/YE7VzlLtp-4', asSticker: true, offerAudio: true,
    });
    assert.equal(result.ok, true);
    assert.equal(dirs.length, 1);
    assert.equal(fs.existsSync(dirs[0]), false);
    assert.equal(Boolean(result.audio), scenario.expectAudio);
    if (result.audio) {
      const animationSeconds = measureWebpAnimationDuration(result.buffer);
      const audioSeconds = measureOggOpusDuration(result.audio.buffer);
      assert.equal(result.audio.mimetype, 'audio/ogg; codecs=opus');
      assert.equal(result.audio.ptt, false);
      assert.ok(animationSeconds >= 0.5 && animationSeconds < 1);
      assert.ok(audioSeconds >= 0.5 && audioSeconds <= animationSeconds + 0.02);
    }
  }
});

test('extractAudioTrack: corta em maxSeconds e sinaliza truncamento', { skip: skipNoFfmpeg }, async () => {
  const video = makeTestVideo({ withAudio: true, seconds: 5 });
  const track = await extractAudioTrack(video, { mimeType: 'video/mp4', maxSeconds: 2 });
  assert.equal(track.seconds, 2);
  assert.equal(track.truncated, true);
});

test('extractAudioTrack: vídeo sem áudio falha com no-audio-track', { skip: skipNoFfmpeg }, async () => {
  const video = makeTestVideo({ withAudio: false });
  await assert.rejects(
    () => extractAudioTrack(video, { mimeType: 'video/mp4' }),
    (err) => String(err?.message || '').includes(AUDIO_TRACK_ERRORS.NO_AUDIO)
  );
});

test('extractAudioTrack: áudio minúsculo falha com audio-too-short', { skip: skipNoFfmpeg }, async () => {
  const video = makeTestVideo({ withAudio: true, seconds: 0.2 });
  await assert.rejects(
    () => extractAudioTrack(video, { mimeType: 'video/mp4' }),
    (err) => String(err?.message || '').includes(AUDIO_TRACK_ERRORS.TOO_SHORT)
  );
});

test('extractAudioTrack: vídeo com microfone mudo falha com audio-silent', { skip: skipNoFfmpeg }, async () => {
  // caso real: vídeo gravado no WhatsApp com o áudio mudo
  const video = makeTestVideo({ withAudio: true, silent: true, seconds: 2 });
  await assert.rejects(
    () => extractAudioTrack(video, { mimeType: 'video/mp4' }),
    (err) => String(err?.message || '').includes(AUDIO_TRACK_ERRORS.SILENT)
  );
});

test('measureOggOpusDuration: lê a duração do próprio OGG', { skip: skipNoFfmpeg }, async () => {
  const video = makeTestVideo({ withAudio: true, seconds: 2 });
  const track = await extractAudioTrack(video, { mimeType: 'video/mp4' });

  const measured = measureOggOpusDuration(track.buffer);
  assert.ok(measured !== null, 'medida ausente');
  assert.ok(Math.abs(measured - 2) < 0.2, `measured=${measured}`);
  assert.equal(track.measuredSeconds, measured);
  assert.equal(track.seconds, Math.max(1, Math.floor(measured)));
  // o tom de teste não é silêncio
  assert.ok(track.maxVolumeDb === null || track.maxVolumeDb > -50, `maxVolumeDb=${track.maxVolumeDb}`);

  // não-OGG e buffer vazio não têm medida
  assert.equal(measureOggOpusDuration(Buffer.from('nao-e-ogg')), null);
  assert.equal(measureOggOpusDuration(Buffer.alloc(0)), null);
  assert.equal(measureOggOpusDuration(null), null);
});

test('MIN_AUDIO_STICKER_SECONDS: piso usado para recusar áudio inaudível', () => {
  assert.ok(MIN_AUDIO_STICKER_SECONDS > 0 && MIN_AUDIO_STICKER_SECONDS < 1);
});

test('extractAudioTrack: input inválido', async () => {
  await assert.rejects(() => extractAudioTrack(Buffer.alloc(0)), /audio-input-invalid/);
  await assert.rejects(() => extractAudioTrack(null), /audio-input-invalid/);
});

// ── áudio citado (fallback para foto) ─────────────────────────────────────

test('extractQuotedAudioMessage: áudio citado é encontrado (inclusive em wrapper)', () => {
  const quoted = extractQuotedAudioMessage(quotedAudioRawMessage());
  assert.ok(quoted);
  assert.equal(Number(quoted.seconds), 7);

  const wrapped = {
    key: { id: 'm2', remoteJid: 'grupo@g.us' },
    message: {
      imageMessage: {
        caption: '/figaudio',
        contextInfo: {
          quotedMessage: {
            viewOnceMessageV2: { message: { audioMessage: { ptt: true, seconds: 4 } } },
          },
        },
      },
    },
  };
  assert.equal(Number(extractQuotedAudioMessage(wrapped)?.seconds), 4);
  assert.equal(extractQuotedAudioMessage({ message: { conversation: '/figaudio' } }), null);
  assert.equal(extractQuotedAudioMessage(null), null);
});

// ── proto: campos 1074 / 210 ──────────────────────────────────────────────

test('encode: figurinha sem áudio contém apenas stickerMessage no topo', () => {
  const plain = makePreparedSticker();
  const bytes = proto.Message.encode(plain).finish();
  assert.deepEqual(scanFields(bytes).map((f) => f.fieldNo), [26]);
});

test('buildAudioStickerMessage + encode: áudio viaja em audioStickerMessage (1074)', () => {
  const prepared = makePreparedSticker();
  const audio = makeAudioMessage({
    contextInfo: { stanzaId: 'quote-da-citacao', participant: '5511888@s.whatsapp.net' },
  });

  const message = buildAudioStickerMessage({
    prepared,
    audioMessage: stripAudioQuoteContext(audio),
    messageSecret: Buffer.alloc(32, 1),
  });

  assert.equal(prepared.stickerMessage.width, 512);
  assert.equal(prepared.stickerMessage.height, 512);
  assert.equal(prepared.stickerMessage.isAnimated, true);

  const bytes = proto.Message.encode(message).finish();
  const topFields = scanFields(bytes).map((f) => f.fieldNo);
  assert.equal(topFields.filter((field) => field === AUDIO_STICKER_FIELD).length, 1);
  assert.ok(!topFields.includes(26), 'stickerMessage entra no wire apenas dentro do wrapper');

  const futureProof = fieldData(bytes, AUDIO_STICKER_FIELD);
  assert.ok(futureProof, 'audioStickerMessage sem conteúdo');

  const innerMessage = fieldData(futureProof, 1);
  assert.ok(innerMessage, 'FutureProofMessage.message ausente');

  const innerSticker = fieldData(innerMessage, 26);
  assert.ok(innerSticker, 'stickerMessage ausente dentro do audioStickerMessage');

  assert.equal(scanFields(innerSticker).filter(({ fieldNo }) => fieldNo === AUDIO_STICKER_AUDIO_FIELD).length, 1);
  const innerAudio = fieldData(innerSticker, AUDIO_STICKER_AUDIO_FIELD);
  assert.ok(innerAudio, `audioMessage (campo ${AUDIO_STICKER_AUDIO_FIELD}) ausente`);

  const decodedAudio = proto.Message.AudioMessage.decode(innerAudio);
  assert.equal(decodedAudio.seconds, 7);
  assert.equal(decodedAudio.ptt, true);
  assert.equal(decodedAudio.directPath, '/v/t62.7117-24/audio-quoted');
  assert.ok(!decodedAudio.contextInfo, 'contextInfo da citação deveria ser removido do áudio');
  assert.equal(decodedAudio.mediaKey.length, 32);
});

test('stripAudioQuoteContext: preserva campos de mídia e remove só o contexto', () => {
  const audio = makeAudioMessage({ contextInfo: { stanzaId: 'x' } });
  const stripped = stripAudioQuoteContext(audio);
  assert.equal(stripped.contextInfo, undefined);
  assert.equal(stripped.mediaKey.length, 32);
  assert.equal(stripped.seconds, 7);
  assert.throws(() => stripAudioQuoteContext(null), /audio-sticker-audio-invalid/);
});

// ── handler ───────────────────────────────────────────────────────────────

test('handleFigAudioCommand: sem rawMessage explica o formato', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    sendAudioSticker: async () => ({ skipped: false }),
    rawMessage: null,
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-raw-message');
  assert.ok(replies.sent.some((t) => /Figurinha com áudio/i.test(t)));
  assert.ok(replies.sent.some((t) => /vídeo/i.test(t)));
});

test('handleFigAudioCommand: sem média pede a mídia', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    sendAudioSticker: async () => { throw new Error('não deveria enviar'); },
    rawMessage: { key: { id: 'x', remoteJid: 'grupo@g.us' }, message: { conversation: '/figaudio' } },
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-media');
  assert.ok(replies.sent.some((t) => /Não achei imagem\/vídeo/i.test(t)));
});

test('handleFigAudioCommand: sem sender responde indisponível', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    sendAudioSticker: null,
    rawMessage: { key: {}, message: { conversation: '/figaudio' } },
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-audio-sticker-sender');
});

test('handleFigAudioCommand: vídeo com som vira figurinha com o áudio do vídeo', { skip: skipNoFfmpeg }, async () => {
  const replies = collector();
  const calls = [];
  const extracted = [];
  const ogg = Buffer.from('OggS-fake-audio');
  const video = makeTestVideo({ withAudio: true, seconds: 1 });

  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: video, messageType: 'video', mimeType: 'video/mp4', source: 'self',
    }),
    extractAudio: async (buffer, options) => {
      extracted.push({ buffer, options });
      return { buffer: ogg, seconds: 4, durationSeconds: 4.2, truncated: false, mimetype: 'audio/ogg; codecs=opus' };
    },
    sendAudioSticker: async (sock, jid, payload) => {
      calls.push({ sock, jid, payload });
      return { skipped: false, ok: true };
    },
    rawMessage: { key: { id: 'v1', remoteJid: 'grupo@g.us' }, message: { videoMessage: { caption: '/figaudio', mimetype: 'video/mp4' } } },
    sock: { id: 'sock-1' },
    chatJid: 'grupo@g.us',
  });

  assert.equal(r.reason, 'sent');
  assert.equal(r.audioSource, 'media');
  assert.equal(r.audioSeconds, 4);
  assert.equal(extracted.length, 1);
  assert.equal(extracted[0].options.mimeType, 'video/mp4');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].jid, 'grupo@g.us');
  assert.equal(calls[0].payload.audio.message, undefined);
  assert.equal(calls[0].payload.audio.buffer, ogg);
  assert.equal(calls[0].payload.audio.seconds, 4);
  assert.equal(calls[0].payload.isAnimated, true);
  const sticker = calls[0].payload.stickerBuffer;
  assert.ok(Buffer.isBuffer(sticker));
  assert.equal(sticker.toString('ascii', 0, 4), 'RIFF');
  assert.equal(sticker.toString('ascii', 8, 12), 'WEBP');
  const dimensions = await sharp(sticker, { animated: true }).metadata();
  assert.equal(dimensions.width, 512);
  assert.equal(dimensions.pageHeight, 512);
});

test('handleFigAudioCommand: foto respondendo um áudio reaproveita o áudio citado', async () => {
  const replies = collector();
  const calls = [];
  const png = await pngBuffer();

  const raw = imageWithQuotedAudioRawMessage();

  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: png, messageType: 'image', mimeType: 'image/png', source: 'self',
    }),
    extractAudio: async () => { throw new Error('não deveria extrair de foto'); },
    sendAudioSticker: async (sock, jid, payload) => { calls.push(payload); return { skipped: false }; },
    rawMessage: raw,
    sock: {},
    chatJid: 'grupo@g.us',
  });

  assert.equal(r.reason, 'sent');
  assert.equal(r.audioSource, 'quoted');
  assert.equal(calls.length, 1);
  assert.equal(Number(calls[0].audio.message.seconds), 3);
  assert.equal(calls[0].audio.buffer, undefined);
});

test('handleFigAudioCommand: vídeo mudo sem áudio citado explica o motivo', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: Buffer.from('video'), messageType: 'video', mimeType: 'video/mp4', source: 'self',
    }),
    extractAudio: async () => { throw new Error(AUDIO_TRACK_ERRORS.NO_AUDIO); },
    sendAudioSticker: async () => { throw new Error('não deveria enviar'); },
    rawMessage: { key: { id: 'v2', remoteJid: 'grupo@g.us' }, message: { videoMessage: { caption: '/figaudio' } } },
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-audio');
  assert.ok(replies.sent.some((t) => /não tem áudio/i.test(t)));
});

test('handleFigAudioCommand: áudio minúsculo explica que é curto demais', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: Buffer.from('video'), messageType: 'video', mimeType: 'video/mp4', source: 'self',
    }),
    extractAudio: async () => { throw new Error(AUDIO_TRACK_ERRORS.TOO_SHORT); },
    sendAudioSticker: async () => { throw new Error('não deveria enviar'); },
    rawMessage: { key: { id: 'v3', remoteJid: 'grupo@g.us' }, message: { videoMessage: { caption: '/figaudio' } } },
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-audio');
  assert.ok(replies.sent.some((t) => /curto demais/i.test(t)));
});

test('handleFigAudioCommand: áudio em silêncio explica o microfone mudo', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: Buffer.from('video'), messageType: 'video', mimeType: 'video/mp4', source: 'self',
    }),
    extractAudio: async () => { throw new Error(AUDIO_TRACK_ERRORS.SILENT); },
    sendAudioSticker: async () => { throw new Error('não deveria enviar'); },
    rawMessage: { key: { id: 'v4', remoteJid: 'grupo@g.us' }, message: { videoMessage: { caption: '/figaudio' } } },
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-audio');
  assert.ok(replies.sent.some((t) => /silêncio/i.test(t)));
});

test('handleFigAudioCommand: áudio mandado sozinho não é arte', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    sendAudioSticker: async () => { throw new Error('não deveria enviar'); },
    rawMessage: {
      key: {},
      message: { audioMessage: { ptt: true, seconds: 3, mimetype: 'audio/ogg; codecs=opus' } },
    },
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'no-art-media');
  assert.ok(replies.sent.some((t) => /não a arte da figurinha/i.test(t)));
});

test('handleFigAudioCommand: falha de envio vira mensagem acionável', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: await pngBuffer(), messageType: 'image', mimeType: 'image/png', source: 'self',
    }),
    sendAudioSticker: async () => { throw new Error('media-upload-unavailable'); },
    rawMessage: imageWithQuotedAudioRawMessage(),
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'send-failed');
  assert.ok(replies.sent.some((t) => /Não consigo enviar figurinha com áudio/i.test(t)));
});

test('handleFigAudioCommand: envio ignorado pela fila não mente que enviou', async () => {
  const replies = collector();
  const r = await handleFigAudioCommand({
    funConfig: { prefix: '/' },
    ...replies,
    downloadMedia: async () => ({
      ok: true, buffer: await pngBuffer(), messageType: 'image', mimeType: 'image/png', source: 'self',
    }),
    sendAudioSticker: async () => ({ skipped: true, reason: 'output-coalesced' }),
    rawMessage: imageWithQuotedAudioRawMessage(),
    sock: {},
    chatJid: 'grupo@g.us',
  });
  assert.equal(r.reason, 'send-skipped:output-coalesced');
});

// ── roteamento ────────────────────────────────────────────────────────────

test('routeFunCommand: /figaudio é roteado até o handler', async () => {
  const { routeFunCommand } = await import('../fun/commands/router.js');

  const replies = [];
  const result = await routeFunCommand({
    text: '/figaudio',
    funConfig: { prefix: '/', disabledCommands: [] },
    userJid: '5511999887766@s.whatsapp.net',
    scopeKey: 'grupo@g.us',
    chatJid: 'grupo@g.us',
    isGroup: true,
    reply: async (t) => replies.push(String(t)),
    replyToChat: async (t) => replies.push(String(t)),
    sendAudioSticker: async () => ({ skipped: false }),
    // mensagem sem mídia: o handler responde no-media sem tocar na rede
    rawMessage: { key: { id: 'r1', remoteJid: 'grupo@g.us' }, message: { conversation: '/figaudio' } },
    sock: {},
  });

  assert.equal(result.handled, true);
  assert.equal(result.reason, 'no-media');
  assert.ok(replies.some((t) => /Não achei imagem\/vídeo/i.test(t)));
});

// ── sender (relayMessage) ─────────────────────────────────────────────────

function fakeSock() {
  const relayed = [];
  const uploads = [];
  return {
    relayed,
    uploads,
    sock: {
      waUploadToServer: async (filePath, meta) => {
        uploads.push(meta?.mediaType || '');
        return {
          mediaUrl: `https://mmg.whatsapp.net/v/t62/${meta?.mediaType || 'media'}`,
          directPath: `/v/t62/${meta?.mediaType || 'media'}`,
        };
      },
      relayMessage: async (jid, message, options) => {
        relayed.push({ jid, message, options });
        return 'MESSAGE-ID';
      },
    },
  };
}

test('sendAudioStickerMessage: sobe a trilha do vídeo e envia o audio sticker', async () => {
  const { sock, relayed, uploads } = fakeSock();
  const sticker = await webpBuffer();
  const ogg = Buffer.from('OggS-trilha-do-video');

  const result = await sendAudioStickerMessage(
    sock,
    'grupo@g.us',
    { stickerBuffer: sticker, audio: { buffer: ogg, seconds: 2, mimetype: 'audio/ogg; codecs=opus' } },
    { skipGuard: true }
  );

  assert.equal(result.skipped, false);
  assert.equal(result.ok, true);
  assert.equal(result.audioUploaded, true);
  assert.equal(result.audioSeconds, 2);
  // dois uploads: figurinha + trilha do vídeo
  assert.deepEqual(uploads, ['sticker', 'audio']);
  assert.equal(relayed.length, 1);
  assert.equal(relayed[0].jid, 'grupo@g.us');
  assert.deepEqual(relayed[0].options, {});

  const message = relayed[0].message;
  const stickerMessage = message.audioStickerMessage.message.stickerMessage;
  assert.equal(stickerMessage.mimetype, 'image/webp');
  assert.equal(stickerMessage.isAnimated, true);
  assert.equal(stickerMessage.audioMessage.url, 'https://mmg.whatsapp.net/v/t62/audio');
  assert.equal(stickerMessage.audioMessage.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(Number(stickerMessage.audioMessage.seconds), 2);
  assert.equal(stickerMessage.audioMessage.mediaKey.length, 32);
  assert.equal(stickerMessage.audioMessage.fileSha256.length, 32);

  // o que foi de fato para o relay é o que os campos 1074/210 codificam
  const bytes = proto.Message.encode(message).finish();
  assert.equal(scanFields(bytes).filter(({ fieldNo }) => fieldNo === AUDIO_STICKER_FIELD).length, 1);
  const futureProof = fieldData(bytes, AUDIO_STICKER_FIELD);
  assert.ok(futureProof, 'mensagem relayada sem audioStickerMessage');
  const innerSticker = fieldData(fieldData(futureProof, 1), 26);
  const innerAudio = fieldData(innerSticker, AUDIO_STICKER_AUDIO_FIELD);
  const decodedAudio = proto.Message.AudioMessage.decode(innerAudio);
  assert.equal(Number(decodedAudio.seconds), 2);
  assert.equal(decodedAudio.url, 'https://mmg.whatsapp.net/v/t62/audio');
});

test('sendAudioStickerMessage: áudio citado é referenciado sem novo upload', async () => {
  const { sock, relayed, uploads } = fakeSock();
  const sticker = await webpBuffer();

  const result = await sendAudioStickerMessage(
    sock,
    'grupo@g.us',
    { stickerBuffer: sticker, audio: { message: makeAudioMessage({ contextInfo: { stanzaId: 'x' } }) } },
    { skipGuard: true }
  );

  assert.equal(result.audioUploaded, false);
  assert.equal(result.audioSeconds, 7);
  assert.deepEqual(uploads, ['sticker']);

  const stickerMessage = relayed[0].message.audioStickerMessage.message.stickerMessage;
  assert.equal(stickerMessage.audioMessage.directPath, '/v/t62.7117-24/audio-quoted');
  assert.ok(!stickerMessage.audioMessage.contextInfo);
});

test('sendAudioStickerMessage: valida payload e socket', async () => {
  await assert.rejects(
    () => sendAudioStickerMessage({}, 'grupo@g.us', { stickerBuffer: null, audio: { buffer: Buffer.from('x') } }, { skipGuard: true }),
    /sticker-buffer-invalid/
  );
  await assert.rejects(
    () => sendAudioStickerMessage({}, 'grupo@g.us', { stickerBuffer: Buffer.from('x'), audio: null }, { skipGuard: true }),
    /audio-message-invalid/
  );
  await assert.rejects(
    () => sendAudioStickerMessage({}, 'grupo@g.us', { stickerBuffer: Buffer.from('x'), audio: {} }, { skipGuard: true }),
    /audio-message-invalid/
  );
  await assert.rejects(
    () => sendAudioStickerMessage({}, 'grupo@g.us', {
      stickerBuffer: Buffer.from('x'),
      audio: { buffer: Buffer.from('x') },
    }, { skipGuard: true }),
    /relay-unavailable/
  );
  await assert.rejects(
    () => sendAudioStickerMessage({ relayMessage: async () => {} }, 'grupo@g.us', {
      stickerBuffer: Buffer.from('x'),
      audio: { buffer: Buffer.from('x') },
    }, { skipGuard: true }),
    /media-upload-unavailable/
  );
});
