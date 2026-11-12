'use strict';

const MULAW_BIAS = 0x84;
const MULAW_CLIP = 32635;
const MULAW_ENCODE = [
  0, 0, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3,
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
];

function mulawByteToPcm16(muLaw) {
  const inverted = (~muLaw) & 0xff;
  const sign = inverted & 0x80;
  const exponent = (inverted >> 4) & 0x07;
  const mantissa = inverted & 0x0f;
  let sample = ((mantissa << 3) + MULAW_BIAS) << exponent;
  sample -= MULAW_BIAS;
  return sign ? -sample : sample;
}

function pcm16ToMulawByte(sample) {
  let sign = (sample >> 8) & 0x80;
  if (sign) sample = -sample;
  if (sample > MULAW_CLIP) sample = MULAW_CLIP;
  sample += MULAW_BIAS;
  const exponent = MULAW_ENCODE[(sample >> 7) & 0xff];
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

function mulawToPcm16(buffer) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const out = Buffer.alloc(src.length * 2);
  for (let i = 0; i < src.length; i += 1) {
    out.writeInt16LE(mulawByteToPcm16(src[i]), i * 2);
  }
  return out;
}

function pcm16ToMulaw(buffer) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const count = Math.floor(src.length / 2);
  const out = Buffer.alloc(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = pcm16ToMulawByte(src.readInt16LE(i * 2));
  }
  return out;
}

function rmsPcm16(buffer) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const count = Math.floor(src.length / 2);
  if (!count) return 0;
  let sum = 0;
  for (let i = 0; i < count; i += 1) {
    const sample = src.readInt16LE(i * 2);
    sum += sample * sample;
  }
  return Math.sqrt(sum / count);
}

function encodeWavPcm16(pcm16, sampleRate = 8000) {
  const data = Buffer.isBuffer(pcm16) ? pcm16 : Buffer.from(pcm16);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function chunkMulaw(buffer, frameBytes = 160) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const frames = [];
  for (let offset = 0; offset < src.length; offset += frameBytes) {
    frames.push(src.subarray(offset, Math.min(offset + frameBytes, src.length)));
  }
  return frames;
}

function hermite(y0, y1, y2, y3, mu) {
  const mu2 = mu * mu;
  const a0 = -0.5 * y0 + 1.5 * y1 - 1.5 * y2 + 0.5 * y3;
  const a1 = y0 - 2.5 * y1 + 2 * y2 - 0.5 * y3;
  const a2 = -0.5 * y0 + 0.5 * y2;
  const a3 = y1;
  return (a0 * mu * mu2) + (a1 * mu2) + (a2 * mu) + a3;
}

function resamplePcm16(buffer, fromRate, toRate) {
  const src = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const inSamples = Math.floor(src.length / 2);
  if (!inSamples) return Buffer.alloc(0);
  if (fromRate === toRate) return Buffer.from(src.subarray(0, inSamples * 2));
  const ratio = fromRate / toRate;
  const outSamples = Math.max(1, Math.round(inSamples / ratio));
  const out = Buffer.alloc(outSamples * 2);
  const sampleAt = (index) => {
    const clamped = Math.max(0, Math.min(inSamples - 1, index));
    return src.readInt16LE(clamped * 2);
  };
  for (let i = 0; i < outSamples; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const y0 = sampleAt(idx - 1);
    const y1 = sampleAt(idx);
    const y2 = sampleAt(idx + 1);
    const y3 = sampleAt(idx + 2);
    const interpolated = hermite(y0, y1, y2, y3, frac);
    const clipped = Math.max(-32768, Math.min(32767, Math.round(interpolated)));
    out.writeInt16LE(clipped, i * 2);
  }
  return out;
}

function upsample8kTo16k(pcm8k) {
  return resamplePcm16(pcm8k, 8000, 16000);
}

function downsampleTo8k(pcm, fromRate) {
  return resamplePcm16(pcm, fromRate, 8000);
}

module.exports = {
  mulawToPcm16,
  pcm16ToMulaw,
  rmsPcm16,
  encodeWavPcm16,
  chunkMulaw,
  mulawByteToPcm16,
  pcm16ToMulawByte,
  resamplePcm16,
  upsample8kTo16k,
  downsampleTo8k,
};
