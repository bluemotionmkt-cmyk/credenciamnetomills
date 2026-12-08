(function () {
  'use strict';
  var body = document.body;
  var store = {
    get: function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
    set: function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* armazenamento indisponível */ } },
  };

  // 1) Guarda o parceiro atribuído no navegador (alternativa caso os cookies sejam apagados)
  var days = Number(body.dataset.refDays) || 30;
  var ref = body.dataset.ref;
  var refAt = Number(body.dataset.refAt);
  if (ref && refAt) store.set('dp_ref', { t: ref, at: refAt });
  var saved = store.get('dp_ref');
  var savedValid = saved && saved.t && saved.at && Date.now() - saved.at <= days * 86400000;

  var form = document.getElementById('lead-form');
  if (form) {
    if (savedValid) {
      form.elements.ref.value = saved.t;
      form.elements.ref_ts.value = String(saved.at);
    }

    // 2) Máscara de telefone
    var phone = form.elements.phone;
    phone.addEventListener('input', function () {
      var d = phone.value.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '').slice(0, 11);
      var out = d;
      if (d.length > 2) out = '(' + d.slice(0, 2) + ') ' + d.slice(2);
      if (d.length > 6 && d.length <= 10) out = '(' + d.slice(0, 2) + ') ' + d.slice(2, 6) + '-' + d.slice(6);
      if (d.length === 11) out = '(' + d.slice(0, 2) + ') ' + d.slice(2, 7) + '-' + d.slice(7);
      phone.value = out;
    });

    var alertBox = document.getElementById('form-alert');
    var button = form.querySelector('button[type=submit]');

    function setError(name, msg) {
      var el = document.getElementById('e-' + name);
      if (el) el.textContent = msg || '';
      var field = el && el.closest('.field');
      if (field) field.classList.toggle('has-error', !!msg);
    }
    function clearErrors() {
      ['name', 'phone', 'email', 'interest', 'consent'].forEach(function (n) { setError(n, ''); });
      alertBox.classList.remove('show');
      alertBox.textContent = '';
    }
    function showAlert(msg) {
      alertBox.textContent = msg;
      alertBox.classList.add('show');
    }

    // 3) Envio sem recarregar a página (com recuo para envio tradicional se o JavaScript falhar)
    form.addEventListener('submit', function (ev) {
      if (!window.fetch) return;
      ev.preventDefault();
      clearErrors();
      var fd = new FormData(form);
      var data = {};
      fd.forEach(function (v, k) { data[k] = v; });
      data.consent = form.elements.consent.checked;
      data.marketing = form.elements.marketing.checked;

      button.disabled = true;
      button.textContent = 'Enviando…';
      fetch('/api/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(data),
      }).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (json) { return { status: res.status, json: json }; });
      }).then(function (r) {
        if (r.json && r.json.ok) {
          document.getElementById('form-area').hidden = true;
          var ok = document.getElementById('form-success');
          var first = r.json.firstName ? ', ' + r.json.firstName : '';
          ok.querySelector('[data-first-name]').textContent = first;
          ok.hidden = false;
          ok.focus();
          return;
        }
        if (r.status === 422 && r.json.errors) {
          Object.keys(r.json.errors).forEach(function (k) { setError(k, r.json.errors[k]); });
          showAlert('Confira os campos destacados.');
          var firstBad = form.querySelector('.has-error input');
          if (firstBad) firstBad.focus();
        } else {
          showAlert((r.json && r.json.message) || 'Não foi possível enviar agora. Tente novamente em instantes.');
        }
      }).catch(function () {
        showAlert('Sem conexão. Verifique sua internet e tente novamente.');
      }).then(function () {
        button.disabled = false;
        button.textContent = 'Quero receber contato';
      });
    });
  }

  // 4) Aviso de cookies
  var bar = document.getElementById('cookie-bar');
  if (bar && !store.get('dp_cookie_ok')) {
    bar.classList.add('show');
    document.getElementById('cookie-ok').addEventListener('click', function () {
      store.set('dp_cookie_ok', true);
      bar.classList.remove('show');
    });
  }
})();

// Vídeos do YouTube: mostra a capa e só carrega o player quando a pessoa clica (página mais leve)
(function () {
  'use strict';
  Array.prototype.forEach.call(document.querySelectorAll('.yt'), function (a) {
    var img = a.querySelector('img');
    if (img) {
      var fallback = function () {
        if (img.dataset.fallback && img.src !== img.dataset.fallback) img.src = img.dataset.fallback;
        else img.style.visibility = 'hidden';   // sem capa: fica o fundo preto com o botão de play
      };
      // vídeos sem capa em alta resolução devolvem uma imagem cinza de 120 px
      img.addEventListener('load', function () { if (img.naturalWidth && img.naturalWidth <= 120) fallback(); });
      img.addEventListener('error', fallback);
      if (img.complete && img.naturalWidth && img.naturalWidth <= 120) fallback();
    }
    a.addEventListener('click', function (ev) {
      if (!a.dataset.embed) return;
      ev.preventDefault();
      var f = document.createElement('iframe');
      f.src = a.dataset.embed;
      f.title = a.getAttribute('aria-label') || 'Vídeo';
      f.setAttribute('allow', 'accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture; fullscreen');
      f.setAttribute('allowfullscreen', '');
      f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      a.replaceWith(f);
      f.focus();
    });
  });
})();

// Entrada suave das seções ao rolar a página
(function () {
  'use strict';
  var els = document.querySelectorAll('.reveal');
  if (!els.length || !('IntersectionObserver' in window)) return;
  document.documentElement.classList.add('js');
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  Array.prototype.forEach.call(els, function (el) { io.observe(el); });
})();

// Topo: vídeo de fundo (enviado ou do YouTube) e leve efeito de profundidade ao rolar
(function () {
  'use strict';
  var hero = document.querySelector('.hero2');
  if (!hero) return;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // capa do YouTube sem versão em alta resolução: usa a menor
  var poster = hero.querySelector('.hero-poster[data-fallback]');
  if (poster) {
    var fb = function () { if (poster.src !== poster.dataset.fallback) poster.src = poster.dataset.fallback; };
    poster.addEventListener('load', function () { if (poster.naturalWidth && poster.naturalWidth <= 120) fb(); });
    poster.addEventListener('error', fb);
  }

  // vídeo enviado pelo painel: aparece por cima da foto quando começa a tocar
  var vid = hero.querySelector('.hero-vid');
  if (vid) {
    if (reduce) {
      vid.removeAttribute('autoplay'); vid.pause();
      if (!hero.querySelector('.hero-poster')) vid.classList.add('on');
    } else {
      vid.addEventListener('playing', function () { vid.classList.add('on'); });
      var p = vid.play && vid.play();
      if (p && p.catch) p.catch(function () { /* navegador bloqueou: fica a foto */ });
    }
  }

  // vídeo do YouTube como fundo: sem som, em repetição, sem controles, só aparece quando está tocando
  var box = hero.querySelector('.hero-yt');
  if (box && !reduce) {
    var id = box.dataset.yt;
    var f = document.createElement('iframe');
    f.src = 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&mute=1&controls=0&loop=1&playlist=' + id +
      '&playsinline=1&modestbranding=1&rel=0&iv_load_policy=3&disablekb=1&fs=0&enablejsapi=1&origin=' + encodeURIComponent(location.origin);
    f.title = 'Vídeo de fundo';
    f.tabIndex = -1;
    f.setAttribute('aria-hidden', 'true');
    f.setAttribute('allow', 'autoplay; encrypted-media');
    f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    // cobre todo o topo e corta as bordas, onde o YouTube mostraria título e logotipo
    var size = function () {
      var w = hero.clientWidth, h = hero.clientHeight, k = 1.3, iw, ih;
      if (w / h > 16 / 9) { iw = w * k; ih = iw * 9 / 16; } else { ih = h * k; iw = ih * 16 / 9; }
      f.style.width = Math.ceil(iw) + 'px'; f.style.height = Math.ceil(ih) + 'px';
    };
    size(); window.addEventListener('resize', size);
    box.appendChild(f);

    var talk = function (msg) { try { f.contentWindow.postMessage(JSON.stringify(msg), '*'); } catch (e) { /* ainda carregando */ } };
    var heard = false, tries = 0;
    var listen = function () {
      if (heard || tries++ > 20) return;
      talk({ event: 'listening', id: 'dp-topo', channel: 'widget' });
      setTimeout(listen, 400);
    };
    f.addEventListener('load', listen);
    window.addEventListener('message', function (e) {
      if (e.source !== f.contentWindow) return;
      var d; try { d = typeof e.data === 'string' ? JSON.parse(e.data) : e.data; } catch (err) { return; }
      if (!d || !d.event) return;
      heard = true;
      var state = d.event === 'onStateChange' ? d.info : (d.event === 'infoDelivery' && d.info && typeof d.info.playerState === 'number' ? d.info.playerState : null);
      if (d.event === 'onReady') talk({ event: 'command', func: 'mute', args: [] });
      if (state === 1) setTimeout(function () { box.classList.add('on'); }, 400);
      if (state === 2) box.classList.remove('on');
    });
  }

  // profundidade: o fundo desce mais devagar que o conteúdo e o texto some aos poucos
  if (!reduce) {
    var ticking = false;
    var update = function () {
      var h = hero.offsetHeight || 1;
      var p = Math.min(1, Math.max(0, window.scrollY / h));
      hero.style.setProperty('--p', p.toFixed(3));
      ticking = false;
    };
    window.addEventListener('scroll', function () { if (!ticking) { ticking = true; requestAnimationFrame(update); } }, { passive: true });
    update();
  }
})();
