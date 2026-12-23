/**
 * Valida se um user JID é membro de grupos whitelist (via Baileys groupMetadata).
 * Cache em memória com TTL pra não martelar a API a cada comando.
 */

// Device addresses identify the same account. Keep the complete account namespace.
export function normalizeMemberJid(value = '') {
  if (typeof value !== 'string') return '';
  const match = /^(\d+)(?::\d+)?@(lid|s\.whatsapp\.net)$/.exec(value.trim());
  return match ? `${match[1]}@${match[2]}` : '';
}

export async function getCachedMemberAlias(sock, jid) {
  jid = normalizeMemberJid(jid);
  if (!jid) return '';
  const mapping = sock?.signalRepository?.lidMapping;
  try {
    if (typeof mapping?.getPNForLID !== 'function' || typeof mapping?.getLIDForPN !== 'function') return '';
    const alias = normalizeMemberJid(jid.endsWith('@lid')
      ? await mapping.getPNForLID(jid)
      : await mapping.getLIDForPN(jid, { useUSync: false }));
    if (!alias || alias.endsWith('@lid') === jid.endsWith('@lid')) return '';
    const reverse = normalizeMemberJid(alias.endsWith('@lid')
      ? await mapping.getPNForLID(alias)
      : await mapping.getLIDForPN(alias, { useUSync: false }));
    return reverse === jid ? alias : '';
  } catch {
    return '';
  }
}

export function participantMatches(memberSet, userJid) {
  const user = normalizeMemberJid(userJid);
  if (!memberSet || !user) return false;
  for (const value of memberSet) {
    if (normalizeMemberJid(value) === user) return true;
  }
  return false;
}

function participantIds(participant) {
  const values = typeof participant === 'string' ? [participant] : [
    participant?.id, participant?.jid, participant?.lid, participant?.phoneNumber,
    participant?.participant, participant?.participantPn, participant?.participant_pn,
    participant?.senderPn,
  ];
  const ids = new Set(values.map(normalizeMemberJid).filter(Boolean));
  return ids;
}

function participantRecords(participants) {
  if (!Array.isArray(participants)) return [];
  const records = participants.map(participant => ({ participant, ids: participantIds(participant) }));
  const counts = new Map();
  for (const { ids } of records) {
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
  }
  // A binding shared by multiple records is ambiguous for all of them.
  return records.map(({ participant, ids }) => ({
    participant, ids,
    valid: !!ids.size &&
      [...ids].filter(id => id.endsWith('@lid')).length <= 1 &&
      [...ids].filter(id => id.endsWith('@s.whatsapp.net')).length <= 1 &&
      [...ids].every(id => counts.get(id) === 1),
  }));
}

function findParticipant(records, aliases) {
  const matches = records.filter(({ ids }) => [...aliases].some(id => ids.has(id)));
  return matches.length === 1 && matches[0].valid ? matches[0].participant : null;
}

function collectParticipantIds(records) {
  return new Set(records.filter(({ valid }) => valid).flatMap(({ ids }) => [...ids]));
}

export function checkAdminInMeta(meta, userJid, aliases = []) {
  const user = normalizeMemberJid(userJid);
  if (!user) return false;
  const participant = findParticipant(participantRecords(meta?.participants),
    new Set([user, ...aliases.map(normalizeMemberJid).filter(Boolean)]));
  const admin = String(participant?.admin || participant?.isAdmin || '').toLowerCase();
  return admin === 'admin' || admin === 'superadmin' || participant?.admin === true || participant?.isAdmin === true;
}

// A message key binds its participant and alternate identity for this message.
export function getTransportGroupActor(key, groupJid, fallbackActor = '') {
  const remote = key?.remoteJid || key?.remote_jid;
  if (remote && String(remote).trim() !== String(groupJid || '').trim()) return { jid: '', aliases: [] };
  const candidates = [
    key?.participant, key?.senderJid, key?.participantLid, key?.participant_lid,
    key?.senderLid, key?.sender_lid, key?.participantPn, key?.participant_pn,
    key?.senderPn, key?.sender_pn, key?.participantAlt, key?.participant_alt,
  ];
  const ids = [...new Set(candidates.map(normalizeMemberJid).filter(Boolean))];
  if (!ids.length) return { jid: normalizeMemberJid(fallbackActor), aliases: [] };
  if (ids.filter(id => id.endsWith('@lid')).length > 1 ||
      ids.filter(id => id.endsWith('@s.whatsapp.net')).length > 1) return { jid: '', aliases: [] };
  return { jid: ids[0], aliases: ids.slice(1) };
}

export async function getAdminIdentity(sock, userJid, transportActor) {
  if (transportActor !== undefined) return transportActor;
  const jid = normalizeMemberJid(userJid);
  const alias = jid ? await getCachedMemberAlias(sock, jid) : '';
  return { jid, aliases: alias ? [alias] : [] };
}

export async function isGroupAdmin(sock, groupJid, userJid, transportActor) {
  if (!sock || typeof sock.groupMetadata !== 'function') return false;
  const g = String(groupJid || '').trim();
  if (!g.endsWith('@g.us')) return false;
  try {
    const identity = await getAdminIdentity(sock, userJid, transportActor);
    if (!identity?.jid) return false;
    const meta = await sock.groupMetadata(g);
    return checkAdminInMeta(meta, identity.jid, identity.aliases || []);
  } catch {
    return false;
  }
}

export function createGroupMembershipService({ ttlMs = 5 * 60_000 } = {}) {
  /** @type {Map<string, { set: Set<string>, name: string, at: number }>} */
  const cache = new Map();
  const sharedGroupRequests = new WeakMap();

  async function verifySharedGroupMember({ sock, chatJid, messageKey }) {
    const jid = normalizeMemberJid(chatJid);
    if (!jid || typeof sock?.groupFetchAllParticipating !== 'function') {
      return { ok: false, isMember: false };
    }

    const keyJid = normalizeMemberJid(messageKey?.remoteJid || messageKey?.remote_jid);
    if ((messageKey?.remoteJid || messageKey?.remote_jid) && keyJid !== jid) {
      return { ok: false, isMember: false };
    }
    const alternateJid = keyJid === jid
      ? normalizeMemberJid(messageKey?.remoteJidAlt || messageKey?.remote_jid_alt)
      : '';
    if (alternateJid && alternateJid !== jid && alternateJid.endsWith('@lid') === jid.endsWith('@lid')) {
      return { ok: false, isMember: false };
    }
    const userAliases = new Set([jid]);
    const cachedJid = await getCachedMemberAlias(sock, jid);
    if (alternateJid && alternateJid.endsWith('@lid') !== jid.endsWith('@lid')) userAliases.add(alternateJid);
    if (cachedJid) userAliases.add(cachedJid);
    if (userAliases.size > 2) return { ok: false, isMember: false };

    try {
      let request = sharedGroupRequests.get(sock);
      if (!request) {
        request = Promise.resolve().then(() => sock.groupFetchAllParticipating())
          .finally(() => sharedGroupRequests.delete(sock));
        sharedGroupRequests.set(sock, request);
      }
      const groups = await request;
      if (!groups || typeof groups !== 'object') return { ok: false, isMember: false };
      for (const [groupJid, group] of Object.entries(groups)) {
        if (!String(group?.id || groupJid).endsWith('@g.us') || !Array.isArray(group?.participants)) continue;
        const records = participantRecords(group.participants);
        if (findParticipant(records, userAliases)) return { ok: true, isMember: true };
      }
      return { ok: true, isMember: false };
    } catch {
      return { ok: false, isMember: false };
    }
  }

  function getTtl(funConfig) {
    const n = Number(funConfig?.dmMembershipCacheTtlMs);
    return Number.isFinite(n) && n >= 0 ? n : ttlMs;
  }

  async function fetchGroup(sock, groupJid) {
    if (!sock || typeof sock.groupMetadata !== 'function') {
      throw new Error('groupMetadata-unavailable');
    }
    const meta = await sock.groupMetadata(String(groupJid));
    const records = participantRecords(meta?.participants);
    return {
      records,
      set: collectParticipantIds(records),
      name: String(meta?.subject || meta?.name || groupJid).trim() || groupJid,
    };
  }

  async function getGroupMembers(sock, groupJid, funConfig = {}, { forceRefresh = false } = {}) {
    const g = String(groupJid || '').trim();
    if (!forceRefresh) {
      const ttl = getTtl(funConfig);
      const hit = cache.get(g);
      if (hit && hit.sock === sock && Date.now() - hit.at < ttl) {
        return { set: hit.set, records: hit.records, name: hit.name, cached: true };
      }
    }
    try {
      const data = await fetchGroup(sock, g);
      cache.set(g, { ...data, sock, at: Date.now() });
      return { ...data, cached: false };
    } catch (err) {
      if (forceRefresh) {
        cache.delete(g);
      }
      throw err;
    }
  }

  async function verifyGroupMember({
    sock,
    groupJid,
    userJid,
    funConfig = {},
    forceRefresh = true,
  }) {
    const g = String(groupJid || '').trim();
    const u = String(userJid || '').trim();
    if (!g.endsWith('@g.us') || !u || !sock) {
      return { ok: false, isMember: false, reason: 'groupMetadata-failed' };
    }
    try {
      const { records, name } = await getGroupMembers(sock, g, funConfig, { forceRefresh });
      const user = normalizeMemberJid(u);
      const alias = user ? await getCachedMemberAlias(sock, user) : '';
      return {
        ok: true,
        isMember: !!user && !!findParticipant(records, new Set([user, alias].filter(Boolean))),
        name,
      };
    } catch {
      return { ok: false, isMember: false, reason: 'groupMetadata-failed' };
    }
  }

  /**
   * Lista grupos da whitelist em que o user é membro.
   * @returns {Promise<Array<{ jid: string, name: string }>>}
   */
  async function listUserMemberships({
    sock,
    userJid,
    whitelistJids = [],
    funConfig = {},
    forceRefresh = false,
  }) {
    const list = Array.isArray(whitelistJids) ? whitelistJids : [...(whitelistJids || [])];
    const out = [];
    for (const g of list) {
      const jid = String(g || '').trim();
      if (!jid.endsWith('@g.us')) continue;
      try {
        const { records, name } = await getGroupMembers(sock, jid, funConfig, { forceRefresh });
        const user = normalizeMemberJid(userJid);
        const alias = user ? await getCachedMemberAlias(sock, user) : '';
        if (user && findParticipant(records, new Set([user, alias].filter(Boolean)))) {
          out.push({ jid, name });
        }
      } catch {
        // grupo inacessível (bot saiu, etc.)
      }
    }
    return out;
  }

  function invalidate(groupJid) {
    if (groupJid) cache.delete(String(groupJid));
    else cache.clear();
  }

  /**
   * Resolve escopo de DM: preferred se ainda membro; senão único; senão precisa escolher.
   */
  async function resolveDmScope({
    sock,
    userJid,
    funConfig = {},
    preferredScopeKey = '',
    lastGroupJid = '',
    forceRefresh = false,
  }) {
    const whitelist = Array.isArray(funConfig.groupWhitelistJids)
      ? funConfig.groupWhitelistJids
      : [];

    if (funConfig.requireGroupWhitelist !== false && whitelist.length === 0) {
      return { ok: false, reason: 'no-whitelist', groups: [] };
    }

    // sem whitelist obrigatória: DM não tem escopo de grupo seguro
    if (funConfig.requireGroupWhitelist === false && whitelist.length === 0) {
      return { ok: false, reason: 'dm-needs-whitelist', groups: [] };
    }

    if (!sock) {
      return { ok: false, reason: 'no-socket', groups: [] };
    }

    const preferred = String(preferredScopeKey || '').trim();
    const whitelistSet = new Set(
      whitelist.map((g) => String(g || '').trim()).filter((g) => g.endsWith('@g.us'))
    );

    if (forceRefresh && preferred && whitelistSet.has(preferred)) {
      const check = await verifyGroupMember({
        sock,
        groupJid: preferred,
        userJid,
        funConfig,
        forceRefresh: true,
      });
      if (!check.ok) {
        return { ok: false, reason: 'membership-check-failed', groups: [] };
      }
      if (check.isMember) {
        const groups = await listUserMemberships({
          sock,
          userJid,
          whitelistJids: whitelist,
          funConfig,
          forceRefresh: false,
        });
        if (!groups.some((g) => g.jid === preferred)) {
          groups.unshift({ jid: preferred, name: check.name });
        }
        return {
          ok: true,
          scopeKey: preferred,
          groups,
          source: 'preferred',
        };
      }
    }

    const groups = await listUserMemberships({
      sock,
      userJid,
      whitelistJids: whitelist,
      funConfig,
      forceRefresh,
    });

    if (groups.length === 0) {
      return { ok: false, reason: 'not-member', groups: [] };
    }

    if (preferred && groups.some(g => g.jid === preferred)) {
      return {
        ok: true,
        scopeKey: preferred,
        groups,
        source: 'preferred',
      };
    }

    const last = String(lastGroupJid || '').trim();
    if (last && groups.some(g => g.jid === last)) {
      return {
        ok: true,
        scopeKey: last,
        groups,
        source: 'last-group',
      };
    }

    if (groups.length === 1) {
      return {
        ok: true,
        scopeKey: groups[0].jid,
        groups,
        source: 'single',
      };
    }

    return {
      ok: false,
      reason: 'need-group-pick',
      groups,
    };
  }

  return {
    getGroupMembers,
    verifyGroupMember,
    listUserMemberships,
    resolveDmScope,
    verifySharedGroupMember,
    participantMatches,
    invalidate,
  };
}
