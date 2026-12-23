import { readFileSync } from 'node:fs';
import { DECISION_TOOLS, executeDecisionTool } from './personaDecisionMemory.js';
import { formatHelp, resolveHelpTarget } from '../formatters/helpGuide.js';
import { getReactionKind, normalizeReactionAction } from './reactionMediaService.js';
import { resolveStickerPath, STICKER_SLUGS } from './personaStickerCatalog.js';
import {
  EMOJI_RE,
  claimTokensForPersonaTool,
  hasPersonaToolInvitation,
} from './personaToolProtocol.js';
import { imageBufferToSticker } from '../utils/stickerConvert.js';
import { formatDatedFact } from '../utils/factTemporalContext.js';
import { isLoreRemovalConfirmation } from '../utils/retractionIntent.js';

const VIRTUAL_RUSSIAN_ACTOR = '__persona_virtual_russian__';

const VALID_LORE_KINDS = new Set([
  'running_gag',
  'rivalry',
  'catchphrase',
  'epic_fail',
  'ship_lore',
  'nickname',
  'event',
]);

const LORE_KIND_ALIASES = Object.freeze({
  piada: 'running_gag',
  mico: 'epic_fail',
  apelido: 'nickname',
  bordao: 'catchphrase',
  'bordão': 'catchphrase',
  rivalidade: 'rivalry',
  ship: 'ship_lore',
  fofoca: 'event',
});

const STOPWORDS = new Set([
  'que', 'com', 'nao', 'não', 'por', 'pra', 'para', 'mas', 'uma', 'uns', 'umas',
  'tem', 'foi', 'vai', 'ele', 'ela', 'eles', 'elas', 'meu', 'minha', 'seu', 'sua',
  'isso', 'esse', 'essa', 'este', 'esta', 'aqui', 'onde', 'como',
]);

function stripDiacritics(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function clean(value, max = 240) {
  return String(value || '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);
}

function resolveTarget(ctx, raw) {
  const kind = String(raw || 'author').toLowerCase();
  if (kind === 'author') return ctx.authorJid || '';
  if (kind === 'quoted') return ctx.quotedParticipant || '';
  if (kind === 'mentioned') return Array.isArray(ctx.mentionedJids) ? ctx.mentionedJids[0] || '' : '';
  return '';
}

function labelOf(ctx, jid) {
  return clean(ctx.getContactDisplayName?.(jid) || String(jid || '').split('@')[0] || 'alguém', 60);
}

function resolveShipTargets(ctx, raw) {
  const mode = String(raw || 'auto').toLowerCase();
  const mentioned = Array.isArray(ctx.mentionedJids) ? ctx.mentionedJids.filter(Boolean) : [];
  const quoted = String(ctx.quotedParticipant || '').trim();
  const author = String(ctx.authorJid || '').trim();
  if (mode === 'mentioned_pair' && mentioned.length >= 2) return [mentioned[0], mentioned[1]];
  if (mode === 'author_and_mentioned' && author && mentioned[0]) return [author, mentioned[0]];
  if (mode === 'author_and_quoted' && author && quoted) return [author, quoted];
  if (mode !== 'auto') return [];
  if (mentioned.length >= 2) return [mentioned[0], mentioned[1]];
  if (author && mentioned[0]) return [author, mentioned[0]];
  if (author && quoted) return [author, quoted];
  return [];
}

function shipBar(percent) {
  const filled = Math.max(0, Math.min(10, Math.round((Number(percent) || 0) / 10)));
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

export function createPersonaToolExecutor({
  chaosService,
  newsService = null,
  groupMemoryService = null,
  memoryRepository = null,
  tarotService = null,
  relationshipService = null,
  dailyChallengeService = null,
  reactionMediaService = null,
  personaRecentMessageRepository = null,
  decisionRepository,
  personaIdentityService = null,
  journalMessageRepository = null,
  getContactDisplayName = null,
} = {}) {
  if (!chaosService) throw new Error('[fun/personaToolExecutor] chaosService required');

  const cooldowns = new Map();

  function inCooldown(scopeKey, now, funConfig) {
    const cooldownMs = Math.max(5_000, Number(funConfig?.personaToolCooldownMs) || 45_000);
    const until = cooldowns.get(scopeKey) || 0;
    if (until > now) return Math.ceil((until - now) / 1000);
    cooldowns.set(scopeKey, now + cooldownMs);
    return 0;
  }

  async function execute(call, ctx = {}) {
    const name = String(call?.name || '');
    const args = call?.arguments || {};
    const scopeKey = String(ctx.scopeKey || '');
    const now = Number(ctx.now) || Date.now();
    const base = { tool: name, ok: false, text: '', dispatchActions: [], claimTokens: [] };
    const cooldownScopeKey = `${scopeKey}:${name}`;
    if (!scopeKey.endsWith('@g.us')) return { ...base, reason: 'group-only', text: 'Isso só rola no grupo.' };

    if (Object.hasOwn(DECISION_TOOLS, name)) {
      return { ...base, ...executeDecisionTool(name, args, ctx, decisionRepository) };
    }
    if (name === 'help') {
      const topic = clean(args.topic, 60);
      const resolved = resolveHelpTarget(topic);
      return {
        ...base,
        ok: true,
        text: formatHelp(ctx.funConfig?.prefix || '/', resolved || topic, false),
        topic: resolved,
      };
    }

    if (name === 'group_status') {
      const hour = Number(ctx.funConfig?.groupNewsHour ?? 23);
      const minute = String(Number(ctx.funConfig?.groupNewsMinute ?? 59)).padStart(2, '0');
      const running = chaosService.getRussian?.(scopeKey, ctx.funConfig, now);
      const journalEnabled = newsService?.enabled?.(ctx.funConfig) !== false;
      return {
        ...base,
        ok: true,
        text: [
          `📰 Jornal automático: ${journalEnabled ? `*${hour}:${minute}*` : 'desligado'}.`,
          running ? `☠️ Roleta aberta: *${running.remaining}/${running.chambers}* câmaras.` : '☠️ Nenhuma roleta aberta agora.',
        ].join('\n'),
      };
    }

    if (name === 'recent_conversation') {
      const messages = personaRecentMessageRepository?.listRecentBefore?.(scopeKey, {
        beforeAt: now + 1,
        windowMs: Number(ctx.funConfig?.personaImmediateContextWindowMs) || 6 * 60 * 60_000,
        limit: 20,
      }) || [];
      const query = clean(args.query || '', 120).toLowerCase();
      const matches = messages.filter((message) => !query || String(message.text || '').toLowerCase().includes(query)).slice(-10);
      return {
        ...base,
        ok: true,
        text: matches.length
          ? matches.map((message) => `${clean(message.authorLabel || 'membro', 60)}: ${clean(message.text, 400)}`).join('\n')
          : 'Não achei conversa recente sobre isso.',
        summary: matches.length ? `Encontrei ${matches.length} mensagens recentes.` : 'Nenhuma mensagem recente encontrada.',
        data: matches,
      };
    }

    if (name === 'search_messages') {
      const query = clean(args.query || '', 120);
      const authorMode = ['author', 'mentioned', 'quoted'].includes(String(args.author || ''))
        ? String(args.author)
        : '';
      if (!query && !authorMode) {
        return {
          ...base,
          reason: 'missing-criteria',
          text: 'Me dá pelo menos um critério: um termo de busca ou um alvo (minha menção, reply ou você).',
        };
      }
      if (!journalMessageRepository?.listBetween) {
        return {
          ...base,
          reason: 'unavailable',
          text: 'Não consegui folhear o arquivo de conversas do grupo agora.',
        };
      }
      const retentionDays = Math.max(
        1,
        Number(ctx.funConfig?.groupNewsMessageRetentionDays) || 3
      );
      const since = now - retentionDays * 24 * 60 * 60_000;
      // Busca honesta pelo máximo da janela; o filtro de humanos/termo é em JS,
      // porque a fonte é o mesmo jornal que poda mensagens antigas por retenção.
      const window = journalMessageRepository.listBetween(scopeKey, { since, until: now + 1, limit: 300, order: 'desc' });
      const humanMessages = window.filter((message) => String(message.source || '') === 'human');

      let targetJid = '';
      if (authorMode) {
        targetJid = resolveTarget(ctx, authorMode);
        if (!targetJid) {
          return {
            ...base,
            reason: 'missing-target',
            text: 'Não identifiquei o autor: mencione a pessoa, responda a mensagem dela ou peça sobre você.',
          };
        }
      }

      const queryNorm = stripDiacritics(query);
      const queryTokens = queryNorm.split(/\W+/).filter((token) => token.length >= 3 && !STOPWORDS.has(token));
      const matches = humanMessages.filter((message) => {
        if (targetJid && String(message.authorJid || '') !== targetJid) return false;
        if (!queryNorm) return true;
        const textNorm = stripDiacritics(message.text);
        if (textNorm.includes(queryNorm)) return true;
        return queryTokens.length > 0 && queryTokens.every((token) => textNorm.includes(token));
      });

      const userLimit = Math.max(1, Math.min(20, Math.floor(Number(args.limit)) || 10));
      const recent = matches.slice(0, userLimit);
      const displayName = (jid) =>
        clean(ctx.getContactDisplayName?.(jid) || getContactDisplayName?.(jid) || jid, 60);
      const data = recent.map((message) => ({
        authorJid: message.authorJid,
        authorLabel: displayName(message.authorJid),
        text: clean(message.text, 400),
        occurredAt: Number(message.occurredAt) || 0,
      }));

      if (!data.length) {
        return {
          ...base,
          ok: false,
          reason: 'no-results',
          text: `Não achei nada com esse critério na janela de ~${retentionDays} dias do jornal do grupo.`,
          summary: `Nada encontrado na janela de ~${retentionDays} dias com esse critério.`,
          data: [],
        };
      }

      return {
        ...base,
        ok: true,
        text: data
          .map((item) => `${clean(item.authorLabel, 60)}: ${clean(item.text, 400)}`)
          .join('\n'),
        summary: `Encontrei ${matches.length} mensagens de humanos na janela de ~${retentionDays} dias (mostro até ${data.length}).`,
        data,
      };
    }

    if (name === 'group_identity') {
      const identity = personaIdentityService?.get?.(scopeKey) || {};
      const details = [
        identity.botName && `Nome: ${clean(identity.botName, 80)}`,
        identity.botAliases?.length && `Apelidos: ${identity.botAliases.join(', ')}`,
        identity.botRole && `Papel: ${clean(identity.botRole, 240)}`,
        identity.botTraits?.length && `Traços: ${identity.botTraits.join(', ')}`,
        identity.groupLoreSummary && `Lore: ${clean(identity.groupLoreSummary, 800)}`,
      ].filter(Boolean);
      return { ...base, ok: true, text: details.length ? details.join('\n') : 'Ainda não tenho uma identidade configurada neste grupo.', data: identity };
    }

    if (name === 'lore') {
      const rawQuery = clean(args.query || '', 120);
      const repo = memoryRepository || groupMemoryService?.memoryRepository;
      let matches = [];
      if (!rawQuery) {
        matches = repo?.listFacts?.(scopeKey, { limit: 5 }) || [];
      } else {
        const normQuery = stripDiacritics(rawQuery);
        const tokens = normQuery.split(/\W+/).filter((x) => x.length >= 3);
        const facts = repo?.listFacts?.(scopeKey, { limit: 50, minScore: 0 }) || [];
        matches = facts.filter((fact) => {
          const normSummary = stripDiacritics(fact.summary);
          if (normQuery && normSummary.includes(normQuery)) return true;
          return tokens.length > 0 && tokens.some((token) => normSummary.includes(token));
        }).slice(0, 5);
      }
      return {
        ...base,
        ok: true,
        text: matches.length
          ? [
              '🧠 *Lore lembrada*',
              ...matches.map((fact) =>
                `• [id: ${fact.id}] ${formatDatedFact(fact, clean(fact.summary, 180), ctx.funConfig?.worldTimezone)}`
              ),
            ].join('\n')
          : 'Não achei um fato de lore confiável sobre isso por aqui.',
        summary: matches.length
          ? 'Fatos encontrados na lore:\n' + matches.map((f) => '• [id: ' + f.id + '] ' + clean(f.summary, 120)).join('\n')
          : 'Nenhum fato encontrado na lore.',
        data: matches,
      };
    }

    if (name === 'lore_add') {
      const summary = clean(args.summary, 240);
      if (!summary) {
        return { ...base, ok: false, reason: 'missing-summary', text: 'Preciso de um resumo do que adicionar à lore.' };
      }
      const rawKind = String(args.kind || '').trim().toLowerCase();
      const kind = LORE_KIND_ALIASES[rawKind] || (VALID_LORE_KINDS.has(rawKind) ? rawKind : 'event');
      const subjects = [...new Set([
        ...(Array.isArray(ctx.mentionedJids) ? ctx.mentionedJids : []),
        ctx.quotedParticipant,
      ].filter(Boolean))];
      const repo = memoryRepository || groupMemoryService?.memoryRepository;
      if (!repo?.insertFact) {
        return { ...base, ok: false, reason: 'unavailable', text: 'Não consigo acessar a memória do grupo agora.' };
      }
      const fact = repo.insertFact({
        scopeKey,
        kind,
        summary,
        subjects,
        source: 'persona',
        now,
      });
      if (!fact) {
        return { ...base, ok: false, reason: 'insert-failed', text: 'Não foi possível adicionar o fato à lore.' };
      }
      if (typeof repo.pruneToCapWithMemberQuota === 'function') {
        repo.pruneToCapWithMemberQuota(scopeKey, ctx.funConfig?.memoryMaxFacts || 120);
      } else if (typeof repo.pruneToCap === 'function') {
        repo.pruneToCap(scopeKey, ctx.funConfig?.memoryMaxFacts || 120);
      }
      groupMemoryService?.invalidatePersonaCache?.(scopeKey);
      return {
        ...base,
        ok: true,
        text: `Fato adicionado à lore do grupo (id: ${fact.id}): "${fact.summary}"`,
        summary: `Adicionou à lore: "${clean(fact.summary, 80)}"`,
        data: fact,
      };
    }

    if (name === 'lore_update') {
      const repo = memoryRepository || groupMemoryService?.memoryRepository;
      let targetFact = null;
      if (args.id) {
        const found = repo?.getFact?.(args.id);
        if (!found || found.scopeKey !== scopeKey) {
          return {
            ...base,
            ok: false,
            reason: 'not-found',
            text: 'Não encontrei nenhum fato correspondente na lore para atualizar.',
          };
        }
        targetFact = found;
      } else {
        const query = clean(args.query, 120);
        if (!query) {
          return {
            ...base,
            ok: false,
            reason: 'missing-target',
            text: 'Informe o ID ou um termo de busca para localizar o fato que deseja atualizar.',
          };
        }
        const matches = groupMemoryService?.findMatchingFacts?.(scopeKey, query) || [];
        if (matches.length > 0) {
          targetFact = matches[0];
        } else if (!groupMemoryService?.findMatchingFacts && repo?.listFacts) {
          const qNorm = stripDiacritics(query);
          const all = repo.listFacts(scopeKey, { limit: 100, minScore: 0 }) || [];
          targetFact = all.find((f) =>
            stripDiacritics(f.summary).includes(qNorm) ||
            (f.id && String(f.id).toLowerCase().startsWith(qNorm))
          ) || null;
        }
        if (!targetFact) {
          return {
            ...base,
            ok: false,
            reason: 'not-found',
            text: 'Não encontrei nenhum fato correspondente na lore para atualizar.',
          };
        }
      }

      const summary = clean(args.summary, 240);
      if (!summary) {
        return { ...base, ok: false, reason: 'missing-summary', text: 'Preciso do novo resumo para atualizar a lore.' };
      }
      if (!repo?.updateFactSummary) {
        return { ...base, ok: false, reason: 'unavailable', text: 'Não consigo atualizar a memória do grupo agora.' };
      }
      const updated = repo.updateFactSummary(targetFact.id, scopeKey, summary);
      if (!updated) {
        return { ...base, ok: false, reason: 'update-failed', text: 'Não foi possível atualizar o fato na lore.' };
      }
      groupMemoryService?.invalidatePersonaCache?.(scopeKey);
      return {
        ...base,
        ok: true,
        text: `Fato da lore atualizado (id: ${targetFact.id}): "${updated.summary}"`,
        summary: `Atualizou fato da lore: "${clean(updated.summary, 80)}"`,
        data: updated,
      };
    }

    if (name === 'lore_remove') {
      if (isLoreRemovalConfirmation(ctx.text, { includeAcknowledgments: true })) {
        return {
          ...base,
          reason: 'lore-preview-required',
          text: 'Faça um novo pedido de exclusão com o assunto e cite a prévia para confirmar.',
        };
      }
      const repo = memoryRepository || groupMemoryService?.memoryRepository;
      if (args.id) {
        const factId = String(args.id || '').trim();
        const existing = repo?.getFact?.(factId);
        if (!existing || existing.scopeKey !== scopeKey) {
          const recent = groupMemoryService?.findRecentRemoval?.(scopeKey, factId);
          if (recent) {
            return {
              ...base,
              ok: true,
              text: `Fato ${factId} já foi removido da lore agora há pouco.`,
              summary: `Removeu fato ${factId} da lore (já removido recentemente)`,
            };
          }
          return {
            ...base,
            ok: false,
            reason: 'not-found',
            text: 'Fato não encontrado para remoção.',
            summary: `Fato ${factId} não consta na lore (já removido ou inexistente)`,
          };
        }
        const deleted = Boolean(repo?.deleteFact?.(factId, scopeKey));
        if (deleted) {
          groupMemoryService?.invalidatePersonaCache?.(scopeKey);
          groupMemoryService?.recordRecentRemoval?.(scopeKey, existing);
        }
        return {
          ...base,
          ok: deleted,
          text: deleted ? `Fato ${factId} removido da lore.` : `Fato ${factId} não encontrado para remoção.`,
          summary: deleted ? `Removeu fato ${factId} da lore` : `Falha ao remover fato ${factId} da lore`,
        };
      }

      const query = clean(args.query, 120);
      if (!query) {
        return {
          ...base,
          ok: false,
          reason: 'missing-target',
          text: 'Informe o ID ou um termo de busca para identificar o fato que deseja remover da lore.',
          summary: 'Busca vazia ao tentar remover da lore',
        };
      }

      if (!groupMemoryService?.forgetByQuery) {
        return { ...base, ok: false, reason: 'unavailable', text: 'Não consigo remover fatos por busca no momento.' };
      }
      const result = groupMemoryService.forgetByQuery(scopeKey, query, { maxWipe: 3 });
      if (result?.ok) {
        groupMemoryService?.invalidatePersonaCache?.(scopeKey);
        return {
          ...base,
          ok: true,
          text: `Removido(s) ${result.removed} fato(s) da lore.`,
          summary: `Removeu ${result.removed} fato(s) da lore`,
        };
      }

      if (result?.reason === 'not-found') {
        const recent = groupMemoryService?.findRecentRemoval?.(scopeKey, query);
        if (recent) {
          return {
            ...base,
            ok: true,
            text: `Fato correspondente já foi removido da lore agora mesmo: "${clean(recent.summary, 120)}".`,
            summary: `Removeu da lore: "${clean(recent.summary, 80)}" (já removido recentemente)`,
          };
        }
        return {
          ...base,
          ok: false,
          reason: 'not-found',
          text: `Nenhum fato encontrado na lore sobre "${query}" (já não consta ou nunca existiu).`,
          summary: `Nenhum fato encontrado na lore sobre "${clean(query, 60)}" (já removido ou inexistente)`,
        };
      }

      return {
        ...base,
        ok: false,
        reason: result?.reason || 'not-found',
        text: result?.reason === 'too-broad'
          ? 'Muitos fatos coincidiram com a busca. Especifique melhor o que remover.'
          : 'Nenhum fato encontrado para remover da lore.',
        summary: result?.reason === 'too-broad'
          ? 'Muitos fatos coincidiram ao tentar remover da lore'
          : `Nenhum fato encontrado na lore sobre "${clean(query, 60)}" (já removido ou inexistente)`,
      };
    }

    if (name === 'daily_challenge_status') {
      if (!dailyChallengeService?.getStatus) {
        return { ...base, reason: 'unavailable', text: 'Não consigo consultar o desafio diário agora.' };
      }
      const status = dailyChallengeService.getStatus(scopeKey);
      if (!status?.active || !status.challenge) {
        return { ...base, ok: true, text: '📌 Nenhum desafio diário está ativo agora.', summary: 'Nenhum desafio diário ativo.' };
      }
      const challenge = status.challenge;
      const cooldownMs = Number(dailyChallengeService.getHintCooldownRemaining?.(challenge.id, now) || 0);
      return {
        ...base,
        ok: true,
        text: [
          '📌 *Desafio diário ativo*',
          `Tipo: *${clean(challenge.challengeType, 80)}*.`,
          cooldownMs > 0 ? `Próxima dica em aproximadamente *${Math.ceil(cooldownMs / 1000)}s*.` : 'A próxima dica pode estar disponível.',
        ].join('\n'),
        summary: `Desafio diário ${clean(challenge.challengeType, 80)} está ativo.`,
        data: { active: true, challengeType: challenge.challengeType, challengeId: challenge.id },
      };
    }

    const toolContextText = String(ctx.toolContextText || ctx.text || '');
    if (!hasPersonaToolInvitation(name, toolContextText)) {
      return { ...base, reason: 'not-contextual', text: 'Não vou forçar essa brincadeira do nada.' };
    }

    // Reações de emoji não consomem o cooldown de mídia, mas o despacho continua
    // centralizado no serviço da persona para gerar um recibo de entrega.
    if (name === 'reaction') {
      const rawAction = String(args.action || '').trim();
      const rawEmoji = String(args.emoji || '').trim();
      const emojiCandidate = (EMOJI_RE.test(rawAction) ? rawAction : '') ||
                             (EMOJI_RE.test(rawEmoji) ? rawEmoji : '');
      if (emojiCandidate) {
        return {
          ...base,
          ok: true,
          text: '',
          summary: `Reação com emoji ${emojiCandidate} preparada.`,
          emoji: emojiCandidate,
          dispatchActions: [{ type: 'react', emoji: emojiCandidate }],
          claimTokens: claimTokensForPersonaTool(name, { action: emojiCandidate }),
        };
      }
    }

    const remaining = inCooldown(cooldownScopeKey, now, ctx.funConfig);
    if (remaining) return { ...base, reason: 'cooldown', text: `Vou segurar a onda por mais ${remaining}s.` };

    const chaosKind = { oracle: 'oracle', illuminati: 'illuminati', gossip: 'gossip', cancel: 'cancel' }[name];
    if (chaosKind) {
      const cooldown = chaosService.checkCooldown?.(
        chaosKind,
        ctx.authorJid,
        scopeKey,
        ctx.funConfig,
        now
      );
      if (cooldown && !cooldown.ok) {
        return { ...base, reason: 'command-cooldown', text: `Esse caos ainda está em cooldown (${cooldown.retryIn || 'aguarde'}).` };
      }
    }

    if (name === 'start_russian') {
      const started = chaosService.startRussian({ userJid: ctx.authorJid, scopeKey, funConfig: ctx.funConfig, now });
      if (!started.ok) return { ...base, reason: started.reason, text: `☠️ A roleta já está na mesa: *${started.remaining}/${started.chambers}* câmaras.` };
      const virtual = chaosService.pullTrigger({
        userJid: VIRTUAL_RUSSIAN_ACTOR,
        scopeKey,
        funConfig: ctx.funConfig,
        now: now + 1_501,
        virtual: true,
      });
      const botTurn = virtual.died
        ? 'Eu puxei primeiro e fui de base virtualmente. A mesa fechou sem punir ninguém.'
        : `Eu puxei primeiro: *click*. Restam *${virtual.remaining}/${virtual.chambers}* câmaras.`;
      return {
        ...base,
        ok: true,
        text: ['☠️ *Roleta russa*', botTurn, virtual.died ? '' : 'Agora é com vocês: `/puxar`.', '_Não é real. É só o grupo sendo o grupo._'].filter(Boolean).join('\n'),
        summary: virtual.died ? 'A persona perdeu virtualmente na primeira puxada.' : `A persona puxou virtualmente; restam ${virtual.remaining}/${virtual.chambers} câmaras.`,
        virtual,
        claimTokens: claimTokensForPersonaTool(name),
      };
    }

    if (name === 'pull_russian') {
      const active = chaosService.getRussian?.(scopeKey, ctx.funConfig, now);
      if (!active) return { ...base, reason: 'no-game', text: 'Não tem roleta aberta agora. Começa uma com `start_russian`.' };
      const virtual = chaosService.pullTrigger({
        userJid: VIRTUAL_RUSSIAN_ACTOR,
        scopeKey,
        funConfig: ctx.funConfig,
        now,
        virtual: true,
      });
      if (!virtual?.ok) {
        return {
          ...base,
          reason: virtual?.reason || 'failed',
          text: virtual?.reason === 'too-fast' ? 'Calma no gatilho — deixa a mesa respirar um instante.' : 'Não consegui puxar o gatilho virtual agora.',
        };
      }
      const body = virtual.died
        ? ['☠️ *BANG virtual*', 'Eu puxei e fui de base virtualmente. A mesa fechou sem punir ninguém.', '_Não é real. É só o grupo sendo o grupo._']
        : ['🔫 *Click virtual*', `Eu puxei e sobrevivi. Restam *${virtual.remaining}/${virtual.chambers}* câmaras.`, 'Agora é com vocês: `/puxar`.'];
      return {
        ...base,
        ok: true,
        text: body.join('\n'),
        summary: virtual.died ? 'A persona morreu virtualmente e a roleta foi encerrada.' : `A persona puxou virtualmente; restam ${virtual.remaining}/${virtual.chambers} câmaras.`,
        virtual,
        claimTokens: claimTokensForPersonaTool(name),
      };
    }

    if (name === 'daily_challenge_hint') {
      if (!dailyChallengeService?.handleHint) {
        return { ...base, reason: 'unavailable', text: 'Não consigo liberar dica do desafio agora.' };
      }
      const result = await dailyChallengeService.handleHint({ scopeKey, now });
      if (!result?.ok) {
        return { ...base, reason: result?.reason || 'hint-unavailable', text: clean(result?.message || 'Não consegui liberar uma dica agora.', 1_000) };
      }
      return {
        ...base,
        ok: true,
        text: clean(result.message, 1_000),
        summary: 'Próxima dica real do desafio diário liberada.',
      };
    }

    if (name === 'oracle') {
      const question = clean(args.question || ctx.text, 180);
      if (!question) return { ...base, reason: 'missing-question', text: 'Me dá uma pergunta pro oráculo.' };
      return { ...base, ok: true, text: ['🔮 *Oráculo maluco*', chaosService.oracleInsane(question)].join('\n') };
    }

    if (name === 'tarot') {
      if (!tarotService?.reading) return { ...base, reason: 'unavailable', text: 'Meu baralho está guardado agora.' };
      const question = clean(args.question || '', 500);
      const result = await tarotService.reading({
        userJid: ctx.authorJid,
        scopeKey,
        question,
        funConfig: ctx.funConfig,
        now,
      });
      if (!result?.ok) {
        const text = result?.reason === 'cooldown'
          ? `O baralho precisa respirar mais ${result.retryIn || 'um pouco'}.`
          : 'Não consegui abrir o baralho agora.';
        return { ...base, reason: result?.reason || 'failed', text };
      }
      return {
        ...base,
        ok: true,
        text: ['🔮 *Tiragem*', `Pergunta: _${clean(result.question, 180)}_`, result.drawText, '✨ *Leitura*', clean(result.reading, 3_000)].filter(Boolean).join('\n'),
      };
    }

    if (name === 'ship') {
      if (!relationshipService?.ship) return { ...base, reason: 'unavailable', text: 'Meu medidor de química está fora do ar.' };
      const [userA, userB] = resolveShipTargets(ctx, args.mode);
      if (!userA || !userB || userA === userB) {
        return { ...base, reason: 'missing-targets', text: 'Preciso de duas pessoas diferentes: duas menções, uma menção sua ou um reply.' };
      }
      const result = relationshipService.ship(userA, userB);
      if (!result?.ok) return { ...base, reason: result?.reason || 'failed', text: 'Esse ship não saiu do papel.' };
      const labels = [labelOf({ ...ctx, getContactDisplayName: ctx.getContactDisplayName || getContactDisplayName }, userA), labelOf({ ...ctx, getContactDisplayName: ctx.getContactDisplayName || getContactDisplayName }, userB)];
      return {
        ...base,
        ok: true,
        text: ['💘 *Ship*', `${labels[0]} × ${labels[1]}`, `${shipBar(result.percent)} *${result.percent}%*`, `_${result.label}_`].join('\n'),
      };
    }

    if (name === 'cancel') {
      const target = resolveTarget(ctx, args.target);
      if (!target) return { ...base, reason: 'missing-target', text: 'Preciso de uma menção, reply ou de você como alvo.' };
      const label = labelOf({ ...ctx, getContactDisplayName: ctx.getContactDisplayName || getContactDisplayName }, target);
      return {
        ...base,
        ok: true,
        text: ['🚫 *Cancelamento*', chaosService.cancelAbsurd(label), '_Motivo 100% absurdo. Não é sério._'].join('\n'),
        target: label,
      };
    }

    if (name === 'reaction') {
      const rawAction = String(args.action || '').trim();
      const action = normalizeReactionAction(rawAction || 'wave');
      if (action && getReactionKind(action) === 'nsfw') {
        return { ...base, reason: 'unsafe-action', text: 'Só mando reações SFW por aqui.' };
      }
      if (!action) {
        return { ...base, reason: 'invalid-action', text: 'Ação de reação inválida. Escolha uma ação (ex: hug, slap, wave) ou reaja com emoji.' };
      }
      if (!reactionMediaService?.getReaction) {
        return { ...base, reason: 'unavailable', text: 'Não consigo preparar mídia agora.' };
      }
      const target = resolveTarget(ctx, args.target);
      if (!target) return { ...base, reason: 'missing-target', text: 'Preciso de uma menção, reply ou de você como alvo.' };
      const label = labelOf({ ...ctx, getContactDisplayName: ctx.getContactDisplayName || getContactDisplayName }, target);
      const media = await reactionMediaService.getReaction(action, { funConfig: ctx.funConfig });
      if (!media?.ok || !media.url) return { ...base, reason: media?.reason || 'no-media', text: 'Não consegui achar uma reação boa agora.' };
      return {
        ...base,
        ok: true,
        text: '',
        summary: `Reação SFW ${action} preparada para ${label}.`,
        action,
        target: label,
        dispatchActions: [{
          type: 'image_url',
          imageUrl: media.url,
          mimeType: media.mimeType,
          caption: `*Eu* mandei ${action} para *${label}*.`,
        }],
        claimTokens: claimTokensForPersonaTool(name, { action }),
      };
    }

    if (name === 'illuminati' || name === 'gossip') {
      const target = resolveTarget(ctx, args.target);
      if (!target) return { ...base, reason: 'missing-target', text: 'Preciso de uma menção, reply ou de você como alvo.' };
      const label = labelOf({ ...ctx, getContactDisplayName: ctx.getContactDisplayName || getContactDisplayName }, target);
      const text = name === 'illuminati'
        ? ['👁️ *Illuminati*', chaosService.illuminatiTheory(label), '_Teoria aleatória. Nenhuma prova._'].join('\n')
        : ['👂 *Fofoca*', chaosService.gossipFake(label), '_Falsa. Inventada. Sem provas._'].join('\n');
      return { ...base, ok: true, text, target: label };
    }

    if (name === 'send_sticker') {
      const slug = String(args.slug || '').trim();
      if (!slug || !STICKER_SLUGS.includes(slug)) {
        return { ...base, reason: 'invalid-slug', text: `Slug inválido. Opções: ${STICKER_SLUGS.slice(0, 8).join(', ')}…` };
      }
      const filePath = resolveStickerPath(slug);
      if (!filePath) {
        return { ...base, reason: 'file-not-found', text: 'Figurinha não encontrada no disco.' };
      }
      let stickerBuffer;
      try {
        const raw = readFileSync(filePath);
        stickerBuffer = await imageBufferToSticker(raw);
      } catch (err) {
        return { ...base, reason: 'convert-failed', text: 'Não consegui converter a figurinha.' };
      }
      return {
        ...base,
        ok: true,
        text: '',
        summary: `Figurinha "${slug}" preparada.`,
        slug,
        dispatchActions: [{ type: 'sticker_buffer', stickerBuffer }],
        claimTokens: claimTokensForPersonaTool(name),
      };
    }

    if (name === 'send_voice') {
      const text = clean(args.text, 4000);
      if (!text) {
        return { ...base, reason: 'empty-text', text: 'Preciso de um texto para falar no áudio.' };
      }
      return {
        ...base,
        ok: true,
        text: '',
        summary: `Áudio com a voz da persona preparado: "${text.slice(0, 60)}..."`,
        dispatchActions: [{ type: 'audio', text, claimTokens: ['audio'] }],
        claimTokens: claimTokensForPersonaTool(name),
      };
    }

    return { ...base, reason: 'unknown-tool', text: '' };
  }

  return { execute, VIRTUAL_RUSSIAN_ACTOR, _cooldowns: cooldowns };
}
