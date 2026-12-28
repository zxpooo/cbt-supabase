import { APP_STATE, DEFAULT_CBT_GUIDE_HTML } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer, switchView, setSessionExpiredHandler } from './api.js';
import { restoreExamProgress, clearLocalExamStorage, clearLocalExamBackup, updateExamSyncStatus, sanitizeGuideHtml } from './storage.js';
import {
  startStudentExamSession,
  renderStudentResultView,
  openExamPreStartModal,
  closeExamPreStartModal,
  openFullscreenResumeModal,
  closeFullscreenResumeModal,
  isFullscreenRequired,
  isFullscreenApiSupported,
  getFullscreenElement,
  exitExamFullscreenSafe,
  clearPersistedSyncQueue
} from './exam-student.js';
import { loadAdminDashboard, switchAdminTab, invalidateAdminDashboardSeq } from './admin-core.js';

// =========================================================================
// LOGIN, LOGOUT & INISIALISASI DATABASE
// =========================================================================
let cachedPublicExams = [];

function formatJadwalLokal(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }) + ' WIB';
}

let hasInitializedApp = false;

export function initApp() {
  if (hasInitializedApp) return;
  hasInitializedApp = true;
  loadPublicExamList();
}

export async function loadPublicExamList() {
  try {
    const res = await runServer('getActiveExamsPublic');
    const container = document.getElementById('public-exams-chips');
    if (!res || !res.success || !Array.isArray(res.exams)) {
      if (!APP_STATE.cbtGuideHtml) APP_STATE.cbtGuideHtml = DEFAULT_CBT_GUIDE_HTML;
      renderLoginCbtGuide();
      return;
    }
    const rawGuide = res.cbtGuideHtml || APP_STATE.cbtGuideHtml || '';
    const cleanGuide = sanitizeGuideHtml(rawGuide);
    APP_STATE.cbtGuideHtml = cleanGuide || DEFAULT_CBT_GUIDE_HTML;
    renderLoginCbtGuide();

    if (!container) return;
    cachedPublicExams = res.exams;
    // Tampilkan ujian yang AKTIF maupun yang terjadwal (BELUM_DIBUKA)
    const visibleExams = res.exams.filter(ex => ex.statusUjian !== 'DITUTUP');
    if (visibleExams.length === 0) {
      container.classList.add('hidden');
      container.innerHTML = '';
      return;
    }

    container.classList.remove('hidden');
    container.innerHTML = visibleExams.map(ex => {
      if (ex.statusUjian === 'BELUM_DIBUKA') {
        const jadwalText = formatJadwalLokal(ex.waktuBuka);
        return `
          <button type="button" data-exam-code="${escapeHtml(ex.kodeUjian)}" onclick="fillExamCode(this.dataset.examCode)"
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
        <button type="button" data-exam-code="${escapeHtml(ex.kodeUjian)}" onclick="fillExamCode(this.dataset.examCode)"
          class="min-h-[44px] px-3.5 py-2 rounded-full bg-white hover:bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] text-[13px] font-medium transition-colors inline-flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-[#1aae39] shrink-0"></span>
          <span class="font-mono font-semibold text-[#0075de]">${escapeHtml(ex.kodeUjian)}</span>
          <span class="text-[#a39e98]">•</span>
          <span>${escapeHtml(ex.namaMapel)}</span>
        </button>
      `;
    }).join('');
  } catch (e) {
    if (!APP_STATE.cbtGuideHtml) APP_STATE.cbtGuideHtml = DEFAULT_CBT_GUIDE_HTML;
    renderLoginCbtGuide();
  }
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
  const guideCard = document.getElementById('login-cbt-guide-card');
  hideLoginAlert();

  if (role === 'student') {
    tabStudent.className = 'min-h-[50px] py-3 px-4 text-[14px] font-semibold border-b-2 border-[#0075de] text-[#0075de] bg-white transition-colors flex items-center justify-center gap-2';
    tabAdmin.className = 'min-h-[50px] py-3 px-4 text-[14px] font-normal border-b-2 border-transparent text-[#615d59] hover:text-[#000000] transition-colors flex items-center justify-center gap-2';
    formStudent.classList.remove('hidden');
    formAdmin.classList.add('hidden');
    if (guideCard) guideCard.classList.remove('hidden');
  } else {
    tabAdmin.className = 'min-h-[50px] py-3 px-4 text-[14px] font-semibold border-b-2 border-[#0075de] text-[#0075de] bg-white transition-colors flex items-center justify-center gap-2';
    tabStudent.className = 'min-h-[50px] py-3 px-4 text-[14px] font-normal border-b-2 border-transparent text-[#615d59] hover:text-[#000000] transition-colors flex items-center justify-center gap-2';
    formAdmin.classList.remove('hidden');
    formStudent.classList.add('hidden');
    if (guideCard) guideCard.classList.add('hidden');
  }
}

export function showLoginAlert(message, isError) {
  const box = document.getElementById('login-alert');
  box.className = isError
    ? 'mb-4 p-3 rounded-[14px] text-[14px] border bg-[#f6f5f4] border-[#dd5b00]/40 text-[#793400]'
    : 'mb-4 p-3 rounded-[14px] text-[14px] border bg-[#f6f5f4] border-[#1aae39]/40 text-[#000000]';
  box.textContent = message;
  box.classList.remove('hidden');
}

export function hideLoginAlert() {
  document.getElementById('login-alert').classList.add('hidden');
}

export async function triggerInitialSetup() {
  const isSuperAdmin = Boolean(
    APP_STATE.token &&
    APP_STATE.staffProfile &&
    APP_STATE.staffProfile.isSuperAdmin === true &&
    String(APP_STATE.staffProfile.role || '').trim().toLowerCase() === 'superadmin'
  );

  if (!isSuperAdmin) {
    const msg = 'Silakan login sebagai Super Administrator terlebih dahulu untuk memeriksa atau melakukan setup database.';
    showLoginAlert(msg, true);
    showToast(msg, 'warning');
    return;
  }

  showLoader('Memeriksa koneksi & konfigurasi database Supabase...');
  try {
    const res = await runServer('setupDatabase', APP_STATE.token);
    hideLoader();
    if (res && res.success) {
      showLoginAlert(res.message, false);
      showToast(res.message, 'success');
      loadPublicExamList();
    } else {
      showLoginAlert((res && res.message) || 'Gagal menghubungkan database.', true);
      showToast((res && res.message) || 'Gagal menghubungkan database.', 'error');
    }
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    showLoginAlert('Gagal setup database: ' + err.message, true);
    showToast('Gagal setup database: ' + err.message, 'error');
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
    const clientMeta = {
      fullscreenSupported: isFullscreenApiSupported()
    };
    const res = await runServer('verifyStudentLogin', nama, pass, kodeUjian, clientMeta);
    if (!res || !res.success) {
      hideLoader();
      showLoginAlert((res && res.message) || 'Login gagal. Periksa kembali data Anda.', true);
      return;
    }

    APP_STATE.role = 'student';
    APP_STATE.student = res.student;
    APP_STATE.examInfo = res.examInfo;

    if (res.alreadySubmitted) {
      hideLoader();
      clearPersistedSyncQueue(res.idSesi);
      clearLocalExamStorage(res.idSesi);
      clearLocalExamBackup(res.idSesi);
      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      APP_STATE.isExamStarted = false;
      updateExamSyncStatus('done');
      renderStudentResultView(res.resultSummary);
      return;
    }

    APP_STATE.token = res.token;
    APP_STATE.idSesi = res.idSesi;
    APP_STATE.violationCount = Number(res.examInfo?.pelanggaranTab || 0) || 0;
    APP_STATE.isSimulation = false;
    APP_STATE.fullscreenUnsupportedNotified = false;

    const buildPreStartInfo = (jumlahSoalHint) => {
      const ex = APP_STATE.examInfo || res.examInfo || {};
      const st = APP_STATE.student || res.student || {};
      return {
        kodeUjian: ex.kodeUjian || kodeUjian,
        namaMapel: ex.namaMapel || '-',
        jenisUjian: ex.jenisUjian || 'Ujian',
        namaUniversitas: ex.namaUniversitas || '',
        durasiMenit: Number(ex.durasiMenit) || 0,
        jumlahSoal: Number(
          jumlahSoalHint ??
          res.jumlahSoal ??
          res.totalQuestions ??
          ex.jumlahSoal ??
          res.totalSoal ??
          ex.totalSoal ??
          0
        ) || 0,
        maxPelanggaranTab: Number(ex.maxPelanggaranTab || 0) || 0,
        aksiPelanggaranTab: String(ex.aksiPelanggaranTab || 'PERINGATAN').toUpperCase(),
        wajibFullscreen: isFullscreenRequired(),
        nama: st.nama || nama,
        nim: st.nim || '',
        kelas: st.kelas || ''
      };
    };

    const clearFailedStudentLoginState = () => {
      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      APP_STATE.student = null;
      APP_STATE.examInfo = null;
      APP_STATE.questions = [];
      APP_STATE.isExamStarted = false;
      APP_STATE.preStartInfo = null;
      APP_STATE.fullscreenResumeRequired = false;
      APP_STATE.violationCount = 0;
      APP_STATE.serverDeadlineMs = 0;
      updateExamSyncStatus('done');
    };

    const showPreStartGate = (jumlahSoalHint) => {
      APP_STATE.isExamStarted = false;
      APP_STATE.fullscreenResumeRequired = false;
      APP_STATE.questions = [];
      APP_STATE.answers = {};
      APP_STATE.doubtful = [];
      APP_STATE.waktuPerSoal = {};
      APP_STATE.currentIndex = 0;
      APP_STATE.serverDeadlineMs = 0;
      APP_STATE.preStartInfo = buildPreStartInfo(jumlahSoalHint);
      openExamPreStartModal(APP_STATE.preStartInfo);
    };

    const rawStatusSesi =
      res.statusSesi ||
      res.sessionStatus ||
      res.examInfo?.statusSesi ||
      res.examInfo?.sessionStatus ||
      '';

    const statusSesi = String(
      rawStatusSesi ||
      (res.needsStartGate || res.needsStartConfirmation || res.waitingStart
        ? 'MENUNGGU_MULAI'
        : 'BERLANGSUNG')
    ).toUpperCase();

    if (statusSesi === 'MENUNGGU_MULAI') {
      hideLoader();
      if (isFullscreenRequired() && !clientMeta.fullscreenSupported) {
        clearFailedStudentLoginState();
        showLoginAlert(
          'Ujian ini mewajibkan mode layar penuh (Fullscreen). Perangkat atau browser ini tidak mendukung layar penuh (misalnya Safari atau browser di iPhone). Silakan gunakan Google Chrome, Microsoft Edge, atau Firefox di laptop/PC maupun HP Android.',
          true
        );
        return;
      }
      showPreStartGate();
      return;
    }

    // Sesi sudah BERLANGSUNG (misal peserta refresh di tengah ujian)
    const qRes = await runServer('getQuestionsForStudent', APP_STATE.token, clientMeta);
    hideLoader();

    if (!qRes || !qRes.success) {
      const qStatus = String((qRes && (qRes.statusSesi || qRes.sessionStatus)) || '').toUpperCase();
      if (qRes && (qRes.waitingStart || qStatus === 'MENUNGGU_MULAI')) {
        if (qRes.examInfo && typeof qRes.examInfo === 'object') {
          APP_STATE.examInfo = Object.assign({}, APP_STATE.examInfo || {}, qRes.examInfo);
        }
      if (isFullscreenRequired() && !clientMeta.fullscreenSupported) {
        clearFailedStudentLoginState();
        showLoginAlert(
          'Ujian ini mewajibkan mode layar penuh (Fullscreen). Perangkat atau browser ini tidak mendukung layar penuh (misalnya Safari atau browser di iPhone). Silakan gunakan Google Chrome, Microsoft Edge, atau Firefox di laptop/PC maupun HP Android.',
          true
        );
        return;
      }

        showPreStartGate(qRes.jumlahSoal ?? qRes.examInfo?.jumlahSoal);
        return;
      }

      clearFailedStudentLoginState();
      showLoginAlert((qRes && qRes.message) || 'Gagal memuat soal ujian.', true);
      return;
    }

    if (qRes.timeExpired || qRes.examClosed || qRes.forceFinished) {
      const expiredSessionId = APP_STATE.idSesi;
      clearPersistedSyncQueue(expiredSessionId);
      clearLocalExamStorage(expiredSessionId);
      clearLocalExamBackup(expiredSessionId);
      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      APP_STATE.isExamStarted = false;
      APP_STATE.fullscreenResumeRequired = false;
      updateExamSyncStatus('done');
      if (qRes.message) {
        showToast(qRes.message, 'warning');
      }
      if (qRes.resultSummary) {
        renderStudentResultView(qRes.resultSummary);
      } else {
        showLoginAlert(
          qRes.message || (qRes.timeExpired ? 'Waktu ujian telah habis.' : 'Ujian telah ditutup atau diakhiri oleh pengawas.'),
          true
        );
      }
      return;
    }

    if (qRes.examInfo && typeof qRes.examInfo === 'object') {
      APP_STATE.examInfo = Object.assign({}, APP_STATE.examInfo || {}, qRes.examInfo);
    }

    APP_STATE.questions = qRes.questions || [];
    if (APP_STATE.questions.length === 0) {
      clearFailedStudentLoginState();
      showLoginAlert('Belum ada soal tersedia pada mata kuliah ini. Hubungi pengawas.', true);
      return;
    }

    if (isFullscreenRequired() && !isFullscreenApiSupported()) {
      clearFailedStudentLoginState();
      showLoginAlert(
        'Ujian ini mewajibkan mode layar penuh (Fullscreen). Perangkat atau browser ini tidak mendukung layar penuh (misalnya Safari atau browser di iPhone). Silakan gunakan Google Chrome, Microsoft Edge, atau Firefox di laptop/PC maupun HP Android.',
        true
      );
      return;
    }

    APP_STATE.currentIndex = 0;
    restoreExamProgress(qRes.savedProgress);

    const hasSisaDetik = qRes.sisaDetik !== null && qRes.sisaDetik !== undefined && String(qRes.sisaDetik).trim() !== '';
    const sisaDetikNum = hasSisaDetik ? Number(qRes.sisaDetik) : NaN;
    APP_STATE.serverDeadlineMs = Number.isFinite(sisaDetikNum)
      ? Date.now() + Math.max(0, sisaDetikNum) * 1000
      : 0;
    APP_STATE.violationCount = Number(
      qRes.pelanggaranTab ??
      (APP_STATE.examInfo && APP_STATE.examInfo.pelanggaranTab) ??
      0
    ) || 0;
    APP_STATE.isExamStarted = true;
    APP_STATE.preStartInfo = null;
    closeExamPreStartModal();

    const needResumeFullscreen =
      isFullscreenRequired() &&
      isFullscreenApiSupported() &&
      !getFullscreenElement();
    APP_STATE.fullscreenResumeRequired = needResumeFullscreen;

    startStudentExamSession();
    if (needResumeFullscreen) {
      openFullscreenResumeModal();
    }

    showToast(res.message || 'Berhasil masuk ke sesi ujian.', 'success');
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    showLoginAlert('Kesalahan jaringan: ' + err.message, true);
  }
}

export async function handleAdminLogin(e) {
  e.preventDefault();
  hideLoginAlert();
  const usernameEl = document.getElementById('input-admin-username');
  const rawUsername = usernameEl ? usernameEl.value.trim() : '';
  const username = rawUsername || 'admin';
  const pass = document.getElementById('input-admin-pass').value;

  showLoader('Memverifikasi kredensial pengelola...');
  try {
    const res = await runServer('verifyStaffLogin', username, pass);
    if (!res || !res.success) {
      hideLoader();
      showLoginAlert((res && res.message) || 'Kredensial pengelola tidak sesuai.', true);
      return;
    }

    const rawProfile = res.staffProfile || {};
    const rawRole = String(rawProfile.role || '').trim().toLowerCase();
    const isSuperAdmin = rawProfile.isSuperAdmin === true && rawRole === 'superadmin';
    const staffProfile = {
      role: isSuperAdmin ? 'superadmin' : 'dosen',
      isSuperAdmin,
      dosenId: rawProfile.dosenId || null,
      nidn: rawProfile.nidn || (isSuperAdmin ? 'ADMIN' : username),
      nama: rawProfile.nama || (isSuperAdmin ? 'Super Administrator' : 'Dosen Pengampu'),
      assignedExamIds: Array.isArray(rawProfile.assignedExamIds)
        ? rawProfile.assignedExamIds.map(String)
        : []
    };

    APP_STATE.role = staffProfile.role;
    APP_STATE.adminRole = staffProfile.role;
    APP_STATE.staffProfile = staffProfile;
    APP_STATE.adminUser = staffProfile;
    APP_STATE.token = res.token;
    APP_STATE.selectedExamId = null;

    await loadAdminDashboard(true);
    hideLoader();
    switchView('view-admin');
    switchAdminTab('questions');

    showToast(`Selamat datang, ${staffProfile.nama}.`, 'success');
  } catch (err) {
    hideLoader();
    APP_STATE.role = null;
    APP_STATE.adminRole = null;
    APP_STATE.staffProfile = null;
    APP_STATE.adminUser = null;
    APP_STATE.token = null;
    APP_STATE.selectedExamId = null;
    if (err?.isSessionExpired) return;
    showLoginAlert('Gagal login pengelola: ' + err.message, true);
  }
}

export async function handleAdminLogout() {
  const wasDosen = Boolean(APP_STATE.staffProfile && !APP_STATE.staffProfile.isSuperAdmin);
  try {
    if (APP_STATE.token) {
      await runServer('logoutSession', APP_STATE.token);
    }
  } catch (e) {}
  resetToLogin();
  showToast(
    wasDosen ? 'Anda telah keluar dari sesi Dosen.' : 'Anda telah keluar dari sesi Administrator.',
    'info'
  );
}

export function resetToLogin() {
  if (APP_STATE.timerIntervalId) {
    clearInterval(APP_STATE.timerIntervalId);
    APP_STATE.timerIntervalId = null;
  }
  if (APP_STATE.syncIntervalId) {
    clearInterval(APP_STATE.syncIntervalId);
    APP_STATE.syncIntervalId = null;
  }
  if (APP_STATE.fullscreenReenterTimerId) {
    clearTimeout(APP_STATE.fullscreenReenterTimerId);
    APP_STATE.fullscreenReenterTimerId = null;
  }
  if (typeof window.stopProctoringTimers === 'function') {
    window.stopProctoringTimers();
  }
  invalidateAdminDashboardSeq();
  clearPersistedSyncQueue(APP_STATE.idSesi);
  hideLoader();
  closeExamPreStartModal();
  closeFullscreenResumeModal();
  [
    'modal-violation',
    'modal-confirm-submit',
    'modal-new-exam',
    'modal-add-extra-time',
    'modal-result-detail',
    'modal-student-account',
    'modal-dosen-account',
    'modal-proctor-item-timing',
    'modal-print-qbank',
    'modal-violation-log',
    'modal-print-exam-report',
    'modal-item-analysis-chart',
    'sim-tour-overlay'
  ].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  if (typeof window.closeAdminExamMoreMenu === 'function') window.closeAdminExamMoreMenu();
  if (typeof window.closeAllBatchDeleteDropdowns === 'function') window.closeAllBatchDeleteDropdowns();
  if (typeof window.toggleAdminMobileSidebar === 'function') window.toggleAdminMobileSidebar(false);
  document.body.classList.remove('overflow-hidden');
  exitExamFullscreenSafe();

  APP_STATE.isSimulation = false;
  APP_STATE.isExamStarted = false;
  APP_STATE.preStartInfo = null;
  APP_STATE.fullscreenResumeRequired = false;
  APP_STATE.isReenteringFullscreen = false;
  APP_STATE.fullscreenUnsupportedNotified = false;
  APP_STATE.currentIndex = 0;
  APP_STATE.activeQuestionId = null;
  APP_STATE.activeQuestionEnteredAt = 0;
  APP_STATE.isDirty = false;
  APP_STATE.lastViolationTimestamp = 0;
  APP_STATE.serverDeadlineMs = 0;
  APP_STATE.waktuPerSoal = {};
  APP_STATE.violationCount = 0;
  APP_STATE.role = null;
  APP_STATE.staffProfile = null;
  APP_STATE.dosenList = [];
  APP_STATE.adminUser = null;
  APP_STATE.adminRole = null;
  APP_STATE.proctoringSessions = [];
  APP_STATE.proctoringWaitingSessions = [];
  APP_STATE.proctoringWaitingCount = 0;
  APP_STATE.proctoringWaitingLoaded = false;
  APP_STATE.proctoringLastFetchedAt = null;
  const proctorUpdatedEl = document.getElementById('proctor-last-updated-label');
  if (proctorUpdatedEl) proctorUpdatedEl.textContent = 'Terakhir diperbarui: -';
  APP_STATE.activeAdminTab = 'questions';
  if (APP_STATE.adminData && typeof APP_STATE.adminData === 'object') {
    APP_STATE.adminData = {
      config: {},
      questions: [],
      results: [],
      students: [],
      exams: [],
      allExams: [],
      dosenList: [],
      analysis: null,
      hasNimColumn: false
    };
  }
  APP_STATE.token = null;
  APP_STATE.idSesi = null;
  APP_STATE.selectedExamId = null;
  APP_STATE.student = null;
  APP_STATE.examInfo = null;
  APP_STATE.questions = [];
  APP_STATE.answers = {};
  APP_STATE.doubtful = [];
  APP_STATE.isSubmitting = false;
  updateExamSyncStatus('done');
  const oldAdminPassEl = document.getElementById('cfg-old-admin-pass');
  const newAdminPassEl = document.getElementById('cfg-new-admin-pass');
  if (oldAdminPassEl) oldAdminPassEl.value = '';
  if (newAdminPassEl) newAdminPassEl.value = '';
  const loginAdminPassEl = document.getElementById('input-admin-pass');
  const loginStudentPassEl = document.getElementById('input-student-pass');
  if (loginAdminPassEl) loginAdminPassEl.value = '';
  if (loginStudentPassEl) loginStudentPassEl.value = '';
  hideLoginAlert();
  switchView('view-login');
  loadPublicExamList();
}

export function forceLogoutKickedSession(reasonMessage) {
  if (!APP_STATE.role && !APP_STATE.token && !APP_STATE.idSesi) {
    return;
  }

  const kickedSessionId = APP_STATE.idSesi;
  if (kickedSessionId) {
    clearLocalExamStorage(kickedSessionId);
    clearLocalExamBackup(kickedSessionId);
  }

  const msg = reasonMessage || 'Sesi Anda dihentikan otomatis karena akun ini login di perangkat lain.';
  resetToLogin();
  showLoginAlert(msg, true);
  showToast(msg, 'error');
}

setSessionExpiredHandler(forceLogoutKickedSession);

