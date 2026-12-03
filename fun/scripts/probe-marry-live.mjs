/**
 * Probe: marry_propose / marry_accept / marry_mutual (usa fixtures sintéticas e modo offline por padrão).
 * Para ler analytics.db real, exige --allow-real-data --group <groupJid>.
 * Para enviar prompts ao LLM, exige --live-llm (e valida endpoint loopback/allowlist).
 *
 * Uso:
 *   node fun/scripts/probe-marry-live.mjs
 *   node fun/scripts/probe-marry-live.mjs --allow-real-data --group 120363390006674987@g.us --live-llm
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';
import { resolveFunConfig } from '../config.js';
import { createFlavorService } from '../llm/flavorService.js';
import { withGroupLore } from '../utils/flavorLore.js';
import { openaiChatComplete } from '../llm/openaiClient.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function normalizeGroupScope(rawGroup) {
  const trimmed = String(rawGroup || '').trim();
  if (!trimmed) return '';
  return trimmed.includes('@') ? trimmed : `${trimmed}@g.us`;
}

export function parseMarryProbeArgs(argv = []) {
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

export function validateMarryProbeOptions(opts = {}) {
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
 * Liga o bloqueio de redirects HTTP enquanto a seção `--live-llm` roda.
 *
 * O endpoint validado é o do host loopback/allowlist, mas um 307/308 reenvia
 * método e corpo para o `Location`. Sem esta trava, dados reais de casal/lore
 * poderiam chegar a um host não autorizado. Restaurado no `finally`.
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

export function createSyntheticMarryFixture() {
  const scopeKey = 'synthetic-group-0001@g.us';
  const aJid = 'synthetic-user-1@s.whatsapp.net';
  const bJid = 'synthetic-user-2@s.whatsapp.net';
  const nameMap = new Map([
    [aJid, 'Alice Sintética'],
    [bJid, 'Bruno Teste'],
  ]);
  const facts = [
    {
      kind: 'meme',
      summary: 'Alice Sintética e Bruno Teste sempre dividem o mesmo combo de café.',
      subjects_json: JSON.stringify([aJid, bJid]),
      score: 90,
      hits: 6,
    },
  ];
  const persona = { persona_text: 'Grupo fictício de teste para validação de lore de casamento.' };
  return { scopeKey, aJid, bJid, facts, persona, nameMap, source: 'synthetic' };
}

function parseSubjects(raw) {
  try {
    const a = JSON.parse(raw || '[]');
    return Array.isArray(a) ? a : [];
  } catch {
    return [];
  }
}

export function buildMarryLore(data, userJids, limit = 8) {
  const { facts, persona, nameMap } = data;
  const nameOf = (jid) =>
    nameMap.get(jid) || String(jid || '').split('@')[0]?.slice(-10) || '?';
  const want = new Set(userJids.map(String));
  const scored = facts
    .map((f) => {
      let boost = 0;
      for (const s of parseSubjects(f.subjects_json)) {
        if (want.has(s)) boost += 25;
      }
      return { f, rank: Number(f.score) + boost + Math.min(20, Number(f.hits) || 0) };
    })
    .sort((x, y) => y.rank - x.rank)
    .slice(0, limit);

  const lines = [
    '<group_lore>',
    'Regras: use só se encaixar; NUNCA troque autor; se não encaixar IGNORE.',
  ];
  if (persona?.persona_text) {
    lines.push('', `Clima: ${String(persona.persona_text).replace(/\n+/g, ' · ').slice(0, 450)}`);
  }
  if (scored.length) {
    lines.push('', 'Fatos:');
    for (const { f } of scored) {
      const who = parseSubjects(f.subjects_json).map(nameOf).filter(Boolean).slice(0, 3).join(', ');
      lines.push(`- [${f.kind}] (Autor: ${who || '?'}): ${f.summary}`);
    }
  }
  lines.push('</group_lore>');
  return lines.join('\n');
}

function loadRealMarryData(analyticsPath, scopeKey) {
  const db = new Database(analyticsPath, { readonly: true, fileMustExist: true });
  try {
    const nameMap = new Map();
    for (const c of db.prepare(`SELECT jid, display_name FROM contact_profiles`).all()) {
      if (c.display_name) nameMap.set(c.jid, c.display_name);
    }
    for (const p of db
      .prepare(`SELECT user_jid, nickname FROM fun_user_profiles WHERE scope_key = ? AND nickname != ''`)
      .all(scopeKey)) {
      if (p.nickname) nameMap.set(p.user_jid, p.nickname);
    }

    const marriages = db
      .prepare(`SELECT user_jid, partner_jid FROM fun_marriages WHERE scope_key = ? LIMIT 20`)
      .all(scopeKey);
    let aJid = marriages[0]?.user_jid;
    let bJid = marriages[0]?.partner_jid;
    if (!aJid || !bJid) {
      const top = db
        .prepare(`SELECT user_jid FROM fun_user_stats WHERE scope_key = ? ORDER BY xp DESC LIMIT 2`)
        .all(scopeKey);
      aJid = top[0]?.user_jid || 'user-a@s.whatsapp.net';
      bJid = top[1]?.user_jid || 'user-b@s.whatsapp.net';
    }

    const facts = db
      .prepare(
        `SELECT kind, summary, subjects_json, score, hits
         FROM fun_group_memories WHERE scope_key = ?
         ORDER BY score DESC, hits DESC LIMIT 24`
      )
      .all(scopeKey);
    const persona = db
      .prepare(`SELECT persona_text FROM fun_group_persona WHERE scope_key = ?`)
      .get(scopeKey);

    return { scopeKey, aJid, bJid, facts, persona, nameMap, source: 'analytics.db' };
  } finally {
    db.close();
  }
}

export async function runMarryLiveProbe(options = {}) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const configPath = path.join(root, 'fun', 'config.user.json');
  const raw = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8')) : {};
  const cfg = resolveFunConfig(raw);
  const baseUrl = options.baseUrl || cfg.zenBaseUrl;

  validateMarryProbeOptions({
    ...options,
    baseUrl,
  });

  const analyticsPath = path.join(cfg.dataDir || path.join(root, 'data', 'fun'), 'analytics.db');
  const data = options.allowRealData
    ? loadRealMarryData(analyticsPath, normalizeGroupScope(options.group))
    : createSyntheticMarryFixture();

  const nameOf = (jid) =>
    data.nameMap.get(jid) || String(jid || '').split('@')[0]?.slice(-10) || '?';
  const me = nameOf(data.aJid);
  const other = nameOf(data.bJid);
  const lore = buildMarryLore(data, [data.aJid, data.bJid], 8);

  const scenarios = [
    { key: 'marry_propose', vars: { me, other } },
    { key: 'marry_accept', vars: { a: me, b: other } },
    { key: 'marry_mutual', vars: { a: me, b: other } },
  ];

  if (!options.liveLlm) {
    return {
      mode: 'synthetic-offline',
      source: data.source,
      scopeKey: data.scopeKey,
      me,
      other,
      loreLength: lore.length,
      scenarios: scenarios.map((s) => s.key),
      liveSent: false,
    };
  }

  const restoreRedirectGuard = enableLiveLlmRedirectGuard();
  try {
    await openaiChatComplete({
      baseUrl,
      model: cfg.zenModel,
      system: 'Responda só: ok',
      prompt: 'ping',
      timeoutMs: 30_000,
      maxTokens: 16,
      sendSamplingParams: false,
      disallowRedirects: true,
    });

    const flavor = createFlavorService({
      getConfig: () => ({ ...cfg, zenBaseUrl: baseUrl }),
      allowLiveLlm: true,
    });

    const results = [];
    for (const sc of scenarios) {
      const vars = withGroupLore(sc.vars, { scopeKey: data.scopeKey });
      vars.groupLore = lore;
      const text = await flavor.italicLine(sc.key, vars);
      results.push({ scenario: sc.key, provider: flavor.lastProvider?.() || '?', text });
    }

    return {
      mode: 'live',
      source: data.source,
      scopeKey: data.scopeKey,
      me,
      other,
      loreLength: lore.length,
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
  const args = parseMarryProbeArgs(process.argv.slice(2));
  const summary = await runMarryLiveProbe(args);
  console.log('=== MARRY PROBE ===');
  console.log(JSON.stringify(summary, null, 2));
}
