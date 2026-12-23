import { clearChildren, createEl } from '../state.js';

const backdrop = document.getElementById('modal-backdrop');
const dialog = document.getElementById('modal-dialog');
const titleEl = document.getElementById('modal-title');
const descEl = document.getElementById('modal-desc');
const extraEl = document.getElementById('modal-extra');
const footerEl = document.getElementById('modal-footer');
const closeXBtn = document.getElementById('modal-close-x');

let activeCloseHandler = null;
let previousFocusEl = null;

function getFocusableElements(root) {
  return Array.from(
    root.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')
  );
}

function handleKeyDown(event) {
  if (backdrop.classList.contains('hidden')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    closeModal(false);
    return;
  }
  if (event.key === 'Tab') {
    const focusables = getFocusableElements(dialog);
    if (focusables.length === 0) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }
}

document.addEventListener('keydown', handleKeyDown);
closeXBtn.addEventListener('click', () => closeModal(false));
backdrop.addEventListener('click', (event) => {
  if (event.target === backdrop) {
    closeModal(false);
  }
});

export function closeModal(result = false) {
  backdrop.classList.add('hidden');
  clearChildren(extraEl);
  clearChildren(footerEl);
  const cb = activeCloseHandler;
  activeCloseHandler = null;
  if (previousFocusEl && typeof previousFocusEl.focus === 'function') {
    previousFocusEl.focus();
  }
  previousFocusEl = null;
  if (cb) cb(result);
}

export function showConfirmModal({
  title,
  description,
  confirmLabel = 'Confirmar',
  cancelLabel = 'Cancelar',
  confirmTone = 'btn-primary',
  extraNode = null,
} = {}) {
  return new Promise((resolve) => {
    previousFocusEl = document.activeElement;
    titleEl.textContent = String(title || 'Confirmar ação');
    descEl.textContent = String(description || '');
    clearChildren(extraEl);
    if (extraNode) extraEl.appendChild(extraNode);

    clearChildren(footerEl);
    const cancelBtn = createEl('button', {
      type: 'button',
      className: 'btn btn-secondary btn-sm',
      text: cancelLabel,
    });
    const confirmBtn = createEl('button', {
      type: 'button',
      className: `btn ${confirmTone} btn-sm`,
      text: confirmLabel,
    });

    cancelBtn.addEventListener('click', () => closeModal(false));
    confirmBtn.addEventListener('click', () => closeModal(true));

    footerEl.appendChild(cancelBtn);
    footerEl.appendChild(confirmBtn);

    activeCloseHandler = resolve;
    backdrop.classList.remove('hidden');
    requestAnimationFrame(() => {
      confirmBtn.focus();
    });
  });
}
