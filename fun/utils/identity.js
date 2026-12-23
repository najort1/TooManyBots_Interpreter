/**
 * Identidade canônica de usuário no Fun.
 * Baileys v7 entrega LID como identidade primária. O PN é mantido somente
 * como alias transitório para migrar dados criados antes do v7.
 */

import { isUserJid, isLidJid, isLikelyRealUserJid } from '../../runtime/contactUtils.js';
import { resolveGroupHandle } from './personaMentions.js';
import { normalizeIdentityJid } from '../../runtime/lidIdentityMigration.js';

export function jidLocalPart(jid = '') {
  const raw = String(jid || '').trim();
  const at = raw.indexOf('@');
  return at > 0 ? raw.slice(0, at) : raw;
}

export function normalizeIdentityKey(jid = '') {
  return jidLocalPart(jid);
}

/**
 * Heurística: LID opaco costuma ser longo e sem DDI comum (ex.: 55…).
 * Ex. bug reportado: 281350775005409@s.whatsapp.net (menção LID, não PN).
 */
export function looksLikeOpaqueLid(jid = '') {
  const local = jidLocalPart(jid);
  if (!/^\d{10,20}$/.test(local)) return false;
  // E.164 com DDI BR e similares raramente passa de 13–14 dígitos úteis no WA
  if (local.length >= 14 && !/^(55|1|44|351|54|56|57|58|51|52|34|33|49|39)/.test(local)) {
    return true;
  }
  // @lid explícito
  if (String(jid).endsWith('@lid')) return true;
  return false;
}

/**
 * Identidade de usuário válida para o domínio: LID primário ou PN legado.
 */
export function isCanonicalUserJid(jid = '') {
  return isLikelyRealUserJid(jid);
}

function toLidJid(value = '') {
  const jid = normalizeIdentityJid(value);
  return jid.endsWith('@lid') ? jid : '';
}

function toPnJid(value = '') {
  const jid = normalizeIdentityJid(value);
  return jid.endsWith('@s.whatsapp.net') ? jid : '';
}

// phoneNumber is explicitly a phone number in Contact and GroupParticipant.
function phoneJid(value = '') {
  const raw = String(value || '').trim();
  return toPnJid(raw) || (/^\d{8,20}$/.test(raw) ? raw + '@s.whatsapp.net' : '');
}

function explicitPair(lids, pns) {
  const lidSet = new Set(lids.map(toLidJid).filter(Boolean));
  const pnSet = new Set(pns.map(toPnJid).filter(Boolean));
  return { lid: lidSet.size === 1 ? [...lidSet][0] : '', pn: pnSet.size === 1 ? [...pnSet][0] : '' };
}

export function resolveContactIdentity(contact = {}, identityMap = null) {
  const item = contact && typeof contact === 'object' ? contact : {};
  const pair = explicitPair([item.lid, item.id, item.jid],
    [phoneJid(item.phoneNumber || item.phone_number), item.pn, item.participantPn, item.participant_pn, item.id, item.jid]);
  if (pair.lid && pair.pn && identityMap && !identityMap.remember(pair.lid, pair.pn)) {
    return { jid: '', displayName: '' };
  }
  const raw = pair.lid || pair.pn;
  const jid = identityMap ? identityMap.resolve(raw) : raw;
  const displayName = [item.name, item.notify, item.verifiedName]
    .map(value => String(value || '').replace(/^~+\s*/, '').trim())
    .find(value => value && value !== jid && value !== jidLocalPart(jid)) || '';
  return { jid, displayName };
}

export function createIdentityMap({ confirmPair = null } = {}) {
  const aliasesToLid = new Map();
  const lidToPn = new Map();
  const lidToAliasPn = new Map();
  const blocked = new Set();
  const pending = new Map();
  let revision = 0;

  function invalidate(lidOrKey, pnJid) {
    const ids = new Set([toLidJid(lidOrKey), toPnJid(lidOrKey), toLidJid(pnJid), toPnJid(pnJid)].filter(Boolean));
    for (const [pn, lid] of aliasesToLid) {
      if (ids.has(pn) || ids.has(lid)) { ids.add(pn); ids.add(lid); }
    }
    for (const id of ids) {
      aliasesToLid.delete(id);
      lidToPn.delete(id);
      lidToAliasPn.delete(id);
      blocked.add(id);
    }
  }

  function remember(lidOrKey, pnJid, { confirmedRemap = false } = {}) {
    const lid = toLidJid(lidOrKey);
    const pn = toPnJid(pnJid);
    if (!lid || !pn) return false;
    if (!blocked.has(lid) && !blocked.has(pn) && !pending.has(lid) && !pending.has(pn) &&
        aliasesToLid.get(pn) === lid && lidToAliasPn.get(lid) === pn) return true;
    revision += 1;
    const previousLid = aliasesToLid.get(pn);
    const previousPn = lidToAliasPn.get(lid);
    const conflict = (previousLid && previousLid !== lid) || (previousPn && previousPn !== pn) ||
      blocked.has(lid) || blocked.has(pn);
    const needsConfirmation = !confirmedRemap && (pending.has(lid) || pending.has(pn));
    if (conflict && !confirmedRemap && !confirmPair) {
      invalidate(lid, pn);
      return false;
    }
    let result;
    try {
      result = confirmPair ? confirmPair({ lid, pn, confirmedRemap, needsConfirmation }) : { ok: !needsConfirmation, legacyAllowed: !conflict && !confirmedRemap };
    } catch {
      result = { ok: false };
    }
    if (!result?.ok || (conflict && !confirmedRemap)) {
      invalidate(lid, pn);
      return false;
    }
    if (conflict || confirmedRemap) {
      invalidate(lid, pn);
      blocked.delete(lid);
      blocked.delete(pn);
    }
    const prior = pending.get(lid) || pending.get(pn);
    if (prior) { pending.delete(prior.lid); pending.delete(prior.pn); }
    pending.delete(lid);
    pending.delete(pn);
    aliasesToLid.set(pn, lid);
    lidToAliasPn.set(lid, pn);
    // Keep the complete JID namespace. Only pre-remap bindings permit legacy reads.
    if (result.legacyAllowed !== false) lidToPn.set(lid, pn);
    return true;
  }

  function resolve(raw) {
    const jid = normalizeIdentityJid(raw);
    if (!jid) return '';
    if (jid.endsWith('@lid')) return jid;
    if (blocked.has(jid)) return '';
    return aliasesToLid.get(jid) || jid;
  }

  function getPn(raw) {
    const jid = normalizeIdentityJid(raw);
    return blocked.has(jid) ? '' : lidToPn.get(resolve(jid)) || '';
  }

  function restore({ aliases = [], blocked: conflicts = [] } = {}) {
    for (const row of aliases) {
      const lid = toLidJid(row.lid_jid);
      const pn = toPnJid(row.pn_jid);
      if (!lid || !pn) continue;
      // A persisted binding is usable only after checking the current socket.
      pending.set(lid, { lid, pn });
      pending.set(pn, { lid, pn });
      blocked.add(pn);
      if (row.blocked) blocked.add(lid);
    }
    for (const row of conflicts) invalidate(row.lid_jid, row.pn_jid);
  }

  function learnFromMessageKey(messageKey = {}, actorJid = '') {
    const key = messageKey && typeof messageKey === 'object' ? messageKey : {};
    const participant = [key.participant, key.senderJid, key.participantLid, key.participant_lid,
      key.senderLid, key.sender_lid, key.participantAlt, key.participant_alt,
      key.participantPn, key.participant_pn, key.senderPn, key.sender_pn];
    const remote = [key.remoteJid, key.remote_jid, key.remoteJidAlt, key.remote_jid_alt];
    // A group remoteJid is not the sender. Never pair its alternate with a participant.
    const values = participant.some(Boolean) ? participant : remote;
    const pair = explicitPair(values, values);
    return pair.lid && pair.pn ? remember(pair.lid, pair.pn) : true;
  }

  function learnFromGroupParticipants(participants = []) {
    for (const p of participants) {
      if (!p || typeof p !== 'object') continue;
      const values = [p.lid, p.id, p.jid, p.pn, p.participantPn, p.participant_pn, phoneJid(p.phoneNumber || p.phone_number)];
      const pair = explicitPair(values, values);
      if (pair.lid && pair.pn) remember(pair.lid, pair.pn);
    }
  }

  return { remember, resolve, getPn, invalidate, restore, getRevision: () => revision, pendingPair: raw => pending.get(normalizeIdentityJid(raw)) || null, isBlocked: raw => blocked.has(normalizeIdentityJid(raw)), learnFromMessageKey, learnFromGroupParticipants, _map: aliasesToLid };
}

function normalizeName(value = '') {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Remove valor monético e tokens de jid; sobra possível nome (@Anjo Azul).
 */
export function extractNameQueryFromArgs(args = []) {
  const parts = [];
  let skippedAmount = false;
  for (const arg of args) {
    const raw = String(arg || '').trim();
    if (!raw) continue;
    const token = raw.replace(/^@/, '');
    if (!skippedAmount && /^\d+$/.test(token) && Number(token) < 1_000_000_000) {
      // amount (evita consumir telefone longo como "amount" se for o único token dígitos curto)
      skippedAmount = true;
      continue;
    }
    if (token.includes('@')) continue;
    if (/^\d{8,20}$/.test(token)) continue;
    parts.push(token);
  }
  return parts.join(' ').trim();
}

/**
 * Busca contato por nome (exato > começa com > contém). Ambíguo → ''.
 */
export function findJidByDisplayName(query, contacts = []) {
  const q = normalizeName(query);
  if (!q || q.length < 2) return '';

  const rows = (Array.isArray(contacts) ? contacts : [])
    .map(c => ({
      jid: String(c?.jid || '').trim(),
      name: normalizeName(c?.name || c?.displayName || ''),
    }))
    .filter(c => isCanonicalUserJid(c.jid) && c.name);

  const exact = rows.filter(c => c.name === q);
  if (exact.length === 1) return exact[0].jid;
  if (exact.length > 1) return '';

  const starts = rows.filter(c => c.name.startsWith(q) || q.startsWith(c.name));
  if (starts.length === 1) return starts[0].jid;

  const includes = rows.filter(c => c.name.includes(q) || q.includes(c.name));
  if (includes.length === 1) return includes[0].jid;

  return '';
}

/**
 * Carrega participantes do grupo e alimenta o mapa de aliases LID/PN.
 */
export async function loadGroupIdentity(sock, groupJid, identityMap) {
  if (!sock || typeof sock.groupMetadata !== 'function') return [];
  const jid = String(groupJid || '').trim();
  if (!jid.endsWith('@g.us')) return [];
  try {
    const meta = await sock.groupMetadata(jid);
    const participants = Array.isArray(meta?.participants) ? meta.participants : [];
    identityMap?.learnFromGroupParticipants?.(participants);
    return participants;
  } catch {
    return [];
  }
}

/**
 * Lista membros de um grupo com LIDs canônicos. Carrega metadata uma vez e
 * reaproveita o mapa de aliases para não voltar a usar PN nos serviços.
 */
export async function listCanonicalGroupParticipantJids(sock, groupJid, identityMap) {
  const participants = await loadGroupIdentity(sock, groupJid, identityMap);
  const ids = [];
  for (const participant of participants) {
    const candidates = [participant?.lid, participant?.id, participant?.jid];
    for (const raw of candidates) {
      const value = String(raw || '').trim();
      const resolved = identityMap ? identityMap.resolve(value) : value;
      if (!isCanonicalUserJid(resolved)) continue;
      ids.push(resolved);
      break;
    }
  }
  return [...new Set(ids)];
}

/**
 * Resolve um raw jid para LID canônico quando o mapeamento já é conhecido.
 * Um PN legado sem mapeamento continua sendo aceito para não perder dados.
 */
export async function resolveCanonicalUserJid(raw, {
  identityMap = null,
  sock = null,
  groupJid = '',
  contacts = [],
  nameQuery = '',
} = {}) {
  const input = String(raw || '').trim();
  if (!input) return '';

  const normalized = normalizeIdentityJid(input);
  if (!normalized || identityMap?.isBlocked?.(normalized)) return '';
  if (nameQuery) {
    const byName = findJidByDisplayName(nameQuery, contacts);
    if (byName) return identityMap ? identityMap.resolve(byName) : byName;
  }
  if (sock && groupJid && identityMap && normalized.endsWith('@s.whatsapp.net')) {
    await loadGroupIdentity(sock, groupJid, identityMap);
  }
  return identityMap ? identityMap.resolve(normalized) : normalized;
}

/**
 * Resolve alvo de pay/marry/ship a partir de menções, reply, número ou nome.
 */
export async function resolveUserTarget({
  args = [],
  mentionedJids = [],
  quotedParticipant = '',
  excludeJid = '',
  identityMap = null,
  sock = null,
  groupJid = '',
  contacts = [],
} = {}) {
  const exclude = String(excludeJid || '').trim();
  const nameQuery = extractNameQueryFromArgs(args);

  const candidates = [];
  for (const m of mentionedJids) {
    const j = String(m || '').trim();
    if (j) candidates.push(j);
  }
  if (quotedParticipant) candidates.push(String(quotedParticipant).trim());

  for (const arg of args) {
    const token = String(arg || '').trim().replace(/^@/, '');
    if (!token) continue;
    if (token.includes('@')) candidates.push(token);
    else if (/^\d{8,20}$/.test(token)) candidates.push(`${token}@s.whatsapp.net`);
  }

  // 1) candidatos jid
  for (const raw of candidates) {
    const resolved = await resolveCanonicalUserJid(raw, {
      identityMap,
      sock,
      groupJid,
      contacts,
    });
    if (resolved && resolved !== exclude) return { jid: resolved, via: 'jid' };
  }

  const handles = args.filter(arg => /^@(?=.*[a-z])[\w.]+$/i.test(arg));
  if (handles.length && groupJid?.endsWith('@g.us')) {
    const target = handles.length === 1 && await resolveGroupHandle(
      { sock, groupJid, identityMap }, handles[0], nameQuery, contacts
    );
    return target && target.jid !== (identityMap?.resolve?.(exclude) || exclude)
      ? target : { jid: '', via: 'none' };
  }

  // 2) nome (@Anjo Azul sem menção real, ou com menção lid falha)
  if (nameQuery) {
    // tenta contatos conhecidos
    let byName = findJidByDisplayName(nameQuery, contacts);
    if (byName) {
      const jid = await resolveCanonicalUserJid(byName, {
        identityMap,
        sock,
        groupJid,
        contacts,
      });
      if (jid && jid !== exclude) return { jid, via: 'name' };
    }

    // tenta nomes dos participantes do grupo
    if (sock && groupJid) {
      const participants = await loadGroupIdentity(sock, groupJid, identityMap);
      const groupContacts = participants
        .map(p => {
          const raw = [p?.lid, p?.id, p?.jid].map((value) => String(value || '').trim()).find(Boolean) || '';
          const jid = identityMap ? identityMap.resolve(raw) : raw;
          const name = p?.name || p?.notify || p?.verifiedName || '';
          return jid ? { jid, name } : null;
        })
        .filter(Boolean);
      // merge com lista de contatos do app (pushName persistido)
      byName = findJidByDisplayName(nameQuery, [...contacts, ...groupContacts]);
      if (byName) {
        const jid = await resolveCanonicalUserJid(byName, {
          identityMap,
          sock,
          groupJid,
          contacts: [...contacts, ...groupContacts],
        });
        if (jid && jid !== exclude) return { jid, via: 'group-name' };
      }
    }
  }

  return { jid: '', via: 'none' };
}
