import { appState, clearChildren, createEl, formatTimeShort } from '../state.js';

const CATEGORY_LABELS = {
  runtime: 'Runtime & Node.js',
  native: 'Módulos Nativos',
  whatsapp: 'WhatsApp & Sessão',
  media: 'Mídia & Stickers',
  config: 'Configuração',
  storage: 'Armazenamento & Dados',
  llm: 'Inteligência Artificial',
};

function formatCheckedTime(local) {
  const raw = local?.checkedAt ?? local?.generatedAt;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return formatTimeShort(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) {
      return formatTimeShort(parsed);
    }
    const asNum = Number(raw);
    if (Number.isFinite(asNum)) {
      return formatTimeShort(asNum);
    }
  }
  return formatTimeShort(Date.now());
}

function statusBadge(status) {
  switch (status) {
    case 'ok':
      return createEl('span', { className: 'badge badge-ok', text: 'OK' });
    case 'warn':
      return createEl('span', { className: 'badge badge-amber', text: 'Aviso' });
    case 'fail':
      return createEl('span', { className: 'badge badge-error', text: 'Falha' });
    default:
      return createEl('span', { className: 'badge badge-neutral', text: 'Não verificado' });
  }
}

function buildLlmLiveCard() {
  const llm = appState.diagnosticsLlm;
  const children = [
    createEl('div', { className: 'card-header' }, [
      createEl('div', { className: 'card-title-wrap' }, [
        createEl('h3', { className: 'card-title', text: 'Teste de Conexão com IA (Sob Demanda)' }),
      ]),
      appState.diagnosticsLoadingLlm
        ? createEl('span', { className: 'badge badge-info', text: 'Testando…' })
        : llm
          ? statusBadge(llm.status)
          : createEl('span', { className: 'badge badge-neutral', text: 'Não verificado' }),
    ]),
  ];

  if (!llm) {
    children.push(
      createEl('p', {
        className: 'diag-item-summary',
        text: 'O diagnóstico inicial é 100% local e não faz chamadas de rede. Clique em "Testar conexão com IA" acima quando quiser validar o endpoint LLM.',
      })
    );
  } else {
    children.push(
      createEl('p', { className: 'diag-item-summary', text: llm.summary || 'Sem detalhes.' }),
      createEl('p', {
        className: 'diag-item-meta monospace',
        text: `Provedor: ${llm.provider || '—'} · Modelo: ${llm.model || '—'} · Latência: ${llm.latencyMs ?? 0} ms · Classe: ${llm.statusClass || '—'}`,
      })
    );
  }

  return createEl('section', { className: 'card' }, children);
}

export function renderDiagnosticsView(root, actions) {
  clearChildren(root);

  const local = appState.diagnosticsLocal;
  const container = createEl('div', { className: 'view-container' });

  const testAiBtn = createEl('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: appState.diagnosticsLoadingLlm ? 'Testando IA…' : 'Testar conexão com IA',
    attrs: appState.diagnosticsLoadingLlm ? { disabled: 'disabled' } : {},
  });
  testAiBtn.addEventListener('click', () => actions.runLlmDiagnostics());

  const rerunBtn = createEl('button', {
    type: 'button',
    className: 'btn btn-primary btn-sm',
    text: appState.diagnosticsLoadingLocal ? 'Verificando…' : 'Reexecutar verificações',
    attrs: appState.diagnosticsLoadingLocal ? { disabled: 'disabled' } : {},
  });
  rerunBtn.addEventListener('click', () => actions.runLocalDiagnostics(true));

  const copyBtn = createEl('button', {
    type: 'button',
    className: 'btn btn-ghost btn-sm',
    text: 'Copiar relatório sanitizado',
  });
  copyBtn.addEventListener('click', () => actions.copySanitizedReport());

  container.appendChild(
    createEl('div', { className: 'view-header' }, [
      createEl('div', {}, [
        createEl('h1', { className: 'view-title', text: 'Diagnóstico do Sistema (Doctor)' }),
        createEl('p', { className: 'view-subtitle', text: 'Verificações locais de runtime, módulos nativos, armazenamento, configuração e sessão WhatsApp.' }),
      ]),
      createEl('div', { className: 'view-header-actions' }, [testAiBtn, rerunBtn, copyBtn]),
    ])
  );

  if (appState.diagnosticsLoadingLocal && !local) {
    container.appendChild(
      createEl('section', { className: 'card' }, [
        createEl('div', { className: 'empty-state', text: 'Executando verificações locais pelo Node do sistema…' }),
      ])
    );
    root.appendChild(container);
    return;
  }

  if (!local || local.error || (local.ok === false && !Array.isArray(local.items))) {
    container.appendChild(
      createEl('div', { className: 'alert-banner alert-error' }, [
        createEl('span', { text: local?.error || local?.message || local?.summary || 'Não foi possível carregar o diagnóstico local.' }),
      ])
    );
    container.appendChild(buildLlmLiveCard());
    root.appendChild(container);
    return;
  }

  const sum = local.summary || {};
  const summaryTone = (sum.fail || 0) > 0 ? 'alert-error' : (sum.warn || 0) > 0 ? 'alert-warn' : 'alert-ok';
  const checkedTimeLabel = formatCheckedTime(local);
  container.appendChild(
    createEl('div', { className: `alert-banner ${summaryTone}` }, [
      createEl('span', {
        text: `Resumo: ${sum.ok ?? 0} OK · ${sum.warn ?? 0} Aviso(s) · ${sum.fail ?? 0} Falha(s) · Verificado às ${checkedTimeLabel} (${local.nodeVersion || 'Node'} · ${local.platform || ''}/${local.arch || ''})`,
      }),
    ])
  );

  container.appendChild(buildLlmLiveCard());

  const items = Array.isArray(local.items) ? local.items : [];
  const byCategory = new Map();
  for (const item of items) {
    const cat = item.category || 'system';
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat).push(item);
  }

  const catGrid = createEl('div', { className: 'diag-category-grid' });
  for (const [cat, catItems] of byCategory.entries()) {
    const hasFail = catItems.some((i) => i.status === 'fail');
    const hasWarn = catItems.some((i) => i.status === 'warn');
    const cardBadge = hasFail ? statusBadge('fail') : hasWarn ? statusBadge('warn') : statusBadge('ok');

    const itemNodes = catItems.map((item) => {
      const showNext = item.nextStep && item.nextStep !== 'Nenhuma ação necessária.';
      return createEl('div', { className: 'diag-item' }, [
        createEl('div', { className: 'diag-item-top' }, [
          createEl('span', { className: 'diag-item-title', text: item.title || item.id }),
          statusBadge(item.status),
        ]),
        createEl('p', { className: 'diag-item-summary', text: item.summary || '—' }),
        item.impact && item.impact !== 'Nenhum impacto.'
          ? createEl('p', { className: 'diag-item-meta', text: `Impacto: ${item.impact}` })
          : null,
        showNext
          ? createEl('p', { className: 'diag-item-meta', text: `Próximo passo: ${item.nextStep}` })
          : null,
      ]);
    });

    catGrid.appendChild(
      createEl('section', { className: 'card' }, [
        createEl('div', { className: 'card-header' }, [
          createEl('h3', { className: 'card-title', text: CATEGORY_LABELS[cat] || cat }),
          cardBadge,
        ]),
        createEl('div', { className: 'kv-list' }, itemNodes),
      ])
    );
  }

  container.appendChild(catGrid);
  root.appendChild(container);
}
