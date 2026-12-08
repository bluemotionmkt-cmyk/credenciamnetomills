'use strict';
/*
 * Dados de DEMONSTRAÇÃO. Passam pelas mesmas regras do sistema (captura, deduplicação,
 * conversão, comissão, aprovação e pagamento) — apenas as datas são retroagidas.
 * Uso: npm run seed:demo   (em um banco vazio)
 */
const db = require('../src/db');
const auth = require('../src/auth');
const util = require('../src/util');
const partnersSvc = require('../src/services/partners');
const leadsSvc = require('../src/services/leads');
const commissionsSvc = require('../src/services/commissions');

const DEMO_USERS = {
  admin: { email: 'admin@demo.doctorprime.com.br', password: 'DoctorPrime2026', name: 'Admin Demonstração' },
  comercial: { email: 'comercial@demo.doctorprime.com.br', password: 'Comercial2026', name: 'Equipe Comercial' },
  parceiro: { email: 'parceiro@demo.doctorprime.com.br', password: 'Parceiro2026' },
};

function rng(seed) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seed() {
  const conn = db.get();
  if (conn.prepare('SELECT 1 FROM partners LIMIT 1').get()) {
    console.log('[demo] O banco já tem parceiros. Nada foi alterado.');
    return;
  }
  const rand = rng(20261117);
  const pick = (arr) => arr[Math.floor(rand() * arr.length)];
  const between = (a, b) => a + Math.floor(rand() * (b - a + 1));
  const ts = (daysBack, hour = between(8, 21)) => {
    const d = new Date(Date.now() - daysBack * 86400000);
    d.setUTCHours(hour + 3, between(0, 59), between(0, 59), 0);
    return d > new Date() ? new Date(Date.now() - 3600000).toISOString() : d.toISOString();
  };

  db.setSetting('demo_mode', '1');
  db.setSetting('lp_testimonials', JSON.stringify([
    { name: 'Cliente de exemplo 1', role: 'Piracicaba', video: '' },
    { name: 'Cliente de exemplo 2', role: 'Americana', video: '' },
    { name: 'Cliente de exemplo 3', role: 'Limeira', video: '' },
  ]));
  db.setSetting('privacy_contact_email', 'privacidade@demo.doctorprime.com.br');

  const mkUser = (u, role, partnerId = null) => conn.prepare(`INSERT INTO users (name, email, password_hash, role, partner_id, active, must_change_password, created_at)
      VALUES (?, ?, ?, ?, ?, 1, 0, ?)`).run(u.name, u.email, auth.hashPassword(u.password), role, partnerId, util.now()).lastInsertRowid;
  const adminId = Number(mkUser(DEMO_USERS.admin, 'admin'));
  mkUser(DEMO_USERS.comercial, 'comercial');

  const partnerDefs = [
    { name: 'Padaria Pão da Vila', city: 'Piracicaba', contact_name: 'Carlos Menezes', pix_key: 'financeiro@paodavila.com.br', weight: 1.0 },
    { name: 'Farmácia Bem Viver', city: 'Sumaré', contact_name: 'Juliana Prado', pix_key: '12.345.678/0001-90', weight: 0.85 },
    { name: 'Academia Ritmo Fitness', city: 'Americana', contact_name: 'Rafael Lopes', pix_key: '(19) 98888-1020', weight: 0.7 },
    { name: 'Mercado Bom Preço', city: 'Limeira', contact_name: 'Sandra Alves', pix_key: 'sandra.alves@bompreco.com.br', weight: 0.55 },
    { name: 'Pet Shop Amigo Fiel', city: 'Santa Bárbara d\'Oeste', contact_name: 'Bruno Teixeira', pix_key: '', weight: 0.35 },
    { name: 'Ótica Visão Clara', city: 'Rio Claro', contact_name: 'Fernanda Rocha', pix_key: '', weight: 0.15 },
  ];

  const first = ['Ana', 'Bruno', 'Camila', 'Diego', 'Eduarda', 'Felipe', 'Gabriela', 'Henrique', 'Isabela', 'João', 'Larissa', 'Marcos', 'Natália', 'Otávio', 'Patrícia', 'Rafael', 'Sabrina', 'Thiago', 'Vanessa', 'William', 'Aline', 'Caio', 'Débora', 'Fábio', 'Helena', 'Igor', 'Letícia', 'Mateus', 'Paula', 'Renato'];
  const last = ['Silva', 'Santos', 'Oliveira', 'Souza', 'Lima', 'Pereira', 'Costa', 'Ferreira', 'Rodrigues', 'Almeida', 'Nascimento', 'Carvalho', 'Gomes', 'Martins', 'Barbosa', 'Ribeiro'];
  const interests = ['individual', 'familia', 'familia', 'empresa'];
  const times = ['manha', 'tarde', 'noite', 'qualquer'];
  let phoneSeq = 1000;

  const backdateLead = (id, iso) => {
    conn.prepare('UPDATE leads SET created_at = ?, updated_at = ?, consent_at = ?, attributed_at = COALESCE(attributed_at, NULL) WHERE id = ?').run(iso, iso, iso, id);
    conn.prepare("UPDATE lead_events SET created_at = ? WHERE lead_id = ? AND type = 'criacao'").run(iso, id);
  };

  const conversions = [];
  partnerDefs.forEach((def, idx) => {
    const { weight, ...data } = def;
    data.phone = `1999${String(810000 + idx * 37).padStart(7, '0')}`.slice(0, 11);
    data.email = `contato${idx + 1}@parceiro-demo.com.br`;
    const partnerId = partnersSvc.create(data);
    conn.prepare('UPDATE partners SET created_at = ?, updated_at = ? WHERE id = ?').run(ts(50 - idx * 3), ts(50 - idx * 3), partnerId);
    if (idx === 0) mkUser({ ...DEMO_USERS.parceiro, name: def.contact_name }, 'parceiro', partnerId);
    if (idx === 1) partnersSvc.createQr(partnerId, 'Balcão do caixa');
    const qrs = partnersSvc.listQr(partnerId);

    // Leituras de QR Code nos últimos 45 dias
    const nVisitors = Math.round(70 * weight) + between(4, 10);
    for (let v = 0; v < nVisitors; v++) {
      const vid = util.uuid();
      const qr = pick(qrs);
      const day = between(0, 44 - idx * 4 < 3 ? 3 : 44 - idx * 4);
      const firstAt = ts(day);
      conn.prepare('INSERT INTO visitors (id, first_seen_at, last_seen_at, partner_id, qr_code_id, attributed_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(vid, firstAt, firstAt, partnerId, qr.id, firstAt);
      const scans = rand() < 0.2 ? 2 : 1;
      for (let s = 0; s < scans; s++) {
        conn.prepare(`INSERT INTO visits (kind, qr_code_id, partner_id, visitor_id, is_unique, user_agent, created_at)
          VALUES ('qr', ?, ?, ?, ?, ?, ?)`).run(qr.id, partnerId, vid, s === 0 ? 1 : 0,
          pick(['Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', 'Mozilla/5.0 (Linux; Android 15; SM-A556E)', 'Mozilla/5.0 (Linux; Android 14; moto g54)']),
          s === 0 ? firstAt : ts(Math.max(0, day - between(0, 3))));
      }
      // Parte dos visitantes vira lead
      if (rand() < 0.27) {
        const name = `${pick(first)} ${pick(last)}`;
        const result = leadsSvc.capture({
          name, phone: `19${9}${String(80000000 + phoneSeq++)}`.slice(0, 11),
          email: `${util.clean(name).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, '.')}${phoneSeq}@example.com`,
          city: def.city, interest: pick(interests), best_time: pick(times), message: '', marketing: rand() < 0.4,
        }, { partnerId, qrId: qr.id, source: 'cookie', at: firstAt, visitorId: vid });
        const leadAt = new Date(Date.parse(firstAt) + between(1, 20) * 60000).toISOString();
        backdateLead(result.id, leadAt);
        conversions.push({ id: result.id, day, partnerId });
      }
    }
  });

  // Leads de acesso direto (sem parceiro)
  for (let i = 0; i < 7; i++) {
    const vid = util.uuid();
    const day = between(0, 40);
    conn.prepare('INSERT INTO visitors (id, first_seen_at, last_seen_at) VALUES (?, ?, ?)').run(vid, ts(day), ts(day));
    conn.prepare("INSERT INTO visits (kind, visitor_id, is_unique, created_at) VALUES ('direto', ?, 1, ?)").run(vid, ts(day));
    const name = `${pick(first)} ${pick(last)}`;
    const r = leadsSvc.capture({
      name, phone: `19${9}${String(80000000 + phoneSeq++)}`.slice(0, 11), email: `direto${i}.${phoneSeq}@example.com`,
      city: 'Piracicaba', interest: pick(interests), best_time: pick(times), message: '', marketing: false,
    }, { partnerId: null, qrId: null, source: 'direto', at: null, visitorId: vid });
    backdateLead(r.id, ts(day));
    conversions.push({ id: r.id, day, partnerId: null });
  }

  // Andamento comercial
  const commercialEvents = conn.prepare("UPDATE lead_events SET created_at = ? WHERE lead_id = ? AND type <> 'criacao'");
  conversions.sort((a, b) => b.day - a.day).forEach((l, i) => {
    const r = rand();
    const older = l.day > 6;
    let status = 'novo';
    if (older && r < 0.32) status = 'convertido';
    else if (older && r < 0.47) status = 'nao_convertido';
    else if (r < 0.67) status = 'em_negociacao';
    else if (r < 0.85) status = 'em_contato';
    if (status === 'novo') return;
    leadsSvc.changeStatus(l.id, 'em_contato', adminId, { note: i % 3 === 0 ? 'Primeiro contato pelo WhatsApp, pediu retorno.' : '' });
    if (status === 'em_negociacao' || status === 'convertido') leadsSvc.changeStatus(l.id, 'em_negociacao', adminId, {});
    if (status === 'nao_convertido') leadsSvc.changeStatus(l.id, 'nao_convertido', adminId, { note: 'Optou por não assinar agora.' });
    if (status === 'convertido') {
      const convDay = Math.max(0, l.day - between(2, 6));
      leadsSvc.changeStatus(l.id, 'convertido', adminId, {
        converted_at: util.localDate(new Date(Date.now() - convDay * 86400000)),
        contract_ref: `DP-${String(2400 + l.id).padStart(5, '0')}`,
        plan: pick(['Individual', 'Família', 'Família', 'Empresarial']),
      });
    }
    commercialEvents.run(ts(Math.max(0, l.day - 1)), l.id);
  });

  // Comissões: as mais antigas aprovadas; parte delas paga
  const cms = conn.prepare(`SELECT cm.id, cm.partner_id, c.converted_at FROM commissions cm JOIN conversions c ON c.id = cm.conversion_id
    WHERE cm.status = 'pendente' ORDER BY c.converted_at`).all();
  const toApprove = cms.filter((c) => Date.now() - Date.parse(c.converted_at) > 12 * 86400000);
  if (toApprove.length) commissionsSvc.approve(toApprove.map((c) => c.id), adminId);
  const byPartner = {};
  toApprove.forEach((c) => { (byPartner[c.partner_id] = byPartner[c.partner_id] || []).push(c); });
  Object.values(byPartner).slice(0, 2).forEach((list, i) => {
    const pay = list.slice(0, Math.max(1, list.length - 1));
    commissionsSvc.pay(pay.map((c) => c.id), {
      paidAt: util.localDate(new Date(Date.now() - (5 + i * 3) * 86400000)), method: 'PIX', reference: `E${20261100 + i}DEMO`,
    }, adminId);
  });

  // A ótica encerrou a parceria: fica inativa, com o histórico preservado
  const otica = conn.prepare("SELECT id FROM partners WHERE name LIKE 'Ótica%'").get();
  if (otica) partnersSvc.setStatus(otica.id, 'inativo');

  const n = conn.prepare('SELECT (SELECT COUNT(*) FROM partners) p, (SELECT COUNT(*) FROM leads) l, (SELECT COUNT(*) FROM conversions WHERE canceled_at IS NULL) c, (SELECT COUNT(*) FROM visits) v').get();
  console.log(`[demo] ${n.p} parceiros, ${n.v} acessos, ${n.l} leads e ${n.c} conversões criados.`);
  console.log(`[demo] Admin: ${DEMO_USERS.admin.email} / ${DEMO_USERS.admin.password}`);
  console.log(`[demo] Comercial: ${DEMO_USERS.comercial.email} / ${DEMO_USERS.comercial.password}`);
  console.log(`[demo] Parceiro (Padaria Pão da Vila): ${DEMO_USERS.parceiro.email} / ${DEMO_USERS.parceiro.password}`);
}

if (require.main === module) {
  db.open();
  seed();
}

module.exports = { seed, DEMO_USERS };
