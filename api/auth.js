'use strict';
// GET: usuário da sessão · POST: entrar · PUT: trocar a própria senha · DELETE: sair.
const auth = require('./auth-core');
const db = require('../lib/db');
const passwords = require('../lib/passwords');
const { auditQuery } = require('../lib/audit');
const { baseHeaders, readJson } = require('../lib/http');

module.exports = async function handler(req, res) {
  baseHeaders(res);
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method)) return res.status(405).json({ error: 'Método inválido.' });
  if (!auth.configured()) return res.status(503).json({ error: 'Acesso ainda não configurado.' });
  try {
    if (req.method === 'GET') {
      const user = await auth.currentUser(req);
      return user ? res.status(200).json(auth.publicUser(user)) : res.status(401).json({ error: 'Faça login para continuar.' });
    }
    if (!auth.sameOrigin(req)) return res.status(403).json({ error: 'Origem não permitida.' });
    if (req.method === 'DELETE') return await logout(req, res);
    let body;
    try { body = readJson(req); } catch { return res.status(400).json({ error: 'Dados inválidos.' }); }
    if (req.method === 'PUT') return await changeOwnPassword(req, res, body);
    const username = String(body.username || '').trim().toLowerCase().slice(0, 40);
    if (!(await auth.rateLimit(req, username))) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
    const user = await auth.login(username, body.password);
    if (!user) return res.status(401).json({ error: 'Usuário ou senha inválidos.' });
    await auth.clearUserAttempts(req, username);
    if (user.id) { const sql = db.getSql(); await auditQuery(sql, user, { action: 'login', entityType: 'user', entityId: user.id, summary: 'Entrou no sistema' }); }
    res.setHeader('Set-Cookie', auth.sessionCookie(req, user));
    return res.status(200).json(auth.publicUser(user));
  } catch (error) {
    console.error('Auth request failed:', error);
    return res.status(500).json({ error: 'Não foi possível concluir o acesso. Tente novamente.' });
  }
};

async function logout(req, res) {
  const user = await auth.currentUser(req);
  if (user?.id) {
    // Avançar a versão invalida esta e as demais sessões abertas da conta.
    const sql = db.getSql();
    await sql.transaction([
      sql`UPDATE users SET session_version = session_version + 1, updated_at = now() WHERE id = ${user.id}`,
      auditQuery(sql, user, { action: 'logout', entityType: 'user', entityId: user.id, summary: 'Saiu do sistema' })
    ]);
  }
  res.setHeader('Set-Cookie', auth.clearedCookie(req));
  return res.status(200).json({ signedOut: true });
}

async function changeOwnPassword(req, res, body) {
  const user = await auth.authorize(req, res);
  if (!user) return;
  if (!user.id) return res.status(409).json({ error: 'A conta definida no servidor muda a senha pela variável PILOT_ADMIN_PASSWORD_HASH.' });
  const problem = passwords.passwordProblem(body.newPassword);
  if (problem) return res.status(400).json({ error: problem });
  const sql = db.getSql();
  const [row] = await sql`SELECT password_hash FROM users WHERE id = ${user.id}`;
  if (!passwords.verifyPassword(body.currentPassword, row?.password_hash)) return res.status(400).json({ error: 'A senha atual não confere.' });
  const [updated] = await sql.transaction([
    sql`UPDATE users SET password_hash = ${passwords.hashPassword(body.newPassword)}, session_version = session_version + 1, updated_at = now()
      WHERE id = ${user.id} RETURNING session_version`,
    auditQuery(sql, user, { action: 'password.change', entityType: 'user', entityId: user.id, summary: 'Trocou a própria senha' })
  ]);
  // As outras sessões da conta são encerradas; esta recebe um cookie novo.
  res.setHeader('Set-Cookie', auth.sessionCookie(req, { ...user, sessionVersion: updated[0].session_version }));
  return res.status(200).json({ changed: true });
}
