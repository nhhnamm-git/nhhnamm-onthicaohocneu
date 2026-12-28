/* ============================================================================
   flashcard.js — "Flashcard" cho Website Ôn thi Cao học NEU
   ----------------------------------------------------------------------------
   CÁCH DÙNG: thêm 1 dòng cuối <body> của index.html (sau tailieu.js):
       <script src="srs.js"></script>        <!-- BẮT BUỘC, đặt TRƯỚC flashcard.js -->
       <script src="flashcard.js"></script>
   Không sửa file nào khác. Module tự chèn nút Sidebar "Flashcard" + view mới,
   tự "wrap" UIManager.navigate và CloudSync.teardown (cùng kỹ thuật tailieu.js).

   DỮ LIỆU (riêng từng tài khoản):
     users/{uid}/flashDecks/{deckId}            { name, subject, topic, total, mastered, srsv, createdAt, updatedAt }
     users/{uid}/flashDecks/{deckId}/cards/{id} { q, a, ca, lv, rv, lt, ef, iv, rp, lps, due }
       SM-2:  ef hệ số dễ nhớ (≥1.3) · iv khoảng cách ôn (ngày) · rp số lần nhớ liên tiếp
              lps số lần quên · due ngày đến hạn (chỉ số ngày địa phương)
              due ≤ 0  = THẺ MỚI (giá trị = ca − 1e13 để query được theo thứ tự tạo mà không cần index)
       lv (chỉ để hiển thị): 0 mới · 1 đang quên · 2 đang học · 3 đã thuộc chắc (iv ≥ 21 ngày)
     Thẻ cũ (chưa có SM-2) được tự chuyển đổi 1 lần theo lv cũ: bộ thẻ có cờ srsv = 1 sau khi chuyển.

   HÀNG ĐỢI CHUNG: file này đăng ký provider "flash" với srs.js → thẻ đến hạn hôm nay
   nằm chung hàng đợi với câu sai (mục "Ôn câu sai"). Nút Học/Ôn đến hạn ở đây dùng
   cùng lịch SM-2; "Ôn tự do" chỉ luyện thêm, không đổi lịch.

   ‼️ CẦN THÊM FIRESTORE RULES (trong khối match /databases/.../documents):
     match /users/{uid}/flashDecks/{deckId} {
       allow read, write: if isAllowed() && request.auth.uid == uid;
       match /cards/{cardId} {
         allow read, write: if isAllowed() && request.auth.uid == uid;
       }
     }
   ========================================================================== */
(function () {
  'use strict';
  if (window.Flashcard) return;
  if (!window.SRS) { console.error('[Flashcard] Thiếu srs.js — hãy thêm <script src="srs.js"> TRƯỚC flashcard.js.'); return; }
  var SRS = window.SRS;

  /* ---------- tiện ích ---------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var norm = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd'); };
  var debounce = function (fn, w) { var t; return function () { var a = arguments; clearTimeout(t); t = setTimeout(function () { fn.apply(null, a); }, w); }; };
  var uniq = function (a) { var o = {}; a.forEach(function (x) { if (x) o[x] = 1; }); return Object.keys(o).sort(function (x, y) { return x.localeCompare(y, 'vi'); }); };
  var shuffle = function (a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; };

  // Biến const của index.html không nằm trên window → đọc bằng typeof.
  var Env = {
    db: function () { try { if (typeof fbDb !== 'undefined' && fbDb) return fbDb; } catch (e) { } return window.fbDb || null; },
    auth: function () { try { if (typeof fbAuth !== 'undefined' && fbAuth) return fbAuth; } catch (e) { } return window.fbAuth || null; },
    ui: function () { try { if (typeof UIManager !== 'undefined' && UIManager) return UIManager; } catch (e) { } return window.UIManager || null; },
    user: function () { var a = this.auth(); return (a && a.currentUser) || null; }
  };
  var FV = function () { return firebase.firestore.FieldValue; };
  function toast(type, t, m) { var u = Env.ui(); if (u && u.toast) u.toast(type, t, m || ''); }
  function confirmBox(t, m, ok) { var u = Env.ui(); if (u && u.confirm) u.confirm(t, m, ok); else if (confirm(t + '\n' + m)) ok(); }

  var LV = { 0: ['Mới', '#8fa9c4'], 1: ['Chưa thuộc', 'var(--danger,#ef4444)'], 2: ['Hơi nhớ', 'var(--warning,#f59e0b)'], 3: ['Đã thuộc', 'var(--success,#16c784)'] };

  /* ---------- SM-2 trên thẻ ---------- */
  var newDue = function (ca) { return (ca || Date.now()) - 1e13; };           // due ≤ 0 → thẻ mới, giữ thứ tự tạo
  function blank(q, a, ca) { return { q: q, a: a, lv: 0, rv: 0, lt: 0, ca: ca, ef: 2.5, iv: 0, rp: 0, lps: 0, due: newDue(ca) }; }
  // Thẻ cũ chưa có SM-2 → suy ra lịch từ mức nhớ lv cũ (không làm mất tiến độ đã học)
  function legacyPatch(x, t) {
    var lv = x.lv || 0, base = x.lt ? SRS.dayOf(x.lt) : t, p = { ef: 2.5, lps: 0 };
    if (!lv) { p.iv = 0; p.rp = 0; p.due = newDue(x.ca); }
    else if (lv === 1) { p.iv = 1; p.rp = 0; p.due = t; }
    else if (lv === 2) { p.iv = 3; p.rp = 1; p.due = Math.max(t, base + 3); }
    else { p.iv = 7; p.rp = 2; p.due = Math.max(t, base + 7); }
    return p;
  }
  // Trạng thái SM-2 hiệu lực của 1 thẻ (kể cả thẻ cũ chưa chuyển đổi)
  function eff(c) {
    var x = c.due === undefined ? Object.assign({}, c, legacyPatch(c, SRS.today())) : c;
    return { st: { ef: x.ef || 2.5, iv: x.iv || 0, rp: x.rp || 0 }, due: x.due, isNew: x.due <= 0, lps: x.lps || 0 };
  }
  function lvOf(c) { var e = eff(c); return SRS.levelOf(e.st, e.isNew); }

  /* ---------- state ---------- */
  var S = {
    started: false, uid: null, decks: new Map(), cards: [], unsubs: [], unCards: null, decksP: null, resolveDecks: null,
    view: 'list', deckId: null, f: { q: '', subject: '', topic: '' }, cq: '', sess: null, shuffle: true, pending: null
  };
  var dRef = function () { return Env.db().collection('users').doc(S.uid).collection('flashDecks'); };
  var cRef = function (id) { return dRef().doc(id).collection('cards'); };
  function onErr(err) {
    console.error('[Flashcard]', err);
    if (S.resolveDecks) { S.resolveDecks(); S.resolveDecks = null; }
    var r = $('#fcRoot');
    if (err && err.code === 'permission-denied' && r && !$('#fcPerm')) r.insertAdjacentHTML('afterbegin', '<div id="fcPerm" class="fc-banner"><b><i class="fa-solid fa-triangle-exclamation"></i> Firestore từ chối quyền truy cập.</b> Hãy thêm Rules cho users/{uid}/flashDecks (xem đầu file flashcard.js) rồi tải lại trang.</div>');
  }

  function start() {
    if (S.started) return;
    var u = Env.user(); if (!u || !Env.db()) return;
    S.started = true; S.uid = u.uid;
    loadStats();
    S.decksP = new Promise(function (r) { S.resolveDecks = r; });
    S.unsubs.push(dRef().onSnapshot(function (s) {
      S.decks = new Map(s.docs.map(function (d) { return [d.id, Object.assign({ id: d.id }, d.data())]; }));
      if (S.resolveDecks) { S.resolveDecks(); S.resolveDecks = null; }
      schedule();
    }, onErr));
  }
  function stop() {
    flush(); TK.uid = null; TK.learned = null; TK.words = {}; TK.sec = 0; S.game = null;
    S.unsubs.forEach(function (f) { try { f(); } catch (e) { } }); S.unsubs = [];
    if (S.unCards) { S.unCards(); S.unCards = null; }
    S.started = false; S.decksP = null; S.resolveDecks = null; S.decks = new Map(); S.cards = []; S.view = 'list'; S.deckId = null; S.sess = null;
  }

  /* ========== THỜI GIAN HỌC + TỪ ĐÃ HỌC ========== */
  var TK = { sec: 0, words: {}, learned: null, last: Date.now(), uid: null };
  var isAdmin = function () { try { return !!AuthManager.isAdmin(); } catch (e) { return false; } };
  var dayKey = function (d) { d = d || new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
  var dur = function (s) { s = s || 0; var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ' giờ ' : '') + (h || m ? m + ' phút' : s + ' giây'); };
  function loadStats() {
    var uid = S.uid; TK.uid = uid; TK.learned = null;
    Env.db().collection('flashStats').doc(uid).get().then(function (s) {
      if (TK.uid === uid) TK.learned = Object.assign({}, (s.exists && s.data().learned) || {}, TK.words);
    }).catch(function (e) { console.warn('[Flashcard] flashStats', e); });
  }
  function mark(c) {
    var w = { q: String(c.q).slice(0, 80), m: lvOf(c) === 3 ? 1 : 0 };
    TK.words[c.id] = w; if (TK.learned) TK.learned[c.id] = w;
  }
  function flush() {
    var u = Env.user(), sec = TK.sec, words = TK.words;
    if (!u || u.uid !== TK.uid || (!sec && !Object.keys(words).length)) return;
    TK.sec = 0; TK.words = {};
    var who = { uid: u.uid, email: u.email || '', displayName: u.displayName || String(u.email || '').split('@')[0], photoURL: u.photoURL || '' };
    var days = {}; days[dayKey()] = FV().increment(sec);
    var st = Object.assign({ totalSec: FV().increment(sec), days: days, lastStudyAt: new Date().toISOString() }, who);
    if (Object.keys(words).length) st.learned = words;
    Env.db().collection('flashStats').doc(u.uid).set(st, { merge: true }).catch(function (e) {
      TK.sec += sec; TK.words = Object.assign(words, TK.words); console.warn('[Flashcard] lưu thời gian', e);
    });
    var lb = Object.assign({ flashTimeSec: FV().increment(sec) }, who);
    if (TK.learned) lb.flashWords = Object.keys(TK.learned).length;
    Env.db().collection('leaderboard').doc(u.uid).set(lb, { merge: true }).catch(function (e) { console.warn('[Flashcard] leaderboard', e); });
  }
  // Chỉ đếm khi đang học/chơi, tab đang mở và có thao tác trong 60 giây gần nhất
  ['pointerdown', 'keydown', 'pointermove', 'touchstart'].forEach(function (ev) { document.addEventListener(ev, function () { TK.last = Date.now(); }, { passive: true }); });
  setInterval(function () {
    var v = $('#view-flashcard');
    var busy = (S.view === 'study' && S.sess) || (S.view === 'game' && S.game && !S.game.over);
    if (S.started && busy && v && v.classList.contains('active') && !document.hidden && Date.now() - TK.last < 60000) { if (++TK.sec >= 20) flush(); }
    else if (TK.sec || Object.keys(TK.words).length) flush();
  }, 1000);
  document.addEventListener('visibilitychange', function () { if (document.hidden) flush(); });

  /* ========== TRÒ CHƠI TỪ VỰNG (không đổi lịch SM-2) ========== */
  var GAMES = [['quiz', 'fa-circle-question', 'Trắc nghiệm'], ['match', 'fa-puzzle-piece', 'Ghép cặp'], ['type', 'fa-keyboard', 'Gõ từ'], ['scramble', 'fa-shuffle', 'Xếp chữ']];
  var gameBtns = function (n) { return '<div class="fc-row" style="margin-top:10px"><b style="font-size:13px">Trò chơi:</b>' + GAMES.map(function (g) { return '<button class="btn btn-outline btn-sm" data-game="' + g[0] + '"' + (n ? '' : ' disabled') + '><i class="fa-solid ' + g[1] + '"></i> ' + g[2] + '</button>'; }).join('') + '</div>'; };
  function startGame(type) {
    var list = shuffle(S.cards);
    if (type === 'scramble') list = list.filter(function (c) { var n = c.q.trim().length; return n > 2 && n <= 30; });
    if (type === 'quiz' && uniq(list.map(function (c) { return c.a; })).length < 4) return toast('warn', 'Chưa đủ thẻ', 'Trắc nghiệm cần ít nhất 4 đáp án khác nhau');
    if (type === 'match' && list.length < 3) return toast('warn', 'Chưa đủ thẻ', 'Ghép cặp cần ít nhất 3 thẻ');
    if (!list.length) return toast('warn', 'Chưa có thẻ phù hợp', 'Xếp chữ cần từ dài 3–30 ký tự');
    list = list.slice(0, type === 'match' ? 6 : 10);
    var g = { type: type, list: list, i: 0, score: 0, wrong: 0, t0: Date.now(), over: false, lock: false, sel: null, gone: {} };
    if (type === 'match') g.tiles = shuffle(list.reduce(function (a, c) { return a.concat([{ id: c.id, k: 'q', t: c.q }, { id: c.id, k: 'a', t: c.a }]); }, []));
    S.game = g; S.view = 'game'; TK.last = Date.now(); renderGame();
  }
  function renderGame() {
    var g = S.game, c = g.list[g.i], body = '', title = GAMES.filter(function (x) { return x[0] === g.type; })[0][2];
    if (g.over) {
      body = '<div style="text-align:center"><h3>' + (g.type === 'match' ? 'Ghép xong trong ' + dur(Math.round((g.end - g.t0) / 1000)) + ', sai ' + g.wrong + ' lần' : 'Bạn đúng ' + g.score + '/' + g.list.length + ' câu') + '</h3><button class="btn btn-primary" data-game="' + g.type + '">Chơi lại</button></div>';
    } else if (g.type === 'match') {
      body = '<div class="fc-tiles">' + g.tiles.map(function (x, i) { return '<button class="fc-tile' + (g.sel === i ? ' on' : '') + '" data-g="pick" data-i="' + i + '"' + (g.gone[x.id] ? ' style="visibility:hidden"' : '') + '>' + esc(x.t) + '</button>'; }).join('') + '</div>';
    } else if (g.type === 'quiz') {
      var others = shuffle(uniq(S.cards.map(function (x) { return x.a; })).filter(function (a) { return a !== c.a; })).slice(0, 3);
      g.opts = shuffle(others.concat([c.a]));
      body = '<h3 class="fc-gq">' + esc(c.q) + '</h3><div class="fc-tiles one">' + g.opts.map(function (a, i) { return '<button class="fc-tile" data-g="opt" data-i="' + i + '">' + esc(a) + '</button>'; }).join('') + '</div>';
    } else {
      var mix = g.type === 'scramble' ? '<div class="fc-gq" style="letter-spacing:3px">' + esc(shuffle(Array.from(c.q.trim())).join(' ')) + '</div>' : '';
      body = '<p class="fc-gq">' + esc(c.a) + '</p>' + mix + '<input id="fcGIn" class="fc-gin" placeholder="Gõ từ rồi nhấn Enter" autocomplete="off" autocapitalize="off"><div class="fc-row" style="justify-content:center;margin-top:10px"><button class="btn btn-primary" data-g="check">Kiểm tra</button></div><div id="fcGMsg" class="fc-gq"></div>';
    }
    $('#fcRoot').innerHTML = '<div class="card fc-study" style="padding:18px"><div class="fc-row" style="justify-content:space-between"><button class="btn btn-outline btn-sm" data-act="exit">Thoát</button><b>' + title + '</b><span>' + (g.type === 'match' ? Object.keys(g.gone).length : Math.min(g.i + 1, g.list.length)) + '/' + g.list.length + '</span></div>' + body + '</div>';
    var inp = $('#fcGIn'); if (inp) { inp.focus(); inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); play('check'); } }; }
  }
  function nextQ(g, ms) {
    setTimeout(function () {
      if (S.game !== g || S.view !== 'game') return;
      g.lock = false; g.i++; if (g.i >= g.list.length) { g.over = true; flush(); } renderGame();
    }, ms);
  }
  function play(kind, el) {
    var g = S.game; if (!g || g.over || g.lock) return;
    var c = g.list[g.i];
    if (kind === 'opt') {
      g.lock = true;
      var ok = g.opts[+el.dataset.i] === c.a; if (ok) { g.score++; mark(c); }
      $$('.fc-tile').forEach(function (b, i) { if (g.opts[i] === c.a) b.classList.add('ok'); });
      if (!ok) el.classList.add('no');
      nextQ(g, 900);
    } else if (kind === 'check') {
      var val = $('#fcGIn').value.trim(); if (!val) return;
      g.lock = true;
      var right = norm(val) === norm(c.q.trim()); if (right) { g.score++; mark(c); }
      $('#fcGMsg').textContent = right ? '✅ Chính xác: ' + c.q : '❌ Đáp án: ' + c.q;
      nextQ(g, right ? 900 : 2000);
    } else {
      var i = +el.dataset.i, x = g.tiles[i], y = g.tiles[g.sel];
      if (g.sel === null || g.sel === i) g.sel = g.sel === i ? null : i;
      else {
        if (x.id === y.id && x.k !== y.k) { g.gone[x.id] = 1; mark(cardById(x.id) || g.list.filter(function (k) { return k.id === x.id; })[0]); }
        else g.wrong++;
        g.sel = null;
        if (Object.keys(g.gone).length === g.list.length) { g.over = true; g.end = Date.now(); flush(); }
      }
      renderGame();
    }
  }

  /* ========== BÁO CÁO CHO ADMIN ========== */
  function adminButton() {
    if (isAdmin()) $('#fcRoot').insertAdjacentHTML('afterbegin', '<div style="text-align:right;margin-bottom:10px"><button class="btn btn-primary btn-sm" data-act="report"><i class="fa-solid fa-chart-column"></i> Theo dõi học viên</button></div>');
  }
  async function openReport() {
    if (!isAdmin()) return;
    var m = modal('<h3>Thời gian học flashcard</h3><div id="fcRep">Đang tải...</div>', true), box = $('#fcRep', m.el);
    try {
      var rows = (await Env.db().collection('flashStats').get()).docs.map(function (d) { return d.data(); }).sort(function (a, b) { return (b.totalSec || 0) - (a.totalSec || 0); });
      var week = []; for (var i = 0; i < 7; i++) week.push(dayKey(new Date(Date.now() - i * 86400000)));
      box.innerHTML = rows.length ? '<div style="max-height:65vh;overflow:auto"><table class="fc-tbl"><tr><th>Học viên</th><th>Tổng giờ học</th><th>7 ngày</th><th>Từ đã học</th><th>Thuộc chắc</th><th>Lần cuối</th></tr>' + rows.map(function (r) {
        var w = Object.keys(r.learned || {}).map(function (k) { return r.learned[k]; }), days = r.days || {};
        return '<tr><td><b>' + esc(r.displayName) + '</b><br><small>' + esc(r.email) + '</small></td><td>' + dur(r.totalSec) + '</td><td>' + dur(week.reduce(function (s, k) { return s + (days[k] || 0); }, 0)) + '</td><td>' +
          '<details><summary>' + w.length + ' từ</summary>' + w.map(function (x) { return esc(x.q); }).join(', ') + '</details></td><td>' + w.filter(function (x) { return x.m; }).length + '</td><td>' + (r.lastStudyAt ? new Date(r.lastStudyAt).toLocaleString('vi-VN') : '') + '</td></tr>';
      }).join('') + '</table></div>' : 'Chưa có học viên nào học flashcard.';
    } catch (e) { box.textContent = 'Không tải được: ' + e.message + ' (kiểm tra Firestore Rules)'; }
  }
  function gameCss() {
    var st = document.createElement('style');
    st.textContent = '.fc-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;margin-top:14px}.fc-tiles.one{grid-template-columns:1fr}.fc-tile{min-height:64px;padding:10px;border-radius:12px;border:2px solid var(--card-border);background:var(--card-bg-solid);color:var(--text-main);cursor:pointer;overflow-wrap:anywhere}.fc-tile.on{border-color:var(--accent)}.fc-tile.ok{border-color:#16c784}.fc-tile.no{border-color:#ef4444}.fc-gq{text-align:center;margin:16px 0;font-size:18px}.fc-gin{width:100%;box-sizing:border-box;padding:12px;font-size:16px;text-align:center;border-radius:10px;border:2px solid var(--card-border);background:var(--card-bg-solid);color:var(--text-main)}.fc-tbl{width:100%;border-collapse:collapse;font-size:13px}.fc-tbl th,.fc-tbl td{padding:8px;text-align:left;vertical-align:top;border-bottom:1px solid var(--card-border)}';
    document.head.appendChild(st);
  }

  /* ---------- thao tác dữ liệu ---------- */
  function saveDeck(m, id) {
    var d = { name: m.name, subject: m.subject, topic: m.topic, updatedAt: Date.now() };
    if (id) return dRef().doc(id).update(d).then(function () { return id; });
    d.createdAt = Date.now(); d.total = 0; d.mastered = 0; d.srsv = 1;
    var ref = dRef().doc(); return ref.set(d).then(function () { return ref.id; });
  }
  async function deleteDeck(id) {
    for (;;) {
      var sn = await cRef(id).limit(400).get(); if (sn.empty) break;
      var b = Env.db().batch(); sn.docs.forEach(function (d) { b.delete(d.ref); }); await b.commit();
    }
    await dRef().doc(id).delete();
  }
  function addCard(id, q, a) { return cRef(id).add(blank(q, a, Date.now())); }
  async function importRows(id, rows, onProg) {
    var base = Date.now();
    for (var i = 0; i < rows.length; i += 400) {
      var b = Env.db().batch();
      rows.slice(i, i + 400).forEach(function (r, k) { b.set(cRef(id).doc(), blank(r[0], r[1], base + i + k)); });
      await b.commit(); if (onProg) onProg(Math.min(rows.length, i + 400));
    }
  }
  // Đồng bộ bộ đếm của bộ thẻ theo dữ liệu thật mỗi khi mở bộ thẻ
  function syncCounters() {
    var d = S.decks.get(S.deckId); if (!d) return;
    var m = S.cards.filter(function (c) { return lvOf(c) === 3; }).length;
    if (d.total !== S.cards.length || d.mastered !== m) dRef().doc(d.id).update({ total: S.cards.length, mastered: m }).catch(function () { });
  }
  function openDeck(id, thenStudy) {
    if (S.unCards) { S.unCards(); S.unCards = null; }
    S.view = 'deck'; S.deckId = id; S.cards = []; S.cq = ''; S.pending = thenStudy || null; S.sess = null;
    var d0 = S.decks.get(id); if (d0 && d0.srsv !== 1) migrateDeck(id).catch(onErr);
    render();
    S.unCards = cRef(id).orderBy('ca', 'asc').onSnapshot(function (s) {
      S.cards = s.docs.map(function (d) { var x = d.data(); x.id = d.id; x.lv = x.lv || 0; return x; });
      syncCounters();
      if (S.pending) { var m = S.pending; S.pending = null; startStudy(m); return; }
      if (S.view === 'deck') paintDeck();
    }, onErr);
  }
  function goList() {
    if (S.unCards) { S.unCards(); S.unCards = null; }
    S.view = 'list'; S.deckId = null; S.cards = []; S.sess = null; render();
  }

  /* ---------- SM-2: chuyển đổi thẻ cũ · lưu lịch · provider hàng đợi chung ---------- */
  var migrating = {};
  function migrateDeck(id) {
    if (migrating[id]) return migrating[id];
    var p = (async function () {
      var t = SRS.today(), sn = await cRef(id).get(), ops = [];
      sn.docs.forEach(function (d) { var x = d.data(); if (x.due === undefined) ops.push([d.ref, legacyPatch(x, t)]); });
      for (var i = 0; i < ops.length; i += 400) {
        var b = Env.db().batch(); ops.slice(i, i + 400).forEach(function (o) { b.update(o[0], o[1]); }); await b.commit();
      }
      await dRef().doc(id).update({ srsv: 1 });
    })();
    migrating[id] = p; var clr = function () { delete migrating[id]; }; p.then(clr, clr);
    return p;
  }
  // Ghi lịch mới của 1 thẻ (đồng thời giữ lv để hiển thị + bộ đếm "đã thuộc" của bộ thẻ)
  function saveCard(deckId, id, ns, wasNew, oldSt) {
    var lv = SRS.levelOf(ns, false), oldLv = SRS.levelOf(oldSt, wasNew);
    return cRef(deckId).doc(id).update({ ef: ns.ef, iv: ns.iv, rp: ns.rp, due: ns.due, lps: ns.lps, lv: lv, rv: FV().increment(1), lt: Date.now() }).then(function () {
      if ((lv === 3) !== (oldLv === 3)) return dRef().doc(deckId).update({ mastered: FV().increment(lv === 3 ? 1 : -1) }).catch(function () { });
    });
  }
  function ensureDecks() { start(); return S.decksP || Promise.resolve(); }
  function mkItem(d, doc, isNew) {
    var x = doc.data();
    return { key: 'fc:' + d.id + ':' + doc.id, deckId: d.id, id: doc.id, st: { ef: x.ef || 2.5, iv: x.iv || 0, rp: x.rp || 0 }, due: x.due, isNew: isNew, lps: x.lps || 0, data: { q: x.q, a: x.a, deckName: d.name } };
  }
  function registerSrs() {
    if (registerSrs.done) return; registerSrs.done = true;
    SRS.registerProvider('flash', {
      label: 'Flashcard',
      // Thẻ đến hạn hôm nay + tối đa newLimit thẻ mới (theo thứ tự tạo) của mọi bộ thẻ
      fetchDue: async function (o) {
        await ensureDecks();
        var decks = Array.from(S.decks.values()); if (!decks.length) return [];
        for (var i = 0; i < decks.length; i++) if (decks[i].srsv !== 1) { try { await migrateDeck(decks[i].id); } catch (e) { onErr(e); } }
        var due = [], news = [];
        await Promise.all(decks.map(async function (d) {
          var a = await cRef(d.id).where('due', '>', 0).where('due', '<=', o.today).orderBy('due').limit(300).get();
          a.docs.forEach(function (doc) { due.push(mkItem(d, doc, false)); });
          if (o.newLimit > 0) {
            var b = await cRef(d.id).where('due', '<=', 0).orderBy('due').limit(o.newLimit).get();
            b.docs.forEach(function (doc) { news.push(mkItem(d, doc, true)); });
          }
        }));
        news.sort(function (x, y) { return x.due - y.due; });
        return due.concat(news.slice(0, Math.max(0, o.newLimit)));
      },
      save: function (item, ns) { return saveCard(item.deckId, item.id, ns, item.isNew, item.st); }
    });
  }
  function paintQueue() {
    if (!$('#fcQueue')) return;
    SRS.load().then(function (c) {
      var el = $('#fcQueue'); if (!el) return;
      var tot = c.items.length, f = c.byKind.flash || 0, q = c.byKind.q || 0;
      el.innerHTML = '<div class="fc-note" style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap"><span><b>Hàng đợi hôm nay:</b> ' + (tot ? tot + ' mục (' + f + ' flashcard · ' + q + ' câu sai) — dùng chung với mục "Ôn câu sai".' : 'không còn mục nào đến hạn 🎉') + '</span>' +
        (tot ? '<button class="btn btn-primary btn-sm" data-act="queue"><i class="fa-solid fa-play"></i> Ôn hàng đợi</button>' : '') + '</div>';
    }).catch(function () { });
  }

  /* ---------- CSS ---------- */
  function css() {
    if ($('#fcStyles')) return;
    var s = document.createElement('style'); s.id = 'fcStyles';
    s.textContent = [
      '.fc-banner{background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.4);color:var(--danger);border-radius:12px;padding:12px 16px;font-size:13px;margin-bottom:14px;line-height:1.5}',
      '.fc-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:14px}',
      '.fc-search{flex:1 1 220px;display:flex;align-items:center;gap:8px;background:var(--card-bg);border:1.5px solid var(--card-border);border-radius:12px;padding:9px 14px}',
      '.fc-search input{border:0;background:transparent;outline:0;width:100%;font-size:13.5px;color:var(--text-main)}.fc-search i{color:var(--text-muted)}',
      '.fc-stats{display:flex;gap:18px;flex-wrap:wrap;font-size:13px;color:var(--text-muted);margin-bottom:14px}.fc-stats b{color:var(--text-main);font-size:15px}',
      '.fc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:16px}',
      '.fc-deck{padding:16px;display:flex;flex-direction:column;gap:9px;cursor:pointer}',
      '.fc-deck h4{font-size:15px;font-weight:800;word-break:break-word}.fc-path{font-size:12px;color:var(--text-muted)}',
      '.fc-meta{display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted)}',
      '.fc-acts{display:flex;gap:6px;flex-wrap:wrap;margin-top:auto;padding-top:8px}',
      '.fc-head{padding:18px;margin-bottom:14px}.fc-head h3{font-size:18px;font-weight:800}',
      '.fc-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}',
      '.fc-item{display:flex;gap:12px;align-items:flex-start;padding:12px 14px;margin-bottom:8px}.fc-item .t{flex:1;min-width:0;font-size:13.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word}.fc-item .t b{display:block;margin-bottom:3px}.fc-item .t span{color:var(--text-muted)}',
      '.fc-tag{font-size:10.5px;font-weight:800;padding:3px 9px;border-radius:20px;color:#fff;white-space:nowrap;flex-shrink:0}',
      '.fc-study{max-width:680px;margin:0 auto}.fc-scene{perspective:1400px;margin:16px 0}',
      '.fc-card{position:relative;height:320px;transform-style:preserve-3d;transition:transform .5s cubic-bezier(.4,0,.2,1);cursor:pointer}.fc-card.flip{transform:rotateY(180deg)}',
      '.fc-face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:var(--radius-lg,22px);border:1.5px solid var(--card-border);background:var(--card-bg-solid);box-shadow:var(--shadow-md);display:flex;flex-direction:column;align-items:center;justify-content:center;padding:28px;text-align:center;overflow:auto}',
      '.fc-back{transform:rotateY(180deg);background:linear-gradient(135deg,rgba(20,120,212,.12),rgba(6,182,212,.12)),var(--card-bg-solid)}',
      '.fc-lbl{position:absolute;top:14px;left:18px;font-size:11px;font-weight:800;letter-spacing:.6px;text-transform:uppercase;color:var(--accent)}',
      '.fc-txt{font-size:20px;font-weight:700;line-height:1.55;white-space:pre-wrap;word-break:break-word;max-height:100%}',
      '.fc-hint{position:absolute;bottom:12px;font-size:11.5px;color:var(--text-muted)}',
      '.fc-rate{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;opacity:.35;pointer-events:none;transition:.2s}.fc-rate.on{opacity:1;pointer-events:auto}',
      '.fc-rate button{padding:12px 6px;border-radius:14px;font-weight:800;font-size:13.5px;color:#fff}.fc-rate small{display:block;font-weight:600;opacity:.85;font-size:10.5px}',
      '.fc-sum{text-align:center;padding:34px 20px}.fc-sum .big{font-size:42px;margin-bottom:6px}.fc-sum .row{display:flex;justify-content:center;gap:22px;margin:16px 0;font-size:13px;color:var(--text-muted)}.fc-sum .row b{display:block;font-size:22px}',
      '.fc-ov{position:fixed;inset:0;z-index:9000;background:rgba(3,19,36,.55);backdrop-filter:blur(4px);display:flex;align-items:center;justify-content:center;padding:16px}',
      '.fc-modal{background:var(--card-bg-solid);color:var(--text-main);border:1px solid var(--card-border);border-radius:20px;box-shadow:var(--shadow-lg);width:100%;max-width:520px;max-height:90vh;overflow:auto;padding:24px}.fc-modal.wide{max-width:680px}',
      '.fc-modal h3{font-size:17px;font-weight:800;margin-bottom:14px}',
      '.fc-f{margin-bottom:12px}.fc-f label{display:block;font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:5px}',
      '.fc-f input[type=text],.fc-f textarea,.fc-f select{width:100%;padding:9px 12px;border-radius:10px;border:1.5px solid var(--card-border);background:rgba(20,120,212,.04);color:var(--text-main);font:inherit;font-size:13.5px}.fc-f textarea{resize:vertical;min-height:90px}',
      '.fc-note{font-size:12.5px;line-height:1.6;background:rgba(20,120,212,.07);border-radius:10px;padding:10px 12px;margin-bottom:12px;color:var(--text-main)}',
      '.fc-actions{display:flex;gap:10px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap}',
      '.fc-prev{max-height:230px;overflow:auto;margin-top:10px;font-size:12.5px}.fc-prev table{width:100%;border-collapse:collapse}.fc-prev td,.fc-prev th{border-bottom:1px solid var(--card-border);padding:6px 8px;text-align:left;vertical-align:top}.fc-prev th{color:var(--text-muted);font-size:11px;text-transform:uppercase}',
      '@media(max-width:560px){.fc-card{height:280px}.fc-txt{font-size:17px}.fc-rate{grid-template-columns:repeat(2,1fr)!important}}'
    ].join('\n');
    document.head.appendChild(s);
  }

  /* ---------- DOM ---------- */
  function injectDom() {
    if (!$('.nav-item[data-view="flashcard"]')) {
      var anchor = $('.nav-item[data-view="tailieu"]') || $('.nav-item[data-view="parts"]') || $('.nav-item[data-view="quiz"]');
      var btn = document.createElement('button'); btn.className = 'nav-item'; btn.dataset.view = 'flashcard';
      btn.innerHTML = '<i class="fa-solid fa-clone"></i> Flashcard';
      if (anchor) anchor.insertAdjacentElement('afterend', btn); else { var nav = $('.sidebar-nav'); if (nav) nav.appendChild(btn); }
      // UIManager.init() (sau đăng nhập) tự gắn click cho nút này; chỉ gắn tay nếu app đã khởi tạo xong.
      if (window.__appInitialized) btn.addEventListener('click', function () { var u = Env.ui(); if (u) u.navigate('flashcard'); });
    }
    if (!$('#view-flashcard')) {
      var main = $('main.content'); if (!main) return;
      var sec = document.createElement('section'); sec.className = 'view'; sec.id = 'view-flashcard';
      sec.innerHTML = '<div id="fcRoot"></div>'; main.appendChild(sec);
    }
  }

  var rt;
  function schedule() {
    clearTimeout(rt);
    rt = setTimeout(function () {
      var v = $('#view-flashcard'); if (!v || !v.classList.contains('active')) return;
      if (S.view === 'list') { if (document.activeElement && document.activeElement.id === 'fcQ') drawGrid(); else renderList(); }
      else if (S.view === 'deck') paintDeck();
    }, 100);
  }
  function render() {
    if (!$('#fcRoot')) return;
    if (S.view === 'list') renderList(); else if (S.view === 'deck') renderDeck(); else if (S.view === 'game') renderGame(); else renderStudy();
    window.scrollTo({ top: 0 });
  }
  var opts = function (list, cur, first) { return '<option value="">' + first + '</option>' + list.map(function (x) { return '<option value="' + esc(x) + '"' + (x === cur ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join(''); };
  var pctOf = function (d) { return d.total ? Math.round((d.mastered || 0) / d.total * 100) : 0; };

  /* ---------- DANH SÁCH BỘ THẺ ---------- */
  function renderList() { renderListBase(); adminButton(); }
  function renderListBase() {
    var root = $('#fcRoot'), f = S.f, decks = Array.from(S.decks.values());
    var subjects = uniq(decks.map(function (d) { return d.subject; }));
    var topics = uniq(decks.filter(function (d) { return !f.subject || d.subject === f.subject; }).map(function (d) { return d.topic; }));
    var perm = $('#fcPerm') ? $('#fcPerm').outerHTML : '';
    root.innerHTML = perm +
      '<div class="section-head"><div><h2><i class="fa-solid fa-clone"></i> Flashcard</h2><p>Tạo thẻ ghi nhớ và ôn lại đúng lúc theo lịch SM-2</p></div>' +
      '<div class="fc-row"><button class="btn btn-outline btn-sm" data-act="importnew"><i class="fa-solid fa-file-import"></i> Nhập từ file</button><button class="btn btn-primary btn-sm" data-act="newdeck"><i class="fa-solid fa-plus"></i> Bộ thẻ mới</button></div></div>' +
      '<div id="fcQueue"></div><div id="fcStats" class="fc-stats"></div>' +
      '<div class="fc-bar"><div class="fc-search"><i class="fa-solid fa-magnifying-glass"></i><input id="fcQ" type="text" placeholder="Tìm bộ thẻ..." value="' + esc(f.q) + '" autocomplete="off"></div>' +
      '<select class="select-box" id="fcSubj">' + opts(subjects, f.subject, 'Tất cả môn học') + '</select><select class="select-box" id="fcTopic">' + opts(topics, f.topic, 'Tất cả chủ đề') + '</select></div><div id="fcGrid"></div>';
    drawGrid(); paintQueue();
  }
  function drawGrid() {
    var grid = $('#fcGrid'); if (!grid) return;
    var f = S.f, q = norm(f.q), all = Array.from(S.decks.values());
    var tc = all.reduce(function (s, d) { return s + (d.total || 0); }, 0), tm = all.reduce(function (s, d) { return s + (d.mastered || 0); }, 0);
    $('#fcStats').innerHTML = '<span><b>' + all.length + '</b> bộ thẻ</span><span><b>' + tc + '</b> thẻ</span><span><b>' + tm + '</b> đã thuộc' + (tc ? ' (' + Math.round(tm / tc * 100) + '%)' : '') + '</span>';
    var list = all.filter(function (d) {
      return (!f.subject || d.subject === f.subject) && (!f.topic || d.topic === f.topic) &&
        (!q || norm([d.name, d.subject, d.topic].join(' ')).indexOf(q) > -1);
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    grid.innerHTML = list.length ? '<div class="fc-grid">' + list.map(function (d) {
      var p = pctOf(d), path = [d.subject, d.topic].filter(Boolean).map(esc).join(' › ') || '<i>Chưa phân loại</i>';
      return '<div class="card fc-deck" data-open="' + d.id + '"><h4>' + esc(d.name) + '</h4><div class="fc-path">' + path + '</div>' +
        '<div><div class="fc-meta"><span>' + (d.total || 0) + ' thẻ</span><span>' + p + '% đã thuộc</span></div><div class="progress-track" style="margin-top:6px"><div class="progress-fill" style="width:' + p + '%"></div></div></div>' +
        '<div class="fc-acts"><button class="btn btn-primary btn-sm" data-study="' + d.id + '"' + (d.total ? '' : ' disabled') + '><i class="fa-solid fa-play"></i> Học</button>' +
        '<button class="btn btn-outline btn-sm" data-dedit="' + d.id + '"><i class="fa-solid fa-pen"></i></button><button class="btn btn-ghost btn-sm" data-ddel="' + d.id + '"><i class="fa-solid fa-trash"></i></button></div></div>';
    }).join('') + '</div>' : '<div class="empty-state"><i class="fa-solid fa-clone"></i><p>' + (S.decks.size ? 'Không có bộ thẻ phù hợp' : 'Chưa có bộ thẻ nào. Bấm "Bộ thẻ mới" hoặc "Nhập từ file" để bắt đầu.') + '</p></div>';
  }

  /* ---------- CHI TIẾT BỘ THẺ ---------- */
  function renderDeck() {
    var perm = $('#fcPerm') ? $('#fcPerm').outerHTML : '';
    $('#fcRoot').innerHTML = perm + '<div id="fcHead"></div>' +
      '<div class="fc-bar"><div class="fc-search"><i class="fa-solid fa-magnifying-glass"></i><input id="fcCQ" type="text" placeholder="Tìm trong bộ thẻ..." value="' + esc(S.cq) + '" autocomplete="off"></div></div><div id="fcCards"></div>';
    paintDeck();
  }
  function paintDeck() {
    var d = S.decks.get(S.deckId), head = $('#fcHead'); if (!head) return;
    if (!d) { if (S.decks.size || S.started) goList(); return; }
    var t = SRS.today(), total = S.cards.length, m = 0, dueN = 0, newN = 0;
    S.cards.forEach(function (c) { var e = eff(c); if (e.isNew) newN++; else if (e.due <= t) dueN++; if (lvOf(c) === 3) m++; });
    var p = total ? Math.round(m / total * 100) : 0, nb = Math.min(newN, Math.max(1, SRS.cfg().newCards));
    head.innerHTML = '<div class="card fc-head"><button class="btn btn-outline btn-sm" data-act="back" style="margin-bottom:10px"><i class="fa-solid fa-arrow-left"></i> Danh sách bộ thẻ</button>' +
      '<h3>' + esc(d.name) + '</h3><div class="fc-path">' + ([d.subject, d.topic].filter(Boolean).map(esc).join(' › ') || '<i>Chưa phân loại</i>') + '</div>' +
      '<div class="fc-meta" style="margin:12px 0 6px"><span>' + total + ' thẻ · ' + dueN + ' đến hạn · ' + newN + ' mới · ' + m + ' đã thuộc chắc</span><span>' + p + '%</span></div><div class="progress-track"><div class="progress-fill" style="width:' + p + '%"></div></div>' +
      '<div class="fc-row" style="margin-top:14px"><button class="btn btn-primary btn-sm" data-mode="due"' + (dueN ? '' : ' disabled') + '><i class="fa-solid fa-rotate-left"></i> Ôn đến hạn (' + dueN + ')</button>' +
      '<button class="btn btn-outline btn-sm" data-mode="new"' + (newN ? '' : ' disabled') + '><i class="fa-solid fa-seedling"></i> Học thẻ mới (' + nb + ')</button>' +
      '<button class="btn btn-outline btn-sm" data-mode="free"' + (total ? '' : ' disabled') + ' title="Luyện thêm, không thay đổi lịch SM-2"><i class="fa-solid fa-play"></i> Ôn tự do</button>' +
      '<button class="btn btn-outline btn-sm" data-act="addcard"><i class="fa-solid fa-plus"></i> Thêm thẻ</button><button class="btn btn-outline btn-sm" data-act="importdeck"><i class="fa-solid fa-file-import"></i> Nhập file</button>' +
      '<button class="btn btn-ghost btn-sm" data-dedit="' + d.id + '"><i class="fa-solid fa-pen"></i> Sửa bộ thẻ</button></div>' + gameBtns(total) + '</div>';
    var q = norm(S.cq), list = S.cards.filter(function (c) { return !q || norm(c.q + ' ' + c.a).indexOf(q) > -1; }), box = $('#fcCards');
    var shown = list.slice(0, 200);
    box.innerHTML = shown.length ? shown.map(function (c) {
      var e = eff(c), l = LV[SRS.levelOf(e.st, e.isNew)] || LV[0];
      var info = e.isNew ? 'Thẻ mới' : 'Ôn lại: ' + SRS.dueLabel(e.due) + ' · khoảng cách ' + SRS.fmtIv(e.st.iv);
      return '<div class="card fc-item"><span class="fc-tag" style="background:' + l[1] + '">' + l[0] + '</span><div class="t"><b>' + esc(c.q) + '</b><span>' + esc(c.a) + '</span><div class="fc-path" style="margin-top:4px">' + info + '</div></div>' +
        '<button class="btn btn-outline btn-sm" data-cedit="' + c.id + '"><i class="fa-solid fa-pen"></i></button><button class="btn btn-ghost btn-sm" data-cdel="' + c.id + '"><i class="fa-solid fa-trash"></i></button></div>';
    }).join('') + (list.length > 200 ? '<div class="fc-path" style="text-align:center">Hiển thị 200/' + list.length + ' thẻ — dùng ô tìm kiếm để lọc.</div>' : '')
      : '<div class="empty-state"><i class="fa-solid fa-clone"></i><p>' + (S.cards.length ? 'Không tìm thấy thẻ nào' : 'Bộ thẻ còn trống. Bấm "Thêm thẻ" hoặc "Nhập file".') + '</p></div>';
  }

  /* ---------- HỌC TẬP (SM-2) ---------- */
  // mode: due = thẻ đến hạn · new = thẻ mới · free = ôn tự do (không đổi lịch) · auto = đến hạn, hết thì thẻ mới
  var RATE_BG = { d: 'var(--danger,#ef4444)', w: 'var(--warning,#f59e0b)', g: 'var(--success,#16c784)', e: 'var(--accent,#1478d4)' };
  function startStudy(mode) {
    var t = SRS.today(), nmax = Math.max(1, SRS.cfg().newCards);
    var isDue = function (c) { var e = eff(c); return !e.isNew && e.due <= t; };
    if (mode === 'auto') mode = S.cards.some(isDue) ? 'due' : 'new';
    var cards = S.cards.filter(function (c) { return mode === 'free' || (mode === 'due' ? isDue(c) : eff(c).isNew); });
    if (mode === 'new') cards = cards.slice(0, nmax);
    if (!cards.length) {
      S.view = 'deck'; S.sess = null; render();
      return toast('warn', 'Không có thẻ để học', mode === 'due' ? 'Hôm nay không có thẻ nào đến hạn ôn' : mode === 'new' ? 'Bộ thẻ không còn thẻ mới' : 'Bộ thẻ trống');
    }
    var q = S.shuffle && mode !== 'new' ? shuffle(cards) : cards;
    S.sess = { mode: mode, queue: q.map(function (c) { return c.id; }), total: q.length, done: 0, flipped: false, stats: { fail: 0, hard: 0, good: 0, easy: 0 }, relearn: {}, keys: [] };
    S.view = 'study'; render();
  }
  function cardById(id) { return S.cards.filter(function (c) { return c.id === id; })[0]; }
  function renderStudy() {
    var s = S.sess, root = $('#fcRoot'), d = S.decks.get(S.deckId);
    if (!s || !s.queue.length) return renderSummary();
    var c = cardById(s.queue[0]);
    if (!c) { s.queue.shift(); return renderStudy(); }
    var e = eff(c), rl = !!s.relearn[c.id], p = Math.round(s.done / s.total * 100);
    var rates = rl ? [[1, 'Quên', 'd'], [4, 'Nhớ rồi', 'g']] : [[1, 'Quên', 'd'], [3, 'Khó', 'w'], [4, 'Tốt', 'g'], [5, 'Dễ', 'e']];
    s.keys = rates.map(function (r) { return r[0]; });
    var tag = s.mode === 'free' ? 'Ôn tự do · không đổi lịch' : (e.isNew ? 'Thẻ mới' : 'Đến hạn') + (rl ? ' · hỏi lại' : '');
    root.innerHTML = '<div class="fc-study"><div class="fc-row" style="justify-content:space-between"><button class="btn btn-outline btn-sm" data-act="exit"><i class="fa-solid fa-xmark"></i> Thoát</button>' +
      '<b style="font-size:13px">' + esc(d ? d.name : '') + '</b><label class="fc-path" style="cursor:pointer"><input type="checkbox" id="fcShuf"' + (S.shuffle ? ' checked' : '') + '> Xáo trộn</label></div>' +
      '<div class="fc-meta" style="margin:14px 0 6px"><span>Còn ' + s.queue.length + ' thẻ · ' + tag + '</span><span>' + s.done + '/' + s.total + '</span></div><div class="progress-track"><div class="progress-fill" style="width:' + p + '%"></div></div>' +
      '<div class="fc-scene"><div class="fc-card" data-act="flip"><div class="fc-face"><span class="fc-lbl">Câu hỏi</span><div class="fc-txt">' + esc(c.q) + '</div><span class="fc-hint">Bấm hoặc nhấn Space để lật</span></div>' +
      '<div class="fc-face fc-back"><span class="fc-lbl">Đáp án</span><div class="fc-txt">' + esc(c.a) + '</div></div></div></div>' +
      '<div class="fc-rate" id="fcRate" style="grid-template-columns:repeat(' + rates.length + ',1fr)">' + rates.map(function (r, i) {
        var sub = s.mode === 'free' ? 'ôn tự do' : rl ? 'học lại' : SRS.fmtIv(SRS.preview(e.st, r[0]).iv);
        return '<button style="background:' + RATE_BG[r[2]] + '" data-lv="' + r[0] + '">' + r[1] + '<small>' + sub + ' · phím ' + (i + 1) + '</small></button>';
      }).join('') + '</div></div>';
    s.flipped = false;
  }
  function flip() {
    var s = S.sess; if (!s || S.view !== 'study') return;
    s.flipped = !s.flipped; var c = $('.fc-card'), r = $('#fcRate');
    if (c) c.classList.toggle('flip', s.flipped); if (r) r.classList.toggle('on', s.flipped);
  }
  // Chấm thẻ: lần chấm ĐẦU của mỗi thẻ trong phiên mới ghi lịch SM-2; thẻ quên được hỏi lại sau ~3 thẻ (không đổi lịch nữa)
  function rate(qv) {
    var s = S.sess; if (!s || !s.flipped) return;
    var id = s.queue.shift(), c = cardById(id); if (!c) return renderStudy();
    var e = eff(c);
    if (s.relearn[id]) {
      if (qv >= 3) { s.done++; delete s.relearn[id]; } else s.queue.splice(Math.min(3, s.queue.length), 0, id);
    } else {
      s.stats[qv < 3 ? 'fail' : qv === 3 ? 'hard' : qv === 4 ? 'good' : 'easy']++;
      if (s.mode !== 'free') {
        var st = SRS.sm2(e.st, qv, SRS.cfg().maxIv), lapse = qv < 3 && e.st.rp > 0;
        var ns = { ef: st.ef, iv: st.iv, rp: st.rp, due: SRS.today() + st.iv, lps: e.lps + (lapse ? 1 : 0) };
        Object.assign(c, ns, { lv: SRS.levelOf(ns, false) });   // cập nhật ngay trong bộ nhớ, snapshot sẽ đồng bộ lại
        SRS.noteDone('flash', e.isNew, false);
        saveCard(S.deckId, id, ns, e.isNew, e.st).then(SRS.invalidate).catch(onErr);
      }
      if (qv < 3) { s.relearn[id] = true; s.queue.splice(Math.min(3, s.queue.length), 0, id); } else s.done++;
    }
    if (qv >= 3) mark(c);
    renderStudy();
  }
  function renderSummary() {
    var s = S.sess, st = s ? s.stats : { fail: 0, hard: 0, good: 0, easy: 0 }, t = SRS.today();
    var n = st.fail + st.hard + st.good + st.easy, ok = st.hard + st.good + st.easy, free = s && s.mode === 'free';
    var dueLeft = S.cards.filter(function (c) { var e = eff(c); return !e.isNew && e.due <= t; }).length;
    var newLeft = S.cards.filter(function (c) { return eff(c).isNew; }).length;
    $('#fcRoot').innerHTML = '<div class="card fc-sum fc-study"><div class="big">🎉</div><h3>Hoàn thành lượt học!</h3>' + (free ? '<div class="fc-path">Ôn tự do không thay đổi lịch SM-2.</div>' : '') +
      '<div class="row"><span><b>' + n + '</b>Đã ôn</span><span><b style="color:var(--success)">' + ok + '</b>Nhớ</span><span><b style="color:var(--danger)">' + st.fail + '</b>Quên</span></div>' +
      '<div class="fc-row" style="justify-content:center"><button class="btn btn-primary" data-mode="due"' + (dueLeft ? '' : ' disabled') + '><i class="fa-solid fa-rotate-left"></i> Ôn thẻ đến hạn (' + dueLeft + ')</button>' +
      '<button class="btn btn-outline" data-mode="new"' + (newLeft ? '' : ' disabled') + '><i class="fa-solid fa-seedling"></i> Học thêm thẻ mới (' + Math.min(newLeft, Math.max(1, SRS.cfg().newCards)) + ')</button>' +
      '<button class="btn btn-outline" data-act="exit">Về bộ thẻ</button></div></div>';
    S.sess = null;
  }

  /* ---------- MODAL + FORM ---------- */
  function modal(html, wide) {
    var ov = document.createElement('div'); ov.className = 'fc-ov';
    ov.innerHTML = '<div class="fc-modal' + (wide ? ' wide' : '') + '">' + html + '</div>'; document.body.appendChild(ov);
    var k = function (e) { if (e.key === 'Escape') close(); }, close = function () { document.removeEventListener('keydown', k); ov.remove(); };
    document.addEventListener('keydown', k); ov.addEventListener('mousedown', function (e) { if (e.target === ov) close(); });
    return { el: ov, close: close };
  }
  var dl = function (id, arr) { return '<datalist id="' + id + '">' + arr.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>'; };
  function deckFields(d) {
    d = d || {}; var decks = Array.from(S.decks.values());
    return '<div class="fc-f"><label>Tên bộ thẻ *</label><input type="text" id="fcdName" maxlength="120" value="' + esc(d.name || '') + '" placeholder="VD: Thuật ngữ Kinh tế vi mô"></div>' +
      '<div class="fc-f"><label>Môn học</label><input type="text" id="fcdSubj" list="fcDlS" maxlength="80" value="' + esc(d.subject || '') + '" placeholder="VD: Kinh tế vi mô"></div>' +
      '<div class="fc-f"><label>Chủ đề</label><input type="text" id="fcdTopic" list="fcDlT" maxlength="80" value="' + esc(d.topic || '') + '" placeholder="VD: Cung - cầu"></div>' +
      dl('fcDlS', uniq(decks.map(function (x) { return x.subject; }))) + dl('fcDlT', uniq(decks.map(function (x) { return x.topic; })));
  }
  function readDeck(el) { return { name: $('#fcdName', el).value.trim(), subject: $('#fcdSubj', el).value.trim(), topic: $('#fcdTopic', el).value.trim() }; }

  function openDeckForm(id) {
    var d = id ? S.decks.get(id) : null;
    var m = modal('<h3>' + (d ? 'Sửa bộ thẻ' : 'Bộ thẻ mới') + '</h3>' + deckFields(d) + '<div class="fc-actions"><button class="btn btn-outline" id="fcNo">Hủy</button><button class="btn btn-primary" id="fcOk"><i class="fa-solid fa-check"></i> Lưu</button></div>');
    $('#fcNo', m.el).onclick = m.close; $('#fcdName', m.el).focus();
    $('#fcOk', m.el).onclick = async function () {
      var v = readDeck(m.el); if (!v.name) return toast('warn', 'Thiếu tên bộ thẻ');
      this.disabled = true;
      try { var nid = await saveDeck(v, id); m.close(); toast('success', 'Đã lưu', v.name); if (!d) openDeck(nid); }
      catch (e) { toast('error', 'Lưu thất bại', e.message); this.disabled = false; }
    };
  }
  function openCardForm(cid) {
    var c = cid ? cardById(cid) : null;
    var m = modal('<h3>' + (c ? 'Sửa thẻ' : 'Thêm thẻ') + '</h3><div class="fc-f"><label>Câu hỏi (mặt trước) *</label><textarea id="fcQin" maxlength="1000">' + esc(c ? c.q : '') + '</textarea></div>' +
      '<div class="fc-f"><label>Đáp án (mặt sau) *</label><textarea id="fcAin" maxlength="2000">' + esc(c ? c.a : '') + '</textarea></div>' +
      '<div class="fc-path">Mẹo: Ctrl + Enter để lưu nhanh.</div><div class="fc-actions"><button class="btn btn-outline" id="fcNo">Đóng</button>' +
      (c ? '' : '<button class="btn btn-outline" id="fcNext"><i class="fa-solid fa-plus"></i> Lưu & thêm tiếp</button>') + '<button class="btn btn-primary" id="fcOk"><i class="fa-solid fa-check"></i> Lưu</button></div>');
    var q = $('#fcQin', m.el), a = $('#fcAin', m.el); q.focus(); $('#fcNo', m.el).onclick = m.close;
    var save = async function (more) {
      var qv = q.value.trim(), av = a.value.trim(); if (!qv || !av) return toast('warn', 'Thiếu nội dung', 'Cần nhập cả câu hỏi và đáp án');
      try {
        if (c) await cRef(S.deckId).doc(c.id).update({ q: qv, a: av }); else await addCard(S.deckId, qv, av);
        if (more) { q.value = ''; a.value = ''; q.focus(); toast('success', 'Đã thêm thẻ'); } else { m.close(); toast('success', 'Đã lưu thẻ'); }
      } catch (e) { toast('error', 'Lưu thất bại', e.message); }
    };
    $('#fcOk', m.el).onclick = function () { save(false); }; var nx = $('#fcNext', m.el); if (nx) nx.onclick = function () { save(true); };
    m.el.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(!c); } });
  }

  /* ---------- NHẬP FILE ---------- */
  var TPL = [['Câu hỏi', 'Đáp án'], ['GDP là viết tắt của cụm từ nào?', 'Gross Domestic Product (Tổng sản phẩm quốc nội)'], ['Thủ đô của Việt Nam là gì?', 'Hà Nội']];
  function downloadTpl(type) {
    if (type === 'xlsx') {
      if (typeof XLSX === 'undefined') return toast('error', 'Thiếu thư viện Excel');
      var ws = XLSX.utils.aoa_to_sheet(TPL); ws['!cols'] = [{ wch: 50 }, { wch: 60 }];
      var wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'Flashcard'); XLSX.writeFile(wb, 'mau-flashcard.xlsx');
    } else {
      var csv = '\uFEFF' + TPL.map(function (r) { return r.map(function (v) { return '"' + v.replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
      var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'mau-flashcard.csv'; a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1500);
    }
  }
  function parseFile(file) {
    return new Promise(function (res, rej) {
      if (typeof XLSX === 'undefined') return rej(new Error('Thiếu thư viện đọc Excel (SheetJS)'));
      var csv = /\.(csv|txt)$/i.test(file.name);
      if (!csv && !/\.xlsx?$/i.test(file.name)) return rej(new Error('Chỉ hỗ trợ file .xlsx, .xls hoặc .csv'));
      if (file.size > 5 * 1048576) return rej(new Error('File quá lớn (tối đa 5MB)'));
      var r = new FileReader(); r.onerror = function () { rej(new Error('Không đọc được file')); };
      r.onload = function () {
        try {
          var wb = csv ? XLSX.read(r.result, { type: 'string' }) : XLSX.read(new Uint8Array(r.result), { type: 'array' });
          var rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: false });
          if (rows.length && /câu hỏi|cau hoi|question|mặt trước|front/i.test(String(rows[0][0]))) rows.shift();
          var ok = [], bad = 0;
          rows.forEach(function (x) {
            var q = String(x[0] == null ? '' : x[0]).trim(), a = String(x[1] == null ? '' : x[1]).trim();
            if (!q && !a) return; if (!q || !a) { bad++; return; } ok.push([q.slice(0, 1000), a.slice(0, 2000)]);
          });
          if (ok.length > 2000) { bad += ok.length - 2000; ok = ok.slice(0, 2000); }
          res({ rows: ok, bad: bad });
        } catch (e) { rej(new Error('File không đúng định dạng: ' + e.message)); }
      };
      csv ? r.readAsText(file, 'UTF-8') : r.readAsArrayBuffer(file);
    });
  }
  function openImport(deckId) {
    var d = deckId ? S.decks.get(deckId) : null, parsed = null, fname = '';
    var m = modal('<h3><i class="fa-solid fa-file-import"></i> Nhập hàng loạt</h3>' +
      '<div class="fc-note"><b>Cách làm:</b> ① Tải file mẫu → ② điền <b>Câu hỏi</b> (cột A) và <b>Đáp án</b> (cột B), mỗi dòng 1 thẻ → ③ chọn file bên dưới và xem trước. Tối đa 2000 thẻ/lần.</div>' +
      '<div class="fc-row" style="margin-bottom:12px"><button class="btn btn-outline btn-sm" id="fcTx"><i class="fa-solid fa-file-excel"></i> Tải mẫu Excel</button><button class="btn btn-outline btn-sm" id="fcTc"><i class="fa-solid fa-file-csv"></i> Tải mẫu CSV</button></div>' +
      (d ? '<div class="fc-f"><label>Nhập vào bộ thẻ</label><b>' + esc(d.name) + '</b></div>' : deckFields()) +
      '<div class="fc-f"><label>Chọn file đã điền (.xlsx, .xls, .csv)</label><input type="file" id="fcFile" accept=".xlsx,.xls,.csv"></div><div id="fcPrev"></div>' +
      '<div class="fc-actions"><button class="btn btn-outline" id="fcNo">Hủy</button><button class="btn btn-primary" id="fcGo" disabled><i class="fa-solid fa-cloud-arrow-up"></i> Nhập</button></div>', true);
    $('#fcNo', m.el).onclick = m.close; $('#fcTx', m.el).onclick = function () { downloadTpl('xlsx'); }; $('#fcTc', m.el).onclick = function () { downloadTpl('csv'); };
    var prev = $('#fcPrev', m.el), go = $('#fcGo', m.el);
    $('#fcFile', m.el).onchange = async function () {
      var f = this.files[0]; parsed = null; go.disabled = true; if (!f) return;
      fname = f.name.replace(/\.[^.]+$/, ''); prev.innerHTML = '<div class="fc-path"><i class="fa-solid fa-spinner fa-spin"></i> Đang đọc file...</div>';
      try {
        parsed = await parseFile(f);
        if (!parsed.rows.length) { prev.innerHTML = '<div class="fc-banner">Không tìm thấy dòng hợp lệ nào. Kiểm tra lại cột A (câu hỏi) và cột B (đáp án).</div>'; return; }
        prev.innerHTML = '<div class="fc-note" style="margin:0 0 6px"><b>' + parsed.rows.length + '</b> thẻ hợp lệ' + (parsed.bad ? ' · bỏ qua <b>' + parsed.bad + '</b> dòng thiếu dữ liệu' : '') + '. Xem trước ' + Math.min(8, parsed.rows.length) + ' thẻ đầu:</div>' +
          '<div class="fc-prev"><table><tr><th>#</th><th>Câu hỏi</th><th>Đáp án</th></tr>' + parsed.rows.slice(0, 8).map(function (r, i) { return '<tr><td>' + (i + 1) + '</td><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td></tr>'; }).join('') + '</table></div>';
        go.disabled = false;
      } catch (e) { prev.innerHTML = '<div class="fc-banner">' + esc(e.message) + '</div>'; }
    };
    go.onclick = async function () {
      if (!parsed) return; var id = deckId;
      var v = d ? null : readDeck(m.el); if (v && !v.name) v.name = fname || 'Bộ thẻ nhập từ file';
      go.disabled = true;
      try {
        if (!id) id = await saveDeck(v);
        await importRows(id, parsed.rows, function (n) { go.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ' + n + '/' + parsed.rows.length; });
        m.close(); toast('success', 'Đã nhập ' + parsed.rows.length + ' thẻ'); if (!deckId) openDeck(id);
      } catch (e) { toast('error', 'Nhập thất bại', e.message); go.disabled = false; go.innerHTML = '<i class="fa-solid fa-cloud-arrow-up"></i> Nhập'; }
    };
  }

  /* ---------- SỰ KIỆN ---------- */
  function wireRoot() {
    var root = $('#fcRoot'); if (!root || root.__wired) return; root.__wired = true;
    root.addEventListener('click', function (e) {
      var t = e.target, el;
      if ((el = t.closest('[data-lv]'))) return rate(+el.dataset.lv);
      if ((el = t.closest('[data-game]'))) { if (!el.disabled) startGame(el.dataset.game); return; }
      if ((el = t.closest('[data-g]'))) return play(el.dataset.g, el);
      if ((el = t.closest('[data-mode]'))) { if (el.disabled) return; return startStudy(el.dataset.mode); }
      if ((el = t.closest('[data-study]'))) { e.stopPropagation(); return openDeck(el.dataset.study, 'auto'); }
      if ((el = t.closest('[data-dedit]'))) { e.stopPropagation(); return openDeckForm(el.dataset.dedit); }
      if ((el = t.closest('[data-ddel]'))) {
        e.stopPropagation(); var d = S.decks.get(el.dataset.ddel); if (!d) return;
        return confirmBox('Xóa bộ thẻ?', '"' + d.name + '" và toàn bộ thẻ bên trong sẽ bị xóa vĩnh viễn.', function () { deleteDeck(d.id).then(function () { toast('success', 'Đã xóa', d.name); }).catch(function (er) { toast('error', 'Xóa thất bại', er.message); }); });
      }
      if ((el = t.closest('[data-cedit]'))) return openCardForm(el.dataset.cedit);
      if ((el = t.closest('[data-cdel]'))) { var id = el.dataset.cdel; return confirmBox('Xóa thẻ?', 'Thẻ này sẽ bị xóa vĩnh viễn.', function () { cRef(S.deckId).doc(id).delete().catch(function (er) { toast('error', 'Xóa thất bại', er.message); }); }); }
      if ((el = t.closest('[data-open]'))) return openDeck(el.dataset.open);
      if ((el = t.closest('[data-act]'))) {
        var a = el.dataset.act;
        if (a === 'flip') flip(); else if (a === 'back') goList();
        else if (a === 'newdeck') openDeckForm(); else if (a === 'importnew') openImport(null);
        else if (a === 'importdeck') openImport(S.deckId); else if (a === 'addcard') openCardForm();
        else if (a === 'exit') { S.view = 'deck'; S.sess = null; render(); }
        else if (a === 'queue') SRS.start();
        else if (a === 'report') openReport();
      }
    });
    root.addEventListener('input', function (e) {
      if (e.target.id === 'fcQ') { S.f.q = e.target.value; drawGrid(); }
      else if (e.target.id === 'fcCQ') { S.cq = e.target.value; paintDeck(); }
    });
    root.addEventListener('change', function (e) {
      var id = e.target.id;
      if (id === 'fcSubj') { S.f.subject = e.target.value; S.f.topic = ''; renderList(); }
      else if (id === 'fcTopic') { S.f.topic = e.target.value; renderList(); }
      else if (id === 'fcShuf') S.shuffle = e.target.checked;
    });
  }
  // Phím tắt khi học: Space/Enter lật · 1-4 chấm (Quên / Khó / Tốt / Dễ)
  document.addEventListener('keydown', function (e) {
    if (!S.sess || S.view !== 'study') return;
    var v = $('#view-flashcard'); if (!v || !v.classList.contains('active')) return;
    var t = e.target; if (e.ctrlKey || e.metaKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === ' ' || e.key === 'Enter') { if (t && t.tagName === 'BUTTON') return; e.preventDefault(); flip(); }
    else if (S.sess.flipped) { var n = parseInt(e.key, 10), ks = S.sess.keys || []; if (n >= 1 && n <= ks.length) { e.preventDefault(); rate(ks[n - 1]); } }
  });

  /* ---------- MÓC VÀO VÒNG ĐỜI CÓ SẴN ---------- */
  function hook() {
    var ui = Env.ui();
    if (ui && !ui.__fcWrapped) {
      ui.__fcWrapped = true; ui.titles = ui.titles || {};
      ui.titles.flashcard = ['Flashcard', 'Tạo thẻ ghi nhớ, lật thẻ và ôn tập đúng lúc theo lịch SM-2'];
      var orig = ui.navigate.bind(ui);
      ui.navigate = function (view) {
        var r = orig(view);
        if (view === 'flashcard') { start(); wireRoot(); render(); }
        return r;
      };
    }
    try {
      if (typeof CloudSync !== 'undefined' && CloudSync && !CloudSync.__fcWrapped) {
        CloudSync.__fcWrapped = true; var t = CloudSync.teardown.bind(CloudSync);
        CloudSync.teardown = function () { stop(); return t(); };
      }
    } catch (e) { }
  }

  function init() { css(); gameCss(); injectDom(); wireRoot(); hook(); registerSrs(); }
  window.addEventListener('srs:change', function () { if (S.view === 'list') paintQueue(); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  window.Flashcard = { open: function () { var u = Env.ui(); if (u) u.navigate('flashcard'); } };
})();
