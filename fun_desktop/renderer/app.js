import { createSvgIcon } from './icons.js';
import {
  appState,
  createEl,
  formatTimeShort,
  getProcessStateMeta,
  getWaStateMeta,
} from './state.js';
import { showConfirmModal } from './components/modal.js';
import { renderOverviewView } from './components/overviewView.js';
import { renderActivityListOnly, renderActivityView } from './components/activityView.js';
import { renderConfigView } from './components/configView.js';
import { renderDiagnosticsView } from './components/diagnosticsView.js';

const api = window.funDesktop;

const dom = {
  demoTitleBadge: document.getElementById('demo-title-badge'),
  demoBanner: document.getElementById('demo-banner'),
  demoControls: document.getElementById('demo-controls'),
  pillBotState: document.getElementById('pill-bot-state'),
  pillWaState: document.getElementById('pill-wa-state'),
  lastUpdatedLabel: document.getElementById('last-updated-label'),
  btnPrimaryAction: document.getElementById('btn-primary-action'),
  btnStopBot: document.getElementById('btn-stop-bot'),
  navItems: Array.from(document.querySelectorAll('.nav-item[data-nav]')),
  navAuditBadge: document.getElementById('nav-audit-badge'),
  navConfigDot: document.getElementById('nav-config-dot'),
  sidebarOnboardingCard: document.getElementById('sidebar-onboarding-card'),
  sidebarOnboardingDesc: document.getElementById('sidebar-onboarding-desc'),
  btnSidebarWizard: document.getElementById('btn-sidebar-wizard'),
  sidebarPhaseVal: document.getElementById('sidebar-phase-val'),
  sidebarPidVal: document.getElementById('sidebar-pid-val'),
  btnSidebarDashboard: document.getElementById('btn-sidebar-dashboard'),
  mainContent: document.getElementById('main-content'),
  srAnnouncer: document.getElementById('sr-announcer'),
  toastContainer: document.getElementById('toast-container'),
};

let lastAnnouncedKey = '';
let lastUnconfirmedNoticeKey = '';
let renderQueued = false;

function sanitizeUiError(err, fallback = 'falha inesperada') {
  let text = String(err?.message || err?.reason || err || fallback).trim();
  if (!text) return fallback;
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]');
  text = text.replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,})\b/g, '[API-KEY-REDACTED]');
  text = text.replace(/([A-Za-z]:\\{1,2}Users\\{1,2})([^\\/\r\n"']+)/gi, '$1<usuario>');
  text = text.replace(/(\/(?:Users|home)\/)([^/\r\n"']+)/g, '$1<usuario>');
  return text;
}

function showToast(message, tone = 'ok') {
  const toast = createEl('div', {
    className: `toast toast-${tone}`,
    text: String(message || ''),
  });
  dom.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4200);
}

function announce(text) {
  if (!text || text === lastAnnouncedKey) return;
  lastAnnouncedKey = text;
  dom.srAnnouncer.textContent = text;
}

function injectSidebarIcons() {
  for (const el of document.querySelectorAll('.nav-icon[data-icon]')) {
    const iconName = el.getAttribute('data-icon');
    while (el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(createSvgIcon(iconName, 17));
  }
}

function updateNavBadge() {
  const count = appState.auditEntries.length;
  if (count > 0) {
    dom.navAuditBadge.textContent = count > 999 ? '999+' : String(count);
    dom.navAuditBadge.classList.remove('hidden');
  } else {
    dom.navAuditBadge.classList.add('hidden');
  }
}

function updateChrome() {
  const st = appState.supervisorState || {};
  const isStopUnconfirmed = st.processState === 'stop-unconfirmed';
  const procMeta = isStopUnconfirmed
    ? { label: 'Parada não confirmada', tone: 'status-error', badge: 'badge-error' }
    : getProcessStateMeta(st.processState);
  const waMeta = getWaStateMeta(st.waState);

  dom.pillBotState.textContent = procMeta.label;
  dom.pillBotState.className = `status-pill ${procMeta.tone}`;
  dom.pillBotState.title = isStopUnconfirmed && st.pid
    ? `Parada não confirmada — PID ${st.pid}`
    : '';

  dom.pillWaState.textContent = waMeta.label;
  dom.pillWaState.className = `status-pill ${waMeta.tone}`;

  dom.lastUpdatedLabel.textContent = st.lastUpdatedAt ? formatTimeShort(st.lastUpdatedAt) : '—';
  dom.sidebarPhaseVal.textContent = st.phase || 'idle';
  dom.sidebarPidVal.textContent = st.pid ? String(st.pid) : '—';

  const isRunning = st.processState === 'running';
  const isTransitioning = st.processState === 'starting' || st.processState === 'stopping';

  // Botão primário + botão parar na barra superior
  if (isTransitioning) {
    dom.btnPrimaryAction.disabled = true;
    dom.btnPrimaryAction.className = 'btn btn-secondary btn-sm';
    dom.btnPrimaryAction.textContent = st.processState === 'starting' ? 'Iniciando…' : 'Parando…';
    dom.btnStopBot.classList.add('hidden');
  } else if (isStopUnconfirmed) {
    dom.btnStopBot.classList.add('hidden');
    dom.btnPrimaryAction.disabled = false;
    dom.btnPrimaryAction.className = 'btn btn-danger btn-sm';
    dom.btnPrimaryAction.textContent = 'Tentar parar novamente';
  } else if (isRunning) {
    dom.btnStopBot.classList.remove('hidden');
    dom.btnStopBot.disabled = false;

    if (st.waState === 'reconnecting' || st.waState === 'offline') {
      dom.btnPrimaryAction.disabled = false;
      dom.btnPrimaryAction.className = 'btn btn-primary btn-sm';
      dom.btnPrimaryAction.textContent = 'Reconectar';
    } else if (st.waState === 'logged-out') {
      dom.btnPrimaryAction.disabled = false;
      dom.btnPrimaryAction.className = 'btn btn-primary btn-sm';
      dom.btnPrimaryAction.textContent = 'Reiniciar para QR';
    } else if (st.dashboard?.started) {
      dom.btnPrimaryAction.disabled = false;
      dom.btnPrimaryAction.className = 'btn btn-secondary btn-sm';
      dom.btnPrimaryAction.textContent = 'Dashboard 3D';
    } else {
      dom.btnPrimaryAction.disabled = false;
      dom.btnPrimaryAction.className = 'btn btn-emerald btn-sm';
      dom.btnPrimaryAction.textContent = st.waState === 'online' ? 'Bot Online' : 'Pareando…';
      if (st.waState === 'online' || st.waState === 'qr-required') {
        dom.btnPrimaryAction.disabled = true;
      }
    }
  } else {
    dom.btnStopBot.classList.add('hidden');
    dom.btnPrimaryAction.disabled = false;
    dom.btnPrimaryAction.className = 'btn btn-emerald btn-sm';
    dom.btnPrimaryAction.textContent = (st.processState === 'crashed' || st.processState === 'force-stopped' || st.processState === 'failed')
      ? 'Reiniciar Bot'
      : 'Iniciar Bot';
  }

  // Atalho do Dashboard na sidebar
  if (st.dashboard?.started) {
    dom.btnSidebarDashboard.classList.remove('hidden');
  } else {
    dom.btnSidebarDashboard.classList.add('hidden');
  }

  // Callout de Onboarding na sidebar
  const cfg = appState.configView;
  const hasConfigFile = Boolean(cfg?.onboarding?.hasConfigFile ?? cfg?.exists);
  const onboardingNeeded = Boolean(cfg?.onboarding?.needed) && !(hasConfigFile && cfg?.onboarding?.needed === false);
  if (onboardingNeeded) {
    dom.navConfigDot.classList.remove('hidden');
    dom.sidebarOnboardingCard.classList.remove('hidden');
    const missing = cfg.onboarding.missing || [];
    if (missing.includes('config_file')) {
      dom.sidebarOnboardingDesc.textContent = 'Falta salvar o perfil inicial e modo de IA.';
    } else if (missing.includes('group_whitelist')) {
      dom.sidebarOnboardingDesc.textContent = 'Falta escolher os grupos permitidos na whitelist.';
    } else if (missing.includes('whatsapp_auth')) {
      dom.sidebarOnboardingDesc.textContent = 'Falta parear sua conta WhatsApp por QR Code.';
    } else {
      dom.sidebarOnboardingDesc.textContent = 'Finalize a configuração inicial para conectar o bot aos seus grupos.';
    }
  } else {
    dom.navConfigDot.classList.add('hidden');
    dom.sidebarOnboardingCard.classList.add('hidden');
  }

  // Atualizar estado ativo da navegação
  for (const btn of dom.navItems) {
    const isActive = btn.dataset.nav === appState.activeView;
    btn.classList.toggle('active', isActive);
    if (isActive) {
      btn.setAttribute('aria-current', 'page');
    } else {
      btn.removeAttribute('aria-current');
    }
  }

  updateNavBadge();
  announce(`Bot: ${procMeta.label}${isStopUnconfirmed && st.pid ? ` (PID ${st.pid})` : ''}. WhatsApp: ${waMeta.label}.`);
}

function injectStopUnconfirmedBannerIfNeeded() {
  const existing = document.getElementById('stop-unconfirmed-banner');
  if (existing) existing.remove();

  const st = appState.supervisorState || {};
  if (st.processState !== 'stop-unconfirmed') return;

  const pidText = st.pid ? `PID ${st.pid}` : 'PID desconhecido';
  const retryBtn = createEl('button', {
    type: 'button',
    className: 'btn btn-xs btn-danger',
    text: 'Tentar parar novamente',
  });
  retryBtn.addEventListener('click', () => actions.stopBot());

  const banner = createEl('div', {
    id: 'stop-unconfirmed-banner',
    className: 'alert-banner alert-error',
    attrs: { role: 'alert' },
  }, [
    createEl('span', {
      text: `Parada não confirmada (${pidText}): não foi possível confirmar o encerramento do processo do bot. Verifique se ainda está ativo ou tente encerrar novamente.`,
    }),
    retryBtn,
  ]);

  const targetContainer = dom.mainContent.querySelector('.view-container') || dom.mainContent;
  targetContainer.prepend(banner);
}

function renderActiveView() {
  renderQueued = false;
  updateChrome();

  switch (appState.activeView) {
    case 'overview':
      renderOverviewView(dom.mainContent, actions);
      break;
    case 'activity':
      renderActivityView(dom.mainContent, actions);
      break;
    case 'config':
      renderConfigView(dom.mainContent, actions);
      break;
    case 'diagnostics':
      renderDiagnosticsView(dom.mainContent, actions);
      break;
    default:
      renderOverviewView(dom.mainContent, actions);
      break;
  }

  injectStopUnconfirmedBannerIfNeeded();
}

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderActiveView();
  });
}

async function refreshConfigView({ preserveDraft = false } = {}) {
  try {
    const view = await api.config.get();
    if (view && view.ok === false && !view.malformed) {
      showToast(`Erro ao carregar configuração: ${sanitizeUiError(view.message || view.reason)}`, 'error');
      return false;
    }
    appState.configView = view;
    if (!preserveDraft && view?.ok && view?.values) {
      appState.configUi.draft = structuredClone(view.values);
      appState.configUi.dirtyFields.clear();
      appState.configUi.fieldErrors = {};
    }
    if (view?.ok && view?.values) {
      const wiz = appState.configUi.wizardSelection;
      if (!preserveDraft) {
        wiz.presetId = view.values.preset || wiz.presetId;
        wiz.prefix = view.values.prefix || '/';
        wiz.dashboardEnabled = view.values.dashboardEnabled !== false;
        wiz.zenBaseUrl = view.values.zenBaseUrl || wiz.zenBaseUrl;
        wiz.zenModel = view.values.zenModel || wiz.zenModel;
        wiz.zenSendSamplingParams = Boolean(view.values.zenSendSamplingParams);
        if (view.values.zenEnabled === false) {
          wiz.aiMode = 'economic';
        } else if (String(view.values.zenBaseUrl || '').includes('localhost') || String(view.values.zenBaseUrl || '').includes('127.0.0.1')) {
          wiz.aiMode = 'local';
        } else {
          wiz.aiMode = 'cloud';
        }
      }
    }
    return Boolean(view?.ok);
  } catch (err) {
    showToast(`Erro ao carregar configuração: ${sanitizeUiError(err)}`, 'error');
    return false;
  }
}

async function refreshQrState() {
  try {
    appState.qr = await api.supervisor.getQr();
  } catch {
    appState.qr = { available: false, reason: 'error' };
  }
}

async function refreshAuditHistory() {
  try {
    const res = await api.supervisor.getAudit({ limit: 350 });
    if (Array.isArray(res?.entries)) {
      appState.auditEntries = res.entries;
      appState.auditTotalDropped = Number(res.totalDropped || 0);
    } else if (Array.isArray(res)) {
      appState.auditEntries = res;
    }
  } catch {
    // ignore
  }
}

const actions = {
  showToast,
  updateNavBadge,

  navigate(viewId) {
    if (!['overview', 'activity', 'config', 'diagnostics'].includes(viewId)) return;
    appState.activeView = viewId;
    renderActiveView();
    if (viewId === 'diagnostics' && !appState.diagnosticsLocal && !appState.diagnosticsLoadingLocal) {
      actions.runLocalDiagnostics(false);
    }
    if (viewId === 'config' && !appState.diagnosticsLocal && !appState.diagnosticsLoadingLocal) {
      actions.runLocalDiagnostics(false);
    }
  },

  openWizardAt(step = 1) {
    appState.configUi.mode = 'wizard';
    appState.configUi.wizardStep = step;
    actions.navigate('config');
  },

  async startBot() {
    try {
      const res = await api.supervisor.start();
      if (!res?.ok) {
        showToast(sanitizeUiError(res?.error?.message || res?.message || `Não foi possível iniciar (${res?.code || res?.reason || 'erro'}).`), 'error');
      } else {
        showToast('Iniciando Fun Bot…', 'ok');
      }
      appState.supervisorState = await api.supervisor.getState();
      await refreshQrState();
    } catch (err) {
      showToast(`Erro ao iniciar Fun Bot: ${sanitizeUiError(err)}`, 'error');
    } finally {
      scheduleRender();
    }
  },

  async stopBot() {
    try {
      const st = appState.supervisorState || {};
      if (st.processState === 'running' && st.waState === 'online') {
        const confirmed = await showConfirmModal({
          title: 'Parar o Fun Bot?',
          description: 'O bot será desconectado do WhatsApp com segurança e os bancos locais serão encerrados.',
          confirmLabel: 'Parar Bot',
          cancelLabel: 'Continuar rodando',
          confirmTone: 'btn-danger',
        });
        if (!confirmed) return;
      }

      const res = await api.supervisor.stop({ reason: 'user-stop' });
      if (res?.outcome === 'unconfirmed-exit') {
        const pidInfo = res?.pid ?? appState.supervisorState?.pid;
        showToast(
          `Parada não confirmada${pidInfo ? ` (PID ${pidInfo})` : ''}. O processo pode continuar em execução.`,
          'warn'
        );
      } else if (!res?.ok) {
        showToast(`Aviso ao parar: ${sanitizeUiError(res?.outcome || res?.reason || 'erro')}`, 'warn');
      } else {
        showToast('Fun Bot parado com segurança.', 'ok');
      }
      appState.supervisorState = await api.supervisor.getState();
      appState.qr = { available: false, reason: 'stopped' };
    } catch (err) {
      showToast(`Erro ao parar Fun Bot: ${sanitizeUiError(err)}`, 'error');
    } finally {
      scheduleRender();
    }
  },

  async reconnectBot() {
    try {
      const res = await api.supervisor.reconnect();
      if (!res?.ok) {
        showToast(`Não foi possível reconectar: ${sanitizeUiError(res?.reason || 'estado inválido')}`, 'warn');
      } else {
        showToast('Reconexão solicitada…', 'ok');
      }
      appState.supervisorState = await api.supervisor.getState();
    } catch (err) {
      showToast(`Erro ao reconectar: ${sanitizeUiError(err)}`, 'error');
    } finally {
      scheduleRender();
    }
  },

  async restartForQr() {
    try {
      const st = appState.supervisorState || {};
      if (st.processState === 'running' || st.processState === 'starting') {
        await api.supervisor.stop({ reason: 'restart-for-qr' });
      }
      await actions.startBot();
    } catch (err) {
      showToast(`Erro ao reiniciar para QR: ${sanitizeUiError(err)}`, 'error');
      scheduleRender();
    }
  },

  async openDashboard() {
    try {
      const res = await api.dashboard.open();
      if (!res?.ok) {
        showToast('Dashboard 3D ainda não está ativo.', 'warn');
      }
    } catch (err) {
      showToast(`Erro ao abrir Dashboard 3D: ${sanitizeUiError(err)}`, 'error');
    }
  },

  async runLocalDiagnostics(forceToast = false) {
    appState.diagnosticsLoadingLocal = true;
    if (appState.activeView === 'diagnostics' || appState.activeView === 'config') {
      scheduleRender();
    }
    try {
      const res = await api.diagnostics.runLocal();
      appState.diagnosticsLocal = res && typeof res === 'object'
        ? { ...res, checkedAt: res.checkedAt || res.generatedAt || Date.now() }
        : { ok: false, error: 'Resposta inválida do diagnóstico local.', checkedAt: Date.now() };
      if (forceToast) {
        const s = appState.diagnosticsLocal?.summary;
        showToast(
          s ? `Diagnóstico local concluído: ${s.ok} OK, ${s.warn} aviso(s), ${s.fail} falha(s).` : 'Diagnóstico local concluído.',
          (s?.fail || 0) > 0 ? 'error' : (s?.warn || 0) > 0 ? 'warn' : 'ok'
        );
      }
    } catch (err) {
      appState.diagnosticsLocal = { ok: false, error: sanitizeUiError(err), checkedAt: Date.now() };
    } finally {
      appState.diagnosticsLoadingLocal = false;
      scheduleRender();
    }
  },

  async runLlmDiagnostics() {
    appState.diagnosticsLoadingLlm = true;
    scheduleRender();
    try {
      appState.diagnosticsLlm = await api.diagnostics.runLlm();
      const status = appState.diagnosticsLlm?.status;
      showToast(
        appState.diagnosticsLlm?.summary || 'Teste de IA finalizado.',
        status === 'ok' ? 'ok' : status === 'fail' ? 'error' : 'warn'
      );
    } catch (err) {
      showToast(`Falha ao testar IA: ${err?.message || err}`, 'error');
    } finally {
      appState.diagnosticsLoadingLlm = false;
      scheduleRender();
    }
  },

  async loadWhatsappGroups() {
    appState.configUi.groupsLoadState = 'loading';
    appState.configUi.groupsError = '';
    scheduleRender();
    try {
      const res = await api.supervisor.listGroups();
      if (!res?.ok) {
        appState.configUi.groupsLoadState = 'error';
        appState.configUi.groupsError = res?.reason || 'Não foi possível listar grupos.';
      } else {
        const groups = Array.isArray(res.groups) ? res.groups : [];
        appState.configUi.groupsList = groups;
        appState.configUi.groupsLoadState = groups.length > 0 ? 'loaded' : 'empty';
      }
    } catch (err) {
      appState.configUi.groupsLoadState = 'error';
      appState.configUi.groupsError = err?.message || String(err);
    }
    scheduleRender();
  },

  async reloadConfigFromDisk() {
    appState.configUi.saveStatus = 'idle';
    appState.configUi.conflictRevision = null;
    appState.configUi.restartRequiredFields = [];
    try {
      const ok = await refreshConfigView({ preserveDraft: false });
      if (ok) {
        showToast('Configuração recarregada.', 'ok');
      }
    } catch (err) {
      appState.configUi.saveStatus = 'error';
      showToast(`Erro ao recarregar configuração: ${sanitizeUiError(err)}`, 'error');
    } finally {
      scheduleRender();
    }
  },

  async saveConfigDraft({ onlyFields = null } = {}) {
    const draft = appState.configUi.draft;
    if (!draft) return false;

    const patch = {};
    const fieldsToSave = Array.isArray(onlyFields)
      ? onlyFields
      : Array.from(appState.configUi.dirtyFields);

    if (fieldsToSave.length === 0) return true;

    for (const key of fieldsToSave) {
      patch[key] = draft[key];
    }

    appState.configUi.saveStatus = 'saving';
    appState.configUi.fieldErrors = {};
    scheduleRender();

    try {
      const expectedRevision = appState.configView?.revision;
      let res = await api.config.patch({
        patch,
        expectedRevision,
        confirmEmptyWhitelist: false,
      });

      if (!res?.ok && res?.reason === 'WHITELIST_EMPTY_CONFIRM_REQUIRED') {
        const confirmed = await showConfirmModal({
          title: 'Esvaziar whitelist de grupos?',
          description: 'Você está removendo todos os grupos autorizados. Enquanto a whitelist obrigatória estiver ativa, o bot não responderá em nenhum grupo.',
          confirmLabel: 'Confirmar whitelist vazia',
          cancelLabel: 'Cancelar',
          confirmTone: 'btn-danger',
        });
        if (!confirmed) {
          appState.configUi.saveStatus = 'idle';
          return false;
        }
        res = await api.config.patch({
          patch,
          expectedRevision,
          confirmEmptyWhitelist: true,
        });
      }

      if (!res?.ok) {
        if (res?.reason === 'CONFIG_CONFLICT') {
          appState.configUi.saveStatus = 'conflict';
          appState.configUi.conflictRevision = res.currentRevision || null;
          showToast('Conflito de revisão (409). Recarregue antes de salvar.', 'error');
        } else if (res?.reason === 'VALIDATION_ERROR') {
          appState.configUi.saveStatus = 'error';
          appState.configUi.fieldErrors = res.fieldErrors || {};
          const firstErr = Object.values(appState.configUi.fieldErrors)[0] || 'Campos inválidos.';
          showToast(`Erro de validação: ${sanitizeUiError(firstErr)}`, 'error');
        } else {
          appState.configUi.saveStatus = 'error';
          showToast(`Erro ao salvar configuração: ${sanitizeUiError(res?.message || res?.reason || res?.error, 'falha')}`, 'error');
        }
        return false;
      }

      appState.configUi.saveStatus = 'saved';
      appState.configUi.savedAt = Date.now();
      appState.configUi.restartRequiredFields = Array.isArray(res.restartRequiredFields) ? res.restartRequiredFields : [];
      await refreshConfigView({ preserveDraft: false });
      showToast(
        appState.configUi.restartRequiredFields.length > 0
          ? `Salvo! Reinicie o bot para aplicar: ${appState.configUi.restartRequiredFields.join(', ')}.`
          : 'Configuração salva com sucesso.',
        appState.configUi.restartRequiredFields.length > 0 ? 'warn' : 'ok'
      );
      return true;
    } catch (err) {
      appState.configUi.saveStatus = 'error';
      showToast(`Erro ao salvar configuração: ${sanitizeUiError(err)}`, 'error');
      return false;
    } finally {
      if (appState.configUi.saveStatus === 'saving') {
        appState.configUi.saveStatus = 'error';
      }
      scheduleRender();
    }
  },

  async applyWizardStep2() {
    const wiz = appState.configUi.wizardSelection;
    const providers = appState.presetsData?.providers || [];

    appState.configUi.saveStatus = 'saving';
    scheduleRender();

    try {
      if (wiz.aiMode === 'cloud' && wiz.apiKeyInput && wiz.apiKeyInput.trim()) {
        const prov = providers.find((p) => p.id === wiz.providerId);
        if (prov?.envKey) {
          const secRes = await api.secrets.save({
            key: prov.envKey,
            value: wiz.apiKeyInput.trim(),
          });
          if (!secRes?.ok) {
            appState.configUi.saveStatus = 'error';
            showToast(`Falha ao salvar ${prov.envKey}: ${sanitizeUiError(secRes?.message || secRes?.reason, 'erro')}`, 'error');
            return false;
          }
          const secSources = Array.isArray(secRes.stillActiveSources) ? secRes.stillActiveSources.filter(Boolean) : [];
          if (secRes.warning || secSources.length > 0) {
            const srcTxt = secSources.length > 0 ? secSources.join(', ') : '';
            const warnMsg = secRes.warning
              ? sanitizeUiError(secRes.warning)
              : `${prov.envKey} salva no .env, mas outra fonte continua ativa: ${srcTxt}.`;
            showToast(srcTxt && secRes.warning && !warnMsg.includes(srcTxt) ? `${warnMsg} (${srcTxt})` : warnMsg, 'warn');
          }
          wiz.apiKeyInput = '';
        }
      }

      const res = await api.config.applyPreset({
        presetId: wiz.presetId,
        prefix: wiz.prefix,
        dashboardEnabled: wiz.dashboardEnabled,
        aiMode: wiz.aiMode,
        zenBaseUrl: wiz.zenBaseUrl,
        zenModel: wiz.zenModel,
        zenSendSamplingParams: wiz.zenSendSamplingParams,
        expectedRevision: appState.configView?.revision,
      });

      if (!res?.ok) {
        if (res?.reason === 'CONFIG_CONFLICT') {
          appState.configUi.saveStatus = 'conflict';
          await refreshConfigView({ preserveDraft: false });
          showToast('Configuração mudou no disco; recarregada. Tente salvar novamente.', 'warn');
        } else {
          appState.configUi.saveStatus = 'error';
          const firstErr = res?.fieldErrors ? Object.values(res.fieldErrors)[0] : null;
          showToast(`Erro ao aplicar preset: ${sanitizeUiError(firstErr || res?.message || res?.reason, 'falha')}`, 'error');
        }
        return false;
      }

      appState.configUi.saveStatus = 'saved';
      appState.configUi.savedAt = Date.now();
      await refreshConfigView({ preserveDraft: false });
      showToast('Personalidade e modo de IA salvos!', 'ok');
      return true;
    } catch (err) {
      appState.configUi.saveStatus = 'error';
      showToast(`Erro ao aplicar preset: ${sanitizeUiError(err)}`, 'error');
      return false;
    } finally {
      if (appState.configUi.saveStatus === 'saving') {
        appState.configUi.saveStatus = 'error';
      }
      scheduleRender();
    }
  },

  async saveSecret(payload) {
    appState.configUi.saveStatus = 'saving';
    scheduleRender();

    try {
      const res = await api.secrets.save(payload);
      if (!res?.ok) {
        appState.configUi.saveStatus = 'error';
        showToast(`Não foi possível atualizar segredo: ${sanitizeUiError(res?.message || res?.reason, 'erro')}`, 'error');
        return res;
      }
      appState.configUi.saveStatus = 'saved';
      appState.configUi.savedAt = Date.now();
      await refreshConfigView({ preserveDraft: true });
      const activeSources = Array.isArray(res.stillActiveSources)
        ? res.stillActiveSources.filter(Boolean)
        : [];
      if (res.warning || activeSources.length > 0) {
        const sourcesText = activeSources.length > 0 ? activeSources.join(', ') : '';
        const warnText = res.warning
          ? sanitizeUiError(res.warning)
          : `${payload.key} removida do .env, mas a chave continua ativa em: ${sourcesText}.`;
        showToast(
          sourcesText && res.warning && !warnText.includes(sourcesText)
            ? `${warnText} (${sourcesText})`
            : warnText,
          'warn'
        );
      } else {
        showToast(
          payload.clear ? `${payload.key} removida do .env.` : `${payload.key} salva com segurança no .env.`,
          'ok'
        );
      }
      return res;
    } catch (err) {
      appState.configUi.saveStatus = 'error';
      const msg = sanitizeUiError(err);
      showToast(`Não foi possível atualizar segredo: ${msg}`, 'error');
      return { ok: false, reason: 'IPC_ERROR', message: msg };
    } finally {
      if (appState.configUi.saveStatus === 'saving') {
        appState.configUi.saveStatus = 'error';
      }
      scheduleRender();
    }
  },

  async copySanitizedReport() {
    try {
      const res = await api.clipboard.copySanitized({ kind: 'report' });
      if (res?.ok) {
        showToast('Resumo operacional sanitizado copiado para a área de transferência.', 'ok');
      } else {
        showToast('Falha ao copiar resumo.', 'error');
      }
    } catch (err) {
      showToast(`Falha ao copiar resumo: ${sanitizeUiError(err)}`, 'error');
    }
  },

  async copySanitizedAudit(entries) {
    try {
      const res = await api.clipboard.copySanitized({ kind: 'audit', entries });
      if (res?.ok) {
        showToast(`${res.copiedCount} evento(s) sanitizado(s) copiados para a área de transferência.`, 'ok');
      } else {
        showToast('Falha ao copiar eventos.', 'error');
      }
    } catch (err) {
      showToast(`Falha ao copiar eventos: ${sanitizeUiError(err)}`, 'error');
    }
  },
};

function handleSupervisorEvent(evt) {
  if (!evt || !evt.type) return;
  const { type, payload } = evt;

  switch (type) {
    case 'state':
      appState.supervisorState = payload;
      if (!payload?.qrAvailable) {
        appState.qr = { available: false, reason: 'cleared' };
      }
      if (payload?.processState === 'stop-unconfirmed') {
        const noticeKey = `${payload.processState}:${payload.pid ?? 'none'}:${payload.lastUpdatedAt ?? ''}`;
        if (noticeKey !== lastUnconfirmedNoticeKey) {
          lastUnconfirmedNoticeKey = noticeKey;
          showToast(
            `Parada não confirmada${payload.pid ? ` (PID ${payload.pid})` : ''}. Verifique se o processo ainda está ativo.`,
            'warn'
          );
        }
      } else {
        lastUnconfirmedNoticeKey = '';
      }
      if (appState.activeView !== 'activity') {
        scheduleRender();
      } else {
        updateChrome();
        injectStopUnconfirmedBannerIfNeeded();
      }
      break;

    case 'phase':
      if (appState.supervisorState) {
        appState.supervisorState.phase = payload?.phase || appState.supervisorState.phase;
      }
      updateChrome();
      break;

    case 'wa':
      if (appState.supervisorState) {
        appState.supervisorState.waState = payload?.state || appState.supervisorState.waState;
        appState.supervisorState.reconnect = payload?.reconnect || null;
        if (payload?.state === 'online') {
          appState.supervisorState.hasSavedAuth = true;
          appState.qr = { available: false, reason: 'open' };
          refreshConfigView({ preserveDraft: true }).then(() => scheduleRender());
        }
      }
      scheduleRender();
      break;

    case 'qr-updated':
      appState.qr = payload;
      if (appState.supervisorState) {
        appState.supervisorState.qrAvailable = true;
      }
      scheduleRender();
      break;

    case 'qr-cleared':
      appState.qr = { available: false, reason: payload?.reason || 'cleared' };
      if (appState.supervisorState) {
        appState.supervisorState.qrAvailable = false;
      }
      scheduleRender();
      break;

    case 'snapshot':
      if (appState.supervisorState) {
        appState.supervisorState.snapshot = payload;
        if (payload?.dashboard) {
          appState.supervisorState.dashboard = {
            enabled: Boolean(payload.dashboard.enabled),
            started: Boolean(payload.dashboard.started),
            url: payload.dashboard.url || null,
          };
        }
      }
      if (appState.activeView === 'overview') {
        scheduleRender();
      } else {
        updateChrome();
      }
      break;

    case 'audit':
      if (payload) {
        appState.auditEntries.push(payload);
        if (appState.auditEntries.length > 600) {
          appState.auditEntries.splice(0, appState.auditEntries.length - 600);
        }
        if (appState.activity.paused) {
          appState.activity.pendingCount += 1;
          const pauseBtn = document.getElementById('btn-activity-pause');
          if (pauseBtn) {
            pauseBtn.textContent = `Retomar visualização (+${appState.activity.pendingCount} novos)`;
          }
        } else if (appState.activeView === 'activity') {
          renderActivityListOnly();
        } else if (appState.activeView === 'overview') {
          scheduleRender();
        }
        updateNavBadge();
      }
      break;

    case 'error':
      if (payload?.message) {
        showToast(payload.message, 'error');
      }
      if (appState.supervisorState) {
        appState.supervisorState.error = payload;
      }
      scheduleRender();
      break;

    default:
      break;
  }
}

function wireStaticListeners() {
  for (const btn of dom.navItems) {
    btn.addEventListener('click', () => {
      actions.navigate(btn.dataset.nav);
    });
  }

  dom.btnSidebarWizard.addEventListener('click', () => {
    actions.openWizardAt(1);
  });

  dom.btnSidebarDashboard.addEventListener('click', () => {
    actions.openDashboard();
  });

  dom.btnStopBot.addEventListener('click', () => {
    actions.stopBot();
  });

  dom.btnPrimaryAction.addEventListener('click', () => {
    const st = appState.supervisorState || {};
    if (st.processState === 'stop-unconfirmed') {
      actions.stopBot();
    } else if (st.processState === 'running') {
      if (st.waState === 'reconnecting' || st.waState === 'offline') {
        actions.reconnectBot();
      } else if (st.waState === 'logged-out') {
        actions.restartForQr();
      } else if (st.dashboard?.started) {
        actions.openDashboard();
      }
    } else if (st.processState !== 'starting' && st.processState !== 'stopping') {
      actions.startBot();
    }
  });

  // Controles de cenário do Modo Demonstração
  dom.demoControls.addEventListener('click', async (event) => {
    const btn = event.target.closest('button[data-demo-scenario]');
    if (!btn) return;
    const scenario = btn.getAttribute('data-demo-scenario');
    if (!scenario) return;

    const res = await api.supervisor.triggerDemoScenario(scenario);
    if (!res?.ok) {
      showToast(`Falha ao simular ${scenario}: ${res?.reason || 'erro'}`, 'warn');
    } else {
      appState.supervisorState = await api.supervisor.getState();
      await refreshQrState();
      await refreshAuditHistory();
      await refreshConfigView({ preserveDraft: true });
      scheduleRender();
    }
  });

  // Atalhos de teclado Ctrl+1..4 para alternar seções rapidamente
  document.addEventListener('keydown', (event) => {
    if (event.ctrlKey && !event.altKey && !event.shiftKey) {
      if (event.key === '1') { event.preventDefault(); actions.navigate('overview'); }
      else if (event.key === '2') { event.preventDefault(); actions.navigate('activity'); }
      else if (event.key === '3') { event.preventDefault(); actions.navigate('config'); }
      else if (event.key === '4') { event.preventDefault(); actions.navigate('diagnostics'); }
    }
  });
}

async function bootstrap() {
  injectSidebarIcons();
  wireStaticListeners();

  appState.bootInfo = await api.getBootInfo();
  if (appState.bootInfo?.isDemo) {
    dom.demoTitleBadge.classList.remove('hidden');
    dom.demoBanner.classList.remove('hidden');
  }

  api.onSupervisorEvent(handleSupervisorEvent);
  api.onCloseRequest(async (data) => {
    const isUnconfirmed = data?.processState === 'stop-unconfirmed';
    const confirmed = await showConfirmModal({
      title: isUnconfirmed ? 'Parada não confirmada' : 'Bot em execução',
      description: isUnconfirmed
        ? `O encerramento do Fun Bot${data?.pid ? ` (PID ${data.pid})` : ''} ainda não foi confirmado. Deseja tentar encerrar antes de fechar o aplicativo?`
        : 'O Fun Bot ainda está em execução. Deseja parar o bot com segurança antes de fechar o aplicativo?',
      confirmLabel: isUnconfirmed ? 'Tentar encerrar e fechar' : 'Parar bot e fechar',
      cancelLabel: 'Cancelar',
      confirmTone: 'btn-danger',
    });
    await api.respondToCloseRequest(confirmed);
  });

  const [presetsData, supState, qrState, auditRes] = await Promise.all([
    api.presets.list(),
    api.supervisor.getState(),
    api.supervisor.getQr(),
    api.supervisor.getAudit({ limit: 350 }),
    refreshConfigView({ preserveDraft: false }),
  ]);

  appState.presetsData = presetsData || { presets: [], providers: [], secretKeys: [] };
  appState.supervisorState = supState;
  appState.qr = qrState || { available: false };
  appState.auditEntries = Array.isArray(auditRes?.entries) ? auditRes.entries : [];
  appState.auditTotalDropped = Number(auditRes?.totalDropped || 0);

  if (!appState.bootInfo?.supervisorAvailable && appState.bootInfo?.supervisorError) {
    showToast(appState.bootInfo.supervisorError, 'error');
  }

  // Se onboarding ainda é necessário na primeira abertura em produção, mantém no Painel ao Vivo com CTA explícito
  renderActiveView();

  // Dispara diagnóstico local inicial em segundo plano (somente local, sem rede)
  actions.runLocalDiagnostics(false);
}

bootstrap().catch((err) => {
  showToast(`Falha na inicialização: ${err?.message || err}`, 'error');
});
