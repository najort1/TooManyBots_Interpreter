/**
 * fun/utils/localTranscribe.js
 *
 * Transcrição local de nota de voz — CPU, offline, sem serviço novo e sem rede.
 *
 * O caminho é o ffmpeg que o projeto já descobre (`utils/ffmpegBinary.js`), que
 * traz o filtro `whisper` (whisper.cpp) no build oficial do Windows. Nada é
 * baixado em runtime: o modelo ggml multilíngue é pré-provisionado pelo
 * operador e chega aqui só como caminho de arquivo.
 *
 * Pipeline por invocação, em diretório temporário privado:
 *   1. valida a mídia ORIGINAL recebida (buffer ≤ 16 MiB);
 *   2. mede a duração real do container (probe barato: não decodifica áudio);
 *   3. decodifica para WAV 16 kHz mono, com corte duro no limite de duração;
 *   4. roda o filtro `whisper` sobre o WAV e lê o texto do arquivo de saída.
 *
 * Orçamento: `timeoutMs` é o tempo TOTAL de uma transcrição (probe + decode +
 * whisper), não um orçamento por passo. Cada passo recebe só o tempo que ainda
 * resta de um prazo medido com `performance.now` (clock monotônico, imune a
 * ajuste de relógio de parede), então a chamada nunca passa de `timeoutMs` por
 * acumulação de passos.
 *
 * Offline: a mídia recebida é conteúdo de terceiro, e restringir protocolo não
 * basta — uma playlist (HLS/M3U8, DASH) é um demuxer legítimo que aponta para
 * outros recursos. Por isso a entrada passa por três camadas: `-protocol_whitelist
 * file` (sem rede), `-format_whitelist` (só demuxers autônomos, sem playlist/
 * segmentador) e, em MOV/MP4, `-enable_drefs 0` (não seguir data reference
 * externa; o default do demuxer já é desligado). Todo processo é criado sem
 * shell (`shell: false`) e o WAV intermediário só é aceito como WAV.
 *
 * Contrato público: `transcribe(buffer)` resolve `{ ok: true, text }` ou
 * `{ ok: false, reason }` — nunca lança para falha esperada, nunca registra
 * áudio nem transcrição, e só reporta códigos de motivo controlados.
 *
 * Áudio cujo duration real passa do limite é REJEITADO (`audio-too-long`), não
 * transcrito parcialmente: a transcrição de um prefixo cortado seria uma
 * resposta errada com aparência de completa.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

import { resolveFfmpegBinary } from '../../utils/ffmpegBinary.js';

/** Teto da mídia original (mesmo limite usado no download do áudio). */
const MAX_AUDIO_BYTES = 16 * 1024 * 1024;

/** Duração máxima transcrita. Acima disso a nota é rejeitada, não cortada. */
const MAX_AUDIO_SECONDS = 60;

/**
 * Demuxers que podem abrir a mídia recebida.
 *
 * Critério: container AUTÔNOMO — os bytes do próprio arquivo bastam para
 * decodificar. `-protocol_whitelist file` sozinho não garante isso: uma playlist
 * (HLS/M3U8, DASH) ou um concatenador é um demuxer legítimo que resolve outros
 * recursos. Por isso a seleção de demuxer também é restrita.
 *
 * Inclui o que o bot realmente recebe (Ogg/Opus da nota de voz do WhatsApp) e o
 * que o `fun/utils/audioTranscoder.js` já trata como áudio válido (wav, mp3,
 * aac, m4a, mov, matroska/webm) — restringir mais do que isso rejeitaria mídia
 * que o resto do produto aceita.
 *
 * Fora da lista, entre outros: `hls`/`m3u8`, `dash`, `concat` (apontam para
 * outros recursos), `image2`, `lavfi`, `subfile`, `rtsp`/`sdp` (rede).
 */
const INPUT_FORMAT_WHITELIST = [
  'ogg',
  'mov', 'mp4', 'm4a', '3gp', '3g2', 'mj2',
  'matroska', 'webm',
  'wav', 'mp3', 'aac',
].join(',');

/**
 * Bytes 4..8 = `ftyp` identificam a família MOV/MP4/M4A. Serve só para decidir
 * se vale fixar `-enable_drefs 0` explicitamente; quem escolhe o demuxer
 * continua sendo o probe do ffmpeg, limitado pela whitelist.
 */
function looksLikeMovFamily(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length >= 12
    && buffer.toString('latin1', 4, 8) === 'ftyp';
}

/**
 * Opções de entrada para ler a MÍDIA NÃO CONFIÁVEL (probe e decode).
 *
 * Três camadas independentes:
 *   1. `-protocol_whitelist file` — nenhum protocolo de rede;
 *   2. `-format_whitelist` — só demuxers autônomos (bloqueia playlist/segmentador);
 *   3. `-enable_drefs 0` — em MOV/MP4, não seguir "data references" externas.
 *
 * A camada 3 é condicional de propósito: `enable_drefs` é opção do demuxer mov e
 * passar isso para outro demuxer faria o ffmpeg falhar na leitura. O default do
 * demuxer já é `false` (verificado em `ffmpeg -h demuxer=mov`), então fixar
 * explicitamente só quando o header é MOV é defesa em profundidade, não correção
 * de um default inseguro.
 *
 * @param {Buffer} media mídia original recebida
 * @returns {string[]}
 */
function untrustedInputArgs(media) {
  const args = ['-protocol_whitelist', 'file', '-format_whitelist', INPUT_FORMAT_WHITELIST];
  if (looksLikeMovFamily(media)) args.push('-enable_drefs', '0');
  return args;
}


/**
 * Orçamento padrão de parede (TOTAL: probe + decode + whisper) de uma
 * transcrição. Alinhado com a integração da persona (`PERSONA_TRANSCRIBE_TIMEOUT_MS`
 * em `fun/constants.js`), para que omitir `timeoutMs` não crie um teto silencioso
 * pequeno demais: medido neste host, o ggml-base em CPU custa ≈ 7,5s fixos +
 * 1,16 × duração do áudio, então 60s de nota levam ~80s — um default de 25s
 * recusaria áudio válido com `timeout` sem nenhum erro de configuração visível.
 */
const DEFAULT_TIMEOUT_MS = 90_000;

/** Taxa única do WAV entregue ao whisper.cpp. */
const SAMPLE_RATE = 16_000;

/** Bytes por segundo do WAV mono 16-bit gerado por nós. */
const WAV_BYTES_PER_SECOND = SAMPLE_RATE * 2;

/**
 * Folga do corte duro na decodificação: pedimos `cap + folga` e, se o arquivo
 * produzido chegar perto disso, sabemos que havia mais áudio do que o limite —
 * é assim que um container sem duração declarada (`Duration: N/A`) é flagrado.
 */
const DECODE_CUT_SLACK_SECONDS = 0.5;

/** Teto do texto devolvido (uma nota de 60s fica muito abaixo disso). */
const MAX_TRANSCRIPT_CHARS = 4_000;

/** Teto de leitura do arquivo de transcrição, antes do saneamento. */
const MAX_TRANSCRIPT_BYTES = 64 * 1024;

/** Teto do stderr guardado em memória — nunca é repassado para fora daqui. */
const MAX_STDERR_CHARS = 4_000;

/**
 * Carência para o processo filho morrer depois do kill. Em Windows o kill é
 * TerminateProcess (imediato); a carência só existe para o caso patológico de
 * `close` não chegar e a vaga ficar presa para sempre.
 */
const KILL_GRACE_MS = 2_000;

/**
 * Códigos de motivo controlados. O chamador traduz em mensagem; nada além
 * destes valores sai de `transcribe`.
 */
export const LOCAL_TRANSCRIBE_REASONS = Object.freeze({
  AUDIO_EMPTY: 'audio-empty',
  AUDIO_TOO_LARGE: 'audio-too-large',
  AUDIO_UNREADABLE: 'audio-unreadable',
  AUDIO_TOO_LONG: 'audio-too-long',
  MODEL_NOT_CONFIGURED: 'model-not-configured',
  MODEL_MISSING: 'model-missing',
  FFMPEG_MISSING: 'ffmpeg-missing',
  WHISPER_UNSUPPORTED: 'whisper-unsupported',
  BUSY: 'busy',
  TIMEOUT: 'timeout',
  WHISPER_FAILED: 'whisper-failed',
  EMPTY_TRANSCRIPT: 'empty-transcript',
});

/**
 * Limites efetivos, para documentação/doctor sem duplicar constantes.
 *
 * `defaultTimeoutMs` é orçamento de parede da chamada INTEIRA (probe + decode +
 * whisper), não de cada passo. O módulo não aplica mínimo/máximo: quem limita a
 * faixa aceita (ex. 5s..180s) é a config do chamador, porque testes precisam
 * conseguir encurtar o orçamento para exercitar `timeout` em milissegundos.
 */
export const LOCAL_TRANSCRIBE_LIMITS = Object.freeze({
  maxAudioBytes: MAX_AUDIO_BYTES,
  maxAudioSeconds: MAX_AUDIO_SECONDS,
  defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
});

/** Vaga única de transcrição, por processo (não por turno). */
let activeTranscription = false;

/**
 * Filho que não fechou nem depois do kill. Enquanto isso for verdade NENHUMA
 * nova transcrição começa: o processo pode continuar vivo e o temporário em
 * uso. É observável por `getLocalTranscriberStatus`. A vaga é liberada quando o
 * `close` atrasado finalmente chega (ver `onLateClose`); se nunca chegar, só um
 * restart do processo limpa — que é a alternativa segura a fingir limpeza.
 */
let wedgedChild = false;

function fail(reason) {
  return { ok: false, reason };
}

function normalizedModelPath(modelPath) {
  return typeof modelPath === 'string' ? modelPath.trim() : '';
}

function isUsableModelFile(modelPath) {
  try {
    const stats = fs.statSync(modelPath);
    return stats.isFile() && stats.size > 0;
  } catch {
    return false;
  }
}

function normalizeSeconds(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Estado do modelo sem tocar em ffmpeg, rede ou disco além de um `stat`.
 * Síncrono de propósito: é chamado no caminho do turno e no doctor.
 *
 * @param {{ modelPath?: string }} [options]
 * @returns {{ available: boolean, reason: string, modelPath: string }}
 */
export function describeLocalTranscriber({ modelPath = '' } = {}) {
  const configured = normalizedModelPath(modelPath);
  if (!configured) {
    return {
      available: false,
      reason: LOCAL_TRANSCRIBE_REASONS.MODEL_NOT_CONFIGURED,
      modelPath: '',
    };
  }
  if (!isUsableModelFile(configured)) {
    return {
      available: false,
      reason: LOCAL_TRANSCRIBE_REASONS.MODEL_MISSING,
      modelPath: configured,
    };
  }
  return { available: true, reason: '', modelPath: configured };
}

/**
 * Estado observável da vaga de transcrição — só para auditoria/doctor, sem
 * áudio, caminho temporário ou transcrição.
 *
 * `wedged: true` significa que uma invocação anterior deixou um processo que
 * não confirmou `close` depois do kill. A vaga fica retida de propósito (novas
 * chamadas recebem `busy`) até o `close` atrasado chegar — quando a retenção é
 * desfeita e o temporário é limpo — ou até o processo ser reiniciado, se ele
 * nunca fechar.
 *
 * @returns {{ active: boolean, wedged: boolean }}
 */
export function getLocalTranscriberStatus() {
  return { active: activeTranscription, wedged: wedgedChild };
}

/**
 * Escapa um valor para dentro de um filtergraph do ffmpeg.
 *
 * O filtergraph do ffmpeg tem DOIS níveis de escape, e o caminho atravessa os
 * dois: primeiro o parser do grafo (`av_get_token`, onde `\x` vira `x`) e
 * depois o parser de opções do próprio filtro (`:` separa opções, `\:` é
 * escape). Escapar uma vez só entrega `C:/dir/modelo.bin` ao segundo nível, que
 * corta o valor no `:` do drive e falha com "No option name near '/dir/...'".
 *
 * Por isso cada caractere especial recebe DOIS backslashes: `C\\:/dir/...`.
 * A barra invertida do caminho Windows é normalizada para `/` antes, senão ela
 * mesma viraria escape. O processo é criado sem shell (`shell: false`), então
 * não existe a terceira camada de aspas do cmd.exe.
 *
 * @param {string} value
 * @returns {string}
 */
function escapeFilterValue(value) {
  return String(value ?? '')
    .replace(/\\/g, '/')
    .replace(/([:;,'\[\]])/g, '\\\\$1');
}

/**
 * Executa um binário e resolve só depois que o processo fechou.
 *
 * Essa garantia é o que permite liberar a vaga e apagar o diretório temporário
 * sem correr com o filho ainda escrevendo. Em timeout o processo é morto e o
 * `close` é aguardado (com carência); `closed: false` no resultado significa
 * que nem o kill trouxe o `close` — o chamador então NÃO pode liberar recurso
 * nenhum, porque o filho ainda pode estar vivo.
 *
 * `onLateClose` é chamado se o `close` chegar DEPOIS de o resultado já ter sido
 * entregue. É o gancho que permite limpar a retenção fail-safe assim que o filho
 * travado finalmente morre, sem manter o processo inutilizado para sempre.
 *
 * @param {string} binary
 * @param {string[]} args
 * @param {{ timeoutMs?: number, spawnImpl?: Function, onLateClose?: Function }} [options]
 * @returns {Promise<{ code: number | null, timedOut: boolean, closed: boolean, spawnFailed: boolean, stderr: string }>}
 */
function runBinary(
  binary,
  args,
  { timeoutMs = DEFAULT_TIMEOUT_MS, spawnImpl = spawn, onLateClose = null } = {}
) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let stderr = '';
    let timer = null;
    let graceTimer = null;

    const settle = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (graceTimer) clearTimeout(graceTimer);
      resolve({ timedOut, closed: false, spawnFailed: false, ...result, stderr });
    };
    let proc;
    try {
      proc = spawnImpl(binary, args, {
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch {
      resolve({ code: null, timedOut: false, closed: false, spawnFailed: true, stderr: '' });
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill('SIGKILL');
      } catch {
        // processo já saiu: o evento `close` abaixo decide o resultado
      }
      graceTimer = setTimeout(() => settle({ code: null, closed: false }), KILL_GRACE_MS);
    }, Math.max(1, timeoutMs));

    proc.stderr?.on('data', (chunk) => {
      stderr += String(chunk ?? '');
      if (stderr.length > MAX_STDERR_CHARS) stderr = stderr.slice(-MAX_STDERR_CHARS);
    });
    proc.once('error', (error) => {
      settle({ code: null, closed: false, spawnFailed: error?.code === 'ENOENT' });
    });
    proc.once('close', (code) => {
      if (settled) {
        // Fechou depois da carência: o chamador já recebeu `closed:false`.
        try {
          onLateClose?.({ code });
        } catch {
          // gancho de limpeza é best-effort: nunca derruba o fluxo
        }
        return;
      }
      settle({ code, closed: true });
    });
  });
}

/** Duração declarada no header do container, quando existir. */
function parseDeclaredSeconds(stderr = '') {
  const match = /Duration:\s*(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/.exec(String(stderr));
  if (!match) return null;
  const seconds = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  return Number.isFinite(seconds) ? seconds : null;
}

function hasInputAndAudioStream(stderr = '') {
  const text = String(stderr);
  return /Input #0/.test(text) && /Stream #\d+:\d+.*: Audio:/.test(text);
}

/**
 * Tamanho do chunk `data` de um WAV — a fonte de verdade da duração, porque é
 * o áudio que o whisper realmente vai consumir (não o que o header prometeu).
 *
 * @param {Buffer} buffer
 * @returns {number | null}
 */
function readWavDataBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer.toString('latin1', 0, 4) !== 'RIFF') return null;
  if (buffer.toString('latin1', 8, 12) !== 'WAVE') return null;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('latin1', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === 'data') {
      const available = buffer.length - dataStart;
      if (chunkSize === 0 || chunkSize === 0xffffffff) return available;
      return Math.min(chunkSize, available);
    }
    if (chunkSize === 0) return null;
    offset = dataStart + chunkSize + (chunkSize % 2);
  }
  return null;
}

/**
 * Lê no máximo `maxBytes` do arquivo de saída do whisper. O teto existe para
 * que uma saída anômala não vire memória ilimitada.
 */
function readCappedText(filePath, maxBytes) {
  let descriptor;
  try {
    descriptor = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(maxBytes);
    const read = fs.readSync(descriptor, buffer, 0, maxBytes, 0);
    return buffer.subarray(0, read).toString('utf8');
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // limpeza best-effort
      }
    }
  }
}

/**
 * Saneia o texto do whisper: colapsa espaços, descarta anotações de não-fala
 * (`[BLANK_AUDIO]`, `[MÚSICA]`, ...) e aplica o teto de caracteres.
 */
function normalizeTranscript(raw) {
  const collapsed = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  const withoutAnnotations = collapsed.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
  return withoutAnnotations.slice(0, MAX_TRANSCRIPT_CHARS);
}

function removeWorkDir(workDir) {
  if (!workDir) return;
  try {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // temporário fica fora do projeto e é descartável; falha não muda o contrato
  }
}

/**
 * Cria um transcritor local. O construtor é barato e sem side effects: não lê o
 * modelo, não abre arquivo, não spawna processo e não cria temporário — pode ser
 * chamado por turno, armado ou não.
 *
 * @param {object} [options]
 * @param {string} [options.modelPath] caminho do modelo ggml (obrigatório para transcrever)
 * @param {number} [options.timeoutMs] orçamento TOTAL (parede) da transcrição, compartilhado entre probe, decode e whisper
 * @param {number} [options.maxDurationSeconds] duração máxima aceita
 * @param {string} [options.tempDir] raiz dos temporários (padrão: temp do SO)
 * @param {string} [options.ffmpegPath] caminho explícito do ffmpeg
 * @param {Function} [options.spawnImpl] seam de teste
 */
export function createLocalTranscriber({
  modelPath = '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxDurationSeconds = MAX_AUDIO_SECONDS,
  tempDir = '',
  ffmpegPath = '',
  spawnImpl = spawn,
} = {}) {
  const configuredModel = normalizedModelPath(modelPath);
  const budget = normalizeSeconds(timeoutMs, DEFAULT_TIMEOUT_MS);
  const cap = normalizeSeconds(maxDurationSeconds, MAX_AUDIO_SECONDS);

  async function transcribe(buffer) {
    // Validações baratas antes de disputar a vaga: entrada inválida e modelo
    // ausente são falhas determinísticas, não concorrência.
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_EMPTY);
    }
    if (buffer.length > MAX_AUDIO_BYTES) {
      return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_TOO_LARGE);
    }
    if (!configuredModel) {
      return fail(LOCAL_TRANSCRIBE_REASONS.MODEL_NOT_CONFIGURED);
    }
    if (!isUsableModelFile(configuredModel)) {
      return fail(LOCAL_TRANSCRIBE_REASONS.MODEL_MISSING);
    }
    // Falha rápida e sem fila: uma segunda nota concorrente não espera a
    // primeira terminar, para o turno do WhatsApp não empilhar tempo.
    if (activeTranscription) {
      return fail(LOCAL_TRANSCRIBE_REASONS.BUSY);
    }
    activeTranscription = true;

    // Prazo monotônico único: cada passo recebe só o que sobrou, então a soma
    // dos passos não estoura o orçamento informado pelo chamador. `performance.now`
    // é o clock monotônico de verdade do Node (não sofre ajuste de relógio de
    // parede como `Date.now`), então o orçamento não "ganha" tempo se o NTP
    // corrigir a máquina no meio de uma transcrição.
    const deadline = performance.now() + budget;
    const remaining = () => deadline - performance.now();
    let wedged = false;
    let workDir = '';
    let released = false;

    const releaseResources = () => {
      if (released) return;
      released = true;
      removeWorkDir(workDir);
      activeTranscription = false;
      wedgedChild = false;
      wedged = false;
    };

    // Se o filho travado finalmente fechar, a retenção fail-safe pode ser
    // desfeita com segurança (a vaga estava retida, então ninguém mais usava
    // esses recursos). Sem esse gancho, um único `close` atrasado deixaria o
    // processo sem transcrição até restart.
    const onLateClose = () => {
      if (!wedged) return;
      releaseResources();
    };

    try {
      let binary = '';
      try {
        const resolution = await resolveFfmpegBinary({ preferred: ffmpegPath });
        binary = resolution?.path || '';
      } catch {
        binary = '';
      }
      if (!binary) return fail(LOCAL_TRANSCRIBE_REASONS.FFMPEG_MISSING);

      const baseDir = tempDir ? path.resolve(tempDir) : os.tmpdir();
      fs.mkdirSync(baseDir, { recursive: true });
      // Diretório privado por invocação: nada de arquivo de um turno vazando
      // para o outro, e remoção garantida no `finally`.
      workDir = fs.mkdtempSync(path.join(baseDir, 'whisper-'));
      // Sem extensão de propósito: quem decide o container é o conteúdo real
      // (Ogg/Opus, WAV, MP4...), não um palpite de mime do chamador.
      const inputPath = path.join(workDir, 'input');

      fs.writeFileSync(inputPath, buffer);

      // 1) Duração real do container, medida antes de qualquer decodificação.
      if (remaining() <= 0) return fail(LOCAL_TRANSCRIBE_REASONS.TIMEOUT);
      const probe = await runBinary(
        binary,
        ['-hide_banner', '-nostdin', ...untrustedInputArgs(buffer), '-i', inputPath],
        { timeoutMs: remaining(), spawnImpl, onLateClose }
      );
      if (probe.timedOut) {
        // Sem `close` depois do kill: o filho pode estar vivo.
        wedged = !probe.closed;
        return fail(LOCAL_TRANSCRIBE_REASONS.TIMEOUT);
      }
      if (probe.spawnFailed || !hasInputAndAudioStream(probe.stderr)) {
        return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE);
      }

      const declaredSeconds = parseDeclaredSeconds(probe.stderr);
      if (declaredSeconds !== null && declaredSeconds > cap) {
        return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_TOO_LONG);
      }

      // 2) Decodifica para o formato que o whisper.cpp consome, com corte duro
      //    um pouco acima do limite — a folga é o que revela container sem
      //    duração declarada que na verdade é longo demais.
      const wavPath = path.join(workDir, 'audio.wav');
      if (remaining() <= 0) return fail(LOCAL_TRANSCRIBE_REASONS.TIMEOUT);
      const decode = await runBinary(
        binary,
        [
          '-hide_banner',
          '-nostdin',
          ...untrustedInputArgs(buffer),
          '-y',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-map',
          '0:a:0',
          '-vn',
          '-sn',
          '-dn',
          '-ac',
          '1',
          '-ar',
          String(SAMPLE_RATE),
          '-c:a',
          'pcm_s16le',
          '-t',
          String(cap + DECODE_CUT_SLACK_SECONDS),
          '-f',
          'wav',
          wavPath,
        ],
        { timeoutMs: remaining(), spawnImpl, onLateClose }
      );
      if (decode.timedOut) {
        wedged = !decode.closed;
        return fail(LOCAL_TRANSCRIBE_REASONS.TIMEOUT);
      }
      if (decode.spawnFailed || decode.code !== 0) {
        return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE);
      }

      let decodedBytes;
      try {
        decodedBytes = readWavDataBytes(fs.readFileSync(wavPath));
      } catch {
        decodedBytes = null;
      }
      if (!decodedBytes) return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE);

      const decodedSeconds = decodedBytes / WAV_BYTES_PER_SECOND;
      if (!(decodedSeconds > 0)) return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_UNREADABLE);
      // Chegou perto do teto do corte: havia mais áudio do que o limite.
      if (decodedSeconds > cap) return fail(LOCAL_TRANSCRIBE_REASONS.AUDIO_TOO_LONG);

      // 3) Whisper.cpp via filtro do ffmpeg: CPU, idioma auto (multilíngue),
      //    texto em arquivo — fora do stderr, que é diagnóstico e não conteúdo.
      const transcriptPath = path.join(workDir, 'transcript.txt');
      const filter = [
        `whisper=model=${escapeFilterValue(configuredModel)}`,
        'language=auto',
        'use_gpu=0',
        'format=text',
        `destination=${escapeFilterValue(transcriptPath)}`,
      ].join(':');

      const whisper = await runBinary(
        binary,
        [
          '-hide_banner',
          '-nostdin',
          // Defesa em profundidade: o WAV intermediário é nosso e só pode ser
          // lido como WAV; nada de outro demuxer no passo que roda o modelo.
          '-format_whitelist',
          'wav',
          '-y',
          '-loglevel',
          'error',
          '-i',
          wavPath,
          '-vn',
          '-sn',
          '-dn',
          '-af',
          filter,
          '-f',
          'null',
          '-',
        ],
        { timeoutMs: remaining(), spawnImpl, onLateClose }
      );
      if (whisper.timedOut) {
        wedged = !whisper.closed;
        return fail(LOCAL_TRANSCRIBE_REASONS.TIMEOUT);
      }
      if (whisper.spawnFailed) return fail(LOCAL_TRANSCRIBE_REASONS.FFMPEG_MISSING);
      if (whisper.code !== 0) {
        // Build sem o filtro (ffmpeg minimalista) é contingência indisponível,
        // não defeito da mídia do usuário.
        if (/no such filter|filter .*not found/i.test(whisper.stderr)) {
          return fail(LOCAL_TRANSCRIBE_REASONS.WHISPER_UNSUPPORTED);
        }
        return fail(LOCAL_TRANSCRIBE_REASONS.WHISPER_FAILED);
      }
      if (!fs.existsSync(transcriptPath)) {
        return fail(LOCAL_TRANSCRIBE_REASONS.WHISPER_FAILED);
      }

      const text = normalizeTranscript(readCappedText(transcriptPath, MAX_TRANSCRIPT_BYTES));
      if (!text) return fail(LOCAL_TRANSCRIBE_REASONS.EMPTY_TRANSCRIPT);
      return { ok: true, text };
    } catch {
      // Fronteira do contrato: falha inesperada (I/O de temporário, disco cheio)
      // vira motivo controlado, nunca exceção atravessando o turno do WhatsApp
      // e nunca log com bytes ou texto.
      return fail(LOCAL_TRANSCRIBE_REASONS.WHISPER_FAILED);
    } finally {
      if (wedged) {
        // O filho não confirmou `close` nem depois do kill: pode continuar vivo
        // escrevendo no temporário. Nada é liberado agora — a vaga fica retida e
        // as próximas chamadas recebem `busy` (fail-safe > fingir limpeza).
        // `getLocalTranscriberStatus` expõe a condição, e `onLateClose` desfaz a
        // retenção se o processo finalmente morrer; se nunca morrer, o restart
        // do host é o que limpa.
        wedgedChild = true;
      } else {
        // A vaga só é liberada depois que o processo filho fechou (runBinary não
        // resolve antes disso) e depois do temporário sair.
        releaseResources();
      }
    }
  }

  return { transcribe };
}
