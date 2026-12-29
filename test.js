/* ============================================================================
   MODULE: KIỂM TRA TRỰC TUYẾN (test.js)
   - Hoàn toàn độc lập, không sửa code/logic gốc của hệ thống.
   - Tích hợp sẵn:
     1. Quản lý đề thi (Admin): Upload JSON câu hỏi / file đề PDF-Word /
        file đáp án riêng (JSON có giải thích, Excel, Word/PDF), chỉnh sửa, xóa.
     2. Làm bài (User): Hiển thị toàn bộ câu hỏi cùng lúc, chọn/đổi đáp án
        thoải mái, ẩn đáp án/điểm cho đến khi nộp, tự tính điểm
        Điểm = (10 / Tổng số câu) * Số câu đúng, tự nộp khi hết giờ.
     3. Xem kết quả: Điểm, số câu đúng/sai/bỏ trống, đáp án đúng, giải thích,
        xem/tải file đáp án do Admin cung cấp.
     4. Đã làm đề: Hiện thêm nút "Xem đáp án" ngay trên danh sách đề để xem lại
        đáp án chi tiết từng câu hỏi của lần làm gần nhất.
     5. Lịch sử làm bài (Admin): Xem từng user, bắt đầu/kết thúc/tổng giờ,
        nhật ký thao tác chi tiết, xem lại toàn bộ bài làm, và XÓA lịch sử.
     6. Bảng xếp hạng trực tiếp (Realtime): Riêng cho từng đề thi; nếu 1 user
        làm nhiều lần sẽ tự động lấy lần làm bài gần nhất.
     7. Cảnh báo thời gian: Đồng hồ luôn hiển thị, 5 phút cuối chuyển đỏ +
        nhắc nhở liên tục.
   ========================================================================== */
(function () {
  'use strict';

  const COL_EXAMS = 'onlineTests';
  const COL_ATTEMPTS = 'onlineTestAttempts';
  const CHUNK_RAW_BYTES = 700 * 1024;
  const MAX_FILE_BYTES = 15 * 1024 * 1024;

  const state = {
    exams: [],
    myLatestAttempts: {},  // { [examId]: attemptObj } - lưu lần làm gần nhất của user hiện tại
    unsubExams: null,
    unsubMyAttempts: null,
    unsubLeaderboard: null,
    activeExam: null,
    activeFileUrl: null,
    activeAnswerFileUrl: null,
    answers: {},           // { "1": "A", "2": "C", ... }
    actionLogs: [],        // [{ type, qNum, from, to, ts, relSec }]
    timerInterval: null,
    timeLeftSec: 0,
    totalSec: 0,
    startedAt: null,
    warned5Min: false,
    warned1Min: false,
    submitted: false,
    editingExamId: null,
    leaderboardExamId: null,
    adminHistoryExamId: null,
    _cachedAttempts: []
  };

  /* ------------------------- TIỆN ÍCH CHUNG ------------------------- */
  function isAdmin() {
    return typeof AuthManager !== 'undefined' && AuthManager.isAdmin();
  }
  function currentUser() {
    return (typeof AuthManager !== 'undefined' && AuthManager.currentUser) || null;
  }
  function toast(type, title, msg) {
    if (typeof UIManager !== 'undefined' && UIManager.toast) UIManager.toast(type, title, msg);
    else alert(`${title}: ${msg || ''}`);
  }
  function confirmBox(title, msg, onOk) {
    if (typeof UIManager !== 'undefined' && UIManager.confirm) UIManager.confirm(title, msg, onOk);
    else if (confirm(`${title}\n${msg}`)) onOk();
  }
  function esc(str) {
    return typeof Utils !== 'undefined' && Utils.escapeHtml
      ? Utils.escapeHtml(str)
      : String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const p = n => String(n).padStart(2, '0');
    return h > 0 ? `${p(h)}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
  }
  function fmtDateTime(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—' : d.toLocaleString('vi-VN');
  }
  function fmtTimeOnly(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—' : d.toLocaleTimeString('vi-VN');
  }
  function round2(n) {
    return Math.round(n * 100) / 100;
  }
  function calcScore(correct, total) {
    if (!total || total <= 0) return 0;
    return round2((10 / total) * correct);
  }
  function getDb() {
    return typeof fbDb !== 'undefined' ? fbDb : null;
  }
  function getUserKey(r) {
    return r.uid || (r.email ? r.email.toLowerCase() : '') || r.id;
  }
  function getTimestampMs(iso) {
    const t = new Date(iso || 0).getTime();
    return isNaN(t) ? 0 : t;
  }

  /* ------------------- LƯU / TẢI FILE (CHUNKS BASE64) ------------------- */
  function fileToBase64(fileOrBlob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const res = String(reader.result || '');
        const idx = res.indexOf(',');
        resolve(idx >= 0 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(new Error('Không đọc được file'));
      reader.readAsDataURL(fileOrBlob);
    });
  }

  async function saveFileToSubcollection(docRef, subColName, file) {
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`File "${file.name}" quá lớn (tối đa ${Math.round(MAX_FILE_BYTES / 1048576)}MB).`);
    }
    const chunkCount = Math.max(1, Math.ceil(file.size / CHUNK_RAW_BYTES));
    const writes = [];
    for (let i = 0; i < chunkCount; i++) {
      const slice = file.slice(i * CHUNK_RAW_BYTES, Math.min(file.size, (i + 1) * CHUNK_RAW_BYTES));
      writes.push(
        fileToBase64(slice).then(data =>
          docRef.collection(subColName).doc(String(i)).set({ index: i, data })
        )
      );
    }
    await Promise.all(writes);
    return { name: file.name, mime: file.type || 'application/octet-stream', size: file.size, chunkCount };
  }

  async function loadFileUrlFromSubcollection(docRef, subColName, meta) {
    if (!meta || !meta.chunkCount) return null;
    const snap = await docRef.collection(subColName).orderBy('index', 'asc').get();
    if (snap.empty) return null;
    const parts = snap.docs.map(d => {
      const bin = atob(d.data().data);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      return arr;
    });
    const blob = new Blob(parts, { type: meta.mime || 'application/octet-stream' });
    return URL.createObjectURL(blob);
  }

  async function deleteSubcollection(docRef, subColName) {
    const snap = await docRef.collection(subColName).get();
    await Promise.all(snap.docs.map(d => d.ref.delete()));
  }

  /* ------------------------- INJECT CSS ------------------------- */
  function injectStyles() {
    if (document.getElementById('ot-styles')) return;
    const style = document.createElement('style');
    style.id = 'ot-styles';
    style.textContent = `
      .ot-toolbar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between;margin-bottom:18px;}
      .ot-tabs{display:flex;gap:8px;flex-wrap:wrap;}
      .ot-tab{padding:8px 16px;border-radius:20px;font-size:13px;font-weight:700;border:1.5px solid var(--card-border);background:var(--card-bg);color:var(--text-main);cursor:pointer;transition:var(--trans);}
      .ot-tab.active{background:linear-gradient(135deg,var(--blue-500),var(--cyan-500));color:#fff;border-color:transparent;}
      .ot-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:16px;}
      .ot-exam-card{padding:18px;display:flex;flex-direction:column;gap:10px;}
      .ot-exam-title{font-size:15.5px;font-weight:800;line-height:1.35;}
      .ot-meta-row{display:flex;flex-wrap:wrap;gap:10px;font-size:12px;color:var(--text-muted);font-weight:600;}
      .ot-badge{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:20px;font-size:11px;font-weight:700;}
      .ot-badge.blue{background:rgba(20,120,212,.14);color:var(--blue-600);}
      .ot-badge.green{background:rgba(22,199,132,.15);color:var(--success-dark);}
      .ot-badge.red{background:rgba(239,68,68,.15);color:var(--danger-dark);}
      .ot-badge.amber{background:rgba(245,158,11,.15);color:var(--warning);}
      .ot-actions{display:flex;gap:8px;flex-wrap:wrap;margin-top:4px;}

      /* Sticky timer bar khi làm bài */
      .ot-runner-topbar{
        position:sticky;top:var(--topbar-h);z-index:70;
        display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;
        padding:12px 18px;margin-bottom:18px;border-radius:14px;
        background:var(--card-bg-solid);border:1.5px solid var(--card-border);box-shadow:var(--shadow-md);
        transition:all .3s ease;
      }
      .ot-runner-topbar.ot-warn-red{
        background:linear-gradient(90deg,rgba(239,68,68,.16),rgba(220,38,38,.08));
        border-color:var(--danger);
        box-shadow:0 0 0 3px rgba(239,68,68,.22), 0 8px 24px rgba(239,68,68,.2);
        animation:otPulseBorder 1.1s infinite;
      }
      @keyframes otPulseBorder{0%,100%{transform:scale(1);}50%{transform:scale(1.008);}}
      .ot-clock{
        display:inline-flex;align-items:center;gap:8px;padding:8px 16px;border-radius:12px;
        font-size:19px;font-weight:900;background:rgba(20,120,212,.12);color:var(--accent);min-width:120px;justify-content:center;
      }
      .ot-runner-topbar.ot-warn-red .ot-clock{background:var(--danger);color:#fff;animation:pulse 1s infinite;}
      .ot-warn-banner{
        display:none;margin-bottom:14px;padding:12px 16px;border-radius:12px;
        background:rgba(239,68,68,.12);border:1.5px solid var(--danger);color:var(--danger-dark);
        font-weight:700;font-size:13.5px;align-items:center;gap:10px;
      }
      .ot-warn-banner.show{display:flex;}

      /* Danh sách toàn bộ câu hỏi */
      .ot-questions-wrap{display:flex;flex-direction:column;gap:16px;}
      .ot-q-card{padding:20px;border-radius:14px;background:var(--card-bg);border:1.5px solid var(--card-border);transition:var(--trans);}
      .ot-q-card:hover,.ot-q-card.ot-focused{border-color:var(--blue-400);}
      .ot-q-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;gap:8px;}
      .ot-q-num{background:linear-gradient(135deg,var(--blue-500),var(--cyan-500));color:#fff;padding:4px 12px;border-radius:20px;font-size:12.5px;font-weight:800;}
      .ot-q-text{font-size:15px;font-weight:700;line-height:1.55;margin-bottom:12px;white-space:pre-wrap;}
      .ot-opts{display:flex;flex-direction:column;gap:8px;}
      .ot-opt{
        display:flex;align-items:center;gap:12px;padding:11px 14px;border-radius:12px;
        border:1.5px solid var(--card-border);cursor:pointer;transition:var(--trans);background:var(--card-bg-solid);
      }
      .ot-opt:hover{border-color:var(--blue-400);background:rgba(20,120,212,.05);}
      .ot-opt.selected{border-color:var(--accent);background:rgba(20,120,212,.12);}
      .ot-opt.correct{border-color:var(--success);background:rgba(22,199,132,.14);}
      .ot-opt.wrong{border-color:var(--danger);background:rgba(239,68,68,.12);}
      .ot-opt-key{
        width:26px;height:26px;border-radius:50%;border:2px solid var(--card-border);
        display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;flex-shrink:0;
      }
      .ot-opt.selected .ot-opt-key{background:var(--accent);border-color:var(--accent);color:#fff;}
      .ot-opt.correct .ot-opt-key{background:var(--success);border-color:var(--success);color:#fff;}
      .ot-opt.wrong .ot-opt-key{background:var(--danger);border-color:var(--danger);color:#fff;}

      .ot-nav-chips{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:16px;}
      .ot-nav-chip{
        width:34px;height:34px;border-radius:9px;border:1.5px solid var(--card-border);
        display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:700;cursor:pointer;background:var(--card-bg-solid);
      }
      .ot-nav-chip.answered{background:var(--accent);color:#fff;border-color:var(--accent);}
      .ot-explain{margin-top:12px;padding:12px 14px;border-radius:10px;background:rgba(20,120,212,.08);border-left:4px solid var(--accent);font-size:13px;line-height:1.55;white-space:pre-wrap;}
      .ot-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:14px;}
      @media(max-width:768px){.ot-form-grid{grid-template-columns:1fr;}}
      .ot-modal-overlay{position:fixed;inset:0;background:rgba(3,19,36,.6);backdrop-filter:blur(4px);display:none;align-items:center;justify-content:center;z-index:350;padding:18px;}
      .ot-modal-overlay.show{display:flex;}
      .ot-modal-box{background:var(--card-bg-solid);border:1px solid var(--card-border);border-radius:18px;padding:24px;max-width:860px;width:100%;max-height:90vh;overflow-y:auto;box-shadow:var(--shadow-lg);}
      .ot-file-viewer{width:100%;height:70vh;border:1px solid var(--card-border);border-radius:12px;background:#525659;}
      .ot-log-list{display:flex;flex-direction:column;gap:6px;max-height:320px;overflow-y:auto;padding-right:4px;}
      .ot-log-item{padding:8px 12px;border-radius:9px;background:rgba(20,120,212,.06);font-size:12.5px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;}
      .ot-rank-1{color:#f59e0b;font-weight:900;}
      .ot-rank-2{color:#64748b;font-weight:900;}
      .ot-rank-3{color:#b45309;font-weight:900;}
    `;
    document.head.appendChild(style);
  }

  /* ------------------------- INJECT DOM ------------------------- */
  function injectDom() {
    const navTarget = document.querySelector('.nav-item[data-view="customExam"]') || document.querySelector('.nav-item[data-view="parts"]');
    if (navTarget && !document.querySelector('.nav-item[data-view="onlineTest"]')) {
      const btn = document.createElement('button');
      btn.className = 'nav-item';
      btn.dataset.view = 'onlineTest';
      btn.innerHTML = '<i class="fa-solid fa-clipboard-check"></i> Kiểm tra trực tuyến';
      navTarget.insertAdjacentElement('afterend', btn);
      btn.addEventListener('click', () => {
        if (typeof UIManager !== 'undefined') UIManager.navigate('onlineTest');
      });
    }

    const mainEl = document.querySelector('main.content');
    if (mainEl && !document.getElementById('view-onlineTest')) {
      const sec = document.createElement('section');
      sec.className = 'view';
      sec.id = 'view-onlineTest';
      sec.innerHTML = `
        <div class="section-head">
          <div>
            <h2><i class="fa-solid fa-clipboard-check" style="color:var(--accent);"></i> Kiểm tra trực tuyến</h2>
            <p>Làm bài có tính giờ, cảnh báo 5 phút cuối, bảng xếp hạng trực tiếp và lưu nhật ký thao tác chi tiết.</p>
          </div>
          <div class="ot-tabs" id="otMainTabs">
            <button class="ot-tab active" data-tab="list"><i class="fa-solid fa-list"></i> Danh sách đề</button>
            <button class="ot-tab" data-tab="leaderboard"><i class="fa-solid fa-trophy"></i> Bảng xếp hạng</button>
            <button class="ot-tab ot-admin-only" data-tab="admin" style="display:none;"><i class="fa-solid fa-screwdriver-wrench"></i> Quản lý đề (Admin)</button>
            <button class="ot-tab ot-admin-only" data-tab="history" style="display:none;"><i class="fa-solid fa-clock-rotate-left"></i> Lịch sử & Nhật ký (Admin)</button>
          </div>
        </div>

        <!-- TAB: DANH SÁCH ĐỀ -->
        <div id="otTab-list">
          <div id="otExamListEmpty" class="empty-state" style="display:none;">
            <i class="fa-solid fa-file-circle-question"></i>
            <p>Chưa có đề kiểm tra trực tuyến nào.</p>
          </div>
          <div id="otExamGrid" class="ot-grid"></div>
        </div>

        <!-- TAB: BẢNG XẾP HẠNG TRỰC TIẾP -->
        <div id="otTab-leaderboard" style="display:none;">
          <div class="card" style="padding:20px;">
            <div class="ot-toolbar">
              <div>
                <h3 style="font-size:16px;font-weight:800;"><i class="fa-solid fa-trophy" style="color:var(--star);"></i> Bảng xếp hạng trực tiếp</h3>
                <p style="font-size:12.5px;color:var(--text-muted);">Tự động cập nhật khi có bài nộp mới (mỗi thí sinh tính theo lần làm bài gần nhất).</p>
              </div>
              <select class="select-box" id="otLbExamSelect"></select>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>Hạng</th><th>Thí sinh</th><th>Điểm</th><th>Đúng / Tổng</th><th>Thời gian làm</th><th>Thời điểm nộp</th></tr>
                </thead>
                <tbody id="otLbTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- TAB: QUẢN LÝ ĐỀ (ADMIN) -->
        <div id="otTab-admin" style="display:none;">
          <div class="card" style="padding:22px;margin-bottom:20px;">
            <h3 style="font-size:16px;font-weight:800;margin-bottom:14px;" id="otFormTitle">
              <i class="fa-solid fa-plus-circle" style="color:var(--accent);"></i> Tạo đề kiểm tra mới
            </h3>
            <div class="ot-form-grid">
              <div class="input-group">
                <label>Tên đề kiểm tra *</label>
                <input type="text" id="otInputTitle" class="text-input" placeholder="VD: Kiểm tra giữa kỳ môn Kinh tế">
              </div>
              <div class="input-group">
                <label>Thời gian làm bài (phút) *</label>
                <input type="number" id="otInputDuration" class="text-input" min="1" max="300" value="45">
              </div>
              <div class="input-group">
                <label>Số câu hỏi (tự cập nhật khi upload JSON)</label>
                <input type="number" id="otInputTotalQ" class="text-input" min="1" max="300" value="20">
              </div>
              <div class="input-group">
                <label>Mô tả / ghi chú</label>
                <input type="text" id="otInputDesc" class="text-input" placeholder="VD: Không sử dụng tài liệu...">
              </div>
            </div>

            <div class="ot-form-grid" style="margin-top:8px;">
              <div class="input-group">
                <label>Upload đề thi (JSON câu hỏi, hoặc PDF/Word)</label>
                <input type="file" id="otInputExamFile" class="text-input" accept=".json,.pdf,.doc,.docx">
                <small style="color:var(--text-muted);font-size:11.5px;">JSON: mảng <code>[{id, question, options:{A..D}, answer, explanation}]</code></small>
              </div>
              <div class="input-group">
                <label>Upload đáp án riêng (JSON có giải thích, Excel, Word hoặc PDF)</label>
                <input type="file" id="otInputAnswerFile" class="text-input" accept=".json,.xlsx,.xls,.pdf,.doc,.docx">
                <small style="color:var(--text-muted);font-size:11.5px;">Hỗ trợ cả giải thích chi tiết (explanation) hoặc file đáp án để user xem/tải sau khi nộp.</small>
              </div>
            </div>

            <div id="otAdminFormStatus" style="margin:10px 0;font-size:13px;"></div>
            <div style="display:flex;gap:10px;flex-wrap:wrap;">
              <button class="btn btn-primary" id="otSaveExamBtn"><i class="fa-solid fa-floppy-disk"></i> Lưu đề kiểm tra</button>
              <button class="btn btn-outline" id="otCancelEditBtn" style="display:none;"><i class="fa-solid fa-xmark"></i> Hủy chỉnh sửa</button>
            </div>
          </div>

          <div class="card" style="padding:20px;">
            <h3 style="font-size:15px;font-weight:800;margin-bottom:12px;">Danh sách đề đã tạo</h3>
            <div class="table-wrap">
              <table class="data-table">
                <thead><tr><th>Tên đề</th><th>Số câu</th><th>Thời gian</th><th>Loại đề</th><th>Đáp án</th><th>Hành động</th></tr></thead>
                <tbody id="otAdminExamTable"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- TAB: LỊCH SỬ & NHẬT KÝ (ADMIN) -->
        <div id="otTab-history" style="display:none;">
          <div class="card" style="padding:20px;">
            <div class="ot-toolbar">
              <div>
                <h3 style="font-size:16px;font-weight:800;"><i class="fa-solid fa-user-clock" style="color:var(--accent);"></i> Lịch sử làm bài & Nhật ký thao tác</h3>
                <p style="font-size:12.5px;color:var(--text-muted);">Theo dõi chi tiết từng user, thời gian bắt đầu/kết thúc, lịch sử chọn/đổi đáp án và xóa lịch sử.</p>
              </div>
              <select class="select-box" id="otHistExamSelect"></select>
            </div>
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr><th>Thí sinh</th><th>Đề thi</th><th>Điểm</th><th>Bắt đầu</th><th>Kết thúc</th><th>Tổng giờ</th><th>Số thao tác</th><th>Hành động</th></tr>
                </thead>
                <tbody id="otHistTableBody"></tbody>
              </table>
            </div>
          </div>
        </div>

        <!-- MÀN HÌNH LÀM BÀI -->
        <div id="otRunnerArea" style="display:none;">
          <div class="ot-runner-topbar" id="otRunnerTopbar">
            <div>
              <div style="font-weight:800;font-size:15px;" id="otRunTitle">-</div>
              <div style="font-size:12px;color:var(--text-muted);" id="otRunMeta">Đã làm: 0/0</div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <div class="ot-clock" id="otRunClock"><i class="fa-solid fa-stopwatch"></i> <span id="otRunClockVal">00:00</span></div>
              <button class="btn btn-primary btn-sm" id="otSubmitBtn"><i class="fa-solid fa-paper-plane"></i> Nộp bài</button>
              <button class="btn btn-outline btn-sm" id="otExitRunBtn"><i class="fa-solid fa-arrow-left"></i> Thoát</button>
            </div>
          </div>

          <div class="ot-warn-banner" id="otWarnBanner">
            <i class="fa-solid fa-triangle-exclamation"></i>
            <span id="otWarnBannerText">Cảnh báo: Chỉ còn dưới 5 phút! Hãy kiểm tra lại đáp án và nộp bài trước khi hết giờ.</span>
          </div>

          <div id="otRunFileWrap" class="card" style="padding:14px;margin-bottom:16px;display:none;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px;">
              <b><i class="fa-solid fa-file-lines"></i> Tài liệu đề thi</b>
              <a id="otRunFileDownload" class="btn btn-outline btn-sm" target="_blank" download><i class="fa-solid fa-download"></i> Mở / Tải đề</a>
            </div>
            <iframe id="otRunFileFrame" class="ot-file-viewer" style="display:none;"></iframe>
          </div>

          <div class="ot-nav-chips" id="otNavChips"></div>
          <div class="ot-questions-wrap" id="otQuestionsWrap"></div>

          <div style="margin-top:20px;display:flex;justify-content:center;">
            <button class="btn btn-primary" id="otSubmitBtnBottom"><i class="fa-solid fa-flag-checkered"></i> Hoàn thành & Nộp bài</button>
          </div>
        </div>

        <!-- MÀN HÌNH KẾT QUẢ / XEM ĐÁP ÁN CHI TIẾT -->
        <div id="otResultArea" style="display:none;">
          <div class="card result-card" style="max-width:760px;">
            <div class="result-score-ring">
              <svg width="170" height="170">
                <circle cx="85" cy="85" r="74" stroke="rgba(20,120,212,.12)" stroke-width="12" fill="none"/>
                <circle cx="85" cy="85" r="74" stroke="url(#gradRingOt)" stroke-width="12" fill="none" stroke-linecap="round" id="otResRing" stroke-dasharray="465" stroke-dashoffset="465"/>
                <defs><linearGradient id="gradRingOt" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="#1478d4"/><stop offset="100%" stop-color="#22d3ee"/></linearGradient></defs>
              </svg>
              <div class="ring-val"><b id="otResScore">0.00</b><span>/ 10 ĐIỂM</span></div>
            </div>
            <div id="otResTitle" style="font-size:17px;font-weight:800;margin-bottom:8px;"></div>
            <div id="otResSubMeta" style="font-size:12.5px;color:var(--text-muted);margin-bottom:10px;"></div>
            <div class="result-stats" style="grid-template-columns:repeat(4,1fr);">
              <div><b id="otResCorrect" style="color:var(--success-dark);">0</b><span>Câu đúng</span></div>
              <div><b id="otResWrong" style="color:var(--danger-dark);">0</b><span>Câu sai</span></div>
              <div><b id="otResBlank">0</b><span>Chưa chọn</span></div>
              <div><b id="otResTime">00:00</b><span>Thời gian</span></div>
            </div>
            <div id="otResAnswerFileBox" style="margin:16px 0;display:none;">
              <a id="otResAnswerFileLink" class="btn btn-success btn-sm" target="_blank" download><i class="fa-solid fa-file-arrow-down"></i> Xem / Tải file đáp án do Admin cung cấp</a>
            </div>
            <div class="result-actions">
              <button class="btn btn-outline" id="otResBackBtn"><i class="fa-solid fa-arrow-left"></i> Về danh sách đề</button>
              <button class="btn btn-primary" id="otResLbBtn"><i class="fa-solid fa-trophy"></i> Xem bảng xếp hạng</button>
            </div>
          </div>
          <div class="card" style="padding:20px;margin-top:20px;">
            <h3 style="font-size:15px;font-weight:800;margin-bottom:14px;"><i class="fa-solid fa-list-check"></i> Chi tiết đáp án & Giải thích</h3>
            <div id="otResDetailWrap" class="ot-questions-wrap"></div>
          </div>
        </div>

        <!-- MODAL CHI TIẾT NHẬT KÝ THAO TÁC (ADMIN) -->
        <div class="ot-modal-overlay" id="otAttemptModal">
          <div class="ot-modal-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px;">
              <h3 style="font-size:16px;font-weight:800;" id="otModalTitle">Chi tiết bài làm</h3>
              <button class="icon-btn" id="otCloseModalBtn"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div id="otModalBody"></div>
          </div>
        </div>
      `;
      mainEl.appendChild(sec);
    }

    if (typeof UIManager !== 'undefined' && UIManager.titles && !UIManager.titles.onlineTest) {
      UIManager.titles.onlineTest = ['Kiểm tra trực tuyến', 'Hệ thống kiểm tra có tính giờ, bảng xếp hạng trực tiếp và nhật ký làm bài'];
    }
  }

  /* ------------------------- CHUYỂN TAB ------------------------- */
  function switchTab(tab) {
    document.getElementById('otRunnerArea').style.display = 'none';
    document.getElementById('otResultArea').style.display = 'none';
    document.getElementById('otMainTabs').style.display = 'flex';
    document.querySelectorAll('#otMainTabs .ot-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
    ['list', 'leaderboard', 'admin', 'history'].forEach(t => {
      const el = document.getElementById(`otTab-${t}`);
      if (el) el.style.display = t === tab ? 'block' : 'none';
    });
    if (tab === 'leaderboard') {
      populateSelects();
      startLeaderboardListener(document.getElementById('otLbExamSelect').value);
    }
    if (tab === 'history' && isAdmin()) {
      populateSelects();
      loadAdminHistory(document.getElementById('otHistExamSelect').value);
    }
  }

  /* ------------------------- SYNC ĐỀ THI & BÀI ĐÃ LÀM ------------------------- */
  function startExamsListener() {
    const db = getDb();
    if (!db || state.unsubExams) return;
    state.unsubExams = db.collection(COL_EXAMS).orderBy('createdAt', 'desc').onSnapshot(snap => {
      state.exams = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      renderExamList();
      renderAdminTable();
      populateSelects();
    }, err => {
      console.error('[onlineTest] Lỗi tải đề:', err);
    });
  }

  function startMyAttemptsListener() {
    const db = getDb();
    const u = currentUser();
    if (!db || !u || !u.uid) return;
    if (state.unsubMyAttempts) {
      try { state.unsubMyAttempts(); } catch (e) {}
      state.unsubMyAttempts = null;
    }
    state.unsubMyAttempts = db.collection(COL_ATTEMPTS)
      .where('uid', '==', u.uid)
      .onSnapshot(snap => {
        const latestMap = {};
        snap.docs.forEach(d => {
          const item = { id: d.id, ...d.data() };
          const exId = item.examId;
          if (!exId) return;
          if (!latestMap[exId] || getTimestampMs(item.endedAt) >= getTimestampMs(latestMap[exId].endedAt)) {
            latestMap[exId] = item;
          }
        });
        state.myLatestAttempts = latestMap;
        renderExamList();
      }, err => {
        console.error('[onlineTest] Lỗi tải lịch sử cá nhân:', err);
      });
  }

  function stopListeners() {
    if (state.unsubExams) { try { state.unsubExams(); } catch (e) {} state.unsubExams = null; }
    if (state.unsubMyAttempts) { try { state.unsubMyAttempts(); } catch (e) {} state.unsubMyAttempts = null; }
    if (state.unsubLeaderboard) { try { state.unsubLeaderboard(); } catch (e) {} state.unsubLeaderboard = null; }
    stopTimer();
  }

  function applyRoleUI() {
    const admin = isAdmin();
    document.querySelectorAll('#view-onlineTest .ot-admin-only').forEach(el => {
      el.style.display = admin ? 'inline-flex' : 'none';
    });
  }

  function populateSelects() {
    const lbSel = document.getElementById('otLbExamSelect');
    const histSel = document.getElementById('otHistExamSelect');
    const opts = state.exams.map(e => `<option value="${esc(e.id)}">${esc(e.title)} (${e.totalQuestions || 0} câu)</option>`).join('');
    if (lbSel) {
      const prev = lbSel.value;
      lbSel.innerHTML = state.exams.length ? opts : '<option value="">Chưa có đề thi</option>';
      if (prev && state.exams.some(e => e.id === prev)) lbSel.value = prev;
    }
    if (histSel) {
      const prev = histSel.value;
      histSel.innerHTML = `<option value="__all__">Tất cả đề thi</option>${opts}`;
      if (prev) histSel.value = prev;
    }
  }

  /* ------------------------- RENDER DANH SÁCH ĐỀ ------------------------- */
  function renderExamList() {
    const grid = document.getElementById('otExamGrid');
    const empty = document.getElementById('otExamListEmpty');
    if (!grid || !empty) return;
    empty.style.display = state.exams.length ? 'none' : 'block';
    grid.innerHTML = state.exams.map(e => {
      const hasAns = (Array.isArray(e.questions) && e.questions.some(q => q.answer)) || (e.answerKey && Object.keys(e.answerKey).length > 0) || !!e.answerFileMeta;
      const myAttempt = state.myLatestAttempts[e.id] || null;
      return `
        <div class="card ot-exam-card">
          <div class="ot-exam-title">${esc(e.title)}</div>
          <div class="ot-meta-row">
            <span class="ot-badge blue"><i class="fa-solid fa-list-ol"></i> ${e.totalQuestions || 0} câu</span>
            <span class="ot-badge amber"><i class="fa-solid fa-clock"></i> ${e.durationMin || 0} phút</span>
            ${hasAns ? '<span class="ot-badge green"><i class="fa-solid fa-check-double"></i> Có đáp án</span>' : ''}
            ${myAttempt ? `<span class="ot-badge green"><i class="fa-solid fa-circle-check"></i> Đã làm: ${Number(myAttempt.score || 0).toFixed(2)}đ</span>` : ''}
          </div>
          ${e.description ? `<p style="font-size:12.5px;color:var(--text-muted);line-height:1.45;">${esc(e.description)}</p>` : ''}
          <div class="ot-actions">
            <button class="btn btn-primary btn-sm" onclick="OnlineTest.startExam('${esc(e.id)}')"><i class="fa-solid fa-play"></i> ${myAttempt ? 'Làm lại' : 'Làm bài'}</button>
            ${myAttempt ? `<button class="btn btn-success btn-sm" onclick="OnlineTest.viewMyAnswerDetail('${esc(e.id)}')"><i class="fa-solid fa-eye"></i> Xem đáp án</button>` : ''}
            <button class="btn btn-outline btn-sm" onclick="OnlineTest.openLeaderboard('${esc(e.id)}')"><i class="fa-solid fa-trophy"></i> Xếp hạng</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderAdminTable() {
    const tbody = document.getElementById('otAdminExamTable');
    if (!tbody) return;
    if (!state.exams.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có đề kiểm tra nào</td></tr>`;
      return;
    }
    tbody.innerHTML = state.exams.map(e => {
      const typeLabel = e.questions?.length ? 'JSON' : (e.examFileMeta ? e.examFileMeta.name.split('.').pop().toUpperCase() : '—');
      const ansLabel = e.answerFileMeta ? `File (${esc(e.answerFileMeta.name)})` : (e.answerKey && Object.keys(e.answerKey).length ? 'Đáp án số' : (e.questions?.some(q => q.answer) ? 'Trong JSON' : 'Chưa có'));
      return `
        <tr>
          <td><b>${esc(e.title)}</b></td>
          <td>${e.totalQuestions || 0}</td>
          <td>${e.durationMin || 0} phút</td>
          <td><span class="ot-badge blue">${esc(typeLabel)}</span></td>
          <td>${ansLabel}</td>
          <td>
            <div style="display:flex;gap:6px;">
              <button class="btn btn-outline btn-sm" onclick="OnlineTest.editExam('${esc(e.id)}')"><i class="fa-solid fa-pen"></i> Sửa</button>
              <button class="btn btn-danger btn-sm" onclick="OnlineTest.deleteExam('${esc(e.id)}')"><i class="fa-solid fa-trash"></i> Xóa</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  /* ------------------------- PARSE FILE JSON / EXCEL ------------------------- */
  async function parseJsonFile(file) {
    const text = await file.text();
    const data = JSON.parse(text);
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.questions)) return data.questions;
    if (data && typeof data === 'object') return data;
    throw new Error('Định dạng JSON không hợp lệ');
  }

  async function parseExcelAnswers(file) {
    if (typeof XLSX === 'undefined') throw new Error('Thiếu thư viện XLSX');
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(new Uint8Array(buf), { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
    const answerKey = {};
    const explanations = {};
    rows.forEach((row, idx) => {
      if (idx === 0) return;
      const num = parseInt(row[0], 10);
      if (!num) return;
      const ans = String(row[1] || '').trim().toUpperCase();
      if (ans) answerKey[String(num)] = ans;
      if (row[2]) explanations[String(num)] = String(row[2]).trim();
    });
    return { answerKey, explanations };
  }

  /* ------------------------- ADMIN: TẠO / SỬA / XÓA ------------------------- */
  async function saveExam() {
    if (!isAdmin()) { toast('error', 'Không có quyền', 'Chỉ Admin mới được quản lý đề thi.'); return; }
    const db = getDb();
    const title = document.getElementById('otInputTitle').value.trim();
    const durationMin = parseInt(document.getElementById('otInputDuration').value, 10) || 45;
    let totalQuestions = parseInt(document.getElementById('otInputTotalQ').value, 10) || 1;
    const description = document.getElementById('otInputDesc').value.trim();
    const examFile = document.getElementById('otInputExamFile').files[0] || null;
    const ansFile = document.getElementById('otInputAnswerFile').files[0] || null;
    const statusEl = document.getElementById('otAdminFormStatus');

    if (!title) { statusEl.innerHTML = `<span style="color:var(--danger);">Vui lòng nhập tên đề kiểm tra.</span>`; return; }

    statusEl.innerHTML = `<span style="color:var(--text-muted);"><i class="fa-solid fa-spinner fa-spin"></i> Đang lưu đề thi...</span>`;
    try {
      const isEdit = !!state.editingExamId;
      const docRef = isEdit ? db.collection(COL_EXAMS).doc(state.editingExamId) : db.collection(COL_EXAMS).doc();
      const existing = isEdit ? (state.exams.find(e => e.id === state.editingExamId) || {}) : {};

      let questions = existing.questions || [];
      let answerKey = { ...(existing.answerKey || {}) };
      let explanations = { ...(existing.explanations || {}) };
      let examFileMeta = existing.examFileMeta || null;
      let answerFileMeta = existing.answerFileMeta || null;

      if (examFile) {
        if (examFile.name.toLowerCase().endsWith('.json')) {
          const parsed = await parseJsonFile(examFile);
          if (!Array.isArray(parsed)) throw new Error('File JSON đề thi phải là một mảng câu hỏi.');
          questions = parsed.map((q, idx) => ({
            id: q.id || idx + 1,
            question: q.question || '',
            options: q.options || { A: 'A', B: 'B', C: 'C', D: 'D' },
            answer: q.answer ? String(q.answer).trim().toUpperCase() : '',
            explanation: q.explanation || ''
          }));
          totalQuestions = questions.length;
          questions.forEach((q, idx) => {
            const k = String(idx + 1);
            if (q.answer) answerKey[k] = q.answer;
            if (q.explanation) explanations[k] = q.explanation;
          });
        } else {
          if (existing.examFileMeta) await deleteSubcollection(docRef, 'examFileChunks');
          examFileMeta = await saveFileToSubcollection(docRef, 'examFileChunks', examFile);
        }
      }

      if (ansFile) {
        const lower = ansFile.name.toLowerCase();
        if (lower.endsWith('.json')) {
          const parsed = await parseJsonFile(ansFile);
          if (Array.isArray(parsed)) {
            parsed.forEach((item, idx) => {
              const k = String(item.id || idx + 1);
              if (item.answer) answerKey[k] = String(item.answer).trim().toUpperCase();
              if (item.explanation) explanations[k] = String(item.explanation);
            });
          } else {
            Object.keys(parsed).forEach(k => {
              const val = parsed[k];
              if (typeof val === 'string') answerKey[String(k)] = val.trim().toUpperCase();
              else if (val && typeof val === 'object') {
                if (val.answer) answerKey[String(k)] = String(val.answer).trim().toUpperCase();
                if (val.explanation) explanations[String(k)] = String(val.explanation);
              }
            });
          }
          if (existing.answerFileMeta) await deleteSubcollection(docRef, 'answerFileChunks');
          answerFileMeta = null;
        } else if (/\.(xlsx|xls)$/.test(lower)) {
          const ex = await parseExcelAnswers(ansFile);
          answerKey = { ...answerKey, ...ex.answerKey };
          explanations = { ...explanations, ...ex.explanations };
          if (Object.keys(ex.answerKey).length > totalQuestions) totalQuestions = Object.keys(ex.answerKey).length;
        } else {
          if (existing.answerFileMeta) await deleteSubcollection(docRef, 'answerFileChunks');
          answerFileMeta = await saveFileToSubcollection(docRef, 'answerFileChunks', ansFile);
        }
      }

      const payload = {
        title,
        description,
        durationMin,
        totalQuestions,
        questions,
        answerKey,
        explanations,
        examFileMeta,
        answerFileMeta,
        updatedAt: new Date().toISOString()
      };
      if (!isEdit) {
        payload.createdAt = new Date().toISOString();
        payload.createdByUid = currentUser()?.uid || '';
        payload.createdByEmail = (currentUser()?.email || '').toLowerCase();
      }
      await docRef.set(payload, { merge: true });

      resetAdminForm();
      statusEl.innerHTML = `<span style="color:var(--success);"><i class="fa-solid fa-circle-check"></i> ${isEdit ? 'Đã cập nhật đề thi!' : 'Đã tạo đề thi mới thành công!'}</span>`;
      toast('success', 'Thành công', isEdit ? `Đã cập nhật "${title}"` : `Đã tạo đề "${title}"`);
    } catch (err) {
      console.error(err);
      statusEl.innerHTML = `<span style="color:var(--danger);">Lỗi: ${esc(err.message)}</span>`;
      toast('error', 'Lưu thất bại', err.message);
    }
  }

  function editExam(id) {
    const e = state.exams.find(x => x.id === id);
    if (!e) return;
    state.editingExamId = id;
    document.getElementById('otFormTitle').innerHTML = `<i class="fa-solid fa-pen-to-square" style="color:var(--accent);"></i> Chỉnh sửa đề: ${esc(e.title)}`;
    document.getElementById('otInputTitle').value = e.title || '';
    document.getElementById('otInputDuration').value = e.durationMin || 45;
    document.getElementById('otInputTotalQ').value = e.totalQuestions || 20;
    document.getElementById('otInputDesc').value = e.description || '';
    document.getElementById('otCancelEditBtn').style.display = 'inline-flex';
    document.getElementById('otAdminFormStatus').innerHTML = `<span style="color:var(--accent);">Đang chỉnh sửa. Bỏ trống ô file nếu muốn giữ nguyên file cũ.</span>`;
    switchTab('admin');
    document.getElementById('otInputTitle').focus();
  }

  function resetAdminForm() {
    state.editingExamId = null;
    document.getElementById('otFormTitle').innerHTML = `<i class="fa-solid fa-plus-circle" style="color:var(--accent);"></i> Tạo đề kiểm tra mới`;
    document.getElementById('otInputTitle').value = '';
    document.getElementById('otInputDuration').value = 45;
    document.getElementById('otInputTotalQ').value = 20;
    document.getElementById('otInputDesc').value = '';
    document.getElementById('otInputExamFile').value = '';
    document.getElementById('otInputAnswerFile').value = '';
    document.getElementById('otCancelEditBtn').style.display = 'none';
  }

  function deleteExam(id) {
    const e = state.exams.find(x => x.id === id);
    if (!e) return;
    confirmBox('Xóa đề kiểm tra?', `Đề "${e.title}" sẽ bị xóa vĩnh viễn.`, async () => {
      try {
        const ref = getDb().collection(COL_EXAMS).doc(id);
        if (e.examFileMeta) await deleteSubcollection(ref, 'examFileChunks');
        if (e.answerFileMeta) await deleteSubcollection(ref, 'answerFileChunks');
        await ref.delete();
        toast('success', 'Đã xóa', `Đã xóa đề "${e.title}"`);
      } catch (err) {
        toast('error', 'Xóa thất bại', err.message);
      }
    });
  }

  /* ------------------------- NHẬT KÝ THAO TÁC ------------------------- */
  function logAction(type, qNum, fromAns, toAns) {
    if (!state.startedAt) return;
    const now = new Date();
    const relSec = Math.max(0, Math.round((now.getTime() - new Date(state.startedAt).getTime()) / 1000));
    state.actionLogs.push({
      type,
      qNum: qNum ? Number(qNum) : null,
      from: fromAns || null,
      to: toAns || null,
      ts: now.toISOString(),
      relSec
    });
  }

  /* ------------------------- LÀM BÀI (USER) ------------------------- */
  async function startExam(id) {
    const exam = state.exams.find(e => e.id === id);
    if (!exam) return;

    cleanupUrls();
    state.activeExam = exam;
    state.answers = {};
    state.actionLogs = [];
    state.startedAt = new Date().toISOString();
    state.totalSec = (exam.durationMin || 45) * 60;
    state.timeLeftSec = state.totalSec;
    state.warned5Min = false;
    state.warned1Min = false;
    state.submitted = false;

    logAction('start', null, null, null);

    document.getElementById('otMainTabs').style.display = 'none';
    ['list', 'leaderboard', 'admin', 'history'].forEach(t => {
      document.getElementById(`otTab-${t}`).style.display = 'none';
    });
    document.getElementById('otResultArea').style.display = 'none';
    document.getElementById('otRunnerArea').style.display = 'block';
    document.getElementById('otRunnerTopbar').classList.remove('ot-warn-red');
    document.getElementById('otWarnBanner').classList.remove('show');
    document.getElementById('otRunTitle').textContent = exam.title;

    const fileWrap = document.getElementById('otRunFileWrap');
    const frame = document.getElementById('otRunFileFrame');
    const dlLink = document.getElementById('otRunFileDownload');
    fileWrap.style.display = 'none';
    frame.style.display = 'none';
    if (exam.examFileMeta) {
      try {
        const url = await loadFileUrlFromSubcollection(getDb().collection(COL_EXAMS).doc(exam.id), 'examFileChunks', exam.examFileMeta);
        if (url) {
          state.activeFileUrl = url;
          dlLink.href = url;
          dlLink.download = exam.examFileMeta.name || 'de-thi';
          fileWrap.style.display = 'block';
          if ((exam.examFileMeta.mime || '').includes('pdf')) {
            frame.src = url;
            frame.style.display = 'block';
          }
        }
      } catch (err) {
        toast('warn', 'Không tải được file đề', err.message);
      }
    }

    renderAllQuestions();
    updateRunProgress();
    startTimer();
  }

  function renderAllQuestions() {
    const exam = state.activeExam;
    const total = exam.questions?.length || exam.totalQuestions || 0;
    const chipsWrap = document.getElementById('otNavChips');
    const qWrap = document.getElementById('otQuestionsWrap');

    chipsWrap.innerHTML = Array.from({ length: total }, (_, i) => {
      const n = i + 1;
      return `<button type="button" class="ot-nav-chip" data-q="${n}" id="otChip-${n}">${n}</button>`;
    }).join('');

    if (Array.isArray(exam.questions) && exam.questions.length > 0) {
      qWrap.innerHTML = exam.questions.map((q, i) => {
        const n = i + 1;
        const optKeys = Object.keys(q.options || { A: '', B: '', C: '', D: '' });
        return `
          <div class="ot-q-card" id="otQCard-${n}" data-q="${n}">
            <div class="ot-q-head">
              <span class="ot-q-num">Câu ${n}</span>
            </div>
            <div class="ot-q-text">${esc(q.question)}</div>
            <div class="ot-opts">
              ${optKeys.map(k => `
                <div class="ot-opt" data-q="${n}" data-key="${esc(k)}">
                  <div class="ot-opt-key">${esc(k)}</div>
                  <div>${esc(q.options[k])}</div>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }).join('');
    } else {
      const letters = ['A', 'B', 'C', 'D'];
      qWrap.innerHTML = Array.from({ length: total }, (_, i) => {
        const n = i + 1;
        return `
          <div class="ot-q-card" id="otQCard-${n}" data-q="${n}" style="padding:14px 18px;">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;">
              <span class="ot-q-num">Câu ${n}</span>
              <div class="ot-opts" style="flex-direction:row;flex-wrap:wrap;">
                ${letters.map(k => `
                  <div class="ot-opt" data-q="${n}" data-key="${k}" style="padding:7px 14px;">
                    <div class="ot-opt-key">${k}</div>
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        `;
      }).join('');
    }

    chipsWrap.querySelectorAll('.ot-nav-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        const qNum = Number(btn.dataset.q);
        logAction('visit', qNum, null, null);
        const card = document.getElementById(`otQCard-${qNum}`);
        if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });

    qWrap.querySelectorAll('.ot-opt').forEach(optEl => {
      optEl.addEventListener('click', () => {
        if (state.submitted) return;
        const qNum = String(optEl.dataset.q);
        const key = optEl.dataset.key;
        const prev = state.answers[qNum] || null;
        if (prev === key) return;

        state.answers[qNum] = key;
        if (prev) logAction('change', Number(qNum), prev, key);
        else logAction('select', Number(qNum), null, key);

        const card = document.getElementById(`otQCard-${qNum}`);
        card.querySelectorAll('.ot-opt').forEach(el => el.classList.toggle('selected', el.dataset.key === key));
        const chip = document.getElementById(`otChip-${qNum}`);
        if (chip) chip.classList.add('answered');
        updateRunProgress();
      });
    });
  }

  function updateRunProgress() {
    const total = state.activeExam.questions?.length || state.activeExam.totalQuestions || 0;
    const done = Object.keys(state.answers).length;
    document.getElementById('otRunMeta').textContent = `Đã chọn: ${done}/${total} câu • Đáp án và điểm chỉ hiển thị sau khi nộp bài`;
  }

  /* ------------------------- ĐỒNG HỒ & CẢNH BÁO 5 PHÚT ------------------------- */
  function startTimer() {
    stopTimer();
    renderClock();
    state.timerInterval = setInterval(() => {
      state.timeLeftSec--;
      renderClock();
      if (state.timeLeftSec <= 0) {
        stopTimer();
        toast('warn', 'Hết thời gian!', 'Hệ thống tự động nộp bài của bạn.');
        submitExam(true);
      }
    }, 1000);
  }

  function stopTimer() {
    if (state.timerInterval) { clearInterval(state.timerInterval); state.timerInterval = null; }
  }

  function renderClock() {
    document.getElementById('otRunClockVal').textContent = fmtClock(state.timeLeftSec);
    const bar = document.getElementById('otRunnerTopbar');
    const banner = document.getElementById('otWarnBanner');
    const bannerText = document.getElementById('otWarnBannerText');

    if (state.timeLeftSec <= 300) {
      bar.classList.add('ot-warn-red');
      banner.classList.add('show');
      if (!state.warned5Min) {
        state.warned5Min = true;
        toast('warn', 'Sắp hết giờ!', 'Chỉ còn 5 phút làm bài. Vui lòng rà soát và nộp bài.');
      }
      if (state.timeLeftSec <= 60) {
        bannerText.textContent = `Khẩn cấp: Chỉ còn ${state.timeLeftSec} giây! Hệ thống sẽ tự động nộp bài khi hết giờ.`;
        if (!state.warned1Min) {
          state.warned1Min = true;
          toast('error', 'Còn dưới 1 phút!', 'Hãy nhanh chóng hoàn tất bài làm.');
        }
      } else {
        bannerText.textContent = `Cảnh báo: Còn ${fmtClock(state.timeLeftSec)} (dưới 5 phút)! Hãy kiểm tra lại đáp án và chuẩn bị nộp bài.`;
      }
    }
  }

  /* ------------------------- NỘP BÀI & TÍNH ĐIỂM ------------------------- */
  async function submitExam(autoSubmitted) {
    if (state.submitted || !state.activeExam) return;
    state.submitted = true;
    stopTimer();

    const exam = state.activeExam;
    const endedAt = new Date().toISOString();
    const durationSec = Math.max(0, Math.round((new Date(endedAt).getTime() - new Date(state.startedAt).getTime()) / 1000));
    logAction(autoSubmitted ? 'auto_submit' : 'submit', null, null, null);

    const total = exam.questions?.length || exam.totalQuestions || 0;
    const answerKey = exam.answerKey || {};
    const explanations = exam.explanations || {};
    let correct = 0, wrong = 0, blank = 0;

    for (let i = 1; i <= total; i++) {
      const k = String(i);
      const userAns = state.answers[k] || null;
      const rightAns = (exam.questions?.[i - 1]?.answer || answerKey[k] || '').toUpperCase();
      if (!userAns) blank++;
      else if (rightAns && userAns.toUpperCase() === rightAns) correct++;
      else wrong++;
    }

    const score = calcScore(correct, total);
    const u = currentUser();

    const attemptObj = {
      examId: exam.id,
      examTitle: exam.title,
      uid: u?.uid || '',
      email: (u?.email || '').toLowerCase(),
      displayName: u?.displayName || u?.email || 'Người dùng',
      startedAt: state.startedAt,
      endedAt,
      durationSec,
      totalQuestions: total,
      correct,
      wrong,
      blank,
      score,
      autoSubmitted: !!autoSubmitted,
      answers: { ...state.answers },
      actionLogs: state.actionLogs.slice(-500)
    };

    try {
      await getDb().collection(COL_ATTEMPTS).add(attemptObj);
      state.myLatestAttempts[exam.id] = attemptObj;
      renderExamList();
    } catch (err) {
      console.error('[onlineTest] Lỗi lưu bài nộp:', err);
      toast('warn', 'Lưu bài làm chưa thành công', err.message);
    }

    await showResultScreen(exam, {
      score,
      correct,
      wrong,
      blank,
      durationSec,
      total,
      answerKey,
      explanations,
      userAnswers: state.answers,
      endedAt,
      isReviewMode: false
    });
  }

  /* ------------------------- XEM ĐÁP ÁN CHI TIẾT KHI ĐÃ LÀM ------------------------- */
  async function viewMyAnswerDetail(examId) {
    const exam = state.exams.find(e => e.id === examId);
    const attempt = state.myLatestAttempts[examId];
    if (!exam || !attempt) {
      toast('warn', 'Không tìm thấy bài làm', 'Bạn chưa làm đề kiểm tra này.');
      return;
    }
    cleanupUrls();
    state.activeExam = exam;
    await showResultScreen(exam, {
      score: Number(attempt.score || 0),
      correct: attempt.correct || 0,
      wrong: attempt.wrong || 0,
      blank: attempt.blank || 0,
      durationSec: attempt.durationSec || 0,
      total: exam.questions?.length || exam.totalQuestions || attempt.totalQuestions || 0,
      answerKey: exam.answerKey || {},
      explanations: exam.explanations || {},
      userAnswers: attempt.answers || {},
      endedAt: attempt.endedAt,
      isReviewMode: true
    });
  }

  async function showResultScreen(exam, res) {
    document.getElementById('otMainTabs').style.display = 'none';
    ['list', 'leaderboard', 'admin', 'history'].forEach(t => {
      document.getElementById(`otTab-${t}`).style.display = 'none';
    });
    document.getElementById('otRunnerArea').style.display = 'none';
    document.getElementById('otResultArea').style.display = 'block';
    document.getElementById('otResScore').textContent = res.score.toFixed(2);
    document.getElementById('otResTitle').textContent = exam.title;
    document.getElementById('otResSubMeta').textContent = res.endedAt
      ? `Lần làm gần nhất: ${fmtDateTime(res.endedAt)}`
      : '';
    document.getElementById('otResCorrect').textContent = res.correct;
    document.getElementById('otResWrong').textContent = res.wrong;
    document.getElementById('otResBlank').textContent = res.blank;
    document.getElementById('otResTime').textContent = fmtClock(res.durationSec);

    const ring = document.getElementById('otResRing');
    const c = 2 * Math.PI * 74;
    ring.style.strokeDasharray = c;
    setTimeout(() => {
      ring.style.transition = 'stroke-dashoffset 0.9s ease';
      ring.style.strokeDashoffset = c - (res.score / 10) * c;
    }, 80);

    const ansFileBox = document.getElementById('otResAnswerFileBox');
    const ansFileLink = document.getElementById('otResAnswerFileLink');
    ansFileBox.style.display = 'none';
    if (exam.answerFileMeta) {
      try {
        const url = await loadFileUrlFromSubcollection(getDb().collection(COL_EXAMS).doc(exam.id), 'answerFileChunks', exam.answerFileMeta);
        if (url) {
          state.activeAnswerFileUrl = url;
          ansFileLink.href = url;
          ansFileLink.download = exam.answerFileMeta.name || 'dap-an';
          ansFileBox.style.display = 'block';
        }
      } catch (e) { console.error(e); }
    }

    const userAnsMap = res.userAnswers || {};
    const wrap = document.getElementById('otResDetailWrap');
    let html = '';
    for (let i = 1; i <= res.total; i++) {
      const k = String(i);
      const q = exam.questions?.[i - 1];
      const userAns = userAnsMap[k] ? String(userAnsMap[k]).toUpperCase() : null;
      const rightAns = (q?.answer || res.answerKey[k] || '').toUpperCase();
      const explain = q?.explanation || res.explanations[k] || '';
      const isOk = userAns && rightAns && userAns === rightAns;

      let optionsHtml = '';
      if (q && q.options) {
        const optKeys = Object.keys(q.options);
        optionsHtml = `
          <div class="ot-opts" style="margin-bottom:10px;">
            ${optKeys.map(ok => {
              const upOk = String(ok).toUpperCase();
              let cls = '';
              if (rightAns && upOk === rightAns) cls = 'correct';
              else if (userAns && upOk === userAns && upOk !== rightAns) cls = 'wrong';
              return `
                <div class="ot-opt ${cls}" style="cursor:default;">
                  <div class="ot-opt-key">${esc(ok)}</div>
                  <div>${esc(q.options[ok])}</div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      }

      html += `
        <div class="ot-q-card">
          <div class="ot-q-head">
            <span class="ot-q-num">Câu ${i}</span>
            <span class="ot-badge ${isOk ? 'green' : (userAns ? 'red' : 'amber')}">
              ${isOk ? 'Đúng' : (userAns ? 'Sai' : 'Chưa chọn')}
            </span>
          </div>
          ${q?.question ? `<div class="ot-q-text">${esc(q.question)}</div>` : ''}
          ${optionsHtml}
          <div style="font-size:13.5px;display:flex;gap:16px;flex-wrap:wrap;">
            <span>Bạn chọn: <b>${esc(userAns || '—')}</b></span>
            <span>Đáp án đúng: <b style="color:var(--success-dark);">${esc(rightAns || 'Chưa có')}</b></span>
          </div>
          ${explain ? `<div class="ot-explain"><b>Giải thích:</b> ${esc(explain)}</div>` : ''}
        </div>
      `;
    }
    wrap.innerHTML = html;
    if (!res.isReviewMode) {
      toast('success', 'Đã nộp bài', `Điểm của bạn: ${res.score.toFixed(2)} / 10`);
    }
  }

  /* ------------------------- BẢNG XẾP HẠNG TRỰC TIẾP (LẤY LẦN GẦN NHẤT) ------------------------- */
  function openLeaderboard(examId) {
    switchTab('leaderboard');
    const sel = document.getElementById('otLbExamSelect');
    if (sel) sel.value = examId;
    startLeaderboardListener(examId);
  }

  function startLeaderboardListener(examId) {
    if (state.unsubLeaderboard) { try { state.unsubLeaderboard(); } catch (e) {} state.unsubLeaderboard = null; }
    const tbody = document.getElementById('otLbTableBody');
    if (!examId) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">Hãy chọn một đề thi để xem bảng xếp hạng</td></tr>`;
      return;
    }
    state.leaderboardExamId = examId;
    state.unsubLeaderboard = getDb().collection(COL_ATTEMPTS)
      .where('examId', '==', examId)
      .onSnapshot(snap => {
        // Nếu 1 user làm nhiều lần -> chỉ giữ lại lần làm bài gần nhất (endedAt lớn nhất)
        const latestByUser = {};
        snap.docs.forEach(d => {
          const item = { id: d.id, ...d.data() };
          const key = getUserKey(item);
          if (!latestByUser[key] || getTimestampMs(item.endedAt) >= getTimestampMs(latestByUser[key].endedAt)) {
            latestByUser[key] = item;
          }
        });

        const rows = Object.values(latestByUser);
        // Xếp hạng: điểm cao hơn xếp trước, nếu bằng điểm thì thời gian nhanh hơn xếp trước
        rows.sort((a, b) => (b.score - a.score) || ((a.durationSec || 0) - (b.durationSec || 0)));
        if (!rows.length) {
          tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có ai nộp bài cho đề này</td></tr>`;
          return;
        }
        tbody.innerHTML = rows.map((r, idx) => {
          const rankCls = idx === 0 ? 'ot-rank-1' : (idx === 1 ? 'ot-rank-2' : (idx === 2 ? 'ot-rank-3' : ''));
          return `
            <tr>
              <td class="${rankCls}">#${idx + 1}</td>
              <td><b>${esc(r.displayName || r.email)}</b><br><small style="color:var(--text-muted);">${esc(r.email)}</small></td>
              <td><span class="ot-badge blue">${Number(r.score || 0).toFixed(2)}</span></td>
              <td>${r.correct || 0} / ${r.totalQuestions || 0}</td>
              <td>${fmtClock(r.durationSec)}</td>
              <td>${fmtDateTime(r.endedAt)}</td>
            </tr>
          `;
        }).join('');
      }, err => {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--danger);padding:24px;">Lỗi tải BXH: ${esc(err.message)}</td></tr>`;
      });
  }

  /* ------------------------- LỊCH SỬ & NHẬT KÝ (ADMIN) ------------------------- */
  async function loadAdminHistory(examId) {
    if (!isAdmin()) return;
    const tbody = document.getElementById('otHistTableBody');
    tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;padding:24px;"><i class="fa-solid fa-spinner fa-spin"></i> Đang tải...</td></tr>`;
    try {
      let q = getDb().collection(COL_ATTEMPTS);
      if (examId && examId !== '__all__') q = q.where('examId', '==', examId);
      const snap = await q.get();
      const rows = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      rows.sort((a, b) => getTimestampMs(b.endedAt) - getTimestampMs(a.endedAt));
      state._cachedAttempts = rows;
      if (!rows.length) {
        tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--text-muted);padding:24px;">Chưa có lịch sử làm bài</td></tr>`;
        return;
      }
      tbody.innerHTML = rows.map(r => `
        <tr>
          <td><b>${esc(r.displayName || r.email)}</b><br><small style="color:var(--text-muted);">${esc(r.email)}</small></td>
          <td>${esc(r.examTitle)}</td>
          <td><span class="ot-badge blue">${Number(r.score || 0).toFixed(2)}</span></td>
          <td>${fmtDateTime(r.startedAt)}</td>
          <td>${fmtDateTime(r.endedAt)}</td>
          <td>${fmtClock(r.durationSec)}</td>
          <td>${(r.actionLogs || []).length}</td>
          <td>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              <button class="btn btn-outline btn-sm" onclick="OnlineTest.viewAttemptDetail('${esc(r.id)}')"><i class="fa-solid fa-magnifying-glass"></i> Xem</button>
              <button class="btn btn-danger btn-sm" onclick="OnlineTest.deleteAttempt('${esc(r.id)}')"><i class="fa-solid fa-trash"></i> Xóa</button>
            </div>
          </td>
        </tr>
      `).join('');
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--danger);padding:24px;">Lỗi: ${esc(err.message)}</td></tr>`;
    }
  }

  function deleteAttempt(attemptId) {
    if (!isAdmin()) {
      toast('error', 'Không có quyền', 'Chỉ Admin mới được xóa lịch sử làm bài.');
      return;
    }
    const r = (state._cachedAttempts || []).find(x => x.id === attemptId);
    const label = r ? `${r.displayName || r.email} - ${r.examTitle}` : 'bản ghi này';
    confirmBox('Xóa lịch sử làm bài?', `Bạn có chắc muốn xóa lịch sử "${label}"?`, async () => {
      try {
        await getDb().collection(COL_ATTEMPTS).doc(attemptId).delete();
        toast('success', 'Đã xóa', `Đã xóa lịch sử làm bài của ${r?.displayName || r?.email || 'user'}`);
        const sel = document.getElementById('otHistExamSelect');
        loadAdminHistory(sel ? sel.value : '__all__');
      } catch (err) {
        console.error('[onlineTest] Lỗi xóa lịch sử:', err);
        toast('error', 'Xóa thất bại', err.message);
      }
    });
  }

  function viewAttemptDetail(attemptId) {
    const r = (state._cachedAttempts || []).find(x => x.id === attemptId);
    if (!r) return;
    const exam = state.exams.find(e => e.id === r.examId);
    const logs = r.actionLogs || [];
    const labelMap = {
      start: 'Bắt đầu làm bài',
      visit: 'Truy cập câu hỏi',
      select: 'Chọn đáp án',
      change: 'Đổi đáp án',
      submit: 'Nộp bài thủ công',
      auto_submit: 'Tự động nộp khi hết giờ'
    };

    const logsHtml = logs.length
      ? logs.map(l => {
          let detail = labelMap[l.type] || l.type;
          if (l.qNum) detail += ` — <b>Câu ${l.qNum}</b>`;
          if (l.type === 'select') detail += `: chọn <b>${esc(l.to)}</b>`;
          if (l.type === 'change') detail += `: <b>${esc(l.from)}</b> → <b>${esc(l.to)}</b>`;
          return `<div class="ot-log-item"><span>${detail}</span><span style="color:var(--text-muted);">${fmtTimeOnly(l.ts)} (+${fmtClock(l.relSec)})</span></div>`;
        }).join('')
      : '<p style="color:var(--text-muted);">Không có nhật ký thao tác.</p>';

    const answers = r.answers || {};
    const ansRows = [];
    for (let i = 1; i <= (r.totalQuestions || 0); i++) {
      const k = String(i);
      const uAns = answers[k] || '—';
      const rightAns = (exam?.questions?.[i - 1]?.answer || exam?.answerKey?.[k] || '').toUpperCase() || '—';
      const ok = uAns !== '—' && rightAns !== '—' && uAns === rightAns;
      ansRows.push(`<tr><td>Câu ${i}</td><td><b>${esc(uAns)}</b></td><td><b>${esc(rightAns)}</b></td><td>${ok ? '<span style="color:var(--success-dark);font-weight:700;">Đúng</span>' : '<span style="color:var(--danger-dark);font-weight:700;">Sai</span>'}</td></tr>`);
    }

    document.getElementById('otModalTitle').textContent = `Chi tiết bài làm: ${r.displayName || r.email}`;
    document.getElementById('otModalBody').innerHTML = `
      <div class="ot-meta-row" style="margin-bottom:14px;">
        <span class="ot-badge blue">Đề: ${esc(r.examTitle)}</span>
        <span class="ot-badge green">Điểm: ${Number(r.score || 0).toFixed(2)}/10</span>
        <span class="ot-badge amber">Tổng giờ: ${fmtClock(r.durationSec)}</span>
      </div>
      <h4 style="font-size:14px;font-weight:800;margin-bottom:8px;">Nhật ký thao tác chi tiết (${logs.length})</h4>
      <div class="ot-log-list" style="margin-bottom:16px;">${logsHtml}</div>
      <h4 style="font-size:14px;font-weight:800;margin-bottom:8px;">Bài làm của user</h4>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>Câu</th><th>User chọn</th><th>Đáp án đúng</th><th>Kết quả</th></tr></thead><tbody>${ansRows.join('')}</tbody></table></div>
    `;
    document.getElementById('otAttemptModal').classList.add('show');
  }

  function cleanupUrls() {
    if (state.activeFileUrl) { URL.revokeObjectURL(state.activeFileUrl); state.activeFileUrl = null; }
    if (state.activeAnswerFileUrl) { URL.revokeObjectURL(state.activeAnswerFileUrl); state.activeAnswerFileUrl = null; }
  }

  /* ------------------------- GẮN SỰ KIỆN ------------------------- */
  function wireEvents() {
    document.querySelectorAll('#otMainTabs .ot-tab').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });
    document.getElementById('otSaveExamBtn').addEventListener('click', saveExam);
    document.getElementById('otCancelEditBtn').addEventListener('click', () => {
      resetAdminForm();
      document.getElementById('otAdminFormStatus').innerHTML = '';
    });
    document.getElementById('otLbExamSelect').addEventListener('change', e => startLeaderboardListener(e.target.value));
    document.getElementById('otHistExamSelect').addEventListener('change', e => loadAdminHistory(e.target.value));

    document.getElementById('otSubmitBtn').addEventListener('click', () => {
      confirmBox('Nộp bài?', 'Bạn có chắc chắn muốn nộp bài kiểm tra ngay bây giờ?', () => submitExam(false));
    });
    document.getElementById('otSubmitBtnBottom').addEventListener('click', () => {
      confirmBox('Nộp bài?', 'Bạn có chắc chắn muốn nộp bài kiểm tra ngay bây giờ?', () => submitExam(false));
    });
    document.getElementById('otExitRunBtn').addEventListener('click', () => {
      confirmBox('Thoát làm bài?', 'Kết quả bài làm hiện tại sẽ không được lưu.', () => {
        stopTimer();
        cleanupUrls();
        state.activeExam = null;
        switchTab('list');
      });
    });
    document.getElementById('otResBackBtn').addEventListener('click', () => {
      cleanupUrls();
      switchTab('list');
    });
    document.getElementById('otResLbBtn').addEventListener('click', () => {
      const id = state.activeExam?.id;
      cleanupUrls();
      if (id) openLeaderboard(id);
      else switchTab('leaderboard');
    });
    document.getElementById('otCloseModalBtn').addEventListener('click', () => {
      document.getElementById('otAttemptModal').classList.remove('show');
    });
  }

  /* ------------------------- KHỞI ĐỘNG ------------------------- */
  function init() {
    injectStyles();
    injectDom();
    wireEvents();

    if (typeof CloudSync !== 'undefined' && CloudSync.init) {
      const _origInit = CloudSync.init.bind(CloudSync);
      CloudSync.init = async function (user, adminFlag) {
        const res = await _origInit(user, adminFlag);
        applyRoleUI();
        startExamsListener();
        startMyAttemptsListener();
        return res;
      };
    }
    if (typeof CloudSync !== 'undefined' && CloudSync.teardown) {
      const _origTeardown = CloudSync.teardown.bind(CloudSync);
      CloudSync.teardown = function () {
        stopListeners();
        return _origTeardown();
      };
    }
    if (typeof UIManager !== 'undefined' && UIManager.navigate) {
      const _origNav = UIManager.navigate.bind(UIManager);
      UIManager.navigate = function (view) {
        const res = _origNav(view);
        if (view === 'onlineTest') {
          applyRoleUI();
          renderExamList();
          renderAdminTable();
          populateSelects();
        }
        return res;
      };
    }
  }

  window.OnlineTest = {
    startExam,
    editExam,
    deleteExam,
    openLeaderboard,
    viewAttemptDetail,
    deleteAttempt,
    viewMyAnswerDetail
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
