/**
 * Resolução do binário `ffmpeg`.
 *
 * Vários recursos (figurinha animada, transcodificação de áudio Opus, GIF → MP4)
 * dependem de um executável externo. Antes, cada chamador fazia `spawn('ffmpeg')`
 * e contava apenas com o PATH do processo — o que falhava silenciosamente em
 * instalações onde o ffmpeg existe fora do PATH (winget, chocolatey, scoop,
 * pacotes npm com binário embutido, instalações portáteis).
 *
 * Este módulo centraliza a descoberta e o diagnóstico para que os chamadores
 * tratem "ffmpeg ausente" como uma condição explícita e reportável.
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const WINDOWS_EXECUTABLE = 'ffmpeg.exe';
const POSIX_EXECUTABLE = 'ffmpeg';
const IS_WINDOWS = process.platform === 'win32';

/** Sentinela de erro usada pelos chamadores para distinguir "ausente" de "quebrado". */
export const FFMPEG_NOT_FOUND = 'ffmpeg-not-found';

function executableName() {
  return IS_WINDOWS ? WINDOWS_EXECUTABLE : POSIX_EXECUTABLE;
}

function isExecutableFile(candidate) {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  const resolved = path.resolve(candidate.trim());
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) return false;
    fs.accessSync(resolved, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Normaliza a entrada do usuário: aceita caminho para o executável, para o
 * diretório `bin` ou para a raiz da instalação.
 */
function fromUserPath(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return [];
  const candidates = [];
  const resolved = path.resolve(raw);
  candidates.push(resolved);
  candidates.push(path.join(resolved, executableName()));
  candidates.push(path.join(resolved, 'bin', executableName()));
  return candidates;
}

function fromEnv() {
  const candidates = [];
  for (const key of ['TMB_FFMPEG_PATH', 'FFMPEG_PATH', 'FFMPEG_BINARY']) {
    candidates.push(...fromUserPath(process.env[key]));
  }
  return candidates;
}

function fromPathEnv() {
  const candidates = [];
  const entries = String(process.env.PATH || '').split(path.delimiter);
  for (const entry of entries) {
    const dir = String(entry || '').trim();
    if (!dir) continue;
    candidates.push(path.join(dir.replace(/^"|"$/g, ''), executableName()));
  }
  return candidates;
}

/**
 * Locais de instalação comuns. São apenas candidatos: cada um é verificado
 * antes do uso, portanto caminhos inexistentes não custam nada além de um stat.
 */
function fromCommonLocations() {
  const candidates = [];

  // Binário distribuído por dependência npm (se algum dia for adicionada).
  candidates.push(path.join(PROJECT_ROOT, 'node_modules', 'ffmpeg-static', executableName()));
  candidates.push(path.join(PROJECT_ROOT, 'node_modules', '.bin', executableName()));

  if (!IS_WINDOWS) {
    candidates.push('/usr/bin/ffmpeg');
    candidates.push('/usr/local/bin/ffmpeg');
    candidates.push('/opt/homebrew/bin/ffmpeg');
    return candidates;
  }

  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const userProfile = process.env.USERPROFILE || '';

  // Pacotes instalados via winget em modo link (cria shims em Links).
  if (localAppData) {
    candidates.push(path.join(localAppData, 'Microsoft', 'WinGet', 'Links', executableName()));
  }
  candidates.push(path.join(programFiles, 'WinGet', 'Links', executableName()));
  candidates.push(path.join('C:\\', 'ProgramData', 'chocolatey', 'bin', executableName()));
  if (userProfile) {
    candidates.push(path.join(userProfile, 'scoop', 'shims', executableName()));
  }

  // Instalações manuais / portáteis
  candidates.push(path.join('C:\\', 'ffmpeg', 'bin', executableName()));
  candidates.push(path.join(programFiles, 'ffmpeg', 'bin', executableName()));
  candidates.push(path.join(programFilesX86, 'ffmpeg', 'bin', executableName()));
  if (localAppData) {
    candidates.push(path.join(localAppData, 'Programs', 'ffmpeg', 'bin', executableName()));
  }

  // Diretório de dados do usuário (instalação portátil documentada no README).
  candidates.push(path.join(PROJECT_ROOT, 'tools', 'ffmpeg', 'bin', executableName()));
  candidates.push(path.join(PROJECT_ROOT, 'bin', executableName()));

  return candidates;
}

function uniqueCandidates(list) {
  const seen = new Set();
  const result = [];
  for (const candidate of list) {
    const key = IS_WINDOWS ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(candidate);
  }
  return result;
}

/**
 * Último recurso no Windows: pacotes instalados pelo winget ficam em
 * `%LOCALAPPDATA%\Microsoft\WinGet\Packages\<Pacote>\<versão>\bin\`. O nome do
 * diretório carrega hash e versão, então precisamos enumerar.
 *
 * A varredura é limitada em profundidade e só acontece quando nada acima
 * funcionou, mantendo o caminho comum livre de I/O especulativo.
 */
function scanWingetPackages({ maxDepth = 4 } = {}) {
  if (!IS_WINDOWS) return [];
  const localAppData = process.env.LOCALAPPDATA || '';
  if (!localAppData) return [];

  const root = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
  const found = [];

  const walk = (dir, depth) => {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(dir, entry.name);
      if (entry.name.toLowerCase().includes('ffmpeg')) {
        // O binário fica em <pacote>/<versão>/bin; também checamos a raiz.
        found.push(path.join(full, 'bin', executableName()));
        found.push(path.join(full, executableName()));
      }
      walk(full, depth + 1);
    }
  };

  walk(root, 0);
  return found;
}

/**
 * Verifica se um binário responde de fato a `-version`.
 * Um arquivo executável que falha aqui (DLL ausente, binário truncado) não serve.
 */
function probe(binaryPath, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let proc;
    try {
      proc = spawn(binaryPath, ['-hide_banner', '-version'], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch {
      finish(false);
      return;
    }

    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // corrida de terminação: o resultado já foi decidido
      }
      finish(false);
    }, timeoutMs);

    proc.once('error', () => {
      clearTimeout(timer);
      finish(false);
    });
    proc.once('close', (code) => {
      clearTimeout(timer);
      finish(code === 0);
    });
    // Drena a saída para não bloquear o processo em pipes cheios.
    proc.stdout?.resume?.();
    proc.stderr?.resume?.();
  });
}

let cachedResolution = null;

/**
 * Descobre um ffmpeg utilizável.
 *
 * Ordem: `preferred` (config explícita) → variáveis de ambiente → PATH →
 * locais de instalação conhecidos. O resultado é memorizado; use
 * `resetFfmpegCache()` para forçar nova descoberta (útil em testes).
 *
 * @param {{ preferred?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ path: string | null, source: string, checkedCount: number }>}
 */
export async function resolveFfmpegBinary({ preferred = '', timeoutMs = 5000 } = {}) {
  if (cachedResolution) return cachedResolution;

  // A varredura de pacotes winget paga I/O, então só é materializada se as
  // fontes baratas falharem (por isso é uma thunk, não um array).
  const groups = [
    ['config', () => fromUserPath(preferred)],
    ['env', () => fromEnv()],
    ['path', () => fromPathEnv()],
    ['common', () => fromCommonLocations()],
    ['winget-packages', () => scanWingetPackages()],
  ];

  let checkedCount = 0;
  for (const [source, buildCandidates] of groups) {
    let rawCandidates = [];
    try {
      rawCandidates = buildCandidates() || [];
    } catch {
      // fonte indisponível (permissão, diretório ausente): segue para a próxima
      continue;
    }
    for (const candidate of uniqueCandidates(rawCandidates)) {
      checkedCount++;
      if (!isExecutableFile(candidate)) continue;
      if (!(await probe(candidate, { timeoutMs }))) continue;
      cachedResolution = { path: candidate, source, checkedCount };
      return cachedResolution;
    }
  }

  cachedResolution = { path: null, source: 'none', checkedCount };
  return cachedResolution;
}

/** Limpa o cache de descoberta (testes e reconfiguração em runtime). */
export function resetFfmpegCache() {
  cachedResolution = null;
}

/**
 * Caminho utilizável do ffmpeg ou `null`.
 * @param {{ preferred?: string }} [options]
 */
export async function getFfmpegPath(options = {}) {
  const { path: binary } = await resolveFfmpegBinary(options);
  return binary;
}

/**
 * Indica se há ffmpeg disponível e, quando não há, devolve uma orientação
 * curta para o operador (usada nas mensagens de erro).
 */
export async function describeFfmpegAvailability(options = {}) {
  const resolution = await resolveFfmpegBinary(options);
  if (resolution.path) {
    return { available: true, path: resolution.path, source: resolution.source, hint: '' };
  }
  return {
    available: false,
    path: null,
    source: 'none',
    hint: IS_WINDOWS
      ? 'Instale com: winget install Gyan.FFmpeg (depois reabra o bot)'
      : 'Instale com: sudo apt install ffmpeg (ou brew install ffmpeg)',
  };
}
