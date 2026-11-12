'use strict';

const { streamGenerateText } = require('../gemini');
const { synthesizeMulaw } = require('./tts');
const { spokenReply } = require('./spoken');

function splitSpokenSentences(buffer) {
  const text = String(buffer || '');
  const match = text.match(/^([\s\S]+?[.!?])\s+([\s\S]*)$/);
  if (!match) return { ready: '', rest: text };
  return { ready: match[1].trim(), rest: match[2] };
}

async function streamSpokenTurn({
  live,
  prompt,
  model,
  apiKey,
  onAudio,
  onText,
}) {
  const generation = live.generation;
  const controller = new AbortController();
  live.abortController = controller;
  let spoken = '';
  let pending = '';
  let flushChain = Promise.resolve();

  const flush = async (force = false) => {
    if (live.closed || live.generation !== generation || live.bargeIn) return;
    let piece = '';
    if (!force) {
      const parts = splitSpokenSentences(pending);
      if (!parts.ready) return;
      piece = parts.ready;
      pending = parts.rest;
    } else {
      piece = pending.trim();
      pending = '';
    }
    const text = spokenReply(piece);
    if (!text) return;
    spoken += (spoken ? ' ' : '') + text;
    if (onText) onText(text);
    await synthesizeMulaw({
      text,
      credentials: live.credentials || {},
      signal: controller.signal,
      onChunk: (chunk) => {
        if (live.closed || live.generation !== generation || live.bargeIn) return;
        onAudio(chunk);
      },
    });
  };

  const queueFlush = (force) => {
    flushChain = flushChain.then(() => flush(force)).catch(() => {});
    return flushChain;
  };

  try {
    await streamGenerateText({
      apiKey,
      model,
      fallbackModel: live.credentials?.fallback_model,
      prompt,
      temperature: 0.35,
      signal: controller.signal,
      onDelta: (delta) => {
        if (live.closed || live.generation !== generation || live.bargeIn) {
          controller.abort();
          return;
        }
        pending += delta;
        if (/[.!?]/.test(pending)) {
          queueFlush(false);
        }
      },
    });
    await queueFlush(true);
  } catch (error) {
    if (error.name === 'AbortError' || live.bargeIn || live.generation !== generation) {
      return { spoken, interrupted: true };
    }
    throw error;
  }
  return { spoken, interrupted: live.generation !== generation || live.bargeIn };
}

module.exports = { streamSpokenTurn, splitSpokenSentences };
