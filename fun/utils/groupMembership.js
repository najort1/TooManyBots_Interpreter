/**
 * Valida se um user JID é membro de grupos whitelist (via Baileys groupMetadata).
 * Cache em memória com TTL pra não martelar a API a cada comando.
 */

function localPart(jid = '') {
  const s = String(jid || '').trim();
  const at = s.indexOf('@');
  return at > 0 ? s.slice(0, at) : s;
}

function normalizeMemberJid(value = '') {
  const match = /^(\d+)(?::\d+)?@(lid|s\.whatsapp\.net)$/.exec(String(value || '').trim());
  return match ? `${match[1]}@${match[2]}` : '';
}

async function getCachedMemberAlias(sock, jid) {
  const mapping = sock.signalRepository?.lidMapping;
  try {
    if (jid.endsWith('@lid')) {
      return normalizeMemberJid(await mapping?.getPNForLID?.(jid));
    }
    return normalizeMemberJid(await mapping?.getLIDForPN?.(jid, { useUSync: false }));
  } catch {
    return '';
  }
}

/**
 * @param {Set<string>} memberSet
 * @param {string} userJid
 */
export function participantMatches(memberSet, userJid) {
  if (!memberSet || !userJid) return false;
  const u = String(userJid).trim();
  if (memberSet.has(u)) return true;
  const local = localPart(u);
  if (!local) return false;
  if (memberSet.has(local)) return true;
  if (memberSet.has(`${local}@s.whatsapp.net`)) return true;
  if (memberSet.has(`${local}@lid`)) return true;
  for (const p of memberSet) {
    if (localPart(p) === local) return true;
  }
  return false;
}

function collectParticipantIds(participants = []) {
  const set = new Set();
  for (const p of participants) {
    if (!p) continue;
    if (typeof p === 'string') {
      set.add(p.trim());
      continue;
    }
    for (const key of [
      'id',
      'jid',
      'phoneNumber',
      'participant',
      'participantPn',
      'participant_pn',
      'senderPn',
    ]) {
      const v = p[key];
      if (v) set.add(String(v).trim());
    }
  }
  return set;
}

/**
 * @param {object} [opts]
 * @param {number} [opts.ttlMs]
 */
/**
 * Verifica se userJid é admin/superadmin no grupo (Baileys groupMetadata).
 */
export async function isGroupAdmin(sock, groupJid, userJid) {
  if (!sock || typeof sock.groupMetadata !== 'function') return false;
  const g = String(groupJid || '').trim();
  const u = String(userJid || '').trim();
  if (!g.endsWith('@g.us') || !u) return false;
  try {
    const meta = await sock.groupMetadata(g);
    const parts = meta?.participants || [];
    const ul = localPart(u);
    for (const p of parts) {
      const ids = [
        p?.id,
        p?.jid,
        p?.phoneNumber,
        p?.participantPn,
        p?.participant_pn,
      ]
        .filter(Boolean)
        .map(String);
      const match = ids.some((id) => id === u || localPart(id) === ul);
      if (!match) continue;
      const admin = String(p?.admin || p?.isAdmin || '').toLowerCase();
      if (admin === 'admin' || admin === 'superadmin' || p?.admin === true) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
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
    const alternateJid = keyJid === jid
      ? normalizeMemberJid(messageKey?.remoteJidAlt || messageKey?.remote_jid_alt)
      : '';
    const userAliases = new Set([jid]);
    const cachedJid = alternateJid || await getCachedMemberAlias(sock, jid);
    if (cachedJid && cachedJid.endsWith('@lid') !== jid.endsWith('@lid')) userAliases.add(cachedJid);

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
        for (const participant of group.participants) {
          const jids = typeof participant === 'string' ? [participant] : [
            participant?.id, participant?.jid, participant?.lid, participant?.phoneNumber,
          ];
          if (jids.some((value) => userAliases.has(normalizeMemberJid(value)))) {
            return { ok: true, isMember: true };
          }
        }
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
    return {
      set: collectParticipantIds(meta?.participants || []),
      name: String(meta?.subject || meta?.name || groupJid).trim() || groupJid,
    };
  }

  async function getGroupMembers(sock, groupJid, funConfig = {}, { forceRefresh = false } = {}) {
    const g = String(groupJid || '').trim();
    if (!forceRefresh) {
      const ttl = getTtl(funConfig);
      const hit = cache.get(g);
      if (hit && Date.now() - hit.at < ttl) {
        return { set: hit.set, name: hit.name, cached: true };
      }
    }
    try {
      const data = await fetchGroup(sock, g);
      cache.set(g, { ...data, at: Date.now() });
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
      const { set, name } = await getGroupMembers(sock, g, funConfig, { forceRefresh });
      return {
        ok: true,
        isMember: participantMatches(set, u),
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
        const { set, name } = await getGroupMembers(sock, jid, funConfig, { forceRefresh });
        if (participantMatches(set, userJid)) {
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
