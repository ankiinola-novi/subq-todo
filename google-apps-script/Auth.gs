/**
 * Request authentication.
 *
 * The web app is reachable without a Google login (required for a browser
 * fetch), so every request carries an HMAC-SHA256 signature made with a
 * shared secret that exists only in Script Properties and in the user's
 * local browser storage. Timestamp + nonce prevent replay.
 */

function verifyRequestAuth_(envelope) {
  var secret = getSharedSecret_();
  var expected = hmacHex_(secret, envelope.ts + '.' + envelope.nonce + '.' + envelope.payload);
  if (!constantTimeEquals_(expected, String(envelope.sig).toLowerCase())) {
    throw new AppError_('UNAUTHORIZED', 'Request could not be authorized.', false);
  }
  claimNonce_(envelope.nonce);
  enforceRateLimit_();
}

function hmacHex_(secret, message) {
  var bytes = Utilities.computeHmacSha256Signature(message, secret);
  return bytesToHex_(bytes);
}

function bytesToHex_(bytes) {
  var hex = '';
  for (var i = 0; i < bytes.length; i += 1) {
    var value = bytes[i];
    if (value < 0) value += 256;
    hex += ('0' + value.toString(16)).slice(-2);
  }
  return hex;
}

function constantTimeEquals_(a, b) {
  var left = String(a);
  var right = String(b);
  if (left.length !== right.length) return false;
  var diff = 0;
  for (var i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

function claimNonce_(nonce) {
  var cache = CacheService.getScriptCache();
  var key = 'nonce:' + nonce;
  if (cache.get(key)) {
    throw new AppError_('UNAUTHORIZED', 'Request was already used.', false);
  }
  cache.put(key, '1', CONFIG.NONCE_CACHE_SECONDS);
}

function enforceRateLimit_() {
  var cache = CacheService.getScriptCache();
  var minute = Math.floor(Date.now() / 60000);
  var key = 'rate:' + minute;
  var count = Number(cache.get(key) || 0);
  if (count >= CONFIG.RATE_LIMIT_PER_MINUTE) {
    throw new AppError_('RATE_LIMITED', 'Too many requests. Try again shortly.', true);
  }
  cache.put(key, String(count + 1), 60);
}
