'use strict';
/*
 * Área do parceiro. TODAS as consultas usam req.user.partner_id vindo da sessão —
 * nenhum identificador de parceiro é aceito da URL ou do formulário.
 */
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const util = require('../util');
const partners = require('../services/partners');
const commissions = require('../services/commissions');
const stats = require('../services/stats');
const tracking = require('../tracking');

const router = express.Router();
router.use(auth.requireRole('parceiro'));
router.use(auth.verifyCsrf);
router.use((req, res, next) => {
  if (req.user.must_change_password && req.path !== '/senha') return res.redirect(303, '/parceiro/senha');
  return next();
});

router.get('/', async (req, res) => {
  const partnerId = req.user.partner_id;
  const partner = partners.get(partnerId);
  const qrs = partners.listQr(partnerId).filter((q) => q.active);
  for (const q of qrs) {
    q.url = partners.qrUrl(q.token);
    q.dataUrl = await partners.qrDataUrl(q.token, 420);
  }
  const conn = db.get();
  // Dados do cliente final ficam ocultos para o parceiro (LGPD): apenas primeiro nome e inicial
  const leadRows = conn.prepare(`SELECT l.id, l.name, l.status, l.created_at, l.anonymized_at,
      cm.status AS commission_status, cm.amount_cents
    FROM leads l
    LEFT JOIN conversions c ON c.lead_id = l.id AND c.canceled_at IS NULL
    LEFT JOIN commissions cm ON cm.conversion_id = c.id
    WHERE l.partner_id = ? ORDER BY l.created_at DESC LIMIT 50`).all(partnerId)
    .map((r) => ({ ...r, name: r.anonymized_at ? 'Titular anonimizado' : util.maskName(r.name) }));
  const s = stats.series({}, { partnerId });
  res.render('partner/dashboard', {
    title: 'Área do parceiro',
    partner,
    kpis: stats.partnerKpis(partnerId),
    qrs,
    leadRows,
    commissionRows: commissions.list({ partner: String(partnerId) }).map((r) => ({
      id: r.id, status: r.status, amount_cents: r.amount_cents, converted_at: r.converted_at, paid_at: r.paid_at,
    })),
    paymentRows: commissions.payments(partnerId),
    chart: stats.barChartSvg(s.rows, { keys: [['visits', 'Acessos', 'var(--c-navy-300)'], ['leads', 'Leads', 'var(--c-navy-500)'], ['conversions', 'Conversões', 'var(--c-red)']] }),
    commissionValue: Number(db.getSetting('commission_cents')) || 4500,
    attributionDays: tracking.windowDays(),
  });
});

function ownQr(req) {
  const n = Number(req.params.id);
  if (!Number.isInteger(n)) return null;
  const qr = partners.getQr(n);
  return qr && qr.partner_id === req.user.partner_id && qr.active ? qr : null;
}

router.get('/qrcodes/:id/png', async (req, res) => {
  const qr = ownQr(req);
  if (!qr) return res.status(404).render('public/erro', { title: 'QR Code não encontrado', message: 'Verifique o link.' });
  res.set('Content-Type', 'image/png');
  res.set('Content-Disposition', `attachment; filename="qrcode-${partners.fileSlug(qr.partner_name)}-${qr.token}.png"`);
  res.send(await partners.qrPng(qr.token));
});

router.get('/qrcodes/:id/svg', async (req, res) => {
  const qr = ownQr(req);
  if (!qr) return res.status(404).render('public/erro', { title: 'QR Code não encontrado', message: 'Verifique o link.' });
  res.set('Content-Type', 'image/svg+xml');
  res.set('Content-Disposition', `attachment; filename="qrcode-${partners.fileSlug(qr.partner_name)}-${qr.token}.svg"`);
  res.send(await partners.qrSvg(qr.token));
});

router.get('/qrcodes/:id/imprimir', async (req, res) => {
  const qr = ownQr(req);
  if (!qr) return res.status(404).render('public/erro', { title: 'QR Code não encontrado', message: 'Verifique o link.' });
  res.render('print-qr', { title: `Totem A5 — ${qr.partner_name}`, qr, svg: await partners.qrSvg(qr.token), url: partners.qrUrl(qr.token) });
});

router.get('/senha', (req, res) => {
  res.render('partner/password', { title: 'Alterar senha', error: null, firstAccess: !!req.user.must_change_password });
});

router.post('/senha', (req, res) => {
  const u = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const { current, password, confirm } = req.body;
  let error = null;
  if (!auth.authenticate(u.email, current)) error = 'A senha atual não confere.';
  else if (password !== confirm) error = 'A confirmação é diferente da nova senha.';
  else error = auth.validatePassword(password);
  if (error) return res.status(422).render('partner/password', { title: 'Alterar senha', error, firstAccess: !!u.must_change_password });
  db.get().prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(auth.hashPassword(password), u.id);
  db.get().prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(u.id, req.user.session_id);
  auth.audit(req, 'user.change_password', 'user', u.id);
  res.flash('ok', 'Senha alterada.');
  res.redirect(303, '/parceiro');
});

module.exports = router;
