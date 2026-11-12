'use strict';

const crypto = require('node:crypto');

function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const { timeout, signal, ...rest } = options;
  const ms = Number(timeout || timeoutMs || 15000);
  const controller = new AbortController();
  const timer = setTimeout(() => {
    const err = new Error(`Request timed out after ${ms}ms`);
    err.code = 'FETCH_TIMEOUT';
    err.name = 'AbortError';
    controller.abort(err);
  }, Math.max(250, ms));
  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer);
      controller.abort(signal.reason);
    } else {
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        controller.abort(signal.reason);
      }, { once: true });
    }
  }
  return fetch(url, { ...rest, signal: controller.signal }).finally(() => clearTimeout(timer));
}

function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, Math.max(0, Number(ms) || 0));
    if (!signal) return;
    const onAbort = () => {
      clearTimeout(timer);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

module.exports = { fetchWithTimeout, timingSafeEqualString, sleep };
