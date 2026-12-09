'use strict';
// Comportamento da API de dados sem banco. Os cenários com banco estão em integration.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { hashPassword } = require('../lib/passwords');
const { diffState, describeChanges } = require('../lib/audit');

process.env.AUTH_SESSION_SECRET = 'test-secret-with-at-least-thirty-two-characters';
process.env.PILOT_ADMIN_PASSWORD_HASH = hashPassword('senha-de-teste-123');
delete process.env.DATABASE_URL;
const auth = require('../api/auth-core');
const handler = require('../api/state');

async function request(method, body) {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; }, json(d) { this.data = d; return this; } };
  const cookie = auth.sessionCookie({ headers: {} }, { username: 'fernando' }).split(';')[0];
  await handler({ method, body, headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie } }, res);
  return res;
}

test('sem DATABASE_URL a API de dados responde 503 e o navegador usa rascunho local', async () => {
  const read = await request('GET');
  assert.equal(read.statusCode, 503);
  assert.equal(read.headers['Cache-Control'], 'no-store');
});

test('modo de apresentação recusa leituras e gravações', async () => {
  process.env.PILOT_PRESENTATION_MODE = '1';
  try {
    const read = await request('GET');
    const write = await request('PUT', { config: {}, employees: [], baseRevision: 0 });
    assert.equal(read.statusCode, 503);
    assert.equal(write.statusCode, 503);
    assert.equal(read.data.mode, 'presentation');
  } finally { delete process.env.PILOT_PRESENTATION_MODE; }
});

test('resumo da auditoria lista inclusões, alterações e remoções', () => {
  const changes = diffState(
    { employees: [{ id: '1', name: 'Ana', present: true }, { id: '2', name: 'Beto' }], fps: [], schedules: [] },
    { employees: [{ id: '1', name: 'Ana', present: false }, { id: '3', name: 'Caio' }], fps: [], schedules: [] }
  );
  assert.deepEqual(changes.employees, { added: ['Caio'], removed: ['Beto'], changed: ['Ana'] });
  assert.equal(describeChanges(changes), 'Funcionários: 1 incluído(s), 1 alterado(s), 1 removido(s)');
});
