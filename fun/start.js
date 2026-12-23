/**
 * Iniciador do bot Fun (processo independente do TooManyBots Interpreter).
 *
 * Uso:
 *   npm run fun
 *   npm run fun:dev
 *   npm run fun -- --setup   # força wizard de grupos
 *
 * - Config própria: fun/config.user.json (NÃO usa config.user.json do TMB)
 * - Dados/auth isolados: data/fun/ (via TMB_DATA_DIR)
 * - Dashboard local: http://127.0.0.1:8790 (se habilitado)
 * - Sem fluxos .tmb, sem config dos bots de atendimento
 *
 * Bootstrap e config PRECISAM concordar: `fun/config.js` resolve o arquivo de
 * config do usuário por `FUN_USER_CONFIG_PATH` (ver `getFunUserConfigPath()`), e
 * o `dataDir` dessa config é o diretório que o resto do runtime deve usar. Se o
 * bootstrap ignorasse esse override, `TMB_DATA_DIR` (SQLite + lock do runtime)
 * apontaria para `data/fun/` enquanto a config lida seria outra — daí a resolução
 * acontecer por uma função pura e parametrizada por ambiente.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadEnv } from './env.js';
import { FUN_DEFAULT_DATA_DIR, readConfiguredDataDir, resolveEffectiveDataDir } from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Caminho do arquivo de config do usuário, com a MESMA precedência de
 * `fun/config.js#getFunUserConfigPath`: `FUN_USER_CONFIG_PATH` vence o default.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string} caminho absoluto
 */
export function resolveFunUserConfigPath(env = process.env) {
  const override = String(env?.FUN_USER_CONFIG_PATH || '').trim();
  return override ? path.resolve(override) : path.resolve(__dirname, 'config.user.json');
}

/**
 * Resolve o diretório efetivo de dados do bootstrap, sem tocar em
 * `process.env`, `process.cwd()` nem em `db/*` — por isso é pura e testável.
 *
 * A precedência vem de `fun/config.js#resolveEffectiveDataDir` (fonte única, a
 * mesma usada pelo lock/SQLite em `fun/runtime.js`):
 *   1. `TMB_DATA_DIR` explícito;
 *   2. `dataDir` da config do usuário resolvida por `FUN_USER_CONFIG_PATH`;
 *   3. `FUN_DEFAULT_DATA_DIR` (`data/fun/`).
 *
 * @param {Record<string, string | undefined>} [env]
 * @param {{ defaultDataDir?: string }} [options]
 * @returns {{ dataDir: string, source: 'env' | 'config' | 'default', configPath: string }}
 */
export function resolveBootstrapDataDir(env = process.env, { defaultDataDir } = {}) {
  const configPath = resolveFunUserConfigPath(env);
  const { dataDir, source } = resolveEffectiveDataDir(env, {
    config: { dataDir: readConfiguredDataDir(configPath) },
    defaultDataDir: defaultDataDir ? path.resolve(defaultDataDir) : FUN_DEFAULT_DATA_DIR,
  });
  return { dataDir, source, configPath };
}

/** Reexporta a fonte única para quem precisa do mesmo valor sem duplicar regra. */
export { FUN_DEFAULT_DATA_DIR, resolveEffectiveDataDir };

/**
 * Garante os diretórios de assets do bot (cards/figurinhas). Nunca derruba o boot.
 *
 * @param {string} [funDir]
 */
export function ensureFunAssetDirs(funDir = __dirname) {
  try {
    fs.mkdirSync(path.resolve(funDir, 'assets', 'cards'), { recursive: true });
    fs.mkdirSync(path.resolve(funDir, 'assets', 'figurinhas'), { recursive: true });
  } catch {
    // assets são best-effort: a ausência só afeta /fig e cards
  }
}

/**
 * Resolve o modo de inicialização do processo `fun/start.js`.
 * Função pura: sem leitura direta de `process.argv`, `process.env` ou `process.stdout`.
 *
 * Precedência:
 *   1. `--managed` ou `FUN_MANAGED=1` -> `'managed'`
 *   2. `--cli` / `--headless` / `--no-console` / `--tui` / `--setup` / `--wizard`
 *      ou `FUN_NO_CONSOLE=1` / `FUN_CLI=1` -> `'cli'`
 *   3. `--console` / `--desktop` -> `'console'`
 *   4. `FUN_LAUNCH_MODE` explícito (`managed` | `console` | `cli`)
 *   5. Quando `isTTY === true` e `env.CI !== 'true'` -> `'console'`
 *   6. Caso contrário (`!isTTY` ou `CI === 'true'`) -> `'cli'`
 *
 * @param {string[]} [argv]
 * @param {Record<string, string | undefined>} [env]
 * @param {boolean} [isTTY]
 * @returns {'managed' | 'console' | 'cli'}
 */
export function resolveLaunchMode(
  argv = process.argv,
  env = process.env,
  isTTY = Boolean(process.stdout?.isTTY)
) {
  const args = Array.isArray(argv) ? argv.map((a) => String(a || '').trim()) : [];
  const envObj = env && typeof env === 'object' ? env : {};
  const tty = Boolean(isTTY);

  if (args.includes('--managed') || envObj.FUN_MANAGED === '1') {
    return 'managed';
  }

  if (
    args.includes('--cli') ||
    args.includes('--headless') ||
    args.includes('--no-console') ||
    args.includes('--tui') ||
    args.includes('--setup') ||
    args.includes('--wizard') ||
    envObj.FUN_NO_CONSOLE === '1' ||
    envObj.FUN_CLI === '1'
  ) {
    return 'cli';
  }

  if (args.includes('--console') || args.includes('--desktop')) {
    return 'console';
  }

  const explicitMode = String(envObj.FUN_LAUNCH_MODE || '').trim().toLowerCase();
  if (explicitMode === 'managed') return 'managed';
  if (explicitMode === 'console') return 'console';
  if (explicitMode === 'cli') return 'cli';

  if (tty && envObj.CI !== 'true') {
    return 'console';
  }

  return 'cli';
}

/**
 * Entrypoint CLI/Console/Managed do `npm run fun`. Separado do módulo para que
 * importar este arquivo (ex.: testes do resolvedor) nunca inicie o bot nem toque no banco.
 */
export async function main(argv = process.argv, env = process.env) {
  const mode = resolveLaunchMode(argv, env, Boolean(process.stdout?.isTTY));

  if (mode === 'console') {
    // Console local é carregado ANTES de runtime.js, db/* e .env para não poluir
    // o processo pai/Electron com segredos do .env (evita herança obsoleta no filho).
    const consoleMod = await import('./console/index.js');
    const launch = consoleMod.startFunConsole || consoleMod.main || consoleMod.default;
    if (typeof launch !== 'function') {
      throw new Error('[fun] Módulo ./console/index.js não exporta função de inicialização.');
    }
    const result = await launch({ argv, env });
    if (result && typeof result.exitCode === 'number' && result.exitCode !== 0) {
      process.exitCode = result.exitCode;
    }
    return result;
  }

  // Carrega .env somente nos modos 'cli' e 'managed' para que o console/Electron
  // nunca congele segredos antigos em process.env entre rotações/remoções via UI.
  const customEnvPath = String(env?.FUN_ENV_PATH || process.env.FUN_ENV_PATH || '').trim();
  loadEnv(customEnvPath ? { paths: [path.resolve(customEnvPath)] } : undefined);

  // OBRIGATÓRIO: data dir isolado ANTES de importar db/* (DATA_DIR é fixado no
  // load do módulo) e antes de importar o runtime (lock/dashboard/SQLite).
  const { dataDir, source } = resolveBootstrapDataDir(env);
  process.env.TMB_DATA_DIR = dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  if (source === 'default' && !fs.existsSync(resolveFunUserConfigPath(env))) {
    console.info('[fun] data dir padrão:', dataDir);
  }

  ensureFunAssetDirs();

  if (mode === 'managed') {
    if (typeof process.send !== 'function') {
      throw new Error('[fun] Modo managed requer canal IPC (process.send indisponível).');
    }

    const { createControlBridge, createSupervisorCommand } = await import('./runtimeControl.js');
    const controlBridge = createControlBridge();

    const onIpcMessage = (msg) => {
      controlBridge.dispatch(msg);
    };
    const onIpcDisconnect = () => {
      controlBridge.dispatch(
        createSupervisorCommand('cmd:shutdown', { reason: 'ipc-disconnect', timeoutMs: 2000 })
      );
    };

    process.on('message', onIpcMessage);
    process.once('disconnect', onIpcDisconnect);

    const onControlEvent = (msg) => {
      if (typeof process.send !== 'function' || process.connected === false) return undefined;
      return new Promise((resolve) => {
        try {
          process.send(msg, undefined, undefined, () => resolve());
        } catch {
          resolve();
        }
      });
    };

    const { startFunBot } = await import('./runtime.js');
    try {
      return await startFunBot({
        managed: true,
        skipWizard: true,
        onControlEvent,
        controlBridge,
      });
    } catch (err) {
      process.removeListener('message', onIpcMessage);
      process.removeListener('disconnect', onIpcDisconnect);
      throw err;
    }
  }

  const { startFunBot } = await import('./runtime.js');
  return startFunBot();
}

function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  const modulePath = fileURLToPath(import.meta.url);
  if (path.resolve(entry) === modulePath) return true;
  // `npm run fun:dev` (--watch) e links simbólicos resolvem o mesmo arquivo por
  // caminhos diferentes; comparar também o caminho real evita boot silencioso.
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(modulePath);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error('[fun] Erro fatal:', err?.stack || err?.message || err);
    process.exit(1);
  });
}
