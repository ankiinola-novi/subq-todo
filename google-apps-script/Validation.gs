/**
 * Request validation. Every value that reaches the sheet or an email call is
 * checked and normalized here. Task titles/descriptions are not part of the
 * protocol at all.
 */

function parseRequestBody_(e) {
  if (!e || !e.postData || typeof e.postData.contents !== 'string' || !e.postData.contents) {
    throw new AppError_('VALIDATION', 'Missing request body.', false);
  }
  var contents = e.postData.contents;
  if (contents.length > CONFIG.MAX_BODY_BYTES) {
    throw new AppError_('VALIDATION', 'Request body is too large.', false);
  }
  var envelope;
  try {
    envelope = JSON.parse(contents);
  } catch (error) {
    throw new AppError_('VALIDATION', 'Request body is not valid JSON.', false);
  }
  validateEnvelope_(envelope);
  return envelope;
}

function validateEnvelope_(envelope) {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
    throw new AppError_('VALIDATION', 'Request envelope must be an object.', false);
  }
  if (envelope.v !== 1) throw new AppError_('VALIDATION', 'Unsupported request version.', false);

  var ts = Number(envelope.ts);
  if (!isFinite(ts) || Math.floor(ts) !== ts || ts <= 0) {
    throw new AppError_('VALIDATION', 'Request timestamp is invalid.', false);
  }
  var nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - ts) > CONFIG.CLOCK_SKEW_SECONDS) {
    throw new AppError_('UNAUTHORIZED', 'Request timestamp is outside the allowed window.', false);
  }

  if (typeof envelope.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(envelope.nonce) || envelope.nonce.length > CONFIG.MAX_NONCE_LENGTH) {
    throw new AppError_('VALIDATION', 'Request nonce is invalid.', false);
  }
  if (typeof envelope.payload !== 'string' || !envelope.payload || envelope.payload.length > CONFIG.MAX_BODY_BYTES) {
    throw new AppError_('VALIDATION', 'Request payload is invalid.', false);
  }
  if (typeof envelope.sig !== 'string' || !/^[a-fA-F0-9]{64}$/.test(envelope.sig)) {
    throw new AppError_('VALIDATION', 'Request signature is malformed.', false);
  }
}

function parseAction_(envelope) {
  var data;
  try {
    data = JSON.parse(envelope.payload);
  } catch (error) {
    throw new AppError_('VALIDATION', 'Request payload is not valid JSON.', false);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new AppError_('VALIDATION', 'Request payload must be an object.', false);
  }
  return validateActionRequest_(data);
}

function validateActionRequest_(data) {
  var action = data.action;
  if (CONFIG.ACTIONS.indexOf(action) === -1) {
    throw new AppError_('VALIDATION', 'Unknown action.', false);
  }
  switch (action) {
    case 'register':
      return { action: action, params: validateRegister_(data) };
    case 'update':
      return { action: action, params: validateUpdate_(data) };
    case 'cancel':
      return { action: action, params: validateCancel_(data) };
    case 'cancelTask':
      return { action: action, params: validateCancelTask_(data) };
    case 'status':
      return { action: action, params: validateStatus_(data) };
    case 'testEmail':
    case 'health':
      assertAllowedKeys_(data, ['action']);
      return { action: action, params: {} };
    default:
      throw new AppError_('VALIDATION', 'Unknown action.', false);
  }
}

/**
 * Reject unknown fields. Besides catching mistakes, this guarantees that a
 * request carrying task titles or notes is refused instead of silently
 * accepted.
 */
function assertAllowedKeys_(data, allowed) {
  for (var key in data) {
    if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
    if (allowed.indexOf(key) === -1) {
      throw new AppError_('VALIDATION', 'Unexpected field in request.', false);
    }
  }
}

function validateReminderId_(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(value)) {
    throw new AppError_('VALIDATION', 'reminderId is invalid.', false);
  }
  return value;
}

function validateTaskRef_(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{4,80}$/.test(value)) {
    throw new AppError_('VALIDATION', 'taskRef is invalid.', false);
  }
  return value;
}

/**
 * Accepts ISO-8601 timestamps with an offset (the app always sends UTC "Z")
 * and normalizes to UTC. Rejects unparseable or implausible values.
 */
function normalizeUtcTimestamp_(value) {
  if (typeof value !== 'string' || !value) {
    throw new AppError_('VALIDATION', 'fireAtUtc must be an ISO timestamp.', false);
  }
  var ms = Date.parse(value);
  if (!isFinite(ms)) throw new AppError_('VALIDATION', 'fireAtUtc is not a valid date.', false);
  var year = new Date(ms).getUTCFullYear();
  if (year < 2000 || year > 2100) throw new AppError_('VALIDATION', 'fireAtUtc is outside the supported range.', false);
  return new Date(ms).toISOString();
}

function validateRegister_(data) {
  assertAllowedKeys_(data, ['action', 'reminderId', 'taskRef', 'fireAtUtc']);
  return {
    reminderId: validateReminderId_(data.reminderId),
    taskRef: validateTaskRef_(data.taskRef),
    fireAtUtc: normalizeUtcTimestamp_(data.fireAtUtc),
  };
}

function validateUpdate_(data) {
  assertAllowedKeys_(data, ['action', 'reminderId', 'fireAtUtc']);
  return {
    reminderId: validateReminderId_(data.reminderId),
    fireAtUtc: normalizeUtcTimestamp_(data.fireAtUtc),
  };
}

function validateCancel_(data) {
  assertAllowedKeys_(data, ['action', 'reminderId']);
  return { reminderId: validateReminderId_(data.reminderId) };
}

function validateCancelTask_(data) {
  assertAllowedKeys_(data, ['action', 'taskRef']);
  return { taskRef: validateTaskRef_(data.taskRef) };
}

function validateStatus_(data) {
  assertAllowedKeys_(data, ['action', 'taskRef']);
  return { taskRef: data.taskRef === undefined || data.taskRef === null ? null : validateTaskRef_(data.taskRef) };
}
