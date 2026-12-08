'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

function assetVersion(dir) {
  const hash = crypto.createHash('sha1');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach((e) => {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else hash.update(e.name).update(fs.readFileSync(full));
    });
  walk(dir);
  return hash.digest('hex').slice(0, 10);
}
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const config = require('./config');
const media = require('./services/media');
const db = require('./db');
const auth = require('./auth');
const util = require('./util');
const { icon } = require('./icons');

function createApp() {
  db.get(); // garante banco aberto e esquema criado
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));

  app.use(helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: {
        'default-src': ["'self'"],
        'script-src': ["'self'"],
        'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:', 'blob:', 'https://i.ytimg.com'],
        'font-src': ["'self'"],
        'media-src': ["'self'", 'https:'],
        'frame-src': ['https://www.youtube-nocookie.com', 'https://player.vimeo.com'],
        'connect-src': ["'self'"],
        'form-action': ["'self'"],
        'frame-ancestors': ["'none'"],
        'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    crossOriginEmbedderPolicy: false,
    // O YouTube recusa o player (erro 153) quando o site não informa a própria origem.
    // Envia só o domínio (nunca o caminho, que pode ter o código do parceiro).
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    strictTransportSecurity: config.isProd,
  }));

  app.use(express.urlencoded({ extended: true, limit: '50kb' }));
  app.use(express.json({ limit: '20kb' }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: config.isProd ? '7d' : 0, index: false }));

  // Versão dos arquivos de /public (logos, estilos, scripts). Muda sempre que algum deles muda,
  // então o navegador busca a versão nova na hora, apesar do cache de 7 dias.
  app.locals.assetV = assetVersion(path.join(__dirname, '..', 'public'));

  // Helpers disponíveis em todas as views
  app.use((req, res, next) => {
    res.locals.h = util;
    res.locals.icon = icon;
    res.locals.path = req.path;
    res.locals.query = req.query;
    res.locals.user = null;
    res.locals.csrf = '';
    res.locals.baseUrl = config.baseUrl;
    res.locals.baseUrlIsLocal = config.isProd && config.baseUrlIsLocal;
    res.locals.demo = db.getSetting('demo_mode') === '1';
    // Mensagem de retorno (flash) guardada em cookie de uso único
    const raw = util.unsign(req.cookies && req.cookies.dp_flash);
    res.locals.flash = null;
    if (raw) {
      try { res.locals.flash = JSON.parse(Buffer.from(raw, 'base64url').toString()); } catch { /* ignora */ }
      res.clearCookie('dp_flash', { path: '/' });
    }
    res.flash = (type, message) => {
      const v = Buffer.from(JSON.stringify({ type, message })).toString('base64url');
      res.cookie('dp_flash', util.sign(v), { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', maxAge: 60000 });
    };
    next();
  });

  app.use(auth.loadSession);
  app.use((req, res, next) => { res.set('Cache-Control', req.user ? 'no-store' : 'no-cache'); next(); });

  app.get('/healthz', (req, res) => {
    db.get().prepare('SELECT 1').get();
    res.json({ ok: true });
  });

  // Imagens enviadas pelo painel (ex.: foto do topo da landing). Nome com hash: cache longo.
  app.get('/media/:name', (req, res, next) => {
    if (!media.NAME_RE.test(req.params.name)) return next();
    // sendFile responde a pedidos parciais (Range): o vídeo começa a tocar sem baixar o arquivo inteiro
    res.sendFile(path.join(config.uploadsDir, req.params.name), { maxAge: '365d', immutable: true }, (err) => { if (err && !res.headersSent) next(); });
  });
  app.use('/', require('./routes/public'));
  app.use('/admin', require('./routes/admin'));
  app.use('/parceiro', require('./routes/partner'));

  app.use((req, res) => {
    res.status(404).render('public/erro', { title: 'Página não encontrada', message: 'O endereço acessado não existe.' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error(err);
    if (res.headersSent) return;
    res.status(500).render('public/erro', { title: 'Algo deu errado', message: 'Não foi possível concluir a ação. Tente novamente em instantes.' });
  });

  return app;
}

module.exports = { createApp };
