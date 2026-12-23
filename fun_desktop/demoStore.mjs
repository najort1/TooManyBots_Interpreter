/**
 * Estado em memória isolado para o Modo Demonstração (`--demo`).
 * Garante que nenhum arquivo real de configuração, `.env`, banco SQLite ou
 * chamada externa de rede seja tocado enquanto o app estiver em `--demo`.
 */

import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { SECRET_ENV_ALLOWLIST } from '../fun/configStore.js';
import { listFunPresets } from '../fun/presets.js';

export function createDemoStore() {
  let revisionCounter = 1;
  let hasConfigFile = false;
  let config = {
    ...DEFAULT_FUN_CONFIG,
    preset: 'friends_chaos',
    prefix: '/',
    zenEnabled: true,
    zenBaseUrl: 'http://localhost:20128/v1',
    zenModel: 'bot-zap',
    dashboardEnabled: true,
    dashboardHost: '127.0.0.1',
    dashboardPort: 3001,
    requireGroupWhitelist: true,
    groupWhitelistJids: [],
    worldAutonomous: true,
    economyEnabled: true,
    cardsEnabled: true,
    selfHealEnabled: true,
    dataDir: '',
  };

  const secretConfigured = {};
  for (const key of SECRET_ENV_ALLOWLIST) {
    secretConfigured[key] = false;
  }

  function buildSecretsStatus() {
    const out = {};
    for (const key of SECRET_ENV_ALLOWLIST) {
      out[key] = {
        configured: Boolean(secretConfigured[key]),
        source: secretConfigured[key] ? 'env' : 'none',
        envVarName: key,
      };
    }
    return out;
  }

  function getConfigView({ hasSavedAuth = false } = {}) {
    const normalizedHasSavedAuth = Boolean(hasSavedAuth);
    const groupsSelected = Array.isArray(config.groupWhitelistJids) && config.groupWhitelistJids.length > 0;
    const whitelistRequired = config.requireGroupWhitelist !== false;
    const missing = [];
    if (!hasConfigFile) missing.push('config_file');
    if (whitelistRequired && !groupsSelected) missing.push('group_whitelist');
    if (!normalizedHasSavedAuth) missing.push('whatsapp_auth');

    return {
      ok: true,
      exists: hasConfigFile,
      malformed: false,
      revision: hasConfigFile ? `demo:rev-${revisionCounter}` : 'missing',
      configPath: '[MODO DEMO — em memória] fun/config.user.json',
      dataDir: '[MODO DEMO — em memória] data/fun',
      dataDirSource: 'demo',
      values: structuredClone(config),
      secrets: buildSecretsStatus(),
      onboarding: {
        needed: !hasConfigFile || (whitelistRequired && !groupsSelected),
        pairingNeeded: !normalizedHasSavedAuth,
        missing,
        hasConfigFile,
        hasSavedAuth: normalizedHasSavedAuth,
        groupsSelected,
      },
    };
  }

  function patchConfig({ patch = {}, expectedRevision, confirmEmptyWhitelist = false } = {}) {
    const currentRevision = hasConfigFile ? `demo:rev-${revisionCounter}` : 'missing';
    if (expectedRevision !== undefined && expectedRevision !== currentRevision) {
      return {
        ok: false,
        reason: 'CONFIG_CONFLICT',
        currentRevision,
        expectedRevision,
      };
    }

    if (
      Object.hasOwn(patch, 'groupWhitelistJids') &&
      Array.isArray(config.groupWhitelistJids) &&
      config.groupWhitelistJids.length > 0 &&
      Array.isArray(patch.groupWhitelistJids) &&
      patch.groupWhitelistJids.length === 0 &&
      confirmEmptyWhitelist !== true
    ) {
      return {
        ok: false,
        reason: 'WHITELIST_EMPTY_CONFIRM_REQUIRED',
      };
    }

    const savedFields = [];
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'zenApiKey' || k === 'geminiApiKey') continue;
      config[k] = structuredClone(v);
      savedFields.push(k);
    }

    hasConfigFile = true;
    revisionCounter += 1;

    const restartRequiredSet = new Set([
      'dataDir',
      'dashboardEnabled',
      'dashboardHost',
      'dashboardPort',
      'worldTickMs',
      'stickerFfmpegPath',
    ]);

    return {
      ok: true,
      revision: `demo:rev-${revisionCounter}`,
      savedFields,
      restartRequiredFields: savedFields.filter((f) => restartRequiredSet.has(f)),
    };
  }

  function applyPreset(payload = {}) {
    const presets = listFunPresets();
    const chosen = presets.find((p) => p.id === payload.presetId) || presets[0];
    const patch = {
      ...chosen.configOverrides,
      preset: chosen.id,
      prefix: String(payload.prefix || config.prefix || '/').trim() || '/',
      dashboardEnabled: payload.dashboardEnabled !== undefined ? Boolean(payload.dashboardEnabled) : config.dashboardEnabled,
    };

    if (payload.aiMode === 'economic') {
      patch.zenEnabled = false;
      patch.ollamaEnabled = false;
      patch.imageGenEnabled = false;
      patch.selfHealEnabled = false;
    } else if (payload.aiMode === 'local' || payload.aiMode === 'cloud') {
      patch.zenEnabled = true;
      if (payload.zenBaseUrl) patch.zenBaseUrl = String(payload.zenBaseUrl).trim();
      if (payload.zenModel) patch.zenModel = String(payload.zenModel).trim();
      if (payload.zenSendSamplingParams !== undefined) {
        patch.zenSendSamplingParams = Boolean(payload.zenSendSamplingParams);
      }
    }

    return patchConfig({
      patch,
      expectedRevision: payload.expectedRevision,
    });
  }

  function saveSecret({ key, value, clear = false } = {}) {
    const normalizedKey = String(key || '').trim();
    if (!SECRET_ENV_ALLOWLIST.includes(normalizedKey)) {
      return { ok: false, reason: 'SECRET_KEY_NOT_ALLOWED', key: normalizedKey };
    }
    if (clear) {
      secretConfigured[normalizedKey] = false;
      return { ok: true, key: normalizedKey, configured: false };
    }
    if (typeof value !== 'string' || !value.trim()) {
      return { ok: false, reason: 'INVALID_SECRET_VALUE', key: normalizedKey };
    }
    secretConfigured[normalizedKey] = true;
    return { ok: true, key: normalizedKey, configured: true };
  }

  function runLocalDiagnostics({ hasSavedAuth = false } = {}) {
    const view = getConfigView({ hasSavedAuth });
    const items = [
      {
        id: 'node_version',
        title: 'Versão do Node.js (Simulado)',
        status: 'ok',
        severity: 'critical',
        summary: `Node.js ${process.versions.node} simulado para ambiente desktop`,
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'runtime',
      },
      {
        id: 'native_sqlite',
        title: 'Driver SQLite (better-sqlite3)',
        status: 'ok',
        severity: 'critical',
        summary: 'Driver SQLite operacional (simulação demo)',
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'native',
      },
      {
        id: 'native_sharp',
        title: 'Processador de Imagens (sharp)',
        status: 'ok',
        severity: 'optional',
        summary: 'sharp operacional (simulação demo)',
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'native',
      },
      {
        id: 'native_skia_canvas',
        title: 'Renderizador Gráfico (skia-canvas)',
        status: 'ok',
        severity: 'optional',
        summary: 'skia-canvas operacional para cards 2D (simulação demo)',
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'native',
      },
      {
        id: 'whatsapp_baileys',
        title: 'Cliente WhatsApp (baileys)',
        status: 'ok',
        severity: 'critical',
        summary: 'Biblioteca WhatsApp Web socket disponível (simulação demo)',
        impact: 'Nenhum impacto.',
        nextStep: 'Nenhuma ação necessária.',
        category: 'whatsapp',
      },
      {
        id: 'media_ffmpeg',
        title: 'Ferramenta de Mídia (ffmpeg)',
        status: 'warn',
        severity: 'optional',
        summary: 'ffmpeg simulado como ausente no demo para ilustrar alerta opcional',
        impact: 'Figurinhas animadas e áudio Opus ficariam indisponíveis.',
        nextStep: 'Instale o ffmpeg no sistema ou informe o caminho em Ajustes.',
        category: 'media',
      },
      {
        id: 'config_file',
        title: 'Arquivo de Configuração (config.user.json)',
        status: hasConfigFile ? 'ok' : 'warn',
        severity: 'optional',
        summary: hasConfigFile
          ? 'Configuração em memória válida (simulação demo)'
          : 'Configuração inicial ainda não salva no modo demo',
        impact: hasConfigFile ? 'Nenhum impacto.' : 'Conclua o assistente para testar a configuração guiada.',
        nextStep: hasConfigFile ? 'Nenhuma ação necessária.' : 'Salve o Passo 2 do Assistente Inicial.',
        category: 'config',
      },
      {
        id: 'whatsapp_auth',
        title: 'Sessão / Autenticação WhatsApp',
        status: hasSavedAuth ? 'ok' : 'warn',
        severity: 'optional',
        summary: hasSavedAuth
          ? 'Sessão simulada conectada no demo'
          : 'Nenhuma sessão pareada no demo',
        impact: hasSavedAuth ? 'Nenhum impacto.' : 'Use "Conectar" na barra demo ou pareie no Passo 3.',
        nextStep: hasSavedAuth ? 'Nenhuma ação necessária.' : 'Inicie o bot demo ou clique em "Conectar".',
        category: 'whatsapp',
      },
      {
        id: 'llm_config',
        title: 'Configuração de IA (LLM)',
        status: config.zenEnabled ? 'ok' : 'ok',
        severity: 'optional',
        summary: config.zenEnabled
          ? `Provedor simulado (${config.zenBaseUrl}) | Modelo: ${config.zenModel}`
          : 'Modo Econômico ativado (sem chamadas de IA)',
        impact: 'Em modo demo nenhuma chamada real de rede é realizada.',
        nextStep: 'Use o botão "Testar conexão com IA" para simular o resultado.',
        category: 'llm',
      },
    ];

    return {
      ok: items.every((i) => i.status !== 'fail'),
      demo: true,
      checkedAt: new Date().toISOString(),
      platform: process.platform,
      arch: process.arch,
      nodeVersion: `v${process.versions.node}`,
      dataDir: view.dataDir,
      dataDirSource: 'demo',
      configPath: view.configPath,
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

  function runLlmDiagnostics() {
    if (!config.zenEnabled) {
      return {
        ok: true,
        demo: true,
        status: 'unverified',
        reason: 'zen-disabled',
        statusClass: 'economic-mode',
        latencyMs: 0,
        provider: 'economic',
        model: '',
        summary: 'Modo Econômico ativado (zenEnabled=false); nenhuma chamada externa necessária.',
      };
    }

    return {
      ok: true,
      demo: true,
      status: 'ok',
      statusClass: 'reachable',
      latencyMs: 142,
      provider: config.zenBaseUrl.includes('11434') ? 'ollama' : 'zen',
      model: config.zenModel || 'bot-zap',
      summary: `Resposta simulada com sucesso em 142ms para ${config.zenModel || 'bot-zap'} (nenhuma rede real usada).`,
    };
  }

  return {
    getConfigView,
    patchConfig,
    applyPreset,
    saveSecret,
    runLocalDiagnostics,
    runLlmDiagnostics,
  };
}
