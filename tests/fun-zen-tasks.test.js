/**
 * Knobs Zen por tarefa · métricas · flavor anti-placar / anti-eco.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  resolveZenTaskParams,
  ZEN_TASK_DEFAULTS,
  pickFlavorAngle,
  fingerprintLine,
  overlapsRecent,
} from '../fun/llm/zenTaskParams.js';
import {
  recordLlmHit,
  getLlmMetrics,
  resetLlmMetrics,
  inventTemplateAlert,
} from '../fun/llm/llmMetrics.js';
import {
  createFlavorService,
  looksLikeScoreboardEcho,
  sanitizeFlavor,
} from '../fun/llm/flavorService.js';
import { resolveFunConfig } from '../fun/config.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';

test('resolveZenTaskParams: invent vs extract vs flavor', () => {
  const invent = resolveZenTaskParams('invent', {});
  const extract = resolveZenTaskParams('extract', {});
  const flavor = resolveZenTaskParams('flavor', {});
  assert.equal(invent.jsonOnly, true);
  assert.equal(extract.jsonOnly, true);
  assert.equal(flavor.jsonOnly, false);
  assert.ok(invent.maxTokens >= 1000);
  assert.ok(extract.temperature <= 0.45);
  assert.ok(flavor.temperature >= 0.85);
  // invent longo: default ≥90s (antes 45s abortava com gen pronta no proxy)
  assert.ok(invent.timeoutMs >= 90_000, `invent timeout ${invent.timeoutMs}`);
  assert.deepEqual(
    Object.keys(ZEN_TASK_DEFAULTS).sort(),
    ['assault', 'chaos', 'chemistry', 'dailyguess', 'dailyhint', 'extract', 'flavor', 'invent', 'journalist', 'lore_reconcile', 'persona', 'persona_opportunity', 'qmp', 'selfheal', 'tarot'].sort()
  );
});

test('resolveZenTaskParams: qmp usa perfil dedicado e preserva compatibilidade legada', () => {
  const qmp = resolveZenTaskParams('qmp', {
    zenQmpTemperature: 0.81,
    zenQmpMaxTokens: 444,
    zenQmpTimeoutMs: 19_000,
  });
  assert.deepEqual(qmp, {
    temperature: 0.81,
    maxTokens: 444,
    timeoutMs: 19_000,
    jsonMode: false,
    jsonOnly: false,
    task: 'qmp',
  });

  const legacy = resolveZenTaskParams('qmp', {
    qmpTemperature: 0.72,
    qmpMaxTokens: 333,
    qmpTimeoutMs: 21_000,
  });
  assert.equal(legacy.temperature, 0.72);
  assert.equal(legacy.maxTokens, 333);
  assert.equal(legacy.timeoutMs, 21_000);
});

test('resolveZenTaskParams: dailyGuess e dailyHint usam perfis dedicados', () => {
  const guess = resolveZenTaskParams('dailyGuess', {
    zenDailyGuessTemperature: 0.61,
    zenDailyGuessMaxTokens: 444,
    zenDailyGuessTimeoutMs: 46_000,
  });
  const hint = resolveZenTaskParams('dailyHint', {
    zenDailyHintTemperature: 0.71,
    zenDailyHintMaxTokens: 222,
    zenDailyHintTimeoutMs: 31_000,
  });
  assert.deepEqual(guess, {
    temperature: 0.61,
    maxTokens: 444,
    timeoutMs: 46_000,
    jsonMode: true,
    jsonOnly: true,
    task: 'dailyguess',
  });
  assert.deepEqual(hint, {
    temperature: 0.71,
    maxTokens: 222,
    timeoutMs: 31_000,
    jsonMode: false,
    jsonOnly: false,
    task: 'dailyhint',
  });
});

test('resolveZenTaskParams: invent timeout não é esmagado pelo zenTimeoutMs global curto', () => {
  const cfg = resolveFunConfig({
    zenTimeoutMs: 45_000,
    zenInventTimeoutMs: 120_000,
  });
  const invent = resolveZenTaskParams('invent', cfg);
  assert.equal(invent.timeoutMs, 120_000);
  // override flat
  const longer = resolveZenTaskParams('invent', {
    ...cfg,
    zenInventTimeoutMs: 180_000,
  });
  assert.equal(longer.timeoutMs, 180_000);
  // global curto NÃO vence o default da tarefa invent
  const onlyGlobal = resolveZenTaskParams('invent', { zenTimeoutMs: 20_000 });
  assert.ok(onlyGlobal.timeoutMs >= 90_000, `got ${onlyGlobal.timeoutMs}`);
});

test('resolveZenTaskParams: override flat config', () => {
  const p = resolveZenTaskParams('flavor', {
    zenFlavorTemperature: 0.5,
    zenFlavorMaxTokens: 100,
  });
  assert.equal(p.temperature, 0.5);
  assert.equal(p.maxTokens, 100);
});

test('resolveZenTaskParams: nested zenTasks', () => {
  const p = resolveZenTaskParams('chaos', {
    zenTasks: { chaos: { temperature: 0.2, maxTokens: 99 } },
  });
  assert.equal(p.temperature, 0.2);
  assert.equal(p.maxTokens, 99);
});

test('fingerprint + overlapsRecent', () => {
  const a = fingerprintLine('A moeda te escolheu hoje de novo');
  const b = fingerprintLine('A moeda te escolheu hoje de novo!!');
  assert.ok(a.length > 0);
  assert.equal(overlapsRecent(b, [a]), true);
  assert.equal(overlapsRecent('totalmente outra frase de bairro', [a]), false);
});

test('fingerprint ignora JID: respostas ao mesmo ator não colidem', () => {
  // bug: fingerprint dominado por JID fazia russian_dead rejeitar todas as
  // respostas válidas por colidirem com russian_click anterior do mesmo user.
  const click = 'O tambor para… click. @558199462399 abre um olho só.';
  const dead = '@558199462399 foi de base no modo vergonha alheia: 15m sem XP.';
  assert.equal(overlapsRecent(dead, [click]), false);
  // fingerprint sem JID numérico
  assert.ok(!/558199462399/.test(fingerprintLine(dead)));
  // eco real de texto idêntico ainda colide
  assert.equal(overlapsRecent(dead, [dead]), true);
});

test('looksLikeScoreboardEcho', () => {
  assert.equal(looksLikeScoreboardEcho('Ganhou 500 coins no slot'), true);
  assert.equal(looksLikeScoreboardEcho('A moeda te escolheu hoje.'), false);
  // placar sozinho é rejeitado; frase mista com coins também
  assert.equal(looksLikeScoreboardEcho('Saldo agora: 999 coins'), true);
  assert.equal(sanitizeFlavor('Você ganhou 999 coins no slot.'), '');
});

test('sanitizeFlavor rejeita inglês e fragmento incompleto', () => {
  assert.equal(sanitizeFlavor('which means the WhatsApp team or fans cheering for the result'), '');
  assert.equal(sanitizeFlavor('luck disguised as skill'), '');
  assert.equal(sanitizeFlavor('e ganhou, já que é um'), '');
  assert.equal(
    sanitizeFlavor('Respond in 1 to 3 sentences in Brazilian Portuguese (pt-BR), with a WhatsApp group banter tone'),
    ''
  );
  assert.equal(sanitizeFlavor('então talvez esteja relacionado a escolhas, mas não posso usar'), '');
  assert.equal(sanitizeFlavor('. Also, avoid any mention of'), '');
  assert.equal(
    sanitizeFlavor('Roteiro besteirol de assalto a banco com sucesso, no tom pastelão que você pediu.'),
    ''
  );
  assert.equal(sanitizeFlavor('Aqui vai uma frase legal sobre o jogo.'), '');
  assert.match(
    sanitizeFlavor('A moeda te escolheu hoje. Aproveita antes dela te trair.'),
    /moeda/i
  );
  // Sem piso artificial de tamanho para respostas curtas em pt-BR, mantendo rejeição de meta/inglês/placar.
  assert.equal(sanitizeFlavor('e o bambu? kkk'), 'e o bambu? kkk');
  assert.equal(sanitizeFlavor('tmj kkk'), 'tmj kkk');
  assert.equal(sanitizeFlavor('kkkk'), 'kkkk');
  assert.equal(sanitizeFlavor('oi'), 'oi');
  assert.equal(sanitizeFlavor('luck disguised as skill'), '');
  assert.equal(sanitizeFlavor('Você ganhou 999 coins.'), '');
});

test('sanitizers de assalto e jornal aceitam {line} e texto legado', async () => {
  const { sanitizeAssaultStory, sanitizeGroupTimes } = await import('../fun/llm/flavorService.js');
  const assault = sanitizeAssaultStory(JSON.stringify({
    line: '🎬 TÍTULO: TESTE\nCENA 1 — PREPARAÇÃO\nPlano torto, café frio e coragem duvidosa.\nCENA 2 — AÇÃO\nEntrou na lojinha fazendo pose.\nCENA 3 — FUGA / CONSEQUÊNCIA\nSaiu correndo.\nEPÍLOGO\nO grupo nunca esqueceu.',
  }), 900);
  assert.match(assault, /TÍTULO: TESTE/);
  const journal = sanitizeGroupTimes(JSON.stringify({
    line: 'CAPA: Dia caótico\nINTRO: O grupo tentou sobreviver ao próprio histórico.\nFORESHADOW: Amanhã tem mais.',
  }), 1800);
  assert.match(journal, /CAPA: Dia caótico/);
});

test('sanitizeAssaultStory remove preâmbulo e mantém cenas', async () => {
  const { sanitizeAssaultStory } = await import('../fun/llm/flavorService.js');
  const raw = `Aqui vai um roteiro curto de assalto no tom pastelão que você pediu.

🎬 TÍTULO: O BANCO DO ZÉ
CENA 1 — PREPARAÇÃO
O plano era simples e burro.
CENA 2 — AÇÃO
Entrou gritando com a pistola de brinquedo.
CENA 3 — FUGA / CONSEQUÊNCIA
Correu pro Uno sem roda.
EPÍLOGO
O grupo ainda ri no zap.

***
Quer que eu escreva uma variação mais malandra?`;
  const clean = sanitizeAssaultStory(raw, 2200);
  assert.match(clean, /T[IÍ]TULO|BANCO DO ZÉ/i);
  assert.ok(!/aqui vai|pastel[aã]o que voc/i.test(clean));
  assert.ok(!/quer que eu escreva|varia[cç][aã]o mais/i.test(clean));
  assert.match(clean, /CENA 1/i);
});

test('assault e group_times pedem JSON line ao Zen', async () => {
  const { createFlavorService } = await import('../fun/llm/flavorService.js');
  const inputs = [];
  const flavor = createFlavorService({
    getConfig: () => ({ zenEnabled: true, ollamaEnabled: false, assaultStoryTimeoutMs: 5_000 }),
    allowLiveLlm: true,
    zenGenerate: async (opts) => {
      inputs.push(opts);
      if (opts.jsonMode) {
        return opts.prompt.includes('The Group Times')
          ? JSON.stringify({ line: 'CAPA: Dia caótico\nINTRO: O grupo tentou sobreviver ao próprio histórico.\nFORESHADOW: Amanhã tem mais.' })
          : JSON.stringify({ line: '🎬 TÍTULO: TESTE\nCENA 1 — PREPARAÇÃO\nPlano torto, café frio e coragem duvidosa.\nCENA 2 — AÇÃO\nEntrou na lojinha fazendo pose.\nCENA 3 — FUGA / CONSEQUÊNCIA\nSaiu correndo.\nEPÍLOGO\nO grupo nunca esqueceu.' });
      }
      return '';
    },
  });
  const story = await flavor.assaultStory('assault_shop_win', { attacker: 'Nina', target: 'Lojinha', weapon: 'Faca' });
  const news = await flavor.chaosLine('group_times', { scopeKey: 'teste@g.us', events: 'slot_win', count: 1 });
  assert.match(story, /TÍTULO: TESTE/);
  assert.match(news, /CAPA/);
  assert.ok(inputs.every((opts) => opts.jsonMode === true && opts.jsonOnly === true));
  assert.ok(inputs.every((opts) => /{"line":"texto final"}/.test(opts.system)));
});

test('assault prompt exige nome do attacker e bloqueia JID', async () => {
  const { createFlavorService } = await import('../fun/llm/flavorService.js');
  let seenPrompt = '';
  const flavor = createFlavorService({
    getConfig: () => ({
      zenEnabled: true,
      ollamaEnabled: false,
      flavorTimeoutMs: 5_000,
      assaultStoryTimeoutMs: 5_000,
    }),
    allowLiveLlm: true,
    zenGenerate: async (opts) => {
      seenPrompt = `${opts.system || ''}\n${opts.prompt || ''}`;
      return `🎬 TÍTULO: TESTE
CENA 1 — PREPARAÇÃO
Eduardo segura a pistola.
CENA 2 — AÇÃO
Eduardo entra na lojinha.
CENA 3 — FUGA / CONSEQUÊNCIA
Eduardo foge.
EPÍLOGO
Fim.`;
    },
    generate: async () => {
      throw new Error('no-ollama');
    },
  });
  const text = await flavor.assaultStory('assault_shop_win', {
    attacker: 'Eduardo',
    target: 'Lojinha da esquina',
    weapon: 'Pistola 9mm',
    vehicle: 'Fusca Rebaixado',
    inventory: 'Pistola 9mm, lockpick',
    mode: 'shop',
    success: 'sim',
  });
  assert.match(seenPrompt, /Eduardo/);
  assert.match(seenPrompt, /Assaltante\/protagonista/i);
  assert.match(seenPrompt, /Veículo de fuga/i);
  assert.match(seenPrompt, /Fusca Rebaixado/i);
  assert.match(seenPrompt, /Equipamento\/inventário/i);
  assert.match(seenPrompt, /lockpick/i);
  assert.match(seenPrompt, /N[AÃ]O invente outro/i);
  assert.match(text, /Eduardo/);
  assert.ok(!/@\d{8,}/.test(seenPrompt), 'prompt não deve carregar JID como elenco');
});

test('llmMetrics invent rates + alert', () => {
  resetLlmMetrics();
  for (let i = 0; i < 3; i += 1) recordLlmHit('invent', 'zen');
  for (let i = 0; i < 3; i += 1) recordLlmHit('invent', 'template');
  const m = getLlmMetrics();
  assert.equal(m.invent.total, 6);
  assert.ok(m.invent.templateRate >= 0.4);
  const alert = inventTemplateAlert(0.4, 5);
  assert.ok(alert);
  assert.match(alert.message, /templateRate/);
  resetLlmMetrics();
  assert.equal(getLlmMetrics().invent.total, 0);
});

test('config expose knobs e defaults', () => {
  const cfg = resolveFunConfig({});
  assert.equal(cfg.zenInventTemperature, DEFAULT_FUN_CONFIG.zenInventTemperature);
  assert.equal(cfg.flavorAlways, true);
  assert.equal(cfg.marketJournalistEnabled, true);
  assert.ok(cfg.flavorRecentMax >= 1);
  assert.equal(cfg.geminiApiKey, '');

  const custom = resolveFunConfig({ geminiApiKey: 'custom-gemini-key' });
  assert.equal(custom.geminiApiKey, 'custom-gemini-key');
  assert.equal(custom.imageGenApiKey, 'custom-gemini-key');
});

test('flavorService: Zen scoreboard echo → template; anti-repeat', async () => {
  const prev = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  try {
    let calls = 0;
    const flavor = createFlavorService({
      getConfig: () =>
        resolveFunConfig({
          zenEnabled: true,
          ollamaEnabled: false,
          flavorRecentMax: 8,
          flavorTimeoutMs: 8_000,
        }),
      allowLiveLlm: true,
      zenGenerate: async () => {
        calls += 1;
        if (calls === 1) return 'Você ganhou 120 coins no flip, parabéns!';
        return 'A moeda te escolheu com cara de quem leu o futuro no zap.';
      },
      generate: async () => {
        throw new Error('no-ollama');
      },
    });

    const first = await flavor.line('flip_win', { pick: 'cara' });
    assert.ok(first.length > 10);
    // scoreboard foi rejeitado → template ou segunda frase limpa
    assert.ok(!/120\s*coins/i.test(first));

    // força eco do mesmo texto limpo
    const flavor2 = createFlavorService({
      getConfig: () =>
        resolveFunConfig({
          zenEnabled: true,
          ollamaEnabled: false,
          flavorRecentMax: 8,
          flavorTimeoutMs: 8_000,
        }),
      allowLiveLlm: true,
      random: () => 0,
      zenGenerate: async () => 'A moeda te escolheu com cara de quem leu o futuro no zap.',
      generate: async () => {
        throw new Error('no-ollama');
      },
    });
    const a = await flavor2.line('flip_win', {});
    const b = await flavor2.line('flip_win', {});
    // segunda chamada: se Zen devolve o mesmo, overlaps → template (ainda ok, mas diferente path)
    assert.ok(a.length > 8);
    assert.ok(b.length > 8);
    assert.ok(['zen', 'template', 'template-timeout'].includes(flavor2.lastProvider()));
  } finally {
    if (prev !== undefined) process.env.FUN_DISABLE_LIVE_LLM = prev;
    else process.env.FUN_DISABLE_LIVE_LLM = '1';
  }
});

test('pickFlavorAngle retorna string do catálogo', () => {
  const a = pickFlavorAngle(() => 0);
  assert.ok(typeof a === 'string' && a.length > 3);
});

test('openaiChatComplete: envia imagens no formato multimodal da API OpenAI/Zen', async () => {
  const { openaiChatComplete } = await import('../fun/llm/openaiClient.js');
  let capturedBody = null;
  const mockFetch = async (url, options) => {
    capturedBody = JSON.parse(options.body);
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: 'Vejo um cachorro caramelo feliz na praia kkk.' } }],
      }),
    };
  };

  const res = await openaiChatComplete({
    prompt: 'descreva esta imagem',
    images: ['data:image/jpeg;base64,AAAA', 'https://example.com/foto.png'],
    fetchImpl: mockFetch,
  });

  assert.equal(res, 'Vejo um cachorro caramelo feliz na praia kkk.');
  assert.ok(capturedBody);
  const userMsg = capturedBody.messages.find((m) => m.role === 'user');
  assert.ok(Array.isArray(userMsg.content));
  assert.deepEqual(userMsg.content[0], { type: 'text', text: 'descreva esta imagem' });
  assert.deepEqual(userMsg.content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } });
  assert.deepEqual(userMsg.content[2], { type: 'image_url', image_url: { url: 'https://example.com/foto.png' } });
});
