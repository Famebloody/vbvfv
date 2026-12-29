(function () {
  var $ = function (id) { return document.getElementById(id); };
  var cfg = window.SPORTS && SPORTS[new URLSearchParams(location.search).get('sport')];
  if (!cfg || !cfg.teams) {
    $('msg').textContent = 'Неизвестный вид спорта или у него нет справочника'; $('msg').hidden = false;
    $('auth-out').hidden = true;
    Array.prototype.forEach.call(document.querySelectorAll('section.card:not(:first-child)'), function (e) { e.hidden = true; });
    return;
  }
  $('sport').textContent = cfg.name; document.title = 'Справочник команд — ' + cfg.name;
  var teams = db.collection(cfg.teams), user = null, editId = null, logo = '', existing = {};
  var MAXB = 300 * 1024;
  // Без стадиона: прячем поле и подсказку под ним
  if (cfg.noArena) $('f-arena').hidden = $('f-arena').nextElementSibling.hidden = true;

  function msg(t) { $('msg').textContent = t || ''; $('msg').hidden = !t; }
  function fail(e) {
    msg(e && e.code === 'permission-denied' ? 'Нет прав — проверьте UID в правилах Firestore (и что правила опубликованы).' : 'Ошибка: ' + (e && e.message || e));
  }
  function shortOf(n) { return (n || '').replace(/\s+/g, '').slice(0, 3).toUpperCase(); }
  function okImg(s) { return typeof s === 'string' && s.indexOf('data:image/') === 0; }

  // Основной цвет логотипа (копия из ctl.js)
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

  function readURL(blob) {
    return new Promise(function (res, rej) {
      var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(new Error('чтение файла')); };
      r.readAsDataURL(blob);
    });
  }
  // blob → data URL: SVG как есть (≤300 КБ), растр ≤256 px PNG (иначе webp 0.9)
  function processLogo(blob) {
    if (blob.type === 'image/svg+xml' || /\.svg$/i.test(blob.name || '')) {
      if (blob.size > MAXB) return Promise.reject(new Error('SVG больше 300 КБ'));
      return blob.type === 'image/svg+xml' ? readURL(blob) : readURL(new Blob([blob], { type: 'image/svg+xml' }));
    }
    return readURL(blob).then(function (u) {
      return new Promise(function (res, rej) {
        var im = new Image();
        im.onload = function () {
          var k = Math.min(1, 256 / Math.max(im.naturalWidth, im.naturalHeight));
          var c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(im.naturalWidth * k)); c.height = Math.max(1, Math.round(im.naturalHeight * k));
          c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
          var cx = c.getContext('2d'), w = c.width - 1, h = c.height - 1;
          $('f-warn').hidden = [[0, 0], [w, 0], [0, h], [w, h]].filter(function (q) { return cx.getImageData(q[0], q[1], 1, 1).data[3] > 200; }).length < 3;
          var d = c.toDataURL('image/png');
          if (d.length > MAXB) d = c.toDataURL('image/webp', 0.9);
          if (d.indexOf('data:image/') !== 0 || d.length > MAXB) return rej(new Error('логотип слишком большой (>300 КБ)'));
          res(d);
        };
        im.onerror = function () { rej(new Error('не удалось прочитать изображение')); };
        im.src = u;
      });
    });
  }

  function setLogo(d) {
    logo = d || '';
    var p = $('f-prev');
    if (okImg(logo)) { p.src = logo; p.hidden = false; } else { p.removeAttribute('src'); p.hidden = true; }
    $('f-nologo').hidden = !logo;
  }

  function openForm(id, t) {
    editId = id; t = t || {};
    $('f-title').textContent = id ? 'Изменить команду' : 'Добавить команду';
    $('f-name').value = t.name || ''; $('f-city').value = t.city || ''; $('f-arena').value = t.arena || '';
    $('f-short').value = t.short || ''; $('f-short').dataset.dirty = t.short ? '1' : '';
    $('f-color').value = /^#[0-9a-f]{6}$/i.test(t.color || '') ? t.color : '#c8102e';
    $('f-file').value = ''; setLogo(t.logo); $('f-warn').hidden = true;
    $('form-card').hidden = false; $('f-name').focus();
  }
  function closeForm() { $('form-card').hidden = true; editId = null; }

  function render(snap) {
    var ul = $('list'); ul.textContent = ''; existing = {};
    var docs = []; snap.forEach(function (x) { docs.push(x); });
    docs.sort(function (a, b) { return (a.data().name || '').localeCompare(b.data().name || '', 'ru', { sensitivity: 'base' }); });
    docs.forEach(function (doc) {
      var t = doc.data(); existing[doc.id] = t;
      var li = document.createElement('li');
      if (okImg(t.logo)) { var im = document.createElement('img'); im.alt = ''; im.src = t.logo; li.appendChild(im); }
      else { var nl = document.createElement('span'); nl.className = 'nologo'; li.appendChild(nl); }
      var dot = document.createElement('i'); dot.className = 'dot';
      dot.style.background = /^#[0-9a-f]{3,8}$/i.test(t.color || '') ? t.color : '#888'; li.appendChild(dot);
      var d = document.createElement('div'); d.className = 't';
      var b = document.createElement('b'); b.textContent = (t.name || '') + (t.short ? ' · ' + t.short : '');
      var s = document.createElement('small'); s.textContent = [t.city, t.arena].filter(Boolean).join(' · ');
      d.appendChild(b); d.appendChild(s); li.appendChild(d);
      if (user) {
        var e = document.createElement('button'); e.className = 'btn'; e.textContent = 'Изменить';
        e.onclick = function () { openForm(doc.id, t); };
        var x = document.createElement('button'); x.className = 'btn danger'; x.textContent = 'Удалить';
        x.onclick = function () {
          if (!confirm('Удалить «' + t.name + '»? В уже созданных матчах вместо логотипа будет цветная метка.')) return;
          teams.doc(doc.id).delete().catch(fail);
        };
        li.appendChild(e); li.appendChild(x);
      }
      ul.appendChild(li);
    });
    if (!ul.children.length) { var m = document.createElement('li'); m.textContent = 'Пока пусто'; ul.appendChild(m); }
  }
  var lastSnap = null;
  teams.onSnapshot(function (s) { lastSnap = s; msg(''); render(s); }, fail);

  firebase.auth().onAuthStateChanged(function (u) {
    user = u;
    $('auth-out').hidden = !!u; $('auth-in').hidden = !u; $('add').hidden = !u;
    if (u) { $('u-mail').textContent = u.email || ''; $('u-uid').textContent = u.uid; } else closeForm();
    if (lastSnap) render(lastSnap);
  });
  $('login').onclick = function () {
    firebase.auth().signInWithPopup(new firebase.auth.GoogleAuthProvider()).catch(fail);
  };
  $('logout').onclick = function () { firebase.auth().signOut(); };
  $('copy-uid').onclick = function () {
    var t = $('u-uid').textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(function () { msg('UID скопирован'); }, function () { msg('UID: ' + t); });
    else msg('UID: ' + t);
  };
  $('add').onclick = function () { openForm(null); };
  $('f-cancel').onclick = closeForm;
  $('f-nologo').onclick = function () { setLogo(''); $('f-warn').hidden = true; $('f-file').value = ''; };
  $('f-name').oninput = function () { if (!$('f-short').dataset.dirty) $('f-short').value = shortOf($('f-name').value); };
  $('f-short').oninput = function () { $('f-short').dataset.dirty = '1'; };
  function useBlob(f) {
    $('f-warn').hidden = true;
    return processLogo(f).then(function (d) {
      setLogo(d); msg('');
      logoColor(d, function (c) { if (c) $('f-color').value = c; });
    }).catch(fail);
  }
  $('f-file').onchange = function () { if (this.files[0]) useBlob(this.files[0]); };
  function loadURL(u) {
    u = (u || '').trim(); if (!/^https?:\/\/\S+$/i.test(u)) return msg('Введите ссылку http(s)://…');
    var bad = 'Сайт не отдаёт картинку напрямую. Откройте её, нажмите правой кнопкой → «Копировать картинку» и вставьте сюда Ctrl+V.';
    msg('Загрузка…');
    fetch(u).then(function (r) { if (!r.ok) throw 0; return r.blob(); }).then(function (b) {
      var t = b.type || (/\.svg(\?|#|$)/i.test(u) ? 'image/svg+xml' : '');
      if (!/^image\//.test(t)) throw 0;
      return useBlob(t === b.type ? b : new Blob([b], { type: t }));
    }, function () { throw 0; }).catch(function (e) { e === 0 ? msg(bad) : fail(e); });
  }
  $('f-urlgo').onclick = function () { loadURL($('f-url').value); };
  document.addEventListener('paste', function (ev) {
    if ($('form-card').hidden || !ev.clipboardData) return;
    var its = ev.clipboardData.items || [], i, f;
    for (i = 0; i < its.length; i++) if (/^image\//.test(its[i].type) && (f = its[i].getAsFile())) { ev.preventDefault(); return useBlob(f); }
    var t = (ev.clipboardData.getData('text') || '').trim(), a = document.activeElement;
    if (/^https?:\/\/\S+$/i.test(t) && !(a && a.matches('input:not([type=file]):not([type=color]),textarea'))) { ev.preventDefault(); $('f-url').value = t; loadURL(t); }
  });
  $('f').onsubmit = function (ev) {
    ev.preventDefault();
    var name = $('f-name').value.trim(); if (!name) return;
    var data = { name: name, city: $('f-city').value.trim(), arena: $('f-arena').value.trim(), short: ($('f-short').value.trim() || shortOf(name)).toUpperCase(), color: $('f-color').value, logo: logo };
    if (cfg.noArena) delete data.arena;
    var p = editId ? teams.doc(editId).set(data) : teams.add(data);
    p.then(closeForm).catch(fail);
  };

})();
