import { appState, clearChildren, createEl, formatTimeShort, getVisibleAuditEntry } from '../state.js';

const AUDIT_CATEGORIES = [
  'connection', 'world', 'market', 'economy', 'chaos',
  'news', 'self-heal', 'memory', 'persona', 'challenge',
  'restock', 'birthday', 'llm', 'queue', 'system',
];

function entryId(entry, index) {
  return entry.id || `${entry.ts || 0}-${entry.category || ''}-${entry.kind || ''}-${index}`;
}

function getSourceEntries() {
  return appState.activity.paused ? appState.activity.frozenEntries : appState.auditEntries;
}

function getActivityLevel(entry) {
  if (entry.level) return entry.level;
  if (entry.ok == null) return 'info';
  return entry.ok ? 'ok' : 'error';
}

export function getFilteredActivityEntries() {
  const source = getSourceEntries();
  const q = appState.activity.search.trim().toLowerCase();
  const level = appState.activity.level;
  const category = appState.activity.category;

  return source.map(getVisibleAuditEntry).filter((entry) => {
    if (!entry) return false;
    if (level !== 'all' && getActivityLevel(entry) !== level) return false;
    if (category !== 'all' && entry.category !== category) {
      return false;
    }
    if (q) {
      const extraObj = entry.meta !== undefined ? entry.meta : entry.detail;
      const hay = `${entry.kind || ''} ${entry.code || ''} ${entry.category || ''} ${entry.scope || ''} ${entry.summary || ''} ${extraObj ? JSON.stringify(extraObj) : ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function levelBadge(entry) {
  const lvl = getActivityLevel(entry);

  if (lvl === 'error') return createEl('span', { className: 'badge badge-error', text: 'ERRO' });
  if (lvl === 'warn') return createEl('span', { className: 'badge badge-amber', text: 'AVISO' });
  if (lvl === 'ok') return createEl('span', { className: 'badge badge-ok', text: 'OK' });
  return createEl('span', { className: 'badge badge-info', text: 'INFO' });
}

function formatEntrySummary(entry) {
  if (entry.summary) return entry.summary;
  const kind = entry.kind || 'evento';
  const codePart = entry.code ? ` [${entry.code}]` : '';
  const metaObj = entry.meta !== undefined ? entry.meta : entry.detail;
  if (metaObj && typeof metaObj === 'object') {
    const firstKeys = Object.entries(metaObj).slice(0, 3)
      .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : value}`)
      .join(' · ');
    return firstKeys ? `${kind}${codePart} (${firstKeys})` : `${kind}${codePart}`;
  }
  return `${kind}${codePart}`;
}

export function renderActivityView(root, actions) {
  clearChildren(root);

  const container = createEl('div', { className: 'view-container' });

  const copySummaryBtn = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Copiar resumo sanitizado' });
  copySummaryBtn.addEventListener('click', () => actions.copySanitizedReport());

  const copyFilteredBtn = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Copiar eventos filtrados (sanitizados)' });
  copyFilteredBtn.addEventListener('click', () => actions.copySanitizedAudit(getFilteredActivityEntries()));

  container.appendChild(
    createEl('div', { className: 'view-header' }, [
      createEl('div', {}, [
        createEl('h1', { className: 'view-title', text: 'Atividade ao Vivo' }),
        createEl('p', { className: 'view-subtitle', text: 'Stream cronológico do runtime com busca, filtros, pausa visual e inspeção sob demanda.' }),
      ]),
      createEl('div', { className: 'view-header-actions' }, [copySummaryBtn, copyFilteredBtn]),
    ])
  );

  // Banner de auditGap se eventos antigos foram descartados do buffer
  const gap = Number(appState.supervisorState?.auditGap ?? appState.auditTotalDropped);
  if (gap > 0) {
    container.appendChild(
      createEl('div', { className: 'alert-banner alert-warn' }, [
        createEl('span', {
          text: `${gap} evento(s) antigo(s) foram descartados do buffer circular em memória devido ao limite de histórico.`,
        }),
      ])
    );
  }

  // Toolbar
  const searchInput = createEl('input', {
    type: 'search',
    className: 'input input-search',
    attrs: {
      placeholder: 'Buscar por comando, evento, grupo ou detalhe…',
      'aria-label': 'Buscar eventos de atividade',
      value: appState.activity.search,
    },
  });
  searchInput.value = appState.activity.search;
  searchInput.addEventListener('input', (e) => {
    appState.activity.search = e.target.value;
    renderActivityListOnly(terminalListEl, floatingLatestBtn);
  });

  const levelSelect = createEl('select', {
    className: 'select',
    attrs: { 'aria-label': 'Filtrar por nível' },
  }, [
    createEl('option', { text: 'Nível: Todos', attrs: { value: 'all' } }),
    createEl('option', { text: 'OK', attrs: { value: 'ok' } }),
    createEl('option', { text: 'Info', attrs: { value: 'info' } }),
    createEl('option', { text: 'Aviso', attrs: { value: 'warn' } }),
    createEl('option', { text: 'Erro', attrs: { value: 'error' } }),
  ]);
  levelSelect.value = appState.activity.level;
  levelSelect.addEventListener('change', (e) => {
    appState.activity.level = e.target.value;
    renderActivityListOnly(terminalListEl, floatingLatestBtn);
  });

  const catSelect = createEl('select', {
    className: 'select',
    attrs: { 'aria-label': 'Filtrar por categoria' },
  }, [
    createEl('option', { text: 'Categoria: Todas', attrs: { value: 'all' } }),
    ...AUDIT_CATEGORIES.map((c) => createEl('option', { text: c, attrs: { value: c } })),
  ]);
  catSelect.value = appState.activity.category;
  catSelect.addEventListener('change', (e) => {
    appState.activity.category = e.target.value;
    renderActivityListOnly(terminalListEl, floatingLatestBtn);
  });

  const sanitizeBtn = createEl('button', {
    type: 'button',
    className: 'btn btn-secondary btn-sm',
    text: 'Sanitizar visualização',
    attrs: { 'aria-pressed': appState.activity.sanitize },
  });
  sanitizeBtn.addEventListener('click', () => {
    appState.activity.sanitize = !appState.activity.sanitize;
    sanitizeBtn.setAttribute('aria-pressed', String(appState.activity.sanitize));
    renderActivityListOnly(terminalListEl, floatingLatestBtn);
  });

  const pauseLabel = appState.activity.paused
    ? `Retomar visualização${appState.activity.pendingCount > 0 ? ` (+${appState.activity.pendingCount} novos)` : ''}`
    : 'Pausar visualização';
  const pauseBtn = createEl('button', {
    type: 'button',
    id: 'btn-activity-pause',
    className: `btn btn-sm ${appState.activity.paused ? 'btn-emerald' : 'btn-secondary'}`,
    text: pauseLabel,
  });
  pauseBtn.addEventListener('click', () => {
    if (appState.activity.paused) {
      appState.activity.paused = false;
      appState.activity.frozenEntries = [];
      appState.activity.pendingCount = 0;
      appState.activity.autoFollow = true;
    } else {
      appState.activity.paused = true;
      appState.activity.frozenEntries = appState.auditEntries.slice();
      appState.activity.pendingCount = 0;
    }
    renderActivityView(root, actions);
  });

  const clearBtn = createEl('button', { type: 'button', className: 'btn btn-sm btn-ghost', text: 'Limpar lista local' });
  clearBtn.addEventListener('click', () => {
    appState.auditEntries = [];
    appState.activity.frozenEntries = [];
    appState.activity.pendingCount = 0;
    appState.activity.expandedIds.clear();
    renderActivityView(root, actions);
    actions.updateNavBadge();
  });

  container.appendChild(
    createEl('div', { className: 'activity-toolbar' }, [
      searchInput,
      levelSelect,
      catSelect,
      sanitizeBtn,
      pauseBtn,
      clearBtn,
    ])
  );

  // Terminal list shell
  const terminalListEl = createEl('div', {
    id: 'activity-terminal-list',
    className: 'terminal-list',
    attrs: { role: 'log', 'aria-label': 'Lista de eventos de atividade' },
  });

  const floatingLatestBtn = createEl('button', {
    type: 'button',
    id: 'btn-back-to-latest',
    className: `btn btn-primary btn-sm floating-latest-btn ${appState.activity.autoFollow ? 'hidden' : ''}`.trim(),
    text: 'Voltar ao mais recente ↓',
  });
  floatingLatestBtn.addEventListener('click', () => {
    appState.activity.autoFollow = true;
    floatingLatestBtn.classList.add('hidden');
    terminalListEl.scrollTop = terminalListEl.scrollHeight;
  });

  terminalListEl.addEventListener('scroll', () => {
    const distanceFromBottom = terminalListEl.scrollHeight - terminalListEl.scrollTop - terminalListEl.clientHeight;
    const isNearBottom = distanceFromBottom <= 28;
    appState.activity.autoFollow = isNearBottom;
    if (isNearBottom) {
      floatingLatestBtn.classList.add('hidden');
    } else {
      floatingLatestBtn.classList.remove('hidden');
    }
  });

  const terminalShell = createEl('div', { className: 'terminal-shell' }, [
    terminalListEl,
    floatingLatestBtn,
  ]);

  container.appendChild(terminalShell);

  container.appendChild(
    createEl('p', {
      className: 'sanitization-caption',
      text: 'Escopo sanitizado na cópia: exclui QR codes, chaves de API, tokens Bearer/JWT, JIDs pessoais, telefones, caminhos com nome de usuário e conteúdo de conversas.',
    })
  );

  root.appendChild(container);
  renderActivityListOnly(terminalListEl, floatingLatestBtn);
}

export function renderActivityListOnly(listEl = document.getElementById('activity-terminal-list'), latestBtn = document.getElementById('btn-back-to-latest')) {
  if (!listEl) return;
  const prevScrollTop = listEl.scrollTop;
  clearChildren(listEl);

  const filtered = getFilteredActivityEntries();
  if (filtered.length === 0) {
    listEl.appendChild(
      createEl('div', {
        className: 'empty-state',
        text: getSourceEntries().length === 0
          ? 'Nenhum evento capturado ainda. Inicie o bot ou dispare um cenário demo.'
          : 'Nenhum evento corresponde aos filtros selecionados.',
      })
    );
    return;
  }

  const frag = document.createDocumentFragment();
  filtered.forEach((entry, idx) => {
    const id = entryId(entry, idx);
    const expanded = appState.activity.expandedIds.has(id);

    const rowMain = createEl('button', {
      type: 'button',
      className: 'audit-row-main',
      attrs: { 'aria-expanded': expanded ? 'true' : 'false' },
    }, [
      createEl('span', { className: 'audit-time', text: formatTimeShort(entry.ts) }),
      levelBadge(entry),
      createEl('span', { className: 'audit-cat', text: `[${entry.category || 'system'}]` }),
      createEl('span', { className: 'audit-scope', text: entry.scope || '—', title: entry.scope }),
      createEl('span', { className: 'audit-summary', text: formatEntrySummary(entry) }),
      createEl('span', { className: 'audit-expand-hint', text: expanded ? 'Ocultar' : 'Detalhes' }),
    ]);

    const row = createEl('div', { className: 'audit-row' }, [rowMain]);

    if (expanded) {
      let formattedDetail = 'Sem detalhes adicionais.';
      const rawMeta = entry.meta !== undefined ? entry.meta : entry.detail;
      const drawerPayload = {
        ...(entry.scope ? { scope: entry.scope } : {}),
        ...(entry.code ? { code: entry.code } : {}),
        ...(rawMeta != null ? { meta: rawMeta } : {}),
      };
      if (Object.keys(drawerPayload).length > 0) {
        try {
          formattedDetail = JSON.stringify(drawerPayload, null, 2);
        } catch {
          formattedDetail = String(drawerPayload);
        }
      }
      row.appendChild(
        createEl('div', { className: 'audit-detail-drawer' }, [
          createEl('pre', { className: 'audit-detail-pre', text: formattedDetail }),
        ])
      );
    }

    rowMain.addEventListener('click', () => {
      if (appState.activity.expandedIds.has(id)) {
        appState.activity.expandedIds.delete(id);
      } else {
        appState.activity.expandedIds.add(id);
      }
      renderActivityListOnly(listEl, latestBtn);
    });

    frag.appendChild(row);
  });

  listEl.appendChild(frag);

  if (appState.activity.autoFollow && !appState.activity.paused) {
    listEl.scrollTop = listEl.scrollHeight;
    if (latestBtn) latestBtn.classList.add('hidden');
  } else {
    listEl.scrollTop = prevScrollTop;
  }
}
