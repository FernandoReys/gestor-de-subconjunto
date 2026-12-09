'use strict';
const crypto = require('node:crypto');

const MIN_LENGTH = 10;
const MAX_LENGTH = 256;
const FORMAT = /^[0-9a-f]{32}\$[0-9a-f]{128}$/;

/** Gera o hash no formato salt$hash (hex, scrypt), o mesmo de scripts/hash-password.js. */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}$${crypto.scryptSync(password, salt, 64).toString('hex')}`;
}

function verifyPassword(password, stored) {
  if (typeof password !== 'string' || password.length > MAX_LENGTH || !FORMAT.test(stored || '')) return false;
  const [salt, hash] = stored.split('$');
  return crypto.timingSafeEqual(crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}

function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < MIN_LENGTH) return `A senha precisa ter pelo menos ${MIN_LENGTH} caracteres.`;
  if (password.length > MAX_LENGTH) return 'A senha é longa demais.';
  return null;
}

module.exports = { hashPassword, verifyPassword, passwordProblem, MIN_LENGTH };
