'use strict';
const config = require('../config');
const db = require('../db');
const { isYmd, localDate, localDayStartUtc } = require('../util');
const commissions = require('./commissions');

const TZ = `'${config.tzOffsetHours} hours'`;

// Período padrão: últimos 30 dias (datas locais, inclusive)
function period(q = {}) {
  const today = localDate();
  const to = isYmd(q.to) ? q.to : today;
  const from = isYmd(q.from) ? q.from : localDate(new Date(Date.parse(localDayStartUtc(to)) - 29 * 86400000 + 3600000));
  const [a, b] = from <= to ? [from, to] : [to, from];
  return {
    from: a,
    to: b,
    fromIso: localDayStartUtc(a),
    toIso: new Date(Date.parse(localDayStartUtc(b)) + 86400000).toISOString(),
  };
}

function overview() {
  const conn = db.get();
  const c = conn.prepare(`SELECT
      (SELECT COUNT(*) FROM partners) AS partners,
      (SELECT COUNT(*) FROM partners WHERE status = 'ativo') AS partners_active,
      (SELECT COUNT(*) FROM visits WHERE kind = 'qr') AS qr_visits,
      (SELECT COUNT(DISTINCT visitor_id) FROM visits WHERE kind = 'qr') AS qr_visitors,
      (SELECT COUNT(*) FROM visits WHERE kind = 'direto') AS direct_visits,
      (SELECT COUNT(*) FROM leads) AS leads,
      (SELECT COUNT(*) FROM leads WHERE partner_id IS NOT NULL) AS partner_leads,
      (SELECT COUNT(*) FROM leads WHERE status = 'novo') AS leads_new,
      (SELECT COUNT(*) FROM conversions WHERE canceled_at IS NULL) AS conversions,
      (SELECT COUNT(*) FROM conversions WHERE canceled_at IS NULL AND partner_id IS NOT NULL) AS partner_conversions
  `).get();
  c.commissions = commissions.totals();
  return c;
}

function partnerPerformance(q = {}, { partnerId = null } = {}) {
  const p = period(q);
  const range = [p.fromIso, p.toIso];
  const where = partnerId ? 'WHERE pa.id = ?' : '';
  const rows = db.get().prepare(`
    SELECT pa.id, pa.name, pa.city, pa.status,
      (SELECT COUNT(*) FROM visits v WHERE v.partner_id = pa.id AND v.created_at >= ? AND v.created_at < ?) AS visits,
      (SELECT COUNT(DISTINCT v.visitor_id) FROM visits v WHERE v.partner_id = pa.id AND v.created_at >= ? AND v.created_at < ?) AS visitors,
      (SELECT COUNT(*) FROM leads l WHERE l.partner_id = pa.id AND l.created_at >= ? AND l.created_at < ?) AS leads,
      (SELECT COUNT(*) FROM conversions c WHERE c.partner_id = pa.id AND c.canceled_at IS NULL AND c.converted_at >= ? AND c.converted_at < ?) AS conversions,
      (SELECT COALESCE(SUM(cm.amount_cents), 0) FROM commissions cm JOIN conversions c ON c.id = cm.conversion_id
         WHERE cm.partner_id = pa.id AND cm.status <> 'cancelada' AND c.converted_at >= ? AND c.converted_at < ?) AS commission_cents,
      (SELECT COALESCE(SUM(cm.amount_cents), 0) FROM commissions cm JOIN conversions c ON c.id = cm.conversion_id
         WHERE cm.partner_id = pa.id AND cm.status = 'paga' AND c.converted_at >= ? AND c.converted_at < ?) AS paid_cents
    FROM partners pa ${where}
    ORDER BY conversions DESC, leads DESC, visits DESC, pa.name`)
    .all(...range, ...range, ...range, ...range, ...range, ...range, ...(partnerId ? [partnerId] : []));
  return { period: p, rows };
}

function bucketExpr(group, column) {
  if (group === 'mes') return `strftime('%Y-%m', ${column}, ${TZ})`;
  if (group === 'semana') return `date(${column}, ${TZ}, '-6 days', 'weekday 1')`; // segunda-feira da semana
  return `date(${column}, ${TZ})`;
}

function fillDays(from, to) {
  const out = [];
  let t = Date.parse(`${from}T12:00:00Z`);
  const end = Date.parse(`${to}T12:00:00Z`);
  while (t <= end && out.length < 400) { out.push(new Date(t).toISOString().slice(0, 10)); t += 86400000; }
  return out;
}

function series(q = {}, { partnerId = null } = {}) {
  const p = period(q);
  const group = ['dia', 'semana', 'mes'].includes(q.group) ? q.group : 'dia';
  const conn = db.get();
  const pf = partnerId ? 'AND partner_id = ?' : '';
  const extra = partnerId ? [partnerId] : [];
  const leadRows = conn.prepare(`SELECT ${bucketExpr(group, 'created_at')} AS b, COUNT(*) AS n FROM leads
    WHERE created_at >= ? AND created_at < ? ${pf} GROUP BY b`).all(p.fromIso, p.toIso, ...extra);
  const convRows = conn.prepare(`SELECT ${bucketExpr(group, 'converted_at')} AS b, COUNT(*) AS n FROM conversions
    WHERE canceled_at IS NULL AND converted_at >= ? AND converted_at < ? ${pf} GROUP BY b`).all(p.fromIso, p.toIso, ...extra);
  const visitRows = conn.prepare(`SELECT ${bucketExpr(group, 'created_at')} AS b, COUNT(*) AS n FROM visits
    WHERE kind = 'qr' AND created_at >= ? AND created_at < ? ${pf} GROUP BY b`).all(p.fromIso, p.toIso, ...extra);

  const map = new Map();
  const ensure = (b) => { if (!map.has(b)) map.set(b, { bucket: b, leads: 0, conversions: 0, visits: 0 }); return map.get(b); };
  if (group === 'dia') fillDays(p.from, p.to).forEach(ensure);
  leadRows.forEach((r) => { ensure(r.b).leads = r.n; });
  convRows.forEach((r) => { ensure(r.b).conversions = r.n; });
  visitRows.forEach((r) => { ensure(r.b).visits = r.n; });
  const rows = [...map.values()].sort((a, b) => a.bucket.localeCompare(b.bucket));
  return { period: p, group, rows };
}

function partnerKpis(partnerId) {
  const row = db.get().prepare(`SELECT
      (SELECT COUNT(*) FROM visits WHERE partner_id = ?) AS visits,
      (SELECT COUNT(DISTINCT visitor_id) FROM visits WHERE partner_id = ?) AS visitors,
      (SELECT COUNT(*) FROM leads WHERE partner_id = ?) AS leads,
      (SELECT COUNT(*) FROM conversions WHERE partner_id = ? AND canceled_at IS NULL) AS conversions`)
    .get(partnerId, partnerId, partnerId, partnerId);
  row.commissions = commissions.totals(partnerId);
  return row;
}

function bucketLabel(bucket, group) {
  if (group === 'mes') { const [y, m] = bucket.split('-'); return `${m}/${y}`; }
  const [y, m, d] = bucket.split('-');
  return group === 'semana' ? `Sem. ${d}/${m}` : `${d}/${m}/${y}`;
}

// Gráfico de barras em SVG gerado no servidor (sem dependências e sem JavaScript no navegador)
function barChartSvg(rows, { keys = [['leads', 'Leads', 'var(--c-navy-500)'], ['conversions', 'Conversões', 'var(--c-red)']], height = 180 } = {}) {
  const n = rows.length || 1;
  const max = Math.max(1, ...rows.flatMap((r) => keys.map(([k]) => r[k])));
  const W = 720;
  const H = height;
  const pad = { l: 28, r: 8, t: 10, b: 22 };
  const cw = (W - pad.l - pad.r) / n;
  const bw = Math.max(1.5, Math.min(14, (cw * 0.8) / keys.length));
  const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / max);
  const ticks = [0, Math.ceil(max / 2), max].filter((v, i, a) => a.indexOf(v) === i);
  let s = `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Gráfico de ${keys.map((k) => k[1]).join(' e ')}">`;
  for (const t of ticks) {
    s += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" class="chart-grid"/>`;
    s += `<text x="${pad.l - 6}" y="${y(t) + 4}" class="chart-tick" text-anchor="end">${t}</text>`;
  }
  rows.forEach((r, i) => {
    const x0 = pad.l + i * cw + (cw - bw * keys.length) / 2;
    keys.forEach(([k, label, color], j) => {
      const v = r[k];
      const h = H - pad.b - y(v);
      s += `<rect x="${(x0 + j * bw).toFixed(1)}" y="${y(v).toFixed(1)}" width="${(bw - 0.6).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" fill="${color}" rx="1"><title>${r.bucket}: ${v} ${label.toLowerCase()}</title></rect>`;
    });
  });
  const step = Math.ceil(n / 8);
  rows.forEach((r, i) => {
    const isLast = i === n - 1 && (n - 1) % step >= step / 2;
    if (i % step !== 0 && !isLast) return;
    const label = r.bucket.length === 10 ? `${r.bucket.slice(8, 10)}/${r.bucket.slice(5, 7)}` : r.bucket.slice(5);
    s += `<text x="${(pad.l + i * cw + cw / 2).toFixed(1)}" y="${H - 6}" class="chart-tick" text-anchor="middle">${label}</text>`;
  });
  return `<div class="chart-scroll">${s}</svg></div>`;
}

module.exports = { period, overview, partnerPerformance, series, partnerKpis, bucketLabel, barChartSvg };
