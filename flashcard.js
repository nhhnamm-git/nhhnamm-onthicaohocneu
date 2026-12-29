/* ============================================================================
   flashcard.js — Flashcard (bộ từ vựng Công khai / Riêng tư, SM-2, phát âm,
   trò chơi, lịch sử học cho Admin)
   ----------------------------------------------------------------------------
   Nạp trong index.html: <script src="srs.js"></script> rồi <script src="flashcard.js"></script>
   Phải publish file firestore.rules đi kèm.

   DỮ LIỆU
     flashDecks/{deckId}                 { name, subject, topic, visibility:'public'|'private',
                                           ownerUid, ownerEmail, ownerName, byAdmin, total, createdAt, updatedAt }
     flashDecks/{deckId}/cards/{cardId}  { q, a, ex, audio, ca }
     users/{uid}/flashProgress/{deckId}  { deckId, cards: { cardId: "ef|iv|rp|due|lps|lt" }, updatedAt }
     flashStats/{uid}                    tổng hợp từng học viên
     flashSessions/{id}                  từng lần học
   Dữ liệu cũ users/{uid}/flashDecks được sao chép 1 lần sang bộ Riêng tư (giữ nguyên tiến độ,
   không xoá bản gốc).
   ========================================================================== */
(function () {
  'use strict';
  if (window.Flashcard) return;
  if (!window.SRS) { console.error('[Flashcard] Thiếu srs.js (phải nạp trước flashcard.js).'); return; }
  var SRS = window.SRS;

  /* ====================== 1) TIỆN ÍCH ====================== */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var norm = function (s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd'); };
  var uniq = function (a) { var o = {}; a.forEach(function (x) { if (x) o[x] = 1; }); return Object.keys(o).sort(function (x, y) { return x.localeCompare(y, 'vi'); }); };
  var shuffle = function (a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; } return a; };
  var Env = {
    db: function () { try { if (typeof fbDb !== 'undefined' && fbDb) return fbDb; } catch (e) { } return window.fbDb || null; },
    auth: function () { try { if (typeof fbAuth !== 'undefined' && fbAuth) return fbAuth; } catch (e) { } return window.fbAuth || null; },
    ui: function () { try { if (typeof UIManager !== 'undefined' && UIManager) return UIManager; } catch (e) { } return window.UIManager || null; },
    user: function () { var a = this.auth(); return (a && a.currentUser) || null; }
  };
  var isAdmin = function () { try { return !!AuthManager.isAdmin(); } catch (e) { return false; } };
  var FV = function () { return firebase.firestore.FieldValue; };
  var db = function () { return Env.db(); };
  function toast(type, t, m) { var u = Env.ui(); if (u && u.toast) u.toast(type, t, m || ''); }
  function confirmBox(t, m, ok) { var u = Env.ui(); if (u && u.confirm) u.confirm(t, m, ok); else if (confirm(t + '\n' + m)) ok(); }
  var dayKey = function (d) { d = d || new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); };
  var dur = function (s) { s = Math.round(s || 0); var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ' giờ ' : '') + (h || m ? m + ' phút' : s + ' giây'); };
  var fmtTime = function (iso) { return iso ? new Date(iso).toLocaleString('vi-VN') : ''; };
  function who() {
    var u = Env.user();
    return { uid: u.uid, email: u.email || '', displayName: u.displayName || String(u.email || '').split('@')[0], photoURL: u.photoURL || '' };
  }

  var LV = { 0: ['Mới', '#8fa9c4'], 1: ['Chưa thuộc', 'var(--danger,#ef4444)'], 2: ['Hơi nhớ', 'var(--warning,#f59e0b)'], 3: ['Đã thuộc', 'var(--success,#16c784)'] };
  var MODES = { browse: 'Lật thẻ', due: 'Ôn đến hạn', 'new': 'Học thẻ mới', free: 'Ôn tự do', queue: 'Hàng đợi ôn tập', quiz: 'Trắc nghiệm', match: 'Ghép cặp', type: 'Gõ từ', scramble: 'Xếp chữ' };

  /* ====================== 2) PHÁT ÂM ====================== */
  var VI = /[ăâđêôơưàảãáạằẳẵắặầẩẫấậèẻẽéẹềểễếệìỉĩíịòỏõóọồổỗốộờởỡớợùủũúụừửữứựỳỷỹýỵ]/i;
  var audioEl = null;
  function speak(text, url) {
    if (url && /^https:\/\//i.test(url)) {
      if (audioEl) audioEl.pause();
      audioEl = new Audio(url);
      audioEl.play().catch(function () { speak(text); });
      return;
    }
    if (!('speechSynthesis' in window)) return toast('warn', 'Trình duyệt không hỗ trợ phát âm');
    var t = String(text || '').replace(/\/[^/]*\/|\[[^\]]*\]|\([^)]*\)/g, ' ').trim() || String(text || '');
    var u = new SpeechSynthesisUtterance(t);
    u.lang = /[\u3040-\u30ff]/.test(t) ? 'ja-JP' : /[\uac00-\ud7af]/.test(t) ? 'ko-KR' : /[\u4e00-\u9fff]/.test(t) ? 'zh-CN' : VI.test(t) ? 'vi-VN' : 'en-US';
    var v = speechSynthesis.getVoices().filter(function (x) { return x.lang.replace('_', '-') === u.lang; })[0];
    if (v) u.voice = v;
    u.rate = 0.92;
    speechSynthesis.cancel(); speechSynthesis.speak(u);
  }
  var pref = {
    get: function (k, d) { try { var v = localStorage.getItem('fc_' + k); return v === null ? d : v === '1'; } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('fc_' + k, v ? '1' : '0'); } catch (e) { } }
  };

  /* ====================== 3) STATE + DỮ LIỆU ====================== */
  var S = {
    started: false, uid: null, pub: new Map(), mine: new Map(), prog: new Map(), unsubs: [], ready: null,
    view: 'list', deckId: null, cards: [], unCards: null, tab: 'all', f: { q: '', subject: '', topic: '' }, cq: '',
    sess: null, game: null, pending: null, cache: new Map(), learned: null,
    autoSpeak: pref.get('speak', false), shuffle: pref.get('shuffle', true)
  };
  var decksCol = function () { return db().collection('flashDecks'); };
  var cardsCol = function (id) { return decksCol().doc(id).collection('cards'); };
  var progCol = function () { return db().collection('users').doc(S.uid).collection('flashProgress'); };
  var allDecks = function () { var m = new Map(S.pub); S.mine.forEach(function (v, k) { m.set(k, v); }); return m; };
  var getDeck = function (id) { return S.mine.get(id) || S.pub.get(id); };
  var canManage = function (d) { return !!d && (d.ownerUid === S.uid || (isAdmin() && d.visibility === 'public')); };

  function onErr(err) {
    console.error('[Flashcard]', err);
    var r = $('#fcRoot');
    if (err && err.code === 'permission-denied' && r && !$('#fcPerm')) r.insertAdjacentHTML('afterbegin', '<div id="fcPerm" class="fc-banner"><b>Firestore từ chối quyền truy cập.</b> Hãy publish file firestore.rules mới rồi tải lại trang.</div>');
  }

  function start() {
    if (S.started) return;
    var u = Env.user(); if (!u || !db()) return;
    S.started = true; S.uid = u.uid;
    function listen(q, apply) {
      return new Promise(function (res) {
        S.unsubs.push(q.onSnapshot(function (s) { apply(s); res(); schedule(); }, function (e) { res(); onErr(e); }));
      });
    }
    var toMap = function (s) { return new Map(s.docs.map(function (d) { return [d.id, Object.assign({ id: d.id }, d.data())]; })); };
    S.ready = Promise.all([
      listen(decksCol().where('visibility', '==', 'public'), function (s) { S.pub = toMap(s); }),
      listen(decksCol().where('ownerUid', '==', S.uid), function (s) { S.mine = toMap(s); }),
      listen(progCol(), function (s) { S.prog = new Map(s.docs.map(function (d) { return [d.id, d.data().cards || {}]; })); })
    ]);
    db().collection('flashStats').doc(S.uid).get().then(function (s) {
      S.learned = Object.assign({}, (s.exists && s.data().learned) || {}, S.learned || {});
    }).catch(function (e) { console.warn('[Flashcard] flashStats', e); });
    migrateOld().catch(function (e) { console.warn('[Flashcard] chuyển dữ liệu cũ', e); });
  }
  function stop() {
    endSession();
    S.unsubs.forEach(function (f) { try { f(); } catch (e) { } }); S.unsubs = [];
    if (S.unCards) { S.unCards(); S.unCards = null; }
    S.started = false; S.uid = null; S.ready = null; S.pub = new Map(); S.mine = new Map(); S.prog = new Map(); S.cache = new Map();
    S.cards = []; S.view = 'list'; S.deckId = null; S.sess = null; S.game = null; S.learned = null;
  }

  /* ====================== 4) TIẾN ĐỘ SM-2 ====================== */
  var encode = function (x) { return [x.ef, x.iv, x.rp, x.due, x.lps || 0, x.lt || 0].join('|'); };
  function decode(s) {
    if (!s) return null;
    var a = String(s).split('|').map(Number);
    return { ef: a[0] || 2.5, iv: a[1] || 0, rp: a[2] || 0, due: a[3] || 0, lps: a[4] || 0, lt: a[5] || 0 };
  }
  function eff(deckId, card) {
    var x = decode((S.prog.get(deckId) || {})[card.id]);
    if (!x) return { st: { ef: 2.5, iv: 0, rp: 0 }, due: (card.ca || 0) - 1e13, isNew: true, lps: 0 };
    return { st: { ef: x.ef, iv: x.iv, rp: x.rp }, due: x.due, isNew: false, lps: x.lps };
  }
  var lvOf = function (deckId, c) { var e = eff(deckId, c); return SRS.levelOf(e.st, e.isNew); };
  function deckStats(d) {
    var m = 0, due = 0, seen = 0, t = SRS.today(), p = S.prog.get(d.id) || {};
    Object.keys(p).forEach(function (k) { var x = decode(p[k]); if (!x) return; seen++; if (x.rp && x.iv >= 21) m++; if (x.due <= t) due++; });
    var total = d.total || 0;
    return { mastered: Math.min(m, total), due: due, seen: Math.min(seen, total), pct: total ? Math.round(Math.min(m, total) / total * 100) : 0 };
  }
  function saveProgress(deckId, cardId, ns) {
    var val = encode(Object.assign({ lt: Date.now() }, ns)), map = Object.assign({}, S.prog.get(deckId));
    map[cardId] = val; S.prog.set(deckId, map);
    var patch = {}; patch[cardId] = val;
    return progCol().doc(deckId).set({ deckId: deckId, cards: patch, updatedAt: Date.now() }, { merge: true });
  }

  /* ---------- chuyển bộ thẻ kiểu cũ ---------- */
  async function migrateOld() {
    var old = db().collection('users').doc(S.uid).collection('flashDecks'), snap = await old.get(), me = who();
    for (var i = 0; i < snap.docs.length; i++) {
      var d = snap.docs[i], x = d.data(); if (x.migrated) continue;
      var cards = (await d.ref.collection('cards').get()).docs, ref = decksCol().doc(d.id);
      await ref.set({ name: x.name || 'Bộ thẻ', subject: x.subject || '', topic: x.topic || '', visibility: 'private', ownerUid: me.uid, ownerEmail: me.email, ownerName: me.displayName, byAdmin: isAdmin(), total: cards.length, createdAt: x.createdAt || Date.now(), updatedAt: x.updatedAt || Date.now() });
      var prog = {}, t = SRS.today();
      for (var j = 0; j < cards.length; j += 400) {
        var b = db().batch();
        cards.slice(j, j + 400).forEach(function (c) {
          var v = c.data();
          b.set(ref.collection('cards').doc(c.id), { q: v.q || '', a: v.a || '', ex: '', audio: '', ca: v.ca || Date.now() });
          if (v.due !== undefined && v.due > 0) prog[c.id] = encode({ ef: v.ef || 2.5, iv: v.iv || 0, rp: v.rp || 0, due: v.due, lps: v.lps, lt: v.lt });
          else if (v.due === undefined && v.lv) prog[c.id] = encode({ ef: 2.5, iv: v.lv === 1 ? 1 : v.lv === 2 ? 3 : 7, rp: v.lv === 1 ? 0 : v.lv - 1, due: t, lt: v.lt });
        });
        await b.commit();
      }
      if (Object.keys(prog).length) await progCol().doc(d.id).set({ deckId: d.id, cards: prog, updatedAt: Date.now() }, { merge: true });
      await d.ref.update({ migrated: true });
    }
  }

  /* ---------- quản lý bộ thẻ / thẻ ---------- */
  function saveDeck(v, id) {
    var data = { name: v.name, subject: v.subject, topic: v.topic, visibility: v.visibility, updatedAt: Date.now() };
    if (id) return decksCol().doc(id).update(data).then(function () { return id; });
    var me = who(), ref = decksCol().doc();
    Object.assign(data, { ownerUid: me.uid, ownerEmail: me.email, ownerName: me.displayName, byAdmin: isAdmin(), total: 0, createdAt: Date.now() });
    return ref.set(data).then(function () { return ref.id; });
  }
  function touchDeck(id, delta) {
    S.cache.delete(id);
    var p = { updatedAt: Date.now() }; if (delta) p.total = FV().increment(delta);
    return decksCol().doc(id).update(p);
  }
  async function deleteDeck(id) {
    for (;;) {
      var sn = await cardsCol(id).limit(400).get(); if (sn.empty) break;
      var b = db().batch(); sn.docs.forEach(function (d) { b.delete(d.ref); }); await b.commit();
    }
    await decksCol().doc(id).delete();
    await progCol().doc(id).delete().catch(function () { });
  }
  async function addCard(deckId, v) { await cardsCol(deckId).add(Object.assign({ ca: Date.now() }, v)); await touchDeck(deckId, 1); }
  async function importRows(deckId, rows, onProg) {
    var base = Date.now();
    for (var i = 0; i < rows.length; i += 400) {
      var b = db().batch(), part = rows.slice(i, i + 400);
      part.forEach(function (r, k) { b.set(cardsCol(deckId).doc(), { q: r[0], a: r[1], ex: r[2], audio: r[3], ca: base + i + k }); });
      await b.commit(); await touchDeck(deckId, part.length);
      if (onProg) onProg(i + part.length);
    }
  }
  async function loadCards(d) {
    var c = S.cache.get(d.id);
    if (c && c.at === d.updatedAt) return c.list;
    var list = (await cardsCol(d.id).orderBy('ca', 'asc').get()).docs.map(function (x) { return Object.assign({ id: x.id }, x.data()); });
    S.cache.set(d.id, { at: d.updatedAt, list: list });
    return list;
  }
  function openDeck(id, thenBrowse) {
    if (S.unCards) { S.unCards(); S.unCards = null; }
    endSession();
    S.view = 'deck'; S.deckId = id; S.cards = []; S.cq = ''; S.pending = thenBrowse || null; S.sess = null;
    render();
    S.unCards = cardsCol(id).orderBy('ca', 'asc').onSnapshot(function (s) {
      S.cards = s.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
      // tự sửa bộ đếm nếu lệch (chỉ người có quyền quản lý)
      var d = getDeck(id);
      if (d && canManage(d) && !s.metadata.hasPendingWrites && !s.metadata.fromCache && d.total !== S.cards.length) decksCol().doc(id).update({ total: S.cards.length }).catch(function () { });
      if (S.pending) { var m = S.pending; S.pending = null; startStudy(m); return; }
      if (S.view === 'deck') paintDeck();
    }, onErr);
  }
  function goList() {
    if (S.unCards) { S.unCards(); S.unCards = null; }
    endSession(); S.view = 'list'; S.deckId = null; S.cards = []; S.sess = null; S.game = null; render();
  }

  /* ====================== 5) LỊCH SỬ TỪNG LẦN HỌC ====================== */
  var L = null, lastInput = Date.now();
  function startSession(mode, deck) {
    endSession();
    var priv = !!deck && deck.visibility === 'private';
    L = {
      ref: db().collection('flashSessions').doc(), mode: mode, deckId: deck ? deck.id : '', deckName: deck ? deck.name : 'Nhiều bộ thẻ',
      priv: priv, startedAt: new Date().toISOString(), sec: 0, sent: 0, reviewed: 0, remembered: 0, forgot: 0, words: {}, learned: {}, dirty: true, lastAct: Date.now(), counted: false
    };
  }
  // Ghi nhận 1 thẻ đã ôn. Bộ riêng tư: KHÔNG lưu nội dung từ vào lịch sử (Admin không đọc được từ).
  function record(card, ok, deckId) {
    if (!L) return;
    var d = getDeck(deckId || S.deckId), priv = !d || d.visibility === 'private';
    L.reviewed++; if (ok === true) L.remembered++; if (ok === false) L.forgot++;
    L.lastAct = Date.now(); L.dirty = true;
    if (!priv) L.words[card.id] = String(card.q).slice(0, 80);
    if (ok !== null) {
      var w = { q: priv ? '' : String(card.q).slice(0, 80), m: lvOf(deckId || S.deckId, card) === 3 ? 1 : 0 };
      L.learned[card.id] = w; if (S.learned) S.learned[card.id] = w;
    }
  }
  function flush() {
    var u = Env.user(), s = L;
    if (!u || !s || !s.dirty || (!s.sec && !s.reviewed)) return;
    s.dirty = false;
    var me = who(), delta = s.sec - s.sent, learned = s.learned, now = new Date().toISOString();
    s.sent = s.sec; s.learned = {};
    s.ref.set({
      uid: me.uid, email: me.email, displayName: me.displayName, deckId: s.deckId, deckName: s.deckName, mode: s.mode,
      startedAt: s.startedAt, endedAt: now, durationSec: s.sec, reviewed: s.reviewed, remembered: s.remembered, forgot: s.forgot,
      words: Object.keys(s.words).slice(0, 300).map(function (k) { return s.words[k]; })
    }).catch(function (e) { console.warn('[Flashcard] lưu phiên học', e); });
    var days = {}; days[dayKey()] = FV().increment(delta);
    var st = Object.assign({ totalSec: FV().increment(delta), days: days, lastStudyAt: now }, me);
    if (!s.counted) { s.counted = true; st.sessions = FV().increment(1); }
    if (Object.keys(learned).length) st.learned = learned;
    db().collection('flashStats').doc(me.uid).set(st, { merge: true }).catch(function (e) { console.warn('[Flashcard] flashStats', e); });
    var lb = Object.assign({ flashTimeSec: FV().increment(delta) }, me);
    if (S.learned) lb.flashWords = Object.keys(S.learned).length;
    db().collection('leaderboard').doc(me.uid).set(lb, { merge: true }).catch(function (e) { console.warn('[Flashcard] leaderboard', e); });
  }
  function endSession() { flush(); L = null; }
  ['pointerdown', 'keydown', 'pointermove', 'touchstart'].forEach(function (ev) { document.addEventListener(ev, function () { lastInput = Date.now(); }, { passive: true }); });
  setInterval(function () {
    if (!L) return;
    var v = $('#view-flashcard');
    if (L.mode === 'queue') { if (Date.now() - L.lastAct > 120000) return endSession(); }
    else if (!v || !v.classList.contains('active')) return flush();
    if (!document.hidden && Date.now() - lastInput < 60000) { L.sec++; L.dirty = true; if (L.sec % 15 === 0) flush(); }
  }, 1000);
  document.addEventListener('visibilitychange', function () { if (document.hidden) flush(); });
  window.addEventListener('pagehide', flush);

  /* ====================== 6) PROVIDER CHO HÀNG ĐỢI SRS ====================== */
  function registerSrs() {
    SRS.registerProvider('flash', {
      label: 'Flashcard',
      // Gồm bộ của mình + bộ công khai đã từng học
      fetchDue: async function (o) {
        start(); if (!S.ready) return [];
        await S.ready;
        var decks = Array.from(allDecks().values()).filter(function (d) { return d.ownerUid === S.uid || S.prog.has(d.id); });
        var due = [], news = [];
        for (var i = 0; i < decks.length; i++) {
          var d = decks[i], st = deckStats(d);
          if (!st.due && !(o.newLimit > news.length && st.seen < (d.total || 0))) continue;
          var list = await loadCards(d);
          list.forEach(function (c) {
            var e = eff(d.id, c);
            var item = { key: 'fc:' + d.id + ':' + c.id, deckId: d.id, id: c.id, st: e.st, due: e.due, isNew: e.isNew, lps: e.lps, card: c, data: { q: c.q, a: c.a, deckName: d.name } };
            if (e.isNew) news.push(item); else if (e.due <= o.today) due.push(item);
          });
        }
        news.sort(function (x, y) { return x.due - y.due; });
        return due.concat(news.slice(0, Math.max(0, o.newLimit)));
      },
      save: function (item, ns, q) {
        if (!L || L.mode !== 'queue') startSession('queue', null);
        return saveProgress(item.deckId, item.id, ns).then(function () { record(item.card, q >= 3, item.deckId); flush(); });
      }
    });
  }

  /* ====================== 7) GIAO DIỆN: DANH SÁCH ====================== */
  function css() {
    if ($('#fcStyles')) return;
    var s = document.createElement('style'); s.id = 'fcStyles';
    s.textContent = [
      '.fc-banner{background:rgba(239,68,68,.1);border:1px solid rgba(239,68,68,.4);color:var(--danger);border-radius:12px;padding:12px 16px;font-size:13px;margin-bottom:14px}',
      '.fc-bar,.fc-row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}.fc-bar{margin-bottom:14px}.fc-between{justify-content:space-between}.fc-center{justify-content:center}',
      '.fc-search{flex:1 1 220px;display:flex;align-items:center;gap:8px;background:var(--card-bg);border:1.5px solid var(--card-border);border-radius:12px;padding:9px 14px}.fc-search input{border:0;background:transparent;outline:0;width:100%;color:var(--text-main)}',
      '.fc-tabs{margin-bottom:12px}.fc-tabs button{padding:8px 15px;border-radius:20px;border:1.5px solid var(--card-border);background:var(--card-bg);font-size:12.5px;font-weight:700;color:var(--text-muted)}.fc-tabs button.on{background:var(--accent);border-color:transparent;color:#fff}',
      '.fc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:16px}',
      '.fc-deck{padding:16px;display:flex;flex-direction:column;gap:9px;cursor:pointer}.fc-deck h4{font-size:15px;font-weight:800;word-break:break-word}',
      '.fc-path{font-size:12px;color:var(--text-muted)}.fc-meta{display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);gap:8px}',
      '.fc-badge{font-size:10.5px;font-weight:800;padding:2px 9px;border-radius:20px;background:rgba(20,120,212,.12);color:var(--accent)}',
      '.fc-head{padding:18px;margin-bottom:14px}.fc-head h3{font-size:18px;font-weight:800}',
      '.fc-item{display:flex;gap:10px;align-items:flex-start;padding:12px 14px;margin-bottom:8px}.fc-item .t{flex:1;min-width:0;font-size:13.5px;line-height:1.5;white-space:pre-wrap;word-break:break-word}.fc-item .t b{display:block}',
      '.fc-tag{font-size:10.5px;font-weight:800;padding:3px 9px;border-radius:20px;color:#fff;white-space:nowrap}',
      '.fc-study{max-width:680px;margin:0 auto}.fc-scene{perspective:1400px;margin:16px 0}',
      '.fc-card{position:relative;height:320px;transform-style:preserve-3d;transition:transform .5s;cursor:pointer}.fc-card.flip{transform:rotateY(180deg)}',
      '.fc-face{position:absolute;inset:0;backface-visibility:hidden;-webkit-backface-visibility:hidden;border-radius:22px;border:1.5px solid var(--card-border);background:var(--card-bg-solid);box-shadow:var(--shadow-md);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:40px 24px;text-align:center;overflow:auto}',
      '.fc-back{transform:rotateY(180deg)}.fc-txt{font-size:22px;font-weight:700;line-height:1.5;white-space:pre-wrap;word-break:break-word}.fc-ex{font-size:14px;color:var(--text-muted);font-style:italic;white-space:pre-wrap}',
      '.fc-say{width:40px;height:40px;border-radius:50%;background:rgba(20,120,212,.12);color:var(--accent);flex-shrink:0}',
      '.fc-rate{display:grid;gap:10px;opacity:.35;pointer-events:none}.fc-rate.on{opacity:1;pointer-events:auto}.fc-rate button{padding:12px 6px;border-radius:14px;font-weight:800;color:#fff}.fc-rate small{display:block;font-size:10.5px;opacity:.85}',
      '.fc-sum{text-align:center;padding:34px 20px}',
      '.fc-ov{position:fixed;inset:0;z-index:9000;background:rgba(3,19,36,.55);display:flex;align-items:center;justify-content:center;padding:16px}',
      '.fc-modal{background:var(--card-bg-solid);color:var(--text-main);border:1px solid var(--card-border);border-radius:20px;width:100%;max-width:520px;max-height:90vh;overflow:auto;padding:24px}.fc-modal.wide{max-width:860px}.fc-modal h3{font-size:17px;font-weight:800;margin-bottom:14px}',
      '.fc-f{margin-bottom:12px}.fc-f label{display:block;font-size:12px;font-weight:700;color:var(--text-muted);margin-bottom:5px}.fc-f input:not([type=file]),.fc-f textarea,.fc-f select,.fc-gin{width:100%;box-sizing:border-box;padding:9px 12px;border-radius:10px;border:1.5px solid var(--card-border);background:var(--card-bg-solid);color:var(--text-main);font:inherit}',
      '.fc-actions{display:flex;gap:10px;justify-content:flex-end;margin-top:16px;flex-wrap:wrap}',
      '.fc-tblw{overflow:auto;max-height:65vh}.fc-tbl{width:100%;border-collapse:collapse;font-size:13px}.fc-tbl th,.fc-tbl td{padding:8px;text-align:left;vertical-align:top;border-bottom:1px solid var(--card-border)}',
      '.fc-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:8px;margin-top:14px}.fc-tiles.one{grid-template-columns:1fr}.fc-tile{min-height:60px;padding:10px;border-radius:12px;border:2px solid var(--card-border);background:var(--card-bg-solid);color:var(--text-main);overflow-wrap:anywhere}.fc-tile.on{border-color:var(--accent)}.fc-tile.ok{border-color:#16c784}.fc-tile.no{border-color:#ef4444}',
      '.fc-gq{text-align:center;margin:16px 0;font-size:18px}.fc-gin{text-align:center;font-size:16px}',
      '@media(max-width:560px){.fc-card{height:280px}.fc-txt{font-size:18px}.fc-rate{grid-template-columns:repeat(2,1fr)!important}}'
    ].join('\n');
    document.head.appendChild(s);
  }
  var btn = function (act, icon, label, cls, extra) { return '<button class="btn ' + (cls || 'btn-outline') + ' btn-sm" data-act="' + act + '"' + (extra || '') + '><i class="fa-solid ' + icon + '"></i> ' + label + '</button>'; };
  var opts = function (list, cur, first) { return '<option value="">' + first + '</option>' + list.map(function (x) { return '<option value="' + esc(x) + '"' + (x === cur ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join(''); };
  var banner = function () { return $('#fcPerm') ? $('#fcPerm').outerHTML : ''; };

  function renderList() {
    var root = $('#fcRoot'), f = S.f, decks = Array.from(allDecks().values());
    var subjects = uniq(decks.map(function (d) { return d.subject; }));
    var topics = uniq(decks.filter(function (d) { return !f.subject || d.subject === f.subject; }).map(function (d) { return d.topic; }));
    root.innerHTML = banner() +
      '<div class="section-head"><div><h2><i class="fa-solid fa-clone"></i> Flashcard</h2><p>Lật thẻ, nghe phát âm và ôn đúng lúc theo lịch SM-2</p></div><div class="fc-row">' +
      (isAdmin() ? btn('report', 'fa-chart-column', 'Lịch sử học Flashcard') : '') + btn('importnew', 'fa-file-import', 'Upload bộ từ vựng') + btn('newdeck', 'fa-plus', 'Bộ thẻ mới', 'btn-primary') + '</div></div>' +
      '<div class="fc-row fc-tabs">' + [['all', 'Tất cả'], ['public', 'Công khai'], ['mine', 'Của tôi']].map(function (t) { return '<button data-tab="' + t[0] + '" class="' + (S.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('') + '</div>' +
      '<div class="fc-bar"><div class="fc-search"><i class="fa-solid fa-magnifying-glass"></i><input id="fcQ" placeholder="Tìm bộ thẻ..." value="' + esc(f.q) + '" autocomplete="off"></div>' +
      '<select class="select-box" id="fcSubj">' + opts(subjects, f.subject, 'Tất cả môn học') + '</select><select class="select-box" id="fcTopic">' + opts(topics, f.topic, 'Tất cả chủ đề') + '</select></div><div id="fcGrid"></div>';
    drawGrid();
  }
  function drawGrid() {
    var grid = $('#fcGrid'); if (!grid) return;
    var f = S.f, q = norm(f.q);
    var list = Array.from(allDecks().values()).filter(function (d) {
      return (S.tab !== 'public' || d.visibility === 'public') && (S.tab !== 'mine' || d.ownerUid === S.uid) &&
        (!f.subject || d.subject === f.subject) && (!f.topic || d.topic === f.topic) && (!q || norm([d.name, d.subject, d.topic, d.ownerName].join(' ')).indexOf(q) > -1);
    }).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); });
    grid.innerHTML = list.length ? '<div class="fc-grid">' + list.map(function (d) {
      var st = deckStats(d), priv = d.visibility === 'private';
      return '<div class="card fc-deck" data-open="' + d.id + '"><div class="fc-row fc-between"><span class="fc-badge"><i class="fa-solid ' + (priv ? 'fa-lock' : 'fa-globe') + '"></i> ' + (priv ? 'Riêng tư' : 'Công khai') + '</span><span class="fc-path">' + (d.ownerUid === S.uid ? 'Của bạn' : esc(d.ownerName) + (d.byAdmin ? ' · Admin' : '')) + '</span></div>' +
        '<h4>' + esc(d.name) + '</h4><div class="fc-path">' + ([d.subject, d.topic].filter(Boolean).map(esc).join(' › ') || 'Chưa phân loại') + '</div>' +
        '<div><div class="fc-meta"><span>' + (d.total || 0) + ' thẻ · đã học ' + st.seen + (st.due ? ' · ' + st.due + ' đến hạn' : '') + '</span><span>' + st.pct + '% thuộc</span></div><div class="progress-track" style="margin-top:6px"><div class="progress-fill" style="width:' + st.pct + '%"></div></div></div>' +
        '<div class="fc-row"><button class="btn btn-primary btn-sm" data-study="' + d.id + '"' + (d.total ? '' : ' disabled') + '><i class="fa-solid fa-play"></i> Học</button>' +
        (canManage(d) ? '<button class="btn btn-outline btn-sm" data-dedit="' + d.id + '" title="Sửa"><i class="fa-solid fa-pen"></i></button><button class="btn btn-ghost btn-sm" data-ddel="' + d.id + '" title="Xóa"><i class="fa-solid fa-trash"></i></button>' : '') + '</div></div>';
    }).join('') + '</div>' : '<div class="empty-state"><i class="fa-solid fa-clone"></i><p>Chưa có bộ thẻ phù hợp</p></div>';
  }

  /* ====================== 8) CHI TIẾT BỘ THẺ ====================== */
  function renderDeck() {
    $('#fcRoot').innerHTML = banner() + '<div id="fcHead"></div><div class="fc-bar"><div class="fc-search"><i class="fa-solid fa-magnifying-glass"></i><input id="fcCQ" placeholder="Tìm trong bộ thẻ..." value="' + esc(S.cq) + '" autocomplete="off"></div></div><div id="fcCards"></div>';
    paintDeck();
  }
  function paintDeck() {
    var d = getDeck(S.deckId), head = $('#fcHead'); if (!head) return;
    if (!d) return goList();
    var t = SRS.today(), total = S.cards.length, m = 0, dueN = 0, newN = 0, manage = canManage(d);
    S.cards.forEach(function (c) { var e = eff(d.id, c); if (e.isNew) newN++; else if (e.due <= t) dueN++; if (lvOf(d.id, c) === 3) m++; });
    var p = total ? Math.round(m / total * 100) : 0, nb = Math.min(newN, Math.max(1, SRS.cfg().newCards)), off = function (x) { return x ? '' : ' disabled'; };
    head.innerHTML = '<div class="card fc-head">' + btn('back', 'fa-arrow-left', 'Danh sách bộ thẻ') +
      '<h3 style="margin-top:10px">' + esc(d.name) + '</h3><div class="fc-path">' + (d.visibility === 'private' ? 'Riêng tư' : 'Công khai') + ' · ' + esc(d.ownerName) + ' · ' + ([d.subject, d.topic].filter(Boolean).map(esc).join(' › ') || 'Chưa phân loại') + '</div>' +
      '<div class="fc-meta" style="margin:12px 0 6px"><span>' + total + ' thẻ · ' + dueN + ' đến hạn · ' + newN + ' mới · ' + m + ' thuộc chắc</span><span>' + p + '%</span></div><div class="progress-track"><div class="progress-fill" style="width:' + p + '%"></div></div>' +
      '<div class="fc-row" style="margin-top:14px">' + btn('browse', 'fa-clone', 'Lật thẻ', 'btn-primary', off(total)) + btn('due', 'fa-rotate-left', 'Ôn đến hạn (' + dueN + ')', '', off(dueN)) +
      btn('new', 'fa-seedling', 'Học thẻ mới (' + nb + ')', '', off(newN)) + btn('free', 'fa-play', 'Ôn tự do', '', off(total)) +
      (manage ? btn('addcard', 'fa-plus', 'Thêm thẻ') + btn('importdeck', 'fa-file-import', 'Nhập file') + '<button class="btn btn-ghost btn-sm" data-dedit="' + d.id + '"><i class="fa-solid fa-pen"></i> Sửa bộ thẻ</button>' : '') + '</div>' +
      '<div class="fc-row" style="margin-top:10px"><b style="font-size:13px">Trò chơi:</b>' + ['quiz', 'match', 'type', 'scramble'].map(function (g) { return '<button class="btn btn-outline btn-sm" data-game="' + g + '"' + off(total) + '>' + MODES[g] + '</button>'; }).join('') + '</div></div>';
    var q = norm(S.cq), list = S.cards.filter(function (c) { return !q || norm(c.q + ' ' + c.a).indexOf(q) > -1; });
    $('#fcCards').innerHTML = list.length ? list.slice(0, 200).map(function (c) {
      var e = eff(d.id, c), l = LV[SRS.levelOf(e.st, e.isNew)] || LV[0];
      return '<div class="card fc-item"><button class="fc-say" data-say="' + c.id + '" title="Nghe"><i class="fa-solid fa-volume-high"></i></button><div class="t"><b>' + esc(c.q) + '</b>' + esc(c.a) + (c.ex ? '<div class="fc-ex">' + esc(c.ex) + '</div>' : '') +
        '<div class="fc-path">' + (e.isNew ? 'Chưa học' : 'Ôn lại: ' + SRS.dueLabel(e.due) + ' · khoảng cách ' + SRS.fmtIv(e.st.iv)) + '</div></div><span class="fc-tag" style="background:' + l[1] + '">' + l[0] + '</span>' +
        (manage ? '<button class="btn btn-outline btn-sm" data-cedit="' + c.id + '"><i class="fa-solid fa-pen"></i></button><button class="btn btn-ghost btn-sm" data-cdel="' + c.id + '"><i class="fa-solid fa-trash"></i></button>' : '') + '</div>';
    }).join('') + (list.length > 200 ? '<div class="fc-path">Hiển thị 200/' + list.length + ' thẻ — dùng ô tìm kiếm để lọc.</div>' : '')
      : '<div class="empty-state"><p>' + (total ? 'Không tìm thấy thẻ nào' : 'Bộ thẻ còn trống') + '</p></div>';
  }

  /* ====================== 9) HỌC THẺ ====================== */
  var cardById = function (id) { return S.cards.filter(function (c) { return c.id === id; })[0]; };
  function startStudy(mode) {
    var d = getDeck(S.deckId); if (!d) return goList();
    var t = SRS.today();
    var cards = S.cards.filter(function (c) {
      var e = eff(d.id, c);
      return mode === 'due' ? !e.isNew && e.due <= t : mode === 'new' ? e.isNew : true;
    });
    if (mode === 'new') cards = cards.slice(0, Math.max(1, SRS.cfg().newCards));
    if (!cards.length) { S.view = 'deck'; S.sess = null; render(); return toast('warn', 'Không có thẻ để học'); }
    var ids = (S.shuffle && mode !== 'new' ? shuffle(cards) : cards).map(function (c) { return c.id; });
    S.sess = { mode: mode, queue: ids, i: 0, seen: {}, total: ids.length, done: 0, flipped: false, stats: { fail: 0, hard: 0, good: 0, easy: 0 }, relearn: {}, keys: [] };
    S.view = 'study'; startSession(mode, d); render();
  }
  function face(c, back) {
    return '<div class="fc-face' + (back ? ' fc-back' : '') + '"><div class="fc-txt">' + esc(back ? c.a : c.q) + '</div>' + (back && c.ex ? '<div class="fc-ex">' + esc(c.ex) + '</div>' : '') +
      '<button class="fc-say" data-act="' + (back ? 'sayA' : 'sayQ') + '" title="Phát âm"><i class="fa-solid fa-volume-high"></i></button><span class="fc-path">' + (back ? 'Đáp án' : 'Bấm hoặc nhấn Space để lật') + '</span></div>';
  }
  var currentCard = function () { var s = S.sess; return s && cardById(s.queue[s.mode === 'browse' ? s.i : 0]); };
  function renderStudy() {
    var s = S.sess, d = getDeck(S.deckId);
    if (!s || !d) return renderSummary();
    var browse = s.mode === 'browse';
    if (!browse && !s.queue.length) return renderSummary();
    var c = currentCard();
    if (!c) { if (!s.queue.length) return renderSummary(); s.queue.splice(browse ? s.i : 0, 1); s.i = Math.min(s.i, Math.max(0, s.queue.length - 1)); return renderStudy(); }
    var e = eff(d.id, c), rl = !!s.relearn[c.id], done = browse ? s.i + 1 : s.done, total = browse ? s.queue.length : s.total, bottom;
    s.flipped = false;
    if (browse) {
      bottom = '<div class="fc-row fc-center">' + btn('prev', 'fa-chevron-left', 'Trước', '', s.i ? '' : ' disabled') + btn('flip', 'fa-rotate', 'Lật', 'btn-primary') +
        btn('next', 'fa-chevron-right', s.i === s.queue.length - 1 ? 'Kết thúc' : 'Tiếp') + '</div><div class="fc-row fc-center" style="margin-top:8px">' + btn('unknown', 'fa-xmark', 'Chưa nhớ (phím 1)') + btn('known', 'fa-check', 'Đã nhớ (phím 2)') + '</div>';
    } else {
      var rates = rl ? [[1, 'Quên', 'danger,#ef4444'], [4, 'Nhớ rồi', 'success,#16c784']] : [[1, 'Quên', 'danger,#ef4444'], [3, 'Khó', 'warning,#f59e0b'], [4, 'Tốt', 'success,#16c784'], [5, 'Dễ', 'accent,#1478d4']];
      s.keys = rates.map(function (r) { return r[0]; });
      bottom = '<div class="fc-rate" id="fcRate" style="grid-template-columns:repeat(' + rates.length + ',1fr)">' + rates.map(function (r, i) {
        var sub = s.mode === 'free' ? 'ôn tự do' : rl ? 'học lại' : SRS.fmtIv(SRS.preview(e.st, r[0]).iv);
        return '<button style="background:var(--' + r[2] + ')" data-lv="' + r[0] + '">' + r[1] + '<small>' + sub + ' · phím ' + (i + 1) + '</small></button>';
      }).join('') + '</div>';
    }
    $('#fcRoot').innerHTML = '<div class="fc-study"><div class="fc-row fc-between">' + btn('exit', 'fa-xmark', 'Thoát') + '<b style="font-size:13px">' + esc(d.name) + ' · ' + MODES[s.mode] + '</b></div>' +
      '<div class="fc-row fc-between fc-path" style="margin:10px 0"><label><input type="checkbox" id="fcShuf"' + (S.shuffle ? ' checked' : '') + '> Xáo trộn</label><label><input type="checkbox" id="fcAuto"' + (S.autoSpeak ? ' checked' : '') + '> Tự phát âm</label><span>' + done + '/' + total + '</span></div>' +
      '<div class="progress-track"><div class="progress-fill" style="width:' + Math.round(done / total * 100) + '%"></div></div>' +
      '<div class="fc-scene"><div class="fc-card" data-act="flip">' + face(c, false) + face(c, true) + '</div></div>' + bottom + '</div>';
    if (S.autoSpeak) speak(c.q, c.audio);
  }
  function flip() {
    var s = S.sess; if (!s || S.view !== 'study') return;
    s.flipped = !s.flipped;
    var c = $('.fc-card'), r = $('#fcRate');
    if (c) c.classList.toggle('flip', s.flipped);
    if (r) r.classList.toggle('on', s.flipped);
  }
  // Chế độ lật thẻ: chuyển qua lại; đánh dấu nhớ/chưa nhớ không đổi lịch SM-2
  function step(dir, ok) {
    var s = S.sess; if (!s || s.mode !== 'browse') return;
    var c = currentCard();
    if (c && ok !== undefined) { record(c, ok); s.stats[ok ? 'good' : 'fail']++; s.seen[c.id] = 1; }
    else if (c && dir > 0 && !s.seen[c.id]) { record(c, null); s.seen[c.id] = 1; }
    if (s.i + dir >= s.queue.length) return renderSummary();
    s.i = Math.max(0, s.i + dir); renderStudy();
  }
  function rate(qv) {
    var s = S.sess; if (!s || !s.flipped || s.mode === 'browse') return;
    var id = s.queue.shift(), c = cardById(id); if (!c) return renderStudy();
    var e = eff(S.deckId, c);
    if (s.relearn[id]) {
      if (qv >= 3) { s.done++; delete s.relearn[id]; } else s.queue.splice(Math.min(3, s.queue.length), 0, id);
    } else {
      s.stats[qv < 3 ? 'fail' : qv === 3 ? 'hard' : qv === 4 ? 'good' : 'easy']++;
      if (s.mode !== 'free') {
        var n = SRS.sm2(e.st, qv, SRS.cfg().maxIv), lapse = qv < 3 && e.st.rp > 0;
        SRS.noteDone('flash', e.isNew, false);
        saveProgress(S.deckId, id, { ef: n.ef, iv: n.iv, rp: n.rp, due: SRS.today() + n.iv, lps: e.lps + (lapse ? 1 : 0) }).then(SRS.invalidate).catch(onErr);
      }
      if (qv < 3) { s.relearn[id] = true; s.queue.splice(Math.min(3, s.queue.length), 0, id); } else s.done++;
      record(c, qv >= 3);
    }
    renderStudy();
  }
  function renderSummary() {
    var st = S.sess ? S.sess.stats : { fail: 0, hard: 0, good: 0, easy: 0 };
    var ok = st.hard + st.good + st.easy, sec = L ? L.sec : 0, mode = S.sess ? S.sess.mode : 'browse';
    endSession(); S.sess = null;
    $('#fcRoot').innerHTML = '<div class="card fc-sum fc-study"><div style="font-size:42px">🎉</div><h3>Hoàn thành lượt học!</h3><p class="fc-path">Nhớ ' + ok + ' · Quên ' + st.fail + ' · Thời gian ' + dur(sec) + '</p>' +
      '<div class="fc-row fc-center">' + btn(mode, 'fa-rotate-left', 'Học lại', 'btn-primary') + btn('exit', 'fa-arrow-left', 'Về bộ thẻ') + '</div></div>';
  }

  /* ====================== 10) TRÒ CHƠI (không đổi lịch SM-2) ====================== */
  function startGame(type) {
    var list = shuffle(S.cards);
    if (type === 'scramble') list = list.filter(function (c) { var n = c.q.trim().length; return n > 2 && n <= 30; });
    if (type === 'quiz' && uniq(list.map(function (c) { return c.a; })).length < 4) return toast('warn', 'Chưa đủ thẻ', 'Trắc nghiệm cần ít nhất 4 đáp án khác nhau');
    if (type === 'match' && list.length < 3) return toast('warn', 'Chưa đủ thẻ', 'Ghép cặp cần ít nhất 3 thẻ');
    if (!list.length) return toast('warn', 'Chưa có thẻ phù hợp');
    list = list.slice(0, type === 'match' ? 6 : 10);
    var g = { type: type, list: list, i: 0, score: 0, wrong: 0, t0: Date.now(), over: false, lock: false, sel: null, gone: {} };
    if (type === 'match') g.tiles = shuffle(list.reduce(function (a, c) { return a.concat([{ id: c.id, k: 'q', t: c.q }, { id: c.id, k: 'a', t: c.a }]); }, []));
    S.game = g; S.view = 'game'; startSession(type, getDeck(S.deckId)); renderGame();
  }
  function renderGame() {
    var g = S.game, c = g.list[g.i], body;
    if (g.over) {
      body = '<div class="fc-sum"><h3>' + (g.type === 'match' ? 'Ghép xong trong ' + dur((g.end - g.t0) / 1000) + ', sai ' + g.wrong + ' lần' : 'Bạn đúng ' + g.score + '/' + g.list.length + ' câu') + '</h3><button class="btn btn-primary" data-game="' + g.type + '">Chơi lại</button></div>';
    } else if (g.type === 'match') {
      body = '<div class="fc-tiles">' + g.tiles.map(function (x, i) { return '<button class="fc-tile' + (g.sel === i ? ' on' : '') + '" data-g="pick" data-i="' + i + '"' + (g.gone[x.id] ? ' style="visibility:hidden"' : '') + '>' + esc(x.t) + '</button>'; }).join('') + '</div>';
    } else if (g.type === 'quiz') {
      var others = shuffle(uniq(S.cards.map(function (x) { return x.a; })).filter(function (a) { return a !== c.a; })).slice(0, 3);
      g.opts = shuffle(others.concat([c.a]));
      body = '<h3 class="fc-gq">' + esc(c.q) + '</h3><div class="fc-tiles one">' + g.opts.map(function (a, i) { return '<button class="fc-tile" data-g="opt" data-i="' + i + '">' + esc(a) + '</button>'; }).join('') + '</div>';
    } else {
      body = '<p class="fc-gq">' + esc(c.a) + '</p>' + (g.type === 'scramble' ? '<div class="fc-gq" style="letter-spacing:3px">' + esc(shuffle(Array.from(c.q.trim())).join(' ')) + '</div>' : '') +
        '<input id="fcGIn" class="fc-gin" placeholder="Gõ từ rồi nhấn Enter" autocomplete="off" autocapitalize="off"><div class="fc-row fc-center" style="margin-top:10px"><button class="btn btn-primary" data-g="check">Kiểm tra</button></div><div id="fcGMsg" class="fc-gq"></div>';
    }
    $('#fcRoot').innerHTML = '<div class="card fc-study" style="padding:18px"><div class="fc-row fc-between">' + btn('exit', 'fa-xmark', 'Thoát') + '<b>' + MODES[g.type] + '</b><span>' + (g.type === 'match' ? Object.keys(g.gone).length : Math.min(g.i + 1, g.list.length)) + '/' + g.list.length + '</span></div>' + body + '</div>';
    var inp = $('#fcGIn');
    if (inp) { inp.focus(); inp.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); play('check'); } }; }
  }
  function nextQ(g, ms) {
    setTimeout(function () {
      if (S.game !== g || S.view !== 'game') return;
      g.lock = false; g.i++;
      if (g.i >= g.list.length) { g.over = true; endSession(); }
      renderGame();
    }, ms);
  }
  function play(kind, el) {
    var g = S.game; if (!g || g.over || g.lock) return;
    var c = g.list[g.i], ok;
    if (kind === 'opt') {
      g.lock = true; ok = g.opts[+el.dataset.i] === c.a;
      $$('.fc-tile').forEach(function (b, i) { if (g.opts[i] === c.a) b.classList.add('ok'); });
      if (ok) g.score++; else el.classList.add('no');
      record(c, ok); nextQ(g, 900);
    } else if (kind === 'check') {
      var val = $('#fcGIn').value.trim(); if (!val) return;
      g.lock = true; ok = norm(val) === norm(c.q.trim());
      if (ok) g.score++;
      $('#fcGMsg').textContent = ok ? '✅ Chính xác: ' + c.q : '❌ Đáp án: ' + c.q;
      speak(c.q, c.audio); record(c, ok); nextQ(g, ok ? 1200 : 2200);
    } else {
      var i = +el.dataset.i, x = g.tiles[i], y = g.tiles[g.sel];
      if (g.sel === null || g.sel === i) g.sel = g.sel === i ? null : i;
      else {
        if (x.id === y.id && x.k !== y.k) { g.gone[x.id] = 1; record(g.list.filter(function (k) { return k.id === x.id; })[0], true); }
        else g.wrong++;
        g.sel = null;
        if (Object.keys(g.gone).length === g.list.length) { g.over = true; g.end = Date.now(); endSession(); }
      }
      renderGame();
    }
  }

  /* ====================== 11) ADMIN: LỊCH SỬ HỌC ====================== */
  function modal(html, wide) {
    var ov = document.createElement('div'); ov.className = 'fc-ov';
    ov.innerHTML = '<div class="fc-modal' + (wide ? ' wide' : '') + '">' + html + '</div>';
    document.body.appendChild(ov);
    var k = function (e) { if (e.key === 'Escape') close(); }, close = function () { document.removeEventListener('keydown', k); ov.remove(); };
    document.addEventListener('keydown', k);
    ov.addEventListener('mousedown', function (e) { if (e.target === ov) close(); });
    return { el: ov, close: close };
  }
  async function openReport() {
    if (!isAdmin()) return;
    var m = modal('<h3>Lịch sử học Flashcard</h3><div id="fcRep">Đang tải...</div><div class="fc-actions"><button class="btn btn-outline" id="fcNo">Đóng</button></div>', true), box = $('#fcRep', m.el);
    $('#fcNo', m.el).onclick = m.close;
    var fail = function (e) { box.textContent = 'Không tải được: ' + e.message; };
    var rows;
    var showUsers = function () {
      var week = []; for (var i = 0; i < 7; i++) week.push(dayKey(new Date(Date.now() - i * 86400000)));
      box.innerHTML = rows.length ? '<div class="fc-tblw"><table class="fc-tbl"><tr><th>Học viên</th><th>Số lần</th><th>Tổng giờ</th><th>7 ngày</th><th>Từ đã học</th><th>Thuộc chắc</th><th>Lần cuối</th></tr>' + rows.map(function (r, idx) {
        var w = Object.keys(r.learned || {}).map(function (k) { return r.learned[k]; }), days = r.days || {};
        return '<tr data-u="' + idx + '" style="cursor:pointer"><td><b>' + esc(r.displayName) + '</b><br><small>' + esc(r.email) + '</small></td><td>' + (r.sessions || 0) + '</td><td>' + dur(r.totalSec) + '</td><td>' +
          dur(week.reduce(function (s, k) { return s + (days[k] || 0); }, 0)) + '</td><td>' + w.length + '</td><td>' + w.filter(function (x) { return x.m; }).length + '</td><td>' + fmtTime(r.lastStudyAt) + '</td></tr>';
      }).join('') + '</table></div><p class="fc-path">Bấm vào một học viên để xem từng lần học.</p>' : 'Chưa có học viên nào học flashcard.';
      $$('[data-u]', box).forEach(function (tr) { tr.onclick = function () { showUser(rows[+tr.dataset.u]); }; });
    };
    var showUser = async function (r) {
      box.textContent = 'Đang tải...';
      try {
        var list = (await db().collection('flashSessions').where('uid', '==', r.uid).get()).docs.map(function (d) { return d.data(); })
          .sort(function (a, b) { return String(b.startedAt).localeCompare(String(a.startedAt)); });
        box.innerHTML = '<div class="fc-row" style="margin-bottom:10px"><button class="btn btn-outline btn-sm" id="fcBackU">← Danh sách học viên</button><b>' + esc(r.displayName) + '</b><span class="fc-path">' + esc(r.email) + '</span></div>' +
          (list.length ? '<div class="fc-tblw"><table class="fc-tbl"><tr><th>Bắt đầu</th><th>Bộ thẻ</th><th>Chế độ</th><th>Thời lượng</th><th>Đã ôn</th><th>Nhớ / Quên</th><th>Từ</th></tr>' + list.map(function (s) {
            return '<tr><td>' + fmtTime(s.startedAt) + '</td><td>' + esc(s.deckName) + '</td><td>' + (MODES[s.mode] || esc(s.mode)) + '</td><td>' + dur(s.durationSec) + '</td><td>' + (s.reviewed || 0) + '</td><td>' + (s.remembered || 0) + ' / ' + (s.forgot || 0) + '</td><td>' +
              ((s.words || []).length ? '<details><summary>' + s.words.length + ' từ</summary>' + s.words.map(esc).join(', ') + '</details>' : '—') + '</td></tr>';
          }).join('') + '</table></div>' : '<p>Chưa có lần học nào được ghi (chỉ ghi từ bản cập nhật này).</p>');
        $('#fcBackU', box).onclick = showUsers;
      } catch (e) { fail(e); }
    };
    try {
      rows = (await db().collection('flashStats').get()).docs.map(function (d) { return d.data(); }).sort(function (a, b) { return String(b.lastStudyAt || '').localeCompare(String(a.lastStudyAt || '')); });
      showUsers();
    } catch (e) { fail(e); }
  }

  /* ====================== 12) FORM ====================== */
  function deckFields(d) {
    d = d || {};
    var decks = Array.from(allDecks().values()), vis = d.visibility || (isAdmin() ? 'public' : 'private');
    var lock = d.id && d.ownerUid !== S.uid;
    var dl = function (id, arr) { return '<datalist id="' + id + '">' + arr.map(function (x) { return '<option value="' + esc(x) + '">'; }).join('') + '</datalist>'; };
    return '<div class="fc-f"><label>Tên bộ thẻ *</label><input id="fcdName" maxlength="120" value="' + esc(d.name || '') + '"></div>' +
      '<div class="fc-f"><label>Môn học</label><input id="fcdSubj" list="fcDlS" maxlength="80" value="' + esc(d.subject || '') + '"></div>' +
      '<div class="fc-f"><label>Chủ đề</label><input id="fcdTopic" list="fcDlT" maxlength="80" value="' + esc(d.topic || '') + '"></div>' +
      '<div class="fc-f"><label>Quyền xem</label><select id="fcdVis"' + (lock ? ' disabled' : '') + '><option value="private"' + (vis === 'private' ? ' selected' : '') + '>Riêng tư — chỉ mình tôi xem và học</option><option value="public"' + (vis === 'public' ? ' selected' : '') + '>Công khai — mọi người xem và học</option></select></div>' +
      dl('fcDlS', uniq(decks.map(function (x) { return x.subject; }))) + dl('fcDlT', uniq(decks.map(function (x) { return x.topic; })));
  }
  var readDeck = function (el) { return { name: $('#fcdName', el).value.trim(), subject: $('#fcdSubj', el).value.trim(), topic: $('#fcdTopic', el).value.trim(), visibility: $('#fcdVis', el).value }; };
  var actions = function (ok) { return '<div class="fc-actions"><button class="btn btn-outline" id="fcNo">Hủy</button><button class="btn btn-primary" id="fcOk">' + ok + '</button></div>'; };

  function openDeckForm(id) {
    var d = id ? getDeck(id) : null;
    var m = modal('<h3>' + (d ? 'Sửa bộ thẻ' : 'Bộ thẻ mới') + '</h3>' + deckFields(d) + actions('Lưu'));
    $('#fcNo', m.el).onclick = m.close; $('#fcdName', m.el).focus();
    $('#fcOk', m.el).onclick = async function () {
      var v = readDeck(m.el); if (!v.name) return toast('warn', 'Thiếu tên bộ thẻ');
      this.disabled = true;
      try { var nid = await saveDeck(v, id); m.close(); toast('success', 'Đã lưu', v.name); if (!d) openDeck(nid); }
      catch (e) { toast('error', 'Lưu thất bại', e.message); this.disabled = false; }
    };
  }
  function openCardForm(cid) {
    var c = cid ? cardById(cid) : null, f = c || {}, deckId = S.deckId;
    var m = modal('<h3>' + (c ? 'Sửa thẻ' : 'Thêm thẻ') + '</h3><div class="fc-f"><label>Từ vựng (mặt trước) *</label><textarea id="fcQin" maxlength="1000">' + esc(f.q || '') + '</textarea></div>' +
      '<div class="fc-f"><label>Nghĩa (mặt sau) *</label><textarea id="fcAin" maxlength="2000">' + esc(f.a || '') + '</textarea></div>' +
      '<div class="fc-f"><label>Ví dụ / phiên âm</label><input id="fcEin" maxlength="500" value="' + esc(f.ex || '') + '"></div>' +
      '<div class="fc-f"><label>Link audio https (để trống = dùng giọng đọc của trình duyệt)</label><input id="fcUin" maxlength="500" value="' + esc(f.audio || '') + '"></div>' + actions('Lưu'));
    $('#fcNo', m.el).onclick = m.close; $('#fcQin', m.el).focus();
    $('#fcOk', m.el).onclick = async function () {
      var v = { q: $('#fcQin', m.el).value.trim(), a: $('#fcAin', m.el).value.trim(), ex: $('#fcEin', m.el).value.trim(), audio: $('#fcUin', m.el).value.trim() };
      if (!v.q || !v.a) return toast('warn', 'Cần nhập từ và nghĩa');
      this.disabled = true;
      try {
        if (c) { await cardsCol(deckId).doc(c.id).update(v); await touchDeck(deckId, 0); } else await addCard(deckId, v);
        m.close(); toast('success', 'Đã lưu thẻ');
      } catch (e) { toast('error', 'Lưu thất bại', e.message); this.disabled = false; }
    };
  }

  /* ---------- nhập file ---------- */
  var TPL = [['Từ vựng', 'Nghĩa', 'Ví dụ / phiên âm', 'Link audio'], ['inflation', 'lạm phát', 'Inflation rose by 3%.', ''], ['supply', 'cung', '/səˈplaɪ/', '']];
  function parseFile(file) {
    return new Promise(function (res, rej) {
      if (typeof XLSX === 'undefined') return rej(new Error('Thiếu thư viện đọc Excel'));
      var csv = /\.(csv|txt)$/i.test(file.name);
      if (!csv && !/\.xlsx?$/i.test(file.name)) return rej(new Error('Chỉ hỗ trợ .xlsx, .xls, .csv'));
      if (file.size > 5 * 1048576) return rej(new Error('File quá lớn (tối đa 5MB)'));
      var r = new FileReader(); r.onerror = function () { rej(new Error('Không đọc được file')); };
      r.onload = function () {
        try {
          var wb = csv ? XLSX.read(r.result, { type: 'string' }) : XLSX.read(new Uint8Array(r.result), { type: 'array' });
          var rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '', raw: false });
          if (rows.length && /^(từ vựng|câu hỏi|cau hoi|question|word|term|mặt trước|front)$/i.test(String(rows[0][0]).trim())) rows.shift();
          var ok = [], bad = 0;
          rows.forEach(function (x) {
            var v = [0, 1, 2, 3].map(function (i) { return String(x[i] == null ? '' : x[i]).trim(); });
            if (!v[0] && !v[1]) return;
            if (!v[0] || !v[1]) { bad++; return; }
            ok.push([v[0].slice(0, 1000), v[1].slice(0, 2000), v[2].slice(0, 500), v[3].slice(0, 500)]);
          });
          if (ok.length > 2000) { bad += ok.length - 2000; ok = ok.slice(0, 2000); }
          res({ rows: ok, bad: bad });
        } catch (e) { rej(new Error('File không đúng định dạng: ' + e.message)); }
      };
      csv ? r.readAsText(file, 'UTF-8') : r.readAsArrayBuffer(file);
    });
  }
  function openImport(deckId) {
    var d = deckId ? getDeck(deckId) : null, parsed = null, fname = '';
    var m = modal('<h3>Upload bộ từ vựng</h3><p class="fc-path">Cột A: Từ vựng · B: Nghĩa · C: Ví dụ/phiên âm · D: Link audio (C, D không bắt buộc). Tối đa 2000 thẻ/lần.</p>' +
      '<div class="fc-row" style="margin:10px 0"><button class="btn btn-outline btn-sm" id="fcTpl"><i class="fa-solid fa-file-excel"></i> Tải file mẫu</button></div>' +
      (d ? '<div class="fc-f"><label>Nhập vào bộ thẻ</label><b>' + esc(d.name) + '</b></div>' : deckFields()) +
      '<div class="fc-f"><label>Chọn file</label><input type="file" id="fcFile" accept=".xlsx,.xls,.csv,.txt"></div><div id="fcPrev" class="fc-path"></div>' + actions('Nhập'), true);
    var go = $('#fcOk', m.el), prev = $('#fcPrev', m.el);
    go.disabled = true; $('#fcNo', m.el).onclick = m.close;
    $('#fcTpl', m.el).onclick = function () {
      if (typeof XLSX === 'undefined') return toast('error', 'Thiếu thư viện Excel');
      var ws = XLSX.utils.aoa_to_sheet(TPL), wb = XLSX.utils.book_new();
      ws['!cols'] = [{ wch: 30 }, { wch: 40 }, { wch: 40 }, { wch: 30 }];
      XLSX.utils.book_append_sheet(wb, ws, 'Flashcard'); XLSX.writeFile(wb, 'mau-flashcard.xlsx');
    };
    $('#fcFile', m.el).onchange = async function () {
      var file = this.files[0]; parsed = null; go.disabled = true; if (!file) return;
      fname = file.name.replace(/\.[^.]+$/, '');
      try {
        parsed = await parseFile(file);
        if (!parsed.rows.length) { prev.textContent = 'Không tìm thấy dòng hợp lệ nào.'; return; }
        prev.innerHTML = '<p><b>' + parsed.rows.length + '</b> thẻ hợp lệ' + (parsed.bad ? ' · bỏ qua ' + parsed.bad + ' dòng' : '') + '</p><table class="fc-tbl">' +
          parsed.rows.slice(0, 8).map(function (r) { return '<tr><td>' + esc(r[0]) + '</td><td>' + esc(r[1]) + '</td><td>' + esc(r[2]) + '</td></tr>'; }).join('') + '</table>';
        go.disabled = false;
      } catch (e) { prev.textContent = e.message; }
    };
    var id = deckId, done = 0;
    go.onclick = async function () {
      if (!parsed) return;
      var v = d ? null : readDeck(m.el); if (v && !v.name) v.name = fname || 'Bộ từ vựng';
      go.disabled = true;
      try {
        if (!id) id = await saveDeck(v);
        var base = done;   // bấm lại sau lỗi: chỉ nhập phần còn thiếu
        await importRows(id, parsed.rows.slice(base), function (n) { done = base + n; go.textContent = done + '/' + parsed.rows.length; });
        m.close(); toast('success', 'Đã nhập ' + parsed.rows.length + ' thẻ'); if (!deckId) openDeck(id);
      } catch (e) { toast('error', 'Nhập thất bại', e.message); go.disabled = false; go.textContent = 'Thử lại'; }
    };
  }

  /* ====================== 13) SỰ KIỆN ====================== */
  function render() {
    if (!$('#fcRoot')) return;
    if (S.view === 'list') renderList(); else if (S.view === 'deck') renderDeck(); else if (S.view === 'game' && S.game) renderGame(); else renderStudy();
    window.scrollTo({ top: 0 });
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
  function wireRoot() {
    var root = $('#fcRoot'); if (!root || root.__wired) return; root.__wired = true;
    root.addEventListener('click', function (e) {
      var t = e.target, el, c;
      if ((el = t.closest('[data-act="sayQ"],[data-act="sayA"]'))) { c = currentCard(); if (c) { if (el.dataset.act === 'sayQ') speak(c.q, c.audio); else speak(c.a); } return; }
      if ((el = t.closest('[data-say]'))) { c = cardById(el.dataset.say); if (c) speak(c.q, c.audio); return; }
      if ((el = t.closest('[data-lv]'))) return rate(+el.dataset.lv);
      if ((el = t.closest('[data-game]'))) { if (!el.disabled) startGame(el.dataset.game); return; }
      if ((el = t.closest('[data-g]'))) return play(el.dataset.g, el);
      if ((el = t.closest('[data-tab]'))) { S.tab = el.dataset.tab; return renderList(); }
      if ((el = t.closest('[data-study]'))) { if (!el.disabled) openDeck(el.dataset.study, 'browse'); return; }
      if ((el = t.closest('[data-dedit]'))) return openDeckForm(el.dataset.dedit);
      if ((el = t.closest('[data-ddel]'))) {
        var d = getDeck(el.dataset.ddel); if (!d) return;
        return confirmBox('Xóa bộ thẻ?', '"' + d.name + '" và toàn bộ thẻ sẽ bị xóa vĩnh viễn.', function () { deleteDeck(d.id).then(function () { toast('success', 'Đã xóa', d.name); }).catch(function (er) { toast('error', 'Xóa thất bại', er.message); }); });
      }
      if ((el = t.closest('[data-cedit]'))) return openCardForm(el.dataset.cedit);
      if ((el = t.closest('[data-cdel]'))) {
        var cid = el.dataset.cdel, deckId = S.deckId;
        return confirmBox('Xóa thẻ?', 'Thẻ này sẽ bị xóa vĩnh viễn.', function () { cardsCol(deckId).doc(cid).delete().then(function () { return touchDeck(deckId, -1); }).catch(function (er) { toast('error', 'Xóa thất bại', er.message); }); });
      }
      if ((el = t.closest('[data-open]'))) return openDeck(el.dataset.open);
      if ((el = t.closest('[data-act]'))) {
        if (el.disabled) return;
        var a = el.dataset.act;
        if (a === 'flip') flip(); else if (a === 'prev') step(-1); else if (a === 'next') step(1);
        else if (a === 'known') step(1, true); else if (a === 'unknown') step(1, false);
        else if (a === 'back') goList();
        else if (a === 'exit') { endSession(); S.view = 'deck'; S.sess = null; S.game = null; render(); }
        else if (a === 'browse' || a === 'due' || a === 'new' || a === 'free') startStudy(a);
        else if (MODES[a]) startGame(a);
        else if (a === 'newdeck') openDeckForm(); else if (a === 'importnew') openImport(null);
        else if (a === 'importdeck') openImport(S.deckId); else if (a === 'addcard') openCardForm();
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
      else if (id === 'fcAuto') { S.autoSpeak = e.target.checked; pref.set('speak', S.autoSpeak); }
      else if (id === 'fcShuf') { S.shuffle = e.target.checked; pref.set('shuffle', S.shuffle); }
    });
    var x0 = null;   // vuốt trái/phải khi lật thẻ
    root.addEventListener('touchstart', function (e) { x0 = e.target.closest('.fc-card') ? e.touches[0].clientX : null; }, { passive: true });
    root.addEventListener('touchend', function (e) { if (x0 === null) return; var dx = e.changedTouches[0].clientX - x0; x0 = null; if (Math.abs(dx) > 60) step(dx < 0 ? 1 : -1); }, { passive: true });
  }
  document.addEventListener('keydown', function (e) {
    var v = $('#view-flashcard');
    if (!S.sess || S.view !== 'study' || !v || !v.classList.contains('active')) return;
    var t = e.target; if (e.ctrlKey || e.metaKey || e.altKey || (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.key === ' ' || e.key === 'Enter') { if (t && t.tagName === 'BUTTON') return; e.preventDefault(); flip(); return; }
    if (S.sess.mode === 'browse') {
      if (e.key === 'ArrowRight') step(1); else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === '1') step(1, false); else if (e.key === '2') step(1, true);
    } else if (S.sess.flipped) {
      var n = parseInt(e.key, 10), ks = S.sess.keys;
      if (n >= 1 && n <= ks.length) { e.preventDefault(); rate(ks[n - 1]); }
    }
  });

  /* ====================== 14) GẮN VÀO APP ====================== */
  function injectDom() {
    if (!$('.nav-item[data-view="flashcard"]')) {
      var anchor = $('.nav-item[data-view="tailieu"]') || $('.nav-item[data-view="parts"]') || $('.nav-item[data-view="quiz"]');
      var b = document.createElement('button'); b.className = 'nav-item'; b.dataset.view = 'flashcard';
      b.innerHTML = '<i class="fa-solid fa-clone"></i> Flashcard';
      if (anchor) anchor.insertAdjacentElement('afterend', b); else { var nav = $('.sidebar-nav'); if (nav) nav.appendChild(b); }
      if (window.__appInitialized) b.addEventListener('click', function () { var u = Env.ui(); if (u) u.navigate('flashcard'); });
    }
    if (!$('#view-flashcard')) {
      var main = $('main.content'); if (!main) return;
      var sec = document.createElement('section'); sec.className = 'view'; sec.id = 'view-flashcard';
      sec.innerHTML = '<div id="fcRoot"></div>'; main.appendChild(sec);
    }
  }
  function hook() {
    var ui = Env.ui();
    if (ui && !ui.__fcWrapped) {
      ui.__fcWrapped = true; ui.titles = ui.titles || {};
      ui.titles.flashcard = ['Flashcard', 'Lật thẻ, nghe phát âm và ôn tập theo lịch SM-2'];
      var orig = ui.navigate.bind(ui);
      ui.navigate = function (view) {
        if (view !== 'flashcard') flush();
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
  function init() { css(); injectDom(); wireRoot(); hook(); registerSrs(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  window.Flashcard = { open: function () { var u = Env.ui(); if (u) u.navigate('flashcard'); } };
})();
