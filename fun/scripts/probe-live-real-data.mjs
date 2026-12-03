/**
 * Probe: Zen + lore (usa fixtures sintéticas e modo offline por padrão).
 * Para ler analytics.db real, exige --allow-real-data --group <groupJid>.
 * Para enviar prompts ao LLM, exige --live-llm (e valida endpoint loopback/allowlist).
 *
 * Uso:
 *   node fun/scripts/probe-live-real-data.mjs
 *   node fun/scripts/probe-live-real-data.mjs --allow-real-data --group 120363390006674987@g.us --live-llm
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { resolveFunConfig } from '../config.js';
import { createFlavorService } from '../llm/flavorService.js';
import { openaiChatComplete } from '../llm/openaiClient.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function normalizeGroupScope(rawGroup) {
  const trimmed = String(rawGroup || '').trim();
  if (!trimmed) return '';
  return trimmed.includes('@') ? trimmed : `${trimmed}@g.us`;
}

export function parseProbeArgs(argv = []) {
  const args = {
    allowRealData: false,
    liveLlm: false,
    allowRemoteHost: false,
    allowedHosts: [],
    group: '',
    baseUrl: '',
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--allow-real-data') {
      args.allowRealData = true;
    } else if (token === '--live-llm') {
      args.liveLlm = true;
    } else if (token === '--allow-remote-host') {
      args.allowRemoteHost = true;
    } else if (token === '--group' && argv[i + 1]) {
      args.group = normalizeGroupScope(argv[++i]);
    } else if (token.startsWith('--group=')) {
      args.group = normalizeGroupScope(token.slice('--group='.length));
    } else if (token === '--allow-host' && argv[i + 1]) {
      args.allowedHosts.push(String(argv[++i]).trim().toLowerCase());
    } else if (token.startsWith('--allow-host=')) {
      args.allowedHosts.push(String(token.slice('--allow-host='.length)).trim().toLowerCase());
    } else if (token === '--base-url' && argv[i + 1]) {
      args.baseUrl = String(argv[++i]).trim();
    } else if (token.startsWith('--base-url=')) {
      args.baseUrl = String(token.slice('--base-url='.length)).trim();
    }
  }

  args.allowedHosts = [...new Set(args.allowedHosts.filter(Boolean))];
  return args;
}

export function validateEndpointUrl(rawUrl, { allowRemoteHost = false, allowedHosts = [] } = {}) {
  let parsed;
  try {
    parsed = new URL(String(rawUrl || ''));
  } catch {
    throw new Error(`Endpoint inválido: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Protocolo não permitido para endpoint: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const isExplicitlyAllowed = allowedHosts.includes(host);
  if (!isLoopback && !isExplicitlyAllowed && !allowRemoteHost) {
    throw new Error(
      `Destino externo bloqueado por padrão (${host}). Use loopback, --allow-host ${host}, ou --allow-remote-host.`
    );
  }
  return parsed.toString();
}

export function validateProbeOptions(opts = {}) {
  if (opts.allowRealData && !normalizeGroupScope(opts.group)) {
    throw new Error('--allow-real-data exige --group <groupJid> explícito.');
  }
  if (opts.liveLlm) {
    validateEndpointUrl(opts.baseUrl, {
      allowRemoteHost: Boolean(opts.allowRemoteHost),
      allowedHosts: opts.allowedHosts || [],
    });
  }
}

/**
 * Liga o bloqueio de redirects HTTP enquanto uma seção `--live-llm` roda.
 *
 * `validateEndpointUrl` aprova o host do endpoint, mas um 307/308 reenvia método
 * e corpo para o `Location` — sem esta trava o probe poderia mandar dados reais
 * (lore de grupo, nomes) para um host não autorizado. O gate é do cliente LLM
 * (`openaiClient.js`, `redirect: 'error'`) e é restaurado no `finally`.
 *
 * @returns {() => void} restaura o valor anterior
 */
export function enableLiveLlmRedirectGuard(env = process.env) {
  const previous = env.FUN_LLM_DISALLOW_REDIRECTS;
  env.FUN_LLM_DISALLOW_REDIRECTS = '1';
  return () => {
    if (previous === undefined) delete env.FUN_LLM_DISALLOW_REDIRECTS;
    else env.FUN_LLM_DISALLOW_REDIRECTS = previous;
  };
}

export function createSyntheticFixtureData() {
  const scopeKey = 'synthetic-group-0001@g.us';
  const nameMap = new Map([
    ['synthetic-user-1@s.whatsapp.net', 'Alice Sintética'],
    ['synthetic-user-2@s.whatsapp.net', 'Bruno Teste'],
  ]);
  const facts = [
    {
      kind: 'meme',
      summary: 'Alice Sintética prometeu acordar cedo e apareceu só às 15h com café.',
      subjects_json: JSON.stringify(['synthetic-user-1@s.whatsapp.net']),
      score: 95,
      hits: 8,
    },
    {
      kind: 'habit',
      summary: 'Bruno Teste sempre aposta tudo no vermelho e perde na última rodada.',
      subjects_json: JSON.stringify(['synthetic-user-2@s.whatsapp.net']),
      score: 80,
      hits: 5,
    },
  ];
  const persona = {
    persona_text: 'Grupo fictício de teste com humor leve e zoeira amigável.',
    fact_count: facts.length,
  };
  const users = [
    { user_jid: 'synthetic-user-1@s.whatsapp.net', level: 7, xp: 1200, coins: 350, message_count: 42 },
    { user_jid: 'synthetic-user-2@s.whatsapp.net', level: 5, xp: 800, coins: 120, message_count: 27 },
  ];
  const profiles = [
    { user_jid: 'synthetic-user-1@s.whatsapp.net', nickname: 'Alice Sintética', bio: 'Café e código', title: 'Coruja', raw_note: 'fixture' },
  ];
  const marriages = [
    { user_jid: 'synthetic-user-1@s.whatsapp.net', partner_jid: 'synthetic-user-2@s.whatsapp.net' },
  ];
  const casino = [
    { user_jid: 'synthetic-user-2@s.whatsapp.net', wagered: 500, won: 100, lost: 400, games: 10 },
  ];
  return { scopeKey, facts, persona, users, profiles, marriages, casino, nameMap, source: 'synthetic' };
}

function parseSubjects(rawJson) {
  try {
    const a = JSON.parse(rawJson || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

export function buildLoreFromData(
  data,
  { limit, personaMax = 280, includeIdentity = false, includeCasino = false }
) {
  const { facts, persona, users, profiles, marriages, casino, nameMap } = data;
  const nameOf = (jid) =>
    nameMap.get(jid) || String(jid || '').split('@')[0]?.slice(-8) || '?';

  const lines = [
    '<group_lore>',
    'Regras: use só se encaixar; NUNCA troque autor; se não encaixar IGNORE.',
  ];
  if (persona?.persona_text) {
    lines.push(
      '',
      `Clima: ${String(persona.persona_text).replace(/\n+/g, ' · ').slice(0, personaMax)}`
    );
  }
  if (facts.length) {
    lines.push('', 'Fatos:');
    for (const f of facts.slice(0, limit)) {
      const who = parseSubjects(f.subjects_json)
        .map(nameOf)
        .filter(Boolean)
        .slice(0, 3)
        .join(', ');
      lines.push(`- [${f.kind}] (Autor: ${who || '?'}): ${String(f.summary).slice(0, 180)}`);
    }
  }
  if (includeIdentity) {
    if (profiles.length) {
      lines.push('', 'Identidades:');
      for (const p of profiles.slice(0, 10)) {
        const bits = [
          nameOf(p.user_jid),
          p.bio ? `bio=${p.bio}` : null,
          p.title ? `title=${p.title}` : null,
          p.raw_note ? `nota=${String(p.raw_note).slice(0, 100)}` : null,
        ].filter(Boolean);
        lines.push(`- ${bits.join(' · ')}`);
      }
    }
    if (users.length) {
      lines.push('', 'Níveis (só tom):');
      for (const u of users.slice(0, 8)) {
        lines.push(`- ${nameOf(u.user_jid)} nível ~${u.level}`);
      }
    }
    const seen = new Set();
    const pairs = [];
    for (const m of marriages) {
      const a = nameOf(m.user_jid);
      const b = nameOf(m.partner_jid);
      const k = [a, b].sort().join('|');
      if (seen.has(k)) continue;
      seen.add(k);
      pairs.push(`${a} ⚭ ${b}`);
    }
    if (pairs.length) {
      lines.push('', 'Casamentos:', ...pairs.map((p) => `- ${p}`));
    }
  }
  if (includeCasino && casino.length) {
    lines.push('', 'Cassino (só tom — NÃO cite números de saldo/aposta no texto):');
    for (const c of casino.slice(0, 6)) {
      const net = Number(c.won) - Number(c.lost);
      lines.push(
        `- ${nameOf(c.user_jid)}: ${net >= 0 ? 'mais no azul que no vermelho' : 'sangrando no cassino'} (${c.games} jogos)`
      );
    }
  }
  lines.push('</group_lore>');
  return lines.join('\n');
}

function loadRealDataFromDb(analyticsPath, scopeKey) {
  const db = new Database(analyticsPath, { readonly: true, fileMustExist: true });
  try {
    const facts = db
      .prepare(
        `SELECT kind, summary, subjects_json, score, hits
         FROM fun_group_memories WHERE scope_key = ?
         ORDER BY score DESC, hits DESC, last_seen_at DESC LIMIT 40`
      )
      .all(scopeKey);
    const persona = db
      .prepare(`SELECT persona_text, fact_count FROM fun_group_persona WHERE scope_key = ?`)
      .get(scopeKey);
    const users = db
      .prepare(
        `SELECT user_jid, level, xp, coins, message_count
         FROM fun_user_stats WHERE scope_key = ?
         ORDER BY xp DESC LIMIT 15`
      )
      .all(scopeKey);
    const profiles = db
      .prepare(
        `SELECT user_jid, nickname, bio, title, raw_note
         FROM fun_user_profiles WHERE scope_key = ? LIMIT 20`
      )
      .all(scopeKey);
    const marriages = db
      .prepare(`SELECT user_jid, partner_jid FROM fun_marriages WHERE scope_key = ? LIMIT 12`)
      .all(scopeKey);
    const casino = db
      .prepare(
        `SELECT user_jid, wagered, won, lost, games
         FROM fun_casino_stats WHERE scope_key = ?
         ORDER BY lost DESC LIMIT 10`
      )
      .all(scopeKey);

    const nameMap = new Map();
    for (const c of db.prepare(`SELECT jid, display_name FROM contact_profiles`).all()) {
      if (c.display_name) nameMap.set(c.jid, c.display_name);
    }
    for (const p of profiles) {
      if (p.nickname) nameMap.set(p.user_jid, p.nickname);
    }

    return { scopeKey, facts, persona, users, profiles, marriages, casino, nameMap, source: 'analytics.db' };
  } finally {
    db.close();
  }
}

export async function runLiveRealDataProbe(options = {}) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const configPath = path.join(root, 'fun', 'config.user.json');
  const raw = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  const cfg = resolveFunConfig(raw);
  const baseUrl = options.baseUrl || cfg.zenBaseUrl;

  validateProbeOptions({
    ...options,
    baseUrl,
  });

  const dataDir = cfg.dataDir || path.join(root, 'data', 'fun');
  const analyticsPath = path.join(dataDir, 'analytics.db');
  const data = options.allowRealData
    ? loadRealDataFromDb(analyticsPath, normalizeGroupScope(options.group))
    : createSyntheticFixtureData();

  const loreA = buildLoreFromData(data, { limit: 4, personaMax: 280 });
  const loreB = buildLoreFromData(data, { limit: 12, personaMax: 450 });
  const loreC = buildLoreFromData(data, {
    limit: 24,
    personaMax: 900,
    includeIdentity: true,
    includeCasino: true,
  });

  const nameOf = (jid) =>
    data.nameMap.get(jid) || String(jid || '').split('@')[0]?.slice(-8) || '?';
  const topUser = data.users[0];
  const factAuthor = parseSubjects(data.facts[0]?.subjects_json)[0];
  const focusName = factAuthor ? nameOf(factAuthor) : (topUser ? nameOf(topUser.user_jid) : 'Fulano');

  const scenarios = [
    {
      key: 'level_up',
      varsBase: { level: topUser?.level || 7, user: focusName, scopeKey: data.scopeKey },
    },
    {
      key: 'ship',
      varsBase: {
        a: data.users[0] ? nameOf(data.users[0].user_jid) : 'Alice',
        b: data.users[1] ? nameOf(data.users[1].user_jid) : 'Bruno',
        percent: 73,
        label: 'Tá rolando algo',
        scopeKey: data.scopeKey,
      },
    },
  ];

  if (!options.liveLlm) {
    return {
      mode: 'synthetic-offline',
      source: data.source,
      scopeKey: data.scopeKey,
      focusName,
      loreSizes: { A_prod4: loreA.length, B_mid12: loreB.length, C_fat24: loreC.length },
      scenarios: scenarios.map((s) => s.key),
      liveSent: false,
    };
  }

  // Modo live: nenhum redirect HTTP é seguido até o fim do probe.
  const restoreRedirectGuard = enableLiveLlmRedirectGuard();
  try {
    await openaiChatComplete({
      baseUrl,
      model: cfg.zenModel,
      system: 'Responda só a palavra ok',
      prompt: 'ping',
      timeoutMs: 45_000,
      maxTokens: 32,
      sendSamplingParams: false,
      disallowRedirects: true,
    });

    const flavor = createFlavorService({
      getConfig: () => ({ ...cfg, zenBaseUrl: baseUrl }),
      allowLiveLlm: true,
    });

    const results = [];
    for (const sc of scenarios) {
      const vars = { ...sc.varsBase, groupLore: loreB };
      const text = await flavor.italicLine(sc.key, vars);
      results.push({ scenario: sc.key, provider: flavor.lastProvider?.() || '?', text });
    }

    return {
      mode: 'live',
      source: data.source,
      scopeKey: data.scopeKey,
      focusName,
      loreSizes: { A_prod4: loreA.length, B_mid12: loreB.length, C_fat24: loreC.length },
      results,
      liveSent: true,
    };
  } finally {
    restoreRedirectGuard();
  }
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseProbeArgs(process.argv.slice(2));
  const summary = await runLiveRealDataProbe(args);
  console.log('=== PROBE LIVE REAL DATA ===');
  console.log(JSON.stringify(summary, null, 2));
}
