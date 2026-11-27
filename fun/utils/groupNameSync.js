/**
 * fun/utils/groupNameSync.js
 *
 * Persiste o nome real (subject) dos grupos em `contact_profiles`.
 *
 * Por que existe: o dashboard resolve o rótulo de cada grupo por
 * `getContactDisplayName(jid)`. Os handlers de contatos do Baileys
 * (`contacts.upsert` / `contacts.update` / `messaging-history.set`) só entregam
 * JIDs de usuário — `resolveContactIdentity` normaliza tudo para
 * `@s.whatsapp.net` ou `@lid` — então nenhum grupo era gravado e a UI caía no
 * fallback "Grupo •NNNNNN".
 *
 * O nome do grupo só existe em `groupMetadata().subject`, por isso a
 * sincronização acontece por dois caminhos:
 *   1) eventos `groups.upsert` / `groups.update` (renomeações em tempo real);
 *   2) backfill no `connection: open` para os grupos da whitelist.
 */

import { upsertContactDisplayName } from '../../db/contactRepository.js';

export const GROUP_NAME_MAX_LENGTH = 180;

/** Teto de tempo para não segurar o handler de conexão. */
const DEFAULT_TIMEOUT_MS = 8_000;

function localPart(jid = '') {
  const raw = String(jid || '').trim();
  const at = raw.indexOf('@');
  return at > 0 ? raw.slice(0, at) : raw;
}

/**
 * Normaliza o subject para gravação. Devolve '' quando não há nome utilizável
 * (vazio, ou igual ao próprio JID — casos em que exibir o "nome" não informa nada).
 */
export function normalizeGroupSubject(subject, groupJid = '') {
  const raw = String(subject ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return '';

  const jid = String(groupJid ?? '').trim();
  if (jid) {
    if (raw === jid) return '';
    if (raw === localPart(jid)) return '';
  }

  return raw.slice(0, GROUP_NAME_MAX_LENGTH);
}

/**
 * Grava o subject de um grupo. Não lança: falha de persistência nunca pode
 * derrubar o handler de evento do socket.
 *
 * @returns {{ jid: string, name: string, persisted: boolean, reason?: string }}
 */
export function persistGroupSubject({
  jid = '',
  subject = '',
  source = 'group-metadata',
  now = Date.now(),
  upsert = upsertContactDisplayName,
} = {}) {
  const groupJid = String(jid ?? '').trim();
  if (!groupJid.endsWith('@g.us')) {
    return { jid: groupJid, name: '', persisted: false, reason: 'not-group-jid' };
  }

  const name = normalizeGroupSubject(subject, groupJid);
  if (!name) {
    return { jid: groupJid, name: '', persisted: false, reason: 'empty-subject' };
  }
  if (typeof upsert !== 'function') {
    return { jid: groupJid, name, persisted: false, reason: 'no-upsert' };
  }

  let persisted = false;
  try {
    persisted = Boolean(
      upsert({
        jid: groupJid,
        displayName: name,
        source,
        updatedAt: Number(now) || Date.now(),
      })
    );
  } catch {
    persisted = false;
  }

  return { jid: groupJid, name, persisted };
}

function withTimeout(promise, timeoutMs, onTimeout) {
  const ms = Math.max(1, Math.floor(Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(onTimeout), ms);
    timer?.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * Sincroniza os subjects de uma lista de grupos.
 *
 * Usa `groupFetchAllParticipating` quando disponível (uma única chamada para
 * todos os grupos) e cai para `groupMetadata` por grupo quando não for.
 * Só grava o que estiver em `jids`; com `jids` vazio grava todos os retornados.
 *
 * @returns {Promise<{ attempted: number, persisted: number, failed: number }>}
 */
export async function syncGroupSubjects({
  sock,
  jids = [],
  source = 'group-metadata',
  now = Date.now(),
  upsert = upsertContactDisplayName,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  logger = null,
} = {}) {
  const wanted = new Set(
    (Array.isArray(jids) ? jids : [])
      .map((jid) => String(jid || '').trim())
      .filter((jid) => jid.endsWith('@g.us'))
  );

  const counters = { attempted: 0, persisted: 0, failed: 0 };
  if (!sock) return counters;

  const record = (jid, subject) => {
    counters.attempted += 1;
    const result = persistGroupSubject({ jid, subject, source, now, upsert });
    if (result.persisted) counters.persisted += 1;
    else counters.failed += 1;
  };

  // Caminho 1: uma chamada devolve todos os grupos que o bot participa.
  if (typeof sock.groupFetchAllParticipating === 'function') {
    const snapshot = await withTimeout(
      Promise.resolve()
        .then(() => sock.groupFetchAllParticipating())
        .catch((err) => {
          logger?.warn?.(`[fun/groups] groupFetchAllParticipating falhou: ${err?.message || err}`);
          return null;
        }),
      timeoutMs,
      null
    );

    if (snapshot && typeof snapshot === 'object') {
      for (const [jid, meta] of Object.entries(snapshot)) {
        if (wanted.size && !wanted.has(jid)) continue;
        record(jid, meta?.subject || meta?.name);
      }
      return counters;
    }
  }

  // Caminho 2: metadados por grupo (bulk indisponível ou estourou o tempo).
  if (typeof sock.groupMetadata !== 'function') return counters;

  for (const jid of wanted) {
    try {
      const meta = await withTimeout(
        Promise.resolve().then(() => sock.groupMetadata(jid)),
        timeoutMs,
        null
      );
      if (!meta) {
        counters.attempted += 1;
        counters.failed += 1;
        continue;
      }
      record(jid, meta?.subject || meta?.name);
    } catch {
      counters.attempted += 1;
      counters.failed += 1;
    }
  }

  return counters;
}

/**
 * Persiste os subjects vindos dos eventos `groups.upsert` / `groups.update`.
 * O Baileys entrega um array de GroupMetadata (possivelmente parcial).
 *
 * @returns {{ persisted: number }}
 */
export function syncGroupSubjectsFromEvents(
  groups,
  { source = 'groups-event', now = Date.now(), upsert = upsertContactDisplayName } = {}
) {
  const list = Array.isArray(groups) ? groups : groups ? [groups] : [];
  let persisted = 0;
  for (const group of list) {
    const result = persistGroupSubject({
      jid: group?.id || group?.jid,
      subject: group?.subject || group?.name,
      source,
      now,
      upsert,
    });
    if (result.persisted) persisted += 1;
  }
  return { persisted };
}
