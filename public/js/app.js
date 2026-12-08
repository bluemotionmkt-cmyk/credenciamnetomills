(function () {
  'use strict';
  // Confirmação antes de ações sensíveis (desativar, excluir, cancelar)
  document.addEventListener('submit', function (ev) {
    var form = ev.target;
    var btn = ev.submitter;
    var msg = (btn && btn.dataset.confirm) || form.dataset.confirm;
    if (msg && !window.confirm(msg)) ev.preventDefault();
  });

  // Status do lead: mostra os campos do fechamento ao escolher "Convertido"
  var statusForm = document.getElementById('status-form');
  if (statusForm) {
    var conv = document.getElementById('conv-fields');
    statusForm.addEventListener('change', function () {
      var sel = statusForm.querySelector('input[name=status]:checked');
      conv.hidden = !sel || sel.value !== 'convertido';
    });
  }

  // Comissões: seleção em massa e validação dos botões
  var cmForm = document.getElementById('cm-form');
  if (cmForm) {
    var boxes = function () { return Array.prototype.slice.call(cmForm.querySelectorAll('input[name=ids]')); };
    var all = document.getElementById('cm-all');
    var count = document.getElementById('cm-count');
    var update = function () {
      var sel = boxes().filter(function (b) { return b.checked; });
      var pend = sel.filter(function (b) { return b.dataset.status === 'pendente'; }).length;
      var apr = sel.filter(function (b) { return b.dataset.status === 'aprovada'; });
      var partners = {};
      apr.forEach(function (b) { partners[b.dataset.partner] = true; });
      count.textContent = sel.length ? sel.length + (sel.length === 1 ? ' comissão selecionada' : ' comissões selecionadas') +
        ' (' + pend + ' pendentes, ' + apr.length + ' aprovadas).' : 'Nenhuma comissão selecionada.';
      cmForm.querySelectorAll('[data-needs]').forEach(function (b) {
        var need = b.dataset.needs;
        b.disabled = need === 'pendente' ? pend === 0 : need === 'aprovada' ? (apr.length === 0 || Object.keys(partners).length !== 1 || apr.length !== sel.length) : sel.length === 0;
      });
    };
    if (all) all.addEventListener('change', function () { boxes().forEach(function (b) { b.checked = all.checked; }); update(); });
    cmForm.addEventListener('change', update);
    update();
  }

  // Copiar credenciais
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var text = btn.dataset.copy;
      (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject()).then(function () {
        btn.textContent = 'Mensagem copiada';
      }).catch(function () { window.prompt('Copie o texto:', text); });
    });
  });

  // Página de impressão
  document.querySelectorAll('[data-print]').forEach(function (btn) {
    btn.addEventListener('click', function () { window.print(); });
  });
})();

// Configurações › Landing page: envio de foto e vídeos (com progresso) e prévia ao vivo do topo
(function () {
  'use strict';
  var box = document.querySelector('[data-hero-upload]');
  if (!box) return;
  var csrf = box.dataset.csrf;
  var prev = document.getElementById('hero-prev');
  var pImg = document.getElementById('prev-img');
  var pVid = document.getElementById('prev-vid');
  var pTag = document.getElementById('prev-tag');
  var status = document.getElementById('hero-status');
  var ov = document.getElementById('lp_hero_overlay');
  var ovVal = document.getElementById('ov-val');
  var head = document.getElementById('lp_headline');
  var ytInput = document.getElementById('lp_hero_youtube');
  var say = function (el, msg, bad) { if (!el) return; el.textContent = msg; el.classList.toggle('bad', !!bad); };

  if (ov) ov.addEventListener('input', function () { prev.style.setProperty('--ov', ov.value / 100); ovVal.textContent = ov.value + '%'; });
  if (head) head.addEventListener('input', function () { prev.querySelector('.hero-prev-text').textContent = head.value; });

  function ytId(u) { var m = String(u || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/))([\w-]{11})/); return m ? m[1] : null; }
  function type() { var r = box.querySelector('input[name=lp_hero_type]:checked'); return r ? r.value : 'imagem'; }

  // mostra na prévia o fundo escolhido e só os campos daquele tipo
  function render() {
    var t = type();
    box.querySelectorAll('[data-for]').forEach(function (el) { el.hidden = el.dataset.for !== t; });
    var img = prev.dataset.image, video = prev.dataset.video, yt = ytId(ytInput && ytInput.value);
    pVid.hidden = true; pVid.removeAttribute('src');
    var src = img;
    if (t === 'youtube' && !img && yt) src = 'https://i.ytimg.com/vi/' + yt + '/hqdefault.jpg';
    if (src) { pImg.src = src; pImg.hidden = false; } else { pImg.hidden = true; pImg.removeAttribute('src'); }
    if (t === 'video' && video) { pVid.src = video; pVid.hidden = false; pVid.play && pVid.play().catch(function () {}); }
    prev.classList.toggle('empty', !src && !(t === 'video' && video));
    pTag.textContent = t === 'video' ? (video ? 'Vídeo enviado' : 'Envie um vídeo') : t === 'youtube' ? (yt ? 'Vídeo do YouTube' : 'Cole o link do YouTube') : (img ? '' : 'Fundo azul padrão');
  }
  box.addEventListener('change', function (e) { if (e.target.name === 'lp_hero_type') render(); });
  if (ytInput) ytInput.addEventListener('input', render);

  function shrink(f) {
    return createImageBitmap(f).then(function (bmp) {
      var k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
      var c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
      var ctx = c.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(bmp, 0, 0, c.width, c.height);
      return new Promise(function (resolve, reject) { c.toBlob(function (b) { b ? resolve(b) : reject(new Error('blob')); }, 'image/jpeg', 0.84); });
    });
  }

  function send(alvo, blob, ctype, onProgress) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open('POST', '/admin/midia/' + alvo);
      x.setRequestHeader('Content-Type', ctype);
      x.setRequestHeader('X-CSRF-Token', csrf);
      x.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100)); };
      x.onload = function () { var j = {}; try { j = JSON.parse(x.responseText); } catch (e) { /* resposta vazia */ } j.ok ? resolve(j) : reject(new Error(j.message || (x.status === 413 ? 'Arquivo grande demais.' : 'Não foi possível enviar.'))); };
      x.onerror = function () { reject(new Error('Falha de conexão. Tente de novo.')); };
      x.send(blob);
    });
  }

  document.querySelectorAll('input[type=file][data-upload]').forEach(function (input) {
    input.addEventListener('change', function () {
      var f = input.files && input.files[0];
      if (!f) return;
      var alvo = input.dataset.upload, fill = input.dataset.fill;
      var st = fill ? document.querySelector('[data-status-for="' + fill + '"]') : status;
      var isImg = alvo === 'topo-imagem';
      if (isImg && !/^image\/(jpeg|png|webp)$/.test(f.type)) { say(st, 'Use uma foto JPG, PNG ou WebP.', true); input.value = ''; return; }
      if (!isImg && !/^video\/(mp4|webm)$/.test(f.type)) { say(st, 'Use um vídeo MP4 ou WebM. Vídeos .mov do iPhone: exporte como MP4.', true); input.value = ''; return; }
      if (!isImg && f.size > 60 * 1024 * 1024) { say(st, 'O vídeo tem ' + Math.round(f.size / 1048576) + ' MB. O máximo é 60 MB.', true); input.value = ''; return; }
      say(st, isImg ? 'Preparando a foto…' : 'Enviando o vídeo… 0%');
      var job = isImg ? shrink(f).then(function (b) { return send(alvo, b, 'image/jpeg', function (p) { say(st, 'Enviando a foto… ' + p + '%'); }); })
                      : send(alvo, f, f.type, function (p) { say(st, 'Enviando o vídeo… ' + p + '%'); });
      job.then(function (j) {
        if (alvo === 'topo-imagem') { prev.dataset.image = j.url; say(st, 'Foto do topo atualizada.'); }
        if (alvo === 'topo-video') { prev.dataset.video = j.url; say(st, 'Vídeo do topo enviado. Escolha "Vídeo enviado" e clique em Salvar configurações.'); }
        if (fill) { document.getElementById(fill).value = j.url; say(st, 'Vídeo enviado. Clique em Salvar configurações para publicar.'); }
        var rm = document.querySelector('[data-remove="' + alvo + '"]'); if (rm) rm.hidden = false;
        render();
      }).catch(function (err) { say(st, err.message || 'Não foi possível enviar.', true); })
        .then(function () { input.value = ''; });
    });
  });

  document.querySelectorAll('[data-remove]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var alvo = btn.dataset.remove;
      if (!window.confirm(alvo === 'topo-imagem' ? 'Remover a foto do topo?' : 'Remover o vídeo do topo?')) return;
      fetch('/admin/midia/' + alvo + '/remover', { method: 'POST', credentials: 'same-origin', headers: { 'X-CSRF-Token': csrf } })
        .then(function (r) { return r.json(); }).then(function (j) {
          if (!j.ok) throw new Error();
          if (alvo === 'topo-imagem') prev.dataset.image = ''; else prev.dataset.video = '';
          btn.hidden = true; say(status, alvo === 'topo-imagem' ? 'Foto removida.' : 'Vídeo removido.'); render();
        }).catch(function () { say(status, 'Não foi possível remover. Atualize a página e tente de novo.', true); });
    });
  });

  render();
})();
