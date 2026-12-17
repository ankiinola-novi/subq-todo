import { h } from '../utils/dom.js';
import { icon } from './icons.js';

let stack = [];

/**
 * Accessible modal dialog with backdrop, escape handling and a basic focus
 * trap. Returns a controller with close().
 */
export function openModal({
  title,
  subtitle = null,
  content,
  footer = null,
  size = 'md',
  closable = true,
  onClose = null,
  className = '',
} = {}) {
  const root = globalThis.document?.getElementById('modal-root');
  if (!root) throw new Error('Modal root is missing.');
  const previouslyFocused = globalThis.document.activeElement;

  let closed = false;
  const panel = h('div', {
    class: `modal modal-${size} ${className}`.trim(),
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': title || 'Dialog',
    tabindex: '-1',
  });
  const backdrop = h('div', { class: 'modal-backdrop' }, panel);

  const close = (reason = 'dismiss') => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKeydown);
    backdrop.classList.remove('is-open');
    panel.classList.remove('is-open');
    setTimeout(() => {
      backdrop.remove();
      stack = stack.filter((entry) => entry !== controller);
      if (!stack.length) document.body.classList.remove('modal-open');
      if (previouslyFocused?.focus) previouslyFocused.focus();
    }, 180);
    onClose?.(reason);
  };

  const header = h(
    'header',
    { class: 'modal-header' },
    h(
      'div',
      {},
      h('h2', { class: 'modal-title' }, title),
      subtitle ? h('p', { class: 'modal-subtitle' }, subtitle) : null,
    ),
    closable
      ? h(
          'button',
          { class: 'icon-button', type: 'button', 'aria-label': 'Close dialog', onClick: () => close('close') },
          h('span', { html: icon('close', 18) }),
        )
      : null,
  );

  const body = h('div', { class: 'modal-body' }, content);
  panel.append(header, body);
  if (footer) panel.append(h('footer', { class: 'modal-footer' }, footer));

  function onKeydown(event) {
    if (event.key === 'Escape' && closable) {
      event.stopPropagation();
      close('escape');
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = [...panel.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop && closable) close('backdrop');
  });
  document.addEventListener('keydown', onKeydown);
  root.append(backdrop);
  document.body.classList.add('modal-open');
  const controller = { close, panel, backdrop };
  stack.push(controller);
  requestAnimationFrame(() => {
    backdrop.classList.add('is-open');
    panel.classList.add('is-open');
    const autofocus = panel.querySelector('[autofocus], input, textarea, select, button.primary, button');
    (autofocus ?? panel).focus?.();
  });

  return controller;
}

/** Promise-based confirmation dialog. */
export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  danger = false,
  details = null,
} = {}) {
  return new Promise((resolve) => {
    let confirmed = false;
    const modal = openModal({
      title,
      size: 'sm',
      content: h('div', { class: 'confirm-body' }, h('p', { class: 'confirm-message' }, message), details),
      footer: [
        h('button', { class: 'button ghost', type: 'button', onClick: () => modal.close('cancel') }, cancelLabel),
        h(
          'button',
          {
            class: `button ${danger ? 'danger' : 'primary'}`,
            type: 'button',
            onClick: () => {
              confirmed = true;
              modal.close('confirm');
            },
          },
          confirmLabel,
        ),
      ],
      onClose: () => resolve(confirmed),
    });
  });
}
