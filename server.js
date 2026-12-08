'use strict';
const config = require('./src/config');
const db = require('./src/db');

db.open();
require('./src/bootstrap').ensureAdminFromEnv();

if (process.env.SEED_DEMO === '1') {
  const hasPartners = db.get().prepare('SELECT 1 FROM partners LIMIT 1').get();
  if (!hasPartners) require('./scripts/seed-demo').seed();
}

const { createApp } = require('./src/app');
const app = createApp();
const server = app.listen(config.port, () => {
  console.log(`Doctor Prime Parceiros rodando em ${config.baseUrl} (porta ${config.port})`);
  console.log(`Banco de dados: ${config.dbPath}`);
  console.log(`Painel: ${config.baseUrl}/entrar   |   QR Codes apontam para: ${config.baseUrl}/p/…`);
});

function shutdown() {
  server.close(() => { db.get().close(); process.exit(0); });
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
