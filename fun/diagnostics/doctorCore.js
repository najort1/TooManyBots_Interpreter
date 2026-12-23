import fs from 'node:fs';
import path from 'node:path';
import { describeFfmpegAvailability } from '../../utils/ffmpegBinary.js';
import { getFunUserConfigPath, resolveEffectiveDataDir } from '../config.js';
import { getConsoleConfigView, hasSavedWhatsAppAuth, readRawFunConfigStrict } from '../configStore.js';
import { DEFAULT_FUN_CONFIG } from '../constants.js';
import { readEnvFileMap } from '../env.js';
import { detectProviderFromUrl, getProvider, PROVIDER_IDS, resolveProviderApiKey } from '../llm/providers.js';
import { smokeTestLlm } from '../llm/smokeTest.js';

function mergePassiveEnv(env = process.env, envPath) {
  const envFileTarget = envPath !== undefined ? envPath : env?.FUN_ENV_PATH;
  const fromFile = readEnvFileMap(envFileTarget);
  return {
    ...fromFile,
    ...(env || {}),
  };
}

function resolvePassiveLlmConfig(rawConfig, passiveEnv) {
  const raw = rawConfig && typeof rawConfig === 'object' ? rawConfig : {};
  const zenEnabled = raw.zenEnabled !== false;
  const baseUrl = String(raw.zenBaseUrl || DEFAULT_FUN_CONFIG.zenBaseUrl).trim();
  const model = String(raw.zenModel || DEFAULT_FUN_CONFIG.zenModel).trim();
  const providerId = detectProviderFromUrl(baseUrl);
  const provider = getProvider(providerId);

  let apiKey = String(raw.zenApiKey || '').trim();
  if (!apiKey) {
    apiKey = resolveProviderApiKey(baseUrl, passiveEnv);
  }
  if (!apiKey) {
    const isLocalProvider = providerId === PROVIDER_IDS.OLLAMA || providerId === PROVIDER_IDS.LMSTUDIO;
    if (!isLocalProvider) {
      apiKey = String(
        passiveEnv?.ZEN_API_KEY ||
        passiveEnv?.OPENROUTER_API_KEY ||
        passiveEnv?.DEEPSEEK_API_KEY ||
        passiveEnv?.OPENAI_API_KEY ||
        ''
      ).trim();
    }
  }

  return {
    zenEnabled,
    baseUrl,
    model,
    providerId,
    providerName: provider?.name || 'Custom',
    requiresApiKey: Boolean(provider?.requiresApiKey),
    apiKey,
    keyConfigured: Boolean(apiKey),
  };
}

function redactKeyFragments(text, apiKey) {
  let result = String(text || '');
  if (apiKey && result) {
    result = result.split(apiKey).join('[REDACTED]');
    if (apiKey.length >= 4) {
      const suffix = apiKey.slice(-4);
      if (suffix && result.includes(suffix)) {
        result = result.split(suffix).join('****');
      }
    }
  }
  return result;
}

function checkDirectoryWritable(targetDir) {
  const probeName = `.doctor-write-probe-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.tmp`;
  const probePath = path.join(targetDir, probeName);
  try {
    fs.writeFileSync(probePath, 'ok', 'utf8');
    return { writable: true };
  } catch (err) {
    return { writable: false, error: err?.message || err?.code || 'sem permissão de escrita' };
  } finally {
    if (fs.existsSync(probePath)) {
      try {
        fs.unlinkSync(probePath);
      } catch {
        // ignora falha ao remover arquivo temporário de sonda
      }
    }
  }
}

function findNearestExistingParent(targetDir) {
  let current = path.resolve(targetDir);
  while (true) {
    if (fs.existsSync(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Executa diagnóstico 100% local (zero chamadas de rede).
 *
 * @param {{ env?: Record<string, string | undefined>, configPath?: string, envPath?: string }} [options]
 */
export async function runLocalDiagnostics({
  env = process.env,
  configPath = getFunUserConfigPath(),
  envPath,
} = {}) {
  const items = [];
  const passiveEnv = mergePassiveEnv(env, envPath);

  // 1. Versão do Node.js
  const nodeVer = process.version;
  const major = parseInt(nodeVer.slice(1).split('.')[0], 10);
  if (major >= 20) {
    items.push({
      id: 'node_version',
      title: 'Versão do Node.js',
      status: 'ok',
      severity: 'critical',
      summary: `Node.js ${nodeVer} (${process.platform}/${process.arch})`,
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'runtime',
    });
  } else if (major >= 18) {
    items.push({
      id: 'node_version',
      title: 'Versão do Node.js',
      status: 'warn',
      severity: 'critical',
      summary: `Node.js ${nodeVer} (compatível com 18+, recomendado 20 LTS)`,
      impact: 'Recursos mais novos do runtime podem não estar otimizados.',
      nextStep: 'Atualize para Node.js 20 LTS quando possível.',
      category: 'runtime',
    });
  } else {
    items.push({
      id: 'node_version',
      title: 'Versão do Node.js',
      status: 'fail',
      severity: 'critical',
      summary: `Node.js ${nodeVer} é incompatível (requer 18 ou superior)`,
      impact: 'O bot e dependências nativas não iniciarão corretamente.',
      nextStep: 'Instale Node.js 20 LTS em https://nodejs.org/.',
      category: 'runtime',
    });
  }

  // 2. better-sqlite3
  try {
    const Database = (await import('better-sqlite3')).default;
    const memDb = new Database(':memory:');
    let row = null;
    try {
      row = memDb.prepare('SELECT 1 as alive').get();
    } finally {
      memDb.close();
    }
    if (row?.alive === 1) {
      items.push({
        id: 'native_sqlite',
        title: 'Driver SQLite (better-sqlite3)',
        status: 'ok',
        severity: 'critical',
        summary: 'Driver SQLite nativo operacional em memória',
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'native',
      });
    } else {
      throw new Error('Falha no SELECT 1 em memória');
    }
  } catch (err) {
    items.push({
      id: 'native_sqlite',
      title: 'Driver SQLite (better-sqlite3)',
      status: 'fail',
      severity: 'critical',
      summary: `Falha no módulo nativo better-sqlite3 (${err?.message || 'erro desconhecido'})`,
      impact: 'Persistência, economia e sessão do WhatsApp ficam indisponíveis.',
      nextStep: 'Execute "npm rebuild better-sqlite3" (e verifique Visual Studio Build Tools no Windows).',
      category: 'native',
    });
  }

  // 3. sharp
  try {
    const sharp = (await import('sharp')).default;
    const sharpVer = sharp?.versions?.sharp || 'OK';
    items.push({
      id: 'native_sharp',
      title: 'Processador de Imagens (sharp)',
      status: 'ok',
      severity: 'optional',
      summary: `sharp carregado (v${sharpVer})`,
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'native',
    });
  } catch (err) {
    items.push({
      id: 'native_sharp',
      title: 'Processador de Imagens (sharp)',
      status: 'warn',
      severity: 'optional',
      summary: `sharp não carregado (${err?.message || 'indisponível'})`,
      impact: 'Stickers e manipulação avançada de imagens podem ficar limitados.',
      nextStep: 'Execute "npm install sharp --build-from-source" se precisar de processamento de imagens.',
      category: 'native',
    });
  }

  // 4. skia-canvas
  try {
    const { Canvas } = await import('skia-canvas');
    const c = new Canvas(10, 10);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ff0000';
    ctx.fillRect(0, 0, 10, 10);
    items.push({
      id: 'native_skia_canvas',
      title: 'Renderizador Gráfico (skia-canvas)',
      status: 'ok',
      severity: 'optional',
      summary: 'skia-canvas operacional para cards 2D',
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'native',
    });
  } catch (err) {
    items.push({
      id: 'native_skia_canvas',
      title: 'Renderizador Gráfico (skia-canvas)',
      status: 'warn',
      severity: 'optional',
      summary: `skia-canvas não carregado (${err?.message || 'indisponível'})`,
      impact: 'Geração visual de cards de perfil/RPG usará fallback textual.',
      nextStep: 'Execute "npm install skia-canvas" se quiser renderização gráfica de cards.',
      category: 'native',
    });
  }

  // 5. baileys
  try {
    await import('baileys');
    items.push({
      id: 'whatsapp_baileys',
      title: 'Cliente WhatsApp (baileys)',
      status: 'ok',
      severity: 'critical',
      summary: 'Biblioteca WhatsApp Web socket disponível',
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'whatsapp',
    });
  } catch (err) {
    items.push({
      id: 'whatsapp_baileys',
      title: 'Cliente WhatsApp (baileys)',
      status: 'fail',
      severity: 'critical',
      summary: `Dependência baileys ausente (${err?.message || 'não encontrada'})`,
      impact: 'O bot não consegue conectar ao WhatsApp.',
      nextStep: 'Execute "npm install" na raiz do projeto.',
      category: 'whatsapp',
    });
  }

  // 6. ffmpeg
  const ffmpeg = await describeFfmpegAvailability();
  if (ffmpeg.available) {
    const sourceLabel = ffmpeg.source === 'path' ? 'PATH' : `descoberta: ${ffmpeg.source}`;
    items.push({
      id: 'media_ffmpeg',
      title: 'Ferramenta de Mídia (ffmpeg)',
      status: 'ok',
      severity: 'optional',
      summary: `ffmpeg operacional (${sourceLabel}) em ${ffmpeg.path}`,
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'media',
    });
  } else {
    items.push({
      id: 'media_ffmpeg',
      title: 'Ferramenta de Mídia (ffmpeg)',
      status: 'warn',
      severity: 'optional',
      summary: 'ffmpeg não localizado (PATH, variáveis e instalações conhecidas)',
      impact: 'Figurinhas animadas e conversão de áudio Opus ficam indisponíveis.',
      nextStep: ffmpeg.hint || 'Instale o ffmpeg e adicione ao PATH ou configure stickerFfmpegPath.',
      category: 'media',
    });
  }

  // 7. Sintaxe de fun/config.user.json
  const configStrict = readRawFunConfigStrict(configPath);
  if (!configStrict.ok) {
    items.push({
      id: 'config_file',
      title: 'Arquivo de Configuração (config.user.json)',
      status: 'fail',
      severity: 'critical',
      summary: `Configuração com JSON inválido em ${configStrict.configPath}: ${configStrict.parseError}`,
      impact: 'Alterações e leitura segura de configuração estão bloqueadas para evitar perda de dados.',
      nextStep: `Corrija a sintaxe JSON de ${configStrict.configPath} antes de iniciar ou salvar novas opções.`,
      category: 'config',
    });
  } else if (!configStrict.exists) {
    items.push({
      id: 'config_file',
      title: 'Arquivo de Configuração (config.user.json)',
      status: 'warn',
      severity: 'optional',
      summary: `Arquivo ainda não criado (${configStrict.configPath}); usando defaults`,
      impact: 'Sem grupos selecionados na whitelist, o bot aguardará configuração inicial.',
      nextStep: 'Execute o setup inicial ou salve as configurações pelo console.',
      category: 'config',
    });
  } else {
    items.push({
      id: 'config_file',
      title: 'Arquivo de Configuração (config.user.json)',
      status: 'ok',
      severity: 'critical',
      summary: `Configuração válida (${configStrict.configPath})`,
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'config',
    });
  }

  // 8. Diretório efetivo de dados + permissão de escrita
  const rawCfg = configStrict.ok ? configStrict.raw : null;
  const { dataDir, source: dataDirSource } = resolveEffectiveDataDir(env, { config: rawCfg });

  if (!fs.existsSync(dataDir)) {
    const parent = findNearestExistingParent(dataDir);
    let parentWritable = false;
    if (parent) {
      try {
        fs.accessSync(parent, fs.constants.W_OK);
        parentWritable = true;
      } catch {
        parentWritable = false;
      }
    }
    if (parentWritable) {
      items.push({
        id: 'data_dir',
        title: 'Diretório de Dados Efetivo',
        status: 'warn',
        severity: 'optional',
        summary: `Diretório ${dataDir} (fonte: ${dataDirSource}) ainda não foi criado; será inicializado no 1º boot`,
        impact: 'Ainda não há banco SQLite ou sessão WhatsApp persistida neste diretório.',
        nextStep: 'Inicie o bot ou conclua o onboarding para inicializar os dados.',
        category: 'storage',
      });
    } else {
      items.push({
        id: 'data_dir',
        title: 'Diretório de Dados Efetivo',
        status: 'fail',
        severity: 'critical',
        summary: `Diretório ${dataDir} (fonte: ${dataDirSource}) não existe e o caminho pai não tem permissão de escrita`,
        impact: 'O bot não conseguirá criar bancos SQLite nem salvar sessão do WhatsApp.',
        nextStep: `Ajuste permissões ou aponte TMB_DATA_DIR / dataDir para uma pasta gravável.`,
        category: 'storage',
      });
    }
  } else {
    const writeProbe = checkDirectoryWritable(dataDir);
    if (writeProbe.writable) {
      items.push({
        id: 'data_dir',
        title: 'Diretório de Dados Efetivo',
        status: 'ok',
        severity: 'critical',
        summary: `Diretório ${dataDir} (fonte: ${dataDirSource}) acessível e gravável`,
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'storage',
      });
    } else {
      items.push({
        id: 'data_dir',
        title: 'Diretório de Dados Efetivo',
        status: 'fail',
        severity: 'critical',
        summary: `Sem permissão de escrita em ${dataDir} (${writeProbe.error})`,
        impact: 'SQLite, logs e credenciais do WhatsApp falharão ao gravar.',
        nextStep: `Conceda permissão de escrita em ${dataDir} ou configure outro dataDir.`,
        category: 'storage',
      });
    }
  }

  // 9. Presença de autenticação WhatsApp / DB
  const hasAuth = await hasSavedWhatsAppAuth(dataDir);
  if (hasAuth) {
    items.push({
      id: 'whatsapp_auth',
      title: 'Sessão / Autenticação WhatsApp',
      status: 'ok',
      severity: 'optional',
      summary: 'Credenciais salvas detectadas (login automático no boot)',
      impact: 'Nenhum impacto.',
      nextStep: 'Nenhuma ação necessária.',
      category: 'whatsapp',
    });
  } else {
    items.push({
      id: 'whatsapp_auth',
      title: 'Sessão / Autenticação WhatsApp',
      status: 'warn',
      severity: 'optional',
      summary: 'Nenhuma sessão WhatsApp salva detectada',
      impact: 'Será necessário escanear o QR Code no terminal durante a primeira conexão.',
      nextStep: 'Inicie o bot e escaneie o QR Code no WhatsApp.',
      category: 'whatsapp',
    });
  }

  // 10. Status passivo da configuração LLM (NUNCA expõe valor ou últimos caracteres da chave)
  const llmPassive = resolvePassiveLlmConfig(rawCfg, passiveEnv);
  if (!llmPassive.zenEnabled) {
    items.push({
      id: 'llm_config',
      title: 'Configuração de IA (LLM)',
      status: 'ok',
      severity: 'optional',
      summary: 'Modo Econômico ativado (templates locais, sem chamadas externas de IA)',
      impact: 'Recursos generativos por IA permanecem desligados.',
      nextStep: 'Ative zenEnabled caso deseje respostas via LLM.',
      category: 'llm',
    });
  } else if (llmPassive.requiresApiKey && !llmPassive.keyConfigured) {
    items.push({
      id: 'llm_config',
      title: 'Configuração de IA (LLM)',
      status: 'warn',
      severity: 'optional',
      summary: `Provedor ${llmPassive.providerName} (${llmPassive.providerId}) em ${llmPassive.baseUrl} | Modelo: ${llmPassive.model} | Chave: não configurada`,
      impact: 'Chamadas ao provedor remoto falharão por falta de credencial e cairão para templates.',
      nextStep: 'Configure a chave de API correspondente no arquivo .env.',
      category: 'llm',
    });
  } else {
    const keyLabel = llmPassive.keyConfigured ? 'configurada' : 'não informada (opcional para provedor local)';
    items.push({
      id: 'llm_config',
      title: 'Configuração de IA (LLM)',
      status: 'ok',
      severity: 'optional',
      summary: `Provedor ${llmPassive.providerName} (${llmPassive.providerId}) em ${llmPassive.baseUrl} | Modelo: ${llmPassive.model} | Chave: ${keyLabel}`,
      impact: 'Conectividade ao vivo não foi testada no modo local.',
      nextStep: 'Execute o teste ao vivo de IA sob demanda quando quiser validar o endpoint.',
      category: 'llm',
    });
  }

  const ok = items.every((item) => item.status !== 'fail');
  const view = await getConsoleConfigView({ env, configPath: configStrict.configPath, envPath });

  return {
    ok,
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    nodeVersion: nodeVer,
    dataDir,
    dataDirSource,
    configPath: configStrict.configPath,
    onboarding: view.onboarding,
    summary: {
      total: items.length,
      ok: items.filter((i) => i.status === 'ok').length,
      warn: items.filter((i) => i.status === 'warn').length,
      fail: items.filter((i) => i.status === 'fail').length,
      unverified: items.filter((i) => i.status === 'unverified').length,
    },
    items,
  };
}

/**
 * Executa verificação ao vivo explícita do endpoint LLM configurado.
 * Respeita `FUN_DISABLE_LIVE_LLM=1` sem realizar nenhuma chamada de rede.
 * Nunca retorna corpo bruto de resposta do modelo ou fragmentos da API key.
 *
 * @param {{ env?: Record<string, string | undefined>, configPath?: string, envPath?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, status: 'ok' | 'fail' | 'unverified', reason?: string, statusClass: string, latencyMs: number, provider: string, model: string, summary: string }>}
 */
export async function runLlmLiveCheck({
  env = process.env,
  configPath = getFunUserConfigPath(),
  envPath,
  timeoutMs = 6000,
} = {}) {
  const passiveEnv = mergePassiveEnv(env, envPath);
  const configStrict = readRawFunConfigStrict(configPath);
  const rawCfg = configStrict.ok ? configStrict.raw : {};
  const llmPassive = resolvePassiveLlmConfig(rawCfg, passiveEnv);

  if (String(env?.FUN_DISABLE_LIVE_LLM ?? '') === '1') {
    return {
      ok: false,
      status: 'unverified',
      reason: 'live-llm-disabled',
      statusClass: 'disabled',
      latencyMs: 0,
      provider: llmPassive.providerId,
      model: llmPassive.model,
      summary: 'Verificação ao vivo de LLM desabilitada por FUN_DISABLE_LIVE_LLM=1.',
    };
  }

  if (!configStrict.ok) {
    return {
      ok: false,
      status: 'fail',
      statusClass: 'malformed-config',
      latencyMs: 0,
      provider: 'unknown',
      model: '',
      summary: 'Não foi possível executar o teste ao vivo porque config.user.json contém JSON inválido.',
    };
  }

  if (!llmPassive.zenEnabled) {
    return {
      ok: true,
      status: 'unverified',
      reason: 'zen-disabled',
      statusClass: 'economic-mode',
      latencyMs: 0,
      provider: llmPassive.providerId,
      model: llmPassive.model,
      summary: 'Modo Econômico ativado (zenEnabled=false); nenhuma chamada externa realizada.',
    };
  }

  const smokeResult = await smokeTestLlm({
    baseUrl: llmPassive.baseUrl,
    model: llmPassive.model,
    apiKey: llmPassive.apiKey,
    timeoutMs,
    sendSamplingParams: rawCfg.zenSendSamplingParams,
  });

  if (smokeResult.ok) {
    return {
      ok: true,
      status: 'ok',
      statusClass: 'ok',
      latencyMs: Number(smokeResult.latencyMs) || 0,
      provider: smokeResult.provider || llmPassive.providerId,
      model: smokeResult.model || llmPassive.model,
      summary: `Endpoint LLM respondeu com sucesso em ${Number(smokeResult.latencyMs) || 0}ms.`,
    };
  }

  const statusClass = String(smokeResult.code || smokeResult.reason || 'error');
  const rawSummary = smokeResult.advice || smokeResult.error || 'Falha ao verificar endpoint LLM.';

  return {
    ok: false,
    status: 'fail',
    statusClass,
    latencyMs: Number(smokeResult.latencyMs) || 0,
    provider: llmPassive.providerId,
    model: llmPassive.model,
    summary: redactKeyFragments(rawSummary, llmPassive.apiKey),
  };
}

export default {
  runLocalDiagnostics,
  runLlmLiveCheck,
};
