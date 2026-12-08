'use strict';
/*
 * Rastreamento de origem
 * ----------------------
 * 1. O QR Code aponta para /p/<token>. Cada leitura grava uma visita (tabela visits).
 * 2. O visitante recebe dois cookies first-party:
 *    - dp_vid  : identificador aleatório do navegador (sem dado pessoal)
 *    - dp_attr : atribuição assinada (HMAC) "qrId.partnerId.timestamp", com validade = janela configurada
 * 3. A atribuição também é gravada no servidor (tabela visitors), então continua válida
 *    se apenas o cookie dp_attr se perder.
 * 4. Na página, o token do parceiro fica no localStorage como última alternativa
 *    (navegadores que bloqueiam cookies).
 * Ordem usada ao registrar o lead: cookie assinado -> visitante no servidor -> localStorage -> acesso direto.
 */
const config = require('./config');
const db = require('./db');
const { now, uuid, isUuid, sign, unsign, hashIp, isBot, localDate } = require('./util');

const VID_COOKIE = 'dp_vid';
const ATTR_COOKIE = 'dp_attr';

const windowDays = () => Math.max(1, Number(db.getSetting('attribution_days')) || 30);
const windowMs = () => windowDays() * 86400000;
const model = () => (db.getSetting('attribution_model') === 'ultimo' ? 'ultimo' : 'primeiro');
const withinWindow = (iso) => iso && Date.now() - Date.parse(iso) <= windowMs();

function cookieOpts() {
  return { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', maxAge: windowMs() };
}

function activeQrByToken(token) {
  if (typeof token !== 'string' || !/^[a-z2-9]{6,16}$/.test(token)) return null;
  return db.get().prepare(`
    SELECT q.id, q.token, q.partner_id, q.active, p.name AS partner_name, p.status AS partner_status
    FROM qr_codes q JOIN partners p ON p.id = q.partner_id WHERE q.token = ?`).get(token) || null;
}

function isActiveQr(qr) {
  return !!qr && qr.active === 1 && qr.partner_status === 'ativo';
}

function getVisitor(req, res, { create = true } = {}) {
  const conn = db.get();
  let vid = req.cookies && req.cookies[VID_COOKIE];
  let row = isUuid(vid) ? conn.prepare('SELECT * FROM visitors WHERE id = ?').get(vid) : null;
  if (!row) {
    if (!create) return null;
    vid = uuid();
    conn.prepare('INSERT INTO visitors (id, first_seen_at, last_seen_at) VALUES (?, ?, ?)').run(vid, now(), now());
    row = conn.prepare('SELECT * FROM visitors WHERE id = ?').get(vid);
  } else {
    conn.prepare('UPDATE visitors SET last_seen_at = ? WHERE id = ?').run(now(), vid);
  }
  res.cookie(VID_COOKIE, vid, cookieOpts());
  return row;
}

function readCookieAttribution(req) {
  const raw = unsign(req.cookies && req.cookies[ATTR_COOKIE]);
  if (!raw) return null;
  const [qrId, partnerId, ts] = raw.split('.').map(Number);
  if (!qrId || !partnerId || !ts) return null;
  const at = new Date(ts).toISOString();
  if (!withinWindow(at)) return null;
  return { qrId, partnerId, at, source: 'cookie' };
}

function readVisitorAttribution(visitor) {
  if (!visitor || !visitor.partner_id || !withinWindow(visitor.attributed_at)) return null;
  return { qrId: visitor.qr_code_id, partnerId: visitor.partner_id, at: visitor.attributed_at, source: 'visitante' };
}

function partnerIsActive(partnerId) {
  const p = db.get().prepare('SELECT status FROM partners WHERE id = ?').get(partnerId);
  return !!p && p.status === 'ativo';
}

function setAttribution(res, visitor, qr, atIso) {
  const ts = Date.parse(atIso);
  res.cookie(ATTR_COOKIE, sign(`${qr.id}.${qr.partner_id}.${ts}`), cookieOpts());
  db.get().prepare('UPDATE visitors SET partner_id = ?, qr_code_id = ?, attributed_at = ? WHERE id = ?')
    .run(qr.partner_id, qr.id, atIso, visitor.id);
}

function currentAttribution(req, visitor) {
  const a = readCookieAttribution(req) || readVisitorAttribution(visitor);
  return a && partnerIsActive(a.partnerId) ? a : null;
}

// Decide se um novo QR substitui a atribuição atual, conforme o modelo configurado
function attribute(req, res, visitor, qr) {
  const existing = currentAttribution(req, visitor);
  if (existing && model() === 'primeiro' && existing.partnerId !== qr.partner_id) {
    // mantém o parceiro original e renova os cookies com o horário original
    setAttribution(res, visitor, { id: existing.qrId, partner_id: existing.partnerId }, existing.at);
    return existing;
  }
  const at = existing && existing.partnerId === qr.partner_id ? existing.at : now();
  setAttribution(res, visitor, qr, at);
  return { qrId: qr.id, partnerId: qr.partner_id, at, source: 'cookie' };
}

// GET /p/:token — leitura do QR Code
function handleScan(req, res) {
  const qr = activeQrByToken(req.params.token);
  const ua = String(req.get('user-agent') || '');
  if (!isActiveQr(qr)) return res.redirect(302, '/');
  if (isBot(ua)) return res.redirect(302, `/?r=${qr.token}`); // pré-visualizações de link não contam como acesso

  const conn = db.get();
  const visitor = getVisitor(req, res);
  const seen = conn.prepare('SELECT 1 FROM visits WHERE visitor_id = ? AND qr_code_id = ? LIMIT 1').get(visitor.id, qr.id);
  conn.prepare(`INSERT INTO visits (kind, qr_code_id, partner_id, visitor_id, is_unique, ip_hash, user_agent, referrer, created_at)
                VALUES ('qr', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(qr.id, qr.partner_id, visitor.id, seen ? 0 : 1, hashIp(req.ip), ua.slice(0, 200),
      String(req.get('referer') || '').slice(0, 200) || null, now());
  attribute(req, res, visitor, qr);
  return res.redirect(302, `/?r=${qr.token}&utm_source=parceiro&utm_medium=qrcode&utm_campaign=parceiros-locais`);
}

// GET / — devolve o parceiro atribuído (para exibir na página e salvar no localStorage)
function handleLanding(req, res) {
  const ua = String(req.get('user-agent') || '');
  const conn = db.get();
  const visitor = getVisitor(req, res, { create: !isBot(ua) });
  let attr = visitor ? currentAttribution(req, visitor) : null;

  // Link compartilhado com ?r=<token> (sem leitura do QR): atribui se ainda não houver parceiro
  if (!attr && visitor && req.query.r) {
    const qr = activeQrByToken(String(req.query.r));
    if (isActiveQr(qr)) attr = attribute(req, res, visitor, qr);
  }

  // Acesso direto: conta uma visita por visitante por dia
  if (!attr && visitor && !isBot(ua)) {
    const today = localDate();
    const already = conn.prepare(`SELECT 1 FROM visits WHERE kind = 'direto' AND visitor_id = ?
      AND date(created_at, '${config.tzOffsetHours} hours') = ? LIMIT 1`).get(visitor.id, today);
    if (!already) {
      conn.prepare(`INSERT INTO visits (kind, visitor_id, is_unique, ip_hash, user_agent, referrer, created_at)
                    VALUES ('direto', ?, 1, ?, ?, ?, ?)`)
        .run(visitor.id, hashIp(req.ip), ua.slice(0, 200), String(req.get('referer') || '').slice(0, 200) || null, now());
    }
  }

  if (!attr) return null;
  const info = conn.prepare(`SELECT p.name, q.token FROM partners p LEFT JOIN qr_codes q ON q.id = ? WHERE p.id = ?`)
    .get(attr.qrId, attr.partnerId);
  return info ? { partnerName: info.name, token: info.token, at: attr.at } : null;
}

// Resolve a origem no momento do envio do formulário
function resolveForLead(req, res, body) {
  const visitor = getVisitor(req, res);
  const attr = currentAttribution(req, visitor);
  if (attr) return { ...attr, visitorId: visitor.id };

  // Alternativa: token guardado no navegador (localStorage) quando cookies foram bloqueados/limpos
  const token = String(body.ref || '');
  const refTs = Number(body.ref_ts);
  if (token && refTs && Date.now() - refTs <= windowMs() && refTs <= Date.now() + 60000) {
    const qr = activeQrByToken(token);
    if (isActiveQr(qr)) {
      const at = new Date(refTs).toISOString();
      setAttribution(res, visitor, qr, at);
      return { qrId: qr.id, partnerId: qr.partner_id, at, source: 'local', visitorId: visitor.id };
    }
  }
  return { qrId: null, partnerId: null, at: null, source: 'direto', visitorId: visitor.id };
}

module.exports = { handleScan, handleLanding, resolveForLead, windowDays, VID_COOKIE, ATTR_COOKIE };
