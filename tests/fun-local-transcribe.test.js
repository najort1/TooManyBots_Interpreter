/**
 * fun/utils/localTranscribe.js — limites, contrato de motivo e disciplina de
 * temporário/concorrência.
 *
 * Camadas cobertas:
 * 1. `describeLocalTranscriber` (checagem barata usada para "armado");
 * 2. validações de entrada e de modelo que não devem tocar em processo nenhum;
 * 3. máquina de estados do transcritor com um `spawn` instrumentado
 *    (busy/fail-fast, timeout com kill+close, mapeamento de motivo, sucesso);
 * 4. limpeza do diretório temporário privado em sucesso E em falha;
 * 5. oráculo real: ffmpeg de verdade decodificando Ogg/Opus e rejeitando
 *    mídia inválida/duração acima do limite.
 *
 * O teste end-to-end com o modelo ggml real é opt-in (não versionamos 148 MB):
 * roda apenas quando `TMB_WHISPER_MODEL` e `TMB_WHISPER_TEST_AUDIO` apontam para
 * o modelo provisionado e para a mídia de prova.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  LOCAL_TRANSCRIBE_LIMITS,
  LOCAL_TRANSCRIBE_REASONS,
  createLocalTranscriber,
  describeLocalTranscriber,
  getLocalTranscriberStatus,
} from '../fun/utils/localTranscribe.js';
import { resolveFfmpegBinary } from '../utils/ffmpegBinary.js';

const ffmpeg = (await resolveFfmpegBinary({})).path || '';
const skipNoFfmpeg = ffmpeg ? false : 'ffmpeg indisponível neste ambiente';

const createdRoots = [];

function makeRoot(name = 'tmb-local-transcribe') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
  createdRoots.push(root);
  return root;
}

/** Modelo de mentira: só precisa ser arquivo não vazio (o filtro não é real aqui). */
function makeModel(root) {
  const modelPath = path.join(root, 'ggml-base.bin');
  fs.writeFileSync(modelPath, 'modelo-fake-para-testes');
  return modelPath;
}

/** WAV canônico (RIFF/PCM 16 kHz mono) com `seconds` de silêncio. */
function wavOf(seconds) {
  const samples = Math.round(seconds * 16_000);
  const dataBytes = samples * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'latin1');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'latin1');
  buffer.write('fmt ', 12, 'latin1');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(16_000, 24);
  buffer.writeUInt32LE(32_000, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'latin1');
  buffer.writeUInt32LE(dataBytes, 40);
  return buffer;
}

function findArg(args, flag) {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : '';
}

/** Desfaz os DOIS níveis de escape de filtergraph aplicados pelo módulo. */
function unescapeFilterValue(value) {
  return String(value).replace(/\\(.)/g, '$1').replace(/\\(.)/g, '$1');
}

function filterOption(args, name) {
  const filter = findArg(args, '-af');
  const match = new RegExp(`${name}=(.*?)(?=:[a-z_]+=|$)`).exec(filter);
  return match ? unescapeFilterValue(match[1]) : '';
}

/**
 * `spawn` instrumentado: emula o ffmpeg por tipo de chamada e registra os
 * argumentos reais que o módulo montou.
 *
 * `behaviour.whisperText` escreve a transcrição no caminho de `destination=`
 * exatamente como o filtro whisper.cpp faz.
 */
function createStubSpawn({ decodeSeconds = 2, probeStderr, probeDelayMs = 0, decodeDelayMs = 0, behaviour = {} } = {}) {
  const calls = [];

  const spawnImpl = (binary, args, options) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdout = new EventEmitter();
    child.killed = false;
    child.kill = () => {
      child.killed = true;
      // Fecha depois do kill: é o que libera a vaga do módulo. No cenário de
      // filho travado o close NUNCA chega; no de `lateCloseMs` ele chega só
      // depois da carência (fecha tarde, mas fecha).
      if (behaviour?.whisper?.neverClose) return;
      const lateCloseMs = Number(behaviour?.whisper?.lateCloseMs || 0);
      setTimeout(() => child.emit('close', null), lateCloseMs > 0 ? lateCloseMs : 5);
    };

    const isWhisper = findArg(args, '-af').includes('whisper=');
    const isDecode = args.includes('-f') && findArg(args, '-f') === 'wav';
    const kind = isWhisper ? 'whisper' : isDecode ? 'decode' : 'probe';
    calls.push({ kind, binary, args, options });

    if (kind === 'decode') {
      const outPath = args[args.length - 1];
      const seconds = Number(behaviour.decodeSeconds ?? decodeSeconds);
      if (behaviour.decodeFails) {
        setTimeout(() => {
          child.stderr.emit('data', 'Invalid data found when processing input\n');
          child.emit('close', 1);
        }, decodeDelayMs);
        return child;
      }
      fs.writeFileSync(outPath, wavOf(seconds));
      setTimeout(() => child.emit('close', 0), decodeDelayMs);
      return child;
    }

    if (kind === 'probe') {
      const stderr =
        behaviour.probeStderr ??
        probeStderr ??
        [
          'Input #0, ogg, from \'input\':',
          '  Duration: 00:00:02.00, start: 0.000000, bitrate: 32 kb/s',
          '  Stream #0:0: Audio: opus, 48000 Hz, mono, fltp',
          '',
        ].join('\n');
      const code = behaviour.probeCode ?? 1;
      setTimeout(() => {
        child.stderr.emit('data', stderr);
        child.emit('close', code);
      }, probeDelayMs);
      return child;
    }

    // whisper
    const destination = filterOption(args, 'destination');
    const whisper = behaviour.whisper ?? {};
    if (whisper.neverClose || whisper.hangUntilKill) {
      // Fica pendurado até o módulo matar (o kill decide se fecha ou não).
      return child;
    }
    if (whisper.writeText !== undefined && destination) {
      fs.writeFileSync(destination, whisper.writeText);
    }
    setTimeout(() => {
      if (whisper.stderr) child.stderr.emit('data', whisper.stderr);
      child.emit('close', whisper.code ?? 0);
    }, whisper.delayMs ?? 0);
    return child;
  };

  spawnImpl.calls = calls;
  return spawnImpl;
}

/**
 * O módulo só cria diretórios `whisper-XXXX` dentro da raiz temporária; nada
 * mais. A raiz dos testes também guarda fixtures (modelo falso, áudio gerado),
 * então o que se verifica é que nenhum diretório de trabalho sobrou.
 */
function assertTempDirClean(root) {
  const leftovers = fs.readdirSync(root).filter((name) => name.startsWith('whisper-'));
  assert.deepEqual(leftovers, [], 'diretório de trabalho privado não pode sobrar');
}

test.after(() => {
  for (const root of createdRoots) {
    try {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // limpeza best-effort
    }
  }
});

// ── describeLocalTranscriber ────────────────────────────────────────────────

test('LOCAL_TRANSCRIBE_LIMITS: limites publicados são os que a integração documenta', () => {
  // Guarda de alinhamento: o default de parede do módulo precisa casar com a
  // config da persona (PERSONA_TRANSCRIBE_TIMEOUT_MS). Se alguém mexer num lado
  // só, este teste quebra e a documentação deixa de mentir em silêncio.
  assert.deepEqual(LOCAL_TRANSCRIBE_LIMITS, {
    maxAudioBytes: 16 * 1024 * 1024,
    maxAudioSeconds: 60,
    defaultTimeoutMs: 90_000,
  });
  assert.ok(Object.isFrozen(LOCAL_TRANSCRIBE_LIMITS), 'limites são imutáveis em runtime');
});

test('describeLocalTranscriber: sem caminho, caminho inexistente e arquivo real', () => {
  const root = makeRoot();

  assert.deepEqual(describeLocalTranscriber({}), {
    available: false,
    reason: LOCAL_TRANSCRIBE_REASONS.MODEL_NOT_CONFIGURED,
    modelPath: '',
  });
  assert.deepEqual(describeLocalTranscriber({ modelPath: '   ' }), {
    available: false,
    reason: LOCAL_TRANSCRIBE_REASONS.MODEL_NOT_CONFIGURED,
    modelPath: '',
  });

  const missing = path.join(root, 'nao-existe.bin');
  assert.deepEqual(describeLocalTranscriber({ modelPath: missing }), {
    available: false,
    reason: LOCAL_TRANSCRIBE_REASONS.MODEL_MISSING,
    modelPath: missing,
  });

  const empty = path.join(root, 'vazio.bin');
  fs.writeFileSync(empty, '');
  assert.equal(
    describeLocalTranscriber({ modelPath: empty }).reason,
    LOCAL_TRANSCRIBE_REASONS.MODEL_MISSING,
    'arquivo de 0 byte não é modelo utilizável'
  );

  const modelPath = makeModel(root);
  assert.deepEqual(describeLocalTranscriber({ modelPath }), {
    available: true,
    reason: '',
    modelPath,
  });
});

// ── validações que não disparam processo ────────────────────────────────────

test('transcribe: entrada inválida falha sem spawnar processo', async () => {
  const spawnImpl = createStubSpawn();
  const transcriber = createLocalTranscriber({ modelPath: '', spawnImpl });

  assert.deepEqual(await transcriber.transcribe(undefined), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_EMPTY,
  });
  assert.deepEqual(await transcriber.transcribe('nao-e-buffer'), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_EMPTY,
  });
  assert.deepEqual(await transcriber.transcribe(Buffer.alloc(0)), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_EMPTY,
  });
  assert.equal(spawnImpl.calls.length, 0, 'nenhum ffmpeg deve ser executado');
});

test('transcribe: mídia acima de 16 MiB é rejeitada sem spawnar processo', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn();
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), spawnImpl });

  const oversized = Buffer.alloc(LOCAL_TRANSCRIBE_LIMITS.maxAudioBytes + 1);
  assert.deepEqual(await transcriber.transcribe(oversized), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_TOO_LARGE,
  });
  assert.equal(spawnImpl.calls.length, 0, 'limite é checado antes de qualquer decodificação');
});

test('transcribe: modelo não configurado ou ausente falha sem spawnar processo', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn();

  const unconfigured = createLocalTranscriber({ spawnImpl });
  assert.deepEqual(await unconfigured.transcribe(Buffer.from('OggS')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.MODEL_NOT_CONFIGURED,
  });

  const missing = createLocalTranscriber({
    modelPath: path.join(root, 'sem-modelo.bin'),
    spawnImpl,
  });
  assert.deepEqual(await missing.transcribe(Buffer.from('OggS')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.MODEL_MISSING,
  });

  assert.equal(spawnImpl.calls.length, 0);
});

// ── concorrência: vaga única, fail-fast, liberação garantida ────────────────

test('transcribe: uma transcrição ativa por processo, fail-fast busy, vaga liberada depois', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText: 'oi', delayMs: 80 } } });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  const first = transcriber.transcribe(Buffer.from('OggS-primeira'));
  const second = await transcriber.transcribe(Buffer.from('OggS-segunda'));
  assert.deepEqual(second, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.BUSY });

  assert.deepEqual(await first, { ok: true, text: 'oi' });
  assertTempDirClean(root);

  // A vaga foi liberada: uma nova chamada volta a transcrever.
  const third = await transcriber.transcribe(Buffer.from('OggS-terceira'));
  assert.equal(third.ok, true);
  assertTempDirClean(root);
});

test('transcribe: timeout mata o filho, espera o close e libera a vaga', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText: 'tarde demais', delayMs: 5_000 } } });
  const transcriber = createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    timeoutMs: 40,
    spawnImpl,
  });

  const result = await transcriber.transcribe(Buffer.from('OggS-lenta'));
  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.TIMEOUT });

  const whisperCall = spawnImpl.calls.find((call) => call.kind === 'whisper');
  assert.ok(whisperCall, 'o filtro whisper deve ter sido iniciado');

  assertTempDirClean(root);
  // Nada de vaga presa: chamada seguinte não pode voltar 'busy'.
  const next = await transcriber.transcribe(Buffer.from('OggS-depois'));
  assert.notEqual(next.reason, LOCAL_TRANSCRIBE_REASONS.BUSY);
});

// ── mapeamento de motivo ───────────────────────────────────────────────────

test('transcribe: mídia sem trilha de áudio é unreadable', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    behaviour: { probeStderr: 'Input #0, mov, from \'input\':\n  Stream #0:0: Video: h264\n' },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS-sem-audio')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE,
  });
  assertTempDirClean(root);
});

test('transcribe: arquivo não reconhecido pelo ffmpeg é unreadable', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    behaviour: { probeStderr: 'input: Invalid data found when processing input\n' },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('lixo')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE,
  });
});

test('transcribe: falha de decodificação é unreadable', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({ behaviour: { decodeFails: true } });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS-quebrado')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE,
  });
  assertTempDirClean(root);
});

test('transcribe: build sem o filtro whisper é whisper-unsupported', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    behaviour: {
      whisper: { code: 1, stderr: 'No such filter: \'whisper\'\nError reinitializing filters!\n' },
    },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.WHISPER_UNSUPPORTED,
  });
  assertTempDirClean(root);
});

test('transcribe: falha do whisper (modelo/corrida) é whisper-failed', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    behaviour: { whisper: { code: 1, stderr: 'Failed to load model from file\n' } },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.WHISPER_FAILED,
  });
  assertTempDirClean(root);
});

test('transcribe: silêncio/anotação sem fala é empty-transcript', async () => {
  const root = makeRoot();
  for (const writeText of ['   \n', '[BLANK_AUDIO]', ' [MÚSICA] \n']) {
    const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText } } });
    const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

    assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS-silencio')), {
      ok: false,
      reason: LOCAL_TRANSCRIBE_REASONS.EMPTY_TRANSCRIPT,
    });
    assertTempDirClean(root);
  }
});

// ── sucesso, limites de saída e escape de caminho ──────────────────────────

test('transcribe: sucesso devolve texto saneado e normaliza espaços', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    behaviour: { whisper: { writeText: '  olá,   tudo\nbem?  [MÚSICA] \n' } },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS-bom')), {
    ok: true,
    text: 'olá, tudo bem?',
  });
  assertTempDirClean(root);
});

test('transcribe: saída do whisper é limitada em caracteres', async () => {
  const root = makeRoot();
  const huge = 'a'.repeat(20_000);
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText: huge } } });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  const result = await transcriber.transcribe(Buffer.from('OggS-longa'));
  assert.equal(result.ok, true);
  assert.equal(result.text.length, 4_000, 'texto devolvido tem teto fixo');
});

test('transcribe: caminho do modelo e destino do texto vão escapados no filtergraph', async () => {
  const root = makeRoot();
  const modelPath = makeModel(root);
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText: 'ok' } } });
  const transcriber = createLocalTranscriber({ modelPath, tempDir: root, spawnImpl });

  await transcriber.transcribe(Buffer.from('OggS-escape'));

  const whisperArgs = spawnImpl.calls.find((call) => call.kind === 'whisper').args;
  const filter = findArg(whisperArgs, '-af');

  // Drive "C:" precisa ir escapado nos DOIS níveis do filtergraph (grafo e
  // opções do filtro), senão o parser corta o valor no ":" e o whisper nem roda.
  // O oráculo de verdade é o teste com ffmpeg real abaixo/adiante.
  assert.match(filter, /^whisper=model=[A-Za-z]\\\\:\//, 'drive do modelo escapado nos dois níveis');
  assert.match(filter, /language=auto/, 'detecção multilíngue automática é o padrão');
  assert.match(filter, /use_gpu=0/, 'transcrição em CPU');
  assert.match(filter, /format=text/);
  assert.match(filter, /destination=[A-Za-z]\\\\:\//, 'drive do destino escapado nos dois níveis');
  assert.doesNotMatch(filter, /(^|[^\\]):[A-Za-z]:\\/, 'nenhum drive cru sobrando no filtergraph');

  // O caminho que o módulo usa para ler o texto é exatamente o destino passado
  // (normalizado para `/`, que é como ele entra no filtergraph).
  const destination = filterOption(whisperArgs, 'destination');
  assert.match(destination, /whisper-[^/]+\/transcript\.txt$/, 'destino é o arquivo privado da invocação');
});

test('transcribe: cada invocação usa um diretório temporário privado próprio', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText: 'ok' } } });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  await transcriber.transcribe(Buffer.from('OggS-um'));
  await transcriber.transcribe(Buffer.from('OggS-dois'));

  const inputs = spawnImpl.calls
    .filter((call) => call.kind === 'probe')
    .map((call) => path.dirname(call.args[call.args.length - 1]));

  assert.equal(inputs.length, 2);
  assert.notEqual(inputs[0], inputs[1], 'diretório por invocação, não compartilhado');
  for (const dir of inputs) {
    assert.match(path.basename(dir), /^whisper-/, 'diretório privado com prefixo próprio');
  }
  assertTempDirClean(root);
});

test('transcribe: temporário é limpo mesmo quando o child spawn falha', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    behaviour: { probeStderr: 'Input #0, ogg\n  Stream #0:0: Audio: opus\n' },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });
  const original = spawnImpl;
  void original;

  // Segundo caso: binário desaparece entre o probe e o decode.
  const calls = [];
  const spawning = (binary, args, options) => {
    calls.push({ args });
    if (args.includes('-f') && args[args.length - 2] === 'wav') {
      const child = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      const error = new Error('spawn ENOENT');
      error.code = 'ENOENT';
      setTimeout(() => child.emit('error', error), 0);
      return child;
    }
    return spawnImpl(binary, args, options);
  };

  const result = await createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    spawnImpl: spawning,
  }).transcribe(Buffer.from('OggS-enoent'));

  assert.equal(result.ok, false);
  assert.equal(result.reason, LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE);
  assertTempDirClean(root);
});

test('transcribe: container sem duração declarada mas longo é rejeitado pelo WAV decodificado', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({
    // Duration: N/A é o que um container de duração desconhecida reporta; o
    // módulo então confia no áudio que realmente saiu da decodificação.
    behaviour: {
      probeStderr: 'Input #0, matroska,webm, from \'input\':\n  Duration: N/A, start: 0.000000, bitrate: N/A\n  Stream #0:0: Audio: opus\n',
      decodeSeconds: 60.4,
      whisper: { writeText: 'nao deveria transcrever' },
    },
  });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  assert.deepEqual(await transcriber.transcribe(Buffer.from('OggS-sem-duracao')), {
    ok: false,
    reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_TOO_LONG,
  });
  assert.equal(
    spawnImpl.calls.filter((call) => call.kind === 'whisper').length,
    0,
    'whisper nunca roda em áudio acima do limite'
  );
  assertTempDirClean(root);
});

test('transcribe: raiz temporária dedicada fica completamente vazia em sucesso e em falha', async () => {
  const root = makeRoot();
  const modelPath = makeModel(root);
  const workRoot = path.join(root, 'work');
  fs.mkdirSync(workRoot, { recursive: true });

  const okSpawn = createStubSpawn({ behaviour: { whisper: { writeText: 'tudo certo' } } });
  const ok = await createLocalTranscriber({ modelPath, tempDir: workRoot, spawnImpl: okSpawn })
    .transcribe(Buffer.from('OggS-ok'));
  assert.deepEqual(ok, { ok: true, text: 'tudo certo' });
  assert.deepEqual(fs.readdirSync(workRoot), [], 'sem sobra após sucesso');

  const failSpawn = createStubSpawn({ behaviour: { whisper: { code: 1, stderr: 'falhou' } } });
  const failed = await createLocalTranscriber({ modelPath, tempDir: workRoot, spawnImpl: failSpawn })
    .transcribe(Buffer.from('OggS-falha'));
  assert.equal(failed.ok, false);
  assert.deepEqual(fs.readdirSync(workRoot), [], 'sem sobra após falha');
});

// ── oráculo real de ffmpeg (sem modelo): container e duração ───────────────

function ffmpegToFile(args) {
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], { stdio: 'ignore' });
}

/**
 * ffmpeg REAL (spawn de verdade) com observação de qual passo rodou. Stub não
 * serve aqui: o ponto é provar que o binário respeita as restrições de entrada.
 */
function realFfmpegTracking() {
  const state = { whisperStarted: false };
  const spawnImpl = (binary, args, options) => {
    if (findArg(args, '-af').includes('whisper=')) state.whisperStarted = true;
    return spawn(binary, args, options);
  };
  return { spawnImpl, state };
}

test('ffmpeg real: Ogg/Opus decodifica e chega ao whisper (modelo inválido → whisper-failed)', { skip: skipNoFfmpeg }, async () => {
  const root = makeRoot();
  const sourceWav = path.join(root, 'fonte.wav');
  const oggPath = path.join(root, 'nota.ogg');

  ffmpegToFile(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '1', '-ar', '16000', sourceWav]);
  ffmpegToFile(['-y', '-i', sourceWav, '-ac', '1', '-ar', '48000', '-c:a', 'libopus', '-b:a', '32k', oggPath]);

  const oggBuffer = fs.readFileSync(oggPath);
  assert.equal(oggBuffer.subarray(0, 4).toString('latin1'), 'OggS', 'fixture é Ogg real');

  // Modelo inválido de propósito: prova que o container Opus foi decodificado e
  // que o filtro whisper foi realmente invocado (o erro vem da carga do modelo).
  const result = await createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    timeoutMs: 30_000,
  }).transcribe(oggBuffer);

  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.WHISPER_FAILED });
  assertTempDirClean(root);
});

test('ffmpeg real: duração acima do limite é rejeitada antes do whisper', { skip: skipNoFfmpeg }, async () => {
  const root = makeRoot();
  const sourceWav = path.join(root, 'longa.wav');
  ffmpegToFile(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-ac', '1', '-ar', '16000', sourceWav]);

  const { spawnImpl, state } = realFfmpegTracking();
  const result = await createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    maxDurationSeconds: 1,
    spawnImpl,
  }).transcribe(fs.readFileSync(sourceWav));

  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_TOO_LONG });
  assert.equal(state.whisperStarted, false, 'nada de transcrição parcial de áudio longo');
  assertTempDirClean(root);
});

test('ffmpeg real: bytes que não são mídia retornam audio-unreadable', { skip: skipNoFfmpeg }, async () => {
  const root = makeRoot();
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, timeoutMs: 30_000 });

  const result = await transcriber.transcribe(Buffer.from('isto nao e um audio, so texto puro'));
  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE });
  assertTempDirClean(root);
});

// ── orçamento único de parede e leitura offline da mídia ───────────────────

test('transcribe: orçamento de parede é único e decrescente entre os passos', async () => {
  const root = makeRoot();
  // Cada passo gasta ~60ms; se o módulo reiniciasse o orçamento por passo, o
  // whisper ganharia outros 120ms e o total passaria de 120ms.
  const spawnImpl = createStubSpawn({
    probeDelayMs: 60,
    decodeDelayMs: 60,
    behaviour: { whisper: { writeText: 'nao deveria rodar' } },
  });
  const transcriber = createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    timeoutMs: 120,
    spawnImpl,
  });

  const started = Date.now();
  const result = await transcriber.transcribe(Buffer.from('OggS-orcamento'));
  const elapsed = Date.now() - started;

  assert.equal(result.ok, false);
  assert.equal(result.reason, LOCAL_TRANSCRIBE_REASONS.TIMEOUT);

  // Oráculo comportamental: com orçamento por passo o whisper ganharia mais
  // 120ms e rodaria (ok=true). Só o orçamento compartilhado o impede.
  assert.equal(
    spawnImpl.calls.filter((call) => call.kind === 'whisper').length,
    0,
    'sem orçamento restante o whisper nem inicia'
  );
  assert.ok(elapsed < 400, `não pode acumular orçamento por passo (elapsed=${elapsed}ms)`);
  assertTempDirClean(root);
});

test('transcribe: mídia de entrada é confinada a protocolo file + demuxers autônomos, sem shell', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { writeText: 'ok' } } });
  const transcriber = createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl });

  await transcriber.transcribe(Buffer.from('OggS-offline'));

  const mediaCalls = spawnImpl.calls.filter((call) => call.kind === 'probe' || call.kind === 'decode');
  assert.equal(mediaCalls.length, 2, 'probe e decode leem a mídia não confiável');

  for (const call of mediaCalls) {
    const protocolIndex = call.args.indexOf('-protocol_whitelist');
    assert.ok(protocolIndex >= 0, `${call.kind} precisa restringir protocolo de entrada`);
    assert.equal(call.args[protocolIndex + 1], 'file', 'só arquivo local: sem http/rtmp/tcp');
    assert.ok(protocolIndex < call.args.indexOf('-i'), 'a restrição precisa valer para o input');

    // Protocolo local NÃO basta: playlist/segmentador é demuxer legítimo que
    // aponta para outros recursos. A lista de demuxers também é restrita.
    const formatIndex = call.args.indexOf('-format_whitelist');
    assert.ok(formatIndex >= 0, `${call.kind} precisa restringir demuxer de entrada`);
    assert.ok(formatIndex < call.args.indexOf('-i'), 'a restrição precisa valer para o input');
    const whitelist = call.args[formatIndex + 1].split(',');
    for (const required of ['ogg', 'wav', 'mp3', 'aac', 'mp4', 'mov', 'matroska', 'webm']) {
      assert.ok(whitelist.includes(required), `whitelist deve conter "${required}"`);
    }
    for (const banned of ['hls', 'm3u8', 'dash', 'concat', 'image2', 'lavfi', 'rtsp']) {
      assert.ok(!whitelist.includes(banned), `whitelist NÃO pode conter "${banned}"`);
    }
    // Ogg/Opus é o formato real da nota de voz do WhatsApp.
    assert.ok(whitelist.includes('ogg'), 'formato da nota de voz precisa estar liberado');
  }

  // O WAV intermediário (nosso) só pode ser lido como WAV no passo do modelo.
  const whisperCall = spawnImpl.calls.find((call) => call.kind === 'whisper');
  const whisperFormatIndex = whisperCall.args.indexOf('-format_whitelist');
  assert.ok(whisperFormatIndex >= 0, 'passo do whisper também restringe demuxer');
  assert.equal(whisperCall.args[whisperFormatIndex + 1], 'wav');

  for (const call of spawnImpl.calls) {
    assert.equal(call.options.shell, false, 'processo nunca é criado via shell');
  }
  assertTempDirClean(root);
});

test('transcribe: família MOV/MP4 fixa enable_drefs=0; outros containers não recebem a opção', async () => {
  const root = makeRoot();

  // Cabeçalho de MP4/M4A: 'ftyp' em 4..8.
  const mp4Like = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x20]),
    Buffer.from('ftypisom', 'latin1'),
    Buffer.alloc(64, 0),
  ]);
  const mp4Spawn = createStubSpawn({ behaviour: { whisper: { writeText: 'ok' } } });
  await createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl: mp4Spawn })
    .transcribe(mp4Like);
  for (const call of mp4Spawn.calls.filter((item) => item.kind === 'probe' || item.kind === 'decode')) {
    const index = call.args.indexOf('-enable_drefs');
    assert.ok(index >= 0, `${call.kind} deve fixar enable_drefs para MOV/MP4`);
    assert.equal(call.args[index + 1], '0', 'referência externa de dados deve ficar desligada');
    assert.ok(index < call.args.indexOf('-i'), 'opção de demuxer precisa vir antes do input');
  }

  // Ogg não é família MOV: passar a opção faria o ffmpeg falhar ("not found").
  const oggSpawn = createStubSpawn({ behaviour: { whisper: { writeText: 'ok' } } });
  await createLocalTranscriber({ modelPath: makeModel(root), tempDir: root, spawnImpl: oggSpawn })
    .transcribe(Buffer.from('OggS-nao-e-mp4'));
  for (const call of oggSpawn.calls) {
    assert.equal(call.args.indexOf('-enable_drefs'), -1, 'opção de demuxer não vaza para outros formatos');
  }
});

test('módulo: orçamento usa clock monotônico de verdade (performance.now)', () => {
  // Guarda de regressão: Date.now é relógio de parede e pode andar para trás/para
  // frente com ajuste de NTP, o que quebraria o orçamento único de parede.
  const source = fs.readFileSync(
    new URL('../fun/utils/localTranscribe.js', import.meta.url),
    'utf8'
  );
  assert.match(source, /from 'node:perf_hooks'/, 'deve importar o módulo de perf');
  assert.match(source, /performance\.now\(\)/, 'deve medir o prazo com performance.now');
  assert.doesNotMatch(source, /Date\.now\(/, 'nenhum uso de relógio de parede no orçamento');
});

test('ffmpeg real: M4A (AAC em MP4) benigno é aceito e chega ao whisper', { skip: skipNoFfmpeg }, async () => {
  const root = makeRoot();
  const sourceWav = path.join(root, 'm4a-fonte.wav');
  const m4aPath = path.join(root, 'audio.m4a');
  ffmpegToFile(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '1', '-ar', '16000', sourceWav]);
  ffmpegToFile(['-y', '-i', sourceWav, '-c:a', 'aac', m4aPath]);

  const m4aBuffer = fs.readFileSync(m4aPath);
  assert.equal(m4aBuffer.toString('latin1', 4, 8), 'ftyp', 'fixture é MP4/M4A real');

  // Prova que `-enable_drefs 0` (fixado para a família MOV) não quebra a leitura
  // da mídia: o decode chega até o filtro whisper e só falha no modelo falso.
  const result = await createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    timeoutMs: 30_000,
  }).transcribe(m4aBuffer);

  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.WHISPER_FAILED });
  assertTempDirClean(root);
});

test('ffmpeg real: container fora da whitelist (FLAC benigno) é recusado sem rodar whisper', { skip: skipNoFfmpeg }, async () => {
  const root = makeRoot();
  const flacPath = path.join(root, 'audio.flac');
  ffmpegToFile(['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-ac', '1', '-ar', '16000', flacPath]);

  const { spawnImpl, state } = realFfmpegTracking();
  const result = await createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    timeoutMs: 30_000,
    spawnImpl,
  }).transcribe(fs.readFileSync(flacPath));

  // FLAC não é formato de nota de voz nem está no audioTranscoder do projeto:
  // fica fora da whitelist por decisão explícita, e a leitura falha fechada
  // ("Format not on whitelist") antes de qualquer decodificação.
  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE });
  assert.equal(state.whisperStarted, false, 'demuxer fora da whitelist nunca chega ao modelo');
  assertTempDirClean(root);
});



// ── prova end-to-end opt-in com o modelo multilíngue real ──────────────────

const e2eModel = process.env.TMB_WHISPER_MODEL || '';
const e2eAudio = process.env.TMB_WHISPER_TEST_AUDIO || '';
const skipE2e =
  e2eModel && e2eAudio && fs.existsSync(e2eModel) && fs.existsSync(e2eAudio)
    ? false
    : 'defina TMB_WHISPER_MODEL e TMB_WHISPER_TEST_AUDIO para rodar a prova real';

test('e2e opt-in: transcreve Ogg/Opus PT-BR real com o modelo multilíngue', { skip: skipE2e }, async () => {
  const root = makeRoot();
  const result = await createLocalTranscriber({
    modelPath: e2eModel,
    tempDir: root,
    timeoutMs: 60_000,
  }).transcribe(fs.readFileSync(e2eAudio));

  assert.equal(result.ok, true, `transcrição falhou: ${result.reason}`);
  assert.ok(result.text.length > 0);
  // Estabilidade do contrato: só texto, nada de markdown/anotações do whisper.
  assert.doesNotMatch(result.text, /\[[A-Z_]+\]/);
  assertTempDirClean(root);
});

test('transcribe: close atrasado desfaz a retenção fail-safe e libera a vaga', async () => {
  const root = makeRoot();
  // O filho só fecha ~1s depois da carência do kill: o módulo já respondeu
  // `timeout` (closed:false), mas o close atrasado chega e a retenção deve cair.
  const behaviour = { whisper: { hangUntilKill: true, lateCloseMs: 3_000 } };
  const spawnImpl = createStubSpawn({ behaviour });
  const transcriber = createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    // Orçamento TOTAL (probe + decode + whisper). 20ms era menor que o custo de
    // `resolveFfmpegBinary` sob carga paralela e o módulo expirava ANTES de
    // spawnar o whisper que trava no kill — o oráculo `wedged === true` nunca
    // era exercitado. 250ms garante que o probe (5ms) e o decode (5ms) fechem e o
    // whisper receba o restante e trave.
    timeoutMs: 250,
    spawnImpl,
  });

  const result = await transcriber.transcribe(Buffer.from('OggS-fecha-tarde'));
  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.TIMEOUT });
  assert.equal(getLocalTranscriberStatus().wedged, true, 'sem close, a vaga fica retida');

  // Carência do kill (2s) + close atrasado (3s desde o kill): esperar 2,2s dá
  // ~1,2s de folga sobre o close, então o teste não depende de precisão de timer
  // sob carga paralela.
  await new Promise((resolve) => setTimeout(resolve, 2_200));

  const status = getLocalTranscriberStatus();
  assert.equal(status.wedged, false, 'close atrasado desfaz a retenção');
  assert.equal(status.active, false, 'vaga liberada');
  assertTempDirClean(root);

  // A invocação seguinte volta a transcrever normalmente (o filho não trava
  // mais e a vaga já foi liberada) — nada de `busy` residual.
  behaviour.whisper = { writeText: 'voltou ao normal' };
  const next = await transcriber.transcribe(Buffer.from('OggS-depois-do-atraso'));
  assert.deepEqual(next, { ok: true, text: 'voltou ao normal' }, 'processo volta a transcrever');
});

// ── último teste do arquivo: retenção fail-safe de filho travado ───────────
// Fica por último de propósito: enquanto o processo não confirma `close`, a
// vaga é retida e o temporário é preservado — comportamento correto, mas
// incompatível com qualquer transcrição seguinte no mesmo processo.

test('transcribe: filho que ignora o kill retém a vaga e o temporário (fail-safe)', async () => {
  const root = makeRoot();
  const spawnImpl = createStubSpawn({ behaviour: { whisper: { neverClose: true } } });
  const transcriber = createLocalTranscriber({
    modelPath: makeModel(root),
    tempDir: root,
    // Orçamento TOTAL (probe + decode + whisper), não por passo. 20ms era
    // menor que o custo de `resolveFfmpegBinary` sob carga paralela: o módulo
    // expirava ANTES de spawnar o whisper travado, e o oráculo do filho wedged
    // nunca era exercitado. 250ms é determinístico — o probe e o decode deste
    // stub fecham em ~5ms cada, e o whisper recebe o restante e trava.
    timeoutMs: 250,
    spawnImpl,
  });

  const result = await transcriber.transcribe(Buffer.from('OggS-travada'));
  assert.deepEqual(result, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.TIMEOUT });

  const status = getLocalTranscriberStatus();
  assert.equal(status.wedged, true, 'estado de filho travado é auditável');
  assert.ok(
    fs.readdirSync(root).some((name) => name.startsWith('whisper-')),
    'temporário do filho travado NÃO é apagado (ainda pode estar em uso)'
  );

  // Nenhuma transcrição nova começa enquanto o filho pode estar vivo.
  const next = await transcriber.transcribe(Buffer.from('OggS-segunda'));
  assert.deepEqual(next, { ok: false, reason: LOCAL_TRANSCRIBE_REASONS.BUSY });
});
