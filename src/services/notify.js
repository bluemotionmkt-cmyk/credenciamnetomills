'use strict';
/*
 * Integração opcional: a cada lead novo, envia um POST JSON para a URL configurada em
 * Configurações › Integrações (ex.: Make, Zapier, n8n, CRM ou provedor de WhatsApp).
 * Sem URL configurada, nada é enviado.
 */
const db = require('../db');
const { INTEREST, BEST_TIME } = require('../util');

async function leadCreated(leadId) {
  const url = db.getSetting('lead_webhook_url');
  if (!url || !/^https:\/\//i.test(url)) return { skipped: true };
  const lead = db.get().prepare(`SELECT l.*, p.name AS partner_name FROM leads l
    LEFT JOIN partners p ON p.id = l.partner_id WHERE l.id = ?`).get(leadId);
  if (!lead) return { skipped: true };
  const payload = {
    event: 'lead.created',
    lead: {
      id: lead.id,
      name: lead.name,
      phone: lead.phone,
      email: lead.email,
      city: lead.city,
      interest: INTEREST[lead.interest] || null,
      best_time: BEST_TIME[lead.best_time] || null,
      partner: lead.partner_name || null,
      source: lead.attribution_source,
      created_at: lead.created_at,
    },
  };
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': 'DoctorPrime-Parceiros/1.0' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) console.warn(`[webhook] resposta ${res.status} para o lead ${leadId}`);
    return { ok: res.ok };
  } catch (err) {
    console.warn(`[webhook] falha ao enviar lead ${leadId}: ${err.message}`);
    return { ok: false };
  }
}

module.exports = { leadCreated };
