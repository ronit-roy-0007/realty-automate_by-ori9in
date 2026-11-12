'use strict';

const assert = require('node:assert/strict');
const { generateJson, parseModelJson, shouldFallback, shouldRetry } = require('../services/gemini');
const { rankFlashModels, resolveGenerationModels, shortModelName } = require('../services/geminiModels');

assert.equal(typeof generateJson, 'function');
assert.equal(typeof parseModelJson, 'function');

assert.deepEqual(parseModelJson('{"buying_intent":"buy"}'), { buying_intent: 'buy' });
assert.deepEqual(parseModelJson('```json\n{"a":1}\n```'), { a: 1 });
assert.deepEqual(parseModelJson('prefix {"ok":true} suffix'), { ok: true });
assert.equal(parseModelJson('not json at all'), null);
assert.equal(parseModelJson(''), null);

const quoted = parseModelJson('"{\\"reply\\":\\"hello\\"}"');
assert.equal(quoted.reply, 'hello');

assert.equal(shortModelName('models/gemini-flash-lite-latest'), 'gemini-flash-lite-latest');
const ranked = rankFlashModels([
  { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
  { name: 'models/gemini-2.5-flash-preview-tts', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-flash-lite-latest', supportedGenerationMethods: ['generateContent'] },
]);
assert.ok(ranked.every((item) => /flash/i.test(item.id)));
assert.ok(!ranked.some((item) => /tts|embed/i.test(item.id)));
assert.equal(ranked[0].id, 'gemini-flash-lite-latest');
const versionRank = rankFlashModels([
  { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
  { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
]);
assert.equal(versionRank[0].id, 'gemini-2.5-flash');

const prevModel = process.env.GEMINI_MODEL;
const prevFallback = process.env.GEMINI_FALLBACK_MODEL;
process.env.GEMINI_MODEL = '';
process.env.GEMINI_FALLBACK_MODEL = '';
assert.deepEqual(resolveGenerationModels(), []);
process.env.GEMINI_MODEL = 'flash-primary';
process.env.GEMINI_FALLBACK_MODEL = 'flash-fallback';
assert.deepEqual(resolveGenerationModels(), ['flash-primary', 'flash-fallback']);
assert.deepEqual(resolveGenerationModels('explicit-model'), ['explicit-model', 'flash-fallback']);
assert.deepEqual(resolveGenerationModels('explicit-model', 'vault-fallback'), ['explicit-model', 'vault-fallback']);
process.env.GEMINI_MODEL = prevModel;
process.env.GEMINI_FALLBACK_MODEL = prevFallback;

assert.equal(shouldFallback(503, 'GEMINI_HTTP'), true);
assert.equal(shouldFallback(undefined, 'GEMINI_EMPTY'), true);
assert.equal(shouldFallback(undefined, 'GEMINI_PARSE'), true);
assert.equal(shouldFallback(401, 'GEMINI_AUTH'), false);
assert.equal(shouldFallback(403, 'GEMINI_AUTH'), false);
assert.equal(shouldFallback(429, 'GEMINI_QUOTA'), true);
assert.equal(shouldFallback(400, 'GEMINI_AUTH'), false);
assert.equal(shouldFallback(404, 'GEMINI_HTTP'), true);
assert.equal(shouldRetry(503, 'GEMINI_HTTP'), true);
assert.equal(shouldRetry(429, 'GEMINI_QUOTA'), true);
assert.equal(shouldRetry(401, 'GEMINI_AUTH'), false);

process.env.DEMO_MODE = 'true';

async function run() {
  const prevDemo = process.env.DEMO_MODE;
  const prevPrimary = process.env.GEMINI_MODEL;
  const prevFb = process.env.GEMINI_FALLBACK_MODEL;
  process.env.DEMO_MODE = 'false';
  process.env.GEMINI_MODEL = '';
  process.env.GEMINI_FALLBACK_MODEL = '';
  let unsetErr = null;
  try {
    await generateJson({ apiKey: 'test-key', prompt: 'Extract facts.' });
  } catch (error) {
    unsetErr = error;
  }
  assert.equal(unsetErr && unsetErr.code, 'GEMINI_MODEL_UNSET');
  process.env.DEMO_MODE = prevDemo || 'true';
  process.env.GEMINI_MODEL = prevPrimary;
  process.env.GEMINI_FALLBACK_MODEL = prevFb;

  const extracted = await generateJson({
    apiKey: 'demo',
    prompt: 'Extract facts.\nCustomer text: I want to buy a 3 bedroom in Dallas within 30 days, budget 400000 to 450000.',
  });
  assert.equal(extracted.buying_intent, 'buy');
  assert.equal(extracted.preferred_location, 'Dallas');
  assert.equal(extracted.bedrooms, 3);

  const sellExtracted = await generateJson({
    apiKey: 'demo',
    prompt: `${'Map "I want to sell my house" to lead_intent=SELL, "looking to rent" to RENT, "landlord / list my rental" to RENT_OUT'}\nCustomer text: I want to sell my 4 bedroom house in Dallas, worth about 520000, ready to list within 30 days.`,
  });
  assert.equal(sellExtracted.lead_intent, 'SELL');
  assert.equal(sellExtracted.buying_intent, 'sell');

  const landlordExtracted = await generateJson({
    apiKey: 'demo',
    prompt: 'Customer text: I am a landlord and want to rent out my Dallas house for 2800 a month.',
  });
  assert.equal(landlordExtracted.lead_intent, 'RENT_OUT');

  const conversation = await generateJson({
    apiKey: 'demo',
    prompt: 'You are the helpful real-estate assistant. Return JSON: {"reply":"...","escalate":false}',
  });
  assert.equal(typeof conversation.reply, 'string');
  assert.ok(conversation.reply.length > 0);
  assert.equal(conversation.escalate, false);
  console.log('Gemini service import and parse tests passed');
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
