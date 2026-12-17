/** Hash-based navigation shared by pages (no circular imports). */

export function navigate(path) {
  const target = String(path ?? '/dashboard');
  const hash = target.startsWith('#') ? target : `#${target.startsWith('/') ? target : `/${target}`}`;
  if (globalThis.location.hash === hash) {
    globalThis.dispatchEvent?.(new HashChangeEvent('hashchange'));
  } else {
    globalThis.location.hash = hash;
  }
}

export function currentPath() {
  return globalThis.location?.hash || '#/dashboard';
}
