import { createHash, randomBytes } from 'node:crypto';
import { getDb } from '../../db/context.js';

export const MAX_PACKS = 5;
export const MAX_STICKERS = 60;
export const MAX_BYTES = 1024 * 1024;
export const MAX_AUDIO_BYTES = 1024 * 1024;
export const MAX_WAVEFORM_BYTES = 1024;
export const DELETE_TTL = 60_000;

export function normalizePackName(input) {
  const name = String(input ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
  if (!name || [...name].length > 40 || /[\p{Cc}\p{Cf}]/u.test(name)) return '';
  return name;
}

const packs = 'analytics.fun_sticker_packs';
const items = 'analytics.fun_pack_stickers';
const summary = `SELECT p.id, p.name, (SELECT COUNT(*) FROM ${items} WHERE pack_id=p.id) AS size,
  (SELECT json_group_array(position ORDER BY position) FROM (
    SELECT row_number() OVER (ORDER BY id) AS position, audio_data IS NOT NULL AS has_sound
    FROM ${items} WHERE pack_id=p.id
  ) WHERE has_sound) AS soundPositions,
  (SELECT group_concat(digest || coalesce(':' || audio_digest, ''), '' ORDER BY id)
    FROM ${items} WHERE pack_id=p.id) AS digests
  FROM ${packs} p WHERE owner_lid=?`;

function mapPack(row) {
  return row && { ...row, soundPositions: JSON.parse(row.soundPositions) };
}

function mapSticker(row) {
  if (!row) return null;
  if (!row.audio_data) return { data: row.data };
  const audio = { data: row.audio_data, mimetype: row.audio_mimetype };
  if (row.audio_waveform) audio.waveform = row.audio_waveform;
  return { data: row.data, audio };
}

// O botão deve representar exatamente o conteúdo visto pelo usuário ao criar o menu.
export function packRevision(pack) {
  const hash = createHash('sha256').update(pack.digests || '');
  return `${pack.id}:${hash.digest('hex')}`;
}

function validAudio(audio) {
  return Buffer.isBuffer(audio.data) && audio.data.length > 0 && audio.data.length <= MAX_AUDIO_BYTES
    && typeof audio.mimetype === 'string' && /^audio\/(?:ogg(?:; *codecs=opus)?|mp4)$/i.test(audio.mimetype)
    && (audio.waveform == null || (Buffer.isBuffer(audio.waveform) && audio.waveform.length <= MAX_WAVEFORM_BYTES));
}

export function createStickerPackRepository(owner, db = getDb()) {
  if (!/^\d{8,20}@lid$/.test(owner)) throw new Error('LID inválido');
  const find = (name) => mapPack(db.prepare(`${summary} AND name_key=?`).get(owner, normalizePackName(name).toLowerCase()));
  const invalidate = (id) => db.prepare(`UPDATE ${packs} SET delete_token=NULL WHERE id=?`).run(id);
  // O bloqueio de escrita cobre tanto a verificação dos limites quanto a gravação.
  const write = (fn) => db.transaction(fn).immediate;

  return {
    list: () => db.prepare(`${summary} ORDER BY p.id`).all(owner).map(mapPack),
    find,
    create: write((input) => {
      const name = normalizePackName(input);
      if (!name) return 'invalid';
      if (find(name)) return 'duplicate';
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM ${packs} WHERE owner_lid=?`).get(owner);
      if (n >= MAX_PACKS) return 'full';
      db.prepare(`INSERT INTO ${packs}(owner_lid,name,name_key) VALUES(?,?,?)`).run(owner, name, name.toLowerCase());
      return 'created';
    }),
    add: write((name, expectedId, data, audio = null) => {
      const pack = find(name);
      if (!pack || pack.id !== expectedId) return 'missing';
      if (!Buffer.isBuffer(data) || !data.length || data.length > MAX_BYTES) return 'invalid';
      if (audio != null && !validAudio(audio)) return 'invalid';
      const digest = createHash('sha256').update(data).digest('hex');
      const audioDigest = audio ? createHash('sha256').update(audio.data).digest('hex') : null;
      const existing = db.prepare(`SELECT id, audio_digest FROM ${items} WHERE pack_id=? AND digest=?`)
        .get(pack.id, digest);
      // A promoção mantém a posição da imagem e não ocupa outra vaga.
      if (existing) {
        if (!audio || existing.audio_digest === audioDigest) return 'duplicate';
        if (existing.audio_digest) return 'audio-conflict';
        db.prepare(`UPDATE ${items} SET audio_digest=?, audio_data=?, audio_mimetype=?, audio_waveform=?
          WHERE id=?`).run(audioDigest, audio.data, audio.mimetype, audio.waveform ?? null, existing.id);
        invalidate(pack.id);
        return 'upgraded';
      }
      if (pack.size >= MAX_STICKERS) return 'full';
      db.prepare(`INSERT INTO ${items}(pack_id,digest,data,audio_digest,audio_data,audio_mimetype,audio_waveform)
        VALUES(?,?,?,?,?,?,?)`).run(pack.id, digest, data, audioDigest, audio?.data ?? null,
          audio?.mimetype ?? null, audio?.waveform ?? null);
      invalidate(pack.id);
      return 'added';
    }),
    remove: write((name, position) => {
      const pack = find(name);
      if (!pack || !Number.isInteger(position) || position < 1 || position > pack.size) return false;
      db.prepare(`DELETE FROM ${items} WHERE id=(
        SELECT id FROM ${items} WHERE pack_id=? ORDER BY id LIMIT 1 OFFSET ?
      )`).run(pack.id, position - 1);
      invalidate(pack.id);
      return true;
    }),
    hasSound: (id, data) => {
      if (!Buffer.isBuffer(data) || !data.length || data.length > MAX_BYTES) return false;
      const digest = createHash('sha256').update(data).digest('hex');
      return Boolean(db.prepare(`SELECT 1 FROM ${items}
        WHERE pack_id=(SELECT id FROM ${packs} WHERE id=? AND owner_lid=?)
          AND digest=? AND audio_data IS NOT NULL`).get(id, owner, digest));
    },
    readOne: (id, position) => {
      if (!Number.isInteger(position) || position < 1 || position > MAX_STICKERS) return null;
      return mapSticker(db.prepare(`SELECT data, audio_data, audio_mimetype, audio_waveform FROM ${items}
        WHERE pack_id=(SELECT id FROM ${packs} WHERE id=? AND owner_lid=?)
        ORDER BY id LIMIT 1 OFFSET ?`).get(id, owner, position - 1));
    },
    read: db.transaction((id, expectedRevision) => {
      // Conferir e ler na mesma transação, mesmo se outro chat alterar a coleção.
      const pack = db.prepare(`${summary} AND p.id=?`).get(owner, id);
      if (expectedRevision !== undefined && (!pack || packRevision(pack) !== expectedRevision)) return null;
      if (!pack) return [];
      return db.prepare(`SELECT data, audio_data, audio_mimetype, audio_waveform FROM ${items}
        WHERE pack_id=? ORDER BY id`).all(id).map(mapSticker);
    }),
    requestDelete: (id, chat) => {
      const token = randomBytes(6).toString('hex');
      const result = db.prepare(`UPDATE ${packs} SET delete_token=?,delete_chat=?,delete_until=?
        WHERE owner_lid=? AND id=?`).run(token, chat, Date.now() + DELETE_TTL, owner, id);
      return result.changes ? token : null;
    },
    confirmDelete: write((token, chat) => {
      const pack = db.prepare(`SELECT id,name FROM ${packs}
        WHERE owner_lid=? AND delete_token=? AND delete_chat=? AND delete_until>?`).get(owner, token, chat, Date.now());
      if (!pack) return null;
      // Limpar também em conexões com foreign_keys desativado.
      db.prepare(`DELETE FROM ${items} WHERE pack_id=?`).run(pack.id);
      db.prepare(`DELETE FROM ${packs} WHERE id=?`).run(pack.id);
      return pack.name;
    }),
  };
}
