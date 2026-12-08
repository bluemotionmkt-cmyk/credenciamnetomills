'use strict';
// Uso: npm run create-admin -- email@empresa.com "Nome Completo"
const db = require('../src/db');
const auth = require('../src/auth');
const util = require('../src/util');

const [email, ...nameParts] = process.argv.slice(2);
const name = nameParts.join(' ') || 'Administrador';
if (!util.isEmail(util.normalizeEmail(email))) {
  console.error('Informe um e-mail válido. Ex.: npm run create-admin -- ti@doctorprime.com.br "Maria Souza"');
  process.exit(1);
}
db.open();
const conn = db.get();
const password = util.generatePassword();
const existing = conn.prepare('SELECT * FROM users WHERE email = ?').get(util.normalizeEmail(email));
if (existing) {
  conn.prepare("UPDATE users SET password_hash = ?, role = 'admin', partner_id = NULL, active = 1, must_change_password = 1 WHERE id = ?")
    .run(auth.hashPassword(password), existing.id);
  console.log(`Usuário ${email} promovido a administrador com nova senha provisória.`);
} else {
  conn.prepare(`INSERT INTO users (name, email, password_hash, role, active, must_change_password, created_at)
    VALUES (?, ?, ?, 'admin', 1, 1, ?)`).run(name, util.normalizeEmail(email), auth.hashPassword(password), util.now());
  console.log(`Administrador ${email} criado.`);
}
console.log(`Senha provisória: ${password}\n(será pedida a troca no primeiro acesso)`);
