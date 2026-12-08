'use strict';
const crypto = require('crypto');
const config = require('./config');

const now = () => new Date().toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

const moneyFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const money = (cents) => moneyFmt.format((Number(cents) || 0) / 100);

const dtFmt = new Intl.DateTimeFormat('pt-BR', {
  timeZone: config.timezone, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const dFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: config.timezone, day: '2-digit', month: '2-digit', year: 'numeric' });
const fmtDateTime = (iso) => (iso ? dtFmt.format(new Date(iso)) : '—');
const fmtDate = (iso) => (iso ? dFmt.format(new Date(iso)) : '—');
const intFmt = new Intl.NumberFormat('pt-BR');
const num = (n) => intFmt.format(Number(n) || 0);
const pct = (a, b) => (b > 0 ? `${((a / b) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` : '—');

// Data local (Brasília) no formato YYYY-MM-DD
function localDate(d = new Date()) {
  const shifted = new Date(d.getTime() + config.tzOffsetHours * 3600000);
  return shifted.toISOString().slice(0, 10);
}
// Converte YYYY-MM-DD (data local) para o instante UTC do início do dia
function localDayStartUtc(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - config.tzOffsetHours * 3600000).toISOString();
}
const isYmd = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

function normalizePhone(input) {
  let d = String(input || '').replace(/\D/g, '');
  if ((d.length === 12 || d.length === 13) && d.startsWith('55')) d = d.slice(2);
  if (d.length === 11 && d[2] !== '9') return null; // celular precisa começar com 9
  if (d.length !== 10 && d.length !== 11) return null;
  if (/^0/.test(d) || /^(\d)\1+$/.test(d)) return null;
  return d;
}
function fmtPhone(d) {
  if (!d) return '—';
  if (d.length === 11) return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
  if (d.length === 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return d;
}
const normalizeEmail = (e) => String(e || '').trim().toLowerCase();
const isEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 160;

function clean(str, max = 255) {
  if (str === undefined || str === null) return '';
  return String(str).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

const TOKEN_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function randomToken(len = 8) {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += TOKEN_ALPHABET[bytes[i] % TOKEN_ALPHABET.length];
  return out;
}
const randomId = (bytes = 32) => crypto.randomBytes(bytes).toString('hex');
const uuid = () => crypto.randomUUID();
const isUuid = (s) => typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);

function hmac(value) {
  return crypto.createHmac('sha256', config.secret).update(String(value)).digest('base64url');
}
function sign(value) {
  return `${value}~${hmac(value).slice(0, 32)}`;
}
function unsign(signed) {
  if (typeof signed !== 'string') return null;
  const i = signed.lastIndexOf('~');
  if (i < 1) return null;
  const value = signed.slice(0, i);
  const sig = Buffer.from(signed.slice(i + 1));
  const expected = Buffer.from(hmac(value).slice(0, 32));
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  return value;
}
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
// IP nunca é gravado em claro (LGPD): apenas um hash com chave secreta
const hashIp = (ip) => (ip ? hmac(`ip:${ip}`).slice(0, 24) : null);

function generatePassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(12);
  let out = '';
  for (let i = 0; i < 12; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

function maskName(name) {
  if (!name) return '—';
  const parts = String(name).trim().split(/\s+/);
  if (parts.length === 1) return parts[0];
  return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}

// CSV compatível com Excel em português (separador ";", BOM UTF-8) e protegido contra injeção de fórmulas
function toCsv(columns, rows) {
  const esc = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    if (/[";\n\r]/.test(s)) s = `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [columns.map((c) => esc(c.label)).join(';')];
  for (const r of rows) lines.push(columns.map((c) => esc(typeof c.value === 'function' ? c.value(r) : r[c.key])).join(';'));
  return `\uFEFF${lines.join('\r\n')}\r\n`;
}

const LEAD_STATUS = {
  novo: 'Novo lead',
  em_contato: 'Em contato',
  em_negociacao: 'Em negociação',
  convertido: 'Convertido',
  nao_convertido: 'Não convertido',
};
const COMMISSION_STATUS = { pendente: 'Pendente', aprovada: 'Aprovada', paga: 'Paga', cancelada: 'Cancelada' };
const ROLE_LABEL = { admin: 'Administrador', comercial: 'Comercial', parceiro: 'Parceiro' };
const INTEREST = {
  individual: 'Só para mim',
  familia: 'Para mim e minha família',
  empresa: 'Para minha empresa',
};
const BEST_TIME = { manha: 'Manhã', tarde: 'Tarde', noite: 'Noite', qualquer: 'Qualquer horário' };
const SOURCE_LABEL = {
  cookie: 'QR Code (cookie)',
  visitante: 'QR Code (visitante reconhecido)',
  link: 'Link do parceiro',
  local: 'QR Code (navegador)',
  direto: 'Acesso direto',
};

function isBot(ua) {
  return !ua || /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|telegram|skype|headless|curl|wget|python-requests/i.test(ua);
}

module.exports = {
  now, daysAgo, money, fmtDateTime, fmtDate, num, pct, localDate, localDayStartUtc, isYmd,
  normalizePhone, fmtPhone, normalizeEmail, isEmail, clean, randomToken, randomId, uuid, isUuid,
  sign, unsign, safeEqual, hashIp, generatePassword, maskName, toCsv, isBot,
  LEAD_STATUS, COMMISSION_STATUS, ROLE_LABEL, INTEREST, BEST_TIME, SOURCE_LABEL,
};
