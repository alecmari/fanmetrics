'use strict';

function jsonStringify(value) {
  if (value === undefined || value === null) return '{}';
  return JSON.stringify(value);
}

function jsonParse(text) {
  if (!text || typeof text !== 'string') return {};
  try {
    return JSON.parse(text);
  } catch (_) {
    return {};
  }
}

module.exports = { jsonStringify, jsonParse };
