#!/usr/bin/env node

/**
 * TooManyBots Fun - Diagnóstico do Sistema (Doctor)
 *
 * Adaptador CLI sobre `fun/diagnostics/doctorCore.js`.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../fun/env.js';
import { runLocalDiagnostics, runLlmLiveCheck } from '../fun/diagnostics/doctorCore.js';

const ICONS = {
  ok: '✅',
  warn: '⚠️ ',
  err: '❌',
  info: 'ℹ️ ',
};

function iconForStatus(status) {
  if (status === 'ok') return ICONS.ok;
  if (status === 'warn') return ICONS.warn;
  if (status === 'fail') return ICONS.err;
  return ICONS.info;
}

/**
 * Executa todos os diagnósticos do sistema e exibe relatório detalhado.
 * @returns {Promise<{ ok: boolean, passed: number, warnings: number, errors: number }>}
 */
export async function runDoctor(options = {}) {
  console.log('\n============================================================');
  console.log('       🩺 TooManyBots Fun - Diagnóstico do Sistema (Doctor)  ');
  console.log('============================================================\n');

  const env = options.env || process.env;
  const local = await runLocalDiagnostics({
    env,
    configPath: options.configPath,
    envPath: options.envPath,
  });

  let passed = 0;
  let warnings = 0;
  let errors = 0;

  console.log(`📦 Ambiente & Sistema (${local.nodeVersion} | ${local.platform}/${local.arch})`);
  console.log(`   ${ICONS.info} Diretório de Dados: ${local.dataDir} (fonte: ${local.dataDirSource})`);
  console.log(`   ${ICONS.info} Configuração: ${local.configPath}\n`);

  for (const item of local.items) {
    const icon = iconForStatus(item.status);
    console.log(`   ${icon} [${item.category}] ${item.title}: ${item.summary}`);
    if (item.status === 'ok') {
      passed++;
    } else if (item.status === 'warn') {
      warnings++;
      if (item.nextStep && item.nextStep !== 'Nenhuma ação necessária.') {
        console.log(`      💡 ${item.nextStep}`);
      }
    } else if (item.status === 'fail') {
      errors++;
      if (item.nextStep && item.nextStep !== 'Nenhuma ação necessária.') {
        console.log(`      💡 ${item.nextStep}`);
      }
    }
  }

  console.log('\n🤖 Teste de IA (LLM):');
  const live = await runLlmLiveCheck({
    env,
    configPath: options.configPath,
    envPath: options.envPath,
  });

  if (live.status === 'ok') {
    console.log(`   ${ICONS.ok} ${live.provider} (${live.model}): ${live.summary}`);
    passed++;
  } else if (live.status === 'unverified') {
    console.log(`   ${ICONS.info} ${live.summary}`);
    passed++;
  } else {
    console.log(`   ${ICONS.err} [${live.statusClass}] ${live.summary}`);
    errors++;
  }

  console.log('\n============================================================');
  console.log('                      RESUMO GERAL                          ');
  console.log('============================================================');
  console.log(`   ${ICONS.ok} Sucessos:  ${passed}`);
  console.log(`   ${ICONS.warn} Avisos:    ${warnings}`);
  console.log(`   ${ICONS.err} Erros:     ${errors}`);

  if (errors === 0) {
    console.log('\n🎉 O seu ambiente está pronto para rodar o TooManyBots Fun!');
    console.log('   Inicie o bot com:  iniciar_fun.bat   ou   npm run fun\n');
  } else {
    console.log('\n⚠️  Foram detectados problemas que requerem atenção antes do boot.');
    console.log('   Revise as orientações com 💡 acima.\n');
  }

  return {
    ok: errors === 0,
    passed,
    warnings,
    errors,
  };
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  loadEnv();
  runDoctor()
    .then((result) => {
      process.exitCode = result.ok ? 0 : 1;
    })
    .catch((err) => {
      console.error('\n[doctor] Erro inesperado durante diagnóstico:', err);
      process.exitCode = 1;
    });
}

export default runDoctor;
