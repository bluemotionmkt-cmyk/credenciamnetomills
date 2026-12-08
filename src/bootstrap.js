'use strict';
const db = require('./db');
const auth = require('./auth');
const util = require('./util');

// Cria o primeiro administrador a partir das variáveis ADMIN_EMAIL / ADMIN_PASSWORD (apenas se não houver nenhum)
function ensureAdminFromEnv() {
  const conn = db.get();
  const hasAdmin = conn.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get();
  if (hasAdmin) return null;
  const email = util.normalizeEmail(process.env.ADMIN_EMAIL);
  if (!util.isEmail(email)) {
    console.warn('\n  [setup] FALTA O ADMINISTRADOR. Crie a variável ADMIN_EMAIL com o e-mail de login do administrador.');
    console.warn('  Na Railway: serviço → Variables → New Variable. A senha provisória aparece aqui nos logs depois.\n');
    return null;
  }
  // ADMIN_PASSWORD é opcional: sem ela (ou se for fraca), o sistema cria uma senha provisória
  let password = process.env.ADMIN_PASSWORD;
  let provisional = false;
  if (!password || auth.validatePassword(password)) {
    if (password) console.warn(`[setup] ADMIN_PASSWORD ignorada: ${auth.validatePassword(password)}`);
    password = util.generatePassword();
    provisional = true;
  }
  conn.prepare(`INSERT INTO users (name, email, password_hash, role, active, must_change_password, created_at)
    VALUES (?, ?, ?, 'admin', 1, ?, ?)`).run(process.env.ADMIN_NAME || 'Administrador', email, auth.hashPassword(password), provisional ? 1 : 0, util.now());
  console.log(`[setup] Administrador ${email} criado.`);
  if (provisional) {
    console.log(`\n  ==> Login: ${email}`);
    console.log(`  ==> Senha provisória: ${password}`);
    console.log('  (o sistema pede uma senha nova no primeiro acesso)\n');
  }
  return email;
}

module.exports = { ensureAdminFromEnv };
