/* ============================================================================
   setting.js — SAO LƯU (.json) & KHÔI PHỤC DỮ LIỆU TỪ FILE .json TRONG CÀI ĐẶT
   Thêm sau cloud-data.js: <script src="setting.js"></script>
   ========================================================================== */
(function () {
  'use strict';

  if (window.SettingBackupIO) return;

  var CARD_ID = 'settingsJsonBackupCard';
  var INPUT_ID = 'settingsRestoreJsonInput';
  var EXPORT_BTN_ID = 'settingsExportBackupJsonBtn';
  var IMPORT_BTN_ID = 'settingsImportBackupJsonBtn';
  var STATUS_ID = 'settingsJsonBackupStatus';

  var DATA_KEYS = [
    'history',
    'partScores',
    'wrongBank',
    'starBank',
    'correctBank',
    'dailyLog',
    'studyTimeSec',
    'sessionsCount',
    'lastSession'
  ];

  function getStorageKeys() {
    if (typeof StorageManager !== 'undefined' && StorageManager.KEYS) {
      return StorageManager.KEYS;
    }
    return {
      QUESTIONS: 'examMasterPro_questions',
      PROGRESS: 'examMasterPro_progress',
      HISTORY: 'examMasterPro_history',
      WRONG_BANK: 'examMasterPro_wrongBank',
      STAR_BANK: 'examMasterPro_starBank',
      CORRECT_BANK: 'examMasterPro_correctBank',
      SETTINGS: 'examMasterPro_settings',
      THEME: 'examMasterPro_theme',
      STUDY_TIME: 'examMasterPro_studyTimeSec',
      SESSIONS_COUNT: 'examMasterPro_sessionsCount',
      LAST_SESSION: 'examMasterPro_lastSession',
      PART_SCORES: 'examMasterPro_partScores',
      DAILY_LOG: 'examMasterPro_dailyLog'
    };
  }

  function safeParseJson(raw, fallback) {
    try {
      return JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  }

  function readLocalSnapshot() {
    var K = getStorageKeys();
    var map = {
      history: K.HISTORY,
      partScores: K.PART_SCORES,
      wrongBank: K.WRONG_BANK,
      starBank: K.STAR_BANK,
      correctBank: K.CORRECT_BANK,
      dailyLog: K.DAILY_LOG,
      studyTimeSec: K.STUDY_TIME,
      sessionsCount: K.SESSIONS_COUNT,
      lastSession: K.LAST_SESSION
    };
    var data = {};
    DATA_KEYS.forEach(function (name) {
      var raw = localStorage.getItem(map[name]);
      if (raw !== null) {
        data[name] = safeParseJson(raw, null);
      }
    });
    return data;
  }

  function getDbAndUid() {
    var db = null;
    var auth = null;
    try { db = (typeof fbDb !== 'undefined' && fbDb) ? fbDb : (window.fbDb || null); } catch (e) {}
    try { auth = (typeof fbAuth !== 'undefined' && fbAuth) ? fbAuth : (window.fbAuth || null); } catch (e) {}
    var uid = auth && auth.currentUser ? auth.currentUser.uid : null;
    return { db: db, uid: uid };
  }

  async function fetchLatestBackupPayload() {
    var ctx = getDbAndUid();
    if (ctx.db && ctx.uid) {
      try {
        var snap = await ctx.db
          .collection('users')
          .doc(ctx.uid)
          .collection('appData')
          .get();

        var backupDocs = snap.docs.filter(function (doc) {
          return doc.id.indexOf('_bk_') === 0;
        });

        if (backupDocs.length > 0) {
          var data = {};
          var latestBackedUpAt = 0;

          backupDocs.forEach(function (doc) {
            var name = doc.id.slice(4);
            if (DATA_KEYS.indexOf(name) === -1) return;
            var d = doc.data() || {};
            data[name] = typeof d.json === 'string' ? safeParseJson(d.json, null) : (d.json ?? null);
            if (typeof d.backedUpAt === 'number' && d.backedUpAt > latestBackedUpAt) {
              latestBackedUpAt = d.backedUpAt;
            }
          });

          if (Object.keys(data).length > 0) {
            return {
              schema: 1,
              source: 'firestore-backup',
              uid: ctx.uid,
              backedUpAt: latestBackedUpAt || null,
              exportedAt: new Date().toISOString(),
              data: data
            };
          }
        }
      } catch (err) {
        console.warn('[SettingBackupIO] Không đọc được bản sao lưu Firestore, dùng dữ liệu cục bộ:', err);
      }
    }

    return {
      schema: 1,
      source: 'local-snapshot',
      uid: ctx.uid || null,
      backedUpAt: null,
      exportedAt: new Date().toISOString(),
      data: readLocalSnapshot()
    };
  }

  function formatTimestampForFile(date) {
    var p = function (n) { return String(n).padStart(2, '0'); };
    return (
      date.getFullYear() + '-' +
      p(date.getMonth() + 1) + '-' +
      p(date.getDate()) + '_' +
      p(date.getHours()) + '-' +
      p(date.getMinutes()) + '-' +
      p(date.getSeconds())
    );
  }

  function setStatus(text, isError) {
    var el = document.getElementById(STATUS_ID);
    if (!el) return;
    el.textContent = text || '';
    el.style.color = isError ? 'var(--danger, #ef4444)' : 'var(--text-muted)';
  }

  function notify(type, title, msg) {
    if (typeof UIManager !== 'undefined' && UIManager && typeof UIManager.toast === 'function') {
      UIManager.toast(type, title, msg || '');
    }
  }

  async function downloadLatestBackupJson() {
    var btn = document.getElementById(EXPORT_BTN_ID);
    if (btn) btn.disabled = true;
    setStatus('Đang chuẩn bị file sao lưu .json...', false);

    try {
      var payload = await fetchLatestBackupPayload();
      var jsonStr = JSON.stringify(payload, null, 2);
      var filename = 'backup_' + formatTimestampForFile(new Date()) + '.json';

      if (typeof Utils !== 'undefined' && typeof Utils.downloadFile === 'function') {
        Utils.downloadFile(filename, jsonStr, 'application/json;charset=utf-8;');
      } else {
        var blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8;' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
      }

      var labelSource = payload.source === 'firestore-backup' ? 'bản sao lưu gần nhất' : 'dữ liệu hiện tại';
      setStatus('Đã tải ' + filename + ' (' + labelSource + ').', false);
      notify('success', 'Đã tải file .json', filename);
    } catch (err) {
      var msg = err && err.message ? err.message : 'Không thể xuất file .json';
      setStatus('Lỗi xuất file: ' + msg, true);
      notify('error', 'Xuất thất bại', msg);
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function extractDataSection(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('File .json không đúng định dạng đối tượng.');
    }
    var src = (parsed.data && typeof parsed.data === 'object' && !Array.isArray(parsed.data))
      ? parsed.data
      : parsed;

    var result = {};
    var found = 0;
    DATA_KEYS.forEach(function (name) {
      if (Object.prototype.hasOwnProperty.call(src, name) && src[name] !== undefined) {
        result[name] = src[name];
        found++;
      }
    });

    if (found === 0) {
      throw new Error('File .json không chứa dữ liệu sao lưu hợp lệ.');
    }
    return result;
  }

  function markCloudDirty(names) {
    var metaKey = 'examMasterPro_cloudMeta_v1';
    var meta = safeParseJson(localStorage.getItem(metaKey), null);
    if (!meta || typeof meta !== 'object') {
      meta = { owner: null, synced: {}, dirty: {} };
    }
    if (!meta.dirty || typeof meta.dirty !== 'object') meta.dirty = {};
    names.forEach(function (name) {
      meta.dirty[name] = 1;
    });
    try {
      localStorage.setItem(metaKey, JSON.stringify(meta));
    } catch (e) {}
  }

  function applyRestoreData(data) {
    var K = getStorageKeys();
    var map = {
      history: K.HISTORY,
      partScores: K.PART_SCORES,
      wrongBank: K.WRONG_BANK,
      starBank: K.STAR_BANK,
      correctBank: K.CORRECT_BANK,
      dailyLog: K.DAILY_LOG,
      studyTimeSec: K.STUDY_TIME,
      sessionsCount: K.SESSIONS_COUNT,
      lastSession: K.LAST_SESSION
    };

    var restoredNames = [];
    DATA_KEYS.forEach(function (name) {
      if (!Object.prototype.hasOwnProperty.call(data, name)) return;
      var lsKey = map[name];
      if (!lsKey) return;
      localStorage.setItem(lsKey, JSON.stringify(data[name]));
      restoredNames.push(name);
    });

    markCloudDirty(restoredNames);
    return restoredNames;
  }

  function handleRestoreFileChange(event) {
    var input = event.target;
    var file = input && input.files && input.files[0];
    if (!file) return;

    var reader = new FileReader();
    reader.onload = function (e) {
      input.value = '';
      var parsed;
      try {
        parsed = JSON.parse(String(e.target.result || ''));
      } catch (err) {
        setStatus('File .json không hợp lệ.', true);
        notify('error', 'Lỗi đọc file', 'Không thể phân tích nội dung JSON.');
        return;
      }

      var data;
      try {
        data = extractDataSection(parsed);
      } catch (err) {
        setStatus(err.message, true);
        notify('error', 'Khôi phục thất bại', err.message);
        return;
      }

      var doRestore = function () {
        var restored = applyRestoreData(data);
        setStatus('Đã khôi phục ' + restored.length + ' mục từ ' + file.name + '.', false);
        notify('success', 'Đã khôi phục dữ liệu', 'Đang tải lại trang...');
        if (window.CloudData && typeof window.CloudData.syncNow === 'function') {
          Promise.resolve(window.CloudData.syncNow()).catch(function () {});
        }
        setTimeout(function () { location.reload(); }, 400);
      };

      if (typeof UIManager !== 'undefined' && UIManager && typeof UIManager.confirm === 'function') {
        UIManager.confirm(
          'Khôi phục từ file .json?',
          'Dữ liệu hiện tại trên thiết bị sẽ được ghi đè bởi file "' + file.name + '".',
          doRestore
        );
      } else if (window.confirm('Khôi phục dữ liệu từ file "' + file.name + '"?')) {
        doRestore();
      }
    };
    reader.onerror = function () {
      input.value = '';
      setStatus('Không thể đọc file đã chọn.', true);
      notify('error', 'Lỗi đọc file', 'Vui lòng thử lại.');
    };
    reader.readAsText(file, 'UTF-8');
  }

  function injectSettingsCard() {
    var grid = document.querySelector('#view-settings .settings-grid');
    if (!grid || document.getElementById(CARD_ID)) return;

    var card = document.createElement('div');
    card.className = 'card settings-card';
    card.id = CARD_ID;
    card.innerHTML =
      '<h4><i class="fa-solid fa-file-code"></i> Sao lưu & Khôi phục JSON</h4>' +
      '<p style="font-size:12.5px;color:var(--text-muted);margin-bottom:12px;line-height:1.5">' +
      'Tải bản sao lưu gần nhất dưới dạng .json hoặc nạp file .json cũ để khôi phục.</p>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;">' +
      '<button type="button" class="btn btn-outline btn-sm" id="' + EXPORT_BTN_ID + '">' +
      '<i class="fa-solid fa-download"></i> Tải bản sao lưu (.json)</button>' +
      '<button type="button" class="btn btn-primary btn-sm" id="' + IMPORT_BTN_ID + '">' +
      '<i class="fa-solid fa-upload"></i> Nạp file .json</button>' +
      '</div>' +
      '<input type="file" id="' + INPUT_ID + '" accept=".json,application/json" style="display:none;">' +
      '<p id="' + STATUS_ID + '" style="font-size:12px;margin-top:10px;min-height:16px;"></p>';

    grid.appendChild(card);

    var exportBtn = document.getElementById(EXPORT_BTN_ID);
    var importBtn = document.getElementById(IMPORT_BTN_ID);
    var fileInput = document.getElementById(INPUT_ID);

    if (exportBtn) exportBtn.addEventListener('click', downloadLatestBackupJson);
    if (importBtn && fileInput) {
      importBtn.addEventListener('click', function () { fileInput.click(); });
      fileInput.addEventListener('change', handleRestoreFileChange);
    }
  }

  function boot() {
    injectSettingsCard();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }

  if (window.MutationObserver && document.documentElement) {
    var obs = new MutationObserver(function () {
      if (!document.getElementById(CARD_ID) && document.querySelector('#view-settings .settings-grid')) {
        injectSettingsCard();
      }
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
  }

  window.SettingBackupIO = {
    exportLatestBackupJson: downloadLatestBackupJson,
    restoreFromData: applyRestoreData
  };
})();
