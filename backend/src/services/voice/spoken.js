'use strict';

function spokenReply(text) {
  return String(text || '')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 500);
}

function wantsHuman(text) {
  return /\b(human|agent|person|representative|manager|operator|real person|speak to someone|talk to someone)\b/i.test(String(text || ''));
}

function wantsCallback(text) {
  return /\b(call me back|callback|call back|later)\b/i.test(String(text || ''));
}

function wantsAppointment(text) {
  return /\b(book|appointment|schedule|showing|valuation|consult)\b/i.test(String(text || ''));
}

module.exports = { spokenReply, wantsHuman, wantsCallback, wantsAppointment };
