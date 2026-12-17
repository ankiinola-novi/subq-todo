/**
 * Random identifiers. crypto.randomUUID needs a secure context, which
 * localhost and the deployed PWA both provide, but we keep a fallback so
 * the app also works when opened from a plain file:// URL.
 */

function randomBytes(length) {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

export function randomHex(length = 16) {
  return Array.from(randomBytes(Math.ceil(length / 2)), (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}

/** UUID v4 string. */
export function newId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Opaque, stable reference for a task in the cloud. It is random and never
 * derived from the task title or content, so Google never sees anything
 * meaningful about the task.
 */
export function newTaskRef() {
  return `t_${randomHex(24)}`;
}
