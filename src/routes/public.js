'use strict';
const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const auth = require('../auth');
const tracking = require('../tracking');
const leads = require('../services/leads');
const notify = require('../services/notify');

const router = express.Router();

const leadLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, limit: Number(process.env.LEAD_RATE_LIMIT || 8), standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (req, res) => res.status(429).json({ ok: false, message: 'Muitos envios em sequência. Aguarde alguns minutos e tente de novo.' }),
});
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false, skipSuccessfulRequests: true,
  handler: (req, res) => res.status(429).render('public/entrar', {
    title: 'Entrar', error: 'Muitas tentativas. Aguarde 15 minutos e tente novamente.', email: '', next: '',
  }),
});

function videoEmbed(url) {
  if (!url) return null;
  let m = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/);
  if (m) {
    return {
      type: 'iframe', yt: m[1], watch: `https://www.youtube.com/watch?v=${m[1]}`,
      src: `https://www.youtube-nocookie.com/embed/${m[1]}?rel=0&modestbranding=1&playsinline=1`,
      thumb: `https://i.ytimg.com/vi/${m[1]}/maxresdefault.jpg`, thumbSmall: `https://i.ytimg.com/vi/${m[1]}/hqdefault.jpg`,
    };
  }
  m = url.match(/vimeo\.com\/(?:video\/)?(\d+)/);
  if (m) return { type: 'iframe', src: `https://player.vimeo.com/video/${m[1]}?dnt=1` };
  if (/^(https:\/\/|\/)[^\s]+\.(mp4|webm)(\?.*)?$/i.test(url)) return { type: 'video', src: url };
  return null;
}

// Fundo do topo: foto, vídeo enviado ou vídeo do YouTube tocando sozinho (sem som, em repetição, sem o player)
function heroData(settings) {
  const image = /^\/media\/[a-z0-9-]+\.jpg$/.test(settings.lp_hero_image || '') ? settings.lp_hero_image : '';
  const video = /^\/media\/[a-z0-9-]+\.(mp4|webm)$/.test(settings.lp_hero_video || '') ? settings.lp_hero_video : '';
  const yt = videoEmbed(settings.lp_hero_youtube);
  let type = settings.lp_hero_type || 'imagem';
  if (type === 'video' && !video) type = 'imagem';
  if (type === 'youtube' && !(yt && yt.yt)) type = 'imagem';
  const poster = image || (type === 'youtube' ? yt.thumb : '');
  return { type, image, video, poster, posterSmall: !image && type === 'youtube' ? yt.thumbSmall : '', yt: type === 'youtube' ? yt.yt : '' };
}

function landingData(settings) {
  let list = [];
  try { list = JSON.parse(settings.lp_testimonials || '[]'); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  // Sempre 3 depoimentos em vídeo; espaço sem link mostra "Vídeo em breve"
  const testimonials = [0, 1, 2].map((i) => {
    const t = list[i] || {};
    return { name: t.name || '', role: t.role || '', embed: videoEmbed(t.video) };
  });
  const overlay = Math.min(90, Math.max(0, Number(settings.lp_hero_overlay) || 0));
  return {
    settings,
    testimonials,
    hero: heroData(settings),
    heroOverlay: (overlay / 100).toFixed(2),
    vertical: settings.lp_testimonial_format !== 'horizontal',
    video: videoEmbed(settings.lp_video_url),
    whatsapp: String(settings.lp_whatsapp || '').replace(/\D/g, ''),
  };
}

router.get('/', (req, res) => {
  const attribution = tracking.handleLanding(req, res);
  const settings = db.getSettings();
  res.render('public/landing', {
    title: 'Doctor Prime',
    attribution,
    attributionDays: tracking.windowDays(),
    errors: {},
    values: {},
    ...landingData(settings),
  });
});

router.get('/p/:token', tracking.handleScan);

async function submitLead(req, res) {
  const wantsJson = req.is('application/json');
  const body = req.body || {};
  const startedAt = Number(body.started_at);

  // Proteção contra robôs: campo invisível preenchido ou envio instantâneo são ignorados em silêncio
  const tooFast = Number.isFinite(startedAt) && startedAt > 0 && Date.now() - startedAt < 1500;
  if ((body.website && String(body.website).trim()) || tooFast) {
    return wantsJson ? res.json({ ok: true, firstName: '' }) : res.redirect(303, '/obrigado');
  }

  const { data, errors } = leads.validatePublic(body);
  if (Object.keys(errors).length) {
    if (wantsJson) return res.status(422).json({ ok: false, errors });
    const attribution = tracking.handleLanding(req, res);
    return res.status(422).render('public/landing', {
      title: 'Doctor Prime', attribution, attributionDays: tracking.windowDays(), errors, values: body,
      ...landingData(db.getSettings()),
    });
  }

  const attribution = tracking.resolveForLead(req, res, body);
  const result = leads.capture(data, attribution);
  if (!result.duplicate) notify.leadCreated(result.id).catch(() => {});
  const firstName = data.name.split(' ')[0];
  if (wantsJson) return res.status(result.duplicate ? 200 : 201).json({ ok: true, firstName });
  return res.redirect(303, `/obrigado?n=${encodeURIComponent(firstName)}`);
}

router.post('/api/leads', leadLimiter, submitLead);
router.post('/lead', leadLimiter, submitLead);

router.get('/obrigado', (req, res) => {
  res.render('public/obrigado', { title: 'Recebemos seu contato', firstName: String(req.query.n || '').slice(0, 40) });
});

router.get('/privacidade', (req, res) => {
  res.render('public/privacidade', { title: 'Política de privacidade', settings: db.getSettings(), attributionDays: tracking.windowDays() });
});

function safeNext(next, role) {
  const fallback = role === 'parceiro' ? '/parceiro' : '/admin';
  if (typeof next !== 'string' || !next.startsWith('/') || next.startsWith('//')) return fallback;
  if (role === 'parceiro' && !next.startsWith('/parceiro')) return fallback;
  if (role !== 'parceiro' && !next.startsWith('/admin')) return fallback;
  return next;
}

router.get('/entrar', (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next, req.user.role));
  res.render('public/entrar', { title: 'Entrar', error: null, email: '', next: String(req.query.next || '') });
});

router.post('/entrar', loginLimiter, (req, res) => {
  const { email, password, next } = req.body || {};
  const user = auth.authenticate(email, password);
  if (!user) {
    return res.status(401).render('public/entrar', {
      title: 'Entrar', error: 'E-mail ou senha incorretos.', email: String(email || '').slice(0, 160), next: String(next || ''),
    });
  }
  auth.createSession(res, user, req);
  req.user = { id: user.id };
  auth.audit(req, 'login', 'user', user.id);
  if (user.must_change_password) return res.redirect(303, user.role === 'parceiro' ? '/parceiro/senha' : '/admin/conta');
  return res.redirect(303, safeNext(next, user.role));
});

router.post('/sair', (req, res) => {
  auth.destroySession(req, res);
  res.redirect(303, '/entrar');
});

router.get('/admin/login', (req, res) => res.redirect('/entrar'));
router.get('/parceiro/login', (req, res) => res.redirect('/entrar'));

module.exports = router;
