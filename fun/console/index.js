import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SECRET_ENV_ALLOWLIST } from '../configStore.js';
import { readEnvFileMap } from '../env.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Localiza o binário do Electron instalado em `fun_desktop/node_modules`.
 * No Windows, prioriza `electron.exe` direto para evitar janela extra de CMD e
 * problemas de aspas com espaços no caminho.
 *
 * @param {string} [projectRoot]
 * @returns {string | null}
 */
export function resolveElectronBinary(projectRoot = DEFAULT_PROJECT_ROOT) {
  const root = path.resolve(projectRoot || DEFAULT_PROJECT_ROOT);
  const desktopDir = path.join(root, 'fun_desktop');

  const candidates = process.platform === 'win32'
    ? [
        path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron.exe'),
        path.join(desktopDir, 'node_modules', '.bin', 'electron.cmd'),
        path.join(desktopDir, 'node_modules', '.bin', 'electron'),
      ]
    : [
        path.join(desktopDir, 'node_modules', '.bin', 'electron'),
        path.join(desktopDir, 'node_modules', 'electron', 'dist', 'electron'),
        path.join(desktopDir, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron'),
      ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // ignore fs access errors and check next candidate
    }
  }

  return null;
}

/**
 * Inicia a Central Desktop Electron (`fun_desktop/`) com o Node do sistema
 * repassado via `FUN_NODE_BIN` e o caminho raiz em `FUN_PROJECT_ROOT`.
 *
 * @param {{ argv?: string[], env?: Record<string, string | undefined>, projectRoot?: string }} [options]
 */
export async function startFunConsole({
  argv = process.argv,
  env = process.env,
  projectRoot = DEFAULT_PROJECT_ROOT,
} = {}) {
  const root = path.resolve(projectRoot || DEFAULT_PROJECT_ROOT);
  const desktopDir = path.join(root, 'fun_desktop');
  const electronBinary = resolveElectronBinary(root);

  if (!electronBinary) {
    console.error('[fun] Aplicativo Desktop (Electron) ainda não está instalado em fun_desktop/.');
    console.error('[fun] Instale com: npm run fun:desktop:install');
    console.error('[fun] Ou execute no terminal com: npm run fun:cli');
    const err = new Error(
      'Aplicativo Desktop (Electron) não encontrado em fun_desktop/node_modules. Execute: npm run fun:desktop:install'
    );
    err.code = 'FUN_DESKTOP_NOT_INSTALLED';
    err.desktopDir = desktopDir;
    throw err;
  }

  const rawArgs = Array.isArray(argv) ? argv.map((a) => String(a || '').trim()) : [];
  const electronArgs = [desktopDir];
  if (rawArgs.includes('--demo')) {
    electronArgs.push('--demo');
  }

  const rawEnv = env && typeof env === 'object' ? env : process.env;
  const childEnv = {
    ...rawEnv,
    FUN_NODE_BIN: rawEnv?.FUN_NODE_BIN || process.execPath,
    FUN_PROJECT_ROOT: root,
  };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  // Não chamamos loadEnv() no console/Electron para que segredos do `.env` não
  // fiquem congelados em process.env e possam ser rotacionados/revogados na UI.
  // Se o ambiente pai já herdou chaves idênticas às do `.env`, removemos essa
  // duplicação da cópia do Electron para o processo filho ler `.env` ao vivo.
  try {
    const envTarget = rawEnv?.FUN_ENV_PATH || path.join(root, '.env');
    const envFileMap = readEnvFileMap(envTarget);
    for (const key of SECRET_ENV_ALLOWLIST) {
      if (
        Object.prototype.hasOwnProperty.call(childEnv, key) &&
        Object.prototype.hasOwnProperty.call(envFileMap, key) &&
        childEnv[key] === envFileMap[key]
      ) {
        delete childEnv[key];
      }
    }
  } catch {
    // Leitura passiva opcional: nunca impede o boot da Central Desktop
  }

  const isWinCmd = process.platform === 'win32' && electronBinary.toLowerCase().endsWith('.cmd');

  const child = isWinCmd
    ? spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', electronBinary, ...electronArgs], {
        cwd: root,
        env: childEnv,
        stdio: 'inherit',
        windowsHide: true,
      })
    : spawn(electronBinary, electronArgs, {
        cwd: root,
        env: childEnv,
        stdio: 'inherit',
        windowsHide: false,
      });

  return new Promise((resolve, reject) => {
    const forwardSigInt = () => {
      try { child.kill('SIGINT'); } catch {}
    };
    const forwardSigTerm = () => {
      try { child.kill('SIGTERM'); } catch {}
    };

    process.once('SIGINT', forwardSigInt);
    process.once('SIGTERM', forwardSigTerm);

    const cleanupSignals = () => {
      process.removeListener('SIGINT', forwardSigInt);
      process.removeListener('SIGTERM', forwardSigTerm);
    };

    child.once('error', (err) => {
      cleanupSignals();
      reject(err);
    });

    child.once('exit', (code, signal) => {
      cleanupSignals();
      resolve({
        ok: code === 0,
        exitCode: code ?? (signal ? 1 : 0),
        signal: signal || null,
        electronBinary,
      });
    });
  });
}

export const main = startFunConsole;

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const modulePath = fileURLToPath(import.meta.url);
  if (path.resolve(entry) === modulePath) return true;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(modulePath);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  startFunConsole()
    .then((result) => {
      process.exitCode = result?.exitCode ?? 0;
    })
    .catch((err) => {
      if (err?.code !== 'FUN_DESKTOP_NOT_INSTALLED') {
        console.error('[fun] Erro ao abrir Central Desktop:', err?.message || err);
      }
      process.exitCode = 1;
    });
}

export default startFunConsole;
