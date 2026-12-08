'use strict';
const db = require('../db');
const {
  now, daysAgo, clean, normalizePhone, normalizeEmail, isEmail, isYmd, localDayStartUtc,
  LEAD_STATUS, INTEREST, BEST_TIME,
} = require('../util');

class BusinessError extends Error {}

function validatePublic(body) {
  const data = {
    name: clean(body.name, 120).replace(/\s+/g, ' '),
    phone: normalizePhone(body.phone),
    email: normalizeEmail(body.email),
    city: clean(body.city, 80),
    interest: INTEREST[body.interest] ? body.interest : '',
    best_time: BEST_TIME[body.best_time] ? body.best_time : '',
    message: clean(body.message, 1000),
    consent: body.consent === true || body.consent === 'on' || body.consent === '1' || body.consent === 'true',
    marketing: body.marketing === true || body.marketing === 'on' || body.marketing === '1' || body.marketing === 'true',
  };
  const errors = {};
  if (data.name.length < 3 || !/\s/.test(data.name)) errors.name = 'Informe seu nome e sobrenome.';
  if (!data.phone) errors.phone = 'Informe um WhatsApp válido com DDD.';
  if (!isEmail(data.email)) errors.email = 'Informe um e-mail válido.';
  if (!data.interest) errors.interest = 'Escolha para quem é a assinatura.';
  if (!data.consent) errors.consent = 'Para continuar, autorize o contato da Doctor Prime.';
  return { data, errors };
}

function event(conn, leadId, type, { userId = null, from = null, to = null, body = null } = {}) {
  conn.prepare(`INSERT INTO lead_events (lead_id, user_id, type, from_status, to_status, body, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)`).run(leadId, userId, type, from, to, body, now());
}

/*
 * Cria o lead ou, se a mesma pessoa (telefone ou e-mail) já enviou o formulário dentro da janela
 * de deduplicação, registra um reenvio no lead existente — evita duplicidade e preserva a origem original.
 */
function capture(data, attribution) {
  const conn = db.get();
  const dedupeDays = Math.max(1, Number(db.getSetting('dedupe_days')) || 90);
  const consentVersion = db.getSetting('consent_version');
  return conn.transaction(() => {
    const ts = now();
    const existing = conn.prepare(`SELECT * FROM leads WHERE anonymized_at IS NULL AND created_at >= ?
        AND (phone = ? OR email = ?) ORDER BY created_at ASC LIMIT 1`)
      .get(daysAgo(dedupeDays), data.phone, data.email);

    if (existing) {
      const sets = ['submissions = submissions + 1', 'updated_at = ?'];
      const vals = [ts];
      for (const f of ['city', 'interest', 'best_time', 'message']) {
        if (!existing[f] && data[f]) { sets.push(`${f} = ?`); vals.push(data[f]); }
      }
      if (!existing.email && data.email) { sets.push('email = ?'); vals.push(data.email); }
      if (data.marketing && !existing.marketing_opt_in) sets.push('marketing_opt_in = 1');
      // Lead que entrou sem parceiro e voltou por um QR: passa a ter a origem do parceiro
      if (!existing.partner_id && attribution.partnerId && !['convertido'].includes(existing.status)) {
        sets.push('partner_id = ?', 'qr_code_id = ?', 'attribution_source = ?', 'attributed_at = ?');
        vals.push(attribution.partnerId, attribution.qrId, attribution.source, attribution.at);
      }
      conn.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`).run(...vals, existing.id);
      event(conn, existing.id, 'reenvio', { body: 'Formulário enviado novamente pela mesma pessoa.' });
      return { id: existing.id, duplicate: true };
    }

    const info = conn.prepare(`INSERT INTO leads (partner_id, qr_code_id, visitor_id, attribution_source, attributed_at,
        name, phone, email, city, interest, best_time, message, consent_at, consent_version, marketing_opt_in,
        status, submissions, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'novo', 1, ?, ?)`)
      .run(attribution.partnerId, attribution.qrId, attribution.visitorId, attribution.source, attribution.at,
        data.name, data.phone, data.email || null, data.city || null, data.interest || null, data.best_time || null,
        data.message || null, ts, consentVersion, data.marketing ? 1 : 0, ts, ts);
    const id = Number(info.lastInsertRowid);
    event(conn, id, 'criacao', { to: 'novo', body: 'Lead recebido pela landing page.' });
    return { id, duplicate: false };
  })();
}

function get(id) {
  return db.get().prepare(`
    SELECT l.*, p.name AS partner_name, q.label AS qr_label, q.token AS qr_token,
           c.id AS conversion_id, c.converted_at, c.contract_ref, c.plan, c.canceled_at AS conversion_canceled_at,
           cm.id AS commission_id, cm.status AS commission_status, cm.amount_cents
    FROM leads l
    LEFT JOIN partners p ON p.id = l.partner_id
    LEFT JOIN qr_codes q ON q.id = l.qr_code_id
    LEFT JOIN conversions c ON c.lead_id = l.id
    LEFT JOIN commissions cm ON cm.conversion_id = c.id
    WHERE l.id = ?`).get(id);
}

function events(id) {
  return db.get().prepare(`SELECT e.*, u.name AS user_name FROM lead_events e
    LEFT JOIN users u ON u.id = e.user_id WHERE e.lead_id = ? ORDER BY e.created_at DESC, e.id DESC`).all(id);
}

function buildFilter(q) {
  const where = [];
  const params = [];
  if (q.status && LEAD_STATUS[q.status]) { where.push('l.status = ?'); params.push(q.status); }
  if (q.partner === 'direto') where.push('l.partner_id IS NULL');
  else if (q.partner && /^\d+$/.test(q.partner)) { where.push('l.partner_id = ?'); params.push(Number(q.partner)); }
  if (isYmd(q.from)) { where.push('l.created_at >= ?'); params.push(localDayStartUtc(q.from)); }
  if (isYmd(q.to)) { where.push('l.created_at < ?'); params.push(new Date(Date.parse(localDayStartUtc(q.to)) + 86400000).toISOString()); }
  if (q.q) {
    const term = clean(q.q, 80);
    const digits = term.replace(/\D/g, '');
    const parts = ['l.name LIKE ?', 'l.email LIKE ?', 'p.name LIKE ?'];
    params.push(`%${term}%`, `%${term.toLowerCase()}%`, `%${term}%`);
    if (digits.length >= 4) { parts.push('l.phone LIKE ?'); params.push(`%${digits}%`); }
    where.push(`(${parts.join(' OR ')})`);
  }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

function list(q = {}, { limit = 50, offset = 0 } = {}) {
  const { sql, params } = buildFilter(q);
  const conn = db.get();
  const total = conn.prepare(`SELECT COUNT(*) AS n FROM leads l LEFT JOIN partners p ON p.id = l.partner_id ${sql}`).get(...params).n;
  const rows = conn.prepare(`SELECT l.*, p.name AS partner_name FROM leads l
    LEFT JOIN partners p ON p.id = l.partner_id ${sql}
    ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
  return { total, rows };
}

function listAll(q = {}) {
  const { sql, params } = buildFilter(q);
  return db.get().prepare(`SELECT l.*, p.name AS partner_name, q.label AS qr_label, c.converted_at, c.contract_ref,
      cm.status AS commission_status, cm.amount_cents
    FROM leads l LEFT JOIN partners p ON p.id = l.partner_id
    LEFT JOIN qr_codes q ON q.id = l.qr_code_id
    LEFT JOIN conversions c ON c.lead_id = l.id AND c.canceled_at IS NULL
    LEFT JOIN commissions cm ON cm.conversion_id = c.id
    ${sql} ORDER BY l.created_at DESC`).all(...params);
}

/*
 * Mudança de status. Ao marcar "Convertido" registra a conversão e, se o lead tem parceiro,
 * gera a comissão (pendente) com o valor vigente. Ao sair de "Convertido", cancela a conversão
 * e a comissão — exceto se a comissão já foi paga.
 */
function changeStatus(id, to, userId, opts = {}) {
  if (!LEAD_STATUS[to]) throw new BusinessError('Status inválido.');
  const conn = db.get();
  return conn.transaction(() => {
    const lead = get(id);
    if (!lead) throw new BusinessError('Lead não encontrado.');
    if (lead.anonymized_at) throw new BusinessError('Este lead foi anonimizado e não pode ser alterado.');
    const from = lead.status;
    const ts = now();
    const note = clean(opts.note, 1000);

    if (to === 'convertido') {
      const convertedAt = isYmd(opts.converted_at) ? new Date(Date.parse(localDayStartUtc(opts.converted_at)) + 12 * 3600000).toISOString() : ts;
      const contractRef = clean(opts.contract_ref, 80) || null;
      const plan = clean(opts.plan, 80) || null;
      let conversionId = lead.conversion_id;
      if (conversionId) {
        conn.prepare('UPDATE conversions SET converted_at = ?, contract_ref = ?, plan = ?, user_id = ?, canceled_at = NULL, partner_id = ? WHERE id = ?')
          .run(convertedAt, contractRef, plan, userId, lead.partner_id, conversionId);
      } else {
        conversionId = Number(conn.prepare(`INSERT INTO conversions (lead_id, partner_id, converted_at, contract_ref, plan, user_id, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, lead.partner_id, convertedAt, contractRef, plan, userId, ts).lastInsertRowid);
      }
      if (lead.partner_id) {
        const amount = Math.max(0, Number(db.getSetting('commission_cents')) || 4500);
        const existing = conn.prepare('SELECT * FROM commissions WHERE conversion_id = ?').get(conversionId);
        if (!existing) {
          conn.prepare(`INSERT INTO commissions (conversion_id, partner_id, amount_cents, status, created_at)
            VALUES (?, ?, ?, 'pendente', ?)`).run(conversionId, lead.partner_id, amount, ts);
        } else if (existing.status === 'cancelada') {
          conn.prepare(`UPDATE commissions SET status = 'pendente', canceled_at = NULL, cancel_reason = NULL,
            approved_at = NULL, approved_by = NULL WHERE id = ?`).run(existing.id);
        }
      }
      event(conn, id, 'conversao', {
        userId, from, to,
        body: [contractRef ? `Contrato: ${contractRef}` : null, plan ? `Plano: ${plan}` : null, note || null].filter(Boolean).join(' · ') || null,
      });
    } else {
      if (from === 'convertido' && lead.conversion_id) {
        if (lead.commission_status === 'paga') {
          throw new BusinessError('A comissão deste lead já foi paga. Não é possível tirar o lead de Convertido.');
        }
        conn.prepare('UPDATE conversions SET canceled_at = ? WHERE id = ?').run(ts, lead.conversion_id);
        conn.prepare(`UPDATE commissions SET status = 'cancelada', canceled_at = ?, cancel_reason = ?
          WHERE conversion_id = ? AND status IN ('pendente','aprovada')`)
          .run(ts, 'Lead deixou de estar convertido.', lead.conversion_id);
      }
      event(conn, id, 'status', { userId, from, to, body: note || null });
    }
    conn.prepare('UPDATE leads SET status = ?, updated_at = ? WHERE id = ?').run(to, ts, id);
    return { from, to };
  })();
}

function addNote(id, userId, text) {
  const body = clean(text, 2000);
  if (!body) throw new BusinessError('Escreva a observação antes de salvar.');
  const conn = db.get();
  if (!conn.prepare('SELECT 1 FROM leads WHERE id = ?').get(id)) throw new BusinessError('Lead não encontrado.');
  event(conn, id, 'nota', { userId, body });
  conn.prepare('UPDATE leads SET updated_at = ? WHERE id = ?').run(now(), id);
}

// LGPD: elimina os dados pessoais, mantendo apenas números agregados (origem, status, datas)
function anonymize(id, userId) {
  const conn = db.get();
  conn.transaction(() => {
    const lead = conn.prepare('SELECT * FROM leads WHERE id = ?').get(id);
    if (!lead) throw new BusinessError('Lead não encontrado.');
    if (lead.anonymized_at) return;
    conn.prepare(`UPDATE leads SET name = 'Titular anonimizado', phone = ?, email = NULL, city = NULL, message = NULL,
      visitor_id = NULL, marketing_opt_in = 0, anonymized_at = ?, updated_at = ? WHERE id = ?`)
      .run(`anon-${id}`, now(), now(), id);
    conn.prepare(`UPDATE lead_events SET body = NULL WHERE lead_id = ? AND type IN ('nota','conversao','status')`).run(id);
    event(conn, id, 'anonimizacao', { userId, body: 'Dados pessoais eliminados a pedido do titular (LGPD).' });
  })();
}

module.exports = { BusinessError, validatePublic, capture, get, events, list, listAll, changeStatus, addNote, anonymize };
