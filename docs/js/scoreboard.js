// Табло волейбола: только чтение документа игры (onSnapshot), рендер DOM.
// Зависит от common.js (scoreboard_query, game_id) и volley.js (VOLLEY).
(function () {
  'use strict';

  var V = window.VOLLEY;
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('stage'), sb = $('sb'), splashEl = $('splash');
  var SWAP_MS = 450;       // уход табло перед сменой раскладки или темы

  var doc = null;          // нормализованный документ
  var empty = false;       // документа нет — прочерки
  var foreign = false;     // документ другого вида спорта — ничего не показываем
  var ready = false;       // первый показ ждёт логотипы и фон (см. gate)
  var cur = null;          // раскладка+тема на экране
  var swapping = false, splashOn = false, splashOut = 0;
  var prevScore = {};

  if (/[?&]bg=1(&|$)/.test(location.search)) stage.classList.add('bgd');

  // сцена 1920×1080 вписывается в окно, как в хоккее и футзале
  function fitStage() { stage.style.transform = 'scale(' + Math.min(innerWidth / 1920, innerHeight / 1080) + ')'; }
  addEventListener('resize', fitStage);
  fitStage();

  // ---------- утилиты ----------
  function str(v) { return String(v == null ? '' : v).trim(); }
  function color(c) { return /^#[0-9a-f]{6}$/i.test(c) ? c : '#888888'; }
  // Цвет текста поверх цвета команды
  function ink(c) {
    var r = parseInt(c.substr(1, 2), 16), g = parseInt(c.substr(3, 2), 16), b = parseInt(c.substr(5, 2), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.65 ? '#0e0e0e' : '#fff';
  }
  // Элемент: класс и дети (строка — textContent, пустое пропускаем)
  function el(tag, cls) {
    var n = document.createElement(tag);
    n.className = cls || '';
    [].slice.call(arguments, 2).forEach(function (c) { if (c != null && c !== '') n.append(c); });
    return n;
  }

  // ---------- подгонка текста: шрифт до 55 % (data-min), дальше многоточие ----------
  function fit(e) {
    e.style.fontSize = '';
    if (!e.clientWidth) return;
    var size = parseFloat(getComputedStyle(e).fontSize), min = size * (+e.dataset.min || .55);
    // высота: название в две строки (заглушка без эмблем) не должно уйти в третью
    while ((e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight * 1.3) && size > min) e.style.fontSize = (size = Math.max(min, size - 1)) + 'px';
  }
  function refit() { stage.querySelectorAll('.nm, .lb, .fit').forEach(fit); }
  if (document.fonts) { document.fonts.ready.then(refit); document.fonts.addEventListener('loadingdone', refit); }

  // ---------- логотипы ----------
  var fsLogo = new Map();  // id -> data URL из teams_volleyball/{id} ('' = нет)
  var fsWait = {};         // id -> Promise ответа
  var badLogo = {};        // src, которые не загрузились
  function goodLogo(id) {
    if (!id || !doc.cfg.logos) return '';  // нет логотипа или «Логотипы» выключены на пульте
    if (fsLogo.has(id)) { var s = fsLogo.get(id); return badLogo[s] ? '' : s; }
    if (!fsWait[id]) {
      fsWait[id] = new Promise(function (res) {
        res(firebase.firestore().collection('teams_volleyball').doc(id).get());
      }).then(function (x) {
        var l = x.exists && x.data().logo;
        return typeof l === 'string' && l.indexOf('data:image/') === 0 ? l : '';
      }).catch(function () { return ''; }).then(function (l) { fsLogo.set(id, l); render(); });
    }
    return '';
  }
  function setLogo(im, src) {
    if (!src) im.removeAttribute('src'); else if (im.getAttribute('src') !== src) im.src = src;
    im.hidden = !src;
    return im;
  }
  // картинки табло переиспользуем, чтобы не мигали при перерисовке
  var tableLogo = { home: el('img', 'lg'), away: el('img', 'lg') };
  stage.addEventListener('error', function (e) {
    var src = e.target.getAttribute && e.target.getAttribute('src');
    if (src) { badLogo[src] = 1; render(); }
  }, true);
  stage.addEventListener('load', refit, true);

  // ---------- табло ----------
  var lbEl = el('div', 'lb');

  function view() { return doc.low ? 'C' : doc.cfg.layout; }  // «Нижняя панель» поверх выбранной раскладки
  function drawTable() {
    var d = doc, lay = view(), over = V.isOver(d), past = V.pastSets(d), bumps = [];
    var period = over ? 'Матч окончен' : (empty ? '–' : d.current_period) + ' партия';

    function num(tag, cls, key, v) {
      var t = empty ? '-' : String(v), n = el(tag, cls, t);
      if (prevScore[key] != null && prevScore[key] !== t) bumps.push(n);
      prevScore[key] = t;
      return n;
    }
    // метка, логотип, название, мяч
    function team(k) {
      var c = el('i', 'c'), src = goodLogo(d[k + '_logo']);
      c.style.background = color(d[k + '_color']);
      return [c, src ? setLogo(tableLogo[k], src) : null, el('span', 'nm', str(d[k + '_team'])),
        d.serve ? el('i', 'sv' + (d.serve === k ? '' : ' no')) : null];
    }
    function won(k) { return num('span', 's', k + 'w', d[k + '_fouls']); }
    function pts(tag, cls, k) { return num(tag, cls, k, d[k + '_score']); }
    function vfv() { return el('span', 'vfv'); }
    // строка A и B: с прошлыми партиями и очками
    function row(k) {
      var h = k === 'home' ? 'h' : 'a', o = h === 'h' ? 'a' : 'h', sets = past.length ? el.apply(null,
        ['span', 'sets'].concat(past.map(function (s) { return el('i', s[h] > s[o] ? 'win' : '', String(s[h])); }))) : null;
      return el.apply(null, ['div', 'r'].concat(team(k), [sets, won(k), pts('span', 'pt', k)]));
    }
    // блок команды в C и D
    function side(k) { return el.apply(null, ['div', 'tm ' + k.charAt(0)].concat(team(k), [won(k)])); }
    function score() { return el('div', 'sc', pts('b', '', 'home'), ':', pts('b', '', 'away')); }
    function list(sep) { return past.map(function (s) { return s.h + ':' + s.a; }).join(sep); }

    var w = el('div', 'w ' + lay);
    if (lay === 'A') w.append(el('div', 'bd', vfv()), el('div', '', row('home'), row('away')));
    else if (lay === 'B') w.append(el('div', 'hd', vfv(), el('span', '', period)), row('home'), row('away'));
    else if (lay === 'C') w.append(el('div', 'row', side('home'), score(), side('away')), el('div', 'ck', period),
      past.length ? el('div', 'hist', list('\u2002·\u2002')) : '');
    else w.append(el('div', 'row', side('home'), score(), side('away'),
      el('div', 'ck', period + (past.length ? '\u2002' + list('\u2002') : ''))));

    // надпись; в A номера партии нет, поэтому конец матча — той же строкой
    var text = (d.show & 4 && str(d.custom_label)) || (lay === 'A' && over ? 'Матч окончен' : '');
    w.append(lbEl);
    sb.textContent = '';
    sb.append(w);
    var changed = text && lbEl.textContent && lbEl.textContent !== text && lbEl.classList.contains('on');
    if (text) lbEl.textContent = text;
    lbEl.classList.remove('new');
    void lbEl.offsetWidth;
    lbEl.classList.toggle('on', !!text);
    if (changed) lbEl.classList.add('new');
    bumps.forEach(function (n) { n.classList.add('bump'); });
  }

  // ---------- заглушка ----------
  function setText(id, v) { $(id).textContent = v; }
  function fillSplash() {
    var d = doc, cfg = d.cfg, started = V.splashStarted(d);
    splashEl.dataset.th = cfg.theme;
    splashEl.style.setProperty('--b', color(d.home_color));
    splashEl.style.setProperty('--rd', color(d.away_color));
    setText('spWhen', cfg.when); setText('spPlace', cfg.place);
    setText('spTour', cfg.tournament); setText('spStage', cfg.stage);
    splashEl.classList.toggle('nol', !cfg.logos);
    splashEl.classList.toggle('go', started);
    $('spL').hidden = !cfg.when && !cfg.place;
    $('spR').hidden = !cfg.tournament && !cfg.stage;
    setText('spWord', V.splashWord(d));
    setText('spSc', d.home_fouls + ':' + d.away_fouls);
    $('spScb').hidden = !started;
    setText('spSt', d.sets.map(function (s) { return s.h + ':' + s.a; }).join(' · '));
    $('spSets').hidden = !started || !d.sets.length;
    [['H', 'home'], ['A', 'away']].forEach(function (x) {
      var p = 'sp' + x[0], k = x[1], name = str(d[k + '_team']), c = color(d[k + '_color']), src = goodLogo(d[k + '_logo']);
      setText(p + 'n', name);
      setText(p + 'c', d[k + '_city']);
      setLogo($(p + 'l'), src);
      var disc = $(p + 'd');
      disc.style.display = src ? 'none' : '';
      // короткое первое слово целиком (СШОР, ЦСКА), иначе три буквы
      var w = name.split(/\s/)[0], t = w.length <= 4 ? w : w.slice(0, 3);
      setText(p + 't', t);
      $(p + 't').style.fontSize = t.length > 3 ? '46px' : '';
      disc.style.setProperty('--c', c);
      disc.style.color = ink(c);
    });
  }

  // ---------- что на экране ----------
  function render() {
    if (!doc) return;
    var splash = ready && !foreign && doc.splash;
    if (!foreign) fillSplash();
    if (splash !== splashOn) {
      splashOn = splash;
      splashEl.classList.toggle('on', splash);
      if (!splash) { splashOut = Date.now() + 900; setTimeout(render, 950); }  // табло — после ухода заглушки
    }
    var on = ready && !foreign && doc.bug && !splash && Date.now() >= splashOut;
    var key = view() + doc.cfg.theme;
    if (foreign) sb.classList.remove('on');             // гаснет с прежним содержимым
    else if (swapping) { /* дорисуем после ухода */ }
    else if (cur && cur !== key && sb.classList.contains('on')) {
      swapping = true;
      sb.classList.remove('on');
      setTimeout(function () { swapping = false; cur = null; render(); }, SWAP_MS);
    } else {
      cur = key;
      stage.dataset.th = doc.cfg.theme;
      drawTable();
      sb.classList.toggle('on', on);
    }
    refit();
  }

  // ---------- первый показ: ждём логотипы и фон заглушки, не дольше 8 с ----------
  function bg(th) { return new Promise(function (res) { var im = new Image(); im.onload = im.onerror = res; im.src = 'bg-' + th + '.webp'; }); }
  var gated = false;
  function gate() {
    if (gated) return; gated = true;
    var open = function () { if (!ready) { ready = true; render(); } };
    var ps = [doc.home_logo, doc.away_logo].map(function (id) { goodLogo(id); return fsWait[id]; });
    setTimeout(open, 8000);
    Promise.all(ps.concat(bg(doc.cfg.theme))).then(open).then(function () { ['vfv', 'arena', 'light'].forEach(bg); }); // остальные темы — про запас
  }

  // raw = null — документа нет
  function apply(raw) {
    empty = !raw;
    foreign = !!(raw && raw.sport && raw.sport !== 'volleyball');
    doc = V.norm(raw || { home_team: '--------', away_team: '--------', home_color: '#000000', away_color: '#000000' });
    render();
    gate();
  }

  // При ошибке подписки графику не трогаем и переподписываемся
  function subscribe() {
    scoreboard_query.onSnapshot(function (snap) { apply(snap.exists ? snap.data() : null); }, function (err) {
      console.log('scoreboard: ошибка подписки (' + err.message + '), переподписка через 7 с');
      setTimeout(subscribe, 7000);
    });
  }

  // ---------- демо без Firestore ----------
  // ?demo=1 &layout=A–D &theme=vfv|arena|light &hn= &an= &label=1 &splash=1 &p=pre|play|brk|end &bg=1
  // &text=<свой текст заглушки> &logo=1|home|off (обе, одна, выключены)
  function demo() {
    var q = function (k) { return getParameterByName(k) || ''; };
    var p = q('p') || 'play';
    var d = V.defaults({ homeName: q('hn') || 'Авангард', awayName: q('an') || 'Танкист', homeCity: 'Арсеньев', awayCity: 'Владивосток',
      cfg: { layout: q('layout'), theme: q('theme'), when: '10 января, 14:00', place: 'Арсеньев, спортзал «Восток»',
        tournament: 'Первенство Приморья', stage: '1/2 финала', splash_text: q('text') } });
    var sets = [[25, 21], [23, 25], [25, 18], [22, 25], [15, 13]].map(function (s) { return { h: s[0], a: s[1], f: 'home' }; });
    if (p !== 'pre') {
      Object.assign(d, p === 'end'
        ? { sets: sets, home_fouls: 3, away_fouls: 2, current_period: 5, home_score: 15, away_score: 13, serve: 'home' }
        : { sets: sets.slice(0, 2), home_fouls: 1, away_fouls: 1, current_period: 3, serve: 'home' });
      if (p === 'play') { d.home_score = 18; d.away_score = 16; }
    }
    if (q('label') === '1') d.show = 4;
    if (q('logo') === 'off') d.cfg.logos = false;
    d.splash = q('splash') === '1';
    if (/^(1|home)$/.test(q('logo'))) (q('logo') === '1' ? ['home', 'away'] : ['home']).forEach(function (k) {
      d[k + '_logo'] = 'demo-' + k;
      fsLogo.set('demo-' + k, 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><path d="M50 4L90 18V52C90 76 70 90 50 97C30 90 10 76 10 52V18Z" fill="' + d[k + '_color'] + '" stroke="#fff" stroke-width="5"/></svg>'));
    });
    apply(d);
  }

  if (/[?&]demo=1(&|$)/.test(location.search)) demo(); else subscribe();
})();
