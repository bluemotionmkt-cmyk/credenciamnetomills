'use strict';
const QRCode = require('qrcode');
const config = require('../config');
const db = require('../db');
const { now, clean, randomToken, normalizePhone, normalizeEmail, isEmail } = require('../util');

const FIELDS = ['name', 'document', 'contact_name', 'phone', 'email', 'address', 'city', 'pix_key', 'notes'];

function validate(input) {
  const data = {
    name: clean(input.name, 120),
    document: clean(input.document, 20).replace(/[^\d./-]/g, ''),
    contact_name: clean(input.contact_name, 120),
    phone: clean(input.phone, 30),
    email: normalizeEmail(input.email),
    address: clean(input.address, 200),
    city: clean(input.city, 80),
    pix_key: clean(input.pix_key, 120),
    notes: clean(input.notes, 2000),
  };
  const errors = {};
  if (data.name.length < 2) errors.name = 'Informe o nome do estabelecimento.';
  if (data.phone) {
    const p = normalizePhone(data.phone);
    if (!p) errors.phone = 'Telefone inválido. Use DDD + número.';
    else data.phone = p;
  }
  if (data.email && !isEmail(data.email)) errors.email = 'E-mail inválido.';
  if (data.document) {
    const digits = data.document.replace(/\D/g, '');
    if (digits.length !== 11 && digits.length !== 14) errors.document = 'Informe um CPF (11 dígitos) ou CNPJ (14 dígitos).';
  }
  return { data, errors };
}

function uniqueToken() {
  const stmt = db.get().prepare('SELECT 1 FROM qr_codes WHERE token = ?');
  for (let i = 0; i < 20; i++) {
    const t = randomToken(8);
    if (!stmt.get(t)) return t;
  }
  throw new Error('Não foi possível gerar um identificador único para o QR Code.');
}

function create(data) {
  const conn = db.get();
  return conn.transaction(() => {
    const ts = now();
    const info = conn.prepare(`INSERT INTO partners (${FIELDS.join(', ')}, status, created_at, updated_at)
      VALUES (${FIELDS.map(() => '?').join(', ')}, 'ativo', ?, ?)`)
      .run(...FIELDS.map((f) => data[f] || null), ts, ts);
    const partnerId = Number(info.lastInsertRowid);
    createQr(partnerId, 'Totem A5');
    return partnerId;
  })();
}

function update(id, data) {
  db.get().prepare(`UPDATE partners SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
    .run(...FIELDS.map((f) => data[f] || null), now(), id);
}

function setStatus(id, status) {
  db.get().prepare('UPDATE partners SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), id);
  if (status === 'inativo') {
    db.get().prepare(`DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE partner_id = ?)`).run(id);
  }
}

// Exclusão definitiva só é permitida para parceiros sem histórico (acessos, leads ou comissões)
function canDelete(id) {
  const c = db.get().prepare(`SELECT
      (SELECT COUNT(*) FROM visits WHERE partner_id = ?) AS v,
      (SELECT COUNT(*) FROM leads WHERE partner_id = ?) AS l,
      (SELECT COUNT(*) FROM commissions WHERE partner_id = ?) AS c,
      (SELECT COUNT(*) FROM payments WHERE partner_id = ?) AS p`).get(id, id, id, id);
  return c.v + c.l + c.c + c.p === 0;
}

function remove(id) {
  db.get().prepare('DELETE FROM partners WHERE id = ?').run(id);
}

function get(id) {
  return db.get().prepare('SELECT * FROM partners WHERE id = ?').get(id);
}

function createQr(partnerId, label) {
  const info = db.get().prepare('INSERT INTO qr_codes (partner_id, token, label, active, created_at) VALUES (?, ?, ?, 1, ?)')
    .run(partnerId, uniqueToken(), clean(label, 60) || 'Totem A5', now());
  return Number(info.lastInsertRowid);
}

function listQr(partnerId) {
  return db.get().prepare(`
    SELECT q.*,
      (SELECT COUNT(*) FROM visits v WHERE v.qr_code_id = q.id) AS visits,
      (SELECT COUNT(*) FROM leads l WHERE l.qr_code_id = q.id) AS leads
    FROM qr_codes q WHERE q.partner_id = ? ORDER BY q.active DESC, q.id`).all(partnerId);
}

function getQr(id) {
  return db.get().prepare(`SELECT q.*, p.name AS partner_name FROM qr_codes q JOIN partners p ON p.id = q.partner_id WHERE q.id = ?`).get(id);
}

function setQrActive(id, active) {
  db.get().prepare('UPDATE qr_codes SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

const qrUrl = (token) => `${config.baseUrl}/p/${token}`;

// Arte vetorial (SVG) e PNG de alta resolução (2400 px ≈ 20 cm a 300 dpi) com correção de erro alta
const QR_OPTS = { errorCorrectionLevel: 'H', margin: 2, color: { dark: '#0E2A47', light: '#FFFFFF' } };
const qrPng = (token) => QRCode.toBuffer(qrUrl(token), { ...QR_OPTS, type: 'png', width: 2400 });
const qrSvg = (token) => QRCode.toString(qrUrl(token), { ...QR_OPTS, type: 'svg' });
const qrDataUrl = (token, width = 480) => QRCode.toDataURL(qrUrl(token), { ...QR_OPTS, width });

function fileSlug(name) {
  return String(name || 'parceiro').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'parceiro';
}

module.exports = {
  validate, create, update, setStatus, canDelete, remove, get, createQr, listQr, getQr, setQrActive,
  qrUrl, qrPng, qrSvg, qrDataUrl, fileSlug,
};
