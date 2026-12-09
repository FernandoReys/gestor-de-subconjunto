'use strict';
// Testes de integração da API com PostgreSQL real (esquema + todas as migrações).
// Rodam quando TEST_DATABASE_URL aponta para um banco local descartável; o CI sobe um.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createSql } = require('./helpers/pg-sql');
const db = require('../lib/db');
const { hashPassword } = require('../lib/passwords');

const url = process.env.TEST_DATABASE_URL;
const ADMIN_PASSWORD = 'senha-inicial-de-teste';
process.env.AUTH_SESSION_SECRET = 'test-secret-with-at-least-thirty-two-characters';
process.env.PILOT_ADMIN_PASSWORD_HASH = hashPassword(ADMIN_PASSWORD);
delete process.env.PILOT_PRESENTATION_MODE;
delete process.env.DATABASE_URL;

const handlers = { auth: require('../api/auth'), state: require('../api/state'), users: require('../api/users'), audit: require('../api/audit') };
let sql;

async function call(name, method, { body, cookie = '', ip = '10.0.0.1', query = '' } = {}) {
  const res = {
    statusCode: 200, headers: {}, data: undefined,
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.data = value; return this; }
  };
  const req = { method, body, url: `/api/${name}.js${query}`, headers: { host: 'localhost:3000', origin: 'http://localhost:3000', cookie, 'x-real-ip': ip } };
  await handlers[name](req, res);
  res.cookie = (res.headers['Set-Cookie'] || '').split(';')[0];
  return res;
}

async function login(username, password, ip) {
  const res = await call('auth', 'POST', { body: { username, password }, ip });
  assert.equal(res.statusCode, 200, JSON.stringify(res.data));
  return res.cookie;
}

const uuid = () => crypto.randomUUID();
const shiftA = { id: '00000000-0000-4000-8000-000000000001', name: 'Turno A', start: '14:00', end: '21:54' };

async function state(cookie) {
  const res = await call('state', 'GET', { cookie });
  assert.equal(res.statusCode, 200, JSON.stringify(res.data));
  return res.data;
}

async function save(cookie, body) {
  const current = body.baseRevision === undefined ? (await state(cookie)).revision : body.baseRevision;
  return call('state', 'PUT', { cookie, body: { generated: false, ...body, baseRevision: current } });
}

test('API com PostgreSQL real', { skip: !url && 'defina TEST_DATABASE_URL (PostgreSQL local) para rodar' }, async t => {
  sql = createSql(url);
  await sql.reset();
  db.setSqlForTests(sql);
  t.after(async () => { db.setSqlForTests(null); await sql.end(); });

  let admin, assistant, viewer, assistantId;

  await t.test('primeira entrada cria o Administrador inicial a partir das variáveis de ambiente', async () => {
    assert.equal((await call('auth', 'POST', { body: { username: 'fernando', password: 'errada' } })).statusCode, 401);
    admin = await login('fernando', ADMIN_PASSWORD);
    const me = await call('auth', 'GET', { cookie: admin });
    assert.deepEqual([me.data.username, me.data.role], ['fernando', 'Administrador']);
    const [row] = await sql`SELECT count(*)::int AS n FROM users`;
    assert.equal(row.n, 1);
  });

  await t.test('Administrador cria contas e as regras de senha e usuário são aplicadas', async () => {
    const weak = await call('users', 'POST', { cookie: admin, body: { username: 'ana', displayName: 'Ana', role: 'Assistente', password: 'curta' } });
    assert.equal(weak.statusCode, 400);
    const badName = await call('users', 'POST', { cookie: admin, body: { username: 'Ana Souza', displayName: 'Ana', role: 'Assistente', password: 'senha-da-ana-123' } });
    assert.equal(badName.statusCode, 400);
    const created = await call('users', 'POST', { cookie: admin, body: { username: 'ana', displayName: 'Ana Souza', role: 'Assistente', password: 'senha-da-ana-123' } });
    assert.equal(created.statusCode, 201);
    assistantId = created.data.user.id;
    assert.equal(created.data.user.password_hash, undefined);
    const duplicate = await call('users', 'POST', { cookie: admin, body: { username: 'ANA', displayName: 'Outra', role: 'Assistente', password: 'senha-da-ana-123' } });
    assert.equal(duplicate.statusCode, 409);
    assert.equal((await call('users', 'POST', { cookie: admin, body: { username: 'beto', displayName: 'Beto Lima', role: 'Visualização', password: 'senha-do-beto-123' } })).statusCode, 201);
    assistant = await login('ana', 'senha-da-ana-123');
    viewer = await login('beto', 'senha-do-beto-123');
    const list = await call('users', 'GET', { cookie: admin });
    assert.deepEqual(list.data.users.map(u => u.username).sort(), ['ana', 'beto', 'fernando']);
  });

  await t.test('somente Administrador gerencia contas e lê a auditoria', async () => {
    assert.equal((await call('users', 'GET', { cookie: assistant })).statusCode, 403);
    assert.equal((await call('users', 'GET', { cookie: viewer })).statusCode, 403);
    assert.equal((await call('audit', 'GET', { cookie: assistant })).statusCode, 403);
    assert.equal((await call('users', 'GET')).statusCode, 401);
  });

  const employee = { id: uuid(), name: 'Maria Silva', sector: 'Subconjunto', role: 'Operador', present: true, allowed: ['20', '30'], fixed: '', initial: '' };

  await t.test('Visualização lê, mas não grava', async () => {
    const data = await state(viewer);
    assert.equal(data.revision, 0);
    const res = await save(viewer, { config: { shifts: [shiftA] }, employees: [employee] });
    assert.equal(res.statusCode, 403);
  });

  await t.test('Assistente grava funcionários; a auditoria registra quem e o quê', async () => {
    const res = await save(assistant, { config: { shifts: [shiftA] }, employees: [employee] });
    assert.equal(res.statusCode, 200, JSON.stringify(res.data));
    assert.equal(res.data.revision, 1);
    const log = await call('audit', 'GET', { cookie: admin });
    const entry = log.data.entries.find(e => e.action === 'state.save');
    assert.equal(entry.actor, 'Ana Souza');
    assert.match(entry.summary, /Funcionários: 1 incluído/);
    assert.deepEqual(entry.details.employees.added, ['Maria Silva']);
    assert.ok(log.data.entries.some(e => e.action === 'user.create' && e.actor === 'fernando'));
  });

  await t.test('Assistente não altera setores, turnos nem limpa escalas', async () => {
    const shiftB = { id: uuid(), name: 'Turno B', start: '06:00', end: '13:54' };
    assert.equal((await save(assistant, { config: { shifts: [shiftA, shiftB] }, employees: [employee] })).statusCode, 403);
    assert.equal((await save(assistant, { config: { shifts: [shiftA] }, employees: [employee], operation: 'clearSchedules' })).statusCode, 403);
    assert.equal((await save(admin, { config: { shifts: [shiftA, shiftB] }, employees: [employee] })).statusCode, 200);
  });

  await t.test('gravação a partir de dados desatualizados é rejeitada com 409', async () => {
    const { revision } = await state(admin);
    assert.equal((await save(admin, { config: { shifts: [shiftA] }, employees: [employee], baseRevision: revision })).statusCode, 200);
    const missing = await call('state', 'PUT', { cookie: assistant, body: { config: { shifts: [shiftA] }, employees: [] } });
    assert.equal(missing.statusCode, 409);
    const stale = await save(assistant, { config: { shifts: [shiftA] }, employees: [], baseRevision: revision });
    assert.equal(stale.statusCode, 409);
    assert.equal((await state(admin)).employees.length, 1, 'o funcionário não pode ter sido apagado');
  });

  await t.test('recriar turno e FP com o mesmo nome não trava o salvamento', async () => {
    const fp = { id: uuid(), fp: 'FP-100', name: 'Bolsa', market: 'Nacional', variation: 'Padrão', revision: '1', stations: [{ id: '20', name: 'BSD', requiredCount: 1 }] };
    assert.equal((await save(admin, { config: { shifts: [shiftA, { id: uuid(), name: 'Turno C', start: '06:00', end: '13:00' }], fps: [fp] }, employees: [employee] })).statusCode, 200);
    const recreated = await save(admin, { config: { shifts: [shiftA, { id: uuid(), name: 'Turno C', start: '06:00', end: '13:00' }], fps: [{ ...fp, id: uuid() }] }, employees: [employee] });
    assert.equal(recreated.statusCode, 200, JSON.stringify(recreated.data));
  });

  await t.test('escala salva volta com data AAAA-MM-DD e autoria', async () => {
    const current = await state(assistant);
    const fp = current.config.fps[0];
    const schedule = {
      id: uuid(), date: '2026-12-01', shift: 'Turno A', fpId: fp.id, fp: fp.fp, product: fp.name, status: 'Pronta', notes: '',
      createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
      snapshot: { rows: [], positions: [], employees: [], organizers: [] }
    };
    const res = await save(assistant, { config: { ...current.config, history: [schedule] }, employees: current.employees });
    assert.equal(res.statusCode, 200, JSON.stringify(res.data));
    const [saved] = (await state(assistant)).config.history;
    assert.equal(saved.date, '2026-12-01');
    assert.equal(saved.createdBy, 'Ana Souza');
    // Reenviar o que veio do servidor continua válido.
    const again = await state(assistant);
    assert.equal((await save(assistant, { config: again.config, employees: again.employees })).statusCode, 200);
  });

  await t.test('validações continuam rejeitando dados inválidos', async () => {
    const bad = await save(admin, { config: { shifts: [shiftA] }, employees: [{ ...employee, sector: 'Inexistente' }] });
    assert.equal(bad.statusCode, 400);
    const config = { shifts: [shiftA], extraPosts: [{ id: '80', name: 'Apoio', employeeId: employee.id }, { id: '90', name: 'Embalagem', employeeId: employee.id }] };
    assert.equal((await save(admin, { config, employees: [employee] })).statusCode, 400);
  });

  await t.test('desativar conta, trocar papel e sair encerram as sessões', async () => {
    const adminRow = (await call('users', 'GET', { cookie: admin })).data.users.find(u => u.username === 'fernando');
    const lastAdmin = await call('users', 'PATCH', { cookie: admin, body: { id: adminRow.id, role: 'Assistente' } });
    assert.equal(lastAdmin.statusCode, 409);
    const disabled = await call('users', 'PATCH', { cookie: admin, body: { id: assistantId, active: false } });
    assert.equal(disabled.statusCode, 200);
    assert.equal((await call('auth', 'GET', { cookie: assistant })).statusCode, 401);
    assert.equal((await call('auth', 'POST', { body: { username: 'ana', password: 'senha-da-ana-123' }, ip: '10.0.0.9' })).statusCode, 401);
    const out = await call('auth', 'DELETE', { cookie: viewer });
    assert.match(out.headers['Set-Cookie'], /Max-Age=0/);
    assert.equal((await call('auth', 'GET', { cookie: viewer })).statusCode, 401);
  });

  await t.test('troca da própria senha exige a senha atual e renova o cookie', async () => {
    assert.equal((await call('auth', 'PUT', { cookie: admin, body: { currentPassword: 'errada', newPassword: 'nova-senha-forte-1' } })).statusCode, 400);
    const changed = await call('auth', 'PUT', { cookie: admin, body: { currentPassword: ADMIN_PASSWORD, newPassword: 'nova-senha-forte-1' } });
    assert.equal(changed.statusCode, 200);
    assert.equal((await call('auth', 'GET', { cookie: admin })).statusCode, 401, 'cookie antigo deixa de valer');
    assert.equal((await call('auth', 'GET', { cookie: changed.cookie })).statusCode, 200);
    admin = await login('fernando', 'nova-senha-forte-1', '10.0.0.2');
  });

  await t.test('limite de tentativas é guardado no banco', async () => {
    for (let i = 0; i < 5; i++) assert.equal((await call('auth', 'POST', { body: { username: 'beto', password: 'x' }, ip: '10.0.0.5' })).statusCode, 401);
    assert.equal((await call('auth', 'POST', { body: { username: 'beto', password: 'senha-do-beto-123' }, ip: '10.0.0.5' })).statusCode, 429);
    assert.equal((await call('auth', 'POST', { body: { username: 'beto', password: 'senha-do-beto-123' }, ip: '10.0.0.6' })).statusCode, 200);
  });
});
