'use strict';
// Imagens e vídeos enviados pelo painel. Ficam no mesmo disco do banco (volume /data na Railway)
// e são servidos em /media/<nome>. O nome leva um hash do conteúdo, então o cache do navegador pode ser longo.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');

const URL_RE = /^\/media\/[a-z0-9-]{1,60}\.(jpg|mp4|webm)$/;
const NAME_RE = /^[a-z0-9-]{1,60}\.(jpg|mp4|webm)$/;
const LIMITS = { jpg: 8 * 1024 * 1024, mp4: 60 * 1024 * 1024, webm: 60 * 1024 * 1024 };

// Tipo real do arquivo pelo conteúdo (não confia na extensão nem no cabeçalho enviado)
function kindOf(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) return null;
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return 'jpg';
  if (buf.toString('latin1', 4, 8) === 'ftyp') return 'mp4';
  if (buf[0] === 0x1A && buf[1] === 0x45 && buf[2] === 0xDF && buf[3] === 0xA3) return 'webm';
  return null;
}

function save(buf, prefix) {
  const kind = kindOf(buf);
  if (!kind) return { error: 'Formato não aceito. Use foto JPG, PNG ou WebP, ou vídeo MP4 ou WebM.' };
  if (buf.length > LIMITS[kind]) return { error: `Arquivo grande demais (máximo de ${Math.round(LIMITS[kind] / 1048576)} MB).` };
  fs.mkdirSync(config.uploadsDir, { recursive: true });
  const name = `${prefix}-${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12)}.${kind}`;
  const file = path.join(config.uploadsDir, name);
  if (!fs.existsSync(file)) fs.writeFileSync(file, buf);
  return { url: `/media/${name}`, kind, size: buf.length };
}

function isLocal(url) {
  return URL_RE.test(String(url || ''));
}

function remove(url) {
  if (isLocal(url)) fs.rm(path.join(config.uploadsDir, url.slice(7)), { force: true }, () => {});
}

// Apaga arquivos que nenhuma configuração usa mais (só os com mais de 2 horas, para não apagar
// um vídeo enviado que ainda não foi salvo no formulário)
function cleanup(settings, minAgeMs = 2 * 3600 * 1000) {
  const used = new Set();
  const add = (u) => { if (isLocal(u)) used.add(u.slice(7)); };
  add(settings.lp_hero_image); add(settings.lp_hero_video); add(settings.lp_video_url);
  try { JSON.parse(settings.lp_testimonials || '[]').forEach((t) => add(t && t.video)); } catch { /* sem depoimentos */ }
  let names = [];
  try { names = fs.readdirSync(config.uploadsDir); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    if (!NAME_RE.test(name) || used.has(name)) continue;
    const file = path.join(config.uploadsDir, name);
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > minAgeMs) { fs.rmSync(file, { force: true }); n += 1; }
    } catch { /* já removido */ }
  }
  return n;
}

module.exports = { kindOf, save, isLocal, remove, cleanup, NAME_RE, URL_RE };
