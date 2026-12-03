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

// Inicializa variáveis de ambiente do .env de forma segura (antes de tudo que
// lê process.env, inclusive o override de config abaixo).
loadEnv();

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
 * Entrypoint CLI do `npm run fun`. Separado do módulo para que importar este
 * arquivo (ex.: testes do resolvedor) nunca inicie o bot nem toque no banco.
 */
export async function main() {
  // OBRIGATÓRIO: data dir isolado ANTES de importar db/* (DATA_DIR é fixado no
  // load do módulo) e antes de importar o runtime (lock/dashboard/SQLite).
  const { dataDir, source } = resolveBootstrapDataDir(process.env);
  process.env.TMB_DATA_DIR = dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  if (source === 'default' && !fs.existsSync(resolveFunUserConfigPath(process.env))) {
    console.info('[fun] data dir padrão:', dataDir);
  }

  ensureFunAssetDirs();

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
