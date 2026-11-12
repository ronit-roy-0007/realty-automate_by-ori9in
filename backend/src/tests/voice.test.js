'use strict';

const assert = require('node:assert/strict');
const { mulawToPcm16, pcm16ToMulaw, rmsPcm16, encodeWavPcm16, chunkMulaw, pcm16ToMulawByte, mulawByteToPcm16, resamplePcm16, upsample8kTo16k } = require('../services/voice/audio');
const { spokenReply, wantsHuman, wantsCallback, pushInbound, takeUtterance, createLiveSession, getLiveSession, dropLiveSession, interruptGeneration, enqueuePendingTurn, takePendingTurn } = require('../services/voice/session');
const { mergeVoiceCredentials } = require('../services/credentials');
const { parseFluxMessage } = require('../services/voice/stt');
const { splitSpokenSentences } = require('../services/voice/pipeline');
const { twimlGather, twimlHangup, twimlStream, xmlEscape } = require('../services/messaging');
const fs = require('node:fs');
const path = require('node:path');
const sessionSrc = fs.readFileSync(path.join(__dirname, '../services/voice/session.js'), 'utf8');
assert.match(sessionSrc, /jsonb_build_object\('call_sid',\$3::text\)/);

const sample = 1234;
const mu = pcm16ToMulawByte(sample);
const back = mulawByteToPcm16(mu);
assert.ok(Math.abs(back - sample) < 200);

const pcm = Buffer.alloc(320);
for (let i = 0; i < 160; i += 1) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 8000), i * 2);
const encoded = pcm16ToMulaw(pcm);
assert.equal(encoded.length, 160);
const decoded = mulawToPcm16(encoded);
assert.equal(decoded.length, 320);
assert.ok(rmsPcm16(decoded) > 100);

const wav = encodeWavPcm16(pcm, 8000);
assert.equal(wav.subarray(0, 4).toString(), 'RIFF');
assert.equal(wav.subarray(8, 12).toString(), 'WAVE');

const frames = chunkMulaw(Buffer.alloc(400, 0xff), 160);
assert.equal(frames.length, 3);
assert.equal(frames[0].length, 160);
assert.equal(frames[2].length, 80);

const tone8k = Buffer.alloc(1600);
for (let i = 0; i < 800; i += 1) tone8k.writeInt16LE(Math.round(Math.sin(i / 8) * 12000), i * 2);
const up = upsample8kTo16k(tone8k);
assert.equal(up.length, 3200);
const down = resamplePcm16(up, 16000, 8000);
assert.equal(down.length, 1600);
assert.ok(rmsPcm16(down) > 100);

const fluxTurn = parseFluxMessage(JSON.stringify({
  type: 'EndOfTurn',
  event: 'EndOfTurn',
  transcript: 'I want to buy in Dallas',
  end_of_turn_confidence: 0.92,
}));
assert.equal(fluxTurn.transcript, 'I want to buy in Dallas');
assert.equal(fluxTurn.confidence, 0.92);
assert.match(String(fluxTurn.event), /EndOfTurn/i);
assert.equal(parseFluxMessage('not-json'), null);

assert.match(spokenReply('Hello\n\nthere   now'), /Hello there now/);
assert.deepEqual(splitSpokenSentences('Hello there. What city?'), { ready: 'Hello there.', rest: 'What city?' });
assert.deepEqual(splitSpokenSentences('still speaking'), { ready: '', rest: 'still speaking' });
assert.equal(wantsHuman('I want to speak to an agent'), true);
assert.equal(wantsHuman('I want to buy a house'), false);
assert.equal(wantsCallback('please call me back later'), true);

const gather = twimlGather({ prompt: 'How can I help?', action: 'https://example.invalid/gather' });
assert.match(gather, /<Gather/);
assert.match(gather, /bargeIn="true"/);
assert.match(gather, /How can I help/);
assert.match(twimlHangup('Goodbye'), /<Hangup\/>/);
assert.match(twimlStream({ streamUrl: 'wss://example.invalid/stream', greeting: 'Hi', parameters: { tenantId: 'abc' } }), /<Stream/);
assert.equal(xmlEscape('<hi>'), '&lt;hi&gt;');

const live = createLiveSession({
  tenantId: '00000000-0000-4000-8000-000000000001',
  callSid: 'CA_test_interrupt',
  from: '+12145550100',
  to: '+12145550999',
  direction: 'inbound',
});
assert.equal(getLiveSession('CA_test_interrupt').callSid, 'CA_test_interrupt');

live.speaking = true;
live.utteranceStartedAt = Date.now() - 250;
live.abortController = { abort() { live._aborted = true; } };
const loud = pcm16ToMulaw(pcm).toString('base64');
const barged = pushInbound(live, loud);
assert.equal(barged.bargeIn, true);
assert.equal(live._aborted, true);
assert.equal(live.generation, 1);
interruptGeneration(live);
assert.equal(live.generation, 2);
enqueuePendingTurn(live, 'I want to buy in Dallas');
enqueuePendingTurn(live, '');
assert.equal(takePendingTurn(live), 'I want to buy in Dallas');
assert.equal(takePendingTurn(live), '');
const utterance = takeUtterance(live);
assert.ok(utterance.length > 0);
dropLiveSession('CA_test_interrupt');
assert.equal(getLiveSession('CA_test_interrupt'), null);

const merged = mergeVoiceCredentials({
  gemini: { api_key: 'g1', model: 'flash-from-vault' },
  deepgram: { api_key: 'dg1' },
  eleven: { api_key: 'el1', voice_id: 'voice-1', model: 'eleven_flash_v2_5' },
});
assert.equal(merged.gemini_api_key, 'g1');
assert.equal(merged.model, 'flash-from-vault');
assert.equal(merged.deepgram_api_key, 'dg1');
assert.equal(merged.elevenlabs_api_key, 'el1');

console.log('Voice audio, TwiML and interruption unit tests passed');
