/* ============================================================================
   community-plus.js — Mở rộng tab "Đề cộng đồng" (v2: thư mục dùng chung)
   ----------------------------------------------------------------------------
   CÀI ĐẶT: thêm 1 dòng cuối <body> (sau type.js):
       <script src="community-plus.js"></script>
   Không sửa index.html. Module chỉ "bọc" (wrap) các hàm có sẵn:
     - CommunityExamUI.render  → vẽ lại lưới đề kèm tìm kiếm, bộ lọc, thư mục, yêu thích
     - QuizManager.finishQuiz  → ghi lượt làm bài JSON của đề cộng đồng
     - PdfExamManager.submit   → ghi lượt làm bài PDF của đề cộng đồng

   TÍNH NĂNG
   1) Tìm kiếm theo tên đề (không phân biệt dấu).
   2) ⭐ Yêu thích cho từng đề (riêng từng tài khoản).
   3) THƯ MỤC DÙNG CHUNG:
      - Chỉ ADMIN tạo / đổi tên / xoá thư mục.
      - Phân loại đề vào thư mục là dùng chung: admin đổi thì mọi user thấy ngay.
      - USER chỉ được chọn thư mục đã có sẵn hoặc bỏ phân loại. Không tạo/đổi/xoá thư mục.
   4) Admin: "Ai đã làm" theo từng đề, "Thống kê làm bài" (theo đề hoặc theo học viên),
      xem lịch sử từng lượt: thời điểm nộp, điểm, đúng/tổng, thời gian làm.

   DỮ LIỆU
   - communityFolders/{folderId}          : thư mục { name, createdBy, createdAt }   (admin ghi)
   - communityFolderMap/{examId}          : phân loại { folderId, updatedBy, updatedAt } (admin + user ghi)
   - communityExamAttempts/{id}           : mỗi lượt làm bài 1 document
   - users/{uid}/communityPrefs/main      : yêu thích { favorites, updatedAt }

   ‼️ FIRESTORE RULES: xem khối "THƯ MỤC ĐỀ CỘNG ĐỒNG DÙNG CHUNG" đã bổ sung.
   ========================================================================== */
(function () {
  'use strict';
  if (window.__communityPlusLoaded) return;
  window.__communityPlusLoaded = true;

  /* ---------------------------------------------------------------- tiện ích ---- */
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  const pad = n => (n < 10 ? '0' : '') + n;
  const clock = sec => { sec = Math.max(0, Math.round(sec || 0)); return pad(Math.floor(sec / 60)) + ':' + pad(sec % 60); };
  const dur = sec => {
    sec = Math.max(0, Math.round(sec || 0));
    if (sec < 60) return sec + ' giây';
    const m = Math.floor(sec / 60), s = sec % 60;
    if (m < 60) return m + ' phút ' + s + ' giây';
    return Math.floor(m / 60) + ' giờ ' + (m % 60) + ' phút';
  };
  const dt = iso => { const d = new Date(iso); return isNaN(d) ? '—' : d.toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
  const toMs = iso => { const t = Date.parse(iso); return isNaN(t) ? 0 : t; };
  const round2 = x => Math.round(x * 100) / 100;

  function DB() { try { if (typeof fbDb !== 'undefined' && fbDb) return fbDb; } catch (e) { } return window.fbDb || null; }
  function AUTH() { try { if (typeof fbAuth !== 'undefined' && fbAuth) return fbAuth; } catch (e) { } return window.fbAuth || null; }
  function me() { const a = AUTH(); return (a && a.currentUser) || null; }
  function isAdmin() { try { const a = typeof AuthManager !== 'undefined' ? AuthManager : window.AuthManager; return !!(a && a.isAdmin && a.isAdmin()); } catch (e) { return false; } }
  function UIM() { try { if (typeof UIManager !== 'undefined') return UIManager; } catch (e) { } return window.UIManager || null; }
  function toast(t, a, b) { const u = UIM(); if (u && u.toast) u.toast(t, a, b || ''); }
  function confirmBox(title, msg, ok) { const u = UIM(); if (u && u.confirm) u.confirm(title, msg, ok); else if (window.confirm(title + '\n' + msg)) ok(); }
  function QZ() { try { if (typeof QuizManager !== 'undefined') return QuizManager; } catch (e) { } return null; }
  function PEM() { try { if (typeof PdfExamManager !== 'undefined') return PdfExamManager; } catch (e) { } return null; }
  function CEU() { return window.CommunityExamUI || null; }
  function communityList() { const c = window.CommunitySync; return (c && c.list) || []; }
  function isCommunity(id) { return communityList().some(e => e.id === id); }
  function communityName(id) { const c = communityList().find(e => e.id === id); return c ? c.name : null; }
  function modal(html, cls) {
    const ov = document.createElement('div');
    ov.className = 'modal-overlay show';
    ov.innerHTML = '<div class="modal-box cxp-box ' + (cls || '') + '">' + html + '</div>';
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.addEventListener('mousedown', e => { if (e.target === ov) close(); });
    return { el: ov, close: close };
  }

  /* ---------------------------------------------------------------- CSS ---- */
  const CSS = `
  .cxp-bar{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:12px}
  .cxp-search{flex:1 1 260px;display:flex;align-items:center;gap:8px;background:var(--card-bg);border:1.5px solid var(--card-border);border-radius:12px;padding:9px 14px}
  .cxp-search input{border:0;background:transparent;outline:0;width:100%;font-size:13.5px;color:var(--text-main)}
  .cxp-search i{color:var(--text-muted)}
  .cxp-right{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .cxp-tabs{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:16px}
  .cxp-chip{display:inline-flex;align-items:center;gap:6px;padding:7px 13px;border-radius:20px;border:1.5px solid var(--card-border);background:var(--card-bg);font-size:12.5px;font-weight:700;color:var(--text-muted);cursor:pointer;user-select:none}
  .cxp-chip small{font-size:11px;opacity:.85}
  .cxp-chip.on{background:linear-gradient(135deg,var(--blue-500),var(--cyan-500));color:#fff;border-color:transparent}
  .cxp-fb{width:22px;height:22px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;font-size:11px;color:inherit;opacity:.8}
  .cxp-fb:hover{background:rgba(127,127,127,.2);opacity:1}
  .cxp-star{width:32px;height:32px;border-radius:9px;display:inline-flex;align-items:center;justify-content:center;font-size:16px;color:var(--text-muted)}
  .cxp-star.on{color:var(--star)}
  .cxp-star:hover{background:rgba(251,191,36,.15)}
  .cxp-folder{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--text-muted);margin-top:4px}
  .cxp-folder select{flex:1;min-width:0;padding:6px 8px;border-radius:9px;border:1.5px solid var(--card-border);background:var(--card-bg);color:var(--text-main);font:inherit;font-size:12.5px}
  .cxp-note{font-size:12px;color:var(--text-muted);display:flex;align-items:center;gap:6px}
  .cxp-box{max-width:460px;text-align:left!important}
  .cxp-box.cxp-wide{max-width:1000px;width:100%;max-height:90vh;overflow:auto}
  .cxp-tbl{width:100%;border-collapse:collapse;font-size:13px}
  .cxp-tbl th,.cxp-tbl td{padding:9px 8px;border-bottom:1px solid var(--card-border);text-align:left;vertical-align:middle}
  .cxp-tbl th{font-size:11px;text-transform:uppercase;color:var(--text-muted);letter-spacing:.4px;white-space:nowrap}
  .cxp-wrap{overflow-x:auto}
  .cxp-hist{background:rgba(20,120,212,.05)}
  .cxp-hist td{padding:10px 14px}
  .cxp-stats{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:14px}
  .cxp-stats div{background:rgba(20,120,212,.07);border-radius:12px;padding:12px;text-align:center}
  .cxp-stats b{display:block;font-size:20px;font-weight:800;color:var(--accent)}
  .cxp-stats span{font-size:11px;color:var(--text-muted);font-weight:700;text-transform:uppercase}
  .cxp-empty{padding:30px;text-align:center;color:var(--text-muted);font-size:13px}
  @media(max-width:640px){.cxp-stats{grid-template-columns:1fr 1fr}}
  `;
  function injectCss() {
    if (document.getElementById('cxpStyles')) return;
    const s = document.createElement('style'); s.id = 'cxpStyles'; s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ============================================================ STATE ==== */
  const S = { q: '', filter: 'all' };

  /* ============================================================ YÊU THÍCH (riêng từng tài khoản) ==== */
  const PREF = { fav: new Set() };
  let prefUnsub = null;
  const prefRef = () => DB().collection('users').doc(me().uid).collection('communityPrefs').doc('main');

  function startPrefs() {
    if (prefUnsub || !me() || !DB()) return;
    prefUnsub = prefRef().onSnapshot(s => {
      const d = s.exists ? s.data() : {};
      PREF.fav = new Set(Array.isArray(d.favorites) ? d.favorites : []);
      renderAll();
    }, err => {
      console.warn('[CommunityPlus] prefs', err);
      prefUnsub = function () { };
    });
  }
  function saveFav() {
    prefRef().set({ favorites: [...PREF.fav], updatedAt: new Date().toISOString() }, { merge: true })
      .catch(e => toast('error', 'Không lưu được yêu thích', e.message));
  }
  function toggleFav(id) {
    if (PREF.fav.has(id)) PREF.fav.delete(id); else PREF.fav.add(id);
    renderAll(); saveFav();
  }

  /* ============================================================ THƯ MỤC DÙNG CHUNG ==== */
  // FOLD.list : [{id, name}] — tất cả user đọc được
  // FOLD.map  : examId -> folderId — phân loại dùng chung
  const FOLD = { list: [], map: new Map(), unsubF: null, unsubM: null };
  const folderById = id => FOLD.list.find(f => f.id === id) || null;
  function folderOf(examId) {
    const fid = FOLD.map.get(examId);
    return fid && folderById(fid) ? fid : '';
  }

  function startFolders() {
    if ((FOLD.unsubF && FOLD.unsubM) || !DB() || !me()) return;
    if (!FOLD.unsubF) {
      FOLD.unsubF = DB().collection('communityFolders').onSnapshot(s => {
        FOLD.list = s.docs
          .map(d => ({ id: d.id, name: String((d.data() || {}).name || '') }))
          .sort((a, b) => a.name.localeCompare(b.name, 'vi'));
        if (S.filter.indexOf('f:') === 0 && !folderById(S.filter.slice(2))) S.filter = 'all';
        renderAll();
      }, err => {
        console.warn('[CommunityPlus] folders', err);
        FOLD.unsubF = function () { };
      });
    }
    if (!FOLD.unsubM) {
      FOLD.unsubM = DB().collection('communityFolderMap').onSnapshot(s => {
        const m = new Map();
        s.docs.forEach(d => { const v = (d.data() || {}).folderId; if (v) m.set(d.id, v); });
        FOLD.map = m;
        renderAll();
      }, err => {
        console.warn('[CommunityPlus] folderMap', err);
        FOLD.unsubM = function () { };
      });
    }
  }

  // User & admin đều dùng: gán đề vào thư mục có sẵn, hoặc bỏ phân loại (fid = '')
  async function setFolder(examId, fid) {
    const u = me(); if (!u || !DB()) return;
    const ref = DB().collection('communityFolderMap').doc(examId);
    try {
      if (!fid) { await ref.delete(); }
      else {
        if (!folderById(fid)) { toast('error', 'Thư mục không còn tồn tại', 'Vui lòng tải lại trang'); return; }
        await ref.set({ folderId: fid, updatedBy: (u.email || '').toLowerCase(), updatedAt: new Date().toISOString() });
      }
      toast('success', 'Đã cập nhật phân loại', fid ? folderById(fid).name : 'Chưa phân loại');
    } catch (e) {
      toast('error', 'Không đổi được thư mục', e.message);
      renderAll();
    }
  }

  function requireAdmin() { if (!isAdmin()) throw new Error('Chỉ quản trị viên mới được thao tác thư mục'); }

  async function createFolder(name) {
    requireAdmin();
    await DB().collection('communityFolders').add({
      name: name, createdBy: (me().email || '').toLowerCase(), createdAt: new Date().toISOString()
    });
  }
  async function renameFolder(id, name) {
    requireAdmin();
    await DB().collection('communityFolders').doc(id).update({ name: name });
  }
  // Xoá thư mục: gỡ phân loại của mọi đề trong thư mục, rồi xoá chính thư mục (chia batch ≤ 400)
  async function removeFolder(id) {
    requireAdmin();
    const snap = await DB().collection('communityFolderMap').where('folderId', '==', id).get();
    const refs = snap.docs.map(d => d.ref);
    refs.push(DB().collection('communityFolders').doc(id));
    for (let i = 0; i < refs.length; i += 400) {
      const b = DB().batch();
      refs.slice(i, i + 400).forEach(r => b.delete(r));
      await b.commit();
    }
  }

  function folderDialog(f) {
    requireAdmin();
    const m = modal(
      '<h3 style="font-size:16px;font-weight:800;margin-bottom:6px"><i class="fa-solid fa-folder-plus" style="color:var(--accent)"></i> ' + (f ? 'Đổi tên thư mục' : 'Tạo thư mục mới') + '</h3>' +
      '<p class="cxp-note" style="margin-bottom:12px">Thư mục này sẽ hiển thị cho tất cả người dùng.</p>' +
      '<input type="text" id="cxpFn" class="text-input" maxlength="40" placeholder="VD: Đề Kinh tế vi mô" value="' + esc(f ? f.name : '') + '">' +
      '<div class="modal-actions" style="margin-top:16px"><button class="btn btn-outline" id="cxpFc">Hủy</button><button class="btn btn-primary" id="cxpFo"><i class="fa-solid fa-check"></i> Lưu</button></div>'
    );
    const inp = $('#cxpFn', m.el); inp.focus();
    const save = async () => {
      const name = inp.value.trim();
      if (!name) return toast('warn', 'Thiếu tên thư mục', '');
      if (FOLD.list.some(x => x.name.toLowerCase() === name.toLowerCase() && (!f || x.id !== f.id))) {
        return toast('warn', 'Tên đã tồn tại', 'Hãy chọn tên khác');
      }
      try {
        if (f) await renameFolder(f.id, name); else await createFolder(name);
        m.close();
        toast('success', f ? 'Đã đổi tên thư mục' : 'Đã tạo thư mục', name);
      } catch (e) { toast('error', 'Không lưu được', e.message); }
    };
    $('#cxpFo', m.el).onclick = save;
    $('#cxpFc', m.el).onclick = m.close;
    inp.onkeydown = ev => { if (ev.key === 'Enter') save(); };
  }

  function deleteFolderDialog(id) {
    requireAdmin();
    const f = folderById(id); if (!f) return;
    const n = [...FOLD.map.values()].filter(v => v === id).length;
    confirmBox('Xoá thư mục?',
      '"' + f.name + '" sẽ bị xoá cho tất cả người dùng. ' + n + ' đề bên trong sẽ chuyển về "Chưa phân loại" (đề vẫn còn).',
      async () => {
        try {
          await removeFolder(id);
          if (S.filter === 'f:' + id) S.filter = 'all';
          toast('success', 'Đã xoá thư mục', f.name);
        } catch (e) { toast('error', 'Không xoá được', e.message); }
      });
  }

  /* ============================================================ LỌC / TÌM KIẾM ==== */
  function filteredExams() {
    const q = norm(S.q).trim();
    return communityList().filter(e => {
      if (q && norm(e.name).indexOf(q) < 0) return false;
      if (S.filter === 'fav') return PREF.fav.has(e.id);
      if (S.filter === 'none') return !folderOf(e.id);
      if (S.filter.indexOf('f:') === 0) return folderOf(e.id) === S.filter.slice(2);
      return true;
    });
  }

  /* ============================================================ RENDER ==== */
  function ensureBar(grid) {
    if (document.getElementById('cxpBar')) return;
    const bar = document.createElement('div');
    bar.id = 'cxpBar';
    bar.innerHTML =
      '<div class="cxp-bar">' +
      '<div class="cxp-search"><i class="fa-solid fa-magnifying-glass"></i><input id="cxpQ" type="text" placeholder="Tìm theo tên đề..." autocomplete="off" value="' + esc(S.q) + '"></div>' +
      '<div class="cxp-right" id="cxpRight"></div></div>' +
      '<div class="cxp-tabs" id="cxpTabs"></div>';
    grid.parentNode.insertBefore(bar, grid);
  }

  function renderBar() {
    const tabs = document.getElementById('cxpTabs'), right = document.getElementById('cxpRight');
    if (!tabs || !right) return;
    const admin = isAdmin();
    const list = communityList();
    const cFav = list.filter(e => PREF.fav.has(e.id)).length;
    const cNone = list.filter(e => !folderOf(e.id)).length;
    const chip = (v, label, n, extra) =>
      '<span class="cxp-chip ' + (S.filter === v ? 'on' : '') + '" data-cxp="filter" data-v="' + v + '">' + label + ' <small>' + n + '</small>' + (extra || '') + '</span>';
    tabs.innerHTML =
      chip('all', '<i class="fa-solid fa-layer-group"></i> Tất cả', list.length) +
      chip('fav', '<i class="fa-solid fa-star"></i> Yêu thích', cFav) +
      FOLD.list.map(f => chip('f:' + f.id, '<i class="fa-solid fa-folder"></i> ' + esc(f.name),
        list.filter(e => folderOf(e.id) === f.id).length,
        admin ? ' <button class="cxp-fb" data-cxp="frename" data-v="' + f.id + '" title="Đổi tên"><i class="fa-solid fa-pen"></i></button>' +
                '<button class="cxp-fb" data-cxp="fdel" data-v="' + f.id + '" title="Xoá thư mục"><i class="fa-solid fa-trash"></i></button>' : '')).join('') +
      chip('none', '<i class="fa-solid fa-inbox"></i> Chưa phân loại', cNone);

    if (admin) {
      right.innerHTML =
        '<button class="btn btn-outline btn-sm" data-cxp="newfolder"><i class="fa-solid fa-folder-plus"></i> Thư mục mới</button>' +
        '<button class="btn btn-primary btn-sm" data-cxp="statsall"><i class="fa-solid fa-chart-column"></i> Thống kê làm bài</button>';
    } else {
      right.innerHTML = '<span class="cxp-note"><i class="fa-solid fa-circle-info"></i> ' +
        (FOLD.list.length
          ? 'Bạn có thể phân loại đề vào các thư mục có sẵn. Chỉ quản trị viên mới tạo hoặc đổi tên thư mục.'
          : 'Quản trị viên chưa tạo thư mục nào.') + '</span>';
    }
  }

  function emptyHtml(msg) {
    return '<div class="empty-state" style="grid-column:1/-1"><i class="fa-solid fa-users"></i><p>' + esc(msg) + '</p></div>';
  }

  function cardHtml(e, uid) {
    const isJson = e.type === 'json';
    const canManage = (e.createdByUid && uid && e.createdByUid === uid) || isAdmin();
    const fav = PREF.fav.has(e.id);
    const fid = folderOf(e.id);
    const folderOpts = '<option value="">Chưa phân loại</option>' +
      FOLD.list.map(f => '<option value="' + esc(f.id) + '"' + (f.id === fid ? ' selected' : '') + '>' + esc(f.name) + '</option>').join('');
    return '<div class="card custom-exam-card">' +
      '<div class="part-top"><span class="part-name">' + esc(e.name || '(không tên)') + '</span>' +
      '<span style="display:flex;gap:6px;align-items:center"><span class="exam-type-badge ' + e.type + '">' + (isJson ? 'JSON' : 'PDF') + '</span>' +
      '<button class="cxp-star ' + (fav ? 'on' : '') + '" data-cxp="fav" data-id="' + e.id + '" title="' + (fav ? 'Bỏ yêu thích' : 'Đánh dấu yêu thích') + '"><i class="fa-' + (fav ? 'solid' : 'regular') + ' fa-star"></i></button></span></div>' +
      '<div class="part-meta"><span>' + (e.totalQuestions || 0) + ' câu</span><span>' + (e.createdAt ? new Date(e.createdAt).toLocaleDateString('vi-VN') : '') + '</span></div>' +
      (!isJson ? '<div class="part-meta"><span><i class="fa-solid fa-stopwatch"></i> Giờ làm bài: ' + clock((e.totalQuestions || 0) * 90) + '</span></div>' : '') +
      '<div class="part-meta"><span class="exam-owner-shared" style="display:flex;align-items:center;gap:6px;"><i class="fa-solid fa-circle-user"></i> Người tải lên: <b>' + esc(e.createdByEmail || '(không rõ)') + '</b></span></div>' +
      '<div class="cxp-folder"><i class="fa-solid fa-folder"></i><select data-cxp="move" data-id="' + e.id + '"' + (FOLD.list.length ? '' : ' disabled') + '>' + folderOpts + '</select></div>' +
      '<div class="ce-card-actions">' +
      '<button class="btn btn-primary btn-sm" data-cxp="play" data-id="' + e.id + '" data-type="' + e.type + '"><i class="fa-solid fa-play"></i> Làm bài</button>' +
      (!isJson ? '<button class="btn btn-outline btn-sm" data-cxp="view" data-id="' + e.id + '"><i class="fa-solid fa-eye"></i> Xem PDF</button>' : '') +
      (isAdmin() ? '<button class="btn btn-outline btn-sm" data-cxp="stats" data-id="' + e.id + '"><i class="fa-solid fa-chart-column"></i> Ai đã làm</button>' : '') +
      (canManage ? '<button class="btn btn-ghost btn-sm" data-cxp="del" data-id="' + e.id + '"><i class="fa-solid fa-trash"></i> Xóa</button>' : '') +
      '</div></div>';
  }

  function renderGrid() {
    const grid = document.getElementById('communityExamGrid'); if (!grid) return;
    const list = communityList();
    if (!list.length) { grid.innerHTML = emptyHtml('Chưa có ai tải đề cộng đồng nào. Hãy là người đầu tiên!'); return; }
    const items = filteredExams();
    if (!items.length) { grid.innerHTML = emptyHtml('Không có đề nào khớp tìm kiếm hoặc bộ lọc.'); return; }
    const u = me(), uid = u ? u.uid : null;
    grid.innerHTML = items.map(e => cardHtml(e, uid)).join('');
  }

  let firstRenderDone = false;
  function renderAll() {
    const grid = document.getElementById('communityExamGrid'); if (!grid) return;
    const empty = document.getElementById('communityExamEmptyState'); if (empty) empty.style.display = 'none';
    ensureBar(grid);
    renderBar(); renderGrid();
    firstRenderDone = true;
  }

  /* ============================================================ GHI LƯỢT LÀM BÀI ==== */
  const recorded = new WeakSet();
  function saveAttempt(a) {
    const u = me(), db = DB(); if (!u || !db) return;
    const doc = Object.assign({
      uid: u.uid,
      email: (u.email || '').toLowerCase(),
      displayName: u.displayName || (u.email || '').split('@')[0],
      photoURL: u.photoURL || ''
    }, a, { finishedAt: new Date().toISOString() });
    db.collection('communityExamAttempts').add(doc)
      .catch(e => console.warn('[CommunityPlus] Không lưu được lượt làm bài', e));
  }

  function hookQuiz() {
    const qz = QZ();
    if (!qz || qz.__cxpHooked || typeof qz.finishQuiz !== 'function') return;
    qz.__cxpHooked = true;
    const orig = qz.finishQuiz.bind(qz);
    qz.finishQuiz = function () {
      const st = qz.state;
      let snap = null;
      try {
        if (st && !st.isPureReview && typeof st.partId === 'string' && st.partId.indexOf('customexam_') === 0 && !recorded.has(st)) {
          const id = st.partId.slice(11);
          if (isCommunity(id)) {
            recorded.add(st);
            const total = st.totalOriginal || (st.questions || []).length || 0;
            const correct = st.firstTryCorrectIds ? st.firstTryCorrectIds.size : 0;
            snap = {
              examId: id, examName: communityName(id) || st.partName || '(không tên)', type: 'json',
              total: total, correct: correct, wrong: Math.max(0, total - correct),
              score: total ? round2(correct / total * 10) : 0,
              timeSec: Math.round((Date.now() - st.startTime) / 1000),
              startedAt: new Date(st.startTime).toISOString()
            };
          }
        }
      } catch (e) { console.warn('[CommunityPlus] hookQuiz', e); }
      const r = orig();
      if (snap) saveAttempt(snap);
      return r;
    };
  }

  function hookPdf() {
    const p = PEM();
    if (!p || p.__cxpHooked || typeof p.submit !== 'function') return;
    p.__cxpHooked = true;
    const orig = p.submit.bind(p);
    p.submit = function () {
      const st = p.state;
      const pending = !!(st && !st.finished);
      const r = orig();
      try {
        if (pending && st && st.finished && !recorded.has(st) && st.exam && isCommunity(st.exam.id)) {
          recorded.add(st);
          const ex = st.exam, total = ex.totalQuestions || 0;
          let correct = 0;
          for (let i = 1; i <= total; i++) { if (st.answers[i] && st.answers[i] === ex.answerKey[i]) correct++; }
          saveAttempt({
            examId: ex.id, examName: communityName(ex.id) || ex.name || '(không tên)', type: 'pdf',
            total: total, correct: correct, wrong: total - correct,
            score: total ? round2(correct / total * 10) : 0,
            timeSec: Math.round((Date.now() - st.startTime) / 1000),
            startedAt: new Date(st.startTime).toISOString()
          });
        }
      } catch (e) { console.warn('[CommunityPlus] hookPdf', e); }
      return r;
    };
  }

  function hookRender() {
    const c = CEU();
    if (!c || c.__cxpRender) return;
    c.__cxpRender = true;
    c.render = function () { renderAll(); };
    renderAll();
  }

  /* ============================================================ THỐNG KÊ (ADMIN) ==== */
  let attemptCache = { at: 0, list: [] };
  async function loadAttempts(force) {
    if (!force && Date.now() - attemptCache.at < 30000) return attemptCache.list;
    const s = await DB().collection('communityExamAttempts').get();
    attemptCache = { at: Date.now(), list: s.docs.map(d => Object.assign({ id: d.id }, d.data())) };
    return attemptCache.list;
  }
  function summarize(arr) {
    const sorted = arr.slice().sort((a, b) => toMs(b.finishedAt) - toMs(a.finishedAt));
    const n = sorted.length;
    const best = Math.max.apply(null, sorted.map(x => Number(x.score) || 0));
    const avg = Math.round(sorted.reduce((s, x) => s + (Number(x.timeSec) || 0), 0) / n);
    return { n: n, best: best, last: sorted[0], avg: avg, sorted: sorted };
  }
  function groupBy(arr, fn) {
    const m = new Map();
    arr.forEach(a => { const k = fn(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); });
    return m;
  }
  function histTable(sorted) {
    return '<div class="cxp-wrap"><table class="cxp-tbl"><thead><tr><th>Lần</th><th>Thời điểm nộp</th><th>Điểm</th><th>Đúng / Tổng</th><th>Thời gian làm</th><th>Loại đề</th></tr></thead><tbody>' +
      sorted.map((a, i) => '<tr><td>' + (sorted.length - i) + '</td><td>' + dt(a.finishedAt) + '</td><td><b>' + Number(a.score || 0).toFixed(2) + '</b></td><td>' + (a.correct || 0) + ' / ' + (a.total || 0) + '</td><td>' + dur(a.timeSec) + '</td><td>' + (a.type === 'pdf' ? 'PDF' : 'JSON') + '</td></tr>').join('') +
      '</tbody></table></div>';
  }
  function defaultExamId(list) {
    const c = new Map();
    list.forEach(a => c.set(a.examId, (c.get(a.examId) || 0) + 1));
    const ids = [...c.keys()];
    if (ids.length) return ids.sort((a, b) => c.get(b) - c.get(a))[0];
    return communityList()[0] ? communityList()[0].id : '';
  }

  let ST = null;
  async function openStats(examId) {
    if (!isAdmin()) return toast('error', 'Không có quyền', 'Chỉ quản trị viên xem được thống kê');
    const m = modal('<div id="cxpStBox"><div class="cxp-empty"><i class="fa-solid fa-spinner fa-spin"></i> Đang tải lịch sử làm bài...</div></div>', 'cxp-wide');
    let list = [];
    try { list = await loadAttempts(true); }
    catch (e) {
      $('#cxpStBox', m.el).innerHTML = '<div style="color:var(--danger);padding:20px">Không tải được: ' + esc(e.message) + ' (kiểm tra Firestore Rules cho communityExamAttempts)</div>';
      return;
    }
    ST = { el: m.el, all: list, tab: 'exam', examId: examId || defaultExamId(list), uid: null, open: new Set() };
    m.el.addEventListener('click', stClick);
    m.el.addEventListener('change', stChange);
    paintStats();
  }
  function examName(id) {
    const c = communityName(id); if (c) return c;
    const a = ST.all.find(x => x.examId === id);
    return a ? (a.examName || '(đề đã xoá)') : id;
  }
  function paintStats() {
    const box = $('#cxpStBox', ST.el); if (!box) return;
    const L = ST.all, users = new Map();
    L.forEach(a => { if (!users.has(a.uid)) users.set(a.uid, { uid: a.uid, name: a.displayName || a.email || '', email: a.email || '' }); });
    const examsWithAttempts = new Set(L.map(a => a.examId)).size;
    const cards = '<div class="cxp-stats"><div><b>' + L.length + '</b><span>Tổng lượt làm</span></div><div><b>' + users.size + '</b><span>Học viên đã làm</span></div><div><b>' + examsWithAttempts + '</b><span>Đề có lượt làm</span></div></div>';
    const tabs = '<div class="cxp-tabs"><span class="cxp-chip ' + (ST.tab === 'exam' ? 'on' : '') + '" data-st="tab" data-v="exam"><i class="fa-solid fa-file-lines"></i> Theo đề</span><span class="cxp-chip ' + (ST.tab === 'user' ? 'on' : '') + '" data-st="tab" data-v="user"><i class="fa-solid fa-user"></i> Theo học viên</span></div>';
    const body = ST.tab === 'exam' ? examView(users) : userView(users);
    box.innerHTML = '<h3 style="font-size:17px;font-weight:800;margin-bottom:12px"><i class="fa-solid fa-chart-column" style="color:var(--accent)"></i> Thống kê làm bài đề cộng đồng</h3>' +
      cards + tabs + body +
      '<div class="modal-actions" style="margin-top:16px"><button class="btn btn-primary" data-st="close">Đóng</button></div>';
  }
  function examView(users) {
    const ids = [...new Set(communityList().map(e => e.id).concat(ST.all.map(a => a.examId)))];
    const cur = ST.examId || (ids[0] || '');
    const select = '<select id="cxpStEx" class="select-box" style="width:100%;margin-bottom:12px">' +
      ids.map(id => '<option value="' + esc(id) + '"' + (id === cur ? ' selected' : '') + '>' + esc(examName(id)) + ' (' + ST.all.filter(a => a.examId === id).length + ' lượt)</option>').join('') + '</select>';
    const items = ST.all.filter(a => a.examId === cur);
    if (!items.length) return select + '<div class="cxp-empty">Đề này chưa có lượt làm nào.</div>';
    const groups = [...groupBy(items, a => a.uid).entries()]
      .map(([uid, arr]) => ({ uid: uid, arr: arr, s: summarize(arr) }))
      .sort((a, b) => toMs(b.s.last.finishedAt) - toMs(a.s.last.finishedAt));
    const rows = groups.map(g => {
      const u = users.get(g.uid) || {};
      const key = 'e|' + cur + '|' + g.uid;
      const open = ST.open.has(key);
      return '<tr><td><b>' + esc(u.name || '') + '</b></td><td>' + esc(g.arr[0].email || u.email || '') + '</td><td>' + g.s.n + '</td>' +
        '<td><b>' + g.s.best.toFixed(2) + '</b></td><td>' + Number(g.s.last.score || 0).toFixed(2) + '</td><td>' + dur(g.s.avg) + '</td><td>' + dt(g.s.last.finishedAt) + '</td>' +
        '<td><button class="btn btn-outline btn-sm" data-st="toggle" data-k="' + esc(key) + '">' + (open ? 'Ẩn' : 'Lịch sử') + '</button></td></tr>' +
        (open ? '<tr class="cxp-hist"><td colspan="8">' + histTable(g.s.sorted) + '</td></tr>' : '');
    }).join('');
    return select + '<div class="cxp-wrap"><table class="cxp-tbl"><thead><tr><th>Học viên</th><th>Email</th><th>Số lần</th><th>Điểm cao nhất</th><th>Điểm gần nhất</th><th>Thời gian TB</th><th>Lần gần nhất</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>';
  }
  function userView(users) {
    const list = [...users.values()].sort((a, b) => String(a.name).localeCompare(String(b.name), 'vi'));
    if (!list.length) return '<div class="cxp-empty">Chưa có học viên nào làm đề.</div>';
    if (!ST.uid || !users.has(ST.uid)) ST.uid = list[0].uid;
    const cur = ST.uid;
    const select = '<select id="cxpStUser" class="select-box" style="width:100%;margin-bottom:12px">' +
      list.map(u => '<option value="' + esc(u.uid) + '"' + (u.uid === cur ? ' selected' : '') + '>' + esc(u.name) + ' — ' + esc(u.email) + '</option>').join('') + '</select>';
    const items = ST.all.filter(a => a.uid === cur);
    const groups = [...groupBy(items, a => a.examId).entries()]
      .map(([examId, arr]) => ({ examId: examId, arr: arr, s: summarize(arr) }))
      .sort((a, b) => toMs(b.s.last.finishedAt) - toMs(a.s.last.finishedAt));
    const rows = groups.map(g => {
      const key = 'u|' + cur + '|' + g.examId;
      const open = ST.open.has(key);
      const type = g.s.last.type === 'pdf' ? 'PDF' : 'JSON';
      return '<tr><td><b>' + esc(examName(g.examId)) + '</b></td><td>' + type + '</td><td>' + g.s.n + '</td>' +
        '<td><b>' + g.s.best.toFixed(2) + '</b></td><td>' + Number(g.s.last.score || 0).toFixed(2) + '</td><td>' + dur(g.s.avg) + '</td><td>' + dt(g.s.last.finishedAt) + '</td>' +
        '<td><button class="btn btn-outline btn-sm" data-st="toggle" data-k="' + esc(key) + '">' + (open ? 'Ẩn' : 'Lịch sử') + '</button></td></tr>' +
        (open ? '<tr class="cxp-hist"><td colspan="8">' + histTable(g.s.sorted) + '</td></tr>' : '');
    }).join('');
    const table = groups.length
      ? '<div class="cxp-wrap"><table class="cxp-tbl"><thead><tr><th>Đề</th><th>Loại</th><th>Số lần</th><th>Điểm cao nhất</th><th>Điểm gần nhất</th><th>Thời gian TB</th><th>Lần gần nhất</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      : '<div class="cxp-empty">Học viên này chưa làm đề nào.</div>';
    return select + table;
  }
  function stClick(e) {
    const el = e.target.closest('[data-st]'); if (!el || !ST) return;
    const a = el.dataset.st;
    if (a === 'tab') { ST.tab = el.dataset.v; paintStats(); }
    else if (a === 'toggle') { const k = el.dataset.k; if (ST.open.has(k)) ST.open.delete(k); else ST.open.add(k); paintStats(); }
    else if (a === 'close') { ST.el.remove(); ST = null; }
  }
  function stChange(e) {
    if (!ST) return;
    if (e.target.id === 'cxpStEx') { ST.examId = e.target.value; paintStats(); }
    else if (e.target.id === 'cxpStUser') { ST.uid = e.target.value; paintStats(); }
  }

  /* ============================================================ SỰ KIỆN ==== */
  function onClick(e) {
    const t = e.target.closest('[data-cxp]'); if (!t) return;
    if (!t.closest('#view-community')) return;
    const act = t.dataset.cxp, id = t.dataset.id, v = t.dataset.v;
    switch (act) {
      case 'filter': S.filter = v; renderAll(); break;
      case 'fav': toggleFav(id); break;
      case 'play':
        if (t.dataset.type === 'json') { const qz = QZ(); if (qz) qz.startCustomExam(id); }
        else { const p = PEM(); if (p) p.start(id); }
        break;
      case 'view': { const c = CEU(); if (c && c.viewPdf) c.viewPdf(id); break; }
      case 'del': { const c = CEU(); if (c && c.confirmDelete) c.confirmDelete(id); break; }
      case 'stats': openStats(id); break;
      case 'statsall': openStats(''); break;
      case 'newfolder': if (isAdmin()) folderDialog(null); break;
      case 'frename': if (isAdmin()) folderDialog(folderById(v)); break;
      case 'fdel': if (isAdmin()) deleteFolderDialog(v); break;
    }
  }
  function onChange(e) {
    const t = e.target;
    if (t.matches && t.matches('select[data-cxp="move"]')) setFolder(t.dataset.id, t.value);
  }
  function onInput(e) {
    if (e.target.id === 'cxpQ') { S.q = e.target.value; renderGrid(); }
  }

  /* ============================================================ KHỞI ĐỘNG ==== */
  function tick() {
    hookQuiz();
    hookPdf();
    if (!CEU()) return;
    if (!CEU().__cxpRender) hookRender();
    if (me() && DB()) { startPrefs(); startFolders(); }
    if (!firstRenderDone && communityList().length) renderAll();
  }

  function init() {
    injectCss();
    document.addEventListener('click', onClick);
    document.addEventListener('change', onChange);
    document.addEventListener('input', onInput);
    tick();
    setInterval(tick, 1000);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  window.CommunityPlus = { openStats: openStats, renderAll: renderAll };
})();
