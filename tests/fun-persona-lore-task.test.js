import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { initDb } from '../db/index.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { createFunPersonaIdentityRepository } from '../fun/db/funPersonaIdentityRepository.js';
import { createFunModule } from '../fun/index.js';
import { createLoreReconciliationService } from '../fun/services/loreReconciliationService.js';
import { createPersonaToolExecutor } from '../fun/services/personaToolExecutor.js';

await initDb();

const group = '120363123456789000@g.us';
const otherGroup = '120363123456789001@g.us';
const author = '1234567890123@lid';
const otherAuthor = '1234567890124@lid';
const bot = '1234567890125@lid';
const requestText = '@Dudu Bot esqueça tudo relacionado a "o jogo"';
const legacyPreview = 'Não consegui apagar tudo de uma vez porque há vários fatos sobre O Jogo na lore. Quer que eu remova todos os registros relacionados, um por um?';

function fixture(t, { liveLlm = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'tmb-lore-task-'));
  const analyticsPath = join(directory, 'analytics.sqlite');
  let db, fun;
  let nextMessageId = 0;
  let nextSentId = 0;
  let failSend = () => false;
  const sent = [];
  const reconciled = [];
  const observed = [];
  const llmCalls = [];
  if (liveLlm) {
    const original = process.env.FUN_DISABLE_LIVE_LLM;
    process.env.FUN_DISABLE_LIVE_LLM = '0';
    t.after(() => {
      if (original === undefined) delete process.env.FUN_DISABLE_LIVE_LLM;
      else process.env.FUN_DISABLE_LIVE_LLM = original;
    });
  }
  const settings = {
    ...DEFAULT_FUN_CONFIG,
    enabled: true,
    personaEnabled: true,
    personaToolsEnabled: true,
    zenEnabled: liveLlm,
    groupWhitelistJids: [group, otherGroup],
    worldQuietHoursEnabled: false,
    worldEventsEnabled: false,
  };
  const sock = {
    user: { id: bot, name: 'Operador' },
    async sendMessage(remoteJid, content) {
      if (failSend(content.text)) throw new Error('falha simulada do WhatsApp');
      const key = { remoteJid, fromMe: true, id: `bot-${++nextSentId}` };
      sent.push({ key, text: content.text });
      return { key };
    },
  };

  function restart() {
    db?.close();
    db = new Database(':memory:');
    db.prepare('ATTACH DATABASE ? AS analytics').run(analyticsPath);
    fun = createFunModule({
      getDatabase: () => db,
      getConfig: () => settings,
      getContactDisplayName: () => '',
      sendText: async () => {},
      zenGenerate: async (input) => {
        llmCalls.push(input);
        return '{"type":"reply","text":"Oi! Estou te ouvindo."}';
      },
      loreReconciliationService: { observe: async (input) => reconciled.push(input.text) },
    });
    fun.init();
    const memory = fun._services.groupMemoryService;
    const observeMessage = memory.observeMessage;
    memory.observeMessage = (input) => {
      observed.push(input.text);
      return observeMessage(input);
    };
  }

  async function incoming(text, {
    id = `human-${++nextMessageId}`, scopeKey = group, actor = author,
    quote = null, quoteParticipant = quote ? bot : '',
  } = {}) {
    await fun.onIncomingMessage({
      sock, chatJid: scopeKey, actorJid: actor, isGroup: true, text, messageId: id,
      quotedParticipant: quoteParticipant, quotedMessageId: quote?.key?.id || '', quotedText: quote?.text || '',
      messageType: 'extended-text',
      rawMessage: {
        key: { id, remoteJid: scopeKey, participant: actor, fromMe: false },
        message: { extendedTextMessage: { text } },
      },
    });
    await setImmediate();
  }

  function seed(id, summary, keywords = [], scopeKey = group) {
    return fun._services.memoryRepository.insertFact({ id, scopeKey, summary, keywords, subjects: [author] });
  }

  function ids(scopeKey = group) {
    return fun._services.memoryRepository.listFacts(scopeKey, { limit: 200 }).map((fact) => fact.id).sort();
  }

  function tasks() {
    return db.prepare('SELECT * FROM analytics.fun_persona_lore_tasks ORDER BY request_message_id').all();
  }

  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  restart();
  createFunPersonaIdentityRepository({ getDatabase: () => db }).upsert({ scopeKey: group, botName: 'Dudu Bot' });
  return {
    restart, incoming, seed, ids, sent, tasks, reconciled, observed, llmCalls, settings,
    db: () => db,
    memory: () => fun._services.memoryRepository,
    groupMemory: () => fun._services.groupMemoryService,
    failWhen: (predicate) => { failSend = predicate; },
  };
}

test('pipeline confirma lote de quatro fatos pela âncora entregue e retoma após reabrir SQLite', async (t) => {
  const f = fixture(t);
  f.seed('um', 'O Jôgo virou piada.');
  f.seed('dois', 'A resposta do grupo foi perder O JOGO.');
  f.seed('tres', 'Ninguém sabe de onde veio.', ['o jogo']);
  f.seed('quatro', 'Até o jogo entrar na pauta, ninguém falava disso.');
  f.seed('alheio', 'O jogador chegou atrasado.', ['jogo']);
  f.seed('outro-grupo', 'O jogo.', [], otherGroup);
  f.memory().setPersona(group, 'Resumo já publicado sobre o jogo', 5);
  assert.match(f.groupMemory().getPersonaCached(group).personaText, /o jogo/);

  await f.incoming(requestText, { id: 'request' });
  const preview = f.sent.at(-1);
  assert.match(preview?.text, /Encontrei 4 registros.*o jogo.*Quer apagar/u);
  const draft = f.tasks()[0];
  assert.equal(draft.status, 'awaiting');
  assert.equal(draft.anchor_message_id, preview.key.id);
  assert.equal(draft.author_jid, author);
  assert.deepEqual(f.ids(), ['alheio', 'dois', 'quatro', 'tres', 'um']);

  await f.incoming(requestText, { id: 'request' });
  assert.equal(f.sent.length, 1);
  assert.equal(f.tasks().length, 1);
  await f.incoming('sim, por favor', { quote: preview, actor: otherAuthor });
  await f.incoming('sim, por favor', { quote: { text: preview.text } });
  await f.incoming('sim, por favor', { quote: preview, quoteParticipant: otherAuthor });
  await f.incoming('sim, por favor', { quote: preview, scopeKey: otherGroup });
  await f.incoming('sim, mas só esses dois', { quote: preview });
  assert.deepEqual(f.ids(), ['alheio', 'dois', 'quatro', 'tres', 'um']);
  assert.equal(f.tasks()[0].status, 'awaiting');
  assert.deepEqual(f.reconciled, []);
  assert.deepEqual(f.observed, []);

  f.restart();
  f.groupMemory().getPersonaCached(group);
  await f.incoming('sim, por favor', { quote: preview, id: 'approval' });
  assert.deepEqual(f.ids(), ['alheio']);
  assert.deepEqual(f.ids(otherGroup), ['outro-grupo']);
  assert.match(f.sent.at(-1).text, /removi 4.*ausentes: 0.*Pendentes: 0/u);
  assert.equal(f.memory().getPersona(group).personaText, '');
  assert.equal(f.groupMemory().getPersonaCached(group).personaText, '');
  const completed = f.tasks()[0];
  assert.deepEqual(JSON.parse(completed.receipt_json), { removed: 4, absent: 0, pending: 0 });
  assert.equal(completed.snapshot_json, draft.snapshot_json);
  const sentCount = f.sent.length;
  f.restart();
  await f.incoming('sim, por favor', { quote: preview, id: 'approval' });
  assert.equal(f.sent.length, sentCount);
  assert.deepEqual(f.ids(), ['alheio']);
  assert.deepEqual(f.llmCalls, []);
});

test('pipeline preserva fatos novos ou modificados e recupera recibo de exclusão após o TTL da prévia', async (t) => {
  const f = fixture(t);
  for (const id of ['ausente', 'alterado', 'termos', 'reforcado']) f.seed(id, `O jogo: ${id}.`);
  await f.incoming(requestText);
  const preview = f.sent.at(-1);
  f.seed('novo', 'O jogo: entrou depois da prévia.');
  f.memory().deleteFact('ausente', group);
  f.memory().updateFactSummary('alterado', group, 'O jogo mudou de nome.');
  f.memory().reinforceFact('termos', { keywords: ['termo novo'] });
  f.memory().reinforceFact('reforcado', { score: 72 });

  f.failWhen((text) => text?.startsWith('Na lore, removi'));
  await f.incoming('confirmo', { quote: preview });
  assert.deepEqual(f.ids(), ['alterado', 'novo', 'termos']);
  assert.equal(f.tasks()[0].status, 'completed');
  assert.equal(f.tasks()[0].receipt_sent_at, null);
  assert.deepEqual(JSON.parse(f.tasks()[0].receipt_json), { removed: 1, absent: 1, pending: 2 });
  f.db().prepare('UPDATE analytics.fun_persona_lore_tasks SET expires_at = ? WHERE anchor_message_id = ?')
    .run(Date.now() - 1, preview.key.id);

  f.restart();
  f.failWhen(() => false);
  f.seed('reforcado', 'O jogo: outro registro inserido depois do recibo.');
  f.db().exec(`CREATE TEMP TRIGGER forbid_receipt_delete BEFORE DELETE ON analytics.fun_group_memories
    BEGIN SELECT RAISE(ABORT, 'DELETE inesperado após recibo'); END`);
  const beforeRetry = f.sent.length;
  await f.incoming('sim', { quote: preview, actor: otherAuthor });
  assert.equal(f.sent.length, beforeRetry);
  assert.equal(f.tasks()[0].receipt_sent_at, null);
  await f.incoming('sim', { quote: preview });
  assert.deepEqual(f.ids(), ['alterado', 'novo', 'reforcado', 'termos']);
  assert.match(f.sent.at(-1).text, /removi 1.*ausentes: 1.*Pendentes: 2/u);
  assert.ok(f.tasks()[0].receipt_sent_at);
  assert.deepEqual(f.llmCalls, []);
});

test('pipeline recusa a prévia antiga, ignora negação e só cancela confirmação pelo autor', async (t) => {
  const f = fixture(t);
  f.seed('um', 'O jogo vai longe.');
  await f.incoming('sim, por favor', { quote: { key: { id: 'legacy' }, text: legacyPreview } });
  assert.match(f.sent.at(-1)?.text, /Faça um novo pedido/u);
  await f.incoming('@Dudu Bot NÃO esqueça tudo relacionado a "o jogo"');
  await f.incoming('@Dudu Bot esqueça tudo sobre isso');
  assert.match(f.sent.at(-1)?.text, /Qual assunto específico/u);
  assert.deepEqual(f.tasks(), []);

  await f.incoming(`@${bot.split('@')[0]} apague tudo sobre "o jogo"`);
  const preview = f.sent.at(-1);
  assert.match(preview.text, /Encontrei 1 registro/u);
  await f.incoming('não', { quote: preview, actor: otherAuthor });
  assert.equal(f.tasks()[0].status, 'awaiting');
  await f.incoming('não apague', { quote: preview });
  assert.equal(f.tasks()[0].status, 'cancelled');
  assert.match(f.sent.at(-1).text, /Pedido cancelado/u);
  f.restart();
  await f.incoming('sim', { quote: preview });
  assert.deepEqual(f.ids(), ['um']);
  assert.deepEqual(f.reconciled, []);
  assert.deepEqual(f.observed, []);
  assert.deepEqual(f.llmCalls, []);
});

test('pipeline não habilita uma prévia que falhou, uma tarefa expirada ou ferramentas desligadas', async (t) => {
  const f = fixture(t);
  f.seed('um', 'O jogo está vivo.');
  f.failWhen((text) => text?.startsWith('Encontrei'));
  await f.incoming(requestText, { id: 'draft-failed' });
  assert.equal(f.tasks()[0].status, 'draft');
  assert.equal(f.tasks()[0].anchor_message_id, null);
  f.failWhen(() => false);
  await f.incoming(requestText, { id: 'draft-failed' });
  assert.equal(f.sent.length, 0);
  await f.incoming(requestText, { id: 'expires' });
  const expiryPreview = f.sent.at(-1);
  f.db().prepare('UPDATE analytics.fun_persona_lore_tasks SET expires_at = ? WHERE request_message_id = ?')
    .run(Date.now() - 1, 'expires');
  await f.incoming('sim', { quote: expiryPreview });
  assert.match(f.sent.at(-1)?.text, /A confirmação expirou/u);
  f.settings.personaToolsEnabled = false;
  await f.incoming(requestText, { id: 'disabled' });
  assert.equal(f.tasks().length, 2);
  assert.deepEqual(f.ids(), ['um']);
  assert.deepEqual(f.reconciled, []);
  assert.deepEqual(f.observed, []);
  assert.deepEqual(f.llmCalls, []);
});

test('pipeline pede confirmação para exclusões explícitas de lore e preserva a conversa normal', async (t) => {
  const f = fixture(t, { liveLlm: true });
  f.seed('um', 'Hoje o jogo virou piada.');
  f.seed('alheio', 'O jogozinho foi cancelado.');
  const normal = 'Bot, essa história é mentira!';
  await f.incoming(normal);
  assert.deepEqual(f.reconciled, [normal]);
  assert.deepEqual(f.observed, [normal]);
  assert.ok(f.llmCalls.some(({ task }) => task === 'persona'), 'o gerador recebe a conversa comum com LLM ligada');
  const beforeLore = f.llmCalls.length;
  await f.incoming('sim, por favor', { quote: {
    key: { id: 'legacy-forget' },
    text: 'O jogo apareceu em vários fatos da lore. Posso esquecer os registros sobre ele?',
  } });
  assert.match(f.sent.at(-1)?.text, /Faça um novo pedido/u);
  assert.deepEqual(f.ids(), ['alheio', 'um']);
  assert.deepEqual(f.tasks(), []);
  const requests = [
    'Bot, apague o jogo da lore',
    'Bot, tire das memórias do grupo o jogo',
    '@Dudu Bot você consegue esquecer tudo sobre o jogo?',
    'Bot, você pode apagar o jogo da lore',
    'Apague o jogo da lore, Dudu Bot!',
    'Por favor, Bot, apague tudo sobre o jogo',
    'Bot, limpa tudo sobre o jogo',
    'Bot, some com o jogo da lore',
    'Bot, arranca o jogo da lore',
    'Arranca da lore o jogo, Dudu Bot!',
  ];
  for (const request of requests) {
    await f.incoming(request);
    assert.match(f.sent.at(-1)?.text, /Encontrei 1 registro na lore sobre “o jogo”/u);
    assert.deepEqual(f.ids(), ['alheio', 'um']);
  }
  const preview = f.sent.at(-1);
  const previews = f.sent.length;

  for (const negative of [
    'Bot, não limpa os registros sobre o jogo',
    'Bot, não some com o jogo da lore',
    'Bot, não limpem os registros da lore',
    'Bot, eu não quero que você apague o jogo da lore',
  ]) {
    await f.incoming(negative);
  }
  assert.equal(f.sent.length, previews);
  for (const ambiguous of [
    'Bot, apague o jogo ou o torneio da lore',
    'Bot, faz a boa e apaga da lore',
    'Bot, limpem os registros da lore',
  ]) {
    await f.incoming(ambiguous);
    assert.match(f.sent.at(-1)?.text, /Qual assunto específico/u);
  }
  assert.equal(f.tasks().length, requests.length);
  assert.deepEqual(f.ids(), ['alheio', 'um']);

  await f.incoming('sim, por favor', { quote: preview });
  assert.match(f.sent.at(-1)?.text, /removi 1/u);
  assert.deepEqual(f.ids(), ['alheio']);
  assert.equal(f.llmCalls.length, beforeLore);
  assert.deepEqual(f.reconciled, [normal]);
  assert.deepEqual(f.observed, [normal]);
});

test('confirmação curta sem plano não remove lore pelo executor ou pelo reconciliador', async (t) => {
  const f = fixture(t, { liveLlm: true });
  f.seed('um', 'Hoje o jogo virou piada.');
  const executor = createPersonaToolExecutor({
    chaosService: {},
    memoryRepository: f.memory(),
    groupMemoryService: f.groupMemory(),
  });
  const byId = { name: 'lore_remove', arguments: { id: 'um' } };
  const byQuery = { name: 'lore_remove', arguments: { query: 'o jogo' } };
  for (const [call, text] of [[byId, 'sim, por favor'], [byQuery, 'beleza'], [byQuery, 'pode apagar']]) {
    const result = await executor.execute(call, {
      scopeKey: group,
      text,
      quotedParticipant: bot,
      quotedMessageId: 'legacy-stanza-123',
      quotedText: '',
    });
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'lore-preview-required');
    assert.deepEqual(f.ids(), ['um']);
  }

  let reconcilerLlmCalls = 0;
  const reconciliation = createLoreReconciliationService({
    memoryRepository: f.memory(),
    generateZen: async () => {
      reconcilerLlmCalls += 1;
      return '{"removals":[{"factId":"um","reason":"suposto aceite"}]}';
    },
  });
  for (const text of ['pode apagar', 'sim, pode apagar', 'pode apagar?']) {
    const result = await reconciliation.observe({
      scopeKey: group, text, quotedText: '', funConfig: f.settings,
    });
    assert.equal(result.reason, 'not-requested');
    assert.deepEqual(f.ids(), ['um']);
  }
  assert.equal(reconcilerLlmCalls, 0);

  const explicit = await executor.execute(byId, { scopeKey: group, text: 'Retire o registro da lore por ID.' });
  assert.equal(explicit.ok, true);
  assert.deepEqual(f.ids(), []);
});
