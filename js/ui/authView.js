import { getRoleLabel, isPageAllowed, loginWithPin } from '../services/auth.js';
import { renderIcon } from './icons.js';

const RESTRICTED_PAGE_IDS = Object.freeze({
  ordenesSae: 'pOrdenesSae',
  export: 'pExport',
  gestion: 'pGestion',
});

const boundElements = new WeakSet();
let onAuthenticatedHandler = null;
let onLogoutHandler = null;
let customStorage;
let activeDoc = null;

function byId(doc, id) {
  return doc?.getElementById?.(id) || null;
}

function setPinVisibility(isVisible, doc = document) {
  const input = byId(doc, 'authPinInput');
  const toggleBtn = byId(doc, 'btnAuthTogglePin');

  if (input) {
    input.type = isVisible ? 'text' : 'password';
  }
  if (toggleBtn) {
    toggleBtn.setAttribute('aria-pressed', String(isVisible));
    toggleBtn.setAttribute('aria-label', isVisible ? 'Ocultar PIN' : 'Mostrar PIN');
    toggleBtn.innerHTML = renderIcon(isVisible ? 'eye-off' : 'eye', 'icon-sm');
  }
}

function bindOnce(el, type, handler) {
  if (!el || boundElements.has(el)) return;
  boundElements.add(el);
  el.addEventListener(type, handler);
}

/**
 * Shows or hides sidebar navigation items, quick-export button, restricted sections,
 * and updates the sidebar role badge for the authenticated role.
 */
export function applyRolePermissions(role, doc = document) {
  if (!doc) return;

  const navButtons = doc.querySelectorAll?.('[data-go]') || [];
  navButtons.forEach((btn) => {
    const pageName = btn?.dataset?.go;
    if (!pageName) return;
    btn.classList?.toggle('is-hidden', !isPageAllowed(role, pageName));
  });

  const quickExportBtn = byId(doc, 'btnQuickExport');
  if (quickExportBtn) {
    quickExportBtn.classList?.toggle('is-hidden', !isPageAllowed(role, 'export'));
  }

  for (const [pageName, elementId] of Object.entries(RESTRICTED_PAGE_IDS)) {
    const section = byId(doc, elementId);
    if (!section) continue;
    const blocked = !isPageAllowed(role, pageName);
    section.classList?.toggle('is-hidden', blocked);
    if (blocked) {
      section.classList?.remove('on');
    }
  }

  const roleLabel = byId(doc, 'authRoleLabel');
  if (roleLabel) {
    roleLabel.textContent = getRoleLabel(role) || 'Sesión';
  }

  const roleBadge = byId(doc, 'authRoleBadge');
  if (roleBadge) {
    const safeRole = role || '';
    if (roleBadge.dataset) {
      roleBadge.dataset.role = safeRole;
    }
    roleBadge.setAttribute?.('data-role', safeRole);
  }
}

/**
 * Displays or clears the PIN authentication error message and triggers a subtle shake animation.
 */
export function showAuthError(message, doc = document) {
  const errorEl = byId(doc, 'authError');
  const text = String(message ?? '').trim();
  if (errorEl) {
    errorEl.textContent = text;
    errorEl.classList?.toggle('is-hidden', text === '');
  }

  const card = doc?.querySelector?.('.auth-card');
  if (card && text !== '') {
    card.classList?.remove('is-shaking');
    void card.offsetWidth;
    card.classList?.add('is-shaking');
  } else if (card) {
    card.classList?.remove('is-shaking');
  }
}

/**
 * Locks the application behind the full-screen PIN gate overlay.
 */
export function showAuthGate({ message = '', focusInput = true, doc = document } = {}) {
  if (!doc) return;
  doc.body?.classList?.add('auth-locked');

  const gate = byId(doc, 'authGate');
  if (gate) {
    gate.classList?.remove('is-hidden');
    gate.setAttribute?.('aria-hidden', 'false');
  }

  const input = byId(doc, 'authPinInput');
  if (input) {
    input.value = '';
  }
  setPinVisibility(false, doc);
  showAuthError(message, doc);

  if (focusInput && input && typeof input.focus === 'function') {
    input.focus();
  }
}

/**
 * Unlocks the application UI and hides the PIN gate overlay.
 */
export function hideAuthGate(doc = document) {
  if (!doc) return;
  doc.body?.classList?.remove('auth-locked');

  const gate = byId(doc, 'authGate');
  if (gate) {
    gate.classList?.add('is-hidden');
    gate.setAttribute?.('aria-hidden', 'true');
  }

  const input = byId(doc, 'authPinInput');
  if (input) {
    input.value = '';
  }
  setPinVisibility(false, doc);
  showAuthError('', doc);
}

/**
 * Initializes event handlers for the PIN form, PIN visibility toggle, and logout button.
 */
export function initAuthView({
  onAuthenticated = null,
  onLogout = null,
  storage = undefined,
  doc = document,
} = {}) {
  onAuthenticatedHandler = typeof onAuthenticated === 'function' ? onAuthenticated : null;
  onLogoutHandler = typeof onLogout === 'function' ? onLogout : null;
  customStorage = storage;
  activeDoc = doc;

  const form = byId(doc, 'authForm');
  bindOnce(form, 'submit', (event) => {
    event?.preventDefault?.();
    const targetDoc = activeDoc || doc;
    const input = byId(targetDoc, 'authPinInput');
    const pin = String(input?.value ?? '');

    if (pin.trim() === '') {
      showAuthError('Ingresa tu PIN de acceso.', targetDoc);
      input?.focus?.();
      return;
    }

    const options = customStorage !== undefined ? { storage: customStorage } : {};
    const result = loginWithPin(pin, options);
    if (!result.ok || !result.session) {
      showAuthError('PIN incorrecto. Verifica e intenta nuevamente.', targetDoc);
      if (input) {
        input.value = '';
        input.focus?.();
      }
      return;
    }

    showAuthError('', targetDoc);
    onAuthenticatedHandler?.(result.session);
  });

  const toggleBtn = byId(doc, 'btnAuthTogglePin');
  bindOnce(toggleBtn, 'click', () => {
    const targetDoc = activeDoc || doc;
    const input = byId(targetDoc, 'authPinInput');
    const nextVisible = input?.type !== 'text';
    setPinVisibility(nextVisible, targetDoc);
    input?.focus?.();
  });

  const logoutBtn = byId(doc, 'btnLogout');
  bindOnce(logoutBtn, 'click', () => {
    onLogoutHandler?.();
  });
}
