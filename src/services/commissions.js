'use strict';
const db = require('../db');
const { now, clean, isYmd, localDayStartUtc, COMMISSION_STATUS } = require('../util');
const { BusinessError } = require('./leads');

const toIds = (v) => [].concat(v || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);

function list(q = {}) {
  const where = [];
  const params = [];
  if (q.status && COMMISSION_STATUS[q.status]) { where.push('cm.status = ?'); params.push(q.status); }
  if (q.partner && /^\d+$/.test(q.partner)) { where.push('cm.partner_id = ?'); params.push(Number(q.partner)); }
  const sql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db.get().prepare(`
    SELECT cm.*, p.name AS partner_name, p.pix_key, c.converted_at, c.contract_ref, c.lead_id,
           l.name AS lead_name, pay.reference AS payment_reference
    FROM commissions cm
    JOIN conversions c ON c.id = cm.conversion_id
    JOIN partners p ON p.id = cm.partner_id
    JOIN leads l ON l.id = c.lead_id
    LEFT JOIN payments pay ON pay.id = cm.payment_id
    ${sql}
    ORDER BY CASE cm.status WHEN 'pendente' THEN 0 WHEN 'aprovada' THEN 1 WHEN 'paga' THEN 2 ELSE 3 END, c.converted_at DESC`)
    .all(...params);
}

function totals(partnerId = null) {
  const filter = partnerId ? 'WHERE partner_id = ?' : '';
  const row = db.get().prepare(`SELECT
      COALESCE(SUM(CASE WHEN status = 'pendente' THEN amount_cents END), 0) AS pendente,
      COALESCE(SUM(CASE WHEN status = 'aprovada' THEN amount_cents END), 0) AS aprovada,
      COALESCE(SUM(CASE WHEN status = 'paga' THEN amount_cents END), 0) AS paga,
      COALESCE(SUM(CASE WHEN status <> 'cancelada' THEN amount_cents END), 0) AS acumulada,
      COUNT(CASE WHEN status <> 'cancelada' THEN 1 END) AS quantidade
    FROM commissions ${filter}`).get(...(partnerId ? [partnerId] : []));
  return row;
}

function approve(ids, userId) {
  const list = toIds(ids);
  if (!list.length) throw new BusinessError('Selecione ao menos uma comissão.');
  const stmt = db.get().prepare(`UPDATE commissions SET status = 'aprovada', approved_at = ?, approved_by = ?
    WHERE id = ? AND status = 'pendente'`);
  let changed = 0;
  db.get().transaction(() => { for (const id of list) changed += stmt.run(now(), userId, id).changes; })();
  return changed;
}

function cancel(ids, reason) {
  const list = toIds(ids);
  if (!list.length) throw new BusinessError('Selecione ao menos uma comissão.');
  const why = clean(reason, 300) || 'Cancelada pela administração.';
  const stmt = db.get().prepare(`UPDATE commissions SET status = 'cancelada', canceled_at = ?, cancel_reason = ?
    WHERE id = ? AND status IN ('pendente','aprovada')`);
  let changed = 0;
  db.get().transaction(() => { for (const id of list) changed += stmt.run(now(), why, id).changes; })();
  return changed;
}

/*
 * Registra o pagamento de comissões aprovadas de UM parceiro.
 * Gera um registro em payments e marca cada comissão como paga.
 */
function pay(ids, { paidAt, method, reference, notes }, userId) {
  const list = toIds(ids);
  if (!list.length) throw new BusinessError('Selecione as comissões aprovadas que serão pagas.');
  const conn = db.get();
  return conn.transaction(() => {
    const rows = list.map((id) => conn.prepare('SELECT * FROM commissions WHERE id = ?').get(id));
    if (rows.some((r) => !r)) throw new BusinessError('Comissão não encontrada.');
    if (rows.some((r) => r.status !== 'aprovada')) throw new BusinessError('Só é possível pagar comissões com status Aprovada.');
    const partners = new Set(rows.map((r) => r.partner_id));
    if (partners.size !== 1) throw new BusinessError('Registre o pagamento de um parceiro por vez.');
    const partnerId = rows[0].partner_id;
    const amount = rows.reduce((s, r) => s + r.amount_cents, 0);
    const paidIso = isYmd(paidAt) ? new Date(Date.parse(localDayStartUtc(paidAt)) + 12 * 3600000).toISOString() : now();
    const paymentId = Number(conn.prepare(`INSERT INTO payments (partner_id, amount_cents, paid_at, method, reference, notes, user_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(partnerId, amount, paidIso, clean(method, 30) || 'PIX', clean(reference, 120) || null, clean(notes, 500) || null, userId, now())
      .lastInsertRowid);
    const upd = conn.prepare(`UPDATE commissions SET status = 'paga', paid_at = ?, payment_id = ? WHERE id = ?`);
    for (const r of rows) upd.run(paidIso, paymentId, r.id);
    return { paymentId, amount, partnerId, count: rows.length };
  })();
}

function payments(partnerId = null) {
  const filter = partnerId ? 'WHERE pay.partner_id = ?' : '';
  return db.get().prepare(`SELECT pay.*, p.name AS partner_name,
      (SELECT COUNT(*) FROM commissions c WHERE c.payment_id = pay.id) AS commissions
    FROM payments pay JOIN partners p ON p.id = pay.partner_id ${filter}
    ORDER BY pay.paid_at DESC, pay.id DESC`).all(...(partnerId ? [partnerId] : []));
}

module.exports = { list, totals, approve, cancel, pay, payments };
