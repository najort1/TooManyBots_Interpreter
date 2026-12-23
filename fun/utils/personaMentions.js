// Cache apenas de usernames. A lista de membros é consultada de novo antes
// de cada marcação e de cada resolução de alvo de comando.
const caches = new WeakMap();
const validJid = jid => /^\d{8,20}@(lid|s\.whatsapp\.net)$/.test(jid);
const normalize = value => String(value || '').trim().replace(/^@/, '').normalize('NFC').toLowerCase();
const validUsername = value => typeof value === 'string' && /^[\w.]{3,35}$/.test(value) && /[a-z]/i.test(value);

async function optionalLookup(query) {
  let timer;
  try {
    return await Promise.race([
      query(),
      new Promise(resolve => { timer = setTimeout(resolve, 2500); }),
    ]);
  } catch {
    // Um cliente sem suporte a usernames ainda pode enviar o texto normal.
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

async function members({ sock, groupJid, identityMap, fresh = false }) {
  if (!sock?.groupMetadata || !groupJid?.endsWith('@g.us')) return [];
  const meta = await optionalLookup(() => sock.groupMetadata(groupJid));
  if (!Array.isArray(meta?.participants)) return [];
  const participants = meta.participants.filter(p => validJid(p?.id) || validJid(p?.lid));
  identityMap?.learnFromGroupParticipants?.(participants);
  let cache = caches.get(sock);
  if (!cache) caches.set(sock, cache = new Map());
  const rows = participants.map(p => {
    const raw = validJid(p.lid) ? p.lid : p.id;
    const jid = identityMap ? identityMap.resolve(raw) : raw;
    const aliases = new Set([jid, p.id, p.lid, p.phoneNumber, p.jid].filter(id =>
      validJid(id) && (!identityMap || identityMap.resolve(id) === jid)));
    const cached = cache.get(jid);
    const username = normalize(p.username);
    return {
      jid, aliases, names: [p.name, p.notify, p.verifiedName],
      username: validUsername(username) ? username
        : !fresh && cached?.expires > Date.now() ? cached.username : undefined,
    };
  }).filter(row => validJid(row.jid));
  const missing = rows.filter(row => row.username === undefined);
  if (missing.length && typeof sock.fetchUsernames === 'function') {
    const result = await optionalLookup(() => sock.fetchUsernames(...missing.map(row => row.jid)));
    const names = new Map((Array.isArray(result) ? result : []).map(r => [r?.id, normalize(r?.username)]));
    for (const row of missing) {
      const name = [...row.aliases].map(id => names.get(id)).find(validUsername);
      row.username = name || '';
      cache.delete(row.jid);
      cache.set(row.jid, { username: row.username, expires: Date.now() + (name ? 60_000 : 15_000) });
      if (cache.size > 2048) cache.delete(cache.keys().next().value);
    }
  }
  return rows;
}

export async function getGroupUsernames(options) {
  const rows = await members(options);
  return new Map(rows.filter(row => row.username).map(row => [row.jid, row.username]));
}

// Em comandos com saldo nunca consultar o cache nem recorrer a nomes parciais.
export async function resolveGroupHandle(options, handle, nameQuery, contacts) {
  const rows = await members({ ...options, fresh: true });
  const matches = rows.filter(row => row.username === normalize(handle));
  // Preserva a sintaxe legada de nomes compostos (@Anjo Azul). Uma colisão
  // entre o nome composto e o username de outro membro precisa de menção nativa.
  if (nameQuery.includes(' ')) {
    const names = new Map(contacts.map(c => [c.jid, c.name || c.displayName]));
    const byName = rows.filter(row =>
      [...row.names, ...[...row.aliases].map(id => names.get(id))].some(name => normalize(name) === normalize(nameQuery)));
    if (byName.length !== 1 || matches.some(row => row.jid !== byName[0].jid)) return null;
    return { jid: byName[0].jid, via: 'group-name' };
  }
  return matches.length === 1 ? { jid: matches[0].jid, via: 'username' } : null;
}

export async function resolvePersonaMentions(options) {
  const { text, getContactDisplayName, groupJid, mentionedUsersMap } = options;
  const mentions = new Set();
  if (options.mentionUsers === false || !text?.includes('@')) return { text, mentions: [] };
  const labels = new Map();
  function register(label, jid) {
    const key = normalize(label);
    if (!key || key.length > 80) return;
    labels.set(key, labels.has(key) && labels.get(key) !== jid ? null : jid);
  }
  for (const { jid, aliases, names, username } of await members(options)) {
    register(username, jid);
    for (const alias of aliases) {
      register(alias.split('@')[0], jid);
      const info = mentionedUsersMap?.get?.(alias);
      names.push(info?.displayName, info?.nickname);
    }
    names.push(getContactDisplayName?.(jid, groupJid));
    for (const name of names) {
      if (/\p{L}/u.test(name || '')) register(name, jid);
    }
  }
  // Tenta primeiro o nome composto mais longo. Nunca casa parte de um
  // username pontuado ou endereço de e-mail.
  const result = text.replace(/(?<![\p{L}\p{N}_.@])@[\p{L}\p{M}\p{N}_-]+(?:\.[\p{L}\p{M}\p{N}_-]+)*(?: [\p{L}\p{M}\p{N}_-]+){0,7}/gu, token => {
    let part = token;
    while (part) {
      const key = normalize(part);
      if (labels.has(key)) {
        const jid = labels.get(key);
        if (!jid || (!mentions.has(jid) && mentions.size >= 5)) return token;
        mentions.add(jid);
        return '@' + jid.split('@')[0] + token.slice(part.length);
      }
      part = part.substring(0, part.lastIndexOf(' '));
    }
    return token;
  });
  return { text: result, mentions: [...mentions] };
}
