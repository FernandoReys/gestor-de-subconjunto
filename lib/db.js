'use strict';
// Ponto único de acesso ao banco. Em produção usa o driver HTTP do Neon;
// os testes de integração injetam um adaptador para um PostgreSQL local.
const { neon } = require('@neondatabase/serverless');

let override = null;

function databaseConfigured() {
  return Boolean(override || process.env.DATABASE_URL);
}

function presentationMode() {
  return process.env.PILOT_PRESENTATION_MODE === '1';
}

/** Contas e auditoria ficam no banco sempre que ele está disponível e fora do modo de apresentação. */
function usersInDatabase() {
  return databaseConfigured() && !presentationMode();
}

function getSql() {
  if (override) return override;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL não configurada.');
  return neon(process.env.DATABASE_URL);
}

function setSqlForTests(sql) {
  override = sql;
}

module.exports = { databaseConfigured, presentationMode, usersInDatabase, getSql, setSqlForTests };
