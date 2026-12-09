'use strict';
// Sessão, autenticação e autorização por papel.
//
// Com banco configurado, as contas ficam na tabela users (senha com hash scrypt) e a sessão
// guarda o id do usuário e a versão da sessão: desativar a conta, trocar o papel, trocar a senha
// ou sair invalida os cookies já emitidos. Sem banco (ou em modo de apresentação), vale apenas a
// conta administradora definida por variáveis de ambiente, como antes.
const crypto = require('node:crypto');
const db = require('../lib/db');
const passwords = require('../lib/passwords');
const { clientIp } = require('../lib/http');

const COOKIE = 'gestor_session';
const TTL = 8 * 60 * 60;
const ROLES = ['Administrador', 'Assistente', 'Visualização'];
const EDITORS = ['Administrador', 'Assistente'];
const memoryAttempts = new Map();

const envUsername = () => (process.env.PILOT_ADMIN_USERNAME || 'fernando').trim().toLowerCase();
const envHash = () => process.env.PILOT_ADMIN_PASSWORD_HASH || '';
const secret = () => process.env.AUTH_SESSION_SECRET || '';

function configured() {
  return secret().length >= 32 && Boolean(envHash() || db.usersInDatabase());
}

function sign(data) {
  return crypto.createHmac('sha256', secret()).update(data).digest();
}

function sessionCookie(req, user) {
  const data = Buffer.from(JSON.stringify({ sub: user.id || `env:${user.username}`, v: user.sessionVersion || 0, exp: Math.floor(Date.now() / 1000) + TTL })).toString('base64url');
  return `${COOKIE}=${data}.${sign(data).toString('base64url')}; ${cookieAttributes(req, TTL)}`;
}

function clearedCookie(req) {
  return `${COOKIE}=; ${cookieAttributes(req, 0)}`;
}

function cookieAttributes(req, maxAge) {
  const secure = process.env.VERCEL || req.headers['x-forwarded-proto'] === 'https';
  return `HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

/** Lê e valida a assinatura do cookie. Não consulta o banco. */
function readSession(req) {
  if (!configured()) return null;
  const cookie = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith(`${COOKIE}=`));
  const [data, signature, extra] = (cookie?.slice(COOKIE.length + 1) || '').split('.');
  if (!data || !signature || extra || data.length > 512) return null;
  const expected = sign(data);
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString());
    if (typeof payload.sub !== 'string' || !Number.isSafeInteger(payload.exp) || payload.exp <= Date.now() / 1000) return null;
    return payload;
  } catch { return null; }
}

function envAdmin() {
  return { id: null, username: envUsername(), displayName: envUsername(), role: 'Administrador', sessionVersion: 0 };
}

function fromRow(row) {
  return { id: row.id, username: row.username, displayName: row.display_name, role: row.role, active: row.active, sessionVersion: row.session_version };
}

/** Usuário da sessão atual, ou null. */
async function currentUser(req) {
  const payload = readSession(req);
  if (!payload) return null;
  if (payload.sub.startsWith('env:')) {
    return !db.usersInDatabase() && envHash() && payload.sub === `env:${envUsername()}` ? envAdmin() : null;
  }
  if (!db.usersInDatabase() || !/^[0-9a-f-]{36}$/i.test(payload.sub)) return null;
  const sql = db.getSql();
  const [row] = await sql`SELECT id, username, display_name, role, active, session_version FROM users WHERE id = ${payload.sub}::uuid`;
  if (!row || !row.active || row.session_version !== payload.v) return null;
  return fromRow(row);
}

function sameOrigin(req) {
  try {
    const origin = new URL(req.headers.origin);
    return origin.host === req.headers.host && ['http:', 'https:'].includes(origin.protocol);
  } catch { return false; }
}

/**
 * Exige sessão válida, mesma origem para escrita e, se informado, um dos papéis.
 * Responde e devolve null quando o acesso é negado.
 */
async function authorize(req, res, roles = ROLES) {
  if (!configured()) { res.status(503).json({ error: 'Acesso ainda não configurado.' }); return null; }
  const user = await currentUser(req);
  if (!user) { res.status(401).json({ error: 'Faça login para continuar.' }); return null; }
  if (req.method !== 'GET' && !sameOrigin(req)) { res.status(403).json({ error: 'Origem não permitida.' }); return null; }
  if (!roles.includes(user.role)) { res.status(403).json({ error: 'Seu perfil não tem permissão para esta ação.' }); return null; }
  return user;
}

/**
 * Limita tentativas de login por IP e por IP+usuário numa janela de 15 minutos.
 * Com banco, o contador é compartilhado entre instâncias; sem banco, fica em memória.
 */
async function rateLimit(req, username) {
  const ip = clientIp(req);
  const limits = [[`ip:${ip}`, 30], [`user:${ip}|${username}`, 5]];
  if (db.usersInDatabase()) {
    const sql = db.getSql();
    const rows = await sql.transaction([
      sql`DELETE FROM login_attempts WHERE window_until < now() - interval '1 day'`,
      ...limits.map(([key]) => sql`INSERT INTO login_attempts (key, attempts, window_until) VALUES (${key}, 1, now() + interval '15 minutes')
        ON CONFLICT (key) DO UPDATE SET
          attempts = CASE WHEN login_attempts.window_until < now() THEN 1 ELSE login_attempts.attempts + 1 END,
          window_until = CASE WHEN login_attempts.window_until < now() THEN now() + interval '15 minutes' ELSE login_attempts.window_until END
        RETURNING attempts`)
    ]);
    return limits.every(([, max], i) => Number(rows[i + 1][0].attempts) <= max);
  }
  const now = Date.now();
  for (const [key, value] of memoryAttempts) if (value.until < now) memoryAttempts.delete(key);
  return limits.every(([key, max]) => {
    const value = memoryAttempts.get(key) || { count: 0, until: now + 15 * 60_000 };
    memoryAttempts.set(key, { count: value.count + 1, until: value.until });
    return value.count + 1 <= max;
  });
}

async function clearUserAttempts(req, username) {
  const key = `user:${clientIp(req)}|${username}`;
  if (db.usersInDatabase()) { const sql = db.getSql(); await sql`DELETE FROM login_attempts WHERE key = ${key}`; }
  else memoryAttempts.delete(key);
}

/**
 * Confere usuário e senha. Com banco, a primeira entrada da conta definida por
 * PILOT_ADMIN_USERNAME/PILOT_ADMIN_PASSWORD_HASH cria o Administrador inicial na tabela users;
 * a partir daí a senha válida é a do banco.
 */
async function login(username, password) {
  if (db.usersInDatabase()) {
    const sql = db.getSql();
    const [row] = await sql`SELECT id, username, display_name, role, active, session_version, password_hash FROM users WHERE lower(username) = ${username}`;
    if (row) {
      if (!row.active || !passwords.verifyPassword(password, row.password_hash)) return null;
      await sql`UPDATE users SET last_login_at = now() WHERE id = ${row.id}`;
      return fromRow(row);
    }
    if (username !== envUsername() || !passwords.verifyPassword(password, envHash())) return null;
    const [created] = await sql`INSERT INTO users (id, external_subject, username, display_name, role, password_hash, last_login_at)
      VALUES (gen_random_uuid(), ${`local:${username}`}, ${username}, ${username}, 'Administrador', ${envHash()}, now())
      ON CONFLICT DO NOTHING
      RETURNING id, username, display_name, role, active, session_version`;
    return created ? fromRow(created) : null;
  }
  return username === envUsername() && passwords.verifyPassword(password, envHash()) ? envAdmin() : null;
}

function publicUser(user) {
  return { id: user.id, username: user.username, displayName: user.displayName, role: user.role };
}

module.exports = {
  ROLES, EDITORS, configured, currentUser, authorize, sameOrigin, rateLimit, clearUserAttempts, login,
  sessionCookie, clearedCookie, publicUser
};
