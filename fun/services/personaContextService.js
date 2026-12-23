import { DEFAULT_FUN_CONFIG } from '../constants.js';
import { cleanPromptText } from './personaPromptBuilder.js';
import { extractTokens } from './personaStyleDeriver.js';

function selectImmediateContext({ repository, event, funConfig }) {
  if (!repository?.listRecentBefore || funConfig?.personaImmediateContextEnabled === false) return [];

  const messages = repository.listRecentBefore(event.scopeKey, {
    beforeAt: event.occurredAt,
    beforeMessageId: event.messageId,
    windowMs: funConfig?.personaImmediateContextWindowMs,
    limit: funConfig?.personaImmediateContextMessages,
  });
  const maxChars = Math.max(1_000, Number(funConfig?.personaImmediateContextMaxChars) || DEFAULT_FUN_CONFIG.personaImmediateContextMaxChars);
  const terms = new Set(extractTokens([event.text, event.quotedText].filter(Boolean).join(' ')));
  const candidates = messages.flatMap((message, index) => {
    const text = cleanPromptText(message.text, 4_000);
    if (!text) return [];
    const quotedText = cleanPromptText(message.quotedText, 800);
    const words = new Set(extractTokens(`${text} ${quotedText}`));
    const relevance = [...terms].filter((term) => words.has(term)).length;
    return [{ message, text, quotedText, relevance, index }];
  });
  // As últimas falas mantêm replies curtos inteligíveis. O resto do orçamento
  // favorece o assunto do pedido e da citação, com recência como desempate.
  const latest = candidates.slice(-3).reverse();
  const older = candidates.slice(0, -3);
  const relevant = older.filter((item) => item.relevance > 0)
    .sort((a, b) => b.relevance - a.relevance || b.index - a.index);
  const nearby = older.slice(-3).filter((item) => item.relevance === 0).reverse();
  const selected = [];
  let remaining = maxChars;
  for (const item of [...latest, ...relevant, ...nearby]) {
    if (remaining <= 0) break;
    if (selected.length && item.text.length + item.quotedText.length > remaining) continue;
    const text = item.text.slice(0, remaining);
    const quotedText = item.quotedText.slice(0, remaining - text.length);
    selected.push({ index: item.index, message: { ...item.message, text, quotedText } });
    remaining -= text.length + quotedText.length;
  }

  return selected.sort((a, b) => a.index - b.index).map(({ message }) => message);
}

export function createPersonaContextService({
  threadContextService,
  memoryRetrievalService,
  personaIdentityService,
  personaRecentMessageRepository = null,
  groupMemoryService = null,
  memoryRepository = null,
  getLogger = () => null,
} = {}) {
  if (!threadContextService || !memoryRetrievalService || !personaIdentityService) {
    throw new Error('[fun/personaContextService] dependencies required');
  }

  function build(event = {}) {
    try {
      const resolved = threadContextService.resolve(event);
      const result = memoryRetrievalService.retrieve({
        scopeKey: event.scopeKey,
        text: [event.text, event.quotedText].filter(Boolean).join(' '),
        threadContext: resolved.thread,
        participants: [event.authorJid, event.quotedParticipantIsBot ? '' : event.quotedParticipant, ...(event.mentionedJids || [])].filter(Boolean),
        now: event.occurredAt,
        limit: event.maxContextItems,
      });

      const identity = personaIdentityService.get(event.scopeKey);
      if (identity && groupMemoryService?.buildPersonaLoreContext) {
        const lore = groupMemoryService.buildPersonaLoreContext(event.scopeKey, {
          funConfig: event.funConfig || {},
          now: event.occurredAt,
        });
        if (lore) identity.groupLoreSummary = lore;
      } else if (identity && groupMemoryService?.getPersonaCached) {
        const persona = groupMemoryService.getPersonaCached(event.scopeKey) || {};
        const personaText = String(persona.personaText || '').trim();
        if (personaText) identity.groupLoreSummary = personaText;
      }

      const loreFacts = memoryRepository?.listFacts
        ? memoryRepository.listFacts(event.scopeKey, { limit: 100, minScore: 0 })
        : [];
      const immediateContext = selectImmediateContext({
        repository: personaRecentMessageRepository,
        event,
        funConfig: event.funConfig || {},
      });

      const pack = {
        scopeKey: event.scopeKey,
        threadContext: resolved.thread,
        immediateContext,
        groupIdentity: identity,
        ...result,
        loreFacts,
        threadSource: resolved.source,
      };

      getLogger()?.debug?.(
        '[persona-context] scope=%s thread=%s recent=%d memories=%d loreFacts=%d',
        event.scopeKey,
        resolved.source,
        immediateContext.length,
        pack.selectedMemoryIds.length,
        loreFacts.length
      );

      return pack;
    } catch (err) {
      getLogger()?.warn?.('[persona-context] fallback: %s', String(err?.message || err));
      return {
        scopeKey: event.scopeKey,
        threadContext: null,
        immediateContext: [],
        confirmedFacts: [],
        inferredSignals: [],
        socialSignals: [],
        groupIdentity: null,
        discardReasons: ['context-error'],
        selectedMemoryIds: [],
        riskFlags: ['context-error'],
        loreFacts: [],
      };
    }
  }

  return { build };
}
