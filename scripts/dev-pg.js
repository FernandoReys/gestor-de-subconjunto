'use strict';
// Desenvolvimento local com PostgreSQL local (sem Neon):
//   LOCAL_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/gestor_dev node scripts/dev-pg.js [--reset]
// --reset apaga e recria o esquema com db/schema.sql e todas as migrações.
// Só aceita bancos em localhost; nunca aponte para o banco de produção.
const { createSql } = require('../tests/helpers/pg-sql');
const db = require('../lib/db');

const url = process.env.LOCAL_DATABASE_URL;
if (!url) { console.error('Defina LOCAL_DATABASE_URL.'); process.exit(1); }
const sql = createSql(url);
db.setSqlForTests(sql);

(async () => {
  if (process.argv.includes('--reset')) { await sql.reset(); console.log('Esquema recriado.'); }
  const port = Number(process.env.PORT || 3000);
  require('../server').listen(port, '127.0.0.1', () => console.log(`Gestor de Subconjunto (PostgreSQL local) em http://127.0.0.1:${port}`));
})().catch(error => { console.error(error); process.exit(1); });
