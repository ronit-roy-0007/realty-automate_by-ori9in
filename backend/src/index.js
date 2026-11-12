'use strict';

require('./env');
const { validateEnv } = require('./env');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const webhooks = require('./routes/webhooks');
const { router: dashboard } = require('./routes/dashboard');
const { checkPostgres } = require('./services/health');

const http = require('node:http');
const app = express();
const port = Number(process.env.PORT || 3001);
const testMode = process.env.NODE_ENV === 'test';
const production = String(process.env.NODE_ENV || '').toLowerCase() === 'production';
const corsOrigin = process.env.CORS_ORIGIN;
const corsAllowed = !corsOrigin || corsOrigin === 'true'
  ? (production ? false : true)
  : corsOrigin.split(',').map((item) => item.trim()).filter(Boolean);

app.set('trust proxy', 1);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: corsAllowed, credentials: true }));
app.use(express.json({
  limit: '1mb',
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use(express.urlencoded({
  extended: true,
  verify: (req, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));
app.use('/widget', express.static(path.join(__dirname, '../public')));

if (!testMode) {
  app.use('/webhooks', rateLimit({ windowMs: 60_000, max: 120, standardHeaders: true, legacyHeaders: false }));
  app.use('/api/auth/login', rateLimit({ windowMs: 15 * 60_000, max: 20, standardHeaders: true, legacyHeaders: false }));
  app.use('/api', rateLimit({ windowMs: 60_000, max: 300, standardHeaders: true, legacyHeaders: false }));
}

app.get('/health', async (_req, res) => {
  const postgres = await checkPostgres();
  const database = postgres.status === 'operational';
  const payload = {
    ok: database,
    service: 'aether-realty-api',
    database,
    demo_mode: String(process.env.DEMO_MODE || '').toLowerCase() === 'true',
    postgresql: postgres,
  };
  if (!database) return res.status(503).json(payload);
  res.json(payload);
});
app.use('/webhooks', webhooks);
app.use('/api', dashboard);

const dist = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(path.join(dist, 'index.html'))) {
  app.use(express.static(dist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/webhooks') || req.path.startsWith('/uploads') || req.path.startsWith('/health')) {
      return next();
    }
    res.sendFile(path.join(dist, 'index.html'));
  });
}

app.use((err, _req, res, _next) => {
  const status = err.status || (String(err.message || '').includes('duplicate') ? 409 : 500);
  const safe = status < 500 ? err.message : 'Internal server error';
  if (status >= 500) console.error(err);
  res.status(status).json({ error: safe });
});

if (require.main === module) {
  const envState = validateEnv();
  for (const warning of envState.warnings) console.warn(`ENV warning: ${warning}`);
  const { startFollowupWorker } = require('./services/followupWorker');
  const { startOutboundCallWorker } = require('./services/voice/outbound');
  const { attachVoiceStream } = require('./services/voice/stream');
  const server = http.createServer(app);
  attachVoiceStream(server);
  server.listen(port, '0.0.0.0', () => {
    console.log(`Aether Realty API listening on ${port}`);
    console.log(`demo_mode=${envState.demoMode} production=${envState.production}`);
    startFollowupWorker();
    startOutboundCallWorker();
  });
}

module.exports = app;
