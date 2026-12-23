import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runLlmLiveCheck, runLocalDiagnostics } from '../diagnostics/doctorCore.js';
import { getFunUserConfigPath } from '../config.js';
import { sanitizeText } from '../runtimeControl.js';

export async function runDiagnosticsCli(argv = process.argv, env = process.env) {
  const args = Array.isArray(argv) ? argv.map((a) => String(a || '').trim()) : [];
  const mode = args.includes('--llm') ? 'llm' : 'local';

  const origLog = console.log;
  const origInfo = console.info;
  const origDebug = console.debug;
  const origWarn = console.warn;

  const noop = () => {};
  console.log = noop;
  console.info = noop;
  console.debug = noop;
  console.warn = noop;

  try {
    const configPath = getFunUserConfigPath(env);
    if (mode === 'llm') {
      return await runLlmLiveCheck({ env, configPath });
    }
    return await runLocalDiagnostics({ env, configPath });
  } catch (err) {
    return {
      ok: false,
      mode,
      error: sanitizeText(err?.message || String(err), { maxLength: 300 }),
    };
  } finally {
    console.log = origLog;
    console.info = origInfo;
    console.debug = origDebug;
    console.warn = origWarn;
  }
}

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
  runDiagnosticsCli(process.argv, process.env)
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
      process.exitCode = 0;
    })
    .catch((err) => {
      process.stdout.write(
        `${JSON.stringify({ ok: false, error: sanitizeText(err?.message || String(err), { maxLength: 300 }) })}\n`
      );
      process.exitCode = 0;
    });
}

export default {
  runDiagnosticsCli,
};
