#!/usr/bin/env node
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evaluateQuotaGuard,
  readCodexQuotaSnapshot,
  readCospanConfig,
  readQuotaPolicy,
  readRecentCodexJobs,
  writeCospanConfig,
  writeQuotaPolicy,
} from '../../scripts/check-quota.mjs';

const DECK_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(DECK_DIR, 'public');
const ASSETS_DIR = path.resolve(DECK_DIR, '..', '..', 'assets');
const BIND_HOST = '127.0.0.1';
const MAX_BODY_BYTES = 32 * 1024;

function sendResponse(res, status, contentType, body) {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendJson(res, status, payload) {
  sendResponse(res, status, 'application/json; charset=utf-8', JSON.stringify(payload));
}

function isAuthorized(req, url, expectedToken) {
  if (req.method === 'GET' || !expectedToken) return true;
  const headerTok = req.headers['x-sidecar-token'];
  const provided = Array.isArray(headerTok)
    ? headerTok[0]
    : headerTok || url.searchParams.get('token');
  return provided === expectedToken;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function buildStatePayload() {
  const quota = readCodexQuotaSnapshot();
  const cospanConfig = readCospanConfig();
  const policy = readQuotaPolicy();
  const guard = evaluateQuotaGuard({ quota, cospanConfig, policy, consumeBypass: false });
  const recentJobs = readRecentCodexJobs(5);
  return {
    ok: true,
    serverTime: new Date().toISOString(),
    quota,
    cospanConfig: { model: cospanConfig.model, effort: cospanConfig.effort },
    policy,
    guard,
    recentJobs,
  };
}

export function startDeckServer({ port, token, quiet = false } = {}) {
  const listenPort =
    port !== undefined ? Number(port) : Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
  const expectedToken =
    token !== undefined
      ? String(token || '')
      : String(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || '');

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', `http://${BIND_HOST}`);
      if (!isAuthorized(req, url, expectedToken)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        const html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
        sendResponse(res, 200, 'text/html; charset=utf-8', html);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/logo.svg') {
        const logoPath = path.join(ASSETS_DIR, 'logo.svg');
        if (fs.existsSync(logoPath)) {
          sendResponse(res, 200, 'image/svg+xml; charset=utf-8', fs.readFileSync(logoPath, 'utf8'));
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/state') {
        sendJson(res, 200, buildStatePayload());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/config') {
        const body = await readJsonBody(req);
        writeCospanConfig({ model: body.model, effort: body.effort });
        sendJson(res, 200, buildStatePayload());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/policy') {
        const body = await readJsonBody(req);
        writeQuotaPolicy(body);
        sendJson(res, 200, buildStatePayload());
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || 'Internal server error' });
    }
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(listenPort, BIND_HOST, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
      if (!quiet) {
        process.stdout.write(`[sidecar] listening on ${BIND_HOST}:${actualPort}\n`);
      }
      resolve({
        server,
        host: BIND_HOST,
        port: actualPort,
        url: `http://${BIND_HOST}:${actualPort}`,
        close: () =>
          new Promise((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });
}

async function runSelfTest() {
  const started = await startDeckServer({ port: 0, token: 'test-tok', quiet: true });
  try {
    const htmlRes = await fetch(`${started.url}/`);
    if (htmlRes.status !== 200) throw new Error(`GET / returned ${htmlRes.status}`);

    const stateRes = await fetch(`${started.url}/api/state`);
    const state = await stateRes.json();
    if (!state.ok || !state.guard || !state.policy) {
      throw new Error('GET /api/state missing expected fields');
    }

    const unauth = await fetch(`${started.url}/api/policy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    if (unauth.status !== 401) throw new Error(`Expected 401 without token, got ${unauth.status}`);

    const authOk = await fetch(`${started.url}/api/policy`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': 'test-tok' },
      body: JSON.stringify({ warnThreshold: state.policy.warnThreshold }),
    });
    if (authOk.status !== 200) throw new Error(`Expected 200 with token, got ${authOk.status}`);

    console.log(
      JSON.stringify(
        {
          test: 'PASS',
          quotaFound: state.quota.found,
          rem5h: state.quota.primary?.remainingPercent ?? null,
          rem7d: state.quota.secondary?.remainingPercent ?? null,
          credits: state.quota.credits?.balance ?? null,
          guardAction: state.guard.action,
          model: state.cospanConfig.model,
          effort: state.cospanConfig.effort,
          recentJobsCount: state.recentJobs.length,
        },
        null,
        2
      )
    );
  } finally {
    await started.close();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--test')) {
    await runSelfTest();
  } else {
    const started = await startDeckServer();
    const shutdown = () => {
      void started.close().then(() => {
        process.exitCode = 0;
      });
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  }
}
