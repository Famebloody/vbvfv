// Пульт хоккея с мячом. Читает/пишет документ scoreboard_query (common.js),
// вся логика времени — в BANDY (core.js). Без jQuery.
(function () {
  'use strict';

  var B = window.BANDY;
  var FV = firebase.firestore.FieldValue;
  var TS = FV.serverTimestamp;
  var TEAMS = ['home', 'away'];
  var OTHER = { home: 'away', away: 'home' };

  var doc = null;        // последние данные документа (bandy)
  var offset0 = 0;       // предварительный offset по заголовку Date своего сайта (пока нет замеров)
  var offMax = null;     // максимум замеров value − Date.now() (задержка доставки только занижает замер)
  var seen = null;       // последние подтверждённые { at, sync } (мс) — замер только при их изменении
  var syncedOnce = false;
  var meta = { fromCache: true, hasPendingWrites: false };
  var stopSent = false;  // автостоп уже отправлен для текущего «забега» часов
  var lastTitle = 'intro';
  var lastKick = null;   // чей удар серии был последним (локально, для «Отменить»)
  var retDone = '';      // ключ гола, после которого «Вернуть» уже нажали
  var penKeys = { home: null, away: null };

  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var curOffset = function () { return offMax != null ? offMax : offset0; };
  var now = function () { return Date.now() + curOffset(); }; // время сервера
  var ms = function (ts) { return ts == null ? null : typeof ts === 'number' ? ts : ts.toMillis(); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  var shortOf = function (name) { return String(name || '').replace(/\s+/g, '').slice(0, 3).toUpperCase(); };
  var get = function (o, path) { return path.split('.').reduce(function (v, k) { return v == null ? v : v[k]; }, o); };

  // ---------- Тост и запись ----------
  var toastTimer;
  function toast(msg, err) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast on' + (err ? ' err' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast' + (err ? ' err' : ''); }, err ? 4000 : 1800);
  }
  // update(); промис → true/false (ошибка уже показана тостом)
  function upd(data, okMsg) {
    return scoreboard_query.update(data).then(function () { if (okMsg) toast(okMsg); return true; },
      function (e) { toast('Ошибка записи: ' + (e.message || e), true); return false; });
  }
  // Чтение-изменение-запись в транзакции: fn(свежие данные) → объект для update или null.
  // Нужна для массивов и −1: быстрые повторные нажатия не теряются и не уводят счёт ниже 0.
  // Транзакции идут строго по очереди: пачка кликов не упирается в лимит повторов, порядок сохраняется.
  var txChain = Promise.resolve();
  function tx(fn) {
    txChain = txChain.then(function () {
      return scoreboard_query.firestore.runTransaction(function (t) {
        return t.get(scoreboard_query).then(function (s) {
          if (!s.exists) throw new Error('документ не найден');
          var d = fn(s.data());
          if (d) t.update(scoreboard_query, d);
        });
      });
    }).catch(function (e) { toast('Ошибка записи: ' + (e.message || e), true); });
    return txChain;
  }
  function setDoc(data) {
    return scoreboard_query.set(data).catch(function (e) { toast('Ошибка записи: ' + (e.message || e), true); });
  }

  // ---------- Синхронизация времени с сервером ----------
  // Предварительно: заголовок Date своего сайта (секундная точность → +0,5 с).
  (function () {
    var t0 = Date.now();
    fetch(location.pathname, { method: 'HEAD', cache: 'no-store' }).then(function (r) {
      var t1 = Date.now(), d = Date.parse(r.headers.get('Date'));
      if (!isNaN(d)) offset0 = d + 500 - (t0 + t1) / 2;
    }).catch(function () { /* offset0 остаётся 0 */ });
  })();
  function sample(v) {
    var m = v - Date.now();
    offMax = offMax == null ? m : Math.max(offMax, m);
  }
  // пока часы идут — свежий clock.sync каждые 15 с (источник offset для перезагруженных страниц)
  setInterval(function () {
    if (doc && doc.clock.running && !meta.fromCache) upd({ 'clock.sync': TS() });
  }, 15000);

  // ---------- Подписка ----------
  function subscribe() {
    scoreboard_query.onSnapshot({ includeMetadataChanges: true }, onSnap, function (e) {
      toast('Нет связи с базой: ' + (e.message || e) + '. Повтор через 5 с', true);
      setTimeout(subscribe, 5000);
    });
  }
  function onSnap(snap) {
    var md = snap.metadata;
    meta = md;
    var net = $('#net');
    net.hidden = !md.fromCache && !md.hasPendingWrites;
    net.textContent = md.fromCache ? '⚠ нет связи' : '⏳ не отправлено';
    net.className = 'net' + (md.fromCache ? ' off' : '');

    var d = snap.exists ? snap.data({ serverTimestamps: 'estimate' }) : null;
    if (!d || d.sport !== 'bandy') { doc = null; ngOpen = false; showNew(d, md.fromCache); return; }
    if (ngOpen) { doc = d; return; }
    var c = d.clock = d.clock || {};
    // замер offset: подтверждённый сервером снапшот, где изменились clock.at / clock.sync
    if (!md.hasPendingWrites && !md.fromCache) {
      var cur = { at: ms(c.at), sync: ms(c.sync) };
      if (seen) {
        if (cur.at != null && cur.at !== seen.at) sample(cur.at);
        if (cur.sync != null && cur.sync !== seen.sync) sample(cur.sync);
      }
      seen = cur;
      if (!syncedOnce) { syncedOnce = true; upd({ 'clock.sync': TS() }); }
    }
    // at ещё не подтверждён (estimate = местные часы) — переводим в серверное время
    if (md.hasPendingWrites && c.at) {
      var raw = snap.data({ serverTimestamps: 'none' }).clock || {};
      if (raw.at == null) c.at = ms(c.at) + curOffset();
    }
    if (!c.running) stopSent = false;
    doc = d;
    if (d.show && d.show.title) lastTitle = d.show.title;
    $('#newgame').hidden = true;
    $('#app').hidden = false;
    render();
    tick();
  }
  subscribe();

  // ---------- Турнир: сезон, история, дата ----------
  var MON = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  var FRIENDLY = 'Товарищеский матч';
  function withSeason(t) {
    if (!t || t === FRIENDLY || /\d{4}\s*[\/-]\s*\d{4}/.test(t)) return t;
    var n = new Date(), y = n.getFullYear();
    return t + ' ' + (n.getMonth() >= 6 ? y + '/' + (y + 1) : (y - 1) + '/' + y);
  }
  function fmtWhen(v) {
    var m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(v || '');
    return m ? +m[3] + ' ' + MON[+m[2] - 1] + ', ' + m[4] : '';
  }
  function loadHist() { try { return JSON.parse(localStorage.getItem('bandy_last')) || {}; } catch (e) { return {}; } }
  function hist(cfg) {
    var h = loadHist();
    [['tour', cfg.tournament], ['stage', cfg.stage], ['place', cfg.place]].forEach(function (p) {
      if (!p[1]) return;
      h[p[0]] = [p[1]].concat((h[p[0]] || []).filter(function (x) { return x !== p[1]; })).slice(0, 10);
    });
    try { localStorage.setItem('bandy_last', JSON.stringify(h)); } catch (e) { /* нет storage */ }
    fillHist();
  }
  function fillHist() {
    var h = loadHist();
    ['tour', 'stage', 'place'].forEach(function (k) {
      var dl = $('#dl-' + k); dl.textContent = '';
      (h[k] || []).forEach(function (v) { var o = document.createElement('option'); o.value = v; dl.appendChild(o); });
    });
  }
  function ngInit() {
    fillHist();
    var h = loadHist(), t = $('#ng-tour');
    if (!t.dataset.init) {
      t.dataset.init = '1';
      t.value = withSeason((h.tour && h.tour[0]) || 'Высшая лига');
      var n = new Date(); n.setSeconds(0, 0);
      if (n.getMinutes()) n.setHours(n.getHours() + 1, 0); // вверх до целого часа
      var p = function (x) { return (x < 10 ? '0' : '') + x; };
      $('#ng-when').value = n.getFullYear() + '-' + p(n.getMonth() + 1) + '-' + p(n.getDate()) + 'T' + p(n.getHours()) + ':' + p(n.getMinutes());
    }
  }
  $('#ng-place').addEventListener('input', function () { delete this.dataset.auto; });
  $('#ng-chips').addEventListener('click', function (e) {
    var b = e.target.closest('button'); if (!b) return;
    var s = $('#ng-stage');
    s.value = b.dataset.num ? 'Матч №' : b.textContent; s.focus();
    s.setSelectionRange(s.value.length, s.value.length);
  });
  $('[data-ng-tour]').addEventListener('click', function () {
    var t = $('#ng-tour'); t.value = this.dataset.ngTour; t.classList.remove('err'); $('#ng-stage').value = '';
  });

  // ---------- Экран «Новый матч» ----------
  // fromCache: ответа сервера ещё нет — «документа нет» может быть ложным, создавать нельзя
  var ngOpen = false;
  function showNew(existing, fromCache) {
    $('#app').hidden = true;
    $('#newgame').hidden = false;
    $('.gid').textContent = game_id;
    ngInit();
    var w = $('#ng-warn');
    w.hidden = !existing;
    if (existing) w.textContent = 'С этим ID уже есть документ другого вида спорта' +
      (existing.sport ? ' (' + existing.sport + ')' : ' (волейбол?)') + '. Создание матча его перезапишет.';
    var btn = $('#ng-create');
    btn.dataset.overwrite = existing ? '1' : '';
    btn.disabled = !!fromCache;
    setText(btn, fromCache ? 'Подключение к базе…' : existing ? 'Перезаписать и создать матч' : 'Создать матч');
  }
  $('#ng-create').onclick = function () {
    var tour = withSeason($('#ng-tour').value.trim());
    if (!tour) {
      var ti = $('#ng-tour'); ti.classList.add('err'); ti.focus(); ti.scrollIntoView({ block: 'center' });
      ti.addEventListener('input', function f() { ti.classList.remove('err'); ti.removeEventListener('input', f); });
      return;
    }
    var create = function () {
      ngOpen = false;
      var d = B.defaults({
        homeName: $('#ng-home').value.trim(), awayName: $('#ng-away').value.trim(),
        homeColor: $('#ng-home-c').value, awayColor: $('#ng-away-c').value
      });
      TEAMS.forEach(function (tm) {
        d[tm].city = $('#ng-' + tm + '-city').value.trim().slice(0, 40);
        var ls = $('#ng-' + tm + '-l');
        d[tm].logo = ls.value;
        if (ls.dataset.short && ls.dataset.shortFor === $('#ng-' + tm).value.trim()) d[tm].short = ls.dataset.short;
      });
      d.cfg = Object.assign(d.cfg, (doc && doc.cfg) || {});
      d.cfg.tournament = tour; d.cfg.stage = $('#ng-stage').value.trim();
      d.cfg.when = fmtWhen($('#ng-when').value); d.cfg.place = $('#ng-place').value.trim();
      hist(d.cfg);
      d.clock.sync = TS();
      retDone = ''; lastKick = null;
      setTab('match');
      setDoc(d);
    };
    if (this.dataset.overwrite) twice(this, create); else create();
  };

  // ---------- Подтверждение повторным нажатием (вместо confirm) ----------
  function vib() { if (navigator.vibrate) navigator.vibrate(30); }
  function twice(btn, fn) {
    if (btn.dataset.armed) { vib(); clearTimeout(btn._armT); disarm(btn); return fn(); }
    btn.dataset.armed = '1';
    btn.dataset.txt = btn.textContent;
    btn.textContent = 'Нажмите ещё раз…';
    btn.classList.add('armed');
    btn._armT = setTimeout(function () { disarm(btn); }, 3000);
  }
  function disarm(btn) {
    delete btn.dataset.armed;
    btn.textContent = btn.dataset.txt;
    btn.classList.remove('armed');
    if (doc) render();
  }
  function setText(el, txt) { if (!el.dataset.armed) el.textContent = txt; }

  // Цвет текста на фоне цвета команды (как ink() в overlay.js)
  function ink(color) {
    var m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color || '');
    if (!m) return '#fff';
    var h = m[1].length === 3 ? m[1].replace(/./g, '$&$&') : m[1];
    var r = parseInt(h.substr(0, 2), 16), g = parseInt(h.substr(2, 2), 16), b = parseInt(h.substr(4, 2), 16);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.65 ? '#0e0e0e' : '#fff';
  }

  // Полоска «Матч был …»: старая ссылка с прошедшей датой. Дату сами не меняем.
  function pastKey() { return game_id + '|' + doc.cfg.when; }
  function renderPast() {
    var seen = null;
    try { seen = localStorage.getItem('bandy_past'); } catch (e) { /* нет storage */ }
    var on = !doc.clock.running && B.isPast(doc.cfg.when, new Date()) && seen !== pastKey();
    $('#past').hidden = !on;
    if (on) $('#past-t').textContent = 'Матч был ' + doc.cfg.when.split(',')[0];
  }

  // ---------- Отрисовка по снапшоту ----------
  function render() {
    renderPast();
    TEAMS.forEach(function (t) {
      var tm = doc[t];
      $$('[data-short="' + t + '"]').forEach(function (e) { e.textContent = tm.short || shortOf(tm.name); });
      $$('[data-name="' + t + '"]').forEach(function (e) { e.textContent = tm.name; });
      $$('[data-score="' + t + '"]').forEach(function (e) { e.textContent = tm.score; });
      $$('[data-color="' + t + '"]').forEach(function (e) { e.style.background = tm.color; });
      var dark = ink(tm.color) !== '#fff';
      $$('.btn.goal[data-team="' + t + '"]').forEach(function (e) {
        e.style.background = tm.color; e.style.color = ink(tm.color); e.style.borderColor = dark ? 'rgba(0,0,0,.35)' : '#fff';
      });
    });
    // поля ввода — только если оператор их не правит
    $$('[data-sync]').forEach(function (inp) {
      if (inp.dataset.dirty || inp === document.activeElement) return;
      var v = get(doc, inp.dataset.sync);
      inp.value = v == null ? '' : v;
      if (inp.tagName === 'SELECT' && inp.selectedIndex < 0) {
        if (v) { inp.add(new Option(v + ' (файл не найден)', v)); inp.value = v; }
        else inp.selectedIndex = 0;
      }
      if (inp.id === 'in-home' || inp.id === 'in-away') inp.dataset.prev = inp.value;
    });
    // период
    var p = doc.period, nx = B.nextPeriod(p), undo = doc.clock.undo, pv = undo ? undo.period : B.prevPeriod(p);
    $('#p-cur').textContent = B.periodLabel(p);
    $('#tb-period').textContent = B.periodLabel(p);
    $('#p-prev').disabled = !undo && pv === p;
    $('#p-next').disabled = nx === p;
    setText($('#p-prev'), $('#p-prev').disabled ? '◀' : '◀ ' + B.periodLabel(pv) + (undo ? ' (отмена)' : ''));
    setText($('#p-next'), nx === p ? '▶' : B.periodLabel(nx) + ' ▶');
    renderJumps(p);
    // серия
    $('#so-card').hidden = p !== 'so';
    var dots = B.soDots(doc.home, doc.away);
    TEAMS.forEach(function (t) {
      $('.so-row[data-team="' + t + '"] .dots').innerHTML = dots[t].map(function (v) {
        return '<i class="' + (v === 1 ? 'g' : v === 0 ? 'm' : '') + '"></i>';
      }).join('');
    });
    $('#so-total').textContent = B.soScore(doc.home) + ' : ' + B.soScore(doc.away);
    // плашки
    $('#sw-bug').checked = !!doc.show.bug;
    $('#sw-splash').checked = !!doc.show.splash;
    $('#sw-logos').checked = doc.cfg.logos !== false;
    $('#sw-partners').checked = doc.show.partners !== false;
    $('#splash-note').classList.toggle('hot', !!doc.show.splash);
    $$('[data-act="title"]').forEach(function (b) { b.classList.toggle('on', doc.show.title === b.dataset.v);
      if (b.dataset.v === 'custom') {
        var nf = doc.show.title !== 'custom' && !customSet();
        b.classList.toggle('need', nf);
        if (nf) b.title = 'Сначала заполните на вкладке «Подготовка»'; else b.removeAttribute('title');
      }
    });
    // нет турнира — напоминание
    var nt = !(doc.cfg && doc.cfg.tournament);
    $('.tabs [data-tab=show]').classList.toggle('dot', nt);
    $$('[data-act="title"]').forEach(function (b) { if (b.dataset.v !== 'custom') b.classList.toggle('notour', nt); });
    // индикатор «в эфире»
    var sh = doc.show, T = { intro: 'Заставка', break: 'Перерыв', final: 'Итог', custom: 'Свой текст' };
    var air = sh.splash ? ['Заглушка'] : [sh.title ? T[sh.title] : (sh.bug && 'Табло')].filter(Boolean);
    $('#tb-air').classList.toggle('on', air.length > 0);
    $('#tb-air-t').textContent = air.length ? air.join(' + ') : 'Ничего';
    // настройки
    $$('.seg[data-cfg]').forEach(function (s) {
      var v = String(doc.cfg[s.dataset.cfg] == null ? s.dataset.def : doc.cfg[s.dataset.cfg]);
      $$('button', s).forEach(function (b) { b.classList.toggle('on', b.dataset.v === v); });
    });
    var link = new URL('overlay.html?game=' + encodeURIComponent(game_id), location.href).href;
    $('#ov-link').value = link; $('#ov-open').href = link;
  }

  // ---------- Тик 250 мс: часы, удаления, автостоп ----------
  function tick() {
    if (!doc) return;
    var t = now(), v = B.view(doc, t), c = doc.clock, P = B.periodMs(doc);
    $('#tb-main').textContent = v.main || '—';
    $('#tb-extra').textContent = v.extra;
    $('#cl-main').textContent = v.main || '—';
    $('#cl-extra').textContent = v.extra;
    $('#cl-state').textContent = !P ? 'Часы не идут в этом периоде' : c.running ? (v.ended ? 'Идёт добавленное время' : 'Идёт') : 'Пауза';
    var play = $('#tb-play');
    play.textContent = c.running ? '⏸' : '▶';
    play.classList.toggle('run', !!c.running);
    play.classList.toggle('off', !P);
    $('#btn-added').hidden = true; // добавленное время теперь автоматическое

    var nPens = 0;
    // удаления: список перестраиваем только при смене состава, иначе меняем текст
    TEAMS.forEach(function (tm) {
      var card = $('.pen-card[data-team="' + tm + '"]'), list = $('.pen-list', card);
      var pens = B.activePens(doc[tm], doc, t);
      nPens += pens.length;
      var key = pens.map(function (p) { return p.id; }).join();
      if (key !== penKeys[tm]) {
        penKeys[tm] = key;
        list.innerHTML = pens.length ? pens.map(function (p) {
          return '<li data-id="' + esc(p.id) + '"><b>№' + esc(p.no) + '</b><span></span><em>' +
            (p.kind === 'match' ? '' : esc(p.kind) + ' мин') + '</em>' +
            '<button class="btn" data-act="unpen" data-team="' + tm + '" data-id="' + esc(p.id) + '">Снять</button></li>';
        }).join('') : '<li class="empty">Нет активных удалений</li>';
      }
      var lis = Array.prototype.slice.call(list.children);
      pens.forEach(function (p) {
        var li = lis.filter(function (x) { return x.dataset.id === p.id; })[0];
        if (li) $('span', li).textContent = p.left === Infinity ? 'до конца' : B.fmtLeft(p.left);
      });
      // «Вернуть №X»: у команды, пропустившей последний гол
      var rb = $('.btn.ret', card), cand = B.goalReturnCandidate(doc[tm], doc, t);
      var conceded = doc.goal && doc.goal.team === OTHER[tm];
      // подсветка — только для удаления, начатого до гола
      var hot = conceded && cand && retDone !== goalKey() && doc.goal.at != null && cand.start < doc.goal.at;
      rb.hidden = !cand;
      rb.classList.toggle('hot', !!hot);
      if (cand) {
        rb.dataset.id = cand.id;
        rb.textContent = (hot ? '⚠ Гол соперника — вернуть №' : 'Вернуть №') + cand.no + ' (осталось ' + B.fmtLeft(cand.left) + ')';
      }
    });
    var bd = $('#pens-bdg');
    bd.hidden = !nPens; bd.textContent = nPens;
  }
  setInterval(tick, 250);

  // ключ последнего гола: меняется только при изменении счёта (повтор анимации не считается)
  function goalKey() { return doc.goal.team + ':' + doc.home.score + ':' + doc.away.score; }

  // ---------- Часы ----------
  function startPause() {
    if (!doc) return;
    vib();
    var c = doc.clock, P = B.periodMs(doc), t = now();
    if (c.running) {
      var el = B.elapsed(c, t);
      upd({ 'clock.running': false, 'clock.base': Math.round(el), 'clock.at': null, 'clock.sync': TS() });
    } else {
      if (!P) return toast('В периоде «' + B.periodLabel(doc.period) + '» часы не идут');
      // added: true — чтобы забытая вкладка со старым пультом (до 21.12.2026) не остановила часы в конце тайма
      upd({ 'clock.running': true, 'clock.added': true, 'clock.at': TS(), 'clock.sync': TS() });
    }
  }

  // Записать новое прошедшее время периода (на ходу — перезапуск от serverTimestamp)
  function setElapsed(el) {
    var c = doc.clock, P = B.periodMs(doc);
    if (!P) return toast('В этом периоде часы не идут');
    el = Math.max(0, B.elapsed(c, now()) >= P ? el : Math.min(el, P));
    var d = { 'clock.base': Math.round(el), 'clock.sync': TS() };
    if (c.running) d['clock.at'] = TS();
    stopSent = false;
    upd(d);
  }

  // ±: меняем ПОКАЗЫВАЕМОЕ время; при обратном отсчёте прошедшее меняется в другую сторону.
  // В добавленном времени «+» всегда увеличивает «+m:ss» и не выходит из добавленного.
  function adjust(delta) {
    var c = doc.clock, P = B.periodMs(doc), el = B.elapsed(c, now());
    if (el >= P) return setElapsed(Math.max(P, el + delta));
    setElapsed(el + (doc.cfg.dir === 'down' ? -delta : delta));
  }

  $('#set-time').onsubmit = function (e) {
    e.preventDefault();
    // «44:50», «44.50», «44,50», «4450» / «10000» (цифровая клавиатура без двоеточия: две последние цифры — секунды),
    // «44» = 44:00, «100:00»
    var raw = $('#time-in').value.trim();
    if (/^\d{3,5}$/.test(raw)) raw = raw.slice(0, -2) + ':' + raw.slice(-2);
    var m = raw.match(/^(\d{1,3})(?:[:.,\s](\d{1,2}))?$/);
    if (!m || (m[2] && +m[2] > 59)) return toast('Формат времени: мм:сс', true);
    var shown = (+m[1] * 60 + (+m[2] || 0)) * 1000, P = B.periodMs(doc);
    // вводится показываемое время: при прямом отсчёте оно сквозное (2 тайм 45:00→90:00), кламп — в setElapsed
    var shift = B.displayBase ? B.displayBase(doc) : 0;
    setElapsed(doc.cfg.dir === 'down' ? P - shown : shown - shift);
    $('#time-in').value = '';
    $('#time-in').blur();
  };

  // ---------- Период ----------
  // Вперёд: снимок состояния до перехода в clock.undo (один уровень отмены).
  // carry не меньше игрового времени матча — удаления не «отыгрывают» добавленное время.
  var lastAdv = 0;
  function advance(target) {
    var c = doc.clock, t = now(), P = B.periodMs(doc), el = B.elapsed(c, t);
    if (target === doc.period) return;
    if (Date.now() - lastAdv < 800) return;   // двойной клик не проскакивает период
    lastAdv = Date.now();
    var undo = { period: doc.period, carry: c.carry || 0, base: Math.round(P ? el : (c.base || 0)), added: !!c.added };
    var carry = P ? Math.max((c.carry || 0) + P, B.matchMs(doc, t)) : (c.carry || 0);
    stopSent = false;
    upd({ period: target, 'clock.carry': carry, 'clock.base': 0, 'clock.running': false, 'clock.at': null,
      'clock.added': false, 'clock.undo': undo, 'clock.sync': TS() });
  }
  function next(btn) {
    var nx = B.nextPeriod(doc.period);
    if (nx === doc.period) return;
    var P = B.periodMs(doc);
    // незаконченный период — подтверждение повторным нажатием
    if (P && !B.view(doc, now()).ended) return twice(btn, function () { advance(B.nextPeriod(doc.period)); });
    advance(nx);
  }
  // Прямые переходы: из 2 тайма — в доп. время, серию, конец; из доп. времени — в серию, конец; из серии — в конец.
  var JUMPS = { h1: ['end'], brk: ['end'], h2: ['ot1', 'so', 'end'], ot1: ['so', 'end'], ot2: ['so', 'end'], so: ['end'], end: [] };
  var JUMP_LABEL = { ot1: 'Доп. время', so: 'Серия 12-м', end: 'Конец матча' };
  var jumpsKey = null;
  function renderJumps(p) {
    if (jumpsKey === p) return; // не перестраиваем, чтобы не сбить «Нажмите ещё раз…»
    jumpsKey = p;
    $('#p-jumps').innerHTML = (JUMPS[p] || []).map(function (t) {
      return '<button class="btn ghost" data-act="jump" data-v="' + t + '">' + JUMP_LABEL[t] + '</button>';
    }).join('');
  }
  // как ▶: время периода вышло или период без времени — сразу, иначе повторным нажатием
  function jump(btn, target) {
    if (B.periodMs(doc) && !B.view(doc, now()).ended) return twice(btn, function () { advance(target); });
    advance(target);
  }

  // Назад: есть clock.undo — восстановить ровно его; нет — в предыдущий период на его конец.
  function back(btn) {
    if (!doc.clock.undo && B.prevPeriod(doc.period) === doc.period) return;
    twice(btn, function () {
      var u = doc.clock.undo;
      stopSent = false;
      if (u) return upd({ period: u.period, 'clock.carry': u.carry || 0, 'clock.base': u.base || 0, 'clock.added': !!u.added,
        'clock.running': false, 'clock.at': null, 'clock.undo': null, 'clock.sync': TS() });
      var target = B.prevPeriod(doc.period);
      var PP = B.periodMs(Object.assign({}, doc, { period: target }));
      upd({ period: target, 'clock.carry': Math.max(0, (doc.clock.carry || 0) - PP), 'clock.base': PP, 'clock.running': false,
        'clock.at': null, 'clock.added': false, 'clock.sync': TS() });
    });
  }

  // ---------- Голы ----------
  function goal(tm) {
    if (!doc) return;
    vib();
    // increment — каждое нажатие засчитывается, даже если снапшот ещё не пришёл
    upd({ [tm + '.score']: FV.increment(1), 'goal.team': tm, 'goal.n': FV.increment(1),
      'goal.at': B.matchMs(doc, now()), 'goal.ts': TS() });
    toast('ГОЛ: ' + (doc[tm].short || doc[tm].name));
  }
  function ungoal(tm) {
    if (!doc) return;
    // отмена гола этой команды гасит goal.team: нет подсветки «Вернуть» и повтора анимации отменённого гола
    tx(function (d) {
      if (!(d[tm].score > 0)) return null;
      var u = { [tm + '.score']: d[tm].score - 1 };
      if (d.goal && d.goal.team === tm) u['goal.team'] = null;
      return u;
    });
  }
  function replay() {
    if (!doc) return;
    if (!doc.goal.team) return toast('Нет гола для повтора');
    upd({ 'goal.n': FV.increment(1), 'goal.ts': TS() });
  }

  // ---------- Удаления ----------
  function penAdd(tm, kind, btn) {
    var inp = $('.pen-no', btn.closest('.pen-card')), no = inp.value.trim();
    if (!no) { inp.focus(); return toast('Введите номер игрока', true); }
    var t = now();
    // id с случайным хвостом: два удаления в одну миллисекунду не совпадут
    var pen = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), no: no, kind: kind, start: B.matchMs(doc, t) };
    // истёкшие удаления выбрасываем из массива при каждой записи
    tx(function (d) {
      return { [tm + '.pens']: (d[tm].pens || []).filter(function (p) { return B.penLeft(p, d, t) > 0; }).concat(pen) };
    });
    inp.value = '';
    inp.blur();
  }
  function penRemove(tm, id) {
    var t = now();
    tx(function (d) {
      return { [tm + '.pens']: (d[tm].pens || []).filter(function (p) { return p.id !== id && B.penLeft(p, d, t) > 0; }) };
    });
  }

  // ---------- Серия 12-метровых ----------
  function kick(tm, v) {
    lastKick = tm;
    tx(function (d) { return { [tm + '.so']: (d[tm].so || []).concat(v) }; });
  }
  // Последний удар: у кого ударов больше — тот бил последним; при равенстве —
  // тот, кто бил последним с этого пульта (lastKick), иначе гости (считаем, что хозяева бьют первыми).
  function kickUndo() {
    var last = lastKick;
    lastKick = null;
    tx(function (d) {
      var h = (d.home.so || []).length, a = (d.away.so || []).length;
      if (!h && !a) return null;
      var tm = h > a ? 'home' : a > h ? 'away' : (last || 'away');
      return { [tm + '.so']: d[tm].so.slice(0, -1) };
    });
  }

  // ---------- Плашки ----------
  function customSet() { return !!$('#tc-h').value.trim(); }
  function needCustom() { var b = $('[data-act="title"][data-v="custom"]'); if (b && doc) b.classList.toggle('need', doc.show.title !== 'custom' && !customSet()); }
  $('#tc-h').addEventListener('input', needCustom);
  // «Свой текст»: поля — источник правды. true — действие выполнено/заблокировано
  function customGate() {
    var ch = $('#tc-h'), h = ch.value.trim(), s = $('#tc-s').value.trim(), c = doc.title_custom || {};
    if (!h) {
      if (doc.show.title === 'custom') return false;
      setTab('show'); ch.classList.add('err'); ch.focus(); ch.scrollIntoView({ block: 'center' });
      ch.addEventListener('input', function f() { ch.classList.remove('err'); ch.removeEventListener('input', f); });
      return true;
    }
    if (h !== (c.h || '') || s !== (c.s || '')) {
      clean('#tc-h, #tc-s');
      upd({ title_custom: { h: h, s: s }, 'show.title': 'custom' });
      return true;
    }
    return false;
  }
  function title(v) {
    if (!doc) return;
    if (v === 'custom' && customGate()) return;
    upd({ 'show.title': doc.show.title === v ? null : v });
  }
  function toggleBug() { if (doc) upd({ 'show.bug': !doc.show.bug }); }
  function toggleSplash() { if (doc) upd({ 'show.splash': !doc.show.splash }); }
  // переключатели «Табло» / «Заглушка»
  $('#sw-bug').addEventListener('change', function () { if (doc) upd({ 'show.bug': this.checked }); });
  $('#sw-splash').addEventListener('change', function () { if (doc) upd({ 'show.splash': this.checked }); });
  $('#sw-logos').addEventListener('change', function () { if (doc) upd({ 'cfg.logos': this.checked }); });

  $('#sw-partners').addEventListener('change', function () { if (doc) upd({ 'show.partners': this.checked }); });

  // ---------- Настройки ----------
  function byName(a, b) { return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' }); }
  var TEAM_LIST = ((window.BANDY_LOGOS && window.BANDY_LOGOS.teams) || []).slice().sort(byName);
  var mq = window.matchMedia('(min-width: 900px)');
  TEAMS.forEach(function (tm) {
    ['in-', 'ng-'].forEach(function (p) { fillLogos($('#' + p + tm + '-l'), pickTeam.bind(null, p + tm)); });
  });
  // справочник из Firestore (teams/{id}); при ошибке/пустоте остаётся манифест logos.js
  try {
    firebase.firestore().collection('teams').get().then(function (qs) {
      var l = [];
      qs.forEach(function (x) { var t = x.data(); l.push({ id: x.id, name: t.name || x.id, city: t.city || '', short: t.short || '', arena: t.arena || '', color: t.color || '', src: t.logo || '' }); });
      if (!l.length) return;
      l.sort(byName);
      TEAM_LIST = l;
      $$('.lsel').forEach(function (d) { if (d.setItems) d.setItems(l); });
    }).catch(function () {});
  } catch (e) {}
  mq.addEventListener('change', function () { $$('.lsel').forEach(manualSync); });
  // ручные поля: на десктопе всегда видны, на телефоне — под «Изменить вручную» (открыты, если команда не выбрана)
  function manualSync(d) { var m = d.parentNode.querySelector('.manual'); if (m) m.open = mq.matches || d.value === ''; }
  function setF(el, v) { el.value = v; if (el.dataset.sync) el.dataset.dirty = '1'; }
  // Основной цвет логотипа: самый частый насыщенный цвет (4 бита на канал), без прозрачного/белого/чёрного/серого
  function logoColor(src, cb) {
    var im = new Image();
    im.onload = function () {
      try {
        var c = document.createElement('canvas'); c.width = c.height = 64;
        var x = c.getContext('2d'); x.drawImage(im, 0, 0, 64, 64);
        var px = x.getImageData(0, 0, 64, 64).data, cnt = {}, best = -1, bn = 0;
        for (var i = 0; i < px.length; i += 4) {
          var r = px[i], g = px[i + 1], b = px[i + 2], mx = Math.max(r, g, b), mn = Math.min(r, g, b);
          if (px[i + 3] < 128 || mn > 225 || mx < 40 || mx - mn < 40) continue;
          var k = (r >> 4) << 8 | (g >> 4) << 4 | (b >> 4);
          cnt[k] = (cnt[k] || 0) + 1;
          if (cnt[k] > bn) { bn = cnt[k]; best = k; }
        }
        if (best < 0) return cb(null);
        var h = function (v) { v = (v & 15) * 16 + 8; return (v < 16 ? '0' : '') + v.toString(16); };
        cb('#' + h(best >> 8) + h(best >> 4) + h(best));
      } catch (e) { cb(null); }
    };
    im.onerror = function () { cb(null); };
    im.src = src;
  }
  // выбор команды справочника заполняет поля (оставляя их редактируемыми)
  function pickTeam(p, d, id) {
    var t = TEAM_LIST.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    var nm = $('#' + p), s = $('#' + p + '-s'), c = $('#' + p + '-c'), sh = t.short || shortOf(t.name);
    setF(nm, t.name); nm.dataset.prev = t.name;
    setF($('#' + p + '-city'), t.city || '');
    if (s) setF(s, sh); else { d.dataset.short = sh; d.dataset.shortFor = t.name; }
    if (t.color) setF(c, t.color);
    else logoColor(t.src, function (col) { if (col && d.value === id) setF(c, col); });
    var pl = $('#ng-place');
    if (p === 'ng-home' && t.arena && (!pl.value || pl.dataset.auto)) { pl.value = (t.city ? t.city + ', ' : '') + t.arena; pl.dataset.auto = '1'; }
  }
  // Выбор команды с логотипами: <details> + radio; .value (id логотипа) работает как у <select>
  function fillLogos(d, onPick) {
    var items = [{ id: '', name: '— вручную —' }].concat(TEAM_LIST);
    var sum = d.querySelector('summary'), box = document.createElement('div'), cur = '';
    box.className = 'lsel-list'; box.setAttribute('role', 'radiogroup'); box.setAttribute('aria-label', 'Команда');
    var q = document.createElement('input'), none = document.createElement('div');
    q.type = 'search'; q.className = 'lsel-q'; q.placeholder = 'Поиск команды'; q.autocomplete = 'off';
    none.className = 'lsel-none'; none.textContent = 'Ничего не найдено'; none.hidden = true;
    d.appendChild(q); d.appendChild(box);
    function norm(v) { return (v || '').toLowerCase().replace(/ё/g, 'е'); }
    function filt() {
      var k = norm(q.value.trim()), n = 0;
      $$('label', box).forEach(function (lb) { var h = !!k && lb.dataset.q.indexOf(k) < 0; lb.hidden = h; if (!h) n++; });
      none.hidden = n > 0;
    }
    q.addEventListener('input', filt);
    d.addEventListener('toggle', function () {
      if (d.open) { if (window.matchMedia('(pointer:fine)').matches) q.focus(); } else { q.value = ''; filt(); }
    });
    function pic(l) { var i = document.createElement('img'); i.alt = ''; if (l.src) i.src = l.src; else i.style.visibility = 'hidden'; return i; }
    function cityEl(l) { var m = document.createElement('small'); m.textContent = l.city || ''; return m; }
    function row(l) {
      var lb = document.createElement('label'), r = document.createElement('input'), t = document.createElement('span');
      lb.className = 'lsel-r'; lb.dataset.q = l.id ? norm(l.name + ' ' + (l.city || '')) : '\0'; r.type = 'radio'; r.name = d.id; r.value = l.id; t.textContent = l.name;
      t.appendChild(cityEl(l));
      lb.appendChild(r); lb.appendChild(pic(l)); lb.appendChild(t); box.appendChild(lb);
    }
    items.forEach(row); box.appendChild(none);
    d.setItems = function (list) {
      items = [{ id: '', name: '— вручную —' }].concat(list); box.textContent = '';
      items.forEach(row); box.appendChild(none); filt(); show(cur);
    };
    function show(id) {
      var l = items.filter(function (x) { return x.id === id; })[0];
      if (!l) { l = { id: id, name: id + ' (файл не найден)' }; items.push(l); row(l); }
      var ch = id !== cur;
      cur = id;
      $$('input', box).forEach(function (r) { r.checked = r.value === id; });
      sum.textContent = '';
      var s = document.createElement('small'), b = document.createElement('b');
      s.textContent = 'Команда'; b.textContent = l.name;
      sum.appendChild(s); sum.appendChild(pic(l)); sum.appendChild(b);
      if (l.city) sum.appendChild(cityEl(l));
      if (ch) manualSync(d);
    }
    Object.defineProperty(d, 'value', { get: function () { return cur; }, set: function (v) { show(v == null ? '' : String(v)); } });
    box.addEventListener('change', function (e) {
      show(e.target.value); d.dataset.dirty = '1'; d.open = false; sum.focus();
      if (onPick) onPick(d, e.target.value);
    });
    show('');
    manualSync(d);
  }
  function saveTeams() {
    var d = {};
    TEAMS.forEach(function (tm) {
      var name = $('#in-' + tm).value.trim() || doc[tm].name;
      d[tm + '.name'] = name;
      d[tm + '.short'] = ($('#in-' + tm + '-s').value.trim() || shortOf(name)).toUpperCase().slice(0, 4);
      d[tm + '.color'] = $('#in-' + tm + '-c').value;
      d[tm + '.city'] = $('#in-' + tm + '-city').value.trim().slice(0, 40);
      d[tm + '.logo'] = $('#in-' + tm + '-l').value;
    });
    clean('#tab-cfg .team-edit input, #tab-cfg .team-edit .lsel');
    upd(d, 'Команды сохранены');
  }
  // короткое имя следует за названием, пока оператор его не переписал
  TEAMS.forEach(function (tm) {
    $('#in-' + tm).addEventListener('input', function () {
      var s = $('#in-' + tm + '-s');
      if (!s.value || s.value.toUpperCase() === shortOf(this.dataset.prev)) { s.value = shortOf(this.value); s.dataset.dirty = '1'; }
      this.dataset.prev = this.value;
    });
  });

  function resetMatch() {
    var d = B.defaults({ homeName: doc.home.name, awayName: doc.away.name, homeColor: doc.home.color, awayColor: doc.away.color });
    d.home.short = doc.home.short || d.home.short;
    d.away.short = doc.away.short || d.away.short;
    ['home', 'away'].forEach(function (t) { d[t].city = doc[t].city || ''; d[t].logo = doc[t].logo || ''; });
    d.cfg = Object.assign(d.cfg, doc.cfg);          // оформление и регламент оставляем
    d.title_custom = doc.title_custom || d.title_custom;
    d.clock.sync = TS();
    retDone = ''; lastKick = null;
    setDoc(d).then(function () { toast('Матч сброшен'); });
  }

  function copyLink() {
    var inp = $('#ov-link');
    var ok = function () { toast('Ссылка скопирована'); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(inp.value).then(ok, fallback);
    else fallback();
    function fallback() { inp.select(); try { document.execCommand('copy'); ok(); } catch (e) { toast('Скопируйте вручную', true); } }
  }

  // ---------- «Грязные» поля: не перезаписываем из снапшота, пока не сохранены ----------
  document.addEventListener('input', function (e) { if (e.target.dataset.sync) e.target.dataset.dirty = '1'; });
  function clean(sel) { $$(sel).forEach(function (i) { delete i.dataset.dirty; }); }

  $('#tour-form').onsubmit = function (e) {
    e.preventDefault(); clean('#tour'); $('#tour').blur();
    clean('#stage, #when, #place, #splash-text');
    $$('#tour-form input').forEach(function (i) { i.blur(); });
    upd({ 'cfg.tournament': $('#tour').value.trim(), 'cfg.stage': $('#stage').value.trim(),
      'cfg.when': $('#when').value.trim(), 'cfg.place': $('#place').value.trim(), 'cfg.splash_text': $('#splash-text').value.trim() }, 'Сохранено');
    hist({ tournament: $('#tour').value.trim(), stage: $('#stage').value.trim(), place: $('#place').value.trim() });
  };
  $('#ot-form').onsubmit = function (e) {
    e.preventDefault(); clean('#ot'); $('#ot').blur();
    var v = Math.round(+$('#ot').value);
    if (!(v >= 1 && v <= 30)) return toast('Доп. время: 1–30 мин', true);
    upd({ 'cfg.ot': v }, 'Сохранено');
  };

  // ---------- Клики (делегирование) ----------
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.closest('.tabs')) return setTab(b.dataset.tab);
    if (!doc) return;
    var seg = b.closest('.seg[data-cfg]');
    if (seg) {
      var v = 'num' in seg.dataset ? +b.dataset.v : b.dataset.v;
      return upd({ ['cfg.' + seg.dataset.cfg]: v });
    }
    var tm = b.dataset.team;
    switch (b.dataset.act) {
      case 'goal': return goal(tm);
      case 'ungoal': return ungoal(tm);
      case 'replay': return replay();
      case 'adj': return adjust(+b.dataset.d);
      case 'added':
        stopSent = false;
        return upd({ 'clock.added': true, 'clock.running': true, 'clock.at': TS(), 'clock.sync': TS() });
      case 'prev': return back(b);
      case 'next': return next(b);
      case 'jump': return jump(b, b.dataset.v);
      case 'pen': return penAdd(tm, b.dataset.kind, b);
      case 'unpen': return penRemove(tm, b.dataset.id);
      case 'ret':
        retDone = goalKey();
        return penRemove(tm, b.dataset.id);
      case 'so': return kick(tm, +b.dataset.v);
      case 'so-undo': return kickUndo();
      case 'title': return title(b.dataset.v);
      case 'custom':
        var ch = $('#tc-h');
        if (!ch.value.trim()) {
          ch.classList.add('err'); ch.focus();
          ch.addEventListener('input', function f() { ch.classList.remove('err'); ch.removeEventListener('input', f); });
          return;
        }
        clean('#tc-h, #tc-s');
        return upd({ title_custom: { h: $('#tc-h').value.trim(), s: $('#tc-s').value.trim() }, 'show.title': 'custom' });
      case 'teams': return saveTeams();
      case 'reset': return twice(b, resetMatch);
      case 'newmatch': return twice(b, function () {
        delete $('#ng-tour').dataset.init; // дата и турнир заново: вкладка могла быть открыта давно
        ngOpen = true; showNew(null, false);
        TEAMS.forEach(function (t) {
          var tm = doc[t], n = t === 'home' ? '#ng-home' : '#ng-away';
          $(n).value = tm.name || ''; $(n + '-c').value = tm.color || '#888888';
          $('#ng-' + t + '-city').value = tm.city || ''; $('#ng-' + t + '-l').value = tm.logo || '';
        });
      });
      case 'copy': return copyLink();
      case 'keep':
        try { localStorage.setItem('bandy_past', pastKey()); } catch (e) { /* нет storage */ }
        $('#past').hidden = true; return;
    }
  });
  $('#tb-play').onclick = startPause;

  function setTab(name) {
    document.body.dataset.tab = name;
    $$('.tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === name); });
    try { localStorage.setItem('bandy_tab', name); } catch (e) { /* приватный режим */ }
  }
  try { if (localStorage.getItem('bandy_tab')) setTab(localStorage.getItem('bandy_tab')); } catch (e) { /* нет storage */ }

  // ---------- Горячие клавиши (десктоп) ----------
  document.addEventListener('keydown', function (e) {
    if (!doc || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    var el = e.target;
    // текстовые поля — не мешаем вводу; переключатели (checkbox) клавиши не блокируют
    if (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName) ||
      (el.tagName === 'INPUT' && !/^(checkbox|radio|button|submit)$/.test(el.type))) return;
    var k = e.code;
    if (k === 'Space') {
      if (el.getAttribute && el.getAttribute('role') === 'switch') return;   // штатное переключение
      e.preventDefault();
      if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // чтобы кнопка в фокусе не «нажалась»
      return startPause();
    }
    if (k === 'KeyQ') return e.shiftKey ? ungoal('home') : goal('home');
    if (k === 'KeyP') return e.shiftKey ? ungoal('away') : goal('away');
    if (e.shiftKey) return;
    if (k === 'KeyG') return replay();
    if (k === 'KeyB') return toggleBug();
    if (k === 'KeyZ') return toggleSplash();
    if (k === 'KeyT') {
      if (!doc.show.title && lastTitle === 'custom' && customGate()) return;
      return upd({ 'show.title': doc.show.title ? null : (lastTitle === 'custom' && !customSet() ? 'intro' : lastTitle) });
    }
    if (k === 'Escape' && doc.show.title) return upd({ 'show.title': null });
  });
})();
