'use strict';

const os = require('os');

const DEVICE_LABEL_MAX = 64;
const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function normalizeDeviceLabel(label, fallback = os.hostname()) {
  const raw = typeof label === 'string' && label.trim() ? label : fallback;
  const normalized = String(raw || 'This device').normalize('NFC').trim();
  const clean = CONTROL_CHAR_RE.test(normalized) ? 'This device' : normalized;
  return clean.slice(0, DEVICE_LABEL_MAX) || 'This device';
}

function readDeviceIdentity(deviceKeyStore) {
  try {
    const identity = deviceKeyStore && typeof deviceKeyStore.getIdentity === 'function'
      ? deviceKeyStore.getIdentity()
      : null;
    if (!identity || typeof identity !== 'object') return null;
    return {
      deviceId: typeof identity.deviceId === 'string' ? identity.deviceId : null,
      deviceLabel: normalizeDeviceLabel(identity.deviceLabel || 'This device'),
      signPub: typeof identity.signPub === 'string' ? identity.signPub : null,
      sealPub: typeof identity.sealPub === 'string' ? identity.sealPub : null,
    };
  } catch (_) {
    return null;
  }
}

function readActiveEpoch(deviceKeyStore) {
  try {
    const epoch = deviceKeyStore && typeof deviceKeyStore.getActiveEpoch === 'function'
      ? deviceKeyStore.getActiveEpoch()
      : null;
    return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : 0;
  } catch (_) {
    return 0;
  }
}

module.exports = {
  DEVICE_LABEL_MAX,
  normalizeDeviceLabel,
  readActiveEpoch,
  readDeviceIdentity,
};
