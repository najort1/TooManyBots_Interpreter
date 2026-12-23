import { downloadContentFromMessage, getAudioDuration, normalizeMessageContent } from 'baileys';
import sharp from 'sharp';
import { getStickerAudio } from '../../../utils/stickerAudioCache.js';
import {
  createStickerPackRepository, normalizePackName, packRevision, MAX_PACKS, MAX_STICKERS,
  MAX_AUDIO_BYTES, MAX_WAVEFORM_BYTES, MAX_BYTES, DELETE_TTL,
} from '../../db/funStickerPackRepository.js';

async function resolveOwner({ userJid, identityMap, sock }) {
  let jid = identityMap?.resolve?.(userJid) || userJid;
  if (jid?.endsWith('@s.whatsapp.net')) {
    try {
      jid = await sock?.signalRepository?.lidMapping?.getLIDForPN?.(jid, { useUSync: false });
    } catch {
      return '';
    }
  }
  const lid = /^(\d{8,20})(?::\d+)?@lid$/.exec(jid);
  return lid ? `${lid[1]}@lid` : '';
}

function quotedSticker(rawMessage, chatJid) {
  const msg = normalizeMessageContent(rawMessage?.message);
  const context = msg?.extendedTextMessage?.contextInfo;
  // undefined indica um comando sem citação. Uma citação inválida retorna null
  // e nunca inicia uma captura da próxima mensagem.
  if (!context?.quotedMessage && !context?.stanzaId) return undefined;
  if (context?.remoteJid && context.remoteJid !== chatJid) return null;
  // normalizeMessageContent também abriria envelopes de visualização única.
  // Para a citação, aceitamos somente os envelopes próprios de figurinhas e mensagens temporárias.
  let quote = context?.quotedMessage;
  let audioExpected = false;
  for (let i = 0; quote && i < 5; i++) {
    if (quote.viewOnceMessage || quote.viewOnceMessageV2 || quote.viewOnceMessageV2Extension) return null;
    if (quote.audioStickerMessage) audioExpected = true;
    const inner = quote.ephemeralMessage || quote.audioStickerMessage;
    if (!inner) break;
    quote = inner.message;
  }
  const sticker = quote?.stickerMessage;
  if (!sticker || sticker.viewOnce || sticker.audioMessage?.viewOnce) return null;
  // Algumas citações do WhatsApp omitem o áudio da figurinha original.
  const audio = sticker.audioMessage && mediaReference(sticker.audioMessage)
    ? sticker.audioMessage : getStickerAudio(chatJid, context.stanzaId, sticker);
  return { sticker, audio, audioExpected: audioExpected || Boolean(sticker.audioMessage) };
}

// A sessão guarda só os dados necessários ao download, nunca a mensagem ou a miniatura.
function mediaReference({ mediaKey, directPath, url, fileLength }) {
  if (!(mediaKey instanceof Uint8Array) || mediaKey.length !== 32) return null;
  const path = typeof directPath === 'string' && directPath.length <= 8192 ? directPath : '';
  const source = typeof url === 'string' && url.length <= 8192 ? url : '';
  if (!path && !source) return null;
  return { mediaKey: Buffer.from(mediaKey), directPath: path, url: source, fileLength: Number(fileLength || 0) };
}

const audioError = 'Não consegui recuperar o som. Nada foi salvo. Reenvie a figurinha com áudio Ogg Opus ou MP4/M4A de até 1 MiB e 30 segundos.';

function copyWaveform({ waveform }) {
  return waveform instanceof Uint8Array && waveform.length > 0 && waveform.length <= MAX_WAVEFORM_BYTES
    ? Buffer.from(waveform) : undefined;
}

function packTitle(index, name) {
  const title = `${index + 1}. ${name}`;
  if (title.length <= 20) return title;
  return title.slice(0, 19).replace(/[\uD800-\uDBFF]$/, '') + '…';
}

async function readMedia(message, download, type, limit) {
  if (Number(message.fileLength) > limit) return null;
  const stream = await download(message, type, { options: { signal: AbortSignal.timeout(20_000) } });
  let size = 0;
  const chunks = [];
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readSound(message, download) {
  const data = await readMedia(message, download, 'audio', MAX_AUDIO_BYTES);
  if (!data) return null;
  let mimetype;
  if (data.toString('latin1', 0, 4) === 'OggS' && data.subarray(0, 512).includes('OpusHead')) {
    mimetype = 'audio/ogg; codecs=opus';
  } else if (data.toString('latin1', 4, 8) === 'ftyp' && data.includes('soun')) {
    mimetype = 'audio/mp4';
  } else return null;
  const duration = await getAudioDuration(data);
  if (!Number.isFinite(duration) || duration <= 0 || duration > 30) return null;
  return { data, mimetype, waveform: copyWaveform(message) };
}

async function readSticker(message, download) {
  const data = await readMedia(message, download, 'sticker', MAX_BYTES);
  if (!data) return null;
  const image = sharp(data, { limitInputPixels: 1024 * 1024 });
  if ((await image.metadata()).format !== 'webp') return null;
  await image.stats(); // Força decodificação antes de persistir a capa potencial.
  return data;
}

export async function handleStickerPackCommand(ctx) {
  const { args = [], chatJid, reply, replyActions, rawMessage, replyStickerPack } = ctx;
  const cmd = (ctx.funConfig?.prefix || '/') + 'figpack';
  const done = async (text, buttons = []) => {
    if (buttons.length && replyActions) await replyActions({ text, buttons, ttlMs: DELETE_TTL });
    else await reply(text);
    return { handled: true };
  };
  const owner = await resolveOwner(ctx);
  if (!owner) return done('Ainda não consegui identificar seu LID no WhatsApp. Tente novamente no grupo.');
  const repo = createStickerPackRepository(owner, ctx.stickerPackDb);
  const action = args[0]?.toLowerCase() || 'listar';
  const help = [
    `📦 *Meus pacotes* · até ${MAX_PACKS} por pessoa`,
    `${cmd} criar Meus memes`,
    `${cmd} add (cite a figurinha ou envie em seguida e escolha o pacote)`,
    `${cmd} add Meus memes (adicione diretamente, com ou sem som)`,
    `${cmd} cancelar (pare de aguardar a figurinha)`,
    `${cmd} tocar 1 Meus memes (envie a primeira figurinha com seu áudio)`,
    `${cmd} listar`,
    `${cmd} enviar Meus memes (neste chat)`,
    `${cmd} remover 1 Meus memes (ordem de inclusão)`,
    `${cmd} excluir Meus memes`,
  ].join('\n');
  if (action === 'listar') {
    const packs = repo.list();
    if (!packs.length) return done(help);
    const lines = packs.map((p, i) => {
      const positions = p.soundPositions;
      const details = positions.length ? ` (itens ${positions.join(', ')})` : '';
      return `${i + 1}. ${p.name} · ${p.size}/${MAX_STICKERS} · 🔊 ${positions.length} com som${details}`;
    });
    const buttons = packs.flatMap((p, i) => p.size
      ? [{ title: `Enviar pacote ${i + 1}`, command: `${cmd} enviar ${p.name}`, challengeId: packRevision(p) }] : []);
    return done([help, '', ...lines].join('\n'), buttons);
  }
  if (action === 'cancelar') {
    return done(ctx.cancelStickerSound?.() ? 'Captura de figurinha cancelada.' : 'Nenhuma captura de figurinha pendente.');
  }
  if (action === 'confirmar') {
    const deleted = repo.confirmDelete(args[1] || '', chatJid);
    return done(deleted ? `Pacote *${deleted}* excluído.` : 'Confirmação inválida ou expirada.');
  }
  const choice = ctx.challengeId;
  const source = action === 'add' ? choice ?? quotedSticker(rawMessage, chatJid) : undefined;
  if (action === 'add') {
    if (choice != null && (choice.type !== 'sticker-pack-add' || choice.owner !== owner)) {
      return done(`Essa escolha não é mais válida. Use ${cmd} add novamente.`);
    }
    if (source !== undefined && (!source?.sticker || source.sticker.viewOnce || source.audio?.viewOnce)) {
      return done(`Responda a uma figurinha com ${cmd} add ou envie a original após o comando.`);
    }
    if (source && !choice) ctx.cancelStickerSound?.();
    if ((source?.audio || source?.audioExpected) && ctx.allowStickerAudio === false) return done('Figurinhas com áudio estão desativadas neste chat.');
    if ((source?.audioExpected && !source.audio) || (source?.audio && !mediaReference(source.audio))) {
      return done(`Não recebi o áudio. Nada foi salvo. Use ${cmd} add ${args.slice(1).join(' ') || '<nome do pacote>'} e envie a figurinha original em seguida.`);
    }
  }
  const waitForSticker = (target) => {
    if (!ctx.armStickerSound?.({ owner, ...(target && { packId: target.id, name: target.name }) })) {
      return done(`Responda a uma figurinha com ${cmd} add para salvar.`);
    }
    const next = target ? `Vou salvá-la em *${target.name}*.` : 'Depois escolha o pacote.';
    return done(`Envie a próxima figurinha neste chat em até 2 minutos. ${next} Para desistir, use ${cmd} cancelar.`);
  };
  if (action === 'add' && args.length === 1) {
    if (choice != null && (!choice.original || choice.packId != null)) return done('Essa escolha não é mais válida.');
    const packs = repo.list();
    if (!packs.length) return done(`Crie um pacote com ${cmd} criar Meus memes. Responda a uma figurinha com ${cmd} add.`);
    if (!source) return waitForSticker();
    const sticker = mediaReference(source.sticker);
    if (!sticker) return done('Não consegui identificar essa figurinha. Reenvie e tente novamente.');
    if (sticker.fileLength > MAX_BYTES) return done('Envie uma figurinha WebP válida de até 1 MB.');
    const audio = source.audio && mediaReference(source.audio);
    if (source.audio && (!audio || audio.fileLength > MAX_AUDIO_BYTES)) return done(audioError);
    if (audio) audio.waveform = copyWaveform(source.audio);
    const lines = packs.map((p, i) =>
      `${i + 1}. ${p.name} · ${p.size}/${MAX_STICKERS}${p.size >= MAX_STICKERS ? ' (lotado)' : ''}`);
    const full = packs.find(p => p.size >= MAX_STICKERS);
    if (audio && full) lines.push(`Para restaurar o som de uma figurinha já salva em pacote lotado, responda à original com ${cmd} add ${full.name}.`);
    const buttons = packs.flatMap((p, i) => p.size >= MAX_STICKERS ? [] : [{
      title: packTitle(i, p.name),
      command: `${cmd} add ${p.name}`,
      challengeId: { type: 'sticker-pack-add', owner, packId: p.id, sticker, audio },
    }]);
    if (!buttons.length) {
      return done([...lines, `Pacotes lotados. Libere espaço com ${cmd} remover 1 ${packs[0].name}.`].join('\n'));
    }
    return done([
      '📦 Escolha em até 60 s onde salvar a figurinha.',
      ...lines,
      `Sem botões? Responda à figurinha original com ${cmd} add <nome do pacote>.`,
    ].join('\n'), buttons);
  }
  const name = normalizePackName(args.slice(action === 'remover' || action === 'tocar' ? 2 : 1).join(' '));
  if (!name) return done('Escolha um nome de 1 a 40 caracteres.\n' + help);
  if (action === 'criar') {
    const result = repo.create(name);
    if (result === 'duplicate') return done('Você já tem um pacote com esse nome.');
    if (result === 'full') return done(`Você já tem ${MAX_PACKS} pacotes. Exclua um antes de criar outro.`);
    return done(`📦 *${name}* criado! Responda a uma figurinha com ${cmd} add ${name}`);
  }
  const pack = repo.find(name);
  if (!pack) return done(`Pacote não encontrado. Consulte ${cmd} listar.`);
  if (action === 'tocar') {
    const position = Number(args[1]);
    if (!Number.isInteger(position) || position < 1 || position > pack.size) {
      return done(`Posição inválida. Consulte os itens com som em ${cmd} listar.`);
    }
    if (!ctx.replyAudioSticker) return done('Envio de figurinha sonora indisponível neste chat.');
    const item = repo.readOne(pack.id, position);
    if (!item?.audio) return done(`Essa figurinha não tem som. Para restaurar, use ${cmd} add ${pack.name} e envie a original.`);
    try {
      const sent = await ctx.replyAudioSticker({
        stickerBuffer: item.data,
        audio: { buffer: item.audio.data, mimetype: item.audio.mimetype },
        isAnimated: true,
      });
      if (sent?.skipped) return done('Envio indisponível no momento. Tente novamente mais tarde.');
    } catch {
      return done('Não consegui enviar essa figurinha com som. Tente novamente mais tarde.');
    }
    return { handled: true };
  }
  if (action === 'excluir') {
    const token = repo.requestDelete(pack.id, chatJid);
    if (!token) return done('Pacote indisponível.');
    const command = `${cmd} confirmar ${token}`;
    return done(`Excluir *${pack.name}* com ${pack.size} figurinha(s)? Confirme em 60 s com ${command}`,
      [{ title: 'Confirmar exclusão', command }]);
  }
  if (action === 'remover') {
    return done(repo.remove(name, Number(args[1])) ? 'Figurinha removida.' : 'Posição inválida. A primeira é 1.');
  }
  if (action === 'add') {
    const full = `Limite de ${MAX_STICKERS} figurinhas por pacote.`;
    if (choice != null && choice.packId !== pack.id) {
      return done(`Essa escolha não é mais válida. Responda à figurinha com ${cmd} add.`);
    }
    if (!source) return waitForSticker(pack);
    const { sticker, audio } = source;
    const hint = `Se faltou som, use ${cmd} add ${pack.name} e envie a original em seguida.`;
    if (pack.size >= MAX_STICKERS && !audio) return done(`${full} ${hint}`);
    const download = ctx.downloadStickerContent || downloadContentFromMessage;
    let data;
    try {
      data = await readSticker(sticker, download);
    } catch {
      return done('Não consegui baixar ou ler essa figurinha. Reenvie e tente novamente.');
    }
    if (!data) return done('Envie uma figurinha WebP válida de até 1 MB.');
    let sound;
    if (audio) {
      try {
        sound = await readSound(audio, download);
      } catch {
        return done(audioError);
      }
      if (!sound) return done(audioError);
    }
    const result = repo.add(name, pack.id, data, sound);
    if (result === 'full') return done(full);
    if (result === 'duplicate') {
      if (sound || repo.hasSound(pack.id, data)) return done('Essa figurinha já está neste pacote com som.');
      return done(`Essa figurinha já está neste pacote sem áudio. ${hint}`);
    }
    if (result === 'audio-conflict') return done('Essa imagem já tem outro áudio no pacote. Remova a antiga para trocar o som.');
    if (result !== 'added' && result !== 'upgraded') return done('Não consegui adicionar a figurinha. Confira o pacote.');
    const current = repo.find(name);
    if (current?.id !== pack.id) return done('O pacote mudou. Confira a lista antes de enviar.');
    const status = result === 'upgraded' ? 'Áudio restaurado em' : sound ? 'Figurinha com áudio adicionada a' : 'Figurinha adicionada a';
    const command = `${cmd} enviar ${pack.name}`;
    const buttons = [{ title: 'Enviar pacote', command, challengeId: packRevision(current) }];
    return done(`${status} *${pack.name}*. Para compartilhar aqui, use ${command}` +
      (sound ? '' : `\nSalva sem áudio. ${hint}`), buttons);
  }
  if (action === 'enviar') {
    const stickers = repo.read(pack.id, ctx.challengeId);
    if (!stickers) return done(`Esse pacote mudou. Confira a versão atual com ${cmd} listar.`);
    if (!stickers.length) return done(`Pacote vazio. Responda a uma figurinha com ${cmd} add ${pack.name}`);
    try {
      const sent = await replyStickerPack({
        stickerPack: { name: pack.name, publisher: 'chupebot', cover: stickers[0].data, stickers },
      });
      if (sent?.skipped) return done('Envio indisponível no momento. Tente novamente mais tarde.');
    } catch {
      return done('Não consegui enviar o pacote. Suas figurinhas continuam salvas.');
    }
    return { handled: true };
  }
  return done(help);
}
