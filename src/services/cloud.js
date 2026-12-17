/**
 * Cloud transport for the Google Apps Script reminder service.
 *
 * Every request is POSTed as JSON with a text/plain content type (avoids a
 * CORS preflight) and is authenticated with an HMAC-SHA256 signature over
 * "<timestamp>.<nonce>.<payload>". The shared secret lives only in local
 * settings and in Apps Script Script Properties; it is never committed to
 * source or sent in the payload.
 *
 * Apps Script must be deployed with access "Anyone" for a browser fetch to
 * reach it without Google OAuth redirects; the HMAC signature is what
 * actually authorizes each request. See google-apps-script/README.md.
 */
import { randomHex } from '../utils/id.js';

export class CloudError extends Error {
  constructor(message, { code = 'error', retryable = false, status = 0 } = {}) {
    super(message);
    this.name = 'CloudError';
    this.code = code;
    this.retryable = retryable;
    this.status = status;
  }
}

export class CloudAuthError extends CloudError {
  constructor(message = 'The reminder service rejected the shared secret.', options = {}) {
    super(message, { ...options, code: 'auth', retryable: false });
    this.name = 'CloudAuthError';
  }
}

export class CloudNetworkError extends CloudError {
  constructor(message = 'Could not reach the reminder service.', options = {}) {
    super(message, { ...options, code: 'network', retryable: true });
    this.name = 'CloudNetworkError';
  }
}

export class CloudConfigError extends CloudError {
  constructor(message) {
    super(message, { code: 'config', retryable: false });
    this.name = 'CloudConfigError';
  }
}

const encoder = new TextEncoder();

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export async function hmacHex(secret, message) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new CloudConfigError('This browser cannot sign requests because WebCrypto is unavailable (requires HTTPS or localhost).');
  }
  const key = await subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await subtle.sign('HMAC', key, encoder.encode(message));
  return toHex(new Uint8Array(signature));
}

export function normalizeEndpoint(endpoint) {
  let url;
  try {
    url = new URL(String(endpoint ?? '').trim());
  } catch {
    throw new CloudConfigError('Enter the full Apps Script web app URL (it starts with https://).');
  }
  const localHost = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && localHost)) {
    throw new CloudConfigError('The reminder endpoint must use https (http is only allowed for localhost testing).');
  }
  return url.toString();
}

export function isCloudConfigured(cloudSettings) {
  return Boolean(cloudSettings?.endpoint && cloudSettings?.secret);
}

/**
 * Build the signed envelope. Exported so tests can verify signatures against
 * an independent HMAC implementation.
 */
export async function createSignedEnvelope(secret, payload, { now = new Date(), nonce = randomHex(24) } = {}) {
  if (!secret) throw new CloudConfigError('The reminder shared secret is not configured.');
  const ts = Math.floor(now.getTime() / 1000);
  const payloadString = JSON.stringify(payload);
  const signature = await hmacHex(secret, `${ts}.${nonce}.${payloadString}`);
  return { v: 1, ts, nonce, payload: payloadString, sig: signature };
}

function looksLikeGoogleLogin(text) {
  return /accounts\.google\.com|<!doctype html|<html/i.test(text);
}

/**
 * Send one authenticated request.
 * @param {{endpoint: string, secret: string}} config
 * @param {object} payload e.g. { action: 'register', reminderId, taskRef, fireAtUtc }
 */
export async function callCloud(config, payload, { fetchImpl, now = new Date(), timeoutMs = 20000 } = {}) {
  const endpoint = normalizeEndpoint(config?.endpoint);
  if (!config?.secret) throw new CloudConfigError('The reminder shared secret is not configured.');
  const doFetch = fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') throw new CloudConfigError('This environment cannot make network requests.');

  const envelope = await createSignedEnvelope(config.secret, payload, { now });
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  let response;
  try {
    response = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(envelope),
      redirect: 'follow',
      signal: controller?.signal,
    });
  } catch (error) {
    if (error?.name === 'AbortError') throw new CloudNetworkError('The reminder service did not respond in time.');
    throw new CloudNetworkError('Could not reach the reminder service. Check your connection and the deployment URL.');
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!response) throw new CloudNetworkError('No response from the reminder service.');
  const text = await response.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new CloudAuthError(
        looksLikeGoogleLogin(text)
          ? 'The reminder service redirected to Google sign-in. Deploy the web app with access "Anyone" (requests are still protected by the shared secret).'
          : 'The reminder service rejected this request. Check that the shared secret matches the Script Property.',
        { status: response.status },
      );
    }
    if (response.status === 429) {
      throw new CloudError('The reminder service is rate limiting requests. Try again shortly.', { status: 429, retryable: true, code: 'rate_limited' });
    }
    throw new CloudError(body?.error?.message || `Reminder service error (HTTP ${response.status}).`, {
      status: response.status,
      retryable: response.status >= 500,
    });
  }

  if (!body) {
    if (looksLikeGoogleLogin(text)) {
      throw new CloudAuthError('The reminder service redirected to Google sign-in. Deploy the web app with access "Anyone" (requests are still protected by the shared secret).');
    }
    throw new CloudError('The reminder service returned an unreadable response.', { status: response.status });
  }

  if (body?.ok === false) {
    const code = body.error?.code ?? 'error';
    const message = body.error?.message ?? 'The reminder service reported an error.';
    if (code === 'unauthorized' || code === 'auth') throw new CloudAuthError(message, { status: response.status });
    if (code === 'rate_limited' || code === 'internal' || body.error?.retryable === true) {
      throw new CloudError(message, { retryable: true, code });
    }
    throw new CloudError(message, { code });
  }

  return body?.data ?? body;
}

export const cloud = {
  health: (config, options) => callCloud(config, { action: 'health' }, options),
  register: (config, { reminderId, taskRef, fireAtUtc }, options) =>
    callCloud(config, { action: 'register', reminderId, taskRef, fireAtUtc }, options),
  update: (config, { reminderId, fireAtUtc }, options) =>
    callCloud(config, { action: 'update', reminderId, fireAtUtc }, options),
  cancel: (config, { reminderId }, options) => callCloud(config, { action: 'cancel', reminderId }, options),
  cancelTask: (config, { taskRef }, options) => callCloud(config, { action: 'cancelTask', taskRef }, options),
  status: (config, { taskRef } = {}, options) => callCloud(config, { action: 'status', taskRef: taskRef ?? null }, options),
  testEmail: (config, options) => callCloud(config, { action: 'testEmail' }, options),
};
