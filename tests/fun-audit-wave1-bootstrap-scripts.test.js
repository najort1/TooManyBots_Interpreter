import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const DATA_MODULES = [
  'fun/services/data/guessGameFallback.js',
  'fun/services/data/mathPuzzleGenerator.js',
  'fun/services/data/moviesFallback.js',
  'fun/services/data/riddles.js',
  'fun/services/data/whoAmIFallback.js',
  'fun/services/data/wordsFallback.js',
];

test('R1: .gitignore é UTF-8 limpo e não ignora os 6 módulos em fun/services/data/', () => {
  const gitignoreBuf = fs.readFileSync(path.join(ROOT, '.gitignore'));
  assert.equal(gitignoreBuf.includes(0), false, '.gitignore não deve conter bytes nulos UTF-16');

  for (const relPath of DATA_MODULES) {
    assert.equal(fs.existsSync(path.join(ROOT, relPath)), true, `Arquivo ausente: ${relPath}`);
    let ignored = false;
    let stdout = '';
    try {
      stdout = execFileSync('git', ['check-ignore', '-v', relPath], {
        cwd: ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      // `git check-ignore` usa EXATAMENTE status 1 para "não ignorado". Qualquer
      // outro código (128 = repositório ausente/Git quebrado, 129 = uso
      // inválido...) é erro de infraestrutura: falhar aqui evita aprovar o
      // requisito sem nunca ter consultado o Git.
      assert.equal(
        err.status,
        1,
        `git check-ignore falhou com status ${err.status} para ${relPath}: ` +
          `${String(err.stderr || err.message || '').trim().slice(0, 200)}`
      );
      ignored = false;
    }
    if (stdout) ignored = Boolean(stdout.trim());
    assert.equal(ignored, false, `${relPath} não pode estar ignorado pelo .gitignore`);
  }
});

test('R1: os 6 módulos de dados, dailyChallengeService e a facade fun/index.js importam sem erro', async () => {
  for (const relPath of DATA_MODULES) {
    const mod = await import(`../${relPath}`);
    assert.ok(mod, `Falha ao importar ${relPath}`);
  }
  const daily = await import('../fun/services/dailyChallengeService.js');
  assert.equal(typeof daily.createDailyChallengeService, 'function');

  // F01: a fachada do bot (createFunModule) precisa carregar TODAS as suas
  // dependências de runtime — importar só serviços isolados não pegaria um
  // import quebrado no caminho real de boot.
  const funIndex = await import('../fun/index.js');
  assert.equal(typeof funIndex.createFunModule, 'function');
  assert.equal(typeof funIndex.resolveFunConfig, 'function');
  const funModule = funIndex.createFunModule({ getConfig: () => ({}), getLogger: () => null });
  assert.equal(typeof funModule.onIncomingMessage, 'function');
  assert.equal(typeof funModule.init, 'function');
});

test('R2 & R3: catálogos sem aliases incompatíveis e sem duplicatas', async () => {
  const { FALLBACK_GAMES } = await import('../fun/services/data/guessGameFallback.js');
  const { FALLBACK_MOVIES } = await import('../fun/services/data/moviesFallback.js');
  const { RIDDLES } = await import('../fun/services/data/riddles.js');

  const itTakesTwo = FALLBACK_GAMES.find((g) => g.game === 'It Takes Two');
  assert.ok(itTakesTwo, 'It Takes Two deve existir no catálogo');
  assert.equal(
    itTakesTwo.aliases.map((a) => a.toLowerCase()).includes('a way out'),
    false,
    'It Takes Two não deve aceitar "a way out"'
  );

  const seenGames = new Set();
  for (const entry of FALLBACK_GAMES) {
    const key = entry.game.toLowerCase().trim();
    assert.equal(seenGames.has(key), false, `Jogo duplicado no catálogo: ${entry.game}`);
    seenGames.add(key);
  }

  const endgame = FALLBACK_MOVIES.find((m) => m.movie === 'Vingadores: Ultimato');
  assert.ok(endgame, 'Vingadores: Ultimato deve existir no catálogo');
  assert.equal(
    endgame.aliases.map((a) => a.toLowerCase()).includes('vingadores'),
    false,
    'Vingadores: Ultimato não deve aceitar alias genérico "vingadores"'
  );

  const wingsRiddle = RIDDLES.find((r) => /Tem asas mas nao voa/i.test(r.riddle));
  assert.ok(wingsRiddle, 'Enigma "Tem asas mas nao voa" deve existir');
  assert.equal(
    wingsRiddle.answers.map((a) => a.toLowerCase()).includes('aviao'),
    false,
    'Enigma sobre não voar não deve aceitar "aviao"'
  );
});

test('R4: scrambleWord nunca retorna a palavra original quando há >= 2 letras distintas', async () => {
  const { scrambleWord } = await import('../fun/services/data/wordsFallback.js');
  const identityRng = () => 0.999999;

  for (const word of ['CASA', 'ABAB', 'AAB', 'MARATONA']) {
    const out = scrambleWord(word, identityRng);
    assert.notEqual(
      out.replace(/ • /g, ''),
      word,
      `scrambleWord("${word}") retornou a palavra idêntica com RNG determinístico`
    );
    assert.equal(
      out.replace(/ • /g, '').split('').sort().join(''),
      word.split('').sort().join(''),
      `scrambleWord("${word}") deve preservar exatamente as mesmas letras`
    );
  }

  assert.equal(scrambleWord('AAA', identityRng), 'A • A • A');
});

function createCleanupTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE fun_user_stats (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      coins INTEGER DEFAULT 0,
      xp INTEGER DEFAULT 0,
      level INTEGER DEFAULT 1,
      message_count INTEGER DEFAULT 0
    );
    CREATE TABLE fun_job_attempts (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      job_id TEXT
    );
    CREATE TABLE fun_coin_ledger (
      scope_key TEXT NOT NULL,
      from_jid TEXT,
      to_jid TEXT,
      amount INTEGER,
      reason TEXT
    );
    CREATE TABLE fun_user_profiles (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      raw_note TEXT
    );
  `);

  const scope = '120363390006674987@g.us';
  // Conta real sintética que satisfazia as antigas heurísticas (prefixo 5511999 + 5000 coins, 0 xp, 0 msgs)
  db.prepare(`INSERT INTO fun_user_stats VALUES (?, ?, 5000, 0, 1, 0)`).run(
    scope,
    '5511999123456@s.whatsapp.net'
  );
  db.prepare(`INSERT INTO fun_job_attempts VALUES (?, ?, 'dev')`).run(
    scope,
    '5511999123456@s.whatsapp.net'
  );
  db.prepare(`INSERT INTO fun_coin_ledger VALUES (?, 'system', ?, 5000, 'daily')`).run(
    scope,
    '5511999123456@s.whatsapp.net'
  );

  // Conta de fixture explícita (marcada com reason = 'seed-test')
  db.prepare(`INSERT INTO fun_user_stats VALUES (?, ?, 5000, 0, 1, 0)`).run(
    scope,
    'fixture-tester-1@s.whatsapp.net'
  );
  db.prepare(`INSERT INTO fun_job_attempts VALUES (?, ?, 'dev')`).run(
    scope,
    'fixture-tester-1@s.whatsapp.net'
  );
  db.prepare(`INSERT INTO fun_coin_ledger VALUES (?, 'system', ?, 5000, 'seed-test')`).run(
    scope,
    'fixture-tester-1@s.whatsapp.net'
  );

  return { db, scope };
}

/**
 * Cenário F41: usuário REAL que se auto-marcou com o texto do fixture.
 * `fun_user_profiles.raw_note` é escrito pelo próprio usuário via `/perfil set`,
 * então ele NÃO pode ser seletor de limpeza — senão o `--apply` apaga carteira,
 * emprego e perfil de quem só escreveu uma nota.
 */
function createMarkerCollisionTestDb() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE fun_user_stats (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      coins INTEGER DEFAULT 0,
      xp INTEGER DEFAULT 0,
      level INTEGER DEFAULT 1,
      message_count INTEGER DEFAULT 0
    );
    CREATE TABLE fun_job_attempts (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      job_id TEXT
    );
    CREATE TABLE fun_user_jobs (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      job_id TEXT
    );
    CREATE TABLE fun_coin_ledger (
      scope_key TEXT NOT NULL,
      from_jid TEXT,
      to_jid TEXT,
      amount INTEGER,
      reason TEXT
    );
    CREATE TABLE fun_user_profiles (
      scope_key TEXT NOT NULL,
      user_jid TEXT NOT NULL,
      nickname TEXT,
      bio TEXT,
      title TEXT,
      raw_note TEXT
    );
  `);

  const scope = '120363390006674987@g.us';
  const fixtureJid = 'fixture-tester-1@s.whatsapp.net';
  // Dois usuários reais que colaram o texto do marker em `/perfil set`.
  const impostorExact = '5511988887777@s.whatsapp.net';
  const impostorTagged = '5511977776666@s.whatsapp.net';

  const seedUser = (jid, { coins, xp, level, messages, jobId, nickname, note }) => {
    db.prepare(`INSERT INTO fun_user_stats VALUES (?, ?, ?, ?, ?, ?)`).run(
      scope,
      jid,
      coins,
      xp,
      level,
      messages
    );
    db.prepare(`INSERT INTO fun_job_attempts VALUES (?, ?, ?)`).run(scope, jid, jobId);
    db.prepare(`INSERT INTO fun_user_jobs VALUES (?, ?, ?)`).run(scope, jid, jobId);
    db.prepare(`INSERT INTO fun_user_profiles VALUES (?, ?, ?, ?, ?, ?)`).run(
      scope,
      jid,
      nickname,
      'bio real',
      'title real',
      note
    );
    db.prepare(`INSERT INTO fun_coin_ledger VALUES (?, 'system', ?, ?, 'daily')`).run(
      scope,
      jid,
      coins
    );
  };

  seedUser(impostorExact, {
    coins: 777,
    xp: 900,
    level: 3,
    messages: 40,
    jobId: 'bombeiro',
    nickname: 'Impostor Exato',
    note: 'seed-test',
  });
  seedUser(impostorTagged, {
    coins: 321,
    xp: 150,
    level: 2,
    messages: 7,
    jobId: 'estagiario',
    nickname: 'Impostor Tagueado',
    note: 'minha nota pessoal [fixture:seed-test] favorita',
  });

  // Fixture real do subsistema: só o ledger marca (reason = 'seed-test').
  db.prepare(`INSERT INTO fun_user_stats VALUES (?, ?, 5000, 0, 1, 0)`).run(scope, fixtureJid);
  db.prepare(`INSERT INTO fun_job_attempts VALUES (?, ?, 'dev')`).run(scope, fixtureJid);
  db.prepare(`INSERT INTO fun_user_jobs VALUES (?, ?, 'dev')`).run(scope, fixtureJid);
  db.prepare(`INSERT INTO fun_coin_ledger VALUES (?, 'system', ?, 5000, 'seed-test')`).run(
    scope,
    fixtureJid
  );

  return { db, scope, fixtureJid, impostors: [impostorExact, impostorTagged] };
}

function snapshotUsers(db, scope, jids) {
  const placeholders = jids.map(() => '?').join(',');
  const pick = (sql, params = []) => db.prepare(sql).all(scope, ...params, ...jids);
  return {
    stats: pick(
      `SELECT user_jid, coins, xp, level, message_count FROM fun_user_stats
       WHERE scope_key = ? AND user_jid IN (${placeholders}) ORDER BY user_jid`,
      []
    ),
    jobs: pick(
      `SELECT user_jid, job_id FROM fun_user_jobs
       WHERE scope_key = ? AND user_jid IN (${placeholders}) ORDER BY user_jid`,
      []
    ),
    profiles: pick(
      `SELECT user_jid, nickname, bio, title, raw_note FROM fun_user_profiles
       WHERE scope_key = ? AND user_jid IN (${placeholders}) ORDER BY user_jid`,
      []
    ),
    ledger: pick(
      `SELECT from_jid, to_jid, amount, reason FROM fun_coin_ledger
       WHERE scope_key = ? AND to_jid IN (${placeholders}) ORDER BY to_jid, amount`,
      []
    ),
  };
}

test('F41: raw_note editável pelo usuário NUNCA seleciona alvo de limpeza (job + coins)', async () => {
  const { findFixtureTargetJids, runCleanupJobTestData } = await import(
    '../fun/scripts/cleanup-job-test-data.mjs'
  );
  const { findCoinFixtureJids, runCleanupTestCoins } = await import(
    '../fun/scripts/cleanup-test-coins.mjs'
  );

  // 1) Nenhum dos dois módulos consulta raw_note em código de produção.
  assert.equal(
    findFixtureTargetJids.toString().includes('raw_note'),
    false,
    'cleanup-job-test-data não pode selecionar por raw_note'
  );
  assert.equal(
    findCoinFixtureJids.toString().includes('raw_note'),
    false,
    'cleanup-test-coins não pode selecionar por raw_note'
  );

  // 2) Seleção automática: só quem o ledger de fixtures marcou.
  {
    const { db, scope, fixtureJid, impostors } = createMarkerCollisionTestDb();
    assert.deepEqual(findFixtureTargetJids(db, { scopeKey: scope }), [fixtureJid]);
    assert.deepEqual(findCoinFixtureJids(db, { scopeKey: scope }), [fixtureJid]);

    const before = snapshotUsers(db, scope, impostors);
    for (const stats of Object.values(before)) {
      assert.ok(stats.length > 0, 'snapshot precisa conter linhas dos usuários reais');
    }

    const jobPreview = runCleanupJobTestData(db, { group: scope });
    assert.deepEqual(jobPreview.targetJids, [fixtureJid]);
    const coinsPreview = runCleanupTestCoins(db, { group: scope });
    assert.deepEqual(coinsPreview.targetJids, [fixtureJid]);

    const jobApplied = runCleanupJobTestData(db, { group: scope, apply: true });
    assert.equal(jobApplied.mode, 'apply');
    assert.deepEqual(jobApplied.targetJids, [fixtureJid]);
    const coinsApplied = runCleanupTestCoins(db, { group: scope, apply: true });
    assert.equal(coinsApplied.mode, 'apply');
    assert.deepEqual(coinsApplied.targetJids, [fixtureJid]);

    // 3) --apply preserva 100% de carteira, emprego e perfil dos usuários reais.
    assert.deepEqual(
      snapshotUsers(db, scope, impostors),
      before,
      'usuários com raw_note igual ao marker não podem perder carteira/emprego/perfil'
    );
    const fixtureLeft = db
      .prepare(`SELECT COUNT(*) AS c FROM fun_user_stats WHERE scope_key = ? AND user_jid = ?`)
      .get(scope, fixtureJid).c;
    assert.equal(fixtureLeft, 0, 'o fixture real continua removível');
    db.close();
  }

  // 4) A lista explícita do operador (`--jids`) continua valendo — decisão humana.
  {
    const { db, scope, fixtureJid, impostors } = createMarkerCollisionTestDb();
    const [chosen] = impostors;
    assert.deepEqual(
      findFixtureTargetJids(db, { scopeKey: scope, fixtureMarker: '', jids: [chosen] }),
      [chosen]
    );
    const applied = runCleanupJobTestData(db, {
      group: scope,
      apply: true,
      fixtureMarker: '',
      jids: [chosen],
    });
    assert.deepEqual(applied.targetJids, [chosen]);
    const survivors = db
      .prepare(`SELECT user_jid FROM fun_user_stats WHERE scope_key = ? ORDER BY user_jid`)
      .all(scope)
      .map((r) => r.user_jid);
    assert.equal(survivors.includes(chosen), false, '--jids remove exatamente o que o operador pediu');
    assert.equal(survivors.includes(fixtureJid), true, 'sem marker, o fixture não é tocado');
    db.close();
  }
});

test('R5: cleanup-job-test-data.mjs é preview por padrão, exige escopo e preserva conta real sintética', async () => {
  const { runCleanupJobTestData } = await import('../fun/scripts/cleanup-job-test-data.mjs');
  const { db, scope } = createCleanupTestDb();

  assert.throws(() => runCleanupJobTestData(db, {}), /--group/);

  const preview = runCleanupJobTestData(db, { group: scope });
  assert.equal(preview.mode, 'preview');
  assert.deepEqual(preview.targetJids, ['fixture-tester-1@s.whatsapp.net']);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS c FROM fun_user_stats WHERE scope_key = ?`).get(scope).c,
    2,
    'Preview não pode remover nenhum registro'
  );

  const applied = runCleanupJobTestData(db, { group: scope, apply: true });
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.deleted.fun_user_stats, 1);
  assert.equal(applied.deleted.fun_job_attempts, 1);

  const remaining = db
    .prepare(`SELECT user_jid FROM fun_user_stats WHERE scope_key = ?`)
    .all(scope)
    .map((r) => r.user_jid);
  assert.deepEqual(remaining, ['5511999123456@s.whatsapp.net']);
  db.close();
});

test('R5: cleanup-test-coins.mjs é preview por padrão, exige escopo e preserva conta real sintética', async () => {
  const { runCleanupTestCoins } = await import('../fun/scripts/cleanup-test-coins.mjs');
  const { db, scope } = createCleanupTestDb();

  assert.throws(() => runCleanupTestCoins(db, {}), /--group/);

  const preview = runCleanupTestCoins(db, { group: scope });
  assert.equal(preview.mode, 'preview');
  assert.deepEqual(preview.targetJids, ['fixture-tester-1@s.whatsapp.net']);
  assert.equal(
    db.prepare(`SELECT COUNT(*) AS c FROM fun_user_stats WHERE scope_key = ?`).get(scope).c,
    2,
    'Preview não pode remover nenhum registro'
  );

  const applied = runCleanupTestCoins(db, { group: scope, apply: true });
  assert.equal(applied.mode, 'apply');
  assert.equal(applied.deleted.stats, 1);
  assert.equal(applied.deleted.fun_coin_ledger, 1);

  const remaining = db
    .prepare(`SELECT user_jid FROM fun_user_stats WHERE scope_key = ?`)
    .all(scope)
    .map((r) => r.user_jid);
  assert.deepEqual(remaining, ['5511999123456@s.whatsapp.net']);
  db.close();
});

test('R6: probes usam fixtures sintéticas offline por padrão e validam escopo/endpoint no modo live', async () => {
  const liveProbe = await import('../fun/scripts/probe-live-real-data.mjs');
  const marryProbe = await import('../fun/scripts/probe-marry-live.mjs');

  const res1 = await liveProbe.runLiveRealDataProbe();
  assert.equal(res1.mode, 'synthetic-offline');
  assert.equal(res1.source, 'synthetic');
  assert.equal(res1.liveSent, false);

  const res2 = await marryProbe.runMarryLiveProbe();
  assert.equal(res2.mode, 'synthetic-offline');
  assert.equal(res2.source, 'synthetic');
  assert.equal(res2.liveSent, false);

  assert.throws(() => liveProbe.validateProbeOptions({ allowRealData: true }), /--group/);
  assert.throws(() => marryProbe.validateMarryProbeOptions({ allowRealData: true }), /--group/);

  assert.throws(
    () =>
      liveProbe.validateProbeOptions({
        liveLlm: true,
        baseUrl: 'https://api.exemplo-externo.com/v1',
      }),
    /Destino externo bloqueado/
  );
  assert.throws(
    () =>
      marryProbe.validateMarryProbeOptions({
        liveLlm: true,
        baseUrl: 'https://api.exemplo-externo.com/v1',
      }),
    /Destino externo bloqueado/
  );

  assert.doesNotThrow(() =>
    liveProbe.validateProbeOptions({
      liveLlm: true,
      baseUrl: 'http://127.0.0.1:8080/v1',
    })
  );
  assert.doesNotThrow(() =>
    marryProbe.validateMarryProbeOptions({
      liveLlm: true,
      baseUrl: 'https://api.exemplo-externo.com/v1',
      allowedHosts: ['api.exemplo-externo.com'],
    })
  );
});

test('F44: openaiChatComplete usa redirect:"error" com disallowRedirects/FUN_LLM_DISALLOW_REDIRECTS=1', async () => {
  const { openaiChatComplete, shouldDisallowRedirects, openaiPing } = await import(
    '../fun/llm/openaiClient.js'
  );

  const calls = [];
  const fetchSpy = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, redirect: init?.redirect });
    return {
      ok: true,
      status: 200,
      json: async () => ({ choices: [{ message: { content: 'ok' } }] }),
      text: async () => '',
    };
  };

  const callWith = (options) =>
    openaiChatComplete({
      baseUrl: 'http://127.0.0.1:19998/v1',
      model: 'test-model',
      system: 'sys',
      prompt: 'oi',
      fetchImpl: fetchSpy,
      ...options,
    });

  const previous = process.env.FUN_LLM_DISALLOW_REDIRECTS;
  try {
    // 1) Opt-in explícito por opção.
    calls.length = 0;
    await callWith({ disallowRedirects: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].redirect, 'error', 'disallowRedirects deve forçar redirect:"error"');

    // 2) Opt-in por ambiente — é o gate que os probes live ligam.
    delete process.env.FUN_LLM_DISALLOW_REDIRECTS;
    assert.equal(shouldDisallowRedirects(false), false);
    assert.equal(shouldDisallowRedirects(true), true);

    process.env.FUN_LLM_DISALLOW_REDIRECTS = '1';
    assert.equal(shouldDisallowRedirects(false), true);
    calls.length = 0;
    await callWith({});
    assert.equal(calls[0].redirect, 'error', 'FUN_LLM_DISALLOW_REDIRECTS=1 deve valer para toda chamada');

    calls.length = 0;
    await openaiPing({ baseUrl: 'http://127.0.0.1:19998/v1', fetchImpl: fetchSpy });
    assert.ok(calls.length >= 1);
    for (const c of calls) {
      assert.equal(c.redirect, 'error', `openaiPing (${c.url}) deve bloquear redirect`);
    }

    // 3) Default preservado: runtime normal continua com o comportamento do Node.
    delete process.env.FUN_LLM_DISALLOW_REDIRECTS;
    calls.length = 0;
    await callWith({});
    assert.equal(calls[0].redirect, undefined, 'sem opt-in, nenhum redirect é imposto');
  } finally {
    if (previous === undefined) delete process.env.FUN_LLM_DISALLOW_REDIRECTS;
    else process.env.FUN_LLM_DISALLOW_REDIRECTS = previous;
  }
});

test('F44: probes live ligam FUN_LLM_DISALLOW_REDIRECTS antes do ping e restauram no finally', async () => {
  const liveProbe = await import('../fun/scripts/probe-live-real-data.mjs');
  const marryProbe = await import('../fun/scripts/probe-marry-live.mjs');

  const previous = process.env.FUN_LLM_DISALLOW_REDIRECTS;
  const previousFetch = globalThis.fetch;
  try {
    delete process.env.FUN_LLM_DISALLOW_REDIRECTS;

    // Guard puro: liga '1' e restaura o valor anterior exatamente.
    const restore = liveProbe.enableLiveLlmRedirectGuard(process.env);
    assert.equal(process.env.FUN_LLM_DISALLOW_REDIRECTS, '1');
    restore();
    assert.equal(process.env.FUN_LLM_DISALLOW_REDIRECTS, undefined);

    // Probe real em modo live: o ping do LLM precisa sair com redirect:"error".
    for (const [probe, run] of [
      [liveProbe, () => liveProbe.runLiveRealDataProbe({ liveLlm: true, baseUrl: 'http://127.0.0.1:19997/v1' })],
      [marryProbe, () => marryProbe.runMarryLiveProbe({ liveLlm: true, baseUrl: 'http://127.0.0.1:19997/v1' })],
    ]) {
      assert.equal(typeof probe.enableLiveLlmRedirectGuard, 'function');
      const seen = [];
      globalThis.fetch = async (url, init) => {
        seen.push({ url: String(url), redirect: init?.redirect });
        throw new Error('probe-fetch-blocked-for-test');
      };
      await assert.rejects(run(), /probe-fetch-blocked-for-test/);
      assert.ok(seen.length >= 1, 'o probe precisa ter tentado o ping');
      for (const call of seen) {
        assert.equal(call.redirect, 'error', `ping ${call.url} deve bloquear redirect`);
      }
      assert.equal(
        process.env.FUN_LLM_DISALLOW_REDIRECTS,
        undefined,
        'o guard precisa ser restaurado mesmo quando o probe falha'
      );
    }
  } finally {
    globalThis.fetch = previousFetch;
    if (previous === undefined) delete process.env.FUN_LLM_DISALLOW_REDIRECTS;
    else process.env.FUN_LLM_DISALLOW_REDIRECTS = previous;
  }
});
