import { AUTH_ROLES, DEFAULT_API_BASE } from '../config.js';
import { isPageAllowed, loginWithClaveApi } from '../services/auth.js';
import { renderIcon } from './icons.js';

const RESTRICTED_PAGE_IDS = Object.freeze({
  ordenesSae: 'pOrdenesSae',
  export: 'pExport',
  gestion: 'pGestion',
});

const boundElements = new WeakSet();
let onAuthenticatedHandler = null;
let onLogoutHandler = null;
let getApiBaseHandler = null;
let customStorage;
let activeDoc = null;
let isSubmitting = false;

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
 * Shows or hides sidebar navigation items, quick-export button, and restricted sections
 * for the authenticated role/session.
 */
export function applyRolePermissions(roleOrSession, doc = document) {
  if (!doc) return;
  const isSessionObj = Boolean(roleOrSession && typeof roleOrSession === 'object');
  const role = isSessionObj
    ? String(roleOrSession.role ?? '')
    : String(roleOrSession ?? '');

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

  const isSuperadmin = String(role).trim().toLowerCase() === AUTH_ROLES.SUPERADMIN;
  const superadminElements = doc.querySelectorAll?.('[data-superadmin-only]') || [];
  superadminElements.forEach((el) => {
    el.classList?.toggle('is-hidden', !isSuperadmin);
  });

  for (const [pageName, elementId] of Object.entries(RESTRICTED_PAGE_IDS)) {
    const section = byId(doc, elementId);
    if (!section) continue;
    const blocked = !isPageAllowed(role, pageName);
    section.classList?.toggle('is-hidden', blocked);
    if (blocked) {
      section.classList?.remove('on');
    }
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

function resolveAuthErrorMessage(result) {
  if (result?.code === 'INVALID_PORTAL_ROLE') {
    return 'Clave invalida';
  }
  if (result?.status === 0 || result?.code === 'NETWORK_ERROR') {
    return 'No se pudo validar el acceso con el servidor.';
  }
  if (result?.status === 401 || result?.code === 'INVALID_CREDENTIALS') {
    return 'PIN incorrecto. Verifica e intenta nuevamente.';
  }
  return result?.error || 'PIN incorrecto. Verifica e intenta nuevamente.';
}

/**
 * Initializes event handlers for the PIN form, PIN visibility toggle, and logout button.
 */
export function initAuthView({
  onAuthenticated = null,
  onLogout = null,
  getApiBase = null,
  storage = undefined,
  doc = document,
} = {}) {
  onAuthenticatedHandler = typeof onAuthenticated === 'function' ? onAuthenticated : null;
  onLogoutHandler = typeof onLogout === 'function' ? onLogout : null;
  getApiBaseHandler = typeof getApiBase === 'function' ? getApiBase : null;
  customStorage = storage;
  activeDoc = doc;

  const form = byId(doc, 'authForm');
  bindOnce(form, 'submit', async (event) => {
    event?.preventDefault?.();
    if (isSubmitting) return;

    const targetDoc = activeDoc || doc;
    const input = byId(targetDoc, 'authPinInput');
    const submitBtn = byId(targetDoc, 'btnAuthSubmit');
    const pin = String(input?.value ?? '');

    if (pin.trim() === '') {
      showAuthError('Ingresa tu PIN de acceso.', targetDoc);
      input?.focus?.();
      return;
    }

    isSubmitting = true;
    if (submitBtn) {
      submitBtn.disabled = true;
    }

    try {
      const apiBase = String(getApiBaseHandler?.() || '').trim() || DEFAULT_API_BASE;
      const options = { scope: 'noc' };
      if (customStorage !== undefined) {
        options.storage = customStorage;
      }

      const result = await loginWithClaveApi(apiBase, pin, options);
      if (!result.ok || !result.session) {
        showAuthError(resolveAuthErrorMessage(result), targetDoc);
        if (input) {
          input.value = '';
          input.focus?.();
        }
        return;
      }

      showAuthError('', targetDoc);
      onAuthenticatedHandler?.(result.session);
    } finally {
      isSubmitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
      }
    }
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
