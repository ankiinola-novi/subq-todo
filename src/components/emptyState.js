import { h } from '../utils/dom.js';
import { icon } from './icons.js';

/** Friendly empty state with an optional call-to-action. */
export function emptyState({ iconName = 'inbox', title = 'Nothing here yet', message = '', action = null, compact = false } = {}) {
  return h(
    'div',
    { class: `empty-state ${compact ? 'compact' : ''}`.trim() },
    h('div', { class: 'empty-art', html: icon(iconName, compact ? 26 : 34) }),
    h('h3', { class: 'empty-title' }, title),
    message ? h('p', { class: 'empty-message' }, message) : null,
    action ?? null,
  );
}
