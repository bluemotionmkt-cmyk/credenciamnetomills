'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const env = process.env;
const isProd = env.NODE_ENV === 'production';
const port = Number(env.PORT || 3000);

// Railway: detectada pelas variáveis que a própria plataforma cria
const onRailway = !!(env.RAILWAY_PROJECT_ID || env.RAILWAY_SERVICE_ID || env.RAILWAY_ENVIRONMENT_NAME);
const volumePath = env.RAILWAY_VOLUME_MOUNT_PATH || '';

// Banco: variável DATABASE_PATH, senão dentro do volume da Railway, senão a pasta data/
const dbPath = env.DATABASE_PATH
  || (volumePath ? path.join(volumePath, 'doctorprime.db') : path.join(__dirname, '..', 'data', 'doctorprime.db'));

// Na Railway o banco precisa ficar no volume; fora dele os dados somem a cada atualização
if (onRailway) {
  const inside = volumePath && path.resolve(dbPath).startsWith(path.resolve(volumePath) + path.sep);
  if (!inside) {
    console.error('\n  FALTA O DISCO PERMANENTE (VOLUME).');
    console.error('  Sem ele, leads, parceiros e comissões seriam apagados a cada atualização, então o sistema não inicia.');
    console.error(volumePath
      ? `  A variável DATABASE_PATH aponta para fora do volume (${volumePath}). Apague essa variável.\n`
      : '  Na Railway: botão direito no quadro do projeto → Volume → conecte a este serviço (caminho /data).\n');
    process.exit(1);
  }
}

// Chave secreta: variável APP_SECRET, senão gerada uma única vez e guardada junto do banco
function loadSecret() {
  if (env.APP_SECRET) return env.APP_SECRET;
  if (!isProd) return 'dev-secret-troque-em-producao-0000000000';
  if (dbPath === ':memory:') return crypto.randomBytes(32).toString('hex');
  const file = path.join(path.dirname(dbPath), 'app-secret.key');
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  } catch { /* ainda não existe */ }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fresh = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, fresh + '\n', { mode: 0o600 });
  console.log('[setup] Chave secreta gerada e guardada junto do banco.');
  return fresh;
}
const secret = loadSecret();
if (!secret || secret.length < 32) {
  throw new Error('APP_SECRET precisa ter pelo menos 32 caracteres.');
}

// Endereço público (gravado nos QR Codes): PUBLIC_BASE_URL, senão o domínio gerado pela Railway
const baseUrl = (env.PUBLIC_BASE_URL
  || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${port}`)).replace(/\/+$/, '');

function parseTrustProxy(v) {
  if (v === undefined || v === '') return isProd ? 1 : false;
  if (v === 'true') return true;
  if (v === 'false') return false;
  const n = Number(v);
  return Number.isNaN(n) ? v : n;
}

module.exports = {
  isProd,
  port,
  onRailway,
  baseUrlIsLocal: /^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(baseUrl),
  // URL pública usada nos QR Codes. Defina o domínio definitivo ANTES de imprimir os totens.
  baseUrl,
  dbPath,
  // Imagens enviadas pelo painel (ficam no mesmo disco do banco)
  uploadsDir: dbPath === ':memory:' ? path.join(os.tmpdir(), 'dp-uploads') : path.join(path.dirname(dbPath), 'uploads'),
  secret,
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  sessionDays: Number(env.SESSION_DAYS || 7),
  timezone: 'America/Sao_Paulo',
  // Deslocamento usado para agrupar datas no SQLite (Brasília, sem horário de verão desde 2019)
  tzOffsetHours: -3,
};
