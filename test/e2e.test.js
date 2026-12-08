'use strict';
/*
 * Teste de ponta a ponta: sobe a aplicação real com um banco vazio e percorre o fluxo
 * completo da campanha, do cadastro do parceiro ao pagamento da comissão.
 * Rodar: npm test
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');

const DB_FILE = path.join(os.tmpdir(), `dp-e2e-${process.pid}.db`);
process.env.DATABASE_PATH = DB_FILE;
process.env.LEAD_RATE_LIMIT = '100';
process.env.ADMIN_EMAIL = 'admin@teste.com.br';
process.env.ADMIN_PASSWORD = 'SenhaAdmin2026';

const db = require('../src/db');
const util = require('../src/util');

let server;
let BASE;
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

function jar() {
  const c = {};
  return {
    c,
    store(res) {
      for (const h of res.headers.getSetCookie()) {
        const [kv, ...attrs] = h.split(';');
        const i = kv.indexOf('=');
        const k = kv.slice(0, i).trim();
        const v = kv.slice(i + 1);
        const expired = attrs.some((a) => /expires=thu, 01 jan 1970/i.test(a.trim()));
        if (!v || expired) delete c[k]; else c[k] = v;
      }
    },
    header() { return Object.entries(c).map(([k, v]) => `${k}=${v}`).join('; '); },
  };
}

async function req(j, method, url, { form, json, ua } = {}) {
  const headers = { cookie: j.header(), 'user-agent': ua || MOBILE_UA };
  let body;
  if (form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
  if (json) { headers['content-type'] = 'application/json'; body = JSON.stringify(json); }
  const res = await fetch(BASE + url, { method, headers, body, redirect: 'manual' });
  j.store(res);
  const buf = Buffer.from(await res.arrayBuffer());
  return { status: res.status, location: res.headers.get('location'), type: res.headers.get('content-type'), buf, text: buf.toString('utf8') };
}

const csrfOf = (html) => (html.match(/name="_csrf" value="([0-9a-f]+)"/) || [])[1];
const kpi = (html, label) => {
  const m = html.match(new RegExp(`<dt>${label}</dt><dd>([^<]+)`));
  return m ? m[1].trim() : null;
};

async function login(email, password) {
  const j = jar();
  const r = await req(j, 'POST', '/entrar', { form: { email, password } });
  return { j, r };
}

function leadPayload(over = {}) {
  return {
    name: 'Mariana Teste Oliveira', phone: '(19) 99876-5432', email: 'mariana.teste@example.com', city: 'Piracicaba',
    interest: 'familia', best_time: 'tarde', consent: true, marketing: false, started_at: Date.now() - 8000, website: '', ...over,
  };
}

before(async () => {
  for (const f of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`]) fs.rmSync(f, { force: true });
  db.open(DB_FILE);
  require('../src/bootstrap').ensureAdminFromEnv();
  const { createApp } = require('../src/app');
  await new Promise((resolve) => { server = createApp().listen(0, resolve); });
  BASE = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.close();
  db.get().close();
  for (const f of [DB_FILE, `${DB_FILE}-wal`, `${DB_FILE}-shm`]) fs.rmSync(f, { force: true });
});

const ctx = {};

test('1. administrador entra no painel', async () => {
  const { j, r } = await login('admin@teste.com.br', 'SenhaAdmin2026');
  assert.equal(r.status, 303);
  assert.equal(r.location, '/admin');
  const dash = await req(j, 'GET', '/admin');
  assert.equal(dash.status, 200);
  assert.match(dash.text, /Visão geral/);
  ctx.admin = j;
  ctx.csrf = csrfOf((await req(j, 'GET', '/admin/parceiros/novo')).text);
  assert.ok(ctx.csrf, 'token CSRF presente no formulário');
});

test('2. cadastra um novo estabelecimento parceiro', async () => {
  const r = await req(ctx.admin, 'POST', '/admin/parceiros', {
    form: { _csrf: ctx.csrf, name: 'Padaria Teste E2E', city: 'Piracicaba', contact_name: 'João', phone: '19 98765-4321', email: 'padaria@teste.com.br', pix_key: 'padaria@teste.com.br' },
  });
  assert.equal(r.status, 303);
  ctx.partnerId = Number(r.location.match(/\/admin\/parceiros\/(\d+)/)[1]);
  const p = db.get().prepare('SELECT * FROM partners WHERE id = ?').get(ctx.partnerId);
  assert.equal(p.name, 'Padaria Teste E2E');
  assert.equal(p.status, 'ativo');
  assert.equal(p.phone, '19987654321');
});

test('3. QR Code é gerado automaticamente, com download em PNG e SVG', async () => {
  const page = await req(ctx.admin, 'GET', `/admin/parceiros/${ctx.partnerId}`);
  ctx.token = page.text.match(/\/p\/([a-z2-9]{8})/)[1];
  const qr = db.get().prepare('SELECT * FROM qr_codes WHERE token = ?').get(ctx.token);
  assert.equal(qr.partner_id, ctx.partnerId);
  ctx.qrId = qr.id;

  const png = await req(ctx.admin, 'GET', `/admin/qrcodes/${qr.id}/png`);
  assert.equal(png.type, 'image/png');
  assert.equal(png.buf.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.buf.readUInt32BE(16), 2400, 'PNG com 2400 px de largura');
  const svg = await req(ctx.admin, 'GET', `/admin/qrcodes/${qr.id}/svg`);
  assert.match(svg.type, /image\/svg\+xml/);
  assert.match(svg.text, /^<svg/);
  const print = await req(ctx.admin, 'GET', `/admin/qrcodes/${qr.id}/imprimir`);
  assert.match(print.text, /Indicação de <strong>Padaria Teste E2E<\/strong>/);
});

test('4. cliente acessa a landing page pelo QR Code', async () => {
  const visitor = jar();
  const scan = await req(visitor, 'GET', `/p/${ctx.token}`);
  assert.equal(scan.status, 302);
  assert.match(scan.location, new RegExp(`^/\\?r=${ctx.token}`));
  assert.ok(visitor.c.dp_vid && visitor.c.dp_attr, 'cookies de visitante e de atribuição gravados');
  const lp = await req(visitor, 'GET', scan.location);
  assert.equal(lp.status, 200);
  assert.match(lp.text, /Você chegou por indicação de <strong>Padaria Teste E2E<\/strong>/);
  const visit = db.get().prepare('SELECT * FROM visits WHERE partner_id = ?').all(ctx.partnerId);
  assert.equal(visit.length, 1);
  assert.equal(visit[0].kind, 'qr');
  assert.equal(visit[0].is_unique, 1);
  assert.ok(visit[0].ip_hash && !visit[0].ip_hash.includes('127.0.0.1'), 'IP não é gravado em claro');
  ctx.visitor = visitor;
});

test('4b. atribuição continua quando o visitante sai e volta depois', async () => {
  const back = await req(ctx.visitor, 'GET', '/');
  assert.match(back.text, /indicação de <strong>Padaria Teste E2E/);
  // Mesmo se o cookie de atribuição for apagado, o servidor reconhece o visitante
  const copy = jar();
  copy.c.dp_vid = ctx.visitor.c.dp_vid;
  const again = await req(copy, 'GET', '/');
  assert.match(again.text, /indicação de <strong>Padaria Teste E2E/);
});

test('5–7. formulário registra o lead com o parceiro de origem identificado', async () => {
  const r = await req(ctx.visitor, 'POST', '/api/leads', { json: leadPayload() });
  assert.equal(r.status, 201);
  assert.deepEqual(JSON.parse(r.text), { ok: true, firstName: 'Mariana' });
  const lead = db.get().prepare('SELECT * FROM leads WHERE email = ?').get('mariana.teste@example.com');
  assert.ok(lead, 'lead gravado no banco');
  assert.equal(lead.partner_id, ctx.partnerId);
  assert.equal(lead.qr_code_id, ctx.qrId);
  assert.equal(lead.attribution_source, 'cookie');
  assert.equal(lead.phone, '19998765432');
  assert.equal(lead.status, 'novo');
  assert.ok(lead.consent_at);
  ctx.leadId = lead.id;
});

test('evita duplicidade: mesmo WhatsApp não cria outro lead', async () => {
  const r = await req(ctx.visitor, 'POST', '/api/leads', { json: leadPayload({ email: 'outro@example.com' }) });
  assert.equal(r.status, 200);
  const n = db.get().prepare("SELECT COUNT(*) n FROM leads WHERE phone = '19998765432'").get().n;
  assert.equal(n, 1);
  assert.equal(db.get().prepare('SELECT submissions FROM leads WHERE id = ?').get(ctx.leadId).submissions, 2);
});

test('8. administrador visualiza o lead e a origem no painel', async () => {
  const list = await req(ctx.admin, 'GET', '/admin/leads');
  assert.match(list.text, /Mariana Teste Oliveira/);
  assert.match(list.text, /Padaria Teste E2E/);
  const detail = await req(ctx.admin, 'GET', `/admin/leads/${ctx.leadId}`);
  assert.match(detail.text, /Padaria Teste E2E<\/a>/);
  assert.match(detail.text, /QR Code \(cookie\)/);
  const filtered = await req(ctx.admin, 'GET', `/admin/leads?partner=${ctx.partnerId}&q=mariana`);
  assert.match(filtered.text, /1 lead</);
});

test('9–10. status muda para Convertido e gera comissão de R$ 45,00', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/leads/${ctx.leadId}`)).text);
  for (const status of ['em_contato', 'em_negociacao']) {
    const r = await req(ctx.admin, 'POST', `/admin/leads/${ctx.leadId}/status`, { form: { _csrf: csrf, status, note: `Teste ${status}` } });
    assert.equal(r.status, 303);
  }
  const conv = await req(ctx.admin, 'POST', `/admin/leads/${ctx.leadId}/status`, {
    form: { _csrf: csrf, status: 'convertido', contract_ref: 'DP-E2E-001', plan: 'Família', converted_at: util.localDate() },
  });
  assert.equal(conv.status, 303);
  const cm = db.get().prepare(`SELECT cm.* FROM commissions cm JOIN conversions c ON c.id = cm.conversion_id WHERE c.lead_id = ?`).get(ctx.leadId);
  assert.equal(cm.amount_cents, 4500);
  assert.equal(cm.status, 'pendente');
  assert.equal(cm.partner_id, ctx.partnerId);
  ctx.commissionId = cm.id;
  const page = await req(ctx.admin, 'GET', `/admin/leads/${ctx.leadId}`);
  assert.match(page.text, /Comissão de R\$\s45,00 gerada para Padaria Teste E2E/);
  const dash = await req(ctx.admin, 'GET', '/admin');
  assert.equal(kpi(dash.text, 'Conversões'), '1');
  assert.match(kpi(dash.text, 'Comissões'), /R\$\s45,00/);
  assert.equal(kpi(dash.text, 'Taxa de conversão'), '100%');
});

test('11–12. parceiro entra na área exclusiva e vê indicadores e comissão', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/parceiros/${ctx.partnerId}`)).text);
  const cred = await req(ctx.admin, 'POST', `/admin/parceiros/${ctx.partnerId}/acesso`, { form: { _csrf: csrf, email: 'padaria@teste.com.br' } });
  assert.equal(cred.status, 200);
  const tempPass = cred.text.match(/id="temp-pass">([^<]+)</)[1];

  const { j, r } = await login('padaria@teste.com.br', tempPass);
  assert.equal(r.location, '/parceiro/senha', 'primeiro acesso exige troca de senha');
  const blocked = await req(j, 'GET', '/parceiro');
  assert.equal(blocked.location, '/parceiro/senha');
  const pcsrf = csrfOf((await req(j, 'GET', '/parceiro/senha')).text);
  const changed = await req(j, 'POST', '/parceiro/senha', { form: { _csrf: pcsrf, current: tempPass, password: 'PadariaNova2026', confirm: 'PadariaNova2026' } });
  assert.equal(changed.location, '/parceiro');

  const area = await req(j, 'GET', '/parceiro');
  assert.equal(area.status, 200);
  assert.equal(kpi(area.text, 'Acessos'), '1');
  assert.equal(kpi(area.text, 'Leads'), '1');
  assert.equal(kpi(area.text, 'Conversões'), '1');
  assert.match(kpi(area.text, 'Comissões acumuladas'), /R\$\s45,00/);
  assert.match(kpi(area.text, 'Comissões pendentes'), /R\$\s45,00/);
  assert.match(kpi(area.text, 'Comissões pagas'), /R\$\s0,00/);
  assert.match(area.text, /Mariana O\./, 'cliente aparece mascarado');
  assert.doesNotMatch(area.text, /99876|mariana\.teste@example\.com|Teste Oliveira/, 'telefone, e-mail e sobrenome ocultos');
  const png = await req(j, 'GET', `/parceiro/qrcodes/${ctx.qrId}/png`);
  assert.equal(png.type, 'image/png');
  ctx.partnerJar = j;
});

test('comissão é aprovada, paga e aparece como paga para o parceiro', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', '/admin/comissoes')).text);
  let r = await req(ctx.admin, 'POST', '/admin/comissoes/aprovar', { form: { _csrf: csrf, ids: String(ctx.commissionId) } });
  assert.equal(r.status, 303);
  r = await req(ctx.admin, 'POST', '/admin/comissoes/pagar', { form: { _csrf: csrf, ids: String(ctx.commissionId), paid_at: util.localDate(), method: 'PIX', reference: 'E2E-PIX-1' } });
  assert.equal(r.status, 303);
  const cm = db.get().prepare('SELECT * FROM commissions WHERE id = ?').get(ctx.commissionId);
  assert.equal(cm.status, 'paga');
  const pay = db.get().prepare('SELECT * FROM payments WHERE id = ?').get(cm.payment_id);
  assert.equal(pay.amount_cents, 4500);
  const area = await req(ctx.partnerJar, 'GET', '/parceiro');
  assert.match(kpi(area.text, 'Comissões pagas'), /R\$\s45,00/);
  assert.match(kpi(area.text, 'Comissões pendentes'), /R\$\s0,00/);
});

test('lead com comissão paga não pode sair de Convertido', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/leads/${ctx.leadId}`)).text);
  await req(ctx.admin, 'POST', `/admin/leads/${ctx.leadId}/status`, { form: { _csrf: csrf, status: 'nao_convertido' } });
  assert.equal(db.get().prepare('SELECT status FROM leads WHERE id = ?').get(ctx.leadId).status, 'convertido');
});

test('reverter conversão não paga cancela a comissão', async () => {
  const visitor = jar();
  await req(visitor, 'GET', `/p/${ctx.token}`);
  await req(visitor, 'POST', '/api/leads', { json: leadPayload({ name: 'Paulo Reversao', phone: '19991112233', email: 'paulo@example.com' }) });
  const lead = db.get().prepare("SELECT id FROM leads WHERE email = 'paulo@example.com'").get();
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/leads/${lead.id}`)).text);
  await req(ctx.admin, 'POST', `/admin/leads/${lead.id}/status`, { form: { _csrf: csrf, status: 'convertido' } });
  await req(ctx.admin, 'POST', `/admin/leads/${lead.id}/status`, { form: { _csrf: csrf, status: 'em_negociacao' } });
  const cm = db.get().prepare(`SELECT cm.status FROM commissions cm JOIN conversions c ON c.id = cm.conversion_id WHERE c.lead_id = ?`).get(lead.id);
  assert.equal(cm.status, 'cancelada');
});

test('parceiro nunca acessa dados de outro parceiro nem o painel', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', '/admin/parceiros/novo')).text);
  const r = await req(ctx.admin, 'POST', '/admin/parceiros', { form: { _csrf: csrf, name: 'Farmácia Outra' } });
  const otherId = Number(r.location.match(/(\d+)$/)[1]);
  const otherQr = db.get().prepare('SELECT id FROM qr_codes WHERE partner_id = ?').get(otherId);
  for (const url of [`/parceiro/qrcodes/${otherQr.id}/png`, `/parceiro/qrcodes/${otherQr.id}/svg`, `/parceiro/qrcodes/${otherQr.id}/imprimir`]) {
    assert.equal((await req(ctx.partnerJar, 'GET', url)).status, 404, url);
  }
  for (const url of ['/admin', `/admin/parceiros/${otherId}`, `/admin/leads/${ctx.leadId}`, '/admin/leads.csv']) {
    assert.equal((await req(ctx.partnerJar, 'GET', url)).status, 403, url);
  }
  ctx.otherId = otherId;
  ctx.otherToken = db.get().prepare('SELECT token FROM qr_codes WHERE id = ?').get(otherQr.id).token;
});

test('modelo "primeiro parceiro": QR de outro parceiro não rouba a indicação', async () => {
  const v = jar();
  await req(v, 'GET', `/p/${ctx.token}`);
  await req(v, 'GET', `/p/${ctx.otherToken}`);
  await req(v, 'POST', '/api/leads', { json: leadPayload({ name: 'Rita Primeiro Toque', phone: '19992223344', email: 'rita@example.com' }) });
  assert.equal(db.get().prepare("SELECT partner_id FROM leads WHERE email = 'rita@example.com'").get().partner_id, ctx.partnerId);
  assert.equal(db.get().prepare('SELECT COUNT(*) n FROM visits WHERE partner_id = ?').get(ctx.otherId).n, 1, 'leitura do segundo QR é contada');
});

test('atribuição pelo navegador (localStorage) quando os cookies foram apagados', async () => {
  const v = jar();
  await req(v, 'POST', '/api/leads', {
    json: leadPayload({ name: 'Sergio Sem Cookie', phone: '19993334455', email: 'sergio@example.com', ref: ctx.otherToken, ref_ts: Date.now() - 3600000 }),
  });
  const l = db.get().prepare("SELECT partner_id, attribution_source FROM leads WHERE email = 'sergio@example.com'").get();
  assert.equal(l.partner_id, ctx.otherId);
  assert.equal(l.attribution_source, 'local');
});

test('atribuição expira após a janela configurada', async () => {
  const v = jar();
  await req(v, 'POST', '/api/leads', {
    json: leadPayload({ name: 'Tania Expirada', phone: '19994445566', email: 'tania@example.com', ref: ctx.otherToken, ref_ts: Date.now() - 31 * 86400000 }),
  });
  const l = db.get().prepare("SELECT partner_id, attribution_source FROM leads WHERE email = 'tania@example.com'").get();
  assert.equal(l.partner_id, null);
  assert.equal(l.attribution_source, 'direto');
});

test('acesso direto (sem QR) gera lead sem parceiro e sem comissão', async () => {
  const v = jar();
  await req(v, 'GET', '/');
  await req(v, 'POST', '/api/leads', { json: leadPayload({ name: 'Diego Direto', phone: '19995556677', email: 'diego@example.com' }) });
  const l = db.get().prepare("SELECT * FROM leads WHERE email = 'diego@example.com'").get();
  assert.equal(l.partner_id, null);
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/leads/${l.id}`)).text);
  await req(ctx.admin, 'POST', `/admin/leads/${l.id}/status`, { form: { _csrf: csrf, status: 'convertido' } });
  const c = db.get().prepare('SELECT * FROM conversions WHERE lead_id = ?').get(l.id);
  assert.ok(c);
  assert.equal(db.get().prepare('SELECT COUNT(*) n FROM commissions WHERE conversion_id = ?').get(c.id).n, 0);
});

test('parceiro desativado: QR não atribui indicação', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/parceiros/${ctx.otherId}`)).text);
  await req(ctx.admin, 'POST', `/admin/parceiros/${ctx.otherId}/status`, { form: { _csrf: csrf, status: 'inativo' } });
  const v = jar();
  const scan = await req(v, 'GET', `/p/${ctx.otherToken}`);
  assert.equal(scan.location, '/');
  assert.equal(v.c.dp_attr, undefined);
});

test('validações, proteção contra robôs e CSRF', async () => {
  const v = jar();
  const bad = await req(v, 'POST', '/api/leads', { json: leadPayload({ name: 'Ana', phone: '123', email: 'x', consent: false, interest: '' }) });
  assert.equal(bad.status, 422);
  assert.deepEqual(Object.keys(JSON.parse(bad.text).errors).sort(), ['consent', 'email', 'interest', 'name', 'phone']);
  const before = db.get().prepare('SELECT COUNT(*) n FROM leads').get().n;
  await req(v, 'POST', '/api/leads', { json: leadPayload({ name: 'Robo Spam', phone: '19996667788', email: 'bot@example.com', website: 'http://spam' }) });
  assert.equal(db.get().prepare('SELECT COUNT(*) n FROM leads').get().n, before, 'honeypot ignora envio');
  const noCsrf = await req(ctx.admin, 'POST', '/admin/parceiros', { form: { name: 'Sem token' } });
  assert.equal(noCsrf.status, 403);
  const anon = jar();
  assert.equal((await req(anon, 'GET', '/admin')).status, 302);
  assert.equal((await req(anon, 'GET', '/parceiro')).status, 302);
  const wrong = await login('admin@teste.com.br', 'senha-errada');
  assert.equal(wrong.r.status, 401);
});

test('formulário funciona sem JavaScript (envio tradicional)', async () => {
  const v = jar();
  const r = await req(v, 'POST', '/lead', {
    form: { name: 'Clara Sem Script', phone: '19997778899', email: 'clara@example.com', interest: 'individual', consent: 'on', started_at: String(Date.now() - 9000) },
  });
  assert.equal(r.status, 303);
  assert.match(r.location, /^\/obrigado/);
  assert.ok(db.get().prepare("SELECT 1 FROM leads WHERE email = 'clara@example.com'").get());
});

test('LGPD: anonimização apaga dados pessoais e mantém os números', async () => {
  const l = db.get().prepare("SELECT id FROM leads WHERE email = 'clara@example.com'").get();
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/leads/${l.id}`)).text);
  await req(ctx.admin, 'POST', `/admin/leads/${l.id}/anonimizar`, { form: { _csrf: csrf, confirm: 'ANONIMIZAR' } });
  const row = db.get().prepare('SELECT * FROM leads WHERE id = ?').get(l.id);
  assert.equal(row.email, null);
  assert.equal(row.name, 'Titular anonimizado');
  assert.ok(row.anonymized_at);
});

test('relatórios e exportações CSV', async () => {
  const rep = await req(ctx.admin, 'GET', '/admin/relatorios');
  assert.match(rep.text, /Ranking de parceiros/);
  const csv = await req(ctx.admin, 'GET', '/admin/leads.csv');
  assert.match(csv.type, /text\/csv/);
  assert.ok(csv.text.startsWith('\uFEFFID;Recebido em;Nome'));
  assert.match(csv.text, /Padaria Teste E2E/);
  const perf = await req(ctx.admin, 'GET', '/admin/relatorios/parceiros.csv');
  assert.match(perf.text, /Padaria Teste E2E/);
});

test('parceiro desativado perde o acesso imediatamente', async () => {
  const csrf = csrfOf((await req(ctx.admin, 'GET', `/admin/parceiros/${ctx.partnerId}`)).text);
  await req(ctx.admin, 'POST', `/admin/parceiros/${ctx.partnerId}/status`, { form: { _csrf: csrf, status: 'inativo' } });
  const r = await req(ctx.partnerJar, 'GET', '/parceiro');
  assert.equal(r.status, 302);
  assert.match(r.location, /^\/entrar/);
  const again = await login('padaria@teste.com.br', 'PadariaNova2026');
  assert.equal(again.r.status, 401);
});

test('landing: foto e vídeo do topo enviados pelo painel', async () => {
  const conta = await req(ctx.admin, 'GET', '/admin/configuracoes');
  const csrf = csrfOf(conta.text);
  const up = async (alvo, buf, type, token = csrf) => {
    const res = await fetch(`${BASE}/admin/midia/${alvo}`, { method: 'POST', headers: { cookie: ctx.admin.header(), 'content-type': type, 'x-csrf-token': token }, body: buf });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  // sem token de segurança: recusado
  const semToken = await up('topo-imagem', Buffer.alloc(2000, 1), 'image/jpeg', 'x');
  assert.equal(semToken.status, 403);
  // arquivo que não é imagem: recusado
  const falso = await up('topo-imagem', Buffer.alloc(2000, 1), 'image/jpeg');
  assert.equal(falso.status, 400);
  const jpg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(3000, 7)]);
  const foto = await up('topo-imagem', jpg, 'image/jpeg');
  assert.equal(foto.status, 200);
  assert.match(foto.json.url, /^\/media\/topo-[0-9a-f]{12}\.jpg$/);
  // vídeo MP4 (cabeçalho ftyp) para o topo
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom'), Buffer.alloc(5000, 3)]);
  const video = await up('topo-video', mp4, 'video/mp4');
  assert.equal(video.status, 200);
  assert.match(video.json.url, /^\/media\/topo-video-[0-9a-f]{12}\.mp4$/);
  // o arquivo é servido, inclusive em partes (o vídeo começa a tocar sem baixar tudo)
  const parte = await fetch(BASE + video.json.url, { headers: { range: 'bytes=0-99' } });
  assert.equal(parte.status, 206);
  // escolhe o vídeo como fundo e confere a landing
  const form = {
    _csrf: csrf, attribution_days: '30', attribution_model: 'primeiro', commission_value: '45,00', dedupe_days: '30',
    lp_headline: 'Frase de teste do topo', lp_hero_button: 'Ver vídeo', lp_hero_overlay: '60', lp_hero_type: 'video', lp_hero_youtube: '',
    lp_video_url: '', lp_whatsapp: '', lp_subtitle: 'Frase depois do vídeo', lp_testimonial_format: 'vertical',
    t0_name: 'Ana', t0_role: 'Piracicaba', t0_video: 'https://youtube.com/shorts/aqz-KE-bpKQ', company_legal_name: 'Doctor Prime', privacy_contact_email: '',
  };
  const salvo = await req(ctx.admin, 'POST', '/admin/configuracoes', { form });
  assert.equal(salvo.status, 303);
  const lp = await req(jar(), 'GET', '/');
  assert.match(lp.text, /class="hero-vid" src="\/media\/topo-video-[0-9a-f]{12}\.mp4"/);
  assert.match(lp.text, /class="hero-poster" src="\/media\/topo-[0-9a-f]{12}\.jpg"/);
  assert.match(lp.text, /Frase de teste do topo/);
  assert.equal((lp.text.match(/class="dep reveal"/g) || []).length, 3, 'sempre 3 depoimentos');
  assert.match(lp.text, /i\.ytimg\.com\/vi\/aqz-KE-bpKQ/);
  // YouTube como fundo exige link válido
  const ruim = await req(ctx.admin, 'POST', '/admin/configuracoes', { form: { ...form, lp_hero_type: 'youtube', lp_hero_youtube: 'https://exemplo.com/x' } });
  assert.equal(ruim.status, 422);
  const ok = await req(ctx.admin, 'POST', '/admin/configuracoes', { form: { ...form, lp_hero_type: 'youtube', lp_hero_youtube: 'https://youtu.be/dQw4w9WgXcQ' } });
  assert.equal(ok.status, 303);
  const lp2 = await req(jar(), 'GET', '/');
  assert.match(lp2.text, /class="hero-yt" data-yt="dQw4w9WgXcQ"/);
  for (const u of [foto.json.url, video.json.url]) fs.rmSync(path.join(path.dirname(DB_FILE), 'uploads', u.slice(7)), { force: true });
});
