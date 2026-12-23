import { appState, clearChildren, createEl, formatTimeShort } from '../state.js';
import { showConfirmModal } from './modal.js';
import { renderQrPairingCard } from './qrCard.js';

function isValidGroupJid(jid) {
  return typeof jid === 'string' && /^[^\s@]+@g\.us$/i.test(jid.trim());
}

function resolveEffectiveMode() {
  if (appState.configUi.mode !== 'auto') return appState.configUi.mode;
  const cfg = appState.configView;
  if (!cfg) return 'settings';
  const hasConfigFile = Boolean(cfg.onboarding?.hasConfigFile ?? cfg.exists);
  const onboardingNeeded = Boolean(cfg.onboarding?.needed);
  if (hasConfigFile && !onboardingNeeded) return 'settings';
  if (!cfg.exists || onboardingNeeded) return 'wizard';
  return 'settings';
}

function ensureDraftInitialized() {
  const vals = appState.configView?.values;
  if (!vals) return;
  if (!appState.configUi.draft) {
    appState.configUi.draft = structuredClone(vals);
  }
}

function setDraftField(field, value) {
  ensureDraftInitialized();
  if (!appState.configUi.draft) return;
  appState.configUi.draft[field] = value;
  const orig = appState.configView?.values?.[field];
  if (JSON.stringify(orig) === JSON.stringify(value)) {
    appState.configUi.dirtyFields.delete(field);
  } else {
    appState.configUi.dirtyFields.add(field);
  }
  delete appState.configUi.fieldErrors[field];
}

function buildToggleField(label, helpText, checked, onChange) {
  const checkbox = createEl('input', {
    type: 'checkbox',
    attrs: { 'aria-label': label },
  });
  checkbox.checked = Boolean(checked);
  checkbox.addEventListener('change', (e) => onChange(Boolean(e.target.checked)));

  return createEl('label', { className: 'toggle-row' }, [
    createEl('div', {}, [
      createEl('div', { className: 'form-label', text: label }),
      helpText ? createEl('div', { className: 'form-help', text: helpText }) : null,
    ]),
    checkbox,
  ]);
}

function buildInputField({ label, type = 'text', value, help = '', error = '', min, max, step, placeholder = '', onInput }) {
  const input = createEl('input', {
    type,
    className: 'input',
    attrs: {
      placeholder,
      min: min !== undefined ? String(min) : undefined,
      max: max !== undefined ? String(max) : undefined,
      step: step !== undefined ? String(step) : undefined,
    },
  });
  input.value = value ?? '';
  input.addEventListener('input', (e) => onInput(e.target.value));

  return createEl('div', { className: 'form-field' }, [
    createEl('label', { className: 'form-label', text: label }),
    input,
    help ? createEl('span', { className: 'form-help', text: help }) : null,
    error ? createEl('span', { className: 'form-error', text: error }) : null,
  ]);
}

function buildSecretsCard(actions) {
  const secrets = appState.configView?.secrets || {};
  const secretKeys = appState.presetsData?.secretKeys || Object.keys(secrets);

  const rows = secretKeys.map((envKey) => {
    const info = secrets[envKey] || { configured: false, source: 'none' };
    const input = createEl('input', {
      type: 'password',
      className: 'input',
      attrs: {
        placeholder: info.configured ? '•••••••••••• (informe para substituir)' : `Cole sua ${envKey} aqui`,
        autocomplete: 'new-password',
        'aria-label': `Chave ${envKey}`,
      },
    });

    const saveBtn = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Salvar no .env' });
    saveBtn.addEventListener('click', async () => {
      const val = input.value.trim();
      if (!val) {
        actions.showToast(`Informe um valor válido para ${envKey}.`, 'warn');
        return;
      }
      const res = await actions.saveSecret({ key: envKey, value: val });
      if (res?.ok) {
        input.value = '';
      }
    });

    const clearBtn = info.configured
      ? createEl('button', { type: 'button', className: 'btn btn-danger-ghost btn-sm', text: 'Remover' })
      : null;
    if (clearBtn) {
      clearBtn.addEventListener('click', async () => {
        await actions.saveSecret({ key: envKey, clear: true });
      });
    }

    const statusBadge = info.configured
      ? createEl('span', { className: 'badge badge-ok', text: `Configurada (${info.source === 'config' ? 'config' : '.env'})` })
      : createEl('span', { className: 'badge badge-neutral', text: 'Não configurada' });

    return createEl('div', { className: 'diag-item' }, [
      createEl('div', { className: 'diag-item-top' }, [
        createEl('span', { className: 'diag-item-title monospace', text: envKey }),
        statusBadge,
      ]),
      createEl('div', { className: 'view-header-actions' }, [input, saveBtn, clearBtn]),
    ]);
  });

  return createEl('section', { className: 'card' }, [
    createEl('div', { className: 'card-header' }, [
      createEl('h3', { className: 'card-title', text: 'Chaves de API (Somente-Escrita no .env)' }),
      createEl('span', { className: 'badge badge-indigo', text: 'Nunca exibidas na interface' }),
    ]),
    createEl('p', {
      className: 'view-subtitle mb-sm',
      text: 'Por segurança, valores salvos nunca retornam para a interface gráfica e nunca são gravados em config.user.json.',
    }),
    createEl('div', { className: 'kv-list' }, rows),
  ]);
}

function buildGroupSelectorSection(root, actions, { wizardMode = false } = {}) {
  ensureDraftInitialized();
  const draft = appState.configUi.draft || {};
  const selectedJids = Array.isArray(draft.groupWhitelistJids) ? draft.groupWhitelistJids : [];
  const selectedSet = new Set(selectedJids);
  const st = appState.supervisorState || {};
  const isOnline = st.waState === 'online';

  const children = [
    createEl('div', { className: 'card-header' }, [
      createEl('div', {}, [
        createEl('h3', { className: 'card-title', text: 'Grupos Permitidos (Whitelist)' }),
        createEl('p', {
          className: 'view-subtitle',
          text: `${selectedJids.length} grupo(s) selecionado(s). Com whitelist ativa, o bot só responde nos grupos autorizados.`,
        }),
      ]),
      createEl('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        text: appState.configUi.groupsLoadState === 'loading' ? 'Buscando grupos…' : 'Buscar grupos do WhatsApp',
        attrs: (!isOnline || appState.configUi.groupsLoadState === 'loading') ? { disabled: 'disabled' } : {},
      }),
    ]),
  ];

  const fetchBtn = children[0].querySelector('button');
  fetchBtn.addEventListener('click', () => actions.loadWhatsappGroups());

  if (!isOnline) {
    children.push(
      createEl('div', { className: 'alert-banner alert-info mb-sm' }, [
        createEl('span', {
          text: 'Conecte o WhatsApp primeiro para listar os grupos automaticamente. Você também pode adicionar JIDs *@g.us manualmente abaixo.',
        }),
      ])
    );
  }

  if (appState.configUi.groupsLoadState === 'error') {
    children.push(
      createEl('div', { className: 'alert-banner alert-error mb-sm' }, [
        createEl('span', { text: `Erro ao buscar grupos: ${appState.configUi.groupsError || 'falha desconhecida'}` }),
        createEl('button', { type: 'button', className: 'btn btn-xs btn-secondary', text: 'Tentar novamente' }),
      ])
    );
    children[children.length - 1].querySelector('button').addEventListener('click', () => actions.loadWhatsappGroups());
  } else if (appState.configUi.groupsLoadState === 'empty') {
    children.push(
      createEl('div', { className: 'alert-banner alert-warn mb-sm' }, [
        createEl('span', { text: 'Nenhum grupo retornado pela conta conectada (lista vazia).' }),
      ])
    );
  }

  // Busca por nome
  const searchInput = createEl('input', {
    type: 'search',
    className: 'input mb-xs',
    attrs: {
      placeholder: 'Filtrar grupos por nome ou JID…',
      'aria-label': 'Filtrar grupos',
    },
  });
  searchInput.value = appState.configUi.groupSearch;
  searchInput.addEventListener('input', (e) => {
    appState.configUi.groupSearch = e.target.value;
    renderConfigView(root, actions);
  });
  children.push(searchInput);

  // Lista combinada (grupos buscados + JIDs já na whitelist)
  const knownMap = new Map();
  for (const g of appState.configUi.groupsList) {
    if (g?.jid) knownMap.set(g.jid, g);
  }
  for (const jid of selectedJids) {
    if (!knownMap.has(jid)) {
      knownMap.set(jid, { jid, name: null, memberCount: null });
    }
  }

  const filterText = appState.configUi.groupSearch.trim().toLowerCase();
  const visibleGroups = Array.from(knownMap.values()).filter((g) => {
    if (!filterText) return true;
    return `${g.name || ''} ${g.jid || ''}`.toLowerCase().includes(filterText);
  });

  if (visibleGroups.length > 0) {
    const listEl = createEl('div', { className: 'group-select-list' });
    for (const g of visibleGroups) {
      const cb = createEl('input', { type: 'checkbox' });
      cb.checked = selectedSet.has(g.jid);
      cb.addEventListener('change', (e) => {
        const next = new Set(Array.isArray(draft.groupWhitelistJids) ? draft.groupWhitelistJids : []);
        if (e.target.checked) next.add(g.jid);
        else next.delete(g.jid);
        setDraftField('groupWhitelistJids', Array.from(next));
        renderConfigView(root, actions);
      });

      const countTxt = g.memberCount === null || g.memberCount === undefined ? '—' : `${g.memberCount} membros`;
      listEl.appendChild(
        createEl('label', { className: 'group-check-item' }, [
          createEl('div', { className: 'group-check-left' }, [
            cb,
            createEl('div', {}, [
              createEl('div', { className: 'form-label', text: g.name || 'Grupo adicionado manualmente' }),
              createEl('div', { className: 'form-help monospace', text: g.jid }),
            ]),
          ]),
          createEl('span', { className: 'badge badge-neutral monospace', text: countTxt }),
        ])
      );
    }
    children.push(listEl);
  }

  // Entrada manual de JID *@g.us
  const manualInput = createEl('input', {
    type: 'text',
    className: 'input flex-1',
    attrs: {
      placeholder: 'Adicionar manualmente: 120363000000000000@g.us',
      'aria-label': 'Adicionar JID de grupo manualmente',
    },
  });
  const manualAddBtn = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Adicionar JID' });
  manualAddBtn.addEventListener('click', () => {
    const val = manualInput.value.trim();
    if (!isValidGroupJid(val)) {
      actions.showToast('Informe um JID válido terminando com @g.us.', 'warn');
      return;
    }
    const next = Array.from(new Set([...(draft.groupWhitelistJids || []), val]));
    setDraftField('groupWhitelistJids', next);
    manualInput.value = '';
    renderConfigView(root, actions);
  });

  children.push(
    createEl('div', { className: 'view-header-actions mt-sm' }, [
      manualInput,
      manualAddBtn,
    ])
  );

  if (wizardMode) {
    const skipNotice = createEl('div', { className: 'alert-banner alert-warn mt-md' }, [
      createEl('span', {
        text: 'Se continuar sem selecionar grupos agora, o bot não responderá em nenhum grupo enquanto a whitelist obrigatória estiver ativa.',
      }),
    ]);
    children.push(skipNotice);
  }

  return createEl('section', { className: 'card' }, children);
}

function buildWizardView(root, actions) {
  const step = appState.configUi.wizardStep;
  const wiz = appState.configUi.wizardSelection;
  const presets = appState.presetsData?.presets || [];
  const providers = appState.presetsData?.providers || [];
  const st = appState.supervisorState || {};

  const steps = [
    { id: 1, title: '1. Ambiente' },
    { id: 2, title: '2. Personalidade & IA' },
    { id: 3, title: '3. Parear WhatsApp' },
    { id: 4, title: '4. Escolher Grupos' },
  ];

  const stepper = createEl('div', { className: 'stepper', attrs: { role: 'tablist', 'aria-label': 'Etapas de configuração inicial' } },
    steps.map((s) => {
      const btn = createEl('button', {
        type: 'button',
        className: `step-pill ${s.id === step ? 'active' : s.id < step ? 'done' : ''}`.trim(),
      }, [
        createEl('span', { className: 'step-num', text: String(s.id) }),
        createEl('span', { text: s.title.replace(/^\d+\.\s*/, '') }),
      ]);
      btn.addEventListener('click', () => {
        appState.configUi.wizardStep = s.id;
        renderConfigView(root, actions);
      });
      return btn;
    })
  );

  let stepCard;

  if (step === 1) {
    const local = appState.diagnosticsLocal;
    const items = local?.items || [];
    const summaryRow = local
      ? `Resultado local: ${local.summary?.ok ?? 0} OK, ${local.summary?.warn ?? 0} aviso(s), ${local.summary?.fail ?? 0} falha(s).`
      : 'Verificando ambiente local…';

    const revalidateBtn = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Revalidar ambiente' });
    revalidateBtn.addEventListener('click', () => actions.runLocalDiagnostics(true));

    const nextBtn = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Avançar para Personalidade & IA →' });
    nextBtn.addEventListener('click', () => {
      appState.configUi.wizardStep = 2;
      renderConfigView(root, actions);
    });

    stepCard = createEl('section', { className: 'card' }, [
      createEl('div', { className: 'card-header' }, [
        createEl('div', {}, [
          createEl('h2', { className: 'card-title', text: 'Passo 1 — Verificação do Ambiente Local' }),
          createEl('p', { className: 'view-subtitle', text: summaryRow }),
        ]),
        revalidateBtn,
      ]),
      createEl('div', { className: 'kv-list' },
        items.slice(0, 6).map((it) =>
          createEl('div', { className: 'kv-row' }, [
            createEl('span', { className: 'kv-key', text: it.title }),
            createEl('span', {
              className: `badge ${it.status === 'ok' ? 'badge-ok' : it.status === 'warn' ? 'badge-amber' : 'badge-error'}`,
              text: it.status === 'ok' ? 'OK' : it.status === 'warn' ? 'Aviso' : 'Falha',
            }),
          ])
        )
      ),
      createEl('div', { className: 'view-header-actions mt-lg justify-end' }, [nextBtn]),
    ]);
  } else if (step === 2) {
    const presetGrid = createEl('div', { className: 'preset-grid' },
      presets.map((p) => {
        const card = createEl('button', {
          type: 'button',
          className: `preset-card ${wiz.presetId === p.id ? 'selected' : ''}`.trim(),
        }, [
          createEl('div', { className: 'preset-top' }, [
            createEl('span', { className: 'preset-name', text: p.shortName || p.name }),
            createEl('span', { className: 'badge badge-indigo', text: p.badge || 'Preset' }),
          ]),
          createEl('p', { className: 'preset-desc', text: p.description }),
          createEl('ul', { className: 'preset-highlights' },
            (p.highlights || []).slice(0, 3).map((h) => createEl('li', { text: h }))
          ),
        ]);
        card.addEventListener('click', () => {
          wiz.presetId = p.id;
          if (p.id === 'offline_essential') wiz.aiMode = 'economic';
          else if (p.id === 'full_ai_living_member' && wiz.aiMode === 'economic') wiz.aiMode = 'local';
          renderConfigView(root, actions);
        });
        return card;
      })
    );

    const prefixField = buildInputField({
      label: 'Prefixo dos comandos',
      value: wiz.prefix,
      help: 'Ex.: / ou ! (até 3 caracteres)',
      onInput: (val) => { wiz.prefix = val; },
    });

    const aiModeSelect = createEl('select', { className: 'select', attrs: { 'aria-label': 'Modo de Inteligência Artificial' } }, [
      createEl('option', { text: 'Modo Econômico (Sem IA — 100% gratuito e offline)', attrs: { value: 'economic' } }),
      createEl('option', { text: 'Provedor Local (Ollama / LM Studio / Zen Proxy)', attrs: { value: 'local' } }),
      createEl('option', { text: 'Provedor em Nuvem com Chave API (OpenRouter / DeepSeek / OpenAI)', attrs: { value: 'cloud' } }),
    ]);
    aiModeSelect.value = wiz.aiMode;
    aiModeSelect.addEventListener('change', (e) => {
      wiz.aiMode = e.target.value;
      if (wiz.aiMode === 'local') {
        wiz.providerId = 'zen';
        wiz.zenBaseUrl = 'http://localhost:20128/v1';
        wiz.zenModel = 'bot-zap';
        wiz.zenSendSamplingParams = false;
      } else if (wiz.aiMode === 'cloud') {
        wiz.providerId = 'openrouter';
        wiz.zenBaseUrl = 'https://openrouter.ai/api/v1';
        wiz.zenModel = 'deepseek/deepseek-chat';
        wiz.zenSendSamplingParams = true;
      }
      renderConfigView(root, actions);
    });

    const aiExtraFields = [];
    if (wiz.aiMode !== 'economic') {
      const filteredProviders = providers.filter((pr) =>
        wiz.aiMode === 'local' ? ['zen', 'ollama', 'lmstudio', 'custom'].includes(pr.id) : ['openrouter', 'deepseek', 'openai', 'custom'].includes(pr.id)
      );
      const provSelect = createEl('select', { className: 'select', attrs: { 'aria-label': 'Provedor LLM' } },
        filteredProviders.map((pr) => createEl('option', { text: pr.name, attrs: { value: pr.id } }))
      );
      provSelect.value = filteredProviders.some((p) => p.id === wiz.providerId) ? wiz.providerId : filteredProviders[0]?.id;
      provSelect.addEventListener('change', (e) => {
        const chosen = providers.find((pr) => pr.id === e.target.value);
        if (chosen) {
          wiz.providerId = chosen.id;
          if (chosen.defaultBaseUrl) wiz.zenBaseUrl = chosen.defaultBaseUrl;
          if (chosen.defaultModel) wiz.zenModel = chosen.defaultModel;
          wiz.zenSendSamplingParams = Boolean(chosen.sendSamplingParams);
          renderConfigView(root, actions);
        }
      });

      const activeProv = providers.find((pr) => pr.id === provSelect.value) || providers[0];

      aiExtraFields.push(
        createEl('div', { className: 'form-field' }, [
          createEl('label', { className: 'form-label', text: 'Provedor LLM' }),
          provSelect,
        ]),
        buildInputField({
          label: 'URL Base da API',
          value: wiz.zenBaseUrl,
          onInput: (val) => { wiz.zenBaseUrl = val; },
        }),
        buildInputField({
          label: 'Modelo',
          value: wiz.zenModel,
          onInput: (val) => { wiz.zenModel = val; },
        })
      );

      if (wiz.aiMode === 'cloud' && activeProv?.envKey) {
        const secretAlready = appState.configView?.secrets?.[activeProv.envKey]?.configured;
        const apiKeyInput = createEl('input', {
          type: 'password',
          className: 'input',
          attrs: {
            placeholder: secretAlready ? 'Chave já configurada no .env (digite para atualizar)' : `Cole ${activeProv.envKey} (somente-escrita)`,
            autocomplete: 'new-password',
          },
        });
        apiKeyInput.value = wiz.apiKeyInput;
        apiKeyInput.addEventListener('input', (e) => { wiz.apiKeyInput = e.target.value; });

        aiExtraFields.push(
          createEl('div', { className: 'form-field' }, [
            createEl('label', { className: 'form-label', text: `Chave API (${activeProv.envKey})` }),
            apiKeyInput,
            createEl('span', { className: 'form-help', text: 'Gravada com segurança apenas no .env local.' }),
          ])
        );
      }
    }

    const revalidateBtn = createEl('button', { type: 'button', className: 'btn btn-ghost btn-sm', text: 'Revalidar ambiente' });
    revalidateBtn.addEventListener('click', () => actions.runLocalDiagnostics(true));

    const saveStep2Btn = createEl('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: appState.configUi.saveStatus === 'saving' ? 'Salvando…' : 'Salvar & Avançar →',
      attrs: appState.configUi.saveStatus === 'saving' ? { disabled: 'disabled' } : {},
    });
    saveStep2Btn.addEventListener('click', async () => {
      const ok = await actions.applyWizardStep2();
      if (ok) {
        appState.configUi.wizardStep = 3;
        renderConfigView(root, actions);
      }
    });

    stepCard = createEl('section', { className: 'card' }, [
      createEl('div', { className: 'card-header' }, [
        createEl('h2', { className: 'card-title', text: 'Passo 2 — Personalidade & Inteligência Artificial' }),
        revalidateBtn,
      ]),
      presetGrid,
      createEl('div', { className: 'form-grid mt-lg' }, [
        prefixField,
        createEl('div', { className: 'form-field' }, [
          createEl('label', { className: 'form-label', text: 'Modo de IA' }),
          aiModeSelect,
        ]),
        ...aiExtraFields,
      ]),
      createEl('div', { className: 'view-header-actions mt-lg justify-end' }, [saveStep2Btn]),
    ]);
  } else if (step === 3) {
    const isOnline = st.waState === 'online';
    const isQr = st.waState === 'qr-required' && appState.qr?.available;
    const isStarting = st.processState === 'starting' || st.waState === 'connecting';

    const content = [
      createEl('div', { className: 'card-header' }, [
        createEl('h2', { className: 'card-title', text: 'Passo 3 — Parear WhatsApp' }),
        createEl('span', {
          className: `badge ${isOnline ? 'badge-ok' : isQr ? 'badge-info' : 'badge-neutral'}`,
          text: isOnline ? 'Conectado' : isQr ? 'Aguardando QR' : isStarting ? 'Iniciando…' : 'Desconectado',
        }),
      ]),
    ];

    if (isOnline) {
      content.push(
        createEl('div', { className: 'alert-banner alert-ok' }, [
          createEl('span', { text: 'WhatsApp conectado com sucesso! Você já pode avançar para escolher os grupos.' }),
        ])
      );
    } else if (isQr) {
      const qrCard = renderQrPairingCard(appState.qr);
      if (qrCard) content.push(qrCard);
    } else {
      content.push(
        createEl('p', {
          className: 'view-subtitle',
          text: 'Inicie o Fun Bot para gerar o QR Code de pareamento aqui mesmo, sem abrir terminal ou navegador.',
        }),
        createEl('div', { className: 'view-header-actions mt-sm' }, [
          createEl('button', {
            type: 'button',
            className: 'btn btn-emerald btn-sm',
            text: isStarting ? 'Iniciando Bot…' : 'Iniciar Bot e Gerar QR',
            attrs: isStarting ? { disabled: 'disabled' } : {},
          }),
        ])
      );
      const startBtn = content[content.length - 1].querySelector('button');
      startBtn.addEventListener('click', () => actions.startBot());
    }

    const nextBtn = createEl('button', { type: 'button', className: 'btn btn-primary btn-sm', text: 'Avançar para Grupos →' });
    nextBtn.addEventListener('click', () => {
      appState.configUi.wizardStep = 4;
      renderConfigView(root, actions);
    });

    content.push(
      createEl('div', { className: 'view-header-actions mt-lg justify-end' }, [nextBtn])
    );

    stepCard = createEl('section', { className: 'card' }, content);
  } else {
    const groupCard = buildGroupSelectorSection(root, actions, { wizardMode: true });
    const skipBtn = createEl('button', { type: 'button', className: 'btn btn-ghost btn-sm', text: 'Continuar sem grupos' });
    skipBtn.addEventListener('click', async () => {
      const confirmed = await showConfirmModal({
        title: 'Continuar sem selecionar grupos?',
        description: 'Enquanto a whitelist obrigatória estiver ativa e vazia, o bot permanecerá conectado mas não responderá comandos em grupos até você autorizar ao menos um grupo.',
        confirmLabel: 'Continuar mesmo assim',
        cancelLabel: 'Voltar',
      });
      if (confirmed) {
        appState.configUi.mode = 'settings';
        actions.navigate('overview');
      }
    });

    const saveGroupsBtn = createEl('button', { type: 'button', className: 'btn btn-emerald btn-sm', text: 'Salvar grupos e concluir' });
    saveGroupsBtn.addEventListener('click', async () => {
      const ok = await actions.saveConfigDraft({ onlyFields: ['groupWhitelistJids'] });
      if (ok) {
        appState.configUi.mode = 'settings';
        actions.navigate('overview');
      }
    });

    stepCard = createEl('div', { className: 'view-container' }, [
      groupCard,
      createEl('div', { className: 'view-header-actions justify-end' }, [
        skipBtn,
        saveGroupsBtn,
      ]),
    ]);
  }

  return createEl('div', { className: 'view-container' }, [stepper, stepCard]);
}

function buildSettingsView(root, actions) {
  ensureDraftInitialized();
  const draft = appState.configUi.draft || {};
  const tab = appState.configUi.settingsTab;
  const errs = appState.configUi.fieldErrors || {};
  const providers = appState.presetsData?.providers || [];

  const tabs = [
    { id: 'general', label: 'Geral' },
    { id: 'ai', label: 'IA & Chaves' },
    { id: 'groups', label: 'Grupos' },
    { id: 'economy', label: 'Economia & Dashboard' },
  ];

  const tabBar = createEl('div', { className: 'tab-bar', attrs: { role: 'tablist' } },
    tabs.map((t) => {
      const btn = createEl('button', {
        type: 'button',
        className: `tab-btn ${t.id === tab ? 'active' : ''}`.trim(),
        text: t.label,
        attrs: { role: 'tab', 'aria-selected': t.id === tab ? 'true' : 'false' },
      });
      btn.addEventListener('click', () => {
        appState.configUi.settingsTab = t.id;
        renderConfigView(root, actions);
      });
      return btn;
    })
  );

  const nodes = [tabBar];

  if (appState.configUi.saveStatus === 'conflict') {
    const reloadBtn = createEl('button', { type: 'button', className: 'btn btn-xs btn-secondary', text: 'Recarregar' });
    reloadBtn.addEventListener('click', () => actions.reloadConfigFromDisk());
    nodes.push(
      createEl('div', { className: 'alert-banner alert-error' }, [
        createEl('span', { text: 'Conflito de versão (409): o arquivo de configuração foi alterado externamente. Recarregue antes de salvar.' }),
        reloadBtn,
      ])
    );
  } else if (appState.configUi.restartRequiredFields.length > 0) {
    nodes.push(
      createEl('div', { className: 'alert-banner alert-warn' }, [
        createEl('span', {
          text: `Reinício necessário para aplicar: ${appState.configUi.restartRequiredFields.join(', ')}.`,
        }),
      ])
    );
  }

  if (tab === 'general') {
    nodes.push(
      createEl('section', { className: 'card' }, [
        createEl('div', { className: 'card-header' }, [
          createEl('h3', { className: 'card-title', text: 'Comportamento Geral do Bot' }),
        ]),
        createEl('div', { className: 'form-grid' }, [
          buildInputField({
            label: 'Prefixo de comando',
            value: draft.prefix,
            error: errs.prefix,
            help: '1 a 3 caracteres (ex.: /)',
            onInput: (val) => setDraftField('prefix', val),
          }),
          buildInputField({
            label: 'Cooldown padrão (ms)',
            type: 'number',
            value: draft.cooldownMs,
            error: errs.cooldownMs,
            min: 0,
            max: 86400000,
            onInput: (val) => setDraftField('cooldownMs', Number(val)),
          }),
          buildInputField({
            label: 'Nível de log',
            value: draft.logLevel,
            error: errs.logLevel,
            help: 'info, warn, error ou debug',
            onInput: (val) => setDraftField('logLevel', val),
          }),
          buildInputField({
            label: 'Caminho do FFmpeg (opcional)',
            value: draft.stickerFfmpegPath || '',
            error: errs.stickerFfmpegPath,
            help: 'Exige reinício se alterado',
            onInput: (val) => setDraftField('stickerFfmpegPath', val),
          }),
        ]),
        createEl('div', { className: 'kv-list mt-md' }, [
          buildToggleField('Bot Fun habilitado', 'Ativa ou pausa o módulo Fun', draft.enabled, (v) => setDraftField('enabled', v)),
          buildToggleField('Mencionar usuários nas respostas', 'Marca o autor ao responder comandos', draft.mentionUsers, (v) => setDraftField('mentionUsers', v)),
          buildToggleField('Responder citando mensagem', 'Usa reply contextual no WhatsApp', draft.replyQuoted, (v) => setDraftField('replyQuoted', v)),
          buildToggleField('Permitir comandos em DM', 'Responde mensagens diretas de membros autorizados', draft.allowDm, (v) => setDraftField('allowDm', v)),
          buildToggleField('Anunciar subida de nível', 'Envia aviso no chat quando jogador sobe de nível', draft.announceLevelUp, (v) => setDraftField('announceLevelUp', v)),
        ]),
      ])
    );
  } else if (tab === 'ai') {
    const providerSelect = createEl('select', { className: 'select', attrs: { 'aria-label': 'Preencher provedor conhecido' } }, [
      createEl('option', { text: 'Selecionar provedor para preencher URL/modelo…', attrs: { value: '' } }),
      ...providers.map((p) => createEl('option', { text: p.name, attrs: { value: p.id } })),
    ]);
    providerSelect.addEventListener('change', (e) => {
      const p = providers.find((item) => item.id === e.target.value);
      if (p) {
        if (p.defaultBaseUrl) setDraftField('zenBaseUrl', p.defaultBaseUrl);
        if (p.defaultModel) setDraftField('zenModel', p.defaultModel);
        setDraftField('zenSendSamplingParams', Boolean(p.sendSamplingParams));
        renderConfigView(root, actions);
      }
    });

    nodes.push(
      createEl('section', { className: 'card' }, [
        createEl('div', { className: 'card-header' }, [
          createEl('h3', { className: 'card-title', text: 'Provedor & Modelo de IA' }),
        ]),
        createEl('div', { className: 'kv-list mb-md' }, [
          buildToggleField('Ativar IA Generativa (zenEnabled)', 'Desligue para operar em Modo Econômico sem chamadas externas', draft.zenEnabled, (v) => setDraftField('zenEnabled', v)),
          buildToggleField('Enviar parâmetros de sampling', 'Desative se usar proxies que rejeitam temperature/top_p', draft.zenSendSamplingParams, (v) => setDraftField('zenSendSamplingParams', v)),
          buildToggleField('Geração de imagens por IA', 'Habilita /gerar e /imaginar quando disponível', draft.imageGenEnabled, (v) => setDraftField('imageGenEnabled', v)),
        ]),
        createEl('div', { className: 'form-field mb-md' }, [
          createEl('label', { className: 'form-label', text: 'Preenchimento rápido por provedor' }),
          providerSelect,
        ]),
        createEl('div', { className: 'form-grid' }, [
          buildInputField({
            label: 'URL Base (zenBaseUrl)',
            value: draft.zenBaseUrl,
            error: errs.zenBaseUrl,
            onInput: (val) => setDraftField('zenBaseUrl', val),
          }),
          buildInputField({
            label: 'Modelo Principal (zenModel)',
            value: draft.zenModel,
            error: errs.zenModel,
            onInput: (val) => setDraftField('zenModel', val),
          }),
          buildInputField({
            label: 'Timeout LLM (ms)',
            type: 'number',
            value: draft.zenTimeoutMs,
            error: errs.zenTimeoutMs,
            min: 1000,
            max: 300000,
            onInput: (val) => setDraftField('zenTimeoutMs', Number(val)),
          }),
          buildInputField({
            label: 'Máximo de Tokens',
            type: 'number',
            value: draft.zenMaxTokens,
            error: errs.zenMaxTokens,
            min: 16,
            max: 32768,
            onInput: (val) => setDraftField('zenMaxTokens', Number(val)),
          }),
        ]),
      ]),
      buildSecretsCard(actions)
    );
  } else if (tab === 'groups') {
    nodes.push(
      createEl('section', { className: 'card' }, [
        buildToggleField(
          'Exigir Whitelist de Grupos (requireGroupWhitelist)',
          'Recomendado: o bot responde apenas nos grupos marcados abaixo',
          draft.requireGroupWhitelist,
          (v) => setDraftField('requireGroupWhitelist', v)
        ),
      ]),
      buildGroupSelectorSection(root, actions, { wizardMode: false })
    );
  } else {
    nodes.push(
      createEl('section', { className: 'card' }, [
        createEl('div', { className: 'card-header' }, [
          createEl('h3', { className: 'card-title', text: 'Economia, Mundo Autônomo & Dashboard 3D' }),
        ]),
        createEl('div', { className: 'kv-list mb-md' }, [
          buildToggleField('Mundo Autônomo (worldAutonomous)', 'Executa eventos periódicos de mercado, notícias e desafios', draft.worldAutonomous, (v) => setDraftField('worldAutonomous', v)),
          buildToggleField('Horário de Silêncio (worldQuietHoursEnabled)', 'Pausa disparos autônomos na madrugada', draft.worldQuietHoursEnabled, (v) => setDraftField('worldQuietHoursEnabled', v)),
          buildToggleField('Cartas Colecionáveis (cardsEnabled)', 'Habilita abertura de pacotes e trocas de cartas', draft.cardsEnabled, (v) => setDraftField('cardsEnabled', v)),
          buildToggleField('Dashboard Web 3D Local (dashboardEnabled)', 'Exige reinício do bot quando alterado', draft.dashboardEnabled, (v) => setDraftField('dashboardEnabled', v)),
        ]),
        createEl('div', { className: 'form-grid' }, [
          buildInputField({
            label: 'Host do Dashboard',
            value: draft.dashboardHost,
            error: errs.dashboardHost,
            help: 'Padrão seguro: 127.0.0.1 (exige reinício)',
            onInput: (val) => setDraftField('dashboardHost', val),
          }),
          buildInputField({
            label: 'Porta do Dashboard',
            type: 'number',
            value: draft.dashboardPort,
            error: errs.dashboardPort,
            min: 1024,
            max: 65535,
            help: 'Exige reinício se alterado',
            onInput: (val) => setDraftField('dashboardPort', Number(val)),
          }),
          buildInputField({
            label: 'Moedas Diárias (/daily)',
            type: 'number',
            value: draft.dailyCoins,
            error: errs.dailyCoins,
            min: 0,
            max: 1000000,
            onInput: (val) => setDraftField('dailyCoins', Number(val)),
          }),
          buildInputField({
            label: 'Prêmio Máximo de Jogos',
            type: 'number',
            value: draft.gameMaxPrize,
            error: errs.gameMaxPrize,
            min: 10,
            max: 1000000,
            onInput: (val) => setDraftField('gameMaxPrize', Number(val)),
          }),
        ]),
      ])
    );
  }

  return createEl('div', { className: 'view-container' }, nodes);
}

export function renderConfigView(root, actions) {
  clearChildren(root);

  const cfg = appState.configView;
  const mode = resolveEffectiveMode();
  const container = createEl('div', { className: 'view-container' });

  const headerActions = [];

  if (mode === 'settings') {
    const dirtyCount = appState.configUi.dirtyFields.size;
    if (dirtyCount > 0) {
      headerActions.push(createEl('span', { className: 'badge badge-amber', text: `Alterações não salvas (${dirtyCount})` }));
    } else if (appState.configUi.saveStatus === 'saved') {
      headerActions.push(createEl('span', { className: 'badge badge-ok', text: `Salvo às ${formatTimeShort(appState.configUi.savedAt)}` }));
    }

    const wizardBtn = createEl('button', { type: 'button', className: 'btn btn-ghost btn-sm', text: 'Assistente inicial' });
    wizardBtn.addEventListener('click', () => {
      appState.configUi.mode = 'wizard';
      appState.configUi.wizardStep = 1;
      renderConfigView(root, actions);
    });

    const discardBtn = createEl('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: 'Descartar',
      attrs: dirtyCount === 0 ? { disabled: 'disabled' } : {},
    });
    discardBtn.addEventListener('click', () => {
      appState.configUi.draft = structuredClone(appState.configView?.values || {});
      appState.configUi.dirtyFields.clear();
      appState.configUi.fieldErrors = {};
      renderConfigView(root, actions);
    });

    const saveBtn = createEl('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      text: appState.configUi.saveStatus === 'saving' ? 'Salvando…' : 'Salvar alterações',
      attrs: (dirtyCount === 0 || appState.configUi.saveStatus === 'saving') ? { disabled: 'disabled' } : {},
    });
    saveBtn.addEventListener('click', () => actions.saveConfigDraft());

    headerActions.push(wizardBtn, discardBtn, saveBtn);
  } else {
    const settingsBtn = createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm', text: 'Ir para Ajustes Completos' });
    settingsBtn.addEventListener('click', () => {
      appState.configUi.mode = 'settings';
      renderConfigView(root, actions);
    });
    headerActions.push(settingsBtn);
  }

  container.appendChild(
    createEl('div', { className: 'view-header' }, [
      createEl('div', {}, [
        createEl('h1', {
          className: 'view-title',
          text: mode === 'wizard' ? 'Assistente de Primeira Execução' : 'Ajustes de Configuração',
        }),
        createEl('p', {
          className: 'view-subtitle',
          text: cfg?.configPath ? `Arquivo: ${cfg.configPath}` : 'Gerencie personalidade, chaves, grupos e economia.',
        }),
      ]),
      createEl('div', { className: 'view-header-actions' }, headerActions),
    ])
  );

  if (cfg && cfg.ok === false && cfg.malformed) {
    container.appendChild(
      createEl('div', { className: 'alert-banner alert-error' }, [
        createEl('span', {
          text: `Não foi possível carregar config.user.json (${cfg.parseError}). Corrija o JSON manualmente antes de salvar alterações.`,
        }),
      ])
    );
    root.appendChild(container);
    return;
  }

  if (mode === 'wizard') {
    container.appendChild(buildWizardView(root, actions));
  } else {
    container.appendChild(buildSettingsView(root, actions));
  }

  root.appendChild(container);
}
