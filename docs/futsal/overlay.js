// Оверлей футзала: только чтение документа игры (onSnapshot), рендер DOM.
// Зависит от common.js (scoreboard_query, game_id), ../bandy/core.js (BANDY) и core.js (FUTSAL).
(function () {
  'use strict';

  var B = window.BANDY, F = window.FUTSAL;
  var $ = function (id) { return document.getElementById(id); };
  var stage = $('stage'), sb = $('sb'), titleEl = $('title'), splashEl = $('splash');
  var LAYOUTS = ['A', 'B', 'C', 'D'];
  var THEMES = ['arena', 'light', 'winter'];
  var SPLASHES = ['pitch', 'wood', 'winter'];
  var TITLES = ['intro', 'break', 'final', 'custom'];
  var SWAP_MS = 900;   // уход графики перед сменой темы/варианта/шаблона Title

  var doc = null;          // последний документ (null — показывать нечего)
  var offset = 0;          // максимум реальных замеров (serverTimestamp − Date.now())
  var measured = false;    // был ли хоть один реальный замер
  var offset0 = 0;         // предварительный offset по заголовку Date сайта — только до первого замера
  var prevStamps = null;   // { at, sync, to } (мс) из предыдущего подтверждённого снапшота
  var prevGoalN = null;    // goal.n из предыдущего снапшота (null — первая загрузка)
  var prevScore = {};      // для «подпрыгивания» цифры счёта
  var cur = { theme: null, layout: null, sb: false, title: null, splash: false }; // что сейчас на экране
  var splashOut = 0;       // до этого момента (Date.now) заставка уходит — табло/Title не показываем
  var swapping = false, titleTimer = null, lastReason = '';
  var ready = false;       // первая загрузка: графика ждёт логотипы и фон заставки (см. gate)

  if (!B || !F) { console.error('overlay: core.js не загружен'); return; }
  if (/[?&]bg=1(&|$)/.test(location.search)) stage.classList.add('bg');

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
  function str(v) { return String(v == null ? '' : v).trim(); }
  function pick(list, v) { return list.indexOf(v) >= 0 ? v : list[0]; }
  function setText(el, v) { if (el.textContent !== v) el.textContent = v; }
  function mk(tag, cls, txt) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (txt != null) n.textContent = txt;
    return n;
  }
  // Перестроить содержимое el, только если изменился ключ; nodes() → массив узлов
  function rebuild(el, key, nodes) {
    if (el._k === key) return;
    el._k = key;
    el.textContent = '';
    nodes().forEach(function (n) { el.appendChild(n); });
  }
  function shortName(t) { return str(t.short) || str(t.name).replace(/\s+/g, '').slice(0, 3); }
  function fullName(t) { return str(t.name) || shortName(t); }
  // Цвет команды только '#rrggbb', иначе серый (значение идёт в style)
  function color(t) { return /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#888888'; }
  // Цвет текста поверх цвета команды: тёмный на светлом фоне
  function ink(c) {
    var r = parseInt(c.substr(1, 2), 16), g = parseInt(c.substr(3, 2), 16), b = parseInt(c.substr(5, 2), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.65 ? '#0e0e0e' : '#fff';
  }
  function restart(el, cls) { el.classList.remove(cls); void el.offsetWidth; el.classList.add(cls); }

  // Старый или неполный документ → все поля, которые читает оверлей, нужного типа
  function norm(d) {
    var def = F.defaults(), obj = function (v) { return v && typeof v === 'object' ? v : {}; };
    var out = Object.assign({}, d);
    ['home', 'away'].forEach(function (k) {
      var t = Object.assign({}, obj(d[k]));
      t.score = Number(t.score) || 0;
      t.fouls = Number(t.fouls) || 0;
      t.so = Array.isArray(t.so) ? t.so : [];
      t.pens = (Array.isArray(t.pens) ? t.pens : []).filter(function (p) { return p && isFinite(p.start); });
      out[k] = t;
    });
    out.cfg = Object.assign(def.cfg, obj(d.cfg));
    out.cfg.half = Number(out.cfg.half) || 20;
    out.clock = obj(d.clock);
    out.goal = obj(d.goal);
    out.show = Object.assign(def.show, obj(d.show));
    out.title_custom = obj(d.title_custom);
    out.timeout = d.timeout && isTeam(d.timeout.team) ? d.timeout : null;
    if (!F.periodLabel(d.period)) out.period = 'h1';
    return out;
  }
  function isTeam(k) { return k === 'home' || k === 'away'; }

  // ---------- масштаб сцены ----------
  function fitStage() { stage.style.transform = 'scale(' + Math.min(innerWidth / 1920, innerHeight / 1080) + ')'; }
  addEventListener('resize', fitStage); fitStage();

  // ---------- подгонка текста ----------
  // Уменьшить шрифт до ширины блока; если выходит мельче --min (CSS) — 2 строки
  function fit(el) {
    el.style.fontSize = ''; el.classList.remove('wrap');
    if (!el.clientWidth) return;
    var cs = getComputedStyle(el), size = parseFloat(cs.fontSize), min = parseFloat(cs.getPropertyValue('--min')) || 0;
    var over = function () { return el.scrollWidth > el.clientWidth + 1; };
    for (var i = 0; i < 6 && over(); i++) {
      size = Math.floor(size * el.clientWidth / el.scrollWidth);
      el.style.fontSize = size + 'px';
    }
    if (size >= min) return;
    el.classList.add('wrap');
    for (var f = min; f >= 10; f--) {
      el.style.fontSize = f + 'px';
      if (el.scrollHeight <= f * 2.3 && !over()) break;
    }
  }
  function refit() { [].forEach.call(stage.querySelectorAll('.fit'), fit); }
  // шрифт мог загрузиться позже первого замера — перемерить
  if (document.fonts) { document.fonts.ready.then(refit); document.fonts.addEventListener('loadingdone', refit); }

  // ---------- видимость: табло, Title, заставка, смена темы/варианта ----------
  function layout() {
    if (!doc) { setSb(false); setTitle(null); setSplash(false); return; }
    var theme = pick(THEMES, doc.cfg.theme), lay = pick(LAYOUTS, doc.cfg.layout);
    var show = doc.show, splash = show.splash === true && ready;
    if (cur.theme === null || splash || cur.splash) {   // первый показ или под заставкой — без ухода
      cur.theme = stage.dataset.theme = theme;
      if (cur.layout !== lay) mount(lay);
    } else if (theme !== cur.theme || lay !== cur.layout) {
      if (!swapping) {                  // увести всё, сменить оформление, вернуть
        swapping = true;
        setSb(false); setTitle(null);
        setTimeout(function () { swapping = false; cur.theme = null; layout(); refit(); }, SWAP_MS);
      }
      return;
    }
    setSplash(splash);
    if (swapping) return;

    var blocked = splash || Date.now() < splashOut || !ready;     // заставка закрывает табло и Title
    var t = !blocked && TITLES.indexOf(show.title) >= 0 ? show.title : null;
    var sbOn = !blocked && !!show.bug && !t;            // Title вытесняет табло
    // один уходит — другой входит с задержкой, чтобы не наложиться
    if (sbOn !== cur.sb) sb.classList.toggle('late', sbOn && !!cur.title && !t);
    if (!!t !== !!cur.title) titleEl.classList.toggle('late', !!t && cur.sb && !sbOn);
    setSb(sbOn);
    setTitle(t);
  }

  // Вставить разметку варианта табло
  function mount(lay) {
    cur.layout = sb.dataset.l = lay;
    sb.textContent = '';
    sb.appendChild(document.importNode($('t' + lay).content, true));
    prevScore = {};
    renderBug();
    tick();
  }

  function setSb(on) {
    if (on === cur.sb) return;
    cur.sb = on;
    sb.classList.toggle('on', on);
    if (!on && cur.layout) {
      ['ht', 'at'].forEach(function (id) { $(id).classList.remove('goal'); });
      ['hs', 'as'].forEach(function (id) { $(id).classList.remove('pulse'); });
    }
  }

  function setSplash(on) {
    if (on === cur.splash) return;
    cur.splash = on;
    splashEl.classList.toggle('on', on);
    if (!on) { splashOut = Date.now() + 1000; setTimeout(layout, 1050); }   // вернуть табло/Title после ухода заставки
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
        if (!cur.title || !doc) return;
        fillTitle(cur.title); titleEl.classList.remove('late'); titleEl.classList.add('on');
      }, SWAP_MS);
      return;
    }
    fillTitle(kind);
    titleEl.classList.add('on');
  }

  function hasSo() { return doc.home.so.length + doc.away.so.length > 0; }
  function soText() { return B.soScore(doc.home) + ':' + B.soScore(doc.away); }

  function fillTitle(kind) {
    var h = doc.home, a = doc.away, tour = str(doc.cfg.tournament), tt = $('tt');
    var custom = kind === 'custom', c = doc.title_custom;
    var mid = kind === 'intro' ? '—' : h.score + ' : ' + a.score;
    var bot = custom ? str(c.s) : kind === 'intro' ? tour
      : (kind === 'break' ? 'Перерыв' : 'Итог матча' + (hasSo() ? ' (по пенальти ' + soText() + ')' : '')) + (tour ? ' · ' + tour : '');
    function side(t, cls) {
      var d = mk('span', 'sd ' + cls), src = goodLogo(t), m = mk(src ? 'img' : 'i', src ? 'lg' : 'c');
      if (src) { m.alt = ''; m.src = src; } else m.style.background = color(t);
      d.appendChild(m);
      d.appendChild(mk('span', 'nm fit', fullName(t)));
      return d;
    }
    tt.className = custom ? 'top' : 'top vs2';
    rebuild(tt, custom ? 'c' + str(c.h) : JSON.stringify([mid, fullName(h), color(h), goodLogo(h), fullName(a), color(a), goodLogo(a)]), function () {
      var bdg = mk('img', 'bdg'); bdg.alt = ''; bdg.src = 'badge.png';
      return [bdg].concat(custom ? [mk('span', 'nm fit', str(c.h))]
        : [side(h, 'h'), mk('span', kind === 'intro' ? 'dash' : 'sc', mid), side(a, 'a')]);
    });
    setText($('tb'), bot);
    [].forEach.call(tt.querySelectorAll('.fit'), fit);
  }

  // ---------- логотипы ----------
  var fsLogo = new Map();   // id -> data URL из teams_futsal/{id} ('' = нет)
  var fsWait = {};          // id -> Promise ответа
  var badLogo = {};         // src, которые не загрузились
  // src логотипа команды или ''; строку из документа игры в src не подставляем
  function goodLogo(t) {
    if ((doc.cfg || {}).logos === false) return '';  // «Логотипы» выключены на пульте
    var id = t.logo;
    if (!id || typeof id !== 'string') return '';
    if (fsLogo.has(id)) { var s = fsLogo.get(id); return badLogo[s] ? '' : s; }
    if (!fsWait[id]) {
      fsWait[id] = new Promise(function (res) {
        res(firebase.firestore().collection('teams_futsal').doc(id).get());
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
  }
  // битая картинка: значок убрать везде, логотип считать отсутствующим
  stage.addEventListener('error', function (e) {
    var im = e.target;
    if (im.className === 'bdg') { stage.classList.add('nobd'); refit(); }
    else if (im.className === 'lg' && im.getAttribute('src')) { badLogo[im.getAttribute('src')] = 1; render(); }
  }, true);
  // логотип догрузился — ширина под название изменилась
  stage.addEventListener('load', refit, true);

  // ---------- данные табло и заставки (меняются только со снапшотом) ----------
  function render() {
    if (!doc) return;
    layout();
    renderBug();
    fillSplash();
    tick();
    refit();
  }

  function renderBug() {
    var full = doc.cfg.names === 'full';
    $('w').classList.toggle('full', full);
    ['home', 'away'].forEach(function (k) {
      var t = doc[k], p = k.charAt(0);
      setText($(p + 'n'), full ? fullName(t) : shortName(t));
      $(p + 'c').style.background = color(t);
      setLogo($(p + 'l'), goodLogo(t));
      var s = String(t.score), el = $(p + 's');
      if (el.textContent !== s) {
        el.textContent = s;
        if (prevScore[k] != null) { el.classList.remove('pulse'); restart(el, 'bump'); }
      }
      prevScore[k] = s;
    });
  }

  // Поле заставки: b — крупная строка, small — мелкая; пустое поле прячется
  function box(id, b, small) {
    var el = $(id), eb = el.querySelector('b'), es = el.querySelector('small');
    if (eb) setText(eb, b);
    if (es) setText(es, small);
    el.hidden = !b && !small;
  }

  function fillSplash() {
    var cfg = doc.cfg, h = doc.home, a = doc.away, now = serverNow();
    var bg = pick(SPLASHES, cfg.splash_bg), z = bg === 'winter';
    splashEl.dataset.b = bg;
    splashEl.classList.toggle('Z', z);
    splashEl.classList.toggle('S', !z);

    var when = str(cfg.when), place = str(cfg.place), tour = str(cfg.tournament), stg = str(cfg.stage);
    if (z) {   // «8 января, 09:00» и «Арсеньев, зал» — две строки мазка
      var w = when.match(/^([^,]*),\s*(.+)$/) || [0, when, ''], pl = place.match(/^([^,]*),\s*(.+)$/) || [0, place, ''];
      box('spWhen', w[1], /^\d\d?:\d\d$/.test(w[2]) ? 'начало в ' + w[2].replace(/^0/, '') : w[2]);
      box('spPlace', pl[1], pl[2]);
    } else {
      box('spWhen', when, '');
      box('spPlace', '', place);
    }
    box('spTour', tour, '');
    box('spStage', '', stg);
    $('spL').hidden = !when && !place;
    $('spR').hidden = !tour && !stg;

    [['H', h], ['A', a]].forEach(function (x) {
      var t = x[1], p = 'sp' + x[0], src = goodLogo(t), d = $(p + 'd');
      setText($(p + 'n'), fullName(t));
      setText($(p + 'c'), str(t.city));
      setLogo($(p + 'l'), src);
      d.hidden = !!src;
      setText(d, shortName(t));
      d.style.setProperty('--dc', color(t));
      d.style.setProperty('--dink', ink(color(t)));
      $(p + 't').classList.toggle('nologo', !src);
    });

    // матч начался: не 1-й тайм, часы идут/шли или уже есть голы
    var started = doc.period !== 'h1' || F.view(doc, now).live || F.matchMs(doc, now) > 0 || h.score + a.score > 0;
    setText($('spWord'), str(cfg.splash_text) || (!started ? 'Скоро начало' : doc.period === 'brk' ? 'Перерыв'
      : doc.period === 'end' ? 'Матч окончен' : F.periodLabel(doc.period)));
    splashEl.classList.toggle('pre', !started);
    $('spScb').hidden = !started;
    setText($('spSc'), h.score + ':' + a.score);
    setText($('spSo'), doc.period === 'so' || hasSo() ? 'По пенальти ' + soText() : '');
  }

  // ---------- гол ----------
  // «ГОЛ!» — только если goal.n вырос и гол свежий (goal.ts < 15 с назад или ts нет),
  // чтобы после переподключения не играть запоздавшую анимацию
  function goalCheck() {
    var g = doc.goal, n = Number(g.n) || 0, ts = tsMs(g.ts);
    if (prevGoalN !== null && n > prevGoalN && (ts === null || serverNow() - ts < 15000)) playGoal(g.team);
    prevGoalN = n;
  }

  // «ГОЛ!» в блоке забившей команды + пульс её цифры счёта
  function playGoal(k) {
    if (!isTeam(k) || !cur.sb) return;   // team может быть null (гол отменён)
    var p = k.charAt(0), el = $(p + 't'), c = color(doc[k]);
    el.style.setProperty('--gc', c);
    el.style.setProperty('--gink', ink(c));
    restart(el, 'goal');
    var sc = $(p + 's'); sc.classList.remove('bump'); restart(sc, 'pulse');
  }

  // ---------- часы, фолы, серия, удаления, тайм-аут (каждые 250 мс) ----------
  function tick() {
    if (!doc || !cur.layout) return;
    var now = serverNow(), v = F.view(doc, now), play = F.periodMs(doc) > 0;
    setText($('tm'), v.main);
    setText($('per'), v.clean ? 'Чистое' : F.periodLabel(doc.period));
    $('pure').hidden = !v.clean;
    $('ck').classList.toggle('nt', !v.main);

    var pens = ['home', 'away'].map(function (k) { return renderTeam(k, play, now); });
    $('w').classList.toggle('has-pen', pens[0] || pens[1]);

    var left = play ? F.toLeft(doc, now) : 0;
    $('to').hidden = !left;
    if (left) {
      setText($('ton'), 'Тайм-аут' + (cur.layout === 'C' ? '' : ' · ' + (cur.layout === 'B' ? shortName : fullName)(doc[doc.timeout.team])));
      setText($('tot'), B.fmtLeft(left));
    }
  }

  // Строка под названием (фолы или серия) и плашка удалений; true — плашка видна
  function renderTeam(k, play, now) {
    var t = doc[k], p = k.charAt(0), mini = cur.layout === 'D', so = doc.period === 'so';
    var ln = $(p + 'f'), pen = $(p + 'p'), f = F.foulState(t, doc);
    // серия: последние 5 пар ударов и число забитых
    function dots() {
      var s = mk('div', 'so');
      B.soDots(doc.home, doc.away)[k].slice(-5).forEach(function (d) { s.appendChild(mk('i', d === 1 ? 'g' : d === 0 ? 'm' : '')); });
      s.appendChild(mk('b', '', B.soScore(t)));
      return [s];
    }
    var soKey = so ? 'so' + JSON.stringify([doc.home.so, doc.away.so]) : '';

    if (so && !mini) rebuild(ln, soKey, dots);
    else if (!play || !f.limit) rebuild(ln, '', function () { return []; });
    else rebuild(ln, 'f' + f.n + '/' + f.limit, function () {
      if (mini) return [mk('b', 'q' + (f.hot ? ' hot' : ''), 'Ф' + f.n + (f.kick ? ' · 10 м' : ''))];
      var d = mk('div', 'fd' + (f.hot ? ' hot' : ''));
      for (var i = 1; i <= Math.min(f.limit, 6); i++) d.appendChild(mk('i', i <= f.n ? 'on' : ''));
      if (f.kick) d.appendChild(mk('em', '', '10 м'));
      return [d];
    });

    var list = so || doc.period === 'end' ? [] : F.activePens(t, doc, now).slice(0, 2).map(function (x) { return B.fmtLeft(x.left); });
    var miniSo = so && mini;       // в «Мини» серия — под блоком команды
    pen.classList.toggle('sod', miniSo);
    pen.classList.toggle('two', list.length > 1);
    if (miniSo) rebuild(pen, soKey, dots);
    else rebuild(pen, list.join(), function () {
      return [mk('span', '', 'Меньшинство')].concat(list.map(function (x) { return mk('b', '', x); }));
    });
    pen.hidden = !miniSo && !list.length;
    return !pen.hidden;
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

  // ---------- первый показ ----------
  function load(src) {
    return new Promise(function (res) { var im = new Image(); im.onload = im.onerror = res; im.src = src; });
  }
  var bgs = {};
  SPLASHES.forEach(function (b) { bgs[b] = load('bg-' + b + '.webp'); });   // фоны заранее

  // Ждём логотипы обеих команд и фон заставки (не дольше 8 с), чтобы ширина табло не прыгала
  var gated = false;
  function gate() {
    if (gated) return; gated = true;
    var open = function () { if (!ready) { ready = true; layout(); } };
    var ps = [doc.home, doc.away].map(function (t) {
      goodLogo(t);
      return Promise.resolve(fsWait[t.logo]).then(function () { var s = goodLogo(t); return s && load(s); });
    });
    setTimeout(open, 8000);
    Promise.all(ps.concat(bgs[pick(SPLASHES, doc.cfg.splash_bg)])).then(open);
  }

  function apply(d) {
    doc = norm(d);
    render();
    gate();
    goalCheck();
  }

  // ---------- подписка на документ ----------
  function hide(reason) {
    doc = null;
    if (reason !== lastReason) { console.log('overlay: ничего не показываем — ' + reason); lastReason = reason; }
    layout();
  }

  function onSnap(snap) {
    if (!snap.exists) return hide('документ "' + game_id + '" не найден');
    var d = snap.data();
    if (d.sport !== 'futsal') return hide('документ "' + game_id + '" не для футзала (sport=' + d.sport + ')');
    lastReason = '';

    // Замер offset по serverTimestamp-полям, только при изменении относительно предыдущего
    // подтверждённого снапшота: в первом снапшоте значения могут быть старыми.
    if (!snap.metadata.hasPendingWrites) {
      var c = d.clock || {}, st = { at: tsMs(c.at), sync: tsMs(c.sync), to: tsMs((d.timeout || {}).at) };
      if (prevStamps) Object.keys(st).forEach(function (k) { if (st[k] !== null && st[k] !== prevStamps[k]) sample(st[k]); });
      prevStamps = st;
    }
    apply(d);
  }

  // При ошибке подписки графику не трогаем (остаётся последнее состояние) и переподписываемся
  function subscribe() {
    scoreboard_query.onSnapshot({ includeMetadataChanges: true }, onSnap, function (err) {
      console.log('overlay: ошибка подписки (' + err.message + '), переподписка через 7 с');
      setTimeout(subscribe, 7000);
    });
  }

  // ---------- демо без Firestore ----------
  // ?demo=1 &layout=A–D &theme= &names=short|full &p=<период> (без p — до начала) &t=intro|break|final|custom
  // &splash=1 &bg=pitch|wood|winter (фон заставки; bg=1 — паркет под табло) &fouls=2,6 &pen=h|a|ha|hh… &to=h|a
  // &tm=<сек от начала тайма, часы идут> &hn= &an= &logo=0 &goal=h|a (гол через 2 с)
  function demo() {
    var q = function (k) { return getParameterByName(k) || ''; };
    var T = { h: 'home', a: 'away' }, now = Date.now(), p = q('p');
    offset = 0; measured = true;   // время только местное
    var d = F.defaults({ homeName: q('hn') || 'Строители', homeColor: '#f28c28', awayName: q('an') || 'Восток', awayColor: '#d8241a' });
    d.home.city = 'г. Арсеньев'; d.away.city = 'п. Пограничный';
    if (q('logo') !== '0') ['home', 'away'].forEach(function (k) {
      d[k].logo = 'demo-' + k;
      fsLogo.set(d[k].logo, 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 100 100">' +
        '<path d="M50 4L90 18V52C90 76 70 90 50 97C30 90 10 76 10 52V18Z" fill="' + d[k].color + '" stroke="#fff" stroke-width="5"/><circle cx="50" cy="48" r="20" fill="#fff"/></svg>'));
    });
    ['layout', 'theme', 'names'].forEach(function (k) { if (q(k)) d.cfg[k] = q(k); });
    if (SPLASHES.indexOf(q('bg')) >= 0) d.cfg.splash_bg = q('bg');
    d.cfg.when = '8 января, 09:00'; d.cfg.place = 'Арсеньев, игровой зал СШ «Юность»';
    d.cfg.tournament = 'Зимний кубок по мини-футболу'; d.cfg.stage = 'групповой этап';

    if (F.periodLabel(p)) {
      d.period = p; d.home.score = 3; d.away.score = 2; d.home.fouls = 2; d.away.fouls = 3;
      d.clock.carry = p === 'h1' ? 0 : p === 'h2' || p === 'brk' ? 1200000 : 2400000;
      if (p === 'h1' || p === 'h2') d.clock.base = 516000;
    }
    if (p === 'so') { d.home.score = 2; d.home.so = [1, 1, 0, 1]; d.away.so = [1, 0, 1]; }
    if (q('tm')) { d.clock.base = +q('tm') * 1000 || 0; d.clock.running = !q('to'); d.clock.at = now; }
    if (q('fouls')) { var f = q('fouls').split(','); d.home.fouls = +f[0] || 0; d.away.fouls = +f[1] || 0; }
    q('pen').split('').forEach(function (c, i) {
      if (T[c]) d[T[c]].pens.push({ id: 'p' + i, no: '', start: F.matchMs(d, now) - 24000 - i * 30000 });
    });
    if (T[q('to')]) d.timeout = { team: T[q('to')], at: now - 18000 };
    d.title_custom = { h: 'Зимний кубок', s: 'Финал в 16:00' };
    d.show.title = q('t') || null;
    d.show.splash = q('splash') === '1';
    console.log('overlay: демо-режим, Firestore не используется');
    apply(d);

    var g = T[q('goal')];
    if (g) setTimeout(function () { d[g].score++; d.goal = { team: g, n: 1, ts: null }; apply(d); }, 2000);
  }

  if (/[?&]demo=1(&|$)/.test(location.search)) demo(); else subscribe();
})();
