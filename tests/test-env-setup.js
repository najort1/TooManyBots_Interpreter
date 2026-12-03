import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * Preload de `node --test` (todo `npm test` passa por aqui).
 *
 * Isolamento vale para os TRÊS caminhos, não só para o banco: herdar
 * `FUN_USER_CONFIG_PATH` / `FUN_PUBLIC_CONFIG_PATH` de fora permitiria que a
 * suíte regravasse a config REAL do operador quando essas variáveis apontassem
 * para arquivos válidos (`saveFunUserConfig`, `writePublicBaseUrl` e
 * `isLlmDebugActive` seguem essas variáveis). Por isso os caminhos são sempre
 * redefinidos para o diretório efêmero deste processo, exatamente como
 * `TMB_DATA_DIR` — a herança nunca vence.
 */

const runToken = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
const testDataDir = path.join(os.tmpdir(), 'tmb-interpreter-tests', runToken);

process.env.TMB_DATA_DIR = testDataDir;
process.env.FUN_USER_CONFIG_PATH = path.join(testDataDir, 'config.user.json');
process.env.FUN_PUBLIC_CONFIG_PATH = path.join(testDataDir, 'config.public.json');
// evita chamadas reais Zen/Ollama nos testes (flavor usa template ou mocks)
process.env.FUN_DISABLE_LIVE_LLM = process.env.FUN_DISABLE_LIVE_LLM || '1';
fs.mkdirSync(testDataDir, { recursive: true });
