'use strict';
// Adaptador de testes: imita a interface do driver do Neon (sql`...` e sql.transaction([...]))
// sobre um PostgreSQL local, para exercitar as consultas reais da API.
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Recusa qualquer banco que não seja local: os testes apagam e recriam o esquema. */
function assertLocal(url) {
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) throw new Error(`TEST_DATABASE_URL deve apontar para um PostgreSQL local (recebido: ${host}).`);
}

function createSql(url) {
  assertLocal(url);
  const pool = new Pool({ connectionString: url, max: 4 });
  const sql = (strings, ...values) => {
    const text = strings.map((part, i) => (i ? `$${i}${part}` : part)).join('');
    return { text, values, then: (resolve, reject) => pool.query(text, values).then(r => r.rows).then(resolve, reject) };
  };
  sql.transaction = async queries => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results = [];
      for (const q of queries) results.push((await client.query(q.text, q.values)).rows);
      await client.query('COMMIT');
      return results;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
  sql.reset = async () => {
    const root = path.join(__dirname, '..', '..', 'db');
    const files = [path.join(root, 'schema.sql'), ...fs.readdirSync(path.join(root, 'migrations')).sort().map(f => path.join(root, 'migrations', f))];
    const client = await pool.connect();
    try {
      await client.query('SET client_min_messages TO warning; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
      for (const file of files) await client.query(fs.readFileSync(file, 'utf8'));
    } finally {
      client.release();
    }
  };
  sql.end = () => pool.end();
  return sql;
}

module.exports = { createSql };
