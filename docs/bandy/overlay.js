// Оверлей хоккея с мячом: только чтение документа игры (onSnapshot), рендер DOM.
// Зависит от common.js (scoreboard_query, game_id) и core.js (window.BANDY).
(function () {
  'use strict';

  var B = window.BANDY;
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('stage'), sb = $('sb'), titleEl = $('title'), splashEl = $('splash');
  var THEMES = ['fhmr', 'light', 'dark', 'ice'];
  var TITLES = ['intro', 'break', 'final', 'custom'];
  var SWAP_MS = 900;   // уход графики перед сменой темы/позиции/шаблона Title

  var doc = null;          // последний документ (null — показывать нечего)
  var offset = 0;          // максимум реальных замеров (serverTimestamp − Date.now())
  var measured = false;    // был ли хоть один реальный замер
  var offset0 = 0;         // предварительный offset по заголовку Date сайта — только до первого замера
  var prevStamps = null;   // { at, sync } (мс) из предыдущего подтверждённого снапшота
  var prevGoalN = null;    // goal.n из предыдущего снапшота (null — первая загрузка)
  var prevScore = {};      // для «подпрыгивания» цифры счёта
  var cur = { theme: null, pos: null, sb: false, title: null, splash: false }; // что сейчас на экране
  var splashOut = 0;       // до этого момента (Date.now) заглушка уходит — табло/Title не показываем
  var swapping = false, titleTimer = null, lastReason = '';

  if (!B) { console.error('overlay: core.js не загружен'); return; }
  if (/[?&]bg=1/.test(location.search)) stage.classList.add('bg');

  // ---------- утилиты ----------
  function serverNow() { return Date.now() + (measured ? offset : offset0); }
  // Firestore Timestamp → мс (null, если поля нет)
  function tsMs(v) { return v && typeof v.toMillis === 'function' ? v.toMillis() : null; }
  // Замер offset: задержка доставки только занижает его, поэтому храним максимум
  function sample(ms) {
    var o = ms - Date.now();
    offset = measured ? Math.max(offset, o) : o;
    measured = true;
  }
  function setText(el, v) { if (el.textContent !== v) el.textContent = v; }
  function setHTML(el, v) { if (el._html !== v) { el._html = v; el.innerHTML = v; } }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function shortName(t) { return String(t.short || String(t.name || '').replace(/\s+/g, '').slice(0, 3).toUpperCase()); }
  // Цвет команды только '#rrggbb', иначе серый (значение идёт в style)
  function color(t) { return /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#888888'; }
  function score(t) { return Number(t.score) || 0; }
  // Цвет текста поверх цвета команды: тёмный на светлом фоне
  function ink(color) {
    var h = color.slice(1);   // уже проверенный '#rrggbb'
    var r = parseInt(h.substr(0, 2), 16), g = parseInt(h.substr(2, 2), 16), b = parseInt(h.substr(4, 2), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.65 ? '#0e0e0e' : '#fff';
  }
  function restart(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }

  // ---------- масштаб сцены ----------
  function fit() { stage.style.transform = 'scale(' + Math.min(innerWidth / 1920, innerHeight / 1080) + ')'; }
  addEventListener('resize', fit); fit();

  // ---------- видимость: скорбаг, Title, смена темы/позиции ----------
  var logosReady = false;   // первая загрузка: табло/Title ждут логотипы (см. gateLogos)
  function layout() {
    if (!doc) { setSb(false); setTitle(null); setSplash(false); return; }
    var cfg = doc.cfg || {};
    var theme = THEMES.indexOf(cfg.theme) >= 0 ? cfg.theme : 'fhmr';
    var pos = cfg.pos === 'bc' ? 'bc' : 'tl';
    var show = doc.show || {}, splash = show.splash === true;
    if (cur.theme === null || splash || cur.splash) {   // первый показ или под заглушкой — без ухода (цвета заглушки меняются плавно)
      stage.dataset.theme = cur.theme = theme;
      stage.dataset.pos = cur.pos = pos;
    } else if (theme !== cur.theme || pos !== cur.pos) {
      if (!swapping) {                  // увести всё, сменить оформление, вернуть
        swapping = true;
        setSb(false); setTitle(null);
        setTimeout(function () { swapping = false; cur.theme = null; layout(); }, SWAP_MS);
      }
      return;
    }
    setSplash(splash);
    if (swapping) return;

    var blocked = splash || Date.now() < splashOut || !logosReady;     // заглушка закрывает табло и Title
    var t = !blocked && TITLES.indexOf(show.title) >= 0 ? show.title : null;
    var sbOn = !blocked && !!show.bug && !t;            // Title вытесняет табло в любой позиции
    // один уходит — другой входит с задержкой, чтобы не наложиться
    if (sbOn !== cur.sb) sb.classList.toggle('late', sbOn && !!cur.title && !t);
    if (!!t !== !!cur.title) titleEl.classList.toggle('late', !!t && cur.sb && !sbOn);
    setSb(sbOn);
    setTitle(t);
  }

  function setSb(on) {
    if (on === cur.sb) return;
    cur.sb = on;
    sb.classList.toggle('on', on);
    if (!on) ['ht', 'at'].forEach(function (id) { $(id).classList.remove('goal'); });
    if (!on) ['hs', 'as'].forEach(function (id) { $(id).classList.remove('pulse'); });
  }

  function setSplash(on) {
    if (on === cur.splash) return;
    cur.splash = on;
    splashEl.classList.toggle('on', on);
    if (!on) { splashOut = Date.now() + 1000; setTimeout(layout, 1050); }   // вернуть табло/Title после ухода заглушки
  }

  function setTitle(kind) {
    if (kind === cur.title) { if (kind && !titleTimer) fillTitle(kind); return; }
    clearTimeout(titleTimer); titleTimer = null;
    var wasShown = !!cur.title;
    cur.title = kind;
    if (!kind) { titleEl.classList.remove('on'); return; }
    if (wasShown) {                     // другой шаблон поверх показанного: увести и вернуть
      titleEl.classList.remove('on');
      titleTimer = setTimeout(function () {
        titleTimer = null;
        if (!cur.title) return;
        fillTitle(cur.title); titleEl.classList.remove('late'); titleEl.classList.add('on');
      }, SWAP_MS);
      return;
    }
    fillTitle(kind);
    titleEl.classList.add('on');
  }

  function fillTitle(kind) {
    var h = doc.home || {}, a = doc.away || {}, cfg = doc.cfg || {};
    var tour = String(cfg.tournament || '').trim();
    var clr = function (t) {
      var lg = goodLogo(t), m = '<i class="c" style="background:' + color(t) + '"' + (lg ? ' hidden' : '') + '></i>';
      return lg ? '<img class="lg" alt="" src="' + esc(lg.src) + '">' + m : m;
    };
    var nm = function (t) { return '<span>' + esc(t.name || shortName(t)) + '</span>'; };
    var sd = function (c, x) { return '<span class="sd ' + c + '">' + x + '</span>'; };
    var withScore = sd('hs', clr(h) + nm(h)) + '<span class="s">' + score(h) + ' : ' + score(a) + '</span>' + sd('as', nm(a) + clr(a));
    var top = '', bot = '';
    if (kind === 'intro') {
      top = sd('hs', clr(h) + nm(h)) + '<span class="vs">—</span>' + sd('as', nm(a) + clr(a));
      bot = esc(tour);
    } else if (kind === 'break') {
      top = withScore;
      bot = 'Перерыв' + (tour ? ' · ' + esc(tour) : '');
    } else if (kind === 'final') {
      top = withScore;
      var so = (h.so || []).length + (a.so || []).length;
      bot = 'Итог матча' + (so ? ' <span class="lc">(12-м: ' + B.soScore(h) + ':' + B.soScore(a) + ')</span>' : '') + (tour ? ' · ' + esc(tour) : '');
    } else {
      var c = doc.title_custom || {};
      top = '<span>' + esc(c.h) + '</span>';
      bot = esc(c.s);
    }
    setHTML($('tt'), '<span class="badge tbg"><img src="logos/partners/fhmr.png" alt="ФХМР"></span>' + top);
    setHTML($('tb'), bot);
    fitTitle();
  }
  // названия в Title: до ширины своей зоны (одинаковой для обеих команд), мельче 46 px — перенос в 2 строки
  function fitTitle() {
    var t = $('tt'); if (!t) return;
    [].forEach.call(t.querySelectorAll('.sd'), function (sd) {
      var s = sd.querySelector('span:not(.c)'), g = parseFloat(getComputedStyle(sd).columnGap) || 0, u = 0;
      [].forEach.call(sd.children, function (e) { if (e !== s && !e.hidden && e.offsetWidth) u += e.offsetWidth + g; });
      if (!s) return;
      s.style.width = '';
      fitWord(s, sd.clientWidth - u, 46);
      if (s.classList.contains('wrap')) {   // 2 строки: блок имени по самой длинной строке — логотип рядом с текстом, группа по центру
        var r = document.createRange(), w = 0;
        r.selectNodeContents(s);
        [].forEach.call(r.getClientRects(), function (q) { w = Math.max(w, q.width); });
        var k = s.offsetWidth ? s.getBoundingClientRect().width / s.offsetWidth : 1;   // масштаб сцены
        if (w) s.style.width = Math.ceil(w / k) + 2 + 'px';
      }
    });
  }

  // ---------- данные скорбага (меняются только со снапшотом) ----------
  function renderBug() {
    var cfg = doc.cfg || {};
    ['home', 'away'].forEach(function (k) {
      var t = doc[k] || {}, p = k === 'home' ? 'h' : 'a';
      setText($(p + 'n'), shortName(t));
      $(p + 'c').style.background = color(t);
      var lg = goodLogo(t), im = $(p + 'l');
      if (lg) { if (im.getAttribute('src') !== lg.src) im.src = lg.src; } else im.removeAttribute('src');
      im.hidden = !lg;
      im.onerror = function () { badLogo[im.getAttribute('src')] = 1; im.hidden = true; };
      $(p + 'p').style.setProperty('--tc', color(t));
      var s = String(score(t)), el = $(p + 's');
      if (el.textContent !== s) {
        el.textContent = s;
        if (prevScore[k] != null) { el.classList.remove('pulse'); restart(el, 'bump'); }
      }
      prevScore[k] = s;
    });
    setText($('tour'), String(cfg.tournament || '').trim());
    // «Серия 12-м»: «м» строчной (иначе text-transform даёт «12-М»)
    setHTML($('per'), label(B.periodLabel(doc.period)));
    fillSplash();
  }

  function label(s) { return esc(s).replace('12-м', '<span class="lc">12-м</span>'); }

  // ---------- заглушка ----------
  var LOGOS = window.BANDY_LOGOS || {};   // logos.js (может отсутствовать)
  // Логотип команды — только по id из манифеста; строку из документа в src не подставляем
  var isDemo = /[?&]demo=1(&|$)/.test(location.search);
  var fsLogo = new Map();   // id -> data URL из teams/{id} ('' = нет); заполняется после ответа
  var fsWait = {}, fsRes = {};
  function teamLogo(id) {
    if (!id) return null;
    var m = (LOGOS.teams || []).filter(function (x) { return x.id === id; })[0] || null;
    if (isDemo) return m;
    if (fsLogo.has(id)) return fsLogo.get(id) ? { id: id, src: fsLogo.get(id), name: (m && m.name) || '' } : m;
    if (!fsWait[id]) {
      fsWait[id] = 1;
      fsWait[id] = new Promise(function (res) { fsRes[id] = res; });
      var done = function (v) { fsLogo.set(id, v || ''); fsRes[id](); if (doc) { renderBug(); layout(); } };
      try {
        firebase.firestore().collection('teams').doc(id).get().then(function (x) {
          var t = x.exists && x.data(); done(t && typeof t.logo === 'string' && t.logo.indexOf('data:image/') === 0 ? t.logo : '');
        }).catch(function () { done(''); });
      } catch (e) { done(''); }
    }
    return m;
  }
  var badLogo = {};   // src, которые не загрузились
  function goodLogo(t) {
    if ((doc.cfg || {}).logos === false) return null;  // «Логотипы» выключены на пульте
    var lg = teamLogo(t.logo); return lg && !badLogo[lg.src] ? lg : null;
  }
  // логотип в Title догрузился — ширина зоны имени изменилась, подогнать заново
  titleEl.addEventListener('load', function (e) { if (e.target && e.target.className === 'lg') fitTitle(); }, true);
  // битый логотип в Title: убрать <img>, вернуть цветную метку
  titleEl.addEventListener('error', function (e) {
    var im = e.target; if (!im || im.className !== 'lg') return;
    badLogo[im.getAttribute('src')] = 1; im.hidden = true;
    var m = im.nextSibling && im.nextSibling.className === 'c' ? im.nextSibling : im.previousSibling;
    if (m) m.hidden = false;
  }, true);
  // Партнёры: ряд <img> из манифеста, строится один раз
  (LOGOS.partners || []).forEach(function (p) {
    var img = document.createElement('img');
    img.src = p.src; img.alt = p.alt || '';
    $('spPart').appendChild(img);
  });
  // Уменьшить шрифт, чтобы строка поместилась по ширине (база — из CSS); мельче min — min и перенос (класс wrap)
  function fitWord(el, maxW, min) {
    el.style.fontSize = ''; el.classList.remove('wrap');
    for (var i = 0, w; i < 4 && (w = el.scrollWidth) > maxW; i++)   // отступы не масштабируются — пара итераций
      el.style.fontSize = Math.floor(parseFloat(getComputedStyle(el).fontSize) * maxW / w) + 'px';
    if (min && parseFloat(getComputedStyle(el).fontSize) < min) {   // перенос не больше чем в 2 строки
      el.classList.add('wrap');
      for (var f = min; f > 20; f -= 2) { el.style.fontSize = f + 'px'; if (el.scrollHeight <= f * 2.3 && el.scrollWidth <= maxW + 1) break; }
    }
  }
  // Текст заставки с подгонкой: названия — до 460 px (плашка растёт до предела колонки), города — до 600 px (с полями плашки)
  var FIT = { spHn: [460, 44], spAn: [460, 44], spHc: [600], spAc: [600], spTour: [820], spStage: [820] };
  function setFit(id, v) {
    var el = $(id);
    if (el._w === v) return;
    el._w = v; el.textContent = v;
    if (v) fitWord(el, FIT[id][0], FIT[id][1]);
  }
  function refit() {
    fitTitle();
    var we = $('spWord'); if (we._w) fitWord(we, 1824);
    Object.keys(FIT).forEach(function (id) { var el = $(id); if (el._w) fitWord(el, FIT[id][0], FIT[id][1]); });
  }

  function fillSplash() {
    var h = doc.home || {}, a = doc.away || {}, cfg = doc.cfg || {}, c = doc.clock || {};
    var str = function (v) { return String(v == null ? '' : v).trim(); };
    splashEl.style.setProperty('--hc', color(h));
    splashEl.style.setProperty('--ac', color(a));
    [['H', h], ['A', a]].forEach(function (x) {
      var d = $('sp' + x[0] + 'd'), img = $('sp' + x[0] + 'l'), lg = goodLogo(x[1]), nm = String(x[1].name || shortName(x[1]));
      d.style.setProperty('--dc', color(x[1]));
      d.style.setProperty('--dink', ink(color(x[1])));
      d.classList.toggle('dk', ink(color(x[1])) !== '#fff');
      setText($('sp' + x[0] + 's'), shortName(x[1]));
      $('sp' + x[0] + 't').style.setProperty('--tc', color(x[1]));
      setFit('sp' + x[0] + 'n', nm);
      setFit('sp' + x[0] + 'c', str(x[1].city));
      if (lg) { if (img.getAttribute('src') !== lg.src) img.src = lg.src; img.alt = lg.name || ''; }
      else img.removeAttribute('src');
      img.onerror = function () { img.dataset.bad = img.getAttribute('src'); img.hidden = true; d.hidden = false; };
      var ok = !!lg && img.dataset.bad !== lg.src;
      img.hidden = !ok; d.hidden = ok;
    });
    setText($('spWhen'), str(cfg.when));
    setText($('spPlaceT'), str(cfg.place));
    $('spPlace').hidden = !str(cfg.place);
    setFit('spTour', str(cfg.tournament)); setFit('spStage', str(cfg.stage));
    $('spPart').hidden = (doc.show || {}).partners === false;
    $('spPart').classList.toggle('c', cfg.partners_pos !== 'left');
    // матч начался: не 1-й тайм, часы идут/шли или уже есть голы
    var started = doc.period !== 'h1' || !!c.running || (c.base || 0) > 0 || score(h) + score(a) > 0;
    var so = (h.so || []).length + (a.so || []).length;
    var word = str(cfg.splash_text) || (!started ? 'Скоро начало' : doc.period === 'brk' ? 'Перерыв' : doc.period === 'end' ? 'Матч окончен' : B.periodLabel(doc.period));
    var we = $('spWord');
    if (we._w !== word) { we._w = word; setHTML(we, label(word)); fitWord(we, 1824); }
    setText($('spSc'), started ? score(h) + ':' + score(a) : '');
    $('spSc').parentNode.hidden = !started;
    renderSpSo(h, a, started && so > 0);
  }
  // плашка серии 12-м под счётом: точки хозяев | «12-М» + «4 : 3» | точки гостей (≤5 последних ударов)
  function renderSpSo(h, a, on) {
    var el = $('spSo'), key = on ? JSON.stringify([h.so, a.so, color(h), color(a)]) : '';
    if (el._k === key) return;
    el._k = key;
    while (el.firstChild) el.removeChild(el.firstChild);
    if (!on) return;
    function mk(tag, cls, txt) { var n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; }
    function side(t) {
      var s = mk('div', 'sod'); s.style.setProperty('--tc', color(t));
      (t.so || []).slice(-5).forEach(function (v) { s.appendChild(mk('i', v === 1 ? 'g' : v === 0 ? 'm' : '')); });
      return s;
    }
    var pl = mk('div', 'pl sp-sopl'), mid = mk('div', 'som');
    mid.appendChild(mk('small', null, '12-М'));
    mid.appendChild(mk('span', 'sp-tx', B.soScore(h) + ' : ' + B.soScore(a)));
    pl.appendChild(side(h)); pl.appendChild(mid); pl.appendChild(side(a));
    el.appendChild(pl);
  }
  // шрифт мог загрузиться позже первого замера — перемерить
  if (document.fonts) { document.fonts.ready.then(refit); document.fonts.addEventListener('loadingdone', refit); }

  // ---------- гол ----------
  // «ГОЛ!» — только если goal.n вырос и гол свежий (goal.ts < 15 с назад или ts нет),
  // чтобы после переподключения не играть запоздавшую анимацию
  function goalCheck() {
    var g = doc.goal || {}, n = Number(g.n) || 0, ts = tsMs(g.ts);
    if (prevGoalN !== null && n > prevGoalN) {
      if (ts === null || serverNow() - ts < 15000) playGoal(g);
      else console.log('overlay: гол без анимации — устарел на ' + Math.round((serverNow() - ts) / 1000) + ' с');
    }
    prevGoalN = n;
  }

  // «ГОЛ!» в блоке названия забившей команды + пульс её цифры счёта
  function playGoal(g) {
    if (g.team !== 'home' && g.team !== 'away') return;   // team может быть null (гол отменён)
    if (!cur.sb) { console.log('overlay: гол без анимации — табло скрыто'); return; }
    var t = doc[g.team] || {}, p = g.team === 'home' ? 'h' : 'a', el = $(p + 't');
    el.style.setProperty('--gc', color(t));
    el.style.setProperty('--gink', ink(color(t)));
    el.classList.toggle('dk', ink(color(t)) !== '#fff');
    restart(el, 'goal');
    var sc = $(p + 's'); sc.classList.remove('bump'); restart(sc, 'pulse');
  }

  // ---------- часы и полоска удалений/серии (каждые 250 мс) ----------
  function tick() {
    if (!doc) return;
    var now = serverNow(), v = B.view(doc, now);
    setText($('tm'), v.main);
    setText($('tx'), v.extra || '');
    $('clock').classList.toggle('notime', !v.main);
    renderSub(now);
  }

  // Полоски удалений/серии: у каждой команды своя, внутри колонки её блока (ширина = ширине блока)
  function renderSub(now) {
    var any = false;
    ['home', 'away'].forEach(function (k) {
      var t = doc[k] || {}, el = $(k === 'home' ? 'hp' : 'ap'), html = '';
      if (doc.period === 'so') {
        html = '<div class="dots">' + B.soDots(doc.home || {}, doc.away || {})[k].map(function (d) {
          return d === 1 ? '<span class="g"></span>' : d === 0 ? '<span class="m"></span>' : '<span></span>';
        }).join('') + '</div><strong>' + B.soScore(t) + '</strong>';
      } else if (doc.period !== 'end') {            // после матча удаления не показываем
        var list = B.activePens(t, doc, now);
        // «до конца» — первыми; остальные по остатку (порядок core.js); 2 строки, дальше «+N» во второй
        list = list.filter(function (p) { return p.kind === 'match'; })
          .concat(list.filter(function (p) { return p.kind !== 'match'; }));
        html = list.slice(0, 2).map(function (p, i) {
          return '<div class="pr"><span>' + (p.no ? '№' + esc(p.no) : '') + '</span>' +
            (p.kind === 'match' ? '<b class="m">до конца</b>' : '<b>' + B.fmtLeft(p.left) + '</b>') +
            (i === 1 && list.length > 2 ? '<em>+' + (list.length - 2) + '</em>' : '') + '</div>';
        }).join('');
      }
      // пустую полоску не очищаем — она схлопывается анимацией со старым содержимым
      if (html) setHTML(el.firstChild, html);
      el.classList.toggle('so', doc.period === 'so');
      el.classList.toggle('has', !!html);
      any = any || !!html;
    });
    sb.classList.toggle('has-sub', any);
  }

  setInterval(tick, 250);

  // ---------- предварительный offset по заголовку Date своего сайта ----------
  (function () {
    var t0 = Date.now();
    fetch(location.pathname, { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      var t1 = Date.now(), srv = Date.parse(r.headers.get('Date'));   // Date — с точностью до секунды, отсюда +500
      if (!isNaN(srv)) offset0 = srv + 500 - (t0 + t1) / 2;
    }).catch(function () {});
  })();

  // ---------- подписка на документ ----------
  function hide(reason) {
    doc = null;
    if (reason !== lastReason) { console.log('overlay: ничего не показываем — ' + reason); lastReason = reason; }
    layout();
  }

  // Первый показ: ждём ответ teams/{id} и загрузку <img> обеих команд (таймаут 8 с), чтобы ширина табло не прыгала
  var gated = false;
  function gateLogos() {
    if (gated) return; gated = true;
    var open = function () { if (!logosReady) { logosReady = true; layout(); } };
    var ps = [doc.home, doc.away].map(function (t) {
      var id = t && t.logo; if (!id) return null;
      var m = teamLogo(id);
      return Promise.resolve(fsWait[id]).then(function () {
        var lg = teamLogo(id); if (!lg) return;
        return new Promise(function (res) { var im = new Image(); im.onload = im.onerror = res; im.src = lg.src; });
      });
    });
    setTimeout(open, 8000);
    Promise.all(ps).then(open);
  }

  function onSnap(snap) {
    if (!snap.exists) return hide('документ "' + game_id + '" не найден');
    var d = snap.data();
    if (d.sport !== 'bandy') return hide('документ "' + game_id + '" не для хоккея с мячом (sport=' + d.sport + ')');
    lastReason = '';

    // Замер offset по clock.at и clock.sync (serverTimestamp), только при изменении относительно
    // предыдущего подтверждённого снапшота: в первом снапшоте значения могут быть старыми.
    if (!snap.metadata.hasPendingWrites) {
      var c = d.clock || {}, st = { at: tsMs(c.at), sync: tsMs(c.sync) };
      if (prevStamps) {
        if (st.at !== null && st.at !== prevStamps.at) sample(st.at);
        if (st.sync !== null && st.sync !== prevStamps.sync) sample(st.sync);
      }
      prevStamps = st;
    }

    doc = d;
    renderBug();
    layout();
    gateLogos();
    goalCheck();
    tick();
  }

  // При ошибке подписки графику не трогаем (остаётся последнее состояние) и переподписываемся
  function subscribe() {
    scoreboard_query.onSnapshot({ includeMetadataChanges: true }, onSnap, function (err) {
      console.log('overlay: ошибка подписки (' + err.message + '), переподписка через 7 с');
      setTimeout(subscribe, 7000);
    });
  }
  // ?demo=1 — проверка вида без Firestore: пример из BANDY.defaults(); &p=<период> — после старта (счёт 2:1),
  // &theme=<тема>, &hn= / &an= — свои названия (проверка длинных)
  var demoSplash = true;
  function demo() {
    var q = function (k) { var m = location.search.match(new RegExp('[?&]' + k + '=([^&]*)')); return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : ''; };
    var nl = q('nologo');
    if (q('splash') === '0') demoSplash = false;
    var d = B.defaults({ homeName: q('hn') || 'Восток', homeColor: '#e11d2e', awayName: q('an') || 'Кузбасс-2', awayColor: '#ff8a1d' });
    d.home.city = 'Арсеньев'; d.home.logo = 'vostok';
    d.away.city = 'Кемерово'; d.away.logo = 'kuzbass';
    if (nl) { d.home.logo = ''; d.away.logo = ''; }
    d.cfg.when = '20 декабря 13:00'; d.cfg.place = 'г. Арсеньев, стадион "Восток"';
    d.cfg.tournament = 'Чемпионат России • Высшая лига 2026-2027'; d.cfg.stage = '1 этап | Группа А';
    if (q('theme')) d.cfg.theme = q('theme');
    if (q('pp')) d.cfg.partners_pos = q('pp');
    var p = q('p');
    if (p && B.PERIODS.some(function (x) { return x.id === p; })) { d.period = p; d.home.score = 2; d.away.score = 1; }
    if (p === 'so') { d.home.so = [1, 1, 0, 1]; d.away.so = [1, 0, 1, 0]; }
    if (q('tm')) { d.clock.running = true; d.clock.base = (+q('tm')) * 1000; d.clock.at = Date.now(); } // &tm=<сек от начала тайма>, часы идут
    d.show.splash = demoSplash;
    if (['intro', 'break', 'final'].indexOf(q('t')) >= 0) d.show.title = q('t');
    if (q('pos')) d.cfg.pos = q('pos');
    doc = d; renderBug(); layout(); tick();
    console.log('overlay: демо-режим, Firestore не используется');
  }

  if (/[?&]demo=1(&|$)/.test(location.search)) { logosReady = true; demo(); } else subscribe();
})();
