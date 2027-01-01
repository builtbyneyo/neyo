import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { createNeyoServer } from '../server/index.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
}
function close(server) {
  return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
}
function request(port, method, path) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('proxy allowlist, auth forwarding, redaction, traversal', async () => {
  const secret = randomBytes(24).toString('hex');
  const records = [];
  const upstream = http.createServer((req, res) => {
    records.push({ method: req.method, url: req.url, headers: req.headers });
    const url = new URL(req.url, 'http://127.0.0.1');
    req.resume();
    if (url.pathname !== '/v1/health' && req.headers.authorization !== `Bearer ${secret}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }
    let status = 200;
    let payload;
    if (url.pathname === '/v1/health') payload = { status: 'ok' };
    else if (url.pathname === '/v1/models') payload = { data: [], secret };
    else if (url.pathname === '/api/sessions') payload = { sessions: [] };
    else { status = 404; payload = { error: 'not found' }; }
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await listen(upstream);
  const upstreamPort = upstream.address().port;
  const app = createNeyoServer({ hermesBaseUrl: `http://127.0.0.1:${upstreamPort}`, hermesApiKey: secret });
  await listen(app);
  const port = app.address().port;
  const seen = [];
  const call = async (method, path) => {
    const r = await request(port, method, path);
    seen.push(r);
    return r;
  };
  try {
    const root = await call('GET', '/');
    assert.equal(root.status, 200);
    assert.match(root.headers['content-type'] ?? '', /text\/html/);
    assert.ok(root.headers['content-security-policy']);
    assert.match(root.body, /<html/i);

    const health = await call('GET', '/hermes/v1/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).status, 'ok');

    records.length = 0;
    const sessions = await call('GET', '/hermes/api/sessions?limit=2');
    assert.equal(sessions.status, 200);
    assert.equal(records.length, 1);
    assert.equal(records[0].method, 'GET');
    assert.ok(records[0].url.startsWith('/api/sessions?'));
    assert.ok(records[0].url.includes('limit=2'));
    assert.equal(records[0].headers.authorization, `Bearer ${secret}`);

    const models = await call('GET', '/hermes/v1/models');
    assert.equal(models.status, 200);
    assert.ok(models.body.includes('[redacted]'));

    const before = records.length;
    for (const [method, path] of [
      ['GET', '/hermes/api/config'],
      ['POST', '/hermes/v1/chat/completions'],
      ['DELETE', '/hermes/api/sessions'],
      ['GET', '/hermes/v1/health/detailed'],
      ['GET', '/hermes/api/sessions/abc/chat'],
      ['GET', '/hermes/api/sessions/..%2f..%2fapi%2fconfig'],
      ['GET', '/hermes/%2e%2e/x'],
    ]) {
      const r = await call(method, path);
      assert.ok(r.status === 403 || r.status === 404, `${method} ${path} -> ${r.status}`);
    }
    assert.equal(records.length, before);

    for (const path of ['/..%2fpackage.json', '/%2e%2e/config.json']) {
      const r = await call('GET', path);
      assert.ok([400, 403, 404].includes(r.status), `${path} -> ${r.status}`);
    }

    for (const r of seen) {
      assert.ok(!r.body.includes(secret), 'secret in body');
      for (const value of Object.values(r.headers)) assert.ok(!String(value).includes(secret), 'secret in header');
    }
  } finally {
    await close(app);
    await close(upstream);
  }
});
