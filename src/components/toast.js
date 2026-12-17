import { h } from '../utils/dom.js';
import { icon } from './icons.js';

/**
 * Transient notifications. Rendered into #toast-root, auto-dismissed,
 * announced via aria-live.
 */
export function toast(message, { type = 'info', duration = 3800 } = {}) {
  const root = globalThis.document?.getElementById('toast-root');
  if (!root) return () => {};
  const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'alert' : type === 'warning' ? 'alert' : 'sparkles';
  const el = h(
    'div',
    { class: `toast toast-${type}`, role: 'status' },
    h('span', { class: 'toast-icon', html: icon(iconName, 18) }),
    h('span', { class: 'toast-message' }, message),
    h(
      'button',
      { class: 'toast-close', type: 'button', 'aria-label': 'Dismiss notification', onClick: () => dismiss() },
      h('span', { html: icon('close', 14) }),
    ),
  );
  root.append(el);
  let timer = null;
  const dismiss = () => {
    if (timer) clearTimeout(timer);
    el.classList.remove('is-visible');
    setTimeout(() => el.remove(), 220);
  };
  requestAnimationFrame(() => el.classList.add('is-visible'));
  timer = setTimeout(dismiss, duration);
  return dismiss;
}
