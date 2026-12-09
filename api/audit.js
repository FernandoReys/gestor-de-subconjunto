'use strict';
// Consulta da auditoria (somente Administrador).
const auth = require('./auth-core');
const db = require('../lib/db');
const { baseHeaders } = require('../lib/http');

module.exports = async function handler(req, res) {
  baseHeaders(res);
  if (req.method !== 'GET') return res.status(405).json({ error: 'Método inválido.' });
  if (!db.usersInDatabase()) return res.status(503).json({ error: 'A auditoria exige o banco SQL configurado.' });
  try {
    if (!(await auth.authorize(req, res, ['Administrador']))) return;
    const url = new URL(req.url || '/', 'http://localhost');
    const limit = Math.min(Math.max(Number.parseInt(url.searchParams.get('limit'), 10) || 100, 1), 500);
    const sql = db.getSql();
    const rows = await sql`SELECT a.id, a.occurred_at, a.action, a.entity_type, a.entity_id, a.summary, a.after_data,
        COALESCE(u.display_name, a.actor_name) AS actor, u.username
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.occurred_at DESC LIMIT ${limit}`;
    return res.status(200).json({
      entries: rows.map(r => ({
        id: r.id, occurredAt: r.occurred_at, action: r.action, entityType: r.entity_type, entityId: r.entity_id,
        summary: r.summary, details: r.after_data, actor: r.actor, username: r.username
      }))
    });
  } catch (error) {
    console.error('Audit request failed:', error);
    return res.status(500).json({ error: 'Não foi possível acessar o banco SQL.' });
  }
};
