'use strict';
const bcrypt = require('bcryptjs');
const config = require('./config');
const db = require('./db');
const { now, randomId, safeEqual, hashIp } = require('./util');

const SESSION_COOKIE = 'dp_sess';
const DUMMY_HASH = bcrypt.hashSync('senha-que-nao-existe', 10);

const hashPassword = (plain) => bcrypt.hashSync(plain, 12);

function validatePassword(plain) {
  if (typeof plain !== 'string' || plain.length < 10) return 'A senha precisa ter pelo menos 10 caracteres.';
  if (!/[A-Za-z]/.test(plain) || !/\d/.test(plain)) return 'A senha precisa ter letras e números.';
  return null;
}

function authenticate(email, password) {
  const user = db.get().prepare('SELECT * FROM users WHERE email = ?').get(String(email || '').trim());
  const ok = bcrypt.compareSync(String(password || ''), user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok || !user.active) return null;
  if (user.role === 'parceiro') {
    const p = db.get().prepare('SELECT status FROM partners WHERE id = ?').get(user.partner_id);
    if (!p || p.status !== 'ativo') return null;
  }
  return user;
}

function cookieOptions(maxAgeMs) {
  return { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', maxAge: maxAgeMs };
}

function createSession(res, user, req) {
  const id = randomId(32);
  const csrf = randomId(24);
  const maxAge = config.sessionDays * 86400000;
  const conn = db.get();
  conn.prepare(`INSERT INTO sessions (id, user_id, csrf, expires_at, created_at, ip_hash, user_agent)
                VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(id, user.id, csrf, new Date(Date.now() + maxAge).toISOString(), now(), hashIp(req.ip),
      String(req.get('user-agent') || '').slice(0, 200));
  conn.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), user.id);
  conn.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
  res.cookie(SESSION_COOKIE, id, cookieOptions(maxAge));
}

function destroySession(req, res) {
  const id = req.cookies && req.cookies[SESSION_COOKIE];
  if (id) db.get().prepare('DELETE FROM sessions WHERE id = ?').run(id);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

function loadSession(req, res, next) {
  const id = req.cookies && req.cookies[SESSION_COOKIE];
  req.user = null;
  if (id && /^[0-9a-f]{64}$/.test(id)) {
    const row = db.get().prepare(`
      SELECT s.id AS session_id, s.csrf, s.expires_at, u.id, u.name, u.email, u.role, u.partner_id, u.active,
             u.must_change_password, p.name AS partner_name, p.status AS partner_status
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN partners p ON p.id = u.partner_id
      WHERE s.id = ?`).get(id);
    const valid = row && row.active && row.expires_at > now() && (row.role !== 'parceiro' || row.partner_status === 'ativo');
    if (valid) {
      req.user = row;
      res.locals.user = row;
      res.locals.csrf = row.csrf;
    } else if (row) {
      db.get().prepare('DELETE FROM sessions WHERE id = ?').run(id);
      res.clearCookie(SESSION_COOKIE, { path: '/' });
    }
  }
  next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      if (req.method === 'GET') return res.redirect(`/entrar?next=${encodeURIComponent(req.originalUrl)}`);
      return res.status(401).render('public/erro', { title: 'Sessão expirada', message: 'Sua sessão expirou. Entre novamente.' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).render('public/erro', { title: 'Acesso negado', message: 'Você não tem permissão para acessar esta página.' });
    }
    return next();
  };
}

// Todo POST autenticado precisa do token CSRF da sessão
function verifyCsrf(req, res, next) {
  if (req.method !== 'POST') return next();
  const token = (req.body && req.body._csrf) || req.get('x-csrf-token');
  if (!req.user || !safeEqual(token, req.user.csrf)) {
    return res.status(403).render('public/erro', { title: 'Formulário expirado', message: 'Atualize a página e tente novamente.' });
  }
  return next();
}

function audit(req, action, entity, entityId, details) {
  db.get().prepare(`INSERT INTO audit_log (user_id, action, entity, entity_id, details, ip_hash, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(req.user ? req.user.id : null, action, entity || null, entityId || null,
      details ? JSON.stringify(details) : null, hashIp(req.ip), now());
}

module.exports = {
  SESSION_COOKIE, hashPassword, validatePassword, authenticate, createSession, destroySession,
  loadSession, requireRole, verifyCsrf, audit,
};
