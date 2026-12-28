import { APP_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, sanitizeStimulusHtml, runServer, switchView } from './api.js';
import {
  saveProgressToLocal,
  saveLocalExamBackup,
  restoreExamProgress,
  clearLocalExamStorage,
  clearLocalExamBackup,
  updateExamSyncStatus
} from './storage.js';
import { forceLogoutKickedSession } from './auth.js';

// =========================================================================
// MESIN ANTREAN JAWABAN LOKAL TAHAN PUTUS KONEKSI (FASE 2 - FITUR #8)
// =========================================================================
const SYNC_QUEUE_STORAGE_PREFIX = 'cbt_sync_queue_';
const DEBOUNCE_SYNC_DELAY_MS = 2500;
const HEARTBEAT_INTERVAL_MS = 25000;
const RETRY_BACKOFF_STEPS_MS = [2000, 4000, 8000, 15000];

const SYNC_QUEUE_RUNTIME = {
  rev: 0,
  syncedRev: 0,
  retryAttempt: 0,
  isFlushing: false,
  debounceTimerId: null,
  retryTimerId: null,
  pendingSubmit: false,
  isAutoSubmit: false,
  answerUpdatedAt: {},
  clearedAnswers: {},
  lastExtraMinutes: null
};

function ensureAnswerSyncMeta() {
  if (!SYNC_QUEUE_RUNTIME.answerUpdatedAt || typeof SYNC_QUEUE_RUNTIME.answerUpdatedAt !== 'object' || Array.isArray(SYNC_QUEUE_RUNTIME.answerUpdatedAt)) {
    SYNC_QUEUE_RUNTIME.answerUpdatedAt = {};
  }
  if (!SYNC_QUEUE_RUNTIME.clearedAnswers || typeof SYNC_QUEUE_RUNTIME.clearedAnswers !== 'object' || Array.isArray(SYNC_QUEUE_RUNTIME.clearedAnswers)) {
    SYNC_QUEUE_RUNTIME.clearedAnswers = {};
  }
}

function buildSyncAnswersPayload() {
  ensureAnswerSyncMeta();
  const payload = Object.assign({}, APP_STATE.answers || {});
  Object.keys(SYNC_QUEUE_RUNTIME.clearedAnswers).forEach(idSoal => {
    const currentVal = payload[idSoal];
    if (currentVal === undefined || currentVal === null || String(currentVal).trim() === '') {
      payload[idSoal] = '';
    }
  });
  return payload;
}

// =========================================================================
// PELACAKAN DURASI PENGERJAAN PER SOAL (FITUR #21)
// =========================================================================
const ITEM_TIMER_RUNTIME = {
  activeIdSoal: null,
  activeStartedAtMs: 0,
  residualMsByQuestion: {}
};

function ensureWaktuPerSoalState() {
  if (!APP_STATE.waktuPerSoal || typeof APP_STATE.waktuPerSoal !== 'object' || Array.isArray(APP_STATE.waktuPerSoal)) {
    APP_STATE.waktuPerSoal = {};
  }
  return APP_STATE.waktuPerSoal;
}

export function flushActiveItemTimer() {
  if (APP_STATE.isSimulation || APP_STATE.role !== 'student') return ensureWaktuPerSoalState();

  const waktuMap = ensureWaktuPerSoalState();
  const activeId = ITEM_TIMER_RUNTIME.activeIdSoal;
  const startedAt = Number(ITEM_TIMER_RUNTIME.activeStartedAtMs) || 0;

  if (!activeId || startedAt <= 0) {
    return waktuMap;
  }

  const now = Date.now();
  const elapsedMs = Math.max(0, now - startedAt);
  ITEM_TIMER_RUNTIME.activeStartedAtMs = now;

  if (elapsedMs > 0) {
    const prevResidual = Number(ITEM_TIMER_RUNTIME.residualMsByQuestion[activeId]) || 0;
    const totalMs = prevResidual + elapsedMs;
    const wholeSeconds = Math.floor(totalMs / 1000);
    ITEM_TIMER_RUNTIME.residualMsByQuestion[activeId] = totalMs % 1000;

    if (wholeSeconds > 0) {
      waktuMap[activeId] = (Number(waktuMap[activeId]) || 0) + wholeSeconds;
      writePersistedSyncQueue();
    }
  }

  return waktuMap;
}

export function activateItemTimerForQuestion(idSoal) {
  if (APP_STATE.isSimulation || APP_STATE.role !== 'student' || SYNC_QUEUE_RUNTIME.pendingSubmit) return;

  const cleanId = String(idSoal || '').trim();
  if (!cleanId) return;

  ensureWaktuPerSoalState();

  // Jika soal yang sama dirender ulang (misal saat klik opsi jawaban/ragu-ragu), lanjutkan timer tanpa reset
  if (ITEM_TIMER_RUNTIME.activeIdSoal === cleanId && ITEM_TIMER_RUNTIME.activeStartedAtMs > 0) {
    return;
  }

  flushActiveItemTimer();
  ITEM_TIMER_RUNTIME.activeIdSoal = cleanId;
  ITEM_TIMER_RUNTIME.activeStartedAtMs = Date.now();
  APP_STATE.activeQuestionId = null;
  APP_STATE.activeQuestionEnteredAt = 0;
}

window.flushActiveItemTimer = flushActiveItemTimer;

function getSyncQueueStorageKey(idSesi) {
  const cleanId = String(idSesi || APP_STATE.idSesi || '').trim();
  return cleanId ? `${SYNC_QUEUE_STORAGE_PREFIX}${cleanId}` : '';
}

function readPersistedSyncQueue(idSesi) {
  const key = getSyncQueueStorageKey(idSesi);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch (e) {
    return null;
  }
}

function writePersistedSyncQueue() {
  if (APP_STATE.isSimulation) return;
  const key = getSyncQueueStorageKey(APP_STATE.idSesi);
  if (!key) return;
  try {
    ensureAnswerSyncMeta();
    const payload = {
      idSesi: APP_STATE.idSesi,
      idUjian: APP_STATE.examInfo ? APP_STATE.examInfo.idUjian : '',
      rev: SYNC_QUEUE_RUNTIME.rev,
      syncedRev: SYNC_QUEUE_RUNTIME.syncedRev,
      answers: Object.assign({}, APP_STATE.answers || {}),
      answerUpdatedAt: Object.assign({}, SYNC_QUEUE_RUNTIME.answerUpdatedAt),
      clearedAnswers: Object.assign({}, SYNC_QUEUE_RUNTIME.clearedAnswers),
      doubtful: Array.isArray(APP_STATE.doubtful) ? APP_STATE.doubtful.slice() : [],
      waktuPerSoal: Object.assign({}, ensureWaktuPerSoalState()),
      pendingSubmit: Boolean(SYNC_QUEUE_RUNTIME.pendingSubmit),
      isAutoSubmit: Boolean(SYNC_QUEUE_RUNTIME.isAutoSubmit),
      updatedAt: Date.now()
    };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch (e) {}
}

export function clearPersistedSyncQueue(idSesi) {
  if (SYNC_QUEUE_RUNTIME.debounceTimerId) {
    clearTimeout(SYNC_QUEUE_RUNTIME.debounceTimerId);
    SYNC_QUEUE_RUNTIME.debounceTimerId = null;
  }
  if (SYNC_QUEUE_RUNTIME.retryTimerId) {
    clearTimeout(SYNC_QUEUE_RUNTIME.retryTimerId);
    SYNC_QUEUE_RUNTIME.retryTimerId = null;
  }
  SYNC_QUEUE_RUNTIME.rev = 0;
  SYNC_QUEUE_RUNTIME.syncedRev = 0;
  SYNC_QUEUE_RUNTIME.retryAttempt = 0;
  SYNC_QUEUE_RUNTIME.isFlushing = false;
  SYNC_QUEUE_RUNTIME.pendingSubmit = false;
  SYNC_QUEUE_RUNTIME.isAutoSubmit = false;
  SYNC_QUEUE_RUNTIME.answerUpdatedAt = {};
  SYNC_QUEUE_RUNTIME.clearedAnswers = {};
  SYNC_QUEUE_RUNTIME.lastExtraMinutes = null;
  ITEM_TIMER_RUNTIME.activeIdSoal = null;
  ITEM_TIMER_RUNTIME.activeStartedAtMs = 0;
  ITEM_TIMER_RUNTIME.residualMsByQuestion = {};
  APP_STATE.waktuPerSoal = {};
  APP_STATE.activeQuestionId = null;
  APP_STATE.activeQuestionEnteredAt = 0;
  
  const key = getSyncQueueStorageKey(idSesi);
  if (key) {
    try {
      localStorage.removeItem(key);
    } catch (e) {}
  }
  hideOfflineQueueBanner();
}

export function hasPendingQueueItems() {
  if (APP_STATE.isSimulation || APP_STATE.role !== 'student') return false;
  return SYNC_QUEUE_RUNTIME.pendingSubmit || SYNC_QUEUE_RUNTIME.rev > SYNC_QUEUE_RUNTIME.syncedRev;
}

function hydrateExamStateFromLocalQueue() {
  if (APP_STATE.isSimulation) return;
  const saved = readPersistedSyncQueue(APP_STATE.idSesi);
  if (!saved) {
    SYNC_QUEUE_RUNTIME.rev = 0;
    SYNC_QUEUE_RUNTIME.syncedRev = 0;
    SYNC_QUEUE_RUNTIME.pendingSubmit = false;
    SYNC_QUEUE_RUNTIME.isAutoSubmit = false;
    SYNC_QUEUE_RUNTIME.answerUpdatedAt = {};
    SYNC_QUEUE_RUNTIME.clearedAnswers = {};
    SYNC_QUEUE_RUNTIME.lastExtraMinutes = null;
    return;
  }

  const savedRev = Number(saved.rev) || 0;
  const savedSyncedRev = Number(saved.syncedRev) || 0;
  const savedUpdatedAt =
    saved.answerUpdatedAt && typeof saved.answerUpdatedAt === 'object' && !Array.isArray(saved.answerUpdatedAt)
      ? Object.assign({}, saved.answerUpdatedAt)
      : {};
  const savedCleared =
    saved.clearedAnswers && typeof saved.clearedAnswers === 'object' && !Array.isArray(saved.clearedAnswers)
      ? Object.assign({}, saved.clearedAnswers)
      : {};

  if (savedRev > savedSyncedRev || saved.pendingSubmit) {
    if (saved.answers && typeof saved.answers === 'object' && !Array.isArray(saved.answers)) {
      APP_STATE.answers = Object.assign({}, APP_STATE.answers || {}, saved.answers);
    }
    // Terapkan tombstone agar jawaban yang dikosongkan offline tidak hidup kembali dari server
    Object.keys(savedCleared).forEach(idSoal => {
      const clearedAt = Number(savedCleared[idSoal]) || 0;
      const ansUpdatedAt = Number(savedUpdatedAt[idSoal]) || 0;
      const localAns = saved.answers && !Array.isArray(saved.answers) ? saved.answers[idSoal] : undefined;
      const hasLocalNonEmpty = localAns !== undefined && localAns !== null && String(localAns).trim() !== '';
      if (!hasLocalNonEmpty || clearedAt >= ansUpdatedAt) {
        delete APP_STATE.answers[idSoal];
      }
    });
    if (Array.isArray(saved.doubtful)) {
      APP_STATE.doubtful = saved.doubtful.slice();
    }
    if (saved.waktuPerSoal && typeof saved.waktuPerSoal === 'object' && !Array.isArray(saved.waktuPerSoal)) {
      const targetMap = ensureWaktuPerSoalState();
      Object.keys(saved.waktuPerSoal).forEach(k => {
        const localSec = Math.max(0, Math.round(Number(saved.waktuPerSoal[k]) || 0));
        const currentSec = Math.max(0, Math.round(Number(targetMap[k]) || 0));
        targetMap[k] = Math.max(currentSec, localSec);
      });
    }
    SYNC_QUEUE_RUNTIME.answerUpdatedAt = savedUpdatedAt;
    SYNC_QUEUE_RUNTIME.clearedAnswers = savedCleared;
  } else {
    SYNC_QUEUE_RUNTIME.answerUpdatedAt = savedUpdatedAt;
    SYNC_QUEUE_RUNTIME.clearedAnswers = {};
  }

  SYNC_QUEUE_RUNTIME.rev = savedRev;
  SYNC_QUEUE_RUNTIME.syncedRev = savedSyncedRev;
  SYNC_QUEUE_RUNTIME.pendingSubmit = Boolean(saved.pendingSubmit);
  SYNC_QUEUE_RUNTIME.isAutoSubmit = Boolean(saved.isAutoSubmit);
}

function renderQueueStatusIndicator(mode, pendingDelta) {
  const count = Math.max(0, Number(pendingDelta) || 0);
  if (mode === 'offline' || mode === 'retrying') {
    updateExamSyncStatus('offline');
  } else if (mode === 'syncing') {
    updateExamSyncStatus('syncing');
  } else {
    updateExamSyncStatus('synced');
  }

  const statusTextEl = document.getElementById('exam-sync-status-text') || document.getElementById('sync-status-text');
  if (statusTextEl) {
    if (mode === 'offline' || mode === 'retrying') {
      statusTextEl.textContent = count > 0
        ? `Antrean Offline (${count} perubahan menunggu koneksi)`
        : 'Koneksi Terputus (Mode Offline)';
    } else if (mode === 'syncing') {
      statusTextEl.textContent = count > 0
        ? `Mengirim ${count} jawaban tertunda...`
        : 'Menyinkronkan...';
    } else {
      statusTextEl.textContent = 'Tersimpan di Server';
    }
  }

  if (mode === 'offline' || mode === 'retrying') {
    showOfflineQueueBanner(count, SYNC_QUEUE_RUNTIME.pendingSubmit);
  } else if (mode === 'synced' && !SYNC_QUEUE_RUNTIME.pendingSubmit) {
    hideOfflineQueueBanner();
  }
}

function showOfflineQueueBanner(pendingCount, isSubmittingMode) {
  const examView = document.getElementById('view-exam');
  if (!examView || examView.classList.contains('hidden')) return;

  let banner = document.getElementById('exam-offline-queue-banner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'exam-offline-queue-banner';
    banner.className = 'bg-[#fff8eb] border-b border-[#f5c26b] text-[#793400] px-4 py-2 text-[13px] flex flex-wrap items-center justify-between gap-2';
    const headerEl = examView.querySelector('header');
    if (headerEl && headerEl.parentNode) {
      headerEl.parentNode.insertBefore(banner, headerEl.nextSibling);
    } else {
      examView.prepend(banner);
    }
  }

  const detailMsg = isSubmittingMode
    ? 'Koneksi terputus saat mengumpulkan ujian. Jawaban akhir Anda sudah dikunci di perangkat dan akan otomatis terkirim begitu internet kembali (jangan tutup halaman ini).'
    : `Koneksi internet terputus. ${pendingCount > 0 ? `${pendingCount} perubahan jawaban terakhir ` : 'Progres Anda '}disimpan aman di antrean lokal dan akan otomatis dikirim saat koneksi pulih.`;

  banner.innerHTML = `
    <div class="flex items-center gap-2 font-medium">
      <span class="w-2.5 h-2.5 rounded-full bg-[#dd5b00] animate-ping shrink-0"></span>
      <span>${escapeHtml(detailMsg)}</span>
    </div>
    <button type="button" onclick="flushExamSyncQueue(true)"
      class="px-2.5 py-1 rounded-[6px] bg-white border border-[#e6b45c] text-[#793400] font-semibold text-[12px] hover:bg-[#fdf2dc] transition-colors shrink-0">
      Coba Kirim Sekarang
    </button>
  `;
  banner.classList.remove('hidden');
}

function hideOfflineQueueBanner() {
  const banner = document.getElementById('exam-offline-queue-banner');
  if (banner) {
    banner.classList.add('hidden');
  }
}

function scheduleQueueRetry() {
  if (APP_STATE.role !== 'student' || !APP_STATE.token || !APP_STATE.idSesi) return;
  if (SYNC_QUEUE_RUNTIME.retryTimerId) {
    clearTimeout(SYNC_QUEUE_RUNTIME.retryTimerId);
  }
  const stepIdx = Math.min(SYNC_QUEUE_RUNTIME.retryAttempt, RETRY_BACKOFF_STEPS_MS.length - 1);
  const delayMs = SYNC_QUEUE_RUNTIME.pendingSubmit ? 3000 : RETRY_BACKOFF_STEPS_MS[stepIdx];
  SYNC_QUEUE_RUNTIME.retryAttempt += 1;

  SYNC_QUEUE_RUNTIME.retryTimerId = setTimeout(() => {
    SYNC_QUEUE_RUNTIME.retryTimerId = null;
    if (APP_STATE.role !== 'student' || !APP_STATE.token || !APP_STATE.idSesi) return;
    flushExamSyncQueue(true);
  }, delayMs);
}

export function enqueueExamStateChange() {
  if (APP_STATE.isSimulation || APP_STATE.role !== 'student' || !APP_STATE.idSesi) return;

  SYNC_QUEUE_RUNTIME.rev += 1;
  saveProgressToLocal();
  if (typeof saveLocalExamBackup === 'function') {
    saveLocalExamBackup();
  }
  writePersistedSyncQueue();

  const pendingDelta = SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    renderQueueStatusIndicator('offline', pendingDelta);
    scheduleQueueRetry();
    return;
  }

  if (SYNC_QUEUE_RUNTIME.debounceTimerId) {
    clearTimeout(SYNC_QUEUE_RUNTIME.debounceTimerId);
  }
  SYNC_QUEUE_RUNTIME.debounceTimerId = setTimeout(() => {
    SYNC_QUEUE_RUNTIME.debounceTimerId = null;
    flushExamSyncQueue(false);
  }, DEBOUNCE_SYNC_DELAY_MS);
}

export function handleExamNetworkOffline() {
  if (APP_STATE.isSimulation || APP_STATE.role !== 'student' || !APP_STATE.idSesi) return;
  saveProgressToLocal();
  if (typeof saveLocalExamBackup === 'function') {
    saveLocalExamBackup();
  }
  writePersistedSyncQueue();
  const pendingDelta = SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev;
  renderQueueStatusIndicator('offline', pendingDelta);
  scheduleQueueRetry();
}

export async function flushExamSyncQueue(forceHeartbeat = false) {
  if (APP_STATE.isSimulation || APP_STATE.role !== 'student' || !APP_STATE.token || !APP_STATE.idSesi) {
    return;
  }

  // Jika ada pengumpulan ujian yang tertunda akibat putus koneksi, prioritaskan pengiriman submit
  if (SYNC_QUEUE_RUNTIME.pendingSubmit) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      renderQueueStatusIndicator('offline', SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev);
      scheduleQueueRetry();
      return;
    }
    await executeExamSubmission(SYNC_QUEUE_RUNTIME.isAutoSubmit, true);
    return;
  }

  if (APP_STATE.isSubmitting) return;

  const hasDirtyChanges = SYNC_QUEUE_RUNTIME.rev > SYNC_QUEUE_RUNTIME.syncedRev;
  if (!hasDirtyChanges && !forceHeartbeat) return;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    renderQueueStatusIndicator('offline', SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev);
    scheduleQueueRetry();
    return;
  }

  if (SYNC_QUEUE_RUNTIME.isFlushing) return;
  SYNC_QUEUE_RUNTIME.isFlushing = true;

  const reqToken = APP_STATE.token;
  const reqSessionId = APP_STATE.idSesi;
  const isStillActiveSession = () =>
    APP_STATE.role === 'student' &&
    !APP_STATE.isSimulation &&
    Boolean(reqToken) &&
    APP_STATE.token === reqToken &&
    APP_STATE.idSesi === reqSessionId;

  const targetRev = SYNC_QUEUE_RUNTIME.rev;
  const pendingDelta = targetRev - SYNC_QUEUE_RUNTIME.syncedRev;
  renderQueueStatusIndicator('syncing', pendingDelta);
  let hitWaitingStart = false;

  try {
    const currentItemTimes = flushActiveItemTimer();
    ensureAnswerSyncMeta();
    const sentClearedSnapshot = Object.assign({}, SYNC_QUEUE_RUNTIME.clearedAnswers);
    const syncAnswersPayload = buildSyncAnswersPayload();
    const res = await runServer(
      'syncStudentProgress',
      reqToken,
      syncAnswersPayload,
      APP_STATE.doubtful || [],
      currentItemTimes
    );

    if (!isStillActiveSession()) return;

    if (!res) {
      throw new Error('Tidak ada respons dari server.');
    }

    if (res.sessionReset || res.sessionKicked) {
      const terminatedId = APP_STATE.idSesi;
      clearPersistedSyncQueue(terminatedId);
      clearLocalExamStorage(terminatedId);
      clearLocalExamBackup(terminatedId);
      forceLogoutKickedSession(res.message);
      return;
    }

    if (res.examClosed || res.forceFinished || (res.timeExpired && res.resultSummary)) {
      if (APP_STATE.timerIntervalId) {
        clearInterval(APP_STATE.timerIntervalId);
        APP_STATE.timerIntervalId = null;
      }
      if (APP_STATE.syncIntervalId) {
        clearInterval(APP_STATE.syncIntervalId);
        APP_STATE.syncIntervalId = null;
      }
      const finishedId = APP_STATE.idSesi;
      clearPersistedSyncQueue(finishedId);
      clearLocalExamStorage(finishedId);
      clearLocalExamBackup(finishedId);
      hideLoader();
      APP_STATE.isSubmitting = false;

      if (!res.resultSummary) {
        // Panggil SEBELUM role/token/idSesi dikosongkan agar guard forceLogoutKickedSession tidak membatalkan redirect
        forceLogoutKickedSession(res.message || 'Ujian telah ditutup atau diakhiri oleh pengawas.');
        return;
      }

      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      updateExamSyncStatus('done');
      APP_STATE.isExamStarted = false;
      APP_STATE.fullscreenResumeRequired = false;
      exitExamFullscreenSafe();
      if (res.message) showToast(res.message, 'warning');
      renderStudentResultView(res.resultSummary);
      return;
    }

    if (res.timeExpired && !APP_STATE.isSubmitting) {
      executeExamSubmission(true);
      return;
    }

    if (res.waitingStart) {
      hitWaitingStart = true;
      return;
    }

    if (!res.success) {
      throw new Error(res.message || 'Sinkronisasi gagal.');
    }

    if (typeof res.sisaDetik === 'number' && res.sisaDetik > 0) {
      const prevDeadlineMs = Number(APP_STATE.serverDeadlineMs) || 0;
      const newDeadlineMs = Date.now() + res.sisaDetik * 1000;
      const addedSec = prevDeadlineMs > 0 ? Math.round((newDeadlineMs - prevDeadlineMs) / 1000) : 0;

      APP_STATE.serverDeadlineMs = newDeadlineMs;
      if (typeof res.durasiMenit === 'number' && APP_STATE.examInfo) {
        APP_STATE.examInfo.durasiMenit = res.durasiMenit;
      }

      const serverExtra = typeof res.extraMinutes === 'number' ? res.extraMinutes : null;
      if (serverExtra !== null) {
        const prevExtra = SYNC_QUEUE_RUNTIME.lastExtraMinutes;
        if (prevExtra !== null && serverExtra > prevExtra) {
          showToast(`Pengawas menambahkan waktu ekstra (+${serverExtra - prevExtra} menit) pada sesi ujian Anda.`, 'info');
        } else if (prevExtra === null && serverExtra > 0 && addedSec >= 30) {
          showToast(`Pengawas menambahkan waktu ekstra (+${serverExtra} menit) pada sesi ujian Anda.`, 'info');
        }
        SYNC_QUEUE_RUNTIME.lastExtraMinutes = serverExtra;
      } else if (addedSec >= 30) {
        const addedMin = Math.max(1, Math.round(addedSec / 60));
        showToast(`Pengawas menambahkan waktu ekstra (+${addedMin} menit) pada sesi ujian Anda.`, 'info');
      }
    }

    SYNC_QUEUE_RUNTIME.syncedRev = Math.max(SYNC_QUEUE_RUNTIME.syncedRev, targetRev);
    Object.keys(sentClearedSnapshot).forEach(idSoal => {
      if (SYNC_QUEUE_RUNTIME.clearedAnswers[idSoal] === sentClearedSnapshot[idSoal]) {
        delete SYNC_QUEUE_RUNTIME.clearedAnswers[idSoal];
      }
    });
    SYNC_QUEUE_RUNTIME.retryAttempt = 0;
    writePersistedSyncQueue();

    const remainingDelta = SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev;
    if (remainingDelta === 0) {
      renderQueueStatusIndicator('synced', 0);
    }
  } catch (err) {
    if (err?.isSessionExpired || !isStillActiveSession()) return;
    const remainingDelta = SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev;
    renderQueueStatusIndicator('retrying', remainingDelta);
    scheduleQueueRetry();
  } finally {
    if (isStillActiveSession() || !APP_STATE.token) {
      SYNC_QUEUE_RUNTIME.isFlushing = false;
    }
    if (isStillActiveSession() && !hitWaitingStart && SYNC_QUEUE_RUNTIME.rev > SYNC_QUEUE_RUNTIME.syncedRev && navigator.onLine !== false) {
      if (SYNC_QUEUE_RUNTIME.debounceTimerId) clearTimeout(SYNC_QUEUE_RUNTIME.debounceTimerId);
      SYNC_QUEUE_RUNTIME.debounceTimerId = setTimeout(() => {
        SYNC_QUEUE_RUNTIME.debounceTimerId = null;
        flushExamSyncQueue(false);
      }, 600);
    }
  }
}

window.flushExamSyncQueue = flushExamSyncQueue;

// =========================================================================
// SESI UJIAN MAHASISWA: RENDER TIGA PANEL, TIMER, & NAVIGASI
// =========================================================================
export function startStudentExamSession() {
  switchView('view-exam');

  if (APP_STATE.isSimulation) {
    APP_STATE.isExamStarted = true;
    APP_STATE.fullscreenResumeRequired = false;
  }

  // Pulihkan antrean jawaban lokal yang tertunda jika sebelumnya terputus/refresh
  hydrateExamStateFromLocalQueue();

  document.getElementById('exam-header-code').textContent = APP_STATE.examInfo.kodeUjian || 'MK-01';
  document.getElementById('exam-header-title').textContent = APP_STATE.examInfo.jenisUjian;
  document.getElementById('exam-header-univ').textContent = APP_STATE.examInfo.namaUniversitas;
  document.getElementById('exam-header-mapel').textContent = APP_STATE.examInfo.namaMapel;
  document.getElementById('exam-header-student').textContent = APP_STATE.student.nama;
  document.getElementById('exam-header-class').textContent = APP_STATE.student.kelas;
  APP_STATE.violationCount = Math.max(
  Number(APP_STATE.violationCount) || 0,
  Number(APP_STATE.examInfo?.pelanggaranTab) || 0
  );
  document.getElementById('exam-violation-count').textContent = APP_STATE.violationCount;


  initExamFontControls();
  syncFullscreenRequirementUi();
  renderCurrentQuestion();
  renderNavigationGrid();
  startExamCountdownTimer();

  if (APP_STATE.syncIntervalId) clearInterval(APP_STATE.syncIntervalId);
  APP_STATE.syncIntervalId = setInterval(() => {
    flushExamSyncQueue(true);
  }, HEARTBEAT_INTERVAL_MS);

  // Jika ada antrean lokal yang belum terkirim atau submit tertunda, segera kirim
  if (!APP_STATE.isSimulation) {
    if (SYNC_QUEUE_RUNTIME.pendingSubmit) {
      executeExamSubmission(SYNC_QUEUE_RUNTIME.isAutoSubmit, true);
    } else if (SYNC_QUEUE_RUNTIME.rev > SYNC_QUEUE_RUNTIME.syncedRev) {
      flushExamSyncQueue(false);
    } else {
      renderQueueStatusIndicator('synced', 0);
    }
  }
}

const EXAM_FONT_STORAGE_KEY = 'cbt_exam_font_scale';
const EXAM_FONT_SIZES_PX = [13, 15, 17, 19]; // 0: Kecil, 1: Normal (default), 2: Besar, 3: Ekstra Besar

function getStoredFontScaleIndex() {
  try {
    const raw = localStorage.getItem(EXAM_FONT_STORAGE_KEY);
    const parsed = Number(raw);
    if (raw !== null && !Number.isNaN(parsed) && parsed >= 0 && parsed < EXAM_FONT_SIZES_PX.length) {
      return parsed;
    }
  } catch (e) {}
  return 1;
}

export function applyExamFontScale(levelIdx) {
  const safeIdx = Math.max(0, Math.min(EXAM_FONT_SIZES_PX.length - 1, Number(levelIdx)));
  const px = EXAM_FONT_SIZES_PX[safeIdx];

  try {
    localStorage.setItem(EXAM_FONT_STORAGE_KEY, String(safeIdx));
  } catch (e) {}

  document.documentElement.style.setProperty('--cbt-exam-text-size', `${px}px`);

  const stimBody = document.getElementById('stimulus-body');
  const qText = document.getElementById('question-text-display');
  if (stimBody) stimBody.style.fontSize = `${px}px`;
  if (qText) qText.style.fontSize = `${px}px`;

  const btnDec = document.getElementById('btn-font-decrease');
  const btnReset = document.getElementById('btn-font-reset');
  const btnInc = document.getElementById('btn-font-increase');
  if (btnDec) btnDec.disabled = safeIdx === 0;
  if (btnInc) btnInc.disabled = safeIdx === EXAM_FONT_SIZES_PX.length - 1;
  if (btnReset) {
    btnReset.className = safeIdx === 1
      ? 'min-h-[32px] px-2 text-[12px] font-semibold text-[#0075de] bg-[#0075de]/[0.08] rounded-[6px] transition-colors'
      : 'min-h-[32px] px-2 text-[12px] font-medium text-[#31302e] hover:bg-[#f6f5f4] rounded-[6px] transition-colors';
  }
}

export function adjustExamFontSize(mode) {
  const current = getStoredFontScaleIndex();
  if (mode === 'decrease') {
    applyExamFontScale(current - 1);
  } else if (mode === 'increase') {
    applyExamFontScale(current + 1);
  } else {
    applyExamFontScale(1);
  }
}

function initExamFontControls() {
  const currentIdx = getStoredFontScaleIndex();

  if (!document.getElementById('exam-font-controls')) {
    const weightEl = document.getElementById('question-weight-display');
    const headerRow = weightEl ? weightEl.closest('div.flex') : null;
    if (headerRow) {
      const controlWrap = document.createElement('div');
      controlWrap.id = 'exam-font-controls';
      controlWrap.className = 'inline-flex items-center gap-0.5 bg-white border border-[#e6e6e6] rounded-[8px] p-0.5 ml-auto';
      controlWrap.setAttribute('aria-label', 'Pengatur ukuran huruf soal');
      controlWrap.innerHTML = `
        <button type="button" id="btn-font-decrease" onclick="adjustExamFontSize('decrease')" title="Perkecil ukuran teks"
          class="min-h-[32px] px-2 text-[12px] font-semibold text-[#31302e] hover:bg-[#f6f5f4] disabled:opacity-40 rounded-[6px] transition-colors">A-</button>
        <button type="button" id="btn-font-reset" onclick="adjustExamFontSize('reset')" title="Ukuran teks normal"
          class="min-h-[32px] px-2 text-[12px] font-semibold text-[#0075de] bg-[#0075de]/[0.08] rounded-[6px] transition-colors">A</button>
        <button type="button" id="btn-font-increase" onclick="adjustExamFontSize('increase')" title="Perbesar ukuran teks"
          class="min-h-[32px] px-2 text-[12px] font-semibold text-[#31302e] hover:bg-[#f6f5f4] disabled:opacity-40 rounded-[6px] transition-colors">A+</button>
      `;
      headerRow.appendChild(controlWrap);
    }
  }

  applyExamFontScale(currentIdx);
}

window.adjustExamFontSize = adjustExamFontSize;

export function isFullscreenRequired() {
  const flag = APP_STATE.examInfo && APP_STATE.examInfo.wajibFullscreen;
  return flag === true || String(flag || '').toUpperCase() === 'YA' || String(flag || '').toUpperCase() === 'TRUE';
}

export function getFullscreenElement() {
  if (typeof document === 'undefined') return null;
  return document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement || null;
}

export function isFullscreenApiSupported() {
  if (typeof document === 'undefined') return false;
  const el = document.documentElement;
  if (!el) return false;

  const stdSupported = Boolean(el.requestFullscreen) && document.fullscreenEnabled !== false;
  const webkitSupported = Boolean(el.webkitRequestFullscreen) && document.webkitFullscreenEnabled !== false;
  const msSupported = Boolean(el.msRequestFullscreen) && document.msFullscreenEnabled !== false;

  return stdSupported || webkitSupported || msSupported;
}

export function beginFullscreenReenterGuard(durationMs = 1500) {
  APP_STATE.isReenteringFullscreen = true;
  if (APP_STATE.fullscreenReenterTimerId) {
    clearTimeout(APP_STATE.fullscreenReenterTimerId);
  }
  APP_STATE.fullscreenReenterTimerId = setTimeout(() => {
    APP_STATE.isReenteringFullscreen = false;
    APP_STATE.fullscreenReenterTimerId = null;
  }, durationMs);
}

export function requestExamFullscreen() {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (getFullscreenElement()) {
    syncFullscreenRequirementUi();
    return Promise.resolve(true);
  }
  if (!isFullscreenApiSupported()) {
    syncFullscreenRequirementUi();
    return Promise.resolve(false);
  }

  // Dipanggil sinkron dalam user gesture click agar transient user activation tidak kedaluwarsa
  beginFullscreenReenterGuard(1500);
  const el = document.documentElement;
  try {
    const reqFn = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
    const maybePromise = reqFn.call(el);
    if (maybePromise && typeof maybePromise.then === 'function') {
      return maybePromise
        .then(() => {
          syncFullscreenRequirementUi();
          return true;
        })
        .catch(() => {
          showToast('Browser menolak mode layar penuh otomatis. Klik tombol Layar Penuh atau tekan F11.', 'warning');
          syncFullscreenRequirementUi();
          return false;
        });
    }
    syncFullscreenRequirementUi();
    return Promise.resolve(true);
  } catch (e) {
    showToast('Browser menolak mode layar penuh otomatis. Klik tombol Layar Penuh atau tekan F11.', 'warning');
    syncFullscreenRequirementUi();
    return Promise.resolve(false);
  }
}

export function exitExamFullscreenSafe() {
  if (typeof document === 'undefined' || !getFullscreenElement()) return;
  beginFullscreenReenterGuard(1000);
  try {
    const exitFn = document.exitFullscreen || document.webkitExitFullscreen || document.msExitFullscreen;
    if (exitFn) {
      const maybePromise = exitFn.call(document);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    }
  } catch (e) {}
}

window.requestExamFullscreen = requestExamFullscreen;

export function syncFullscreenRequirementUi() {
  const examView = document.getElementById('view-exam');
  let bar = document.getElementById('exam-fullscreen-bar');

  if (
    !examView ||
    examView.classList.contains('hidden') ||
    !isFullscreenRequired() ||
    !isFullscreenApiSupported() ||
    APP_STATE.isSimulation ||
    !APP_STATE.isExamStarted ||
    APP_STATE.fullscreenResumeRequired
  ) {
    if (bar) bar.classList.add('hidden');
    return;
  }

  if (getFullscreenElement()) {
    if (bar) bar.classList.add('hidden');
    return;
  }

  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'exam-fullscreen-bar';
    bar.className = 'bg-[#eef5ff] border-b border-[#b9d6ff] text-[#0b3d75] px-4 py-2 text-[13px] flex flex-wrap items-center justify-between gap-2';
    const headerEl = examView.querySelector('header');
    if (headerEl && headerEl.parentNode) {
      headerEl.parentNode.insertBefore(bar, headerEl.nextSibling);
    } else {
      examView.prepend(bar);
    }
  }

  bar.innerHTML = `
    <span class="font-medium">Ujian ini mewajibkan mode layar penuh (Fullscreen).</span>
    <button type="button" onclick="requestExamFullscreen()"
      class="px-3 py-1 rounded-[6px] bg-[#0075de] text-white font-semibold text-[12px] hover:bg-[#005bb5] transition-colors">
      Masuk Layar Penuh
    </button>
  `;
  bar.classList.remove('hidden');
}

const handleFullscreenChangeEvent = () => {
  syncFullscreenRequirementUi();
  if (
    APP_STATE.role === 'student' &&
    !APP_STATE.isSimulation &&
    APP_STATE.isExamStarted &&
    !APP_STATE.isSubmitting &&
    !APP_STATE.isReenteringFullscreen &&
    !APP_STATE.fullscreenResumeRequired &&
    !SYNC_QUEUE_RUNTIME.pendingSubmit &&
    isFullscreenRequired() &&
    isFullscreenApiSupported() &&
    !getFullscreenElement()
  ) {
    handleTabOrWindowViolation({
      jenis: 'Keluar Fullscreen',
      keterangan: 'Peserta keluar dari mode layar penuh saat ujian berlangsung'
    });
  }
};

if (typeof document !== 'undefined') {
  document.addEventListener('fullscreenchange', handleFullscreenChangeEvent);
  document.addEventListener('webkitfullscreenchange', handleFullscreenChangeEvent);
}

// =========================================================================
// PRE-START GATE (#modal-exam-start) & RESUME FULLSCREEN (#modal-fullscreen-resume)
// =========================================================================
let isStartingExamRequest = false;

export function openExamPreStartModal(info) {
  const modal = document.getElementById('modal-exam-start');
  if (!modal) {
    showToast('Elemen #modal-exam-start belum dipasang pada index.html.', 'error');
    return;
  }

  const data = info || APP_STATE.preStartInfo || {};
  const setText = (id, text) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  setText('prestart-exam-code', data.kodeUjian || '-');
  setText('prestart-exam-type', data.jenisUjian || 'Ujian');
  setText('prestart-exam-subject', data.namaMapel || '-');
  setText('prestart-student-name', data.nama || '-');
  setText('prestart-student-nim', data.nim ? data.nim : '-');
  setText('prestart-question-count', data.jumlahSoal > 0 ? `${data.jumlahSoal} soal` : 'Menyesuaikan paket');
  setText('prestart-duration', data.durasiMenit > 0 ? `${data.durasiMenit} menit` : '-');

  const maxViolationRow = document.getElementById('prestart-max-violation-row');
  const maxViolationEl = document.getElementById('prestart-max-violation');
  const maxPelanggaran = Number(data.maxPelanggaranTab) || 0;
  if (maxViolationRow && maxViolationEl) {
    if (maxPelanggaran > 0) {
      const aksiLabel = String(data.aksiPelanggaranTab || '').toUpperCase() === 'AUTO_SUBMIT'
        ? 'Kumpul Otomatis'
        : 'Peringatan';
      maxViolationEl.textContent = `${maxPelanggaran} kali (${aksiLabel})`;
      maxViolationRow.classList.remove('hidden');
    } else {
      maxViolationRow.classList.add('hidden');
    }
  }

  const fullscreenBlocked = isFullscreenRequired() && !isFullscreenApiSupported();

  const fsNote = document.getElementById('prestart-fullscreen-note');
  if (fsNote) {
    if (isFullscreenRequired()) {
      fsNote.classList.remove('hidden');
      fsNote.textContent = fullscreenBlocked
        ? 'Akses diblokir: Ujian ini mewajibkan mode layar penuh (Fullscreen), tetapi perangkat/browser ini tidak mendukungnya (misalnya Safari atau browser di iPhone). Silakan gunakan Google Chrome, Microsoft Edge, atau Firefox di laptop/PC maupun HP Android.'
        : 'Saat Anda mengklik Mulai Sekarang, ujian otomatis masuk mode layar penuh dan waktu mulai berjalan.';
    } else {
      fsNote.classList.add('hidden');
    }
  }

  const btn = document.getElementById('btn-prestart-confirm');
  if (btn) {
    btn.disabled = fullscreenBlocked;
    btn.textContent = fullscreenBlocked ? 'Perangkat Tidak Didukung' : 'Mulai Sekarang';
  }

  modal.classList.remove('hidden');
  if (btn && !btn.disabled) btn.focus();
}

export function closeExamPreStartModal() {
  const modal = document.getElementById('modal-exam-start');
  if (modal) modal.classList.add('hidden');
}

export async function confirmStartStudentExam() {
  if (isStartingExamRequest || APP_STATE.isExamStarted) return;
  if (!APP_STATE.token) {
    showToast('Sesi login tidak ditemukan. Silakan login ulang.', 'error');
    return;
  }

  const clientMeta = {
    fullscreenSupported: isFullscreenApiSupported()
  };

  if (isFullscreenRequired() && !clientMeta.fullscreenSupported) {
    const blockMsg =
      'Ujian ini mewajibkan mode layar penuh (Fullscreen). Perangkat atau browser ini tidak mendukung layar penuh sehingga ujian tidak dapat dimulai. Gunakan Google Chrome, Microsoft Edge, atau Firefox di laptop/PC maupun HP Android.';
    closeExamPreStartModal();
    forceLogoutKickedSession(blockMsg);
    return;
  }

  // 1. Panggil requestFullscreen() secara sinkron pada baris gesture klik pertama
  const needFs = isFullscreenRequired() && clientMeta.fullscreenSupported;
  const fsPromise = needFs ? requestExamFullscreen() : Promise.resolve(true);

  isStartingExamRequest = true;
  const btn = document.getElementById('btn-prestart-confirm');
  const prevText = btn ? btn.textContent : 'Mulai Sekarang';
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Memulai ujian...';
  }

  const reqToken = APP_STATE.token;
  const reqSessionId = APP_STATE.idSesi;
  showLoader('Menyiapkan lembar soal dan memulai waktu ujian...');
  try {
    const startRes = await runServer('startStudentExam', reqToken, clientMeta);
    if (APP_STATE.role !== 'student' || APP_STATE.token !== reqToken || APP_STATE.idSesi !== reqSessionId) {
      hideLoader();
      return;
    }

    if (!startRes || !startRes.success) {
      hideLoader();
      const msg = (startRes && startRes.message) || 'Gagal memulai sesi ujian.';
      if (startRes && (startRes.sessionReset || startRes.sessionKicked || startRes.fullscreenBlocked)) {
        closeExamPreStartModal();
        forceLogoutKickedSession(msg);
        return;
      }
      showToast(msg, 'error');
      if (needFs) exitExamFullscreenSafe();
      return;
    }

    let questionPayload = startRes;
    if (!startRes.timeExpired && !Array.isArray(startRes.questions)) {
      const qRes = await runServer('getQuestionsForStudent', reqToken, clientMeta);
      if (APP_STATE.role !== 'student' || APP_STATE.token !== reqToken || APP_STATE.idSesi !== reqSessionId) {
        hideLoader();
        return;
      }
      if (!qRes || !qRes.success) {
        hideLoader();
        const qMsg = (qRes && qRes.message) || 'Gagal memuat soal ujian setelah sesi dimulai.';
        if (qRes && (qRes.sessionReset || qRes.sessionKicked || qRes.fullscreenBlocked)) {
          closeExamPreStartModal();
          forceLogoutKickedSession(qMsg);
          return;
        }
        showToast(qMsg, 'error');
        if (needFs) exitExamFullscreenSafe();
        return;
      }
      questionPayload = Object.assign({}, startRes, qRes, {
        examInfo: Object.assign({}, startRes.examInfo || {}, qRes.examInfo || {})
      });
    }
    hideLoader();

    if (questionPayload.timeExpired) {
      const finishedSessionId = APP_STATE.idSesi;
      closeExamPreStartModal();
      clearPersistedSyncQueue(finishedSessionId);
      clearLocalExamStorage(finishedSessionId);
      clearLocalExamBackup(finishedSessionId);
      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      APP_STATE.isExamStarted = false;
      APP_STATE.fullscreenResumeRequired = false;
      APP_STATE.preStartInfo = null;
      updateExamSyncStatus('done');
      if (needFs) exitExamFullscreenSafe();
      if (questionPayload.message) {
        showToast(questionPayload.message, 'warning');
      }
      renderStudentResultView(questionPayload.resultSummary);
      return;
    }

    if (questionPayload.examInfo && typeof questionPayload.examInfo === 'object') {
      APP_STATE.examInfo = Object.assign({}, APP_STATE.examInfo || {}, questionPayload.examInfo);
    }
    if (APP_STATE.examInfo) {
      APP_STATE.examInfo.statusSesi = 'BERLANGSUNG';
    }

    APP_STATE.questions = questionPayload.questions || [];
    if (APP_STATE.questions.length === 0) {
      if (needFs) exitExamFullscreenSafe();
      showToast('Belum ada soal tersedia pada mata kuliah ini. Hubungi pengawas.', 'error');
      return;
    }

    APP_STATE.currentIndex = 0;
    restoreExamProgress(questionPayload.savedProgress);
    APP_STATE.serverDeadlineMs = Date.now() + (Number(questionPayload.sisaDetik || 0) * 1000);
    APP_STATE.violationCount = Number(
      questionPayload.pelanggaranTab ??
      (APP_STATE.examInfo && APP_STATE.examInfo.pelanggaranTab) ??
      0
    ) || 0;
    APP_STATE.isExamStarted = true;
    APP_STATE.fullscreenResumeRequired = false;
    APP_STATE.preStartInfo = null;

    closeExamPreStartModal();
    startStudentExamSession();

    // Bila browser/WebView menolak requestFullscreen() otomatis, wajibkan klik lewat modal resume
  if (needFs) {
    const fsOk = await fsPromise;
    if (APP_STATE.role !== 'student' || APP_STATE.token !== reqToken || APP_STATE.idSesi !== reqSessionId) {
      return;
    }
    if (!fsOk || !getFullscreenElement()) {
      openFullscreenResumeModal();
    }
  }

    showToast(startRes.message || 'Ujian dimulai. Selamat mengerjakan!', 'success');
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    if (needFs) exitExamFullscreenSafe();
    showToast('Gagal memulai ujian: ' + (err.message || 'Kesalahan jaringan'), 'error');
  } finally {
    isStartingExamRequest = false;
    if (btn) {
      btn.disabled = false;
      btn.textContent = prevText || 'Mulai Sekarang';
    }
  }
}

export function openFullscreenResumeModal() {
  const modal = document.getElementById('modal-fullscreen-resume');
  if (!modal) {
    syncFullscreenRequirementUi();
    return;
  }
  APP_STATE.fullscreenResumeRequired = true;
  syncFullscreenRequirementUi();
  modal.classList.remove('hidden');
}

export function closeFullscreenResumeModal() {
  const modal = document.getElementById('modal-fullscreen-resume');
  if (modal) modal.classList.add('hidden');
  APP_STATE.fullscreenResumeRequired = false;
  syncFullscreenRequirementUi();
}

export function confirmResumeExamFullscreen() {
  if (isFullscreenRequired() && !isFullscreenApiSupported()) {
    closeFullscreenResumeModal();
    forceLogoutKickedSession(
      'Ujian ini mewajibkan mode layar penuh (Fullscreen). Perangkat atau browser ini tidak mendukung layar penuh.'
    );
    return;
  }
  if (isFullscreenRequired() && isFullscreenApiSupported() && !getFullscreenElement()) {
    requestExamFullscreen();
  }
  closeFullscreenResumeModal();
}

export function startExamCountdownTimer() {
  if (APP_STATE.timerIntervalId) clearInterval(APP_STATE.timerIntervalId);

  const updateTick = () => {
    if (!APP_STATE.isSimulation && (APP_STATE.role !== 'student' || !APP_STATE.token || !APP_STATE.idSesi)) {
      if (APP_STATE.timerIntervalId) {
        clearInterval(APP_STATE.timerIntervalId);
        APP_STATE.timerIntervalId = null;
      }
      return;
    }
    const remainingMs = APP_STATE.serverDeadlineMs - Date.now();
    if (remainingMs <= 0) {
      document.getElementById('exam-timer-display').textContent = '00:00:00';
      clearInterval(APP_STATE.timerIntervalId);
      APP_STATE.timerIntervalId = null;
      if (!APP_STATE.isSubmitting && !SYNC_QUEUE_RUNTIME.pendingSubmit) {
        showToast('Waktu ujian habis! Jawaban dikumpulkan otomatis...', 'warning');
        executeExamSubmission(true);
      }
      return;
    }

    const totalSec = Math.floor(remainingMs / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;

    const formatted =
      String(hrs).padStart(2, '0') + ':' +
      String(mins).padStart(2, '0') + ':' +
      String(secs).padStart(2, '0');

    document.getElementById('exam-timer-display').textContent = formatted;

    const timerBox = document.getElementById('exam-timer-box');
    if (totalSec <= 300) {
      timerBox.classList.add('animate-pulse', 'border-[#dd5b00]', 'text-[#793400]');
    } else {
      timerBox.classList.remove('animate-pulse', 'border-[#dd5b00]', 'text-[#793400]');
    }
  };

  updateTick();
  APP_STATE.timerIntervalId = setInterval(updateTick, 1000);
}

export function renderCurrentQuestion() {
  const q = APP_STATE.questions[APP_STATE.currentIndex];
  if (!q) return;

  activateItemTimerForQuestion(q.idSoal);

  const displayNo = APP_STATE.currentIndex + 1;
  const stimulusBody = document.getElementById('stimulus-body');
  const cleanStimText = String(q.teksStimulus || '').replace(/<[^>]*>/g, '').trim();
  const hasStimulusText = cleanStimText.length > 0 || (q.teksStimulus && q.teksStimulus.includes('<table'));
  const hasStimulusImg = q.gambarStimulusUrl && q.gambarStimulusUrl.trim().length > 0;
  const hasStimulusContent = Boolean(hasStimulusText || hasStimulusImg);
  
  const stimDot = document.getElementById('stimulus-status-dot');
  if (stimDot) {
    stimDot.className = hasStimulusContent
      ? 'w-2.5 h-2.5 rounded-full bg-[#1aae39] transition-colors'
      : 'w-2.5 h-2.5 rounded-full bg-[#dd5b00] transition-colors';
    stimDot.title = hasStimulusContent ? 'Stimulus tersedia' : 'Tidak ada stimulus';
  }
  
  if (!hasStimulusContent) {
    stimulusBody.innerHTML = `
      <div class="h-44 flex flex-col items-center justify-center text-center text-[#615d59] p-6 border border-[#e6e6e6] bg-[#f6f5f4] rounded-[12px]">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-6 h-6 text-[#a39e98] mb-2 shrink-0" aria-hidden="true"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" /> <path d="M14 2v5a1 1 0 0 0 1 1h5" /> <path d="M10 9H8" /> <path d="M16 13H8" /> <path d="M16 17H8" /></svg>
        <p class="text-[14px]">Soal nomor ${displayNo} tidak memiliki stimulus bacaan atau gambar khusus.</p>
      </div>
    `;
  } else {
    let stimHtml = '';
    if (hasStimulusText) {
      stimHtml += `<div class="stimulus-content space-y-2">${sanitizeStimulusHtml(q.teksStimulus)}</div>`;
    }
    if (hasStimulusImg) {
      stimHtml += `
        <div class="border border-[#e6e6e6] rounded-[8px] overflow-hidden bg-[#f6f5f4] p-2">
          <img src="${escapeHtml(q.gambarStimulusUrl)}" alt="Gambar Stimulus Soal ${displayNo}"
            class="max-w-full h-auto mx-auto rounded-[8px]"
            onerror="handleImageLoadError(this, 'Gambar stimulus gagal dimuat. Periksa koneksi internet Anda.')" />
        </div>
      `;
    }
    stimulusBody.innerHTML = stimHtml;
  }

  document.getElementById('question-number-display').textContent = displayNo;
  document.getElementById('question-weight-display').textContent = q.bobot;
  document.getElementById('question-text-display').textContent = q.teksSoal;

  const isKompleks = q.jenisSoal === 'Pilihan Ganda Kompleks';
  const typeBadge = document.getElementById('question-type-badge');
  typeBadge.textContent = q.jenisSoal;
  typeBadge.className = isKompleks
    ? 'notion-pill bg-white text-[#0075de] border border-[#e6e6e6] px-2.5 py-0.5'
    : 'notion-pill bg-white text-[#31302e] border border-[#e6e6e6] px-2.5 py-0.5';

  document.getElementById('question-instruction-hint').textContent = isKompleks
    ? 'Petunjuk: Soal Pilihan Ganda Kompleks — centang semua pilihan jawaban yang benar (dapat lebih dari satu).'
    : 'Petunjuk: Soal Pilihan Ganda — pilih satu jawaban yang paling tepat.';

  const qImgContainer = document.getElementById('question-image-container');
  if (q.gambarSoalUrl && q.gambarSoalUrl.trim().length > 0) {
    qImgContainer.classList.remove('hidden');
    qImgContainer.innerHTML = `
      <div class="border border-[#e6e6e6] rounded-[8px] p-2 bg-[#f6f5f4]">
        <img src="${escapeHtml(q.gambarSoalUrl)}" alt="Gambar Soal ${displayNo}"
          class="max-h-72 w-auto mx-auto rounded-[8px]"
          onerror="handleImageLoadError(this, 'Gambar soal gagal dimuat.')" />
      </div>
    `;
  } else {
    qImgContainer.classList.add('hidden');
    qImgContainer.innerHTML = '';
  }

  const optionsContainer = document.getElementById('options-container');
  const currentAnsStr = APP_STATE.answers[q.idSoal] || '';
  const selectedArr = currentAnsStr ? currentAnsStr.split(',').map(s => s.trim()) : [];
  const inputType = isKompleks ? 'checkbox' : 'radio';

  const DISPLAY_LETTERS = ['A', 'B', 'C', 'D', 'E'];
  const rawOrder = Array.isArray(q.optionOrder) && q.optionOrder.length > 0
    ? q.optionOrder
    : ['A', 'B', 'C', 'D', 'E'];

  const optionKeys = rawOrder.filter(key => {
    if (!['A', 'B', 'C', 'D', 'E'].includes(key)) return false;
    if (key === 'E') {
      return Boolean(q.pilihan && q.pilihan.E && String(q.pilihan.E).trim().length > 0);
    }
    return true;
  });

  optionsContainer.innerHTML = optionKeys.map((origKey, optIdx) => {
    const displayLetter = DISPLAY_LETTERS[optIdx] || origKey;
    const isChecked = selectedArr.includes(origKey);
    const cardStyle = isChecked
      ? 'border-[#0075de] bg-[#0075de]/[0.04] ring-1 ring-[#0075de]'
      : 'border-[#e6e6e6] bg-white hover:bg-[#f6f5f4]';

    const keyBadgeStyle = isChecked
      ? 'bg-[#0075de] text-white border-[#0075de]'
      : 'bg-[#f6f5f4] text-[#31302e] border-[#e6e6e6]';

    return `
      <label data-qid="${escapeHtml(q.idSoal)}" data-opt="${escapeHtml(origKey)}" onclick="event.preventDefault(); selectAnswerOption(this.dataset.qid, this.dataset.opt, ${isKompleks})"
        class="min-h-[44px] flex items-center gap-3 p-3.5 rounded-[8px] border cursor-pointer transition-colors select-none ${cardStyle}">
        <input type="${inputType}" name="opt_${escapeHtml(q.idSoal)}" value="${escapeHtml(origKey)}" ${isChecked ? 'checked' : ''}
          class="w-4 h-4 accent-[#0075de] pointer-events-none" />
        <span class="w-7 h-7 rounded-[4px] border flex items-center justify-center font-semibold text-[13px] shrink-0 ${keyBadgeStyle}">
          ${displayLetter}
        </span>
        <div class="flex-1 font-normal text-[#000000]" style="font-size: var(--cbt-exam-text-size, 15px);">
          <span>${escapeHtml((q.pilihan && q.pilihan[origKey]) || '')}</span>
        </div>
      </label>
    `;
  }).join('');
  
  const isDoubtful = APP_STATE.doubtful.includes(q.idSoal);
  const btnDoubt = document.getElementById('btn-toggle-doubtful');
  btnDoubt.className = isDoubtful
    ? 'notion-btn-secondary bg-[#dd5b00] border-[#dd5b00] text-white hover:bg-[#c24f00] px-3 sm:px-4 text-[13.5px] whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5'
    : 'notion-btn-secondary bg-[#fceee6] border-[#dd5b00]/40 text-[#793400] hover:bg-[#f9e1d2] px-3 sm:px-4 text-[13.5px] whitespace-nowrap shrink-0 flex items-center justify-center gap-1.5';
  document.getElementById('btn-doubtful-label').textContent = isDoubtful ? 'Ragu-Ragu ✓' : 'Ragu-Ragu';


  document.getElementById('btn-prev-question').disabled = APP_STATE.currentIndex === 0;
  const nextBtn = document.getElementById('btn-next-question');
  if (APP_STATE.currentIndex === APP_STATE.questions.length - 1) {
    nextBtn.innerHTML = '<span>Selesai</span> <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>';
    nextBtn.onclick = openSubmitConfirmationModal;
    nextBtn.className = 'notion-btn-primary px-3 sm:px-4 text-[13px] sm:text-[13.5px] whitespace-nowrap shrink-0 flex items-center gap-1.5';
  } else {
    nextBtn.innerHTML = '<span class="hidden sm:inline">Selanjutnya</span><span class="sm:hidden">Lanjut</span> <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>';
    nextBtn.onclick = () => navigateQuestion(1);
    nextBtn.className = 'notion-btn-primary px-3 sm:px-4 text-[13px] sm:text-[13.5px] whitespace-nowrap shrink-0 flex items-center gap-1.5';
  }

  if (!APP_STATE.isSimulation) saveProgressToLocal();
  renderNavigationGrid();
}

export function selectAnswerOption(idSoal, optionKey, isKompleks) {
  if (SYNC_QUEUE_RUNTIME.pendingSubmit) return;

  const nowMs = Date.now();
  ensureAnswerSyncMeta();

  if (isKompleks) {
    const current = APP_STATE.answers[idSoal] ? APP_STATE.answers[idSoal].split(',').filter(Boolean) : [];
    const idx = current.indexOf(optionKey);
    if (idx === -1) {
      current.push(optionKey);
    } else {
      current.splice(idx, 1);
    }
    current.sort();
    if (current.length > 0) {
      APP_STATE.answers[idSoal] = current.join(',');
      delete SYNC_QUEUE_RUNTIME.clearedAnswers[idSoal];
    } else {
      delete APP_STATE.answers[idSoal];
      if (!APP_STATE.isSimulation) {
        SYNC_QUEUE_RUNTIME.clearedAnswers[idSoal] = nowMs;
      }
    }
  } else {
    APP_STATE.answers[idSoal] = optionKey;
    delete SYNC_QUEUE_RUNTIME.clearedAnswers[idSoal];
  }

  if (!APP_STATE.isSimulation) {
    SYNC_QUEUE_RUNTIME.answerUpdatedAt[idSoal] = nowMs;
    enqueueExamStateChange();
  }
  renderCurrentQuestion();
}

export function toggleCurrentDoubtful() {
  if (SYNC_QUEUE_RUNTIME.pendingSubmit) return;

  const q = APP_STATE.questions[APP_STATE.currentIndex];
  if (!q) return;
  const idx = APP_STATE.doubtful.indexOf(q.idSoal);
  if (idx === -1) {
    APP_STATE.doubtful.push(q.idSoal);
  } else {
    APP_STATE.doubtful.splice(idx, 1);
  }
  if (!APP_STATE.isSimulation) {
    enqueueExamStateChange();
  }
  renderCurrentQuestion();
}

export function navigateQuestion(delta) {
  const nextIdx = APP_STATE.currentIndex + delta;
  if (nextIdx >= 0 && nextIdx < APP_STATE.questions.length) {
    APP_STATE.currentIndex = nextIdx;
    renderCurrentQuestion();
  }
}

export function jumpToQuestion(index) {
  if (index >= 0 && index < APP_STATE.questions.length) {
    APP_STATE.currentIndex = index;
    renderCurrentQuestion();
    closeMobilePanels();
  }
}

export function renderNavigationGrid() {
  const grid = document.getElementById('question-nav-grid');
  let answeredCount = 0;
  let doubtfulCount = 0;
  let unansweredCount = 0;

  grid.innerHTML = APP_STATE.questions.map((q, idx) => {
    const hasAnswer = Boolean(APP_STATE.answers[q.idSoal]);
    const isDoubt = APP_STATE.doubtful.includes(q.idSoal);
    const isActive = idx === APP_STATE.currentIndex;

    if (isDoubt) doubtfulCount++;
    else if (hasAnswer) answeredCount++;
    else unansweredCount++;

    // Prioritas warna: Sedang Dibuka (Hitam) > Ragu-Ragu (Oranye) > Dijawab (Hijau) > Belum Dijawab (Abu lembut)
    let btnStyle = 'bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] hover:bg-[#ebe9e6]';
    if (isActive) {
      btnStyle = 'bg-[#000000] text-white border border-[#000000]';
    } else if (isDoubt) {
      btnStyle = 'bg-[#fceee6] text-[#793400] border border-[#dd5b00]/50';
    } else if (hasAnswer) {
      btnStyle = 'bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/50';
    }

    return `
      <button type="button" onclick="jumpToQuestion(${idx})" aria-label="Buka soal ${idx + 1}"
        class="relative h-11 w-11 mx-auto rounded-full text-[13.5px] font-semibold tabular transition-transform active:scale-95 flex items-center justify-center ${btnStyle}">
        ${idx + 1}
      </button>
    `;
  }).join('');

  const total = APP_STATE.questions.length || 1;
  const doneTotal = answeredCount + doubtfulCount;
  const pct = Math.round((doneTotal / total) * 100);

  document.getElementById('legend-answered').textContent = answeredCount;
  document.getElementById('legend-doubtful').textContent = doubtfulCount;
  document.getElementById('legend-unanswered').textContent = unansweredCount;
  document.getElementById('mobile-nav-progress').textContent = `${doneTotal}/${APP_STATE.questions.length}`;

  const pctEl = document.getElementById('nav-progress-percent');
  const barEl = document.getElementById('nav-progress-bar');
  if (pctEl) pctEl.textContent = `${pct}%`;
  if (barEl) barEl.style.width = `${pct}%`;
}

export function toggleMobilePanel(panelName) {
  const stim = document.getElementById('panel-stimulus');
  const nav = document.getElementById('panel-nav');
  const backdrop = document.getElementById('mobile-drawer-backdrop');

  closeMobilePanels();

  if (panelName === 'stimulus') {
    stim.classList.remove('hidden');
    stim.classList.add('fixed', 'inset-x-3', 'top-24', 'bottom-4', 'z-40', 'flex', 'shadow-xl');
    backdrop.classList.remove('hidden');
  } else if (panelName === 'nav') {
    nav.classList.remove('hidden');
    nav.classList.add('fixed', 'inset-x-3', 'top-24', 'bottom-4', 'z-40', 'flex', 'shadow-xl');
    backdrop.classList.remove('hidden');
  }
}

export function closeMobilePanels() {
  const stim = document.getElementById('panel-stimulus');
  const nav = document.getElementById('panel-nav');
  const backdrop = document.getElementById('mobile-drawer-backdrop');

  stim.classList.add('hidden');
  stim.classList.remove('fixed', 'inset-x-3', 'top-24', 'bottom-4', 'z-40', 'flex', 'shadow-xl');

  nav.classList.add('hidden');
  nav.classList.remove('fixed', 'inset-x-3', 'top-24', 'bottom-4', 'z-40', 'flex', 'shadow-xl');

  backdrop.classList.add('hidden');
}

// =========================================================================
// DETEKSI PERPINDAHAN TAB / JENDELA & PEMBATASAN BROWSER
// =========================================================================
export function handleTabOrWindowViolation(reasonOrPayload) {
  if (!APP_STATE.isSimulation && (APP_STATE.role !== 'student' || !APP_STATE.token || !APP_STATE.idSesi)) return;
  if (!APP_STATE.isSimulation && (APP_STATE.isSubmitting || SYNC_QUEUE_RUNTIME.pendingSubmit)) return;
  if (!APP_STATE.isSimulation && !APP_STATE.isExamStarted) return;
  if (!APP_STATE.isSimulation && (APP_STATE.isReenteringFullscreen || APP_STATE.fullscreenResumeRequired)) return;
  flushActiveItemTimer();

  const now = Date.now();
  if (now - APP_STATE.lastViolationTimestamp < 3000) {
    return;
  }
  APP_STATE.lastViolationTimestamp = now;

  const currentQ = APP_STATE.questions[APP_STATE.currentIndex];
  const displayNo = APP_STATE.currentIndex + 1;
  const soalInfo = currentQ
    ? (currentQ.nomorSoal !== displayNo
        ? ` (saat membuka Soal No. ${displayNo} / Bank #${currentQ.nomorSoal})`
        : ` (saat membuka Soal No. ${displayNo})`)
    : '';

  let jenisKejadian = 'Pindah Tab / Jendela';
  let keteranganKejadian = `Peserta terdeteksi meninggalkan layar ujian${soalInfo}`;

  if (reasonOrPayload && typeof reasonOrPayload === 'object') {
    jenisKejadian = String(reasonOrPayload.jenis || jenisKejadian).trim();
    keteranganKejadian = String(reasonOrPayload.keterangan || keteranganKejadian).trim();
  } else if (typeof reasonOrPayload === 'string' && reasonOrPayload.trim()) {
    jenisKejadian = reasonOrPayload.trim();
    keteranganKejadian = `${jenisKejadian}${soalInfo}`;
  }

  APP_STATE.violationCount += 1;
  document.getElementById('exam-violation-count').textContent = APP_STATE.violationCount;
  document.getElementById('modal-violation-total').textContent = APP_STATE.violationCount;
  document.getElementById('modal-violation-message').textContent =
    `Pelanggaran terdeteksi (${jenisKejadian}). Tetap berada di halaman ujian selama waktu berlangsung.`;
  document.getElementById('modal-violation').classList.remove('hidden');
  if (APP_STATE.isSimulation) {
    document.getElementById('modal-violation-message').textContent =
      `[Mode Simulasi] Pelanggaran terdeteksi (${jenisKejadian}). Pada ujian asli, aktivitas ini langsung dicatat ke server.`;
    return;
  }

  // [1] Tepat di sini: tangkap snapshot sesi sebelum kirim ke server
  const reqToken = APP_STATE.token;
  const reqSessionId = APP_STATE.idSesi;
  if (!reqToken || !reqSessionId) return;

  // [2] Pakai reqToken (bukan APP_STATE.token)
  runServer('recordTabViolation', reqToken, {
    jenis: jenisKejadian,
    keterangan: keteranganKejadian
  })
    .then(res => {
      // [3] Tepat di sini: guard di baris pertama dalam .then()
      if (APP_STATE.role !== 'student' || APP_STATE.token !== reqToken || APP_STATE.idSesi !== reqSessionId) {
        return;
      }

      if (res && (res.sessionReset || res.sessionKicked)) {
        const terminatedId = APP_STATE.idSesi;
        clearPersistedSyncQueue(terminatedId);
        clearLocalExamStorage(terminatedId);
        clearLocalExamBackup(terminatedId);
        forceLogoutKickedSession(res.message);
        return;
      }
      if (res && res.success) {
        if (typeof res.pelanggaranTab === 'number') {
          APP_STATE.violationCount = res.pelanggaranTab;
          document.getElementById('exam-violation-count').textContent = res.pelanggaranTab;
          document.getElementById('modal-violation-total').textContent = res.pelanggaranTab;
        }
        if (res.shouldAutoSubmit && !APP_STATE.isSubmitting && !SYNC_QUEUE_RUNTIME.pendingSubmit) {
          showToast('Batas pelanggaran tab tercapai. Ujian dikumpulkan otomatis.', 'warning');
          executeExamSubmission(true);
        }
      }
    })
    .catch(() => {});
}

export function closeViolationModal(reenterFullscreen = true) {
  const shouldReenter =
    reenterFullscreen !== false &&
    APP_STATE.role === 'student' &&
    !APP_STATE.isSimulation &&
    APP_STATE.isExamStarted &&
    !APP_STATE.isSubmitting &&
    !SYNC_QUEUE_RUNTIME.pendingSubmit &&
    isFullscreenRequired() &&
    isFullscreenApiSupported() &&
    !getFullscreenElement();

  if (shouldReenter) {
    // Wajib sinkron pada baris pertama handler klik pengguna
    requestExamFullscreen();
  }

  const modal = document.getElementById('modal-violation');
  if (modal) modal.classList.add('hidden');
}

// =========================================================================
// KONFIRMASI & PENGUMPULAN UJIAN MAHASISWA (TAHAN PUTUS KONEKSI)
// =========================================================================
export function openSubmitConfirmationModal() {
  if (SYNC_QUEUE_RUNTIME.pendingSubmit) {
    flushExamSyncQueue(true);
    return;
  }

  let answered = 0;
  let doubtful = 0;
  let unanswered = 0;

  APP_STATE.questions.forEach(q => {
    if (APP_STATE.doubtful.includes(q.idSoal)) doubtful++;
    else if (APP_STATE.answers[q.idSoal]) answered++;
    else unanswered++;
  });

  document.getElementById('confirm-answered-count').textContent = answered;
  document.getElementById('confirm-doubtful-count').textContent = doubtful;
  document.getElementById('confirm-unanswered-count').textContent = unanswered;

  const warnBox = document.getElementById('confirm-unanswered-warning');
  if (unanswered > 0 || doubtful > 0) {
    warnBox.classList.remove('hidden');
  } else {
    warnBox.classList.add('hidden');
  }

  document.getElementById('modal-confirm-submit').classList.remove('hidden');
}

export function closeSubmitConfirmationModal() {
  document.getElementById('modal-confirm-submit').classList.add('hidden');
}

export async function executeExamSubmission(isAutoSubmit, isRetryAttempt = false) {
  if (APP_STATE.isSubmitting) return;
  if (APP_STATE.isSimulation) {
    if (typeof window.finishExamSimulation === 'function') {
      window.finishExamSimulation(Boolean(isAutoSubmit));
    }
    return;
  }
  // [0] Pengaman awal agar panggilan telat pasca-logout tidak mengunci pendingSubmit
  if (APP_STATE.role !== 'student' || !APP_STATE.token || !APP_STATE.idSesi) return;

  // Kunci niat pengumpulan di antrean lokal agar tidak pernah hilang meski offline
  flushActiveItemTimer();
  SYNC_QUEUE_RUNTIME.pendingSubmit = true;
  SYNC_QUEUE_RUNTIME.isAutoSubmit = Boolean(isAutoSubmit);
  saveProgressToLocal();
  writePersistedSyncQueue();

  closeSubmitConfirmationModal();
  closeViolationModal(false);

  // [1] Kosongkan timerIntervalId saat clearInterval
  if (APP_STATE.timerIntervalId) {
    clearInterval(APP_STATE.timerIntervalId);
    APP_STATE.timerIntervalId = null;
  }
  if (SYNC_QUEUE_RUNTIME.debounceTimerId) {
    clearTimeout(SYNC_QUEUE_RUNTIME.debounceTimerId);
    SYNC_QUEUE_RUNTIME.debounceTimerId = null;
  }

  // Jika offline saat mencoba submit, langsung masuk ke antrean kirim ulang tanpa memblokir UI
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    renderQueueStatusIndicator('offline', SYNC_QUEUE_RUNTIME.rev - SYNC_QUEUE_RUNTIME.syncedRev);
    if (!isRetryAttempt) {
      showToast('Koneksi terputus. Jawaban akhir dikunci dan akan dikirim otomatis saat internet pulih.', 'warning');
    }
    scheduleQueueRetry();
    return;
  }

  APP_STATE.isSubmitting = true;
  if (!isRetryAttempt) {
    showLoader(isAutoSubmit ? 'Waktu habis! Mengumpulkan jawaban otomatis...' : 'Mengirim dan menilai jawaban Anda...');
  } else {
    renderQueueStatusIndicator('syncing', 0);
  }

  // [2] Simpan snapshot token & sesi tepat sebelum try {
  const reqToken = APP_STATE.token;
  const reqSessionId = APP_STATE.idSesi;
  if (!reqToken || !reqSessionId) {
    hideLoader();
    APP_STATE.isSubmitting = false;
    return;
  }

  try {
    // [3] Pakai reqToken (bukan APP_STATE.token)
    const res = await runServer(
      'submitStudentExam',
      reqToken,
      buildSyncAnswersPayload(),
      Boolean(isAutoSubmit),
      APP_STATE.waktuPerSoal || {}
    );

    hideLoader();

    // [4] Guard stale-session tepat setelah hideLoader(); di dalam try
    if (APP_STATE.role !== 'student' || APP_STATE.token !== reqToken || APP_STATE.idSesi !== reqSessionId) {
      if (!APP_STATE.token) APP_STATE.isSubmitting = false;
      return;
    }

    if (!res) {
      throw new Error('Server tidak merespons.');
    }

    if (!res.success) {
      APP_STATE.isSubmitting = false;
      if (res.sessionReset || res.sessionKicked) {
        const terminatedId = APP_STATE.idSesi;
        clearPersistedSyncQueue(terminatedId);
        clearLocalExamStorage(terminatedId);
        clearLocalExamBackup(terminatedId);
        forceLogoutKickedSession(res.message);
        return;
      }
      // Jika ditolak karena error jaringan/sementara, pertahankan antrean retry
      renderQueueStatusIndicator('retrying', 0);
      if (!isRetryAttempt) {
        showToast(res.message || 'Gagal mengirim ke server. Mencoba ulang otomatis...', 'warning');
      }
      scheduleQueueRetry();
      return;
    }

    // [5A] Kosongkan syncIntervalId saat clearInterval
    if (APP_STATE.syncIntervalId) {
      clearInterval(APP_STATE.syncIntervalId);
      APP_STATE.syncIntervalId = null;
    }
    const finishedSessionId = APP_STATE.idSesi;
    clearPersistedSyncQueue(finishedSessionId);
    clearLocalExamStorage(finishedSessionId);
    clearLocalExamBackup(finishedSessionId);

    APP_STATE.isSubmitting = false;
    APP_STATE.role = null;
    APP_STATE.token = null;
    // [5B] Kosongkan idSesi tepat setelah APP_STATE.token = null;
    APP_STATE.idSesi = null;
    updateExamSyncStatus('done');
    APP_STATE.isExamStarted = false;
    APP_STATE.fullscreenResumeRequired = false;
    exitExamFullscreenSafe();
    renderStudentResultView(res.resultSummary);
  } catch (err) {
    hideLoader();
    // [6] Guard stale-session tepat setelah hideLoader(); di dalam catch
    if (err?.isSessionExpired) {
      APP_STATE.isSubmitting = false;
      return;
    }
    if (APP_STATE.role !== 'student' || APP_STATE.token !== reqToken || APP_STATE.idSesi !== reqSessionId) {
      if (!APP_STATE.token) APP_STATE.isSubmitting = false;
      return;
    }
    APP_STATE.isSubmitting = false;
    renderQueueStatusIndicator('retrying', 0);
    if (!isRetryAttempt) {
      showToast('Koneksi terganggu saat mengirim. Sistem akan otomatis mengirim ulang jawaban Anda...', 'warning');
    }
    scheduleQueueRetry();
  }
}

export function renderStudentResultView(summary) {
  switchView('view-result');
  const repeatSimBtn = document.getElementById('btn-repeat-simulation');
  if (repeatSimBtn) {
    if (summary && summary.isSimulation) {
      repeatSimBtn.classList.remove('hidden');
    } else {
      repeatSimBtn.classList.add('hidden');
    }
  }

  document.getElementById('result-exam-subtitle').textContent =
    `[${APP_STATE.examInfo.kodeUjian}] ${APP_STATE.examInfo.jenisUjian} — ${APP_STATE.examInfo.namaMapel} (${APP_STATE.examInfo.namaUniversitas})`;
  document.getElementById('result-student-name').textContent = APP_STATE.student.nama;
  document.getElementById('result-student-class').textContent = APP_STATE.student.kelas;
  document.getElementById('result-timestamp').textContent = summary.timestamp || '-';

  document.getElementById('result-final-score').textContent = summary.nilaiAkhir;
  document.getElementById('result-correct-count').textContent = summary.totalBenar;
  document.getElementById('result-wrong-count').textContent = summary.totalSalah;
  document.getElementById('result-violation-count').textContent = summary.pelanggaranTab;

  const reviewSection = document.getElementById('result-review-section');
  const lockedNotice = document.getElementById('result-review-locked-notice');
  const reviewList = document.getElementById('result-review-list');

  if (summary.tampilkanPembahasan && Array.isArray(summary.reviewSoal) && summary.reviewSoal.length > 0) {
    lockedNotice.classList.add('hidden');
    reviewSection.classList.remove('hidden');

    reviewList.innerHTML = summary.reviewSoal.map(item => {
      const badge = item.benar
        ? '<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> Benar</span>'
        : '<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#ff64c8]"></span> Salah</span>';

      const pil = item.pilihan || {};
      const optEHtml = pil.E && String(pil.E).trim().length > 0
        ? `<div class="sm:col-span-2"><strong class="font-semibold text-[#000000]">E.</strong> ${escapeHtml(pil.E)}</div>`
        : '';

      return `
        <div class="notion-card p-6 space-y-3">
          <div class="flex items-center justify-between">
            <span class="text-[14px] font-semibold text-[#000000]">Soal No. ${item.nomorSoal} (${escapeHtml(item.jenisSoal)})</span>
            ${badge}
          </div>
          <p class="text-[15px] text-[#000000] leading-relaxed">${escapeHtml(item.teksSoal)}</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[14px] text-[#31302e] bg-[#f6f5f4] border border-[#e6e6e6] p-3.5 rounded-[8px]">
            <div><strong class="font-semibold text-[#000000]">A.</strong> ${escapeHtml(pil.A || '')}</div>
            <div><strong class="font-semibold text-[#000000]">B.</strong> ${escapeHtml(pil.B || '')}</div>
            <div><strong class="font-semibold text-[#000000]">C.</strong> ${escapeHtml(pil.C || '')}</div>
            <div><strong class="font-semibold text-[#000000]">D.</strong> ${escapeHtml(pil.D || '')}</div>
            ${optEHtml}
          </div>
          <div class="flex flex-wrap gap-4 text-[14px]">
            <span class="text-[#615d59]">Jawaban Anda: <strong class="font-semibold text-[#000000]">${escapeHtml(item.jawabanPeserta)}</strong></span>
            <span class="text-[#615d59]">Kunci Jawaban: <strong class="font-semibold text-[#0075de]">${escapeHtml(item.kunciJawaban)}</strong></span>
          </div>
          <div class="text-[14px] text-[#31302e] bg-[#f6f5f4] border border-[#e6e6e6] p-3.5 rounded-[8px]">
            <strong class="font-semibold text-[#000000]">Pembahasan:</strong> ${escapeHtml(item.pembahasan || 'Tidak ada catatan pembahasan.')}
          </div>
        </div>
      `;
    }).join('');
  } else {
    reviewSection.classList.add('hidden');
    lockedNotice.classList.remove('hidden');
  }
}

