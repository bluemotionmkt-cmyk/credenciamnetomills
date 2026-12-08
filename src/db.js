'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');
const config = require('./config');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS partners (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL,
  document     TEXT,
  contact_name TEXT,
  phone        TEXT,
  email        TEXT,
  address      TEXT,
  city         TEXT,
  pix_key      TEXT,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'ativo' CHECK (status IN ('ativo','inativo')),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id                   INTEGER PRIMARY KEY,
  name                 TEXT NOT NULL,
  email                TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash        TEXT NOT NULL,
  role                 TEXT NOT NULL CHECK (role IN ('admin','comercial','parceiro')),
  partner_id           INTEGER REFERENCES partners(id) ON DELETE CASCADE,
  active               INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at        TEXT,
  created_at           TEXT NOT NULL,
  CHECK ((role = 'parceiro' AND partner_id IS NOT NULL) OR (role <> 'parceiro' AND partner_id IS NULL))
);

CREATE TABLE IF NOT EXISTS sessions (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  csrf       TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  ip_hash    TEXT,
  user_agent TEXT
);

CREATE TABLE IF NOT EXISTS qr_codes (
  id         INTEGER PRIMARY KEY,
  partner_id INTEGER NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
  token      TEXT NOT NULL UNIQUE,
  label      TEXT NOT NULL DEFAULT 'Totem A5',
  active     INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visitors (
  id            TEXT PRIMARY KEY,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  partner_id    INTEGER REFERENCES partners(id) ON DELETE SET NULL,
  qr_code_id    INTEGER REFERENCES qr_codes(id) ON DELETE SET NULL,
  attributed_at TEXT
);

CREATE TABLE IF NOT EXISTS visits (
  id          INTEGER PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('qr','direto')),
  qr_code_id  INTEGER REFERENCES qr_codes(id) ON DELETE SET NULL,
  partner_id  INTEGER REFERENCES partners(id) ON DELETE SET NULL,
  visitor_id  TEXT,
  is_unique   INTEGER NOT NULL DEFAULT 0,
  ip_hash     TEXT,
  user_agent  TEXT,
  referrer    TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_visits_partner ON visits(partner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_visits_visitor ON visits(visitor_id, qr_code_id);
CREATE INDEX IF NOT EXISTS idx_visits_created ON visits(created_at);

CREATE TABLE IF NOT EXISTS leads (
  id                 INTEGER PRIMARY KEY,
  partner_id         INTEGER REFERENCES partners(id) ON DELETE SET NULL,
  qr_code_id         INTEGER REFERENCES qr_codes(id) ON DELETE SET NULL,
  visitor_id         TEXT,
  attribution_source TEXT NOT NULL DEFAULT 'direto',
  attributed_at      TEXT,
  name               TEXT NOT NULL,
  phone              TEXT NOT NULL,
  email              TEXT,
  city               TEXT,
  interest           TEXT,
  best_time          TEXT,
  message            TEXT,
  consent_at         TEXT NOT NULL,
  consent_version    TEXT NOT NULL,
  marketing_opt_in   INTEGER NOT NULL DEFAULT 0,
  status             TEXT NOT NULL DEFAULT 'novo'
                     CHECK (status IN ('novo','em_contato','em_negociacao','convertido','nao_convertido')),
  submissions        INTEGER NOT NULL DEFAULT 1,
  anonymized_at      TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_leads_phone   ON leads(phone);
CREATE INDEX IF NOT EXISTS idx_leads_email   ON leads(email);
CREATE INDEX IF NOT EXISTS idx_leads_partner ON leads(partner_id, created_at);
CREATE INDEX IF NOT EXISTS idx_leads_status  ON leads(status);
CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at);

CREATE TABLE IF NOT EXISTS lead_events (
  id          INTEGER PRIMARY KEY,
  lead_id     INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type        TEXT NOT NULL CHECK (type IN ('criacao','nota','status','reenvio','conversao','anonimizacao')),
  from_status TEXT,
  to_status   TEXT,
  body        TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_lead_events_lead ON lead_events(lead_id, created_at);

CREATE TABLE IF NOT EXISTS conversions (
  id           INTEGER PRIMARY KEY,
  lead_id      INTEGER NOT NULL UNIQUE REFERENCES leads(id) ON DELETE CASCADE,
  partner_id   INTEGER REFERENCES partners(id) ON DELETE SET NULL,
  converted_at TEXT NOT NULL,
  contract_ref TEXT,
  plan         TEXT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  canceled_at  TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversions_partner ON conversions(partner_id, converted_at);

CREATE TABLE IF NOT EXISTS payments (
  id           INTEGER PRIMARY KEY,
  partner_id   INTEGER NOT NULL REFERENCES partners(id),
  amount_cents INTEGER NOT NULL,
  paid_at      TEXT NOT NULL,
  method       TEXT NOT NULL DEFAULT 'PIX',
  reference    TEXT,
  notes        TEXT,
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS commissions (
  id            INTEGER PRIMARY KEY,
  conversion_id INTEGER NOT NULL UNIQUE REFERENCES conversions(id) ON DELETE CASCADE,
  partner_id    INTEGER NOT NULL REFERENCES partners(id),
  amount_cents  INTEGER NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente','aprovada','paga','cancelada')),
  approved_at   TEXT,
  approved_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  paid_at       TEXT,
  payment_id    INTEGER REFERENCES payments(id),
  canceled_at   TEXT,
  cancel_reason TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_commissions_partner ON commissions(partner_id, status);

CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER,
  action     TEXT NOT NULL,
  entity     TEXT,
  entity_id  INTEGER,
  details    TEXT,
  ip_hash    TEXT,
  created_at TEXT NOT NULL
);
`;

const DEFAULT_SETTINGS = {
  attribution_days: '30',
  attribution_model: 'primeiro', // 'primeiro' = o primeiro parceiro mantém o lead; 'ultimo' = último QR escaneado
  commission_cents: '4500',
  dedupe_days: '90',
  consent_version: 'v1',
  demo_mode: '0',
  lp_headline: 'Cuidar da saúde ficou mais simples com a Doctor Prime',
  lp_subtitle: 'Deixe seu contato e um consultor da Doctor Prime explica, sem compromisso, como a assinatura funciona para você e sua família.',
  lp_video_url: '',
  lp_hero_image: '',
  lp_hero_type: 'imagem',
  lp_hero_video: '',
  lp_hero_youtube: '',
  lp_hero_overlay: '55',
  lp_hero_button: 'Conheça a Doctor Prime',
  lp_testimonial_format: 'vertical',
  lp_whatsapp: '',
  lp_testimonials: '[]',
  lead_webhook_url: '',
  privacy_contact_email: '',
  company_legal_name: 'Doctor Prime',
};

let db;

function open(dbPath = config.dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  const insert = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insert.run(k, v);
  return db;
}

function get() {
  if (!db) open();
  return db;
}

function getSetting(key) {
  const row = get().prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : DEFAULT_SETTINGS[key];
}

function getSettings() {
  const rows = get().prepare('SELECT key, value FROM settings').all();
  const out = { ...DEFAULT_SETTINGS };
  for (const r of rows) out[r.key] = r.value;
  return out;
}

function setSetting(key, value) {
  get().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

module.exports = { open, get, getSetting, getSettings, setSetting, DEFAULT_SETTINGS };
