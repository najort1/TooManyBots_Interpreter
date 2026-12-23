import { createSvgIcon } from '../icons.js';
import {
  appState,
  clearChildren,
  createEl,
  formatDuration,
  formatMs,
  formatTimeShort,
  getVisibleAuditEntry,
} from '../state.js';
import { renderQrPairingCard } from './qrCard.js';

function kvRow(key, valueNodeOrText) {
  const valNode = typeof valueNodeOrText === 'object' && valueNodeOrText instanceof Node
    ? valueNodeOrText
    : createEl('span', { className: 'kv-val monospace', text: String(valueNodeOrText ?? '—') });
  return createEl('div', { className: 'kv-row' }, [
    createEl('span', { className: 'kv-key', text: key }),
    valNode,
  ]);
}

function metricBox(label, value, sub = '') {
  const valueText = String(value ?? '—');
  const isLongValue = valueText.length > 18;
  return createEl('div', { className: 'metric-box' }, [
    createEl('div', { className: 'metric-label', text: label }),
    createEl('div', {
      className: `metric-value monospace${isLongValue ? ' metric-value-compact' : ''}`,
      text: valueText,
      title: valueText,
    }),
    sub ? createEl('div', { className: 'metric-sub', text: sub }) : null,
  ]);
}

function buildHeroSection(actions) {
  const st = appState.supervisorState || {};
  const cfg = appState.configView;
  const onboardingNeeded = Boolean(cfg?.onboarding?.needed);
  const hasConfigFile = Boolean(cfg?.onboarding?.hasConfigFile ?? cfg?.exists);
  const hasSavedAuth = Boolean(cfg?.onboarding?.hasSavedAuth ?? st.hasSavedAuth);
  const pairingNeeded = Boolean(
    cfg?.onboarding?.pairingNeeded ?? (hasConfigFile && !onboardingNeeded && !hasSavedAuth)
  );

  let tone = '';
  let eyebrow = 'Estado Operacional';
  let title = 'Bot parado';
  let desc = 'Inicie o Fun Bot para conectar ao WhatsApp e acompanhar eventos ao vivo.';
  const buttons = [];

  if (cfg && cfg.ok === false && cfg.malformed) {
    tone = 'hero-error';
    eyebrow = 'Atenção Crítica';
    title = 'Arquivo de configuração com JSON inválido';
    desc = `Corrija ${cfg.configPath} (${cfg.parseError || 'erro de sintaxe'}) ou execute o Diagnóstico para detalhes.`;
    buttons.push(
      createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Abrir Diagnóstico' })
    );
    buttons[0].addEventListener('click', () => actions.navigate('diagnostics'));
  } else if (st.processState === 'blocked-lock') {
    tone = 'hero-error';
    eyebrow = 'Instância em Uso';
    title = 'Outra instância do Fun Bot já está rodando';
    desc = st.error?.message || 'O diretório de dados está bloqueado por outro processo ativo do bot.';
    const btnDiag = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Ver Diagnóstico' });
    btnDiag.addEventListener('click', () => actions.navigate('diagnostics'));
    buttons.push(btnDiag);
  } else if (st.processState === 'crashed' || st.processState === 'force-stopped' || st.processState === 'failed') {
    tone = 'hero-error';
    eyebrow = st.processState === 'force-stopped' ? 'Encerramento Forçado' : 'Falha de Processo';
    title = st.processState === 'force-stopped'
      ? 'O processo do bot foi encerrado após timeout'
      : 'O processo do bot encerrou com erro';
    desc = st.error?.message || `Código de saída ${st.exitCode ?? 'desconhecido'}. Verifique Diagnóstico ou Atividade.`;
    const btnRetry = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Reiniciar Bot' });
    btnRetry.addEventListener('click', () => actions.startBot());
    const btnDiag = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Ver Diagnóstico' });
    btnDiag.addEventListener('click', () => actions.navigate('diagnostics'));
    buttons.push(btnRetry, btnDiag);
  } else if (st.waState === 'logged-out') {
    tone = 'hero-error';
    eyebrow = 'Sessão Desvinculada';
    title = 'O aparelho foi desconectado no WhatsApp';
    desc = 'Para reconectar sua conta com segurança, pare/inicie o bot ou gere um novo pareamento por QR Code.';
    const btnStart = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: st.processState === 'running' ? 'Reiniciar para Gerar QR' : 'Iniciar e Gerar QR' });
    btnStart.addEventListener('click', () => actions.restartForQr());
    buttons.push(btnStart);
  } else if (st.waState === 'qr-required') {
    tone = 'hero-warn';
    eyebrow = 'Pareamento Pendente';
    title = 'Escaneie o QR Code abaixo para conectar';
    desc = 'O bot está aguardando o pareamento pelo aplicativo do WhatsApp no celular.';
  } else if (st.waState === 'reconnecting') {
    tone = 'hero-warn';
    eyebrow = 'Reconexão Automática';
    const attempt = st.reconnect?.currentAttempt ?? st.snapshot?.connection?.reconnect?.currentAttempt ?? 1;
    title = `Reconectando ao WhatsApp (tentativa ${attempt})`;
    desc = 'Aguardando restabelecimento da conexão. Você pode forçar uma reconexão manual se necessário.';
    const btnRecon = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Forçar Reconexão' });
    btnRecon.addEventListener('click', () => actions.reconnectBot());
    buttons.push(btnRecon);
  } else if (st.processState === 'running' && st.waState === 'online') {
    tone = 'hero-ok';
    eyebrow = 'Operação Normal';
    title = onboardingNeeded ? 'WhatsApp conectado — falta escolher grupos' : 'Fun Bot online e operando normalmente';
    desc = onboardingNeeded
      ? 'Finalize a seleção de grupos no Assistente Inicial para liberar os comandos nos chats.'
      : 'Todos os serviços principais estão ativos. Monitore métricas, atividade e economia em tempo real.';
    if (onboardingNeeded) {
      const btnWiz = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Escolher Grupos' });
      btnWiz.addEventListener('click', () => actions.openWizardAt(4));
      buttons.push(btnWiz);
    }
    if (st.dashboard?.started) {
      const btnDash = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Abrir Dashboard de Jogos' });
      btnDash.addEventListener('click', () => actions.openDashboard());
      buttons.push(btnDash);
    }
  } else if (st.processState === 'starting' || st.waState === 'connecting' || st.waState === 'auth-loaded-waiting-open') {
    tone = '';
    eyebrow = 'Inicializando';
    title = st.waState === 'auth-loaded-waiting-open'
      ? 'Sessão salva carregada — abrindo conexão com o WhatsApp…'
      : `Iniciando Fun Bot (${st.phase || 'boot'})…`;
    desc = 'Carregando bancos locais, configurações e conectando à sessão do WhatsApp.';
  } else if (onboardingNeeded) {
    tone = 'hero-warn';
    eyebrow = 'Primeira Configuração Pendente';
    title = 'Configure seu Fun Bot em poucos passos';
    desc = 'Escolha a personalidade, defina o modo de IA, pareie o WhatsApp e selecione os grupos permitidos.';
    const btnWiz = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Iniciar Assistente Guiado' });
    btnWiz.addEventListener('click', () => actions.openWizardAt(1));
    const btnStart = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Iniciar Bot Direto' });
    btnStart.addEventListener('click', () => actions.startBot());
    buttons.push(btnWiz, btnStart);
  } else if (hasConfigFile && !onboardingNeeded && pairingNeeded) {
    desc = 'Instalação configurada — inicie o bot para gerar o QR e conectar o WhatsApp';
    const btnStart = createEl('button', { type: 'button', className: 'btn btn-emerald btn-sm', text: 'Iniciar Bot' });
    btnStart.addEventListener('click', () => actions.startBot());
    buttons.push(btnStart);
  } else {
    const btnStart = createEl('button', { type: 'button', className: 'btn btn-emerald btn-sm', text: 'Iniciar Bot' });
    btnStart.addEventListener('click', () => actions.startBot());
    const btnDiag = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Verificar Ambiente' });
    btnDiag.addEventListener('click', () => actions.navigate('diagnostics'));
    buttons.push(btnStart, btnDiag);
  }

  return createEl('section', { className: `hero-card ${tone}`.trim() }, [
    createEl('div', { className: 'hero-body' }, [
      createEl('div', { className: 'hero-eyebrow', text: eyebrow }),
      createEl('h2', { className: 'hero-title', text: title }),
      createEl('p', { className: 'hero-desc', text: desc }),
    ]),
    buttons.length > 0 ? createEl('div', { className: 'hero-actions' }, buttons) : null,
  ]);
}

function buildHealthCard(st, snap) {
  const cmdQ = snap?.queues?.command || {};
  const outQ = snap?.queues?.output || {};
  const conn = snap?.connection || {};
  const uptimeMs = snap?.meta?.uptimeMs ?? (st.startedAt && st.processState === 'running' ? Date.now() - st.startedAt : null);
  const rcAttempt = st.reconnect?.currentAttempt ?? conn.reconnect?.currentAttempt ?? 0;

  const body = [
    createEl('div', { className: 'metric-grid' }, [
      metricBox('Fase / PID', st.phase || 'idle', `PID: ${st.pid ?? '—'}`),
      metricBox('Uptime', uptimeMs != null ? formatDuration(uptimeMs) : '—', st.processState === 'running' ? 'Processo ativo' : 'Processo inativo'),
      metricBox(
        'Fila de Comandos',
        snap ? `${cmdQ.totalQueued ?? 0} fila · ${cmdQ.totalRunning ?? 0} exec` : '—',
        snap ? `${cmdQ.totalCompleted ?? 0} ok · ${cmdQ.totalRejected ?? 0} rej · ${cmdQ.totalFailed ?? 0} falhas` : 'Aguardando runtime'
      ),
      metricBox(
        'Fila de Saída',
        snap ? `${outQ.queued ?? 0} fila · ${outQ.sent ?? 0} env` : '—',
        snap ? `p95 ${formatMs(outQ.p95WaitMs)} · ${outQ.failed ?? 0} falhas` : 'Aguardando runtime'
      ),
    ]),
    createEl('div', { className: 'kv-list' }, [
      kvRow('Reconexões na sessão', rcAttempt > 0 ? `${rcAttempt} tentativa(s)` : '0'),
      kvRow('Motivo recente de conexão', conn.lastReason || st.exitOutcome || '—'),
      kvRow('Taxa de saída', snap && outQ.acceptedPerSecond != null ? `${Number(outQ.acceptedPerSecond).toFixed(2)} msg/s` : '—'),
    ]),
  ];

  return createEl('article', { className: 'card' }, [
    createEl('div', { className: 'card-header' }, [
      createEl('div', { className: 'card-title-wrap' }, [
        createEl('span', { className: 'card-icon' }, [createSvgIcon('heart')]),
        createEl('h3', { className: 'card-title', text: 'Saúde & Uptime' }),
      ]),
      createEl('span', {
        className: `badge ${st.processState === 'running' ? 'badge-ok' : 'badge-neutral'}`,
        text: st.processState === 'running' ? 'Em execução' : 'Offline',
      }),
    ]),
    ...body,
  ]);
}

function buildAiCard(snap, cfg) {
  const vals = cfg?.values || {};
  const zenEnabled = vals.zenEnabled !== false;
  const llm = snap?.llm || {};
  const invent = llm.invent;
  const alert = llm.alert;

  const badge = zenEnabled
    ? createEl('span', { className: 'badge badge-indigo', text: 'IA Ativa' })
    : createEl('span', { className: 'badge badge-neutral', text: 'Modo Econômico' });

  const children = [
    createEl('div', { className: 'card-header' }, [
      createEl('div', { className: 'card-title-wrap' }, [
        createEl('span', { className: 'card-icon' }, [createSvgIcon('cpu')]),
        createEl('h3', { className: 'card-title', text: 'Inteligência Artificial' }),
      ]),
      badge,
    ]),
  ];

  if (alert && (alert.templateRate != null || alert.message)) {
    const pct = alert.templateRate != null ? `${Math.round(alert.templateRate * 100)}%` : '';
    children.push(
      createEl('div', { className: 'alert-banner alert-warn mb-sm' }, [
        createEl('span', {
          text: alert.message || `Taxa elevada de fallback para templates (${pct}). Verifique seu provedor LLM.`,
        }),
      ])
    );
  }

  const totalCalls = invent?.total ?? null;
  const templateCount = invent?.template ?? invent?.templates ?? 0;
  const zenPct = invent?.zenRate != null ? `${Math.round(invent.zenRate * 100)}%` : '—';
  const tmplPct = invent?.templateRate != null
    ? `${Math.round(invent.templateRate * 100)}%`
    : (totalCalls ? `${Math.round((templateCount / totalCalls) * 100)}%` : '—');

  children.push(
    createEl('div', { className: 'metric-grid' }, [
      metricBox('Provedor / Endpoint', zenEnabled ? (vals.zenBaseUrl || '—') : 'Desativado', vals.preset ? `Preset: ${vals.preset}` : ''),
      metricBox('Modelo Principal', zenEnabled ? (vals.zenModel || '—') : 'Templates locais', zenEnabled ? 'LLM ativo' : 'Zero custo de API'),
      metricBox(
        'Chamadas LLM (invent)',
        totalCalls != null ? String(totalCalls) : '—',
        invent ? `Zen ${invent.zen ?? 0} (${zenPct}) · Ollama ${invent.ollama ?? 0}` : 'Sem chamadas registradas'
      ),
      metricBox(
        'Fallback Template',
        invent ? `${templateCount} (${tmplPct})` : '—',
        alert ? 'Atenção à taxa de fallback' : 'Dentro do esperado'
      ),
    ])
  );

  const taskEntries = llm.byTask ? Object.entries(llm.byTask).slice(0, 4) : [];
  if (taskEntries.length > 0) {
    const list = createEl('div', { className: 'kv-list' });
    for (const [task, counts] of taskEntries) {
      const summary = Object.entries(counts || {}).map(([prov, n]) => `${prov}: ${n}`).join(' · ') || '—';
      list.appendChild(kvRow(`Tarefa: ${task}`, summary));
    }
    children.push(list);
  }

  return createEl('article', { className: 'card' }, children);
}

function buildEconomyWorldCard(st, snap, cfg, actions) {
  const world = snap?.world;
  const history = Array.isArray(snap?.history) ? snap.history : [];
  const econEntries = history.filter((h) => h && h.kind === 'economy-tick');
  const lastEcon = econEntries[0] || null;
  const econCount = snap?.counters?.byKind?.get?.('economy-tick') ?? snap?.counters?.byKind?.['economy-tick'] ?? (econEntries.length || null);
  const quiet = snap?.meta?.quietHours;
  const vals = cfg?.values || {};

  const children = [
    createEl('div', { className: 'card-header' }, [
      createEl('div', { className: 'card-title-wrap' }, [
        createEl('span', { className: 'card-icon' }, [createSvgIcon('globe')]),
        createEl('h3', { className: 'card-title', text: 'Economia & Mundo' }),
      ]),
      createEl('span', {
        className: `badge ${world?.enabled ? 'badge-ok' : 'badge-neutral'}`,
        text: world ? (world.enabled ? 'Mundo Ativo' : 'Mundo OFF') : (vals.worldAutonomous ? 'Configurado' : '—'),
      }),
    ]),
    createEl('div', { className: 'metric-grid' }, [
      metricBox(
        'Relógio do Mundo',
        world?.tickMs ? `A cada ${formatMs(world.tickMs)}` : '—',
        world?.lastTick
          ? `Último: ${world.lastTick.fired ?? 0} disparo(s) em ${formatMs(world.lastTick.tookMs)}`
          : (world ? 'Aguardando 1º tick' : 'Indisponível (bot parado)')
      ),
      metricBox(
        'Ticks de Economia',
        econCount != null ? String(econCount) : '—',
        lastEcon ? `Último às ${formatTimeShort(lastEcon.ts)}` : 'Sem ticks registrados'
      ),
    ]),
    createEl('div', { className: 'kv-list' }, [
      kvRow(
        'Horário de Silêncio',
        quiet ? (quiet.enabled ? `${quiet.windowLabel} (${quiet.active ? 'ativo agora' : 'fora da janela'})` : 'Desabilitado') : '—'
      ),
      kvRow(
        'Dashboard 3D de Jogos',
        st.dashboard?.started
          ? createEl('button', { type: 'button', className: 'btn btn-xs btn-secondary', text: 'Abrir Dashboard de Jogos' })
          : (st.dashboard?.enabled ? 'Aguardando inicialização' : 'Desativado')
      ),
    ]),
  ];

  const dashBtn = children[2].querySelector('button');
  if (dashBtn) {
    dashBtn.addEventListener('click', () => actions.openDashboard());
  }

  return createEl('article', { className: 'card' }, children);
}

function buildGroupsCard(snap, cfg) {
  const groups = Array.isArray(snap?.groups) ? snap.groups : [];
  const whitelistCount = snap?.config?.whitelistCount ?? cfg?.values?.groupWhitelistJids?.length ?? 0;

  const children = [
    createEl('div', { className: 'card-header' }, [
      createEl('div', { className: 'card-title-wrap' }, [
        createEl('span', { className: 'card-icon' }, [createSvgIcon('users')]),
        createEl('h3', { className: 'card-title', text: 'Grupos Ativos' }),
      ]),
      createEl('span', {
        className: `badge ${whitelistCount > 0 ? 'badge-ok' : 'badge-amber'}`,
        text: `${whitelistCount} na whitelist`,
      }),
    ]),
  ];

  if (groups.length === 0) {
    children.push(
      createEl('div', { className: 'empty-state' }, [
        createEl('p', {
          text: whitelistCount === 0
            ? 'Nenhum grupo selecionado na whitelist.'
            : 'Nenhum dado de grupo em memória ainda (inicie e conecte o bot para carregar).',
        }),
      ])
    );
  } else {
    const list = createEl('div', { className: 'group-mini-list' });
    for (const g of groups.slice(0, 5)) {
      const memberLabel = g.memberCount === null || g.memberCount === undefined
        ? '—'
        : `${g.memberCount} membros`;

      const topCmds = Array.isArray(g.topCommands) && g.topCommands.length > 0
        ? g.topCommands.slice(0, 3).map((c) => `${c.cmd || (c.command ? `/${c.command}` : '?')} (${c.count})`).join(' · ')
        : 'sem comandos ainda';

      list.appendChild(
        createEl('div', { className: 'group-mini-item' }, [
          createEl('div', { className: 'group-mini-top' }, [
            createEl('span', { text: g.name || g.jid || 'Grupo' }),
            createEl('span', { className: 'badge badge-neutral monospace', text: memberLabel }),
          ]),
          createEl('div', { className: 'group-mini-sub', text: `Top comandos: ${topCmds}` }),
        ])
      );
    }
    children.push(list);
  }

  return createEl('article', { className: 'card' }, children);
}

function buildRecentActivityCard(actions) {
  const recent = appState.auditEntries.slice(-5).map(getVisibleAuditEntry).filter(Boolean).reverse();

  const btnAll = createEl('button', { type: 'button', className: 'btn btn-xs btn-ghost', text: 'Ver toda atividade' });
  btnAll.addEventListener('click', () => actions.navigate('activity'));

  const children = [
    createEl('div', { className: 'card-header' }, [
      createEl('div', { className: 'card-title-wrap' }, [
        createEl('span', { className: 'card-icon' }, [createSvgIcon('terminal')]),
        createEl('h3', { className: 'card-title', text: 'Atividade Recente' }),
      ]),
      btnAll,
    ]),
  ];

  if (recent.length === 0) {
    children.push(
      createEl('div', { className: 'empty-state', text: 'Nenhum evento registrado ainda nesta sessão.' })
    );
  } else {
    const list = createEl('div', { className: 'kv-list' });
    for (const entry of recent) {
      const levelTone = entry.ok === false || entry.level === 'error' ? 'badge-error' : entry.level === 'warn' ? 'badge-amber' : entry.ok === true || entry.level === 'ok' ? 'badge-ok' : 'badge-neutral';
      const label = entry.summary || `${entry.kind || 'evento'}${entry.code ? ` · ${entry.code}` : ''}`;
      list.appendChild(
        createEl('div', { className: 'kv-row' }, [
          createEl('span', { className: 'kv-key' }, [
            createEl('span', { className: 'monospace', text: `${formatTimeShort(entry.ts)} ` }),
            createEl('span', { className: `badge ${levelTone}`, text: entry.category || 'system' }),
            createEl('span', { text: ` ${label}` }),
          ]),
          createEl('span', { className: 'kv-val monospace', text: entry.scope || '—' }),
        ])
      );
    }
    children.push(list);
  }

  return createEl('section', { className: 'card' }, children);
}

export function renderOverviewView(root, actions) {
  clearChildren(root);

  const st = appState.supervisorState || {};
  const snap = st.snapshot || null;
  const cfg = appState.configView;

  const container = createEl('div', { className: 'view-container' });

  const copyBtn = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Copiar resumo sanitizado' });
  copyBtn.addEventListener('click', () => actions.copySanitizedReport());

  container.appendChild(
    createEl('div', { className: 'view-header' }, [
      createEl('div', {}, [
        createEl('h1', { className: 'view-title', text: 'Painel ao Vivo' }),
        createEl('p', { className: 'view-subtitle', text: 'Telemetria em tempo real, pareamento WhatsApp e saúde operacional do Fun Bot.' }),
      ]),
      createEl('div', { className: 'view-header-actions' }, [copyBtn]),
    ])
  );

  container.appendChild(buildHeroSection(actions));

  if (st.waState === 'qr-required' && appState.qr?.available) {
    const qrCard = renderQrPairingCard(appState.qr);
    if (qrCard) container.appendChild(qrCard);
  }

  container.appendChild(
    createEl('div', { className: 'telemetry-grid' }, [
      buildHealthCard(st, snap),
      buildAiCard(snap, cfg),
      buildEconomyWorldCard(st, snap, cfg, actions),
      buildGroupsCard(snap, cfg),
    ])
  );

  container.appendChild(buildRecentActivityCard(actions));
  root.appendChild(container);
}
