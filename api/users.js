'use strict';
// Gestão de contas (somente Administrador).
// GET: lista · POST: cria · PATCH: altera nome, papel, situação ou redefine a senha.
const auth = require('./auth-core');
const db = require('../lib/db');
const passwords = require('../lib/passwords');
const { auditQuery } = require('../lib/audit');
const { baseHeaders, readJson } = require('../lib/http');

const USERNAME = /^[a-z0-9._-]{3,40}$/;
const UUID = /^[0-9a-f-]{36}$/i;

const toPublic = row => ({
  id: row.id, username: row.username, displayName: row.display_name, role: row.role, active: row.active,
  lastLoginAt: row.last_login_at, createdAt: row.created_at
});

module.exports = async function handler(req, res) {
  baseHeaders(res);
  if (!['GET', 'POST', 'PATCH'].includes(req.method)) return res.status(405).json({ error: 'Método inválido.' });
  if (!db.usersInDatabase()) return res.status(503).json({ error: 'A gestão de contas exige o banco SQL configurado.' });
  try {
    const admin = await auth.authorize(req, res, ['Administrador']);
    if (!admin) return;
    const sql = db.getSql();
    if (req.method === 'GET') {
      const rows = await sql`SELECT id, username, display_name, role, active, last_login_at, created_at FROM users
        WHERE username IS NOT NULL ORDER BY active DESC, lower(display_name)`;
      return res.status(200).json({ users: rows.map(toPublic) });
    }
    let body;
    try { body = readJson(req); } catch { return res.status(400).json({ error: 'Dados inválidos.' }); }
    return req.method === 'POST' ? await create(sql, admin, body, res) : await update(sql, admin, body, req, res);
  } catch (error) {
    console.error('Users request failed:', error);
    return res.status(500).json({ error: 'Não foi possível acessar o banco SQL.' });
  }
};

function validDisplayName(value) {
  return typeof value === 'string' && value.trim().length >= 2 && value.trim().length <= 80;
}

async function create(sql, admin, body, res) {
  const username = String(body.username || '').trim().toLowerCase();
  if (!USERNAME.test(username)) return res.status(400).json({ error: 'O usuário deve ter de 3 a 40 caracteres: letras minúsculas, números, ponto, hífen ou sublinhado.' });
  if (!validDisplayName(body.displayName)) return res.status(400).json({ error: 'Informe o nome da pessoa.' });
  if (!auth.ROLES.includes(body.role)) return res.status(400).json({ error: 'Papel inválido.' });
  const problem = passwords.passwordProblem(body.password);
  if (problem) return res.status(400).json({ error: problem });
  const [exists] = await sql`SELECT 1 FROM users WHERE lower(username) = ${username}`;
  if (exists) return res.status(409).json({ error: 'Já existe uma conta com esse usuário.' });
  const [row] = await sql.transaction([
    sql`INSERT INTO users (id, external_subject, username, display_name, role, password_hash)
      VALUES (gen_random_uuid(), ${`local:${username}`}, ${username}, ${body.displayName.trim()}, ${body.role}, ${passwords.hashPassword(body.password)})
      RETURNING id, username, display_name, role, active, last_login_at, created_at`,
    auditQuery(sql, admin, { action: 'user.create', entityType: 'user', entityId: username, summary: `Criou a conta ${username} (${body.role})`, after: { username, displayName: body.displayName.trim(), role: body.role } })
  ]);
  return res.status(201).json({ user: toPublic(row[0]) });
}

async function update(sql, admin, body, req, res) {
  if (!UUID.test(body.id || '')) return res.status(400).json({ error: 'Conta inválida.' });
  const [current] = await sql`SELECT id, username, display_name, role, active FROM users WHERE id = ${body.id}::uuid AND username IS NOT NULL`;
  if (!current) return res.status(404).json({ error: 'Conta não encontrada.' });
  const next = {
    displayName: body.displayName === undefined ? current.display_name : body.displayName,
    role: body.role === undefined ? current.role : body.role,
    active: body.active === undefined ? current.active : body.active
  };
  if (!validDisplayName(next.displayName)) return res.status(400).json({ error: 'Informe o nome da pessoa.' });
  if (!auth.ROLES.includes(next.role)) return res.status(400).json({ error: 'Papel inválido.' });
  if (typeof next.active !== 'boolean') return res.status(400).json({ error: 'Situação inválida.' });
  if (body.password !== undefined) { const problem = passwords.passwordProblem(body.password); if (problem) return res.status(400).json({ error: problem }); }
  const losesAdmin = current.role === 'Administrador' && current.active && (next.role !== 'Administrador' || !next.active);
  if (losesAdmin) {
    const [{ count }] = await sql`SELECT count(*)::int AS count FROM users WHERE role = 'Administrador' AND active AND username IS NOT NULL`;
    if (count <= 1) return res.status(409).json({ error: 'É preciso manter pelo menos um Administrador ativo.' });
  }
  // Papel, situação e senha novos encerram as sessões abertas da conta.
  const revoke = next.role !== current.role || next.active !== current.active || body.password !== undefined;
  const changes = [];
  if (next.displayName.trim() !== current.display_name) changes.push(`nome: ${next.displayName.trim()}`);
  if (next.role !== current.role) changes.push(`papel: ${current.role} → ${next.role}`);
  if (next.active !== current.active) changes.push(next.active ? 'reativada' : 'desativada');
  if (body.password !== undefined) changes.push('senha redefinida');
  const newHash = body.password === undefined ? null : passwords.hashPassword(body.password);
  const [row] = await sql.transaction([
    sql`UPDATE users SET display_name = ${next.displayName.trim()}, role = ${next.role}, active = ${next.active},
        password_hash = COALESCE(${newHash}, password_hash),
        session_version = session_version + ${revoke ? 1 : 0}, updated_at = now()
      WHERE id = ${current.id} RETURNING id, username, display_name, role, active, last_login_at, created_at, session_version`,
    auditQuery(sql, admin, {
      action: 'user.update', entityType: 'user', entityId: current.username,
      summary: `Alterou a conta ${current.username}${changes.length ? ` (${changes.join(', ')})` : ''}`,
      before: { displayName: current.display_name, role: current.role, active: current.active },
      after: { displayName: next.displayName.trim(), role: next.role, active: next.active }
    })
  ]);
  // Quem altera a própria conta continua conectado com um cookie novo.
  if (revoke && current.id === admin.id && next.active) {
    res.setHeader('Set-Cookie', auth.sessionCookie(req, { ...admin, role: next.role, sessionVersion: row[0].session_version }));
  }
  return res.status(200).json({ user: toPublic(row[0]) });
}
