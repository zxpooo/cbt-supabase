import { APP_STATE, DEFAULT_CBT_GUIDE_HTML } from './state.js'; //
import { showLoader, hideLoader, showToast, escapeHtml, runServer, switchView } from './api.js';
import { restoreExamProgress, clearLocalExamStorage, updateExamSyncStatus, sanitizeGuideHtml } from './storage.js'; //[cite: 20]
import { startStudentExamSession, renderStudentResultView } from './exam-student.js';
import { loadAdminDashboard, switchAdminTab } from './admin-core.js';

// =========================================================================
// LOGIN, LOGOUT & INISIALISASI DATABASE
// =========================================================================
let cachedPublicExams = [];

function formatJadwalLokal(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }) + ' WIB';
}

export async function loadPublicExamList() {
  try {
    const res = await runServer('getActiveExamsPublic');
    const container = document.getElementById('public-exams-chips');
    if (!res || !res.success || !Array.isArray(res.exams)) return;
    const rawGuide = res.cbtGuideHtml || APP_STATE.cbtGuideHtml || '';
    const cleanGuide = sanitizeGuideHtml(rawGuide);
    APP_STATE.cbtGuideHtml = cleanGuide || DEFAULT_CBT_GUIDE_HTML;
    renderLoginCbtGuide();

    cachedPublicExams = res.exams;
    // Tampilkan ujian yang AKTIF maupun yang terjadwal (BELUM_DIBUKA)
    const visibleExams = res.exams.filter(ex => ex.statusUjian !== 'DITUTUP');
    if (visibleExams.length === 0) {
      container.classList.add('hidden');
      return;
    }

    container.classList.remove('hidden');
    container.innerHTML = visibleExams.map(ex => {
      if (ex.statusUjian === 'BELUM_DIBUKA') {
        const jadwalText = formatJadwalLokal(ex.waktuBuka);
        return `
          <button type="button" onclick="fillExamCode('${escapeHtml(ex.kodeUjian)}')"
            class="min-h-[44px] px-3.5 py-2 rounded-full bg-[#f6f5f4] hover:bg-[#e6e6e6]/60 text-[#31302e] border border-[#dd5b00]/40 text-[13px] font-medium transition-colors inline-flex items-center gap-1.5 flex-wrap text-left">
            <span class="w-2 h-2 rounded-full bg-[#dd5b00] shrink-0"></span>
            <span class="font-mono font-semibold text-[#793400]">${escapeHtml(ex.kodeUjian)}</span>
            <span class="text-[#a39e98]">•</span>
            <span>${escapeHtml(ex.namaMapel)}</span>
            ${jadwalText ? `<span class="text-[12px] text-[#793400] font-normal">(Dibuka ${escapeHtml(jadwalText)})</span>` : ''}
          </button>
        `;
      }

      return `
        <button type="button" onclick="fillExamCode('${escapeHtml(ex.kodeUjian)}')"
          class="min-h-[44px] px-3.5 py-2 rounded-full bg-white hover:bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] text-[13px] font-medium transition-colors inline-flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-[#1aae39] shrink-0"></span>
          <span class="font-mono font-semibold text-[#0075de]">${escapeHtml(ex.kodeUjian)}</span>
          <span class="text-[#a39e98]">•</span>
          <span>${escapeHtml(ex.namaMapel)}</span>
        </button>
      `;
    }).join('');
  } catch (e) {}
}

export function renderLoginCbtGuide() {
  const container = document.getElementById('login-cbt-guide-content');
  if (!container) return;

  const clean = sanitizeGuideHtml(APP_STATE.cbtGuideHtml || '');
  container.innerHTML = clean || DEFAULT_CBT_GUIDE_HTML;
}

export function fillExamCode(kode) {
  document.getElementById('input-student-exam-code').value = kode;
  const matched = cachedPublicExams.find(
    ex => String(ex.kodeUjian || '').toUpperCase() === String(kode || '').toUpperCase()
  );
  if (matched && matched.statusUjian === 'BELUM_DIBUKA') {
    const waktuStr = formatJadwalLokal(matched.waktuBuka);
    showLoginAlert(
      `Ujian "${matched.namaMapel}" (${matched.kodeUjian}) dijadwalkan dibuka pada ${waktuStr || 'waktu yang ditentukan pengawas'}.`,
      true
    );
  } else {
    hideLoginAlert();
  }
}

export function switchLoginRole(role) {
  const tabStudent = document.getElementById('tab-role-student');
  const tabAdmin = document.getElementById('tab-role-admin');
  const formStudent = document.getElementById('form-login-student');
  const formAdmin = document.getElementById('form-login-admin');
  hideLoginAlert();

  if (role === 'student') {
    tabStudent.className = 'min-h-[44px] py-3 px-4 text-[14px] font-semibold border-b-2 border-[#0075de] text-[#0075de] bg-white transition-colors flex items-center justify-center gap-2';
    tabAdmin.className = 'min-h-[44px] py-3 px-4 text-[14px] font-medium border-b-2 border-transparent text-[#615d59] hover:text-[#000000] transition-colors flex items-center justify-center gap-2';
    formStudent.classList.remove('hidden');
    formAdmin.classList.add('hidden');
  } else {
    tabAdmin.className = 'min-h-[44px] py-3 px-4 text-[14px] font-semibold border-b-2 border-[#0075de] text-[#0075de] bg-white transition-colors flex items-center justify-center gap-2';
    tabStudent.className = 'min-h-[44px] py-3 px-4 text-[14px] font-medium border-b-2 border-transparent text-[#615d59] hover:text-[#000000] transition-colors flex items-center justify-center gap-2';
    formAdmin.classList.remove('hidden');
    formStudent.classList.add('hidden');
  }
}

export function showLoginAlert(message, isError) {
  const box = document.getElementById('login-alert');
  box.className = isError
    ? 'mb-4 p-3 rounded-[8px] text-[14px] border bg-[#f6f5f4] border-[#dd5b00]/40 text-[#793400]'
    : 'mb-4 p-3 rounded-[8px] text-[14px] border bg-[#f6f5f4] border-[#1aae39]/40 text-[#000000]';
  box.textContent = message;
  box.classList.remove('hidden');
}

export function hideLoginAlert() {
  document.getElementById('login-alert').classList.add('hidden');
}

export async function triggerInitialSetup() {
  showLoader('Memeriksa koneksi & konfigurasi database Supabase...');
  try {
    const res = await runServer('setupDatabase');
    hideLoader();
    if (res && res.success) {
      showLoginAlert(res.message, false);
      showToast(res.message, 'success');
      loadPublicExamList();
    } else {
      showLoginAlert((res && res.message) || 'Gagal menghubungkan database.', true);
    }
  } catch (err) {
    hideLoader();
    showLoginAlert('Gagal setup database: ' + err.message, true);
  }
}

export async function handleStudentLogin(e) {
  e.preventDefault();
  hideLoginAlert();
  const nama = document.getElementById('input-student-name').value.trim();
  const pass = document.getElementById('input-student-pass').value;
  const kodeUjian = document.getElementById('input-student-exam-code').value.trim().toUpperCase();

  showLoader('Memverifikasi akun dan kode mata kuliah...');
  try {
    const res = await runServer('verifyStudentLogin', nama, pass, kodeUjian);
    if (!res.success) {
      hideLoader();
      showLoginAlert(res.message, true);
      return;
    }

    APP_STATE.role = 'student';
    APP_STATE.student = res.student;
    APP_STATE.examInfo = res.examInfo;

    if (res.alreadySubmitted) {
      hideLoader();
      clearLocalExamStorage(res.idSesi);
      renderStudentResultView(res.resultSummary);
      return;
    }

    APP_STATE.token = res.token;
    APP_STATE.idSesi = res.idSesi;
    APP_STATE.violationCount = res.examInfo.pelanggaranTab || 0;

    // Ambil soal khusus mata kuliah tersebut dari server (tanpa kunci jawaban)
    const qRes = await runServer('getQuestionsForStudent', APP_STATE.token);
    hideLoader();

    if (!qRes.success) {
      showLoginAlert(qRes.message || 'Gagal memuat soal ujian.', true);
      return;
    }

    if (qRes.timeExpired) {
      clearLocalExamStorage(APP_STATE.idSesi);
      renderStudentResultView(qRes.resultSummary);
      return;
    }

    APP_STATE.questions = qRes.questions || [];
    if (APP_STATE.questions.length === 0) {
      showLoginAlert('Belum ada soal tersedia pada mata kuliah ini. Hubungi pengawas.', true);
      return;
    }

    restoreExamProgress(qRes.savedProgress);

    APP_STATE.serverDeadlineMs = Date.now() + (qRes.sisaDetik * 1000);
    APP_STATE.violationCount = qRes.pelanggaranTab || 0;

    startStudentExamSession();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showLoginAlert('Kesalahan jaringan: ' + err.message, true);
  }
}

export async function handleAdminLogin(e) {
  e.preventDefault();
  hideLoginAlert();
  const pass = document.getElementById('input-admin-pass').value;

  showLoader('Memverifikasi kredensial Administrator...');
  try {
    const res = await runServer('verifyAdminLogin', pass);
    if (!res.success) {
      hideLoader();
      showLoginAlert(res.message, true);
      return;
    }

    APP_STATE.role = 'admin';
    APP_STATE.token = res.token;
    await loadAdminDashboard(true);
    const rawAdminGuide = (res && res.cbtGuideHtml) || APP_STATE.cbtGuideHtml || '';
    const cleanAdminGuide = sanitizeGuideHtml(rawAdminGuide);
    APP_STATE.cbtGuideHtml = cleanAdminGuide || DEFAULT_CBT_GUIDE_HTML;
    syncAdminGuideEditorFromState();
    initAdminGuideEditorEvents();
    hideLoader();
    switchView('view-admin');
    switchAdminTab('questions');
    showToast('Selamat datang di Dashboard Administrator.', 'success');
  } catch (err) {
    hideLoader();
    showLoginAlert('Gagal login admin: ' + err.message, true);
  }
}

export async function handleAdminLogout() {
  try {
    if (APP_STATE.token) {
      await runServer('logoutSession', APP_STATE.token);
    }
  } catch (e) {}
  resetToLogin();
  showToast('Anda telah keluar dari sesi Admin.', 'info');
}

export function resetToLogin() {
  APP_STATE.role = null;
  APP_STATE.token = null;
  APP_STATE.idSesi = null;
  APP_STATE.student = null;
  APP_STATE.questions = [];
  APP_STATE.answers = {};
  APP_STATE.doubtful = [];
  APP_STATE.isSubmitting = false;
  updateExamSyncStatus('done');
  document.getElementById('form-login-student').reset();
  document.getElementById('form-login-admin').reset();
  hideLoginAlert();
  switchView('view-login');
  loadPublicExamList();
}

export function forceLogoutKickedSession(reasonMessage) {
  if (APP_STATE.timerIntervalId) {
    clearInterval(APP_STATE.timerIntervalId);
    APP_STATE.timerIntervalId = null;
  }
  if (APP_STATE.syncIntervalId) {
    clearInterval(APP_STATE.syncIntervalId);
    APP_STATE.syncIntervalId = null;
  }
  const modalViolation = document.getElementById('modal-violation');
  const modalSubmit = document.getElementById('modal-confirm-submit');
  if (modalViolation) modalViolation.classList.add('hidden');
  if (modalSubmit) modalSubmit.classList.add('hidden');

  const msg = reasonMessage || 'Sesi Anda dihentikan otomatis karena akun ini login di perangkat lain.';
  resetToLogin();
  showLoginAlert(msg, true);
  showToast(msg, 'error');
}

export function syncAdminGuideEditorFromState() {
  const editor = document.getElementById('cbt-guide-editor');
  const preview = document.getElementById('cbt-guide-preview');
  if (!editor || !preview) return;

  const clean = sanitizeGuideHtml(APP_STATE.cbtGuideHtml || '') || DEFAULT_CBT_GUIDE_HTML;
  editor.innerHTML = clean;
  preview.innerHTML = clean;
}

function updateGuideLivePreview() {
  const editor = document.getElementById('cbt-guide-editor');
  const preview = document.getElementById('cbt-guide-preview');
  if (!editor || !preview) return;

  preview.innerHTML = sanitizeGuideHtml(editor.innerHTML);
}

function applyGuideFontSize(sizePx) {
  const editor = document.getElementById('cbt-guide-editor');
  if (!editor || !sizePx) return;
  editor.focus();

  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return;

  if (!range.collapsed) {
    const span = document.createElement('span');
    span.style.fontSize = sizePx;
    try {
      range.surroundContents(span);
    } catch (e) {
      const fragment = range.extractContents();
      span.appendChild(fragment);
      range.insertNode(span);
    }
    sel.removeAllRanges();
    const newRange = document.createRange();
    newRange.selectNodeContents(span);
    sel.addRange(newRange);
  }
  updateGuideLivePreview();
}

let isGuideEditorInitialized = false;

export function initAdminGuideEditorEvents() {
  if (isGuideEditorInitialized) return;
  const toolbar = document.getElementById('cbt-guide-toolbar');
  const editor = document.getElementById('cbt-guide-editor');
  const sizeSelect = document.getElementById('cbt-guide-fontsize');
  const btnSave = document.getElementById('btn-save-cbt-guide');
  const btnReset = document.getElementById('btn-reset-cbt-guide');

  if (!editor && !btnSave && !btnReset) return;
  isGuideEditorInitialized = true;

  if (toolbar && editor) {
    toolbar.addEventListener('click', (e) => {
      const cmdBtn = e.target.closest('[data-cmd]');
      const blockBtn = e.target.closest('[data-block]');
      if (!cmdBtn && !blockBtn) return;

      editor.focus();
      if (cmdBtn) {
        document.execCommand(cmdBtn.dataset.cmd, false, null);
      } else if (blockBtn) {
        document.execCommand('formatBlock', false, blockBtn.dataset.block);
      }
      updateGuideLivePreview();
    });
  }

  if (sizeSelect) {
    sizeSelect.addEventListener('change', (e) => {
      if (e.target.value) {
        applyGuideFontSize(e.target.value);
        e.target.value = '';
      }
    });
  }

  if (editor) {
    editor.addEventListener('input', updateGuideLivePreview);
  }

  if (btnReset) {
    btnReset.addEventListener('click', () => {
      const cleanDefault = sanitizeGuideHtml(DEFAULT_CBT_GUIDE_HTML);
      APP_STATE.cbtGuideHtml = cleanDefault;
      syncAdminGuideEditorFromState();
      renderLoginCbtGuide();
      showToast('Konten editor dikembalikan ke petunjuk default (belum disimpan ke server).', 'info');
    });
  }

  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      if (!editor) return;
      const cleanHtml = sanitizeGuideHtml(editor.innerHTML);

      showLoader('Menyimpan petunjuk CBT...');
      try {
        const res = await runServer('saveCbtGuide', APP_STATE.token, cleanHtml);
        hideLoader();
        if (res && res.success) {
          const savedHtml = sanitizeGuideHtml(res.cbtGuideHtml || cleanHtml);
          APP_STATE.cbtGuideHtml = savedHtml;
          syncAdminGuideEditorFromState();
          renderLoginCbtGuide();
          showToast(res.message || 'Petunjuk penggunaan CBT berhasil disimpan.', 'success');
        } else {
          showToast((res && res.message) || 'Gagal menyimpan petunjuk CBT.', 'error');
        }
      } catch (err) {
        hideLoader();
        showToast(err.message || 'Terjadi kesalahan saat menyimpan petunjuk CBT.', 'error');
      }
    });
  }
}
