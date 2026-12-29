// Пульт футзала. Читает/пишет документ scoreboard_query (common.js),
// правила и время — в FUTSAL (core.js), общие функции — из BANDY. Без jQuery.
(function () {
  'use strict';

  var B = window.BANDY;
  var F = window.FUTSAL;
  var FV = firebase.firestore.FieldValue;
  var TS = FV.serverTimestamp;
  var TEAMS = ['home', 'away'];
  var OTHER = { home: 'away', away: 'home' };

  var doc = null;        // последние данные документа (futsal)
  var offset0 = 0;       // предварительный offset по заголовку Date своего сайта (пока нет замеров)
  var offMax = null;     // максимум замеров value − Date.now() (задержка доставки только занижает замер)
  var seen = null;       // последние подтверждённые { at, sync } (мс) — замер только при их изменении
  var syncedOnce = false;
  var meta = { fromCache: true, hasPendingWrites: false };
  var wasClean = null;   // для вибрации при переходе в чистое время
  var lastTitle = 'intro';
  var lastKick = null;   // чей удар серии был последним (локально, для «Отменить»)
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
  var txPending = 0;   // незавершённые транзакции: локальный doc может отставать
  function tx(fn) {
    txPending++;
    txChain = txChain.then(function () {
      return scoreboard_query.firestore.runTransaction(function (t) {
        return t.get(scoreboard_query).then(function (s) {
          if (!s.exists) throw new Error('документ не найден');
          var d = fn(s.data());
          // менять нечего — холостая запись: прочитанный в транзакции документ обязан быть записан
          t.update(scoreboard_query, d || { sport: s.data().sport });
        });
      });
    }).then(function () { txPending--; return true; },
      function (e) { txPending--; toast('Ошибка записи: ' + (e.message || e), true); return false; });
    return txChain;
  }
  function setDoc(data) {
    return scoreboard_query.set(data).then(function () { return true; },
      function (e) { toast('Ошибка записи: ' + (e.message || e), true); return false; });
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
    if (doc && F.view(doc, now()).live && !meta.fromCache) upd({ 'clock.sync': TS() });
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
    if (!d || d.sport !== 'futsal') { doc = null; ngOpen = false; showNew(d, md.fromCache); return; }
    // неполный документ: недостающее берём из defaults (только в памяти)
    var def = F.defaults();
    ['home', 'away', 'clock', 'goal', 'show', 'cfg'].forEach(function (k) { d[k] = Object.assign(def[k], d[k]); });
    d.period = d.period || def.period;
    if (ngOpen) { doc = d; return; }
    var c = d.clock;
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
    if (md.hasPendingWrites) {
      var raw = snap.data({ serverTimestamps: 'none' });
      if (c.at && (raw.clock || {}).at == null) c.at = ms(c.at) + curOffset();
      if (d.timeout && raw.timeout.at == null) d.timeout.at = ms(d.timeout.at) + curOffset();
    }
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
    if (!t || t === FRIENDLY || /\d{4}|зимний кубок/i.test(t)) return t;   // Зимний кубок раз в год, сезон не нужен
    var n = new Date(), y = n.getFullYear();
    return t + ' ' + (n.getMonth() >= 6 ? y + '/' + (y + 1) : (y - 1) + '/' + y);
  }
  function fmtWhen(v) {
    var m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(v || '');
    return m ? +m[3] + ' ' + MON[+m[2] - 1] + ', ' + m[4] : '';
  }
  function loadHist() { try { return JSON.parse(localStorage.getItem('futsal_last')) || {}; } catch (e) { return {}; } }
  function hist(cfg) {
    var h = loadHist();
    [['tour', cfg.tournament], ['stage', cfg.stage], ['place', cfg.place]].forEach(function (p) {
      if (!p[1]) return;
      h[p[0]] = [p[1]].concat((h[p[0]] || []).filter(function (x) { return x !== p[1]; })).slice(0, 10);
    });
    try { localStorage.setItem('futsal_last', JSON.stringify(h)); } catch (e) { /* нет storage */ }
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
      ngFmt('mixed,20,1,h2');
      t.value = withSeason((h.tour && h.tour[0]) || '');
      var n = new Date(); n.setSeconds(0, 0);
      if (n.getMinutes()) n.setHours(n.getHours() + 1, 0); // вверх до целого часа
      var p = function (x) { return (x < 10 ? '0' : '') + x; };
      $('#ng-when').value = n.getFullYear() + '-' + p(n.getMonth() + 1) + '-' + p(n.getDate()) + 'T' + p(n.getHours()) + ':' + p(n.getMinutes());
    }
  }
  // Формат матча: «режим,длина[,чистые минуты,таймы]»; без аргумента — только обновить вид
  function ngFmt(preset) {
    if (preset) {
      var v = preset.split(',');
      $('#ng-mode').value = v[0]; $('#ng-half').value = v[1];
      $('#ng-clean-min').value = v[2] || 1; $('#ng-clean-in').value = v[3] || 'h2';
    }
    var mixed = $('#ng-mode').value === 'mixed';
    var cur = [$('#ng-mode').value, $('#ng-half').value].concat(mixed ? [$('#ng-clean-min').value, $('#ng-clean-in').value] : []).join();
    $$('[data-fmt]').forEach(function (b) { b.classList.toggle('on', b.dataset.fmt === cur); });
    $$('.ng-mixed').forEach(function (e) { e.hidden = !mixed; });
    if ($('#ng-clean-in').value === 'off') $('#ng-clean-min').closest('.field').hidden = true;
  }
  $('#ng-fmt').addEventListener('input', function () { ngFmt(); });
  $('#ng-fmt').addEventListener('click', function (e) {
    var b = e.target.closest('[data-fmt]'); if (b) ngFmt(b.dataset.fmt);
  });
  // Длина тайма и чистые минуты → { half, clean_min } или null (с подсказкой)
  function readFmt(p) {
    var h = Math.round(+$('#' + p + 'half').value), m = Math.round(+$('#' + p + 'clean-min').value);
    if (!(h >= 1 && h <= 60)) { toast('Длина тайма: 1–60 мин', true); return null; }
    if (!(m >= 1 && m <= h)) { toast('Чистые минуты: от 1 до длины тайма', true); return null; }
    return { half: h, clean_min: m };
  }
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
    var fmt = readFmt('ng-');
    if (!fmt) return;
    var create = function () {
      ngOpen = false;
      var d = F.defaults({
        homeName: $('#ng-home').value.trim(), awayName: $('#ng-away').value.trim(),
        homeColor: $('#ng-home-c').value, awayColor: $('#ng-away-c').value
      });
      TEAMS.forEach(function (tm) {
        d[tm].city = $('#ng-' + tm + '-city').value.trim().slice(0, 40);
        var ls = $('#ng-' + tm + '-l');
        d[tm].logo = ls.value;
        if (ls.dataset.short && ls.dataset.shortFor === $('#ng-' + tm).value.trim()) d[tm].short = ls.dataset.short;
      });
      d.cfg = Object.assign(d.cfg, (doc && doc.cfg) || {}, fmt, { mode: $('#ng-mode').value, clean_in: $('#ng-clean-in').value });
      d.cfg.splash_text = '';
      d.cfg.tournament = tour; d.cfg.stage = $('#ng-stage').value.trim();
      d.cfg.when = fmtWhen($('#ng-when').value); d.cfg.place = $('#ng-place').value.trim();
      hist(d.cfg);
      d.clock.sync = TS();
      lastKick = null;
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
  var pastSeen = null;
  try { pastSeen = localStorage.getItem('futsal_past'); } catch (e) { /* нет storage */ }
  function pastKey() { return game_id + '|' + doc.cfg.when; }
  function renderPast(live) {
    var on = !live && B.isPast(doc.cfg.when, new Date()) && pastSeen !== pastKey();
    $('#past').hidden = !on;
    if (on) $('#past-t').textContent = 'Матч был ' + doc.cfg.when.split(',')[0];
  }

  // ---------- Отрисовка по снапшоту ----------
  function render() {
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
      var f = F.foulState(tm, doc), fe = $('[data-fouls="' + t + '"]');
      fe.textContent = f.n + ' из ' + f.limit + (f.kick ? ' · 10 м' : '');
      fe.classList.toggle('hot', f.hot);
      fe.classList.toggle('kick', f.kick);
      setText($('[data-act="to"][data-team="' + t + '"]'), F.toUsed(tm, doc) ? 'Тайм-аут взят' : 'Тайм-аут');
    });
    var fouls = doc.cfg.foul_limit > 0;
    $('#ft-h').textContent = fouls ? 'Фолы и тайм-ауты' : 'Тайм-ауты';
    $$('.fouls').forEach(function (e) { e.hidden = !fouls; });
    // поля ввода — только если оператор их не правит
    $$('[data-sync]').forEach(function (inp) {
      if (inp.dataset.dirty || inp === document.activeElement) return;
      var v = get(doc, inp.dataset.sync);
      inp.value = v == null ? '' : v;
      if (inp.id === 'in-home' || inp.id === 'in-away') inp.dataset.prev = inp.value;
    });
    // период
    var p = doc.period, nx = F.nextPeriod(p), undo = doc.clock.undo, pv = undo ? undo.period : F.prevPeriod(p);
    $('#p-cur').textContent = F.periodLabel(p);
    $('#p-prev').disabled = !undo && pv === p;
    $('#p-next').disabled = nx === p;
    setText($('#p-prev'), $('#p-prev').disabled ? '◀' : '◀ ' + F.periodLabel(pv) + (undo ? ' (отмена)' : ''));
    setText($('#p-next'), nx === p ? '▶' : F.periodLabel(nx) + ' ▶');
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
      var v = String(doc.cfg[s.dataset.cfg]);
      $$('button', s).forEach(function (b) { b.classList.toggle('on', b.dataset.v === v); });
    });
    $$('.mixed').forEach(function (e) { e.hidden = doc.cfg.mode !== 'mixed'; });
    if (doc.cfg.clean_in === 'off') $('#clean-min').closest('.field').hidden = true;
    var link = new URL('overlay.html?game=' + encodeURIComponent(game_id), location.href).href;
    $('#ov-link').value = link; $('#ov-open').href = link;
  }

  // Режим времени словами; в смешанном — что будет в этом тайме
  function modeText(v) {
    var c = doc.cfg, n = c.clean_min;
    if (c.mode === 'clean' || v.clean) return 'Чистое время';
    if (c.mode === 'dirty' || c.clean_in === 'off' || (c.clean_in !== 'both' && doc.period !== 'h2')) return 'Грязное время';
    return 'Грязное время, ' + (n === 1 ? 'последняя минута чистая' : 'чистые минуты в конце: ' + n);
  }

  // ---------- Тик 250 мс: часы, тайм-аут, удаления ----------
  // Только показ: в базу отсюда ничего не пишем.
  function tick() {
    if (!doc) return;
    var t = now(), v = F.view(doc, t), P = F.periodMs(doc), to = doc.timeout, left = F.toLeft(doc, t);
    renderPast(v.live);
    $('#tb-main').textContent = v.main || '—';
    $('#cl-main').textContent = v.main || '—';
    $('#tb-period').textContent = left ? 'Тайм-аут ' + B.fmtLeft(left) : v.clean ? 'Чистое время' : F.periodLabel(doc.period);
    $('#cl-state').textContent = !P ? 'Часы не идут в этом периоде' : v.ended ? 'Тайм закончен' : v.live ? 'Идёт' : 'Пауза';
    $('#cl-mode').textContent = P ? modeText(v) : '';
    var clean = v.clean && !v.ended;
    $('.tb-clock').classList.toggle('clean', clean);
    $('.c-time').classList.toggle('clean', clean);
    if (clean && wasClean === false && v.live && navigator.vibrate) navigator.vibrate([200, 100, 200]);
    wasClean = clean;
    var play = $('#tb-play');
    play.textContent = v.live ? '⏸' : '▶';
    play.classList.toggle('run', v.live);
    play.classList.toggle('off', !P || v.ended);
    $('#to-row').hidden = !to;
    if (to) $('#to-t').textContent = 'Тайм-аут ' + (doc[to.team].short || doc[to.team].name) + ': ' + (left ? B.fmtLeft(left) : 'закончился');

    var nPens = 0;
    // удаления: список перестраиваем только при смене состава, иначе меняем текст
    TEAMS.forEach(function (tm) {
      var list = $('.pen-card[data-team="' + tm + '"] .pen-list');
      var pens = F.activePens(doc[tm], doc, t);
      nPens += pens.length;
      var key = pens.map(function (p) { return p.id; }).join();
      if (key !== penKeys[tm]) {
        penKeys[tm] = key;
        list.innerHTML = pens.length ? pens.map(function (p) {
          return '<li><b>' + (p.no ? '№' + esc(p.no) : 'Игрок') + '</b><span></span>' +
            '<button class="btn" data-act="unpen" data-team="' + tm + '" data-id="' + esc(p.id) + '">Снять</button></li>';
        }).join('') : '<li class="empty">Нет активных удалений</li>';
      }
      pens.forEach(function (p, i) { $('span', list.children[i]).textContent = B.fmtLeft(p.left); });
    });
    var bd = $('#pens-bdg');
    bd.hidden = !nPens; bd.textContent = nPens;
  }
  setInterval(tick, 250);

  // ---------- Часы ----------
  function startPause() {
    if (!doc) return;
    vib();
    var c = doc.clock, t = now(), v = F.view(doc, t);
    if (v.live) return upd({ 'clock.running': false, 'clock.base': Math.round(B.elapsed(c, t)), 'clock.at': null, 'clock.sync': TS() });
    if (!F.periodMs(doc)) return toast('В периоде «' + F.periodLabel(doc.period) + '» часы не идут');
    if (v.ended) return toast('Тайм закончен');
    upd({ 'clock.running': true, 'clock.at': TS(), 'clock.sync': TS(), timeout: null });
  }

  // Записать новое прошедшее время тайма: на ходу — перезапуск от serverTimestamp, иначе (и после конца тайма) часы стоят
  function setElapsed(el) {
    var P = F.periodMs(doc), live = F.view(doc, now()).live;
    if (!P) return toast('В этом периоде часы не идут');
    upd({ 'clock.base': Math.round(Math.max(0, Math.min(el, P))), 'clock.running': live, 'clock.at': live ? TS() : null, 'clock.sync': TS() });
  }

  // ±: меняем ПОКАЗЫВАЕМОЕ время; при обратном отсчёте прошедшее меняется в другую сторону.
  function adjust(delta) {
    var el = Math.min(B.elapsed(doc.clock, now()), F.periodMs(doc));
    setElapsed(el + (doc.cfg.dir === 'down' ? -delta : delta));
  }

  $('#set-time').onsubmit = function (e) {
    e.preventDefault();
    // «14:50», «14.50», «14,50», «1450» (цифровая клавиатура без двоеточия: две последние цифры — секунды), «14» = 14:00
    var raw = $('#time-in').value.trim();
    if (/^\d{3,5}$/.test(raw)) raw = raw.slice(0, -2) + ':' + raw.slice(-2);
    var m = raw.match(/^(\d{1,3})(?:[:.,\s](\d{1,2}))?$/);
    if (!m || (m[2] && +m[2] > 59)) return toast('Формат времени: мм:сс', true);
    var shown = (+m[1] * 60 + (+m[2] || 0)) * 1000, P = F.periodMs(doc);
    // вводится показываемое время: при прямом отсчёте оно сквозное (2 тайм 20:00→40:00)
    setElapsed(doc.cfg.dir === 'down' ? P - shown : shown - (doc.period === 'h2' ? P : 0));
    $('#time-in').value = '';
    $('#time-in').blur();
  };

  // ---------- Период ----------
  // Вперёд: снимок состояния до перехода в clock.undo (один уровень отмены).
  var lastAdv = 0;
  function advance(target) {
    var c = doc.clock, t = now();
    if (target === doc.period) return;
    if (Date.now() - lastAdv < 800) return;   // двойной клик не проскакивает период
    lastAdv = Date.now();
    var d = { period: target, timeout: null, 'clock.carry': Math.round(F.matchMs(doc, t)), 'clock.base': 0, 'clock.running': false,
      'clock.at': null, 'clock.sync': TS(), 'clock.undo': { period: doc.period, carry: c.carry || 0,
        base: Math.round(Math.min(B.elapsed(c, t), F.periodMs(doc))), fouls: [doc.home.fouls || 0, doc.away.fouls || 0] } };
    if (target === 'h2') d['home.fouls'] = d['away.fouls'] = 0;
    upd(d);
  }
  // Прямые переходы; доп. времени нет: из 2 тайма — в серию или в конец.
  var JUMPS = { h1: ['end'], brk: ['end'], h2: ['so', 'end'], so: ['end'], end: [] };
  var JUMP_LABEL = { so: 'Серия пенальти', end: 'Конец матча' };
  var jumpsKey = null;
  function renderJumps(p) {
    if (jumpsKey === p) return; // не перестраиваем, чтобы не сбить «Нажмите ещё раз…»
    jumpsKey = p;
    $('#p-jumps').innerHTML = (JUMPS[p] || []).map(function (t) {
      return '<button class="btn ghost" data-act="jump" data-v="' + t + '">' + JUMP_LABEL[t] + '</button>';
    }).join('');
  }
  // время тайма вышло или период без времени — сразу, иначе повторным нажатием
  function jump(btn, target) {
    if (F.periodMs(doc) && !F.view(doc, now()).ended) return twice(btn, function () { advance(target); });
    advance(target);
  }

  // Назад: есть clock.undo — восстановить ровно его; нет — в предыдущий период на его конец.
  function back(btn) {
    if (!doc.clock.undo && F.prevPeriod(doc.period) === doc.period) return;
    twice(btn, function () {
      var u = doc.clock.undo;
      var d = { timeout: null, 'clock.running': false, 'clock.at': null, 'clock.undo': null, 'clock.sync': TS() };
      if (u) {
        d.period = u.period; d['clock.carry'] = u.carry; d['clock.base'] = u.base;
        // при возврате из перерыва в 1 тайм фолы остаются текущими
        if (doc.period === 'h2') { d['home.fouls'] = u.fouls[0]; d['away.fouls'] = u.fouls[1]; }
      } else {
        d.period = F.prevPeriod(doc.period);
        d['clock.base'] = F.periodMs(Object.assign({}, doc, { period: d.period }));
        d['clock.carry'] = Math.max(0, (doc.clock.carry || 0) - d['clock.base']);
      }
      upd(d);
    });
  }

  // ---------- Голы ----------
  function goal(tm) {
    if (!doc) return;
    vib();
    var op = OTHER[tm], t = now();
    // increment — каждое нажатие засчитывается, даже если снапшот ещё не пришёл
    var g = { [tm + '.score']: FV.increment(1), 'goal.team': tm, 'goal.n': FV.increment(1),
      'goal.at': F.matchMs(doc, t), 'goal.ts': TS(), 'goal.ret': null };
    toast('ГОЛ: ' + (doc[tm].short || doc[tm].name));
    // пока есть незавершённая транзакция (например, только что добавили удаление), doc может отставать
    if (!txPending && !F.activePens(doc[op], doc, t).length) return upd(g);
    // у пропустившей есть удаление — гол в большинстве снимает его
    var rel;
    tx(function (d) {
      rel = F.goalRelease(d[op], d[tm], d, t);
      if (!rel) return g;
      var pen = d[op].pens.filter(function (p) { return p.id === rel.id; })[0];
      return Object.assign({}, g, { 'goal.ret': { team: op, pen: pen },
        [op + '.pens']: d[op].pens.filter(function (p) { return p.id !== rel.id; }) });
    }).then(function (ok) {
      if (ok && rel) toast('Гол в большинстве: удаление снято' + (rel.no ? ' (№' + rel.no + ')' : ''));
    });
  }
  function ungoal(tm) {
    if (!doc || (!txPending && !(doc[tm].score > 0))) return;
    // отмена последнего гола гасит goal.team и возвращает снятое им удаление
    tx(function (d) {
      if (!(d[tm].score > 0)) return null;
      var u = { [tm + '.score']: d[tm].score - 1 }, g = d.goal || {};
      if (g.team === tm) {
        u['goal.team'] = u['goal.ret'] = null;
        if (g.ret) u[g.ret.team + '.pens'] = (d[g.ret.team].pens || []).concat(g.ret.pen);
      }
      return u;
    });
  }
  function replay() {
    if (!doc) return;
    if (!doc.goal.team) return toast('Нет гола для повтора');
    upd({ 'goal.n': FV.increment(1), 'goal.ts': TS() });
  }

  // ---------- Фолы ----------
  function foul(tm) {
    if (!doc.cfg.foul_limit) return;
    vib();
    upd({ [tm + '.fouls']: FV.increment(1) });
    toast('Фол: ' + (doc[tm].short || doc[tm].name) + ((doc[tm].fouls || 0) >= doc.cfg.foul_limit ? ' — удар с 10 метров' : ''));
  }
  function unfoul(tm) {
    if (!doc.cfg.foul_limit || (!txPending && !(doc[tm].fouls > 0))) return;
    tx(function (d) { return d[tm].fouls > 0 ? { [tm + '.fouls']: d[tm].fouls - 1 } : null; });
  }

  // ---------- Тайм-аут ----------
  function timeout(tm) {
    var t = now(), v = F.view(doc, t);
    if (!F.periodMs(doc)) return toast('Тайм-аут берут во время тайма');
    if (v.ended) return toast('Тайм закончен');
    if (F.toLeft(doc, t)) return toast('Тайм-аут уже идёт');
    var take = function () {
      var t = now(), d = { timeout: { team: tm, at: TS() }, [tm + '.tos']: (doc[tm].tos || []).concat(doc.period), 'clock.sync': TS() };
      if (F.view(doc, t).live) Object.assign(d, { 'clock.running': false, 'clock.base': Math.round(B.elapsed(doc.clock, t)), 'clock.at': null });
      vib();
      upd(d);
    };
    if (!F.toUsed(doc[tm], doc)) return take();
    var btn = $('[data-act="to"][data-team="' + tm + '"]');
    if (!btn.dataset.armed) toast('Лимит тайм-аутов исчерпан. Нажмите ещё раз, чтобы дать');
    twice(btn, take);
  }
  // Отмена: тайм-аут не засчитан, часы остаются на паузе
  function timeoutCancel() {
    var to = doc.timeout;
    if (to) upd({ timeout: null, [to.team + '.tos']: doc[to.team].tos.slice(0, -1) });
  }

  // ---------- Удаления ----------
  // Записанные удаления без истёкших и без снятого (id)
  function pensLeft(d, tm, t, id) {
    var on = F.activePens(d[tm], d, t).map(function (p) { return p.id; });
    return (d[tm].pens || []).filter(function (p) { return p.id !== id && on.indexOf(p.id) >= 0; });
  }
  var lastPen = { home: 0, away: 0 };
  function penAdd(tm, btn) {
    if (Date.now() - lastPen[tm] < 800) return;   // двойное касание не пишет два удаления
    lastPen[tm] = Date.now();
    var inp = $('.pen-no', btn.closest('.pen-card')), t = now();
    // id с случайным хвостом: два удаления в одну миллисекунду не совпадут
    var pen = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), no: inp.value.trim(), start: F.matchMs(doc, t) };
    tx(function (d) { return { [tm + '.pens']: pensLeft(d, tm, t).concat(pen) }; });
    inp.value = '';
    inp.blur();
  }
  function penRemove(tm, id) {
    var t = now();
    tx(function (d) { return { [tm + '.pens']: pensLeft(d, tm, t, id) }; });
  }

  // ---------- Серия пенальти ----------
  function kick(tm, v) {
    lastKick = tm;
    tx(function (d) { return { [tm + '.so']: (d[tm].so || []).concat(v) }; });
  }
  // Последний удар: у кого ударов больше — тот бил последним; при равенстве —
  // тот, кто бил последним с этого пульта (lastKick), иначе гости (считаем, что хозяева бьют первыми).
  function kickUndo() {
    if (!txPending && !(doc.home.so || []).length && !(doc.away.so || []).length) return;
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

  // ---------- Настройки ----------
  function byName(a, b) { return a.name.localeCompare(b.name, 'ru', { sensitivity: 'base' }); }
  var TEAM_LIST = [];
  var mq = window.matchMedia('(min-width: 900px)');
  TEAMS.forEach(function (tm) {
    ['in-', 'ng-'].forEach(function (p) { fillLogos($('#' + p + tm + '-l'), pickTeam.bind(null, p + tm)); });
  });
  // справочник из Firestore (teams_futsal/{id}); недоступен или пуст — ручной ввод
  try {
    firebase.firestore().collection('teams_futsal').get().then(function (qs) {
      var l = [];
      qs.forEach(function (x) { var t = x.data(); l.push({ id: x.id, name: t.name || x.id, city: t.city || '', short: t.short || '', color: t.color || '',
        src: typeof t.logo === 'string' && t.logo.indexOf('data:image/') === 0 ? t.logo : '' }); });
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
  // выбор команды справочника заполняет поля (оставляя их редактируемыми)
  function pickTeam(p, d, id) {
    var t = TEAM_LIST.filter(function (x) { return x.id === id; })[0];
    if (!t) return;
    var nm = $('#' + p), s = $('#' + p + '-s'), c = $('#' + p + '-c'), sh = t.short || shortOf(t.name);
    setF(nm, t.name); nm.dataset.prev = t.name;
    setF($('#' + p + '-city'), t.city || '');
    if (s) setF(s, sh); else { d.dataset.short = sh; d.dataset.shortFor = t.name; }
    if (t.color) setF(c, t.color);
  }
  // Выбор команды: <details> + radio; .value (id команды) работает как у <select>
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
    // логотип, а без него — метка цвета команды
    function pic(l) {
      var i = document.createElement(l.src ? 'img' : 'i');
      if (l.src) { i.alt = ''; i.src = l.src; }
      else { i.className = 'clr'; if (l.color) i.style.background = l.color; else i.style.visibility = 'hidden'; }
      return i;
    }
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
      if (!l) { l = { id: id, name: 'Нет в справочнике' }; items.push(l); row(l); }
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
      d[tm + '.short'] = ($('#in-' + tm + '-s').value.trim() || shortOf(name)).toUpperCase().slice(0, 6);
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
    var d = F.defaults({ homeName: doc.home.name, awayName: doc.away.name, homeColor: doc.home.color, awayColor: doc.away.color });
    d.home.short = doc.home.short || d.home.short;
    d.away.short = doc.away.short || d.away.short;
    ['home', 'away'].forEach(function (t) { d[t].city = doc[t].city || ''; d[t].logo = doc[t].logo || ''; });
    d.cfg = Object.assign(d.cfg, doc.cfg);          // оформление и регламент оставляем
    d.title_custom = doc.title_custom || d.title_custom;
    d.clock.sync = TS();
    lastKick = null;
    setDoc(d).then(function (ok) { if (ok) toast('Матч сброшен'); });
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
  $('#fmt-form').onsubmit = function (e) {
    e.preventDefault();
    var f = readFmt('');
    if (!f) return;
    clean('#half, #clean-min');
    $$('#fmt-form input').forEach(function (i) { i.blur(); });
    var d = { 'cfg.half': f.half, 'cfg.clean_min': f.clean_min };
    // тайм уже закончился: фиксируем конец, иначе более длинный тайм пошёл бы сам
    if (doc.clock.running && F.view(doc, now()).ended)
      Object.assign(d, { 'clock.running': false, 'clock.base': F.periodMs(doc), 'clock.at': null });
    upd(d, 'Сохранено');
  };

  // ---------- Клики (делегирование) ----------
  document.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.closest('.tabs')) return setTab(b.dataset.tab);
    if (!doc) return;
    var seg = b.closest('.seg[data-cfg]');
    if (seg) {
      var v = 'num' in seg.dataset ? +b.dataset.v : b.dataset.v, s = { ['cfg.' + seg.dataset.cfg]: v };
      if (seg.dataset.cfg === 'theme') s['cfg.splash_bg'] = v === 'winter' ? 'winter' : 'pitch';
      return upd(s);
    }
    var tm = b.dataset.team;
    switch (b.dataset.act) {
      case 'goal': return goal(tm);
      case 'ungoal': return ungoal(tm);
      case 'replay': return replay();
      case 'adj': return adjust(+b.dataset.d);
      case 'foul': return foul(tm);
      case 'unfoul': return unfoul(tm);
      case 'to': return timeout(tm);
      case 'to-cancel': return timeoutCancel();
      case 'prev': return back(b);
      case 'next': return jump(b, F.nextPeriod(doc.period));
      case 'jump': return jump(b, b.dataset.v);
      case 'pen': return penAdd(tm, b);
      case 'unpen': return penRemove(tm, b.dataset.id);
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
        delete $('#ng-tour').dataset.init; // дата, турнир и формат заново: вкладка могла быть открыта давно
        ngOpen = true; showNew(null, false);
        TEAMS.forEach(function (t) {
          var tm = doc[t], n = t === 'home' ? '#ng-home' : '#ng-away';
          $(n).value = tm.name || ''; $(n + '-c').value = tm.color || '#888888';
          var ls = $('#ng-' + t + '-l');
          $('#ng-' + t + '-city').value = tm.city || ''; ls.value = tm.logo || '';
          ls.dataset.short = tm.short || ''; ls.dataset.shortFor = tm.name || '';
        });
      });
      case 'copy': return copyLink();
      case 'keep':
        pastSeen = pastKey();
        try { localStorage.setItem('futsal_past', pastSeen); } catch (e) { /* нет storage */ }
        $('#past').hidden = true; return;
    }
  });
  $('#tb-play').onclick = startPause;

  function setTab(name) {
    document.body.dataset.tab = name;
    $$('.tabs button').forEach(function (b) { b.classList.toggle('on', b.dataset.tab === name); });
    try { localStorage.setItem('futsal_tab', name); } catch (e) { /* приватный режим */ }
  }
  try { if (localStorage.getItem('futsal_tab')) setTab(localStorage.getItem('futsal_tab')); } catch (e) { /* нет storage */ }

  // ---------- Горячие клавиши (десктоп) ----------
  document.addEventListener('keydown', function (e) {
    if (!doc || ngOpen || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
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
    if (k === 'KeyW') return e.shiftKey ? unfoul('home') : foul('home');
    if (k === 'KeyO') return e.shiftKey ? unfoul('away') : foul('away');
    if (e.shiftKey) return;
    if (k === 'KeyE') return timeout('home');
    if (k === 'KeyI') return timeout('away');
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
