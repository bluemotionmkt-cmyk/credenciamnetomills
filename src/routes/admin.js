'use strict';
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const config = require('../config');
const db = require('../db');
const auth = require('../auth');
const util = require('../util');
const partners = require('../services/partners');
const leads = require('../services/leads');
const commissions = require('../services/commissions');
const stats = require('../services/stats');
const media = require('../services/media');

const router = express.Router();
const { requireRole, verifyCsrf, audit } = auth;
const adminOnly = requireRole('admin');

router.use(requireRole('admin', 'comercial'));
router.use(verifyCsrf);
// Primeiro acesso com senha provisória: obriga a troca antes de usar o painel
router.use((req, res, next) => {
  if (req.user.must_change_password && req.path !== '/conta') return res.redirect(303, '/admin/conta');
  return next();
});

const paramId = (req) => {
  const n = Number(req.params.id);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const notFound = (res, what = 'Registro') => res.status(404).render('public/erro', { title: `${what} não encontrado`, message: 'Ele pode ter sido removido.' });
const partnerOptions = () => db.get().prepare('SELECT id, name, status FROM partners ORDER BY name').all();
const sendCsv = (res, filename, csv) => {
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(csv);
};

/* ------------------------------------------------------------------ Visão geral */
router.get('/', (req, res) => {
  const o = stats.overview();
  const s = stats.series({});
  const top = stats.partnerPerformance({}).rows.filter((r) => r.visits || r.leads || r.conversions).slice(0, 5);
  const recent = leads.list({}, { limit: 8 }).rows;
  res.render('admin/dashboard', {
    title: 'Visão geral', o, top, recent, chart: stats.barChartSvg(s.rows), period: s.period,
    periodTotals: s.rows.reduce((a, r) => ({ leads: a.leads + r.leads, conversions: a.conversions + r.conversions, visits: a.visits + r.visits }), { leads: 0, conversions: 0, visits: 0 }),
  });
});

/* ------------------------------------------------------------------ Parceiros */
router.get('/parceiros', (req, res) => {
  const all = stats.partnerPerformance({ from: '2000-01-01', to: util.localDate() }).rows;
  const q = util.clean(req.query.q, 80).toLowerCase();
  const status = ['ativo', 'inativo'].includes(req.query.status) ? req.query.status : '';
  const rows = all
    .filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.city || '').toLowerCase().includes(q))
    .filter((r) => !status || r.status === status)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  res.render('admin/partners', { title: 'Parceiros', rows, total: all.length, filters: { q: req.query.q || '', status } });
});

router.get('/parceiros/novo', adminOnly, (req, res) => {
  res.render('admin/partner-form', { title: 'Novo parceiro', partner: null, values: {}, errors: {} });
});

router.post('/parceiros', adminOnly, (req, res) => {
  const { data, errors } = partners.validate(req.body);
  if (Object.keys(errors).length) {
    return res.status(422).render('admin/partner-form', { title: 'Novo parceiro', partner: null, values: req.body, errors });
  }
  const id = partners.create(data);
  audit(req, 'partner.create', 'partner', id, { name: data.name });
  res.flash('ok', `${data.name} cadastrado. O QR Code já está pronto para download.`);
  res.redirect(303, `/admin/parceiros/${id}`);
});

router.get('/parceiros/:id', async (req, res) => {
  const id = paramId(req);
  const partner = id && partners.get(id);
  if (!partner) return notFound(res, 'Parceiro');
  const qrs = partners.listQr(id);
  for (const q of qrs) {
    q.url = partners.qrUrl(q.token);
    q.dataUrl = await partners.qrDataUrl(q.token, 360);
  }
  const conn = db.get();
  const visits = conn.prepare(`SELECT v.*, q.label FROM visits v LEFT JOIN qr_codes q ON q.id = v.qr_code_id
    WHERE v.partner_id = ? ORDER BY v.created_at DESC LIMIT 15`).all(id);
  const s = stats.series({}, { partnerId: id });
  res.render('admin/partner', {
    title: partner.name,
    partner,
    kpis: stats.partnerKpis(id),
    qrs,
    visits,
    leadRows: leads.list({ partner: String(id) }, { limit: 15 }).rows,
    commissionRows: commissions.list({ partner: String(id) }),
    paymentRows: commissions.payments(id),
    access: conn.prepare("SELECT id, name, email, active, last_login_at FROM users WHERE partner_id = ? AND role = 'parceiro'").all(id),
    chart: stats.barChartSvg(s.rows),
    canDelete: partners.canDelete(id),
  });
});

router.get('/parceiros/:id/editar', adminOnly, (req, res) => {
  const partner = paramId(req) && partners.get(paramId(req));
  if (!partner) return notFound(res, 'Parceiro');
  res.render('admin/partner-form', { title: `Editar ${partner.name}`, partner, values: partner, errors: {} });
});

router.post('/parceiros/:id', adminOnly, (req, res) => {
  const partner = paramId(req) && partners.get(paramId(req));
  if (!partner) return notFound(res, 'Parceiro');
  const { data, errors } = partners.validate(req.body);
  if (Object.keys(errors).length) {
    return res.status(422).render('admin/partner-form', { title: `Editar ${partner.name}`, partner, values: req.body, errors });
  }
  partners.update(partner.id, data);
  audit(req, 'partner.update', 'partner', partner.id);
  res.flash('ok', 'Dados do parceiro salvos.');
  res.redirect(303, `/admin/parceiros/${partner.id}`);
});

router.post('/parceiros/:id/status', adminOnly, (req, res) => {
  const partner = paramId(req) && partners.get(paramId(req));
  if (!partner) return notFound(res, 'Parceiro');
  const status = req.body.status === 'ativo' ? 'ativo' : 'inativo';
  partners.setStatus(partner.id, status);
  audit(req, `partner.${status === 'ativo' ? 'activate' : 'deactivate'}`, 'partner', partner.id);
  res.flash('ok', status === 'ativo'
    ? `${partner.name} reativado. Os QR Codes voltam a registrar acessos.`
    : `${partner.name} desativado. Os QR Codes param de atribuir novos leads e o acesso do parceiro foi bloqueado.`);
  res.redirect(303, `/admin/parceiros/${partner.id}`);
});

router.post('/parceiros/:id/excluir', adminOnly, (req, res) => {
  const partner = paramId(req) && partners.get(paramId(req));
  if (!partner) return notFound(res, 'Parceiro');
  if (!partners.canDelete(partner.id)) {
    res.flash('erro', 'Este parceiro já tem acessos, leads ou comissões. Desative-o para preservar o histórico.');
    return res.redirect(303, `/admin/parceiros/${partner.id}`);
  }
  partners.remove(partner.id);
  audit(req, 'partner.delete', 'partner', partner.id, { name: partner.name });
  res.flash('ok', `${partner.name} excluído.`);
  res.redirect(303, '/admin/parceiros');
});

router.post('/parceiros/:id/qrcodes', adminOnly, (req, res) => {
  const partner = paramId(req) && partners.get(paramId(req));
  if (!partner) return notFound(res, 'Parceiro');
  const qrId = partners.createQr(partner.id, req.body.label);
  audit(req, 'qr.create', 'qr_code', qrId, { partner_id: partner.id });
  res.flash('ok', 'Novo QR Code gerado.');
  res.redirect(303, `/admin/parceiros/${partner.id}#qrcodes`);
});

router.post('/qrcodes/:id/status', adminOnly, (req, res) => {
  const qr = paramId(req) && partners.getQr(paramId(req));
  if (!qr) return notFound(res, 'QR Code');
  const active = req.body.active === '1';
  partners.setQrActive(qr.id, active);
  audit(req, active ? 'qr.activate' : 'qr.deactivate', 'qr_code', qr.id);
  res.flash('ok', active ? 'QR Code reativado.' : 'QR Code desativado. Leituras dele levam à página sem atribuir parceiro.');
  res.redirect(303, `/admin/parceiros/${qr.partner_id}#qrcodes`);
});

async function sendQr(req, res, format) {
  const qr = paramId(req) && partners.getQr(paramId(req));
  if (!qr) return notFound(res, 'QR Code');
  const name = `qrcode-${partners.fileSlug(qr.partner_name)}-${qr.token}`;
  if (format === 'png') {
    res.set('Content-Type', 'image/png');
    res.set('Content-Disposition', `attachment; filename="${name}.png"`);
    return res.send(await partners.qrPng(qr.token));
  }
  res.set('Content-Type', 'image/svg+xml');
  res.set('Content-Disposition', `attachment; filename="${name}.svg"`);
  return res.send(await partners.qrSvg(qr.token));
}
router.get('/qrcodes/:id/png', (req, res, next) => sendQr(req, res, 'png').catch(next));
router.get('/qrcodes/:id/svg', (req, res, next) => sendQr(req, res, 'svg').catch(next));
router.get('/qrcodes/:id/imprimir', async (req, res) => {
  const qr = paramId(req) && partners.getQr(paramId(req));
  if (!qr) return notFound(res, 'QR Code');
  res.render('print-qr', { title: `Totem A5 — ${qr.partner_name}`, qr, svg: await partners.qrSvg(qr.token), url: partners.qrUrl(qr.token) });
});

// Cria ou redefine o acesso do parceiro à área exclusiva
router.post('/parceiros/:id/acesso', adminOnly, (req, res) => {
  const partner = paramId(req) && partners.get(paramId(req));
  if (!partner) return notFound(res, 'Parceiro');
  const conn = db.get();
  const password = util.generatePassword();
  let user = conn.prepare("SELECT * FROM users WHERE partner_id = ? AND role = 'parceiro'").get(partner.id);
  if (user) {
    conn.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, active = 1 WHERE id = ?').run(auth.hashPassword(password), user.id);
    conn.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    audit(req, 'partner_access.reset', 'user', user.id);
  } else {
    const email = util.normalizeEmail(req.body.email || partner.email);
    if (!util.isEmail(email)) {
      res.flash('erro', 'Informe um e-mail válido para o acesso do parceiro.');
      return res.redirect(303, `/admin/parceiros/${partner.id}#acesso`);
    }
    if (conn.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) {
      res.flash('erro', 'Já existe um usuário com este e-mail.');
      return res.redirect(303, `/admin/parceiros/${partner.id}#acesso`);
    }
    const info = conn.prepare(`INSERT INTO users (name, email, password_hash, role, partner_id, active, must_change_password, created_at)
      VALUES (?, ?, ?, 'parceiro', ?, 1, 1, ?)`)
      .run(partner.contact_name || partner.name, email, auth.hashPassword(password), partner.id, util.now());
    user = { id: Number(info.lastInsertRowid), email };
    audit(req, 'partner_access.create', 'user', user.id);
  }
  res.render('admin/credentials', {
    title: 'Acesso do parceiro', who: partner.name, email: user.email, password,
    loginUrl: `${config.baseUrl}/entrar`, backUrl: `/admin/parceiros/${partner.id}`,
  });
});

/* ------------------------------------------------------------------ Leads */
const LEAD_PAGE = 30;
router.get('/leads', (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const filters = {
    q: util.clean(req.query.q, 80), status: req.query.status || '', partner: req.query.partner || '',
    from: req.query.from || '', to: req.query.to || '',
  };
  const { total, rows } = leads.list(filters, { limit: LEAD_PAGE, offset: (page - 1) * LEAD_PAGE });
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  res.render('admin/leads', {
    title: 'Leads', rows, total, page, pages: Math.max(1, Math.ceil(total / LEAD_PAGE)), filters, qs, partnerList: partnerOptions(),
  });
});

router.get('/leads.csv', adminOnly, (req, res) => {
  const rows = leads.listAll(req.query);
  audit(req, 'export.leads', 'lead', null, { count: rows.length });
  sendCsv(res, `leads-doctor-prime-${util.localDate()}.csv`, util.toCsv([
    { label: 'ID', key: 'id' },
    { label: 'Recebido em', value: (r) => util.fmtDateTime(r.created_at) },
    { label: 'Nome', key: 'name' },
    { label: 'WhatsApp', value: (r) => (r.anonymized_at ? '' : util.fmtPhone(r.phone)) },
    { label: 'E-mail', key: 'email' },
    { label: 'Cidade', key: 'city' },
    { label: 'Interesse', value: (r) => util.INTEREST[r.interest] || '' },
    { label: 'Melhor horário', value: (r) => util.BEST_TIME[r.best_time] || '' },
    { label: 'Parceiro de origem', value: (r) => r.partner_name || 'Acesso direto' },
    { label: 'QR Code', key: 'qr_label' },
    { label: 'Como foi identificado', value: (r) => util.SOURCE_LABEL[r.attribution_source] || r.attribution_source },
    { label: 'Status', value: (r) => util.LEAD_STATUS[r.status] },
    { label: 'Convertido em', value: (r) => (r.converted_at ? util.fmtDate(r.converted_at) : '') },
    { label: 'Contrato', key: 'contract_ref' },
    { label: 'Comissão', value: (r) => (r.amount_cents ? util.money(r.amount_cents) : '') },
    { label: 'Status da comissão', value: (r) => util.COMMISSION_STATUS[r.commission_status] || '' },
    { label: 'Aceita novidades', value: (r) => (r.marketing_opt_in ? 'Sim' : 'Não') },
  ], rows));
});

router.get('/leads/:id', (req, res) => {
  const lead = paramId(req) && leads.get(paramId(req));
  if (!lead) return notFound(res, 'Lead');
  res.render('admin/lead', {
    title: lead.name, lead, events: leads.events(lead.id), commissionValue: Number(db.getSetting('commission_cents')) || 4500,
  });
});

router.post('/leads/:id/status', (req, res) => {
  const id = paramId(req);
  if (!id || !leads.get(id)) return notFound(res, 'Lead');
  try {
    const r = leads.changeStatus(id, req.body.status, req.user.id, req.body);
    audit(req, 'lead.status', 'lead', id, r);
    const lead = leads.get(id);
    let msg = `Status alterado para ${util.LEAD_STATUS[r.to]}.`;
    if (r.to === 'convertido' && lead.commission_id) msg += ` Comissão de ${util.money(lead.amount_cents)} gerada para ${lead.partner_name}.`;
    if (r.to === 'convertido' && !lead.partner_id) msg += ' Lead sem parceiro de origem: nenhuma comissão foi gerada.';
    if (r.from === 'convertido' && r.to !== 'convertido' && lead.commission_id) msg += ' A comissão foi cancelada.';
    res.flash('ok', msg);
  } catch (err) {
    if (!(err instanceof leads.BusinessError)) throw err;
    res.flash('erro', err.message);
  }
  res.redirect(303, `/admin/leads/${id}`);
});

router.post('/leads/:id/notas', (req, res) => {
  const id = paramId(req);
  try {
    leads.addNote(id, req.user.id, req.body.note);
    res.flash('ok', 'Observação registrada.');
  } catch (err) {
    if (!(err instanceof leads.BusinessError)) throw err;
    res.flash('erro', err.message);
  }
  res.redirect(303, `/admin/leads/${id}`);
});

router.post('/leads/:id/anonimizar', adminOnly, (req, res) => {
  const id = paramId(req);
  if (!id || !leads.get(id)) return notFound(res, 'Lead');
  if (req.body.confirm !== 'ANONIMIZAR') {
    res.flash('erro', 'Digite ANONIMIZAR para confirmar a eliminação dos dados pessoais.');
    return res.redirect(303, `/admin/leads/${id}`);
  }
  leads.anonymize(id, req.user.id);
  audit(req, 'lead.anonymize', 'lead', id);
  res.flash('ok', 'Dados pessoais eliminados. Os números de origem e status continuam nos relatórios.');
  res.redirect(303, `/admin/leads/${id}`);
});

/* ------------------------------------------------------------------ Comissões */
router.get('/comissoes', adminOnly, (req, res) => {
  const filters = { status: req.query.status || '', partner: req.query.partner || '' };
  res.render('admin/commissions', {
    title: 'Comissões', rows: commissions.list(filters), totals: commissions.totals(), filters,
    payments: commissions.payments(), partnerList: partnerOptions(),
    value: Number(db.getSetting('commission_cents')) || 4500,
  });
});

function commissionAction(fn, okMsg) {
  return (req, res) => {
    try {
      const out = fn(req);
      res.flash('ok', okMsg(out));
    } catch (err) {
      if (!(err instanceof leads.BusinessError)) throw err;
      res.flash('erro', err.message);
    }
    const qs = new URLSearchParams();
    if (req.body.return_status) qs.set('status', req.body.return_status);
    if (req.body.return_partner) qs.set('partner', req.body.return_partner);
    res.redirect(303, `/admin/comissoes${qs.toString() ? `?${qs}` : ''}`);
  };
}

router.post('/comissoes/aprovar', adminOnly, commissionAction((req) => {
  const n = commissions.approve(req.body.ids, req.user.id);
  audit(req, 'commission.approve', 'commission', null, { ids: req.body.ids, changed: n });
  return n;
}, (n) => (n === 1 ? '1 comissão aprovada.' : `${n} comissões aprovadas.`)));

router.post('/comissoes/cancelar', adminOnly, commissionAction((req) => {
  const n = commissions.cancel(req.body.ids, req.body.reason);
  audit(req, 'commission.cancel', 'commission', null, { ids: req.body.ids, changed: n });
  return n;
}, (n) => (n === 1 ? '1 comissão cancelada.' : `${n} comissões canceladas.`)));

router.post('/comissoes/pagar', adminOnly, commissionAction((req) => {
  const out = commissions.pay(req.body.ids, {
    paidAt: req.body.paid_at, method: req.body.method, reference: req.body.reference, notes: req.body.notes,
  }, req.user.id);
  audit(req, 'commission.pay', 'payment', out.paymentId, out);
  return out;
}, (o) => `Pagamento de ${util.money(o.amount)} registrado (${o.count} ${o.count === 1 ? 'comissão' : 'comissões'}).`));

router.get('/comissoes.csv', adminOnly, (req, res) => {
  const rows = commissions.list(req.query);
  sendCsv(res, `comissoes-doctor-prime-${util.localDate()}.csv`, util.toCsv([
    { label: 'ID', key: 'id' },
    { label: 'Parceiro', key: 'partner_name' },
    { label: 'Chave PIX', key: 'pix_key' },
    { label: 'Lead', value: (r) => `#${r.lead_id}` },
    { label: 'Convertido em', value: (r) => util.fmtDate(r.converted_at) },
    { label: 'Contrato', key: 'contract_ref' },
    { label: 'Valor', value: (r) => util.money(r.amount_cents) },
    { label: 'Status', value: (r) => util.COMMISSION_STATUS[r.status] },
    { label: 'Aprovada em', value: (r) => (r.approved_at ? util.fmtDate(r.approved_at) : '') },
    { label: 'Paga em', value: (r) => (r.paid_at ? util.fmtDate(r.paid_at) : '') },
    { label: 'Comprovante', key: 'payment_reference' },
  ], rows));
});

/* ------------------------------------------------------------------ Relatórios */
router.get('/relatorios', (req, res) => {
  const perf = stats.partnerPerformance(req.query);
  const s = stats.series(req.query);
  const totals = perf.rows.reduce((a, r) => ({
    visits: a.visits + r.visits, leads: a.leads + r.leads, conversions: a.conversions + r.conversions, commission: a.commission + r.commission_cents,
  }), { visits: 0, leads: 0, conversions: 0, commission: 0 });
  const direct = db.get().prepare(`SELECT
      (SELECT COUNT(*) FROM leads WHERE partner_id IS NULL AND created_at >= ? AND created_at < ?) AS leads,
      (SELECT COUNT(*) FROM conversions WHERE partner_id IS NULL AND canceled_at IS NULL AND converted_at >= ? AND converted_at < ?) AS conversions`)
    .get(perf.period.fromIso, perf.period.toIso, perf.period.fromIso, perf.period.toIso);
  res.render('admin/reports', {
    title: 'Relatórios', perf, series: s, totals, direct,
    chart: stats.barChartSvg(s.rows),
    qs: new URLSearchParams({ from: perf.period.from, to: perf.period.to, group: s.group }).toString(),
  });
});

router.get('/relatorios/parceiros.csv', (req, res) => {
  const perf = stats.partnerPerformance(req.query);
  sendCsv(res, `desempenho-parceiros-${perf.period.from}-a-${perf.period.to}.csv`, util.toCsv([
    { label: 'Posição', value: (r) => perf.rows.indexOf(r) + 1 },
    { label: 'Parceiro', key: 'name' },
    { label: 'Cidade', key: 'city' },
    { label: 'Situação', value: (r) => (r.status === 'ativo' ? 'Ativo' : 'Inativo') },
    { label: 'Acessos (leituras do QR)', key: 'visits' },
    { label: 'Visitantes únicos', key: 'visitors' },
    { label: 'Leads', key: 'leads' },
    { label: 'Conversões', key: 'conversions' },
    { label: 'Taxa de conversão', value: (r) => util.pct(r.conversions, r.leads) },
    { label: 'Comissão no período', value: (r) => util.money(r.commission_cents) },
    { label: 'Comissão paga', value: (r) => util.money(r.paid_cents) },
  ], perf.rows));
});

router.get('/relatorios/periodo.csv', (req, res) => {
  const s = stats.series(req.query);
  sendCsv(res, `leads-conversoes-${s.period.from}-a-${s.period.to}.csv`, util.toCsv([
    { label: s.group === 'mes' ? 'Mês' : s.group === 'semana' ? 'Semana (início)' : 'Dia', value: (r) => stats.bucketLabel(r.bucket, s.group) },
    { label: 'Acessos por QR Code', key: 'visits' },
    { label: 'Leads', key: 'leads' },
    { label: 'Conversões', key: 'conversions' },
  ], s.rows));
});

/* ------------------------------------------------------------------ Configurações */
function youtubeId(url) {
  const m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/);
  return m ? m[1] : null;
}

router.get('/configuracoes', adminOnly, (req, res) => {
  const settings = db.getSettings();
  let testimonials = [];
  try { testimonials = JSON.parse(settings.lp_testimonials || '[]'); } catch { testimonials = []; }
  testimonials = testimonials.slice(0, 3).map((t) => ({ name: t.name || '', role: t.role || '', video: t.video || '' }));
  while (testimonials.length < 3) testimonials.push({ name: '', role: '', video: '' });
  res.render('admin/settings', { title: 'Configurações', settings, testimonials, errors: {} });
});

router.post('/configuracoes', adminOnly, (req, res) => {
  const b = req.body;
  const errors = {};
  const days = Number(b.attribution_days);
  if (!Number.isInteger(days) || days < 1 || days > 365) errors.attribution_days = 'Use um número de 1 a 365 dias.';
  const value = Math.round(Number(String(b.commission_value || '').replace(/\./g, '').replace(',', '.')) * 100);
  if (!Number.isFinite(value) || value < 0 || value > 1000000) errors.commission_value = 'Informe um valor válido, por exemplo 45,00.';
  const dedupe = Number(b.dedupe_days);
  if (!Number.isInteger(dedupe) || dedupe < 1 || dedupe > 365) errors.dedupe_days = 'Use um número de 1 a 365 dias.';
  const webhook = util.clean(b.lead_webhook_url, 500);
  if (webhook && !/^https:\/\/[^\s]+$/i.test(webhook)) errors.lead_webhook_url = 'Use um endereço que comece com https://';
  const video = util.clean(b.lp_video_url, 500);
  if (video && !/^(https:\/\/|\/)[^\s]+$/i.test(video)) errors.lp_video_url = 'Use um link do YouTube, Vimeo ou de um arquivo .mp4 (https://).';
  const whatsapp = util.clean(b.lp_whatsapp, 30).replace(/\D/g, '');
  if (whatsapp && (whatsapp.length < 12 || whatsapp.length > 13)) errors.lp_whatsapp = 'Use DDI + DDD + número, por exemplo 5519999999999.';
  const privacyEmail = util.normalizeEmail(b.privacy_contact_email);
  if (privacyEmail && !util.isEmail(privacyEmail)) errors.privacy_contact_email = 'E-mail inválido.';

  const testimonials = [0, 1, 2].map((i) => ({
    name: util.clean(b[`t${i}_name`], 80), role: util.clean(b[`t${i}_role`], 80), video: util.clean(b[`t${i}_video`], 500),
  }));
  testimonials.forEach((t, i) => {
    if (t.video && !/^(https:\/\/|\/)[^\s]+$/i.test(t.video)) errors[`t${i}_video`] = 'Use um link do YouTube, Vimeo ou de um arquivo .mp4 (https://).';
  });
  const heroType = ['imagem', 'video', 'youtube'].includes(b.lp_hero_type) ? b.lp_hero_type : 'imagem';
  const heroYoutube = util.clean(b.lp_hero_youtube, 300);
  if (heroYoutube && !youtubeId(heroYoutube)) errors.lp_hero_youtube = 'Use um link do YouTube, por exemplo https://youtu.be/…';
  if (heroType === 'youtube' && !heroYoutube) errors.lp_hero_youtube = 'Cole o link do vídeo do YouTube para usar esta opção.';
  if (heroType === 'video' && !db.getSetting('lp_hero_video')) errors.lp_hero_type = 'Envie um vídeo antes de escolher esta opção.';
  const overlay = Number(b.lp_hero_overlay);
  if (!Number.isInteger(overlay) || overlay < 0 || overlay > 90) errors.lp_hero_overlay = 'Use um número de 0 a 90.';

  if (Object.keys(errors).length) {
    const settings = { ...db.getSettings(), ...b, lp_hero_type: heroType };
    return res.status(422).render('admin/settings', { title: 'Configurações', settings, testimonials, errors });
  }

  const before = db.getSettings();
  db.setSetting('attribution_days', days);
  db.setSetting('attribution_model', b.attribution_model === 'ultimo' ? 'ultimo' : 'primeiro');
  db.setSetting('commission_cents', value);
  db.setSetting('dedupe_days', dedupe);
  db.setSetting('lead_webhook_url', webhook);
  db.setSetting('lp_headline', util.clean(b.lp_headline, 140) || before.lp_headline);
  db.setSetting('lp_subtitle', util.clean(b.lp_subtitle, 300));
  db.setSetting('lp_video_url', video);
  db.setSetting('lp_whatsapp', whatsapp);
  // guarda os 3 espaços na ordem do painel (um espaço vazio continua vazio na página)
  db.setSetting('lp_testimonials', JSON.stringify(testimonials));
  db.setSetting('lp_hero_button', util.clean(b.lp_hero_button, 40) || before.lp_hero_button);
  db.setSetting('lp_hero_overlay', overlay);
  db.setSetting('lp_testimonial_format', b.lp_testimonial_format === 'horizontal' ? 'horizontal' : 'vertical');
  db.setSetting('lp_hero_type', heroType);
  db.setSetting('lp_hero_youtube', heroYoutube);
  media.cleanup(db.getSettings());
  db.setSetting('privacy_contact_email', privacyEmail);
  db.setSetting('company_legal_name', util.clean(b.company_legal_name, 160) || before.company_legal_name);
  audit(req, 'settings.update', 'settings', null, { commission_cents: value, attribution_days: days });
  res.flash('ok', 'Configurações salvas.');
  res.redirect(303, '/admin/configuracoes');
});

/* Imagens e vídeos da landing (o navegador já reduz as fotos e envia em JPEG; ver public/js/app.js) */
const MEDIA_TARGETS = {
  'topo-imagem': { kinds: ['jpg'], setting: 'lp_hero_image', prefix: 'topo' },
  'topo-video': { kinds: ['mp4', 'webm'], setting: 'lp_hero_video', prefix: 'topo-video' },
  video: { kinds: ['mp4', 'webm'], setting: null, prefix: 'video' },
};
router.post('/midia/:alvo', adminOnly, express.raw({ type: ['image/jpeg', 'video/mp4', 'video/webm'], limit: '62mb' }), (req, res) => {
  const target = MEDIA_TARGETS[req.params.alvo];
  if (!target) return res.status(404).json({ ok: false, message: 'Destino inválido.' });
  const kind = media.kindOf(req.body);
  if (!kind || !target.kinds.includes(kind)) {
    return res.status(400).json({ ok: false, message: target.kinds.includes('jpg') ? 'Envie uma foto JPG, PNG ou WebP.' : 'Envie um vídeo MP4 ou WebM.' });
  }
  const saved = media.save(req.body, target.prefix);
  if (saved.error) return res.status(400).json({ ok: false, message: saved.error });
  if (target.setting) {
    const old = db.getSetting(target.setting);
    db.setSetting(target.setting, saved.url);
    if (old && old !== saved.url) media.remove(old);
  }
  audit(req, 'settings.media_upload', 'settings', null, { alvo: req.params.alvo, size: saved.size });
  res.json({ ok: true, url: saved.url });
});

router.post('/midia/:alvo/remover', adminOnly, (req, res) => {
  const target = MEDIA_TARGETS[req.params.alvo];
  if (!target || !target.setting) return res.status(404).json({ ok: false });
  const old = db.getSetting(target.setting);
  db.setSetting(target.setting, '');
  media.remove(old);
  audit(req, 'settings.media_removed', 'settings', null, { alvo: req.params.alvo });
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ Usuários internos */
router.get('/usuarios', adminOnly, (req, res) => {
  const rows = db.get().prepare(`SELECT u.*, p.name AS partner_name FROM users u LEFT JOIN partners p ON p.id = u.partner_id
    ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'comercial' THEN 1 ELSE 2 END, u.name`).all();
  res.render('admin/users', { title: 'Usuários', rows, errors: {}, values: {} });
});

router.post('/usuarios', adminOnly, (req, res) => {
  const name = util.clean(req.body.name, 120);
  const email = util.normalizeEmail(req.body.email);
  const role = req.body.role === 'admin' ? 'admin' : 'comercial';
  const errors = {};
  if (name.length < 2) errors.name = 'Informe o nome.';
  if (!util.isEmail(email)) errors.email = 'E-mail inválido.';
  else if (db.get().prepare('SELECT 1 FROM users WHERE email = ?').get(email)) errors.email = 'Já existe um usuário com este e-mail.';
  if (Object.keys(errors).length) {
    const rows = db.get().prepare('SELECT u.*, p.name AS partner_name FROM users u LEFT JOIN partners p ON p.id = u.partner_id ORDER BY u.name').all();
    return res.status(422).render('admin/users', { title: 'Usuários', rows, errors, values: req.body });
  }
  const password = util.generatePassword();
  const info = db.get().prepare(`INSERT INTO users (name, email, password_hash, role, active, must_change_password, created_at)
    VALUES (?, ?, ?, ?, 1, 1, ?)`).run(name, email, auth.hashPassword(password), role, util.now());
  audit(req, 'user.create', 'user', Number(info.lastInsertRowid), { role });
  res.render('admin/credentials', {
    title: 'Novo usuário', who: `${name} (${util.ROLE_LABEL[role]})`, email, password,
    loginUrl: `${config.baseUrl}/entrar`, backUrl: '/admin/usuarios',
  });
});

router.post('/usuarios/:id/status', adminOnly, (req, res) => {
  const id = paramId(req);
  if (id === req.user.id) {
    res.flash('erro', 'Você não pode desativar o próprio usuário.');
    return res.redirect(303, '/admin/usuarios');
  }
  const active = req.body.active === '1' ? 1 : 0;
  db.get().prepare('UPDATE users SET active = ? WHERE id = ?').run(active, id);
  if (!active) db.get().prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req, active ? 'user.activate' : 'user.deactivate', 'user', id);
  res.flash('ok', active ? 'Usuário reativado.' : 'Usuário desativado e desconectado.');
  res.redirect(303, '/admin/usuarios');
});

router.post('/usuarios/:id/senha', adminOnly, (req, res) => {
  const id = paramId(req);
  const u = id && db.get().prepare('SELECT * FROM users WHERE id = ?').get(id);
  if (!u) return notFound(res, 'Usuário');
  const password = util.generatePassword();
  db.get().prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(auth.hashPassword(password), id);
  db.get().prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
  audit(req, 'user.reset_password', 'user', id);
  res.render('admin/credentials', {
    title: 'Senha redefinida', who: u.name, email: u.email, password, loginUrl: `${config.baseUrl}/entrar`, backUrl: '/admin/usuarios',
  });
});

/* ------------------------------------------------------------------ Minha conta */
router.get('/conta', (req, res) => {
  res.render('admin/account', { title: 'Minha conta', error: null });
});

router.post('/conta', (req, res) => {
  const u = db.get().prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  const { current, password, confirm } = req.body;
  let error = null;
  if (!auth.authenticate(u.email, current)) error = 'A senha atual não confere.';
  else if (password !== confirm) error = 'A confirmação é diferente da nova senha.';
  else error = auth.validatePassword(password);
  if (error) return res.status(422).render('admin/account', { title: 'Minha conta', error });
  db.get().prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(auth.hashPassword(password), u.id);
  db.get().prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(u.id, req.user.session_id);
  audit(req, 'user.change_password', 'user', u.id);
  res.flash('ok', 'Senha alterada.');
  res.redirect(303, '/admin');
});

module.exports = router;
