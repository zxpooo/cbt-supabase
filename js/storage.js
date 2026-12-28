import { APP_STATE } from './state.js';
import { runServer, showToast } from './api.js';
import { executeExamSubmission, renderStudentResultView, exitExamFullscreenSafe } from './exam-student.js';
import { forceLogoutKickedSession } from './auth.js';

// =========================================================================
// PELACAK WAKTU PER BUTIR SOAL (UNTUK LIVE PROCTORING & ANALITIK)
// =========================================================================
export function flushCurrentQuestionTime() {
  if (!APP_STATE.waktuPerSoal || typeof APP_STATE.waktuPerSoal !== 'object') {
    APP_STATE.waktuPerSoal = {};
  }
  const qId = APP_STATE.activeQuestionId;
  const enteredAt = Number(APP_STATE.activeQuestionEnteredAt) || 0;
  if (!qId || !enteredAt) return;

  const nowMs = Date.now();
  if (nowMs < enteredAt) {
    APP_STATE.activeQuestionEnteredAt = nowMs;
    return;
  }
  const elapsedSec = Math.max(0, Math.round((nowMs - enteredAt) / 1000));
  if (elapsedSec > 0) {
    const prev = Number(APP_STATE.waktuPerSoal[qId]) || 0;
    APP_STATE.waktuPerSoal[qId] = Math.min(86400, prev + elapsedSec);
    APP_STATE.activeQuestionEnteredAt = nowMs;
  }
}

export function markActiveQuestion(idSoal) {
  flushCurrentQuestionTime();
  APP_STATE.activeQuestionId = idSoal ? String(idSoal).trim() : null;
  APP_STATE.activeQuestionEnteredAt = idSoal ? Date.now() : 0;
}

// =========================================================================
// CADANGAN JAWABAN LOKAL (OFFLINE RESILIENCE VIA LOCALSTORAGE)
// =========================================================================
export function getExamBackupKey(idSesi) {
  const sid = idSesi || APP_STATE.idSesi;
  return sid ? `cbt_exam_backup_${sid}` : null;
}

export function saveLocalExamBackup() {
  const key = getExamBackupKey();
  if (!key) return;
  try {
    localStorage.setItem(key, JSON.stringify({
      idSesi: APP_STATE.idSesi,
      answers: APP_STATE.answers || {},
      doubtful: Array.isArray(APP_STATE.doubtful) ? APP_STATE.doubtful : [],
      waktuPerSoal: APP_STATE.waktuPerSoal || {},
      updatedAt: Date.now()
    }));
  } catch (e) {}
}

export function loadLocalExamBackup(idSesi) {
  const sid = String(idSesi || APP_STATE.idSesi || '').trim();
  const key = getExamBackupKey(sid);
  if (!key || !sid) return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      localStorage.removeItem(key);
      return null;
    }
    if (parsed.idSesi !== undefined && parsed.idSesi !== null && String(parsed.idSesi).trim() !== sid) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch (e) {
    return null;
  }
}

export function clearLocalExamBackup(idSesi) {
  const key = getExamBackupKey(idSesi);
  if (!key) return;
  try {
    localStorage.removeItem(key);
  } catch (e) {}
}

export function updateExamSyncStatus(status) {
  const preStartModal = document.getElementById('modal-exam-start');
  const isWaitingPreStart = preStartModal && !preStartModal.classList.contains('hidden');
  if (status === 'done' || APP_STATE.isSimulation || APP_STATE.role !== 'student' || !APP_STATE.idSesi || isWaitingPreStart) {
    const existingPill = document.getElementById('exam-floating-sync-pill');
    if (existingPill) existingPill.remove();
    return;
  }

  let pill = document.getElementById('exam-floating-sync-pill');
  if (!pill) {
    pill = document.createElement('div');
    pill.id = 'exam-floating-sync-pill';
    pill.className = 'fixed bottom-4 left-4 z-40 px-3 py-1.5 rounded-full text-[12px] font-medium border shadow-xs flex items-center gap-2 transition-colors';
    document.body.appendChild(pill);
  }

  if (status === 'offline') {
    pill.className = 'fixed bottom-4 left-4 z-40 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#fff8f3] text-[#793400] border border-[#dd5b00]/40 shadow-xs flex items-center gap-2';
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00] animate-pulse"></span><span>Offline — Jawaban tersimpan di perangkat</span>';
  } else if (status === 'syncing') {
    pill.className = 'fixed bottom-4 left-4 z-40 px-3 py-1.5 rounded-full text-[12px] font-medium bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6] shadow-xs flex items-center gap-2';
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#0075de] animate-ping"></span><span>Menyinkronkan jawaban...</span>';
  } else {
    pill.className = 'fixed bottom-4 left-4 z-40 px-3 py-1.5 rounded-full text-[12px] font-medium bg-white text-[#615d59] border border-[#e6e6e6] shadow-xs flex items-center gap-2';
    pill.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#1aae39]"></span><span>Tersinkron ke server</span>';
  }
}

// =========================================================================
// PENYIMPANAN LOKAL (localStorage) & SINKRONISASI SERVER
// =========================================================================
let progressMutationSeq = 0;
let syncFetchSeq = 0;

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isSafeKey(key) {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}

function getSyncQueueKey(idSesi) {
  const sid = String(idSesi || APP_STATE.idSesi || '').trim();
  return sid ? `cbt_sync_queue_${sid}` : null;
}

export function getLocalStorageKey(idSesi) {
  const sid = String(idSesi || APP_STATE.idSesi || '').trim();
  return sid ? 'cbt_progress_' + sid : null;
}

export function saveProgressToLocal() {
  const key = getLocalStorageKey(APP_STATE.idSesi);
  if (!key) return;
  flushCurrentQuestionTime();
  progressMutationSeq++;
  try {
    const payload = {
      idSesi: APP_STATE.idSesi,
      answers: APP_STATE.answers,
      doubtful: APP_STATE.doubtful,
      waktuPerSoal: APP_STATE.waktuPerSoal || {},
      currentIndex: APP_STATE.currentIndex,
      updatedAt: Date.now()
    };
    localStorage.setItem(key, JSON.stringify(payload));
    APP_STATE.isDirty = true;
    saveLocalExamBackup();
    if (!navigator.onLine) {
      updateExamSyncStatus('offline');
    }
  } catch (e) {}
}

export function restoreExamProgress(serverSaved) {
  const hasQuestions = Array.isArray(APP_STATE.questions) && APP_STATE.questions.length > 0;
  const validQuestionIds = hasQuestions
    ? new Set(APP_STATE.questions.map(q => String(q?.idSoal ?? '').trim()).filter(Boolean))
    : null;

  const mergedAnswers = {};
  const mergedDoubtfulSet = new Set();
  const mergedWaktu = {};
  let savedIndex = 0;

  const mergeSource = (src) => {
    if (!isPlainObject(src)) return;

    if (isPlainObject(src.answers)) {
      Object.entries(src.answers).forEach(([k, v]) => {
        const key = String(k || '').trim();
        if (!key || !isSafeKey(key)) return;
        if (validQuestionIds && !validQuestionIds.has(key)) return;
        if (v === undefined || v === null || typeof v === 'function') return;
        mergedAnswers[key] = v;
      });
    }

    if (Array.isArray(src.doubtful)) {
      src.doubtful.forEach(item => {
        const id = String(item ?? '').trim();
        if (!id || !isSafeKey(id)) return;
        if (validQuestionIds && !validQuestionIds.has(id)) return;
        mergedDoubtfulSet.add(id);
      });
    }

    if (isPlainObject(src.waktuPerSoal)) {
      Object.entries(src.waktuPerSoal).forEach(([k, v]) => {
        const key = String(k || '').trim();
        if (!key || !isSafeKey(key)) return;
        if (validQuestionIds && !validQuestionIds.has(key)) return;
        const sec = Number(v);
        if (!Number.isFinite(sec)) return;
        const clamped = Math.min(86400, Math.max(0, Math.round(sec)));
        mergedWaktu[key] = Math.max(Number(mergedWaktu[key]) || 0, clamped);
      });
    }

    if (
      Number.isInteger(src.currentIndex) &&
      src.currentIndex >= 0 &&
      hasQuestions &&
      src.currentIndex < APP_STATE.questions.length
    ) {
      savedIndex = src.currentIndex;
    }
  };

  mergeSource(serverSaved);

  try {
    const sid = String(APP_STATE.idSesi || '').trim();
    const localCandidates = [];

    const progressKey = getLocalStorageKey(sid);
    if (progressKey) {
      const rawLocal = localStorage.getItem(progressKey);
      if (rawLocal) {
        const parsed = JSON.parse(rawLocal);
        if (isPlainObject(parsed) && (parsed.idSesi === undefined || parsed.idSesi === null || String(parsed.idSesi).trim() === sid)) {
          localCandidates.push({ src: parsed, ts: Number(parsed.updatedAt) || 0, order: 1 });
        }
      }
    }

    const localBackup = loadLocalExamBackup(sid);
    if (isPlainObject(localBackup)) {
      localCandidates.push({ src: localBackup, ts: Number(localBackup.updatedAt) || 0, order: 2 });
    }

    localCandidates
      .sort((a, b) => (a.ts - b.ts) || (a.order - b.order))
      .forEach(entry => mergeSource(entry.src));
  } catch (e) {}

  APP_STATE.answers = mergedAnswers;
  APP_STATE.doubtful = Array.from(mergedDoubtfulSet);
  APP_STATE.waktuPerSoal = mergedWaktu;
  APP_STATE.currentIndex = savedIndex;

  // Pelacakan waktu per soal dikelola penuh oleh ITEM_TIMER_RUNTIME di exam-student.js
  APP_STATE.activeQuestionId = null;
  APP_STATE.activeQuestionEnteredAt = 0;

  saveProgressToLocal();
  updateExamSyncStatus(navigator.onLine ? 'synced' : 'offline');
}

export function clearLocalExamStorage(idSesi) {
  try {
    const sid = String(idSesi || APP_STATE.idSesi || '').trim();
    if (!sid) return;
    const progressKey = getLocalStorageKey(sid);
    if (progressKey) localStorage.removeItem(progressKey);
    clearLocalExamBackup(sid);
    const queueKey = getSyncQueueKey(sid);
    if (queueKey) localStorage.removeItem(queueKey);
  } catch (e) {}
}

export async function syncProgressToServer(forceSync = false) {
  const preStartModal = document.getElementById('modal-exam-start');
  const isWaitingPreStart = preStartModal && !preStartModal.classList.contains('hidden');
  if (
    APP_STATE.role !== 'student' ||
    !APP_STATE.token ||
    !APP_STATE.idSesi ||
    APP_STATE.isSubmitting ||
    isWaitingPreStart
  ) {
    return;
  }

  const reqToken = APP_STATE.token;
  const reqSessionId = APP_STATE.idSesi;
  const reqSyncSeq = ++syncFetchSeq;
  const reqMutationSeq = progressMutationSeq;

  flushCurrentQuestionTime();
  saveLocalExamBackup();
  if (!navigator.onLine) {
    updateExamSyncStatus('offline');
    return;
  }

  updateExamSyncStatus('syncing');
  try {
    const res = await runServer(
      'syncStudentProgress',
      reqToken,
      APP_STATE.answers,
      APP_STATE.doubtful,
      APP_STATE.waktuPerSoal
    );

    const isSameActiveSession =
      APP_STATE.role === 'student' &&
      APP_STATE.token === reqToken &&
      APP_STATE.idSesi === reqSessionId &&
      !APP_STATE.isSubmitting;
    if (!isSameActiveSession) {
      return;
    }

    if (res && (res.sessionKicked || res.sessionReset)) {
      clearLocalExamStorage(reqSessionId);
      forceLogoutKickedSession(res.message);
      return;
    }

    if (reqSyncSeq !== syncFetchSeq) {
      return;
    }

    if (res && res.success) {
      if (reqMutationSeq === progressMutationSeq) {
        APP_STATE.isDirty = false;
      }
      updateExamSyncStatus('synced');
      if (typeof res.sisaDetik === 'number' && Number.isFinite(res.sisaDetik)) {
        APP_STATE.serverDeadlineMs = Date.now() + Math.max(0, res.sisaDetik) * 1000;
      }
    if (typeof res.extraMinutes === 'number' && Number.isFinite(res.extraMinutes)) {
      if (typeof APP_STATE.lastExtraMinutes === 'number' && res.extraMinutes > APP_STATE.lastExtraMinutes) {
        const added = res.extraMinutes - APP_STATE.lastExtraMinutes;
        showToast(`Pengawas menambahkan +${added} menit waktu ekstra.`, 'info');
      }
      APP_STATE.lastExtraMinutes = res.extraMinutes;
    }

      const ind = document.getElementById('exam-sync-indicator');
      if (ind) {
        ind.classList.remove('hidden');
      }
    } else if (res && (res.examClosed || res.forceFinished)) {
      clearLocalExamStorage(reqSessionId);
      APP_STATE.isExamStarted = false;
      APP_STATE.fullscreenResumeRequired = false;
      exitExamFullscreenSafe();
    if (res.resultSummary) {
      if (APP_STATE.timerIntervalId) { clearInterval(APP_STATE.timerIntervalId); APP_STATE.timerIntervalId = null; }
      if (APP_STATE.syncIntervalId) { clearInterval(APP_STATE.syncIntervalId); APP_STATE.syncIntervalId = null; }
      if (APP_STATE.fullscreenReenterTimerId) { clearTimeout(APP_STATE.fullscreenReenterTimerId); APP_STATE.fullscreenReenterTimerId = null; }
      ['modal-fullscreen-resume', 'modal-violation', 'modal-confirm-submit', 'modal-exam-start'].forEach(id => {
        document.getElementById(id)?.classList.add('hidden');
      });
      updateExamSyncStatus('done');
      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      APP_STATE.answers = {};
      APP_STATE.doubtful = [];
      APP_STATE.waktuPerSoal = {};
      APP_STATE.activeQuestionId = null;
      APP_STATE.activeQuestionEnteredAt = 0;
      APP_STATE.violationCount = 0;
      APP_STATE.serverDeadlineMs = 0;
      APP_STATE.preStartInfo = null;
      APP_STATE.lastExtraMinutes = null;
      APP_STATE.isDirty = false;
      APP_STATE.isSubmitting = false;
      if (res.message) showToast(res.message, 'warning');
      renderStudentResultView(res.resultSummary);
    } else {
        forceLogoutKickedSession(res.message || 'Ujian telah ditutup atau diakhiri oleh pengawas.');
      }
      return;
    } else if (res && res.waitingStart) {
      return;
  } else if (res && res.timeExpired) {
    if (res.resultSummary) {
      clearLocalExamStorage(reqSessionId);
      APP_STATE.isExamStarted = false;
      APP_STATE.fullscreenResumeRequired = false;
      exitExamFullscreenSafe();
      if (APP_STATE.timerIntervalId) { clearInterval(APP_STATE.timerIntervalId); APP_STATE.timerIntervalId = null; }
      if (APP_STATE.syncIntervalId) { clearInterval(APP_STATE.syncIntervalId); APP_STATE.syncIntervalId = null; }
      if (APP_STATE.fullscreenReenterTimerId) { clearTimeout(APP_STATE.fullscreenReenterTimerId); APP_STATE.fullscreenReenterTimerId = null; }
      ['modal-fullscreen-resume', 'modal-violation', 'modal-confirm-submit', 'modal-exam-start'].forEach(id => {
        document.getElementById(id)?.classList.add('hidden');
      });
      updateExamSyncStatus('done');
      APP_STATE.role = null;
      APP_STATE.token = null;
      APP_STATE.idSesi = null;
      APP_STATE.answers = {};
      APP_STATE.doubtful = [];
      APP_STATE.waktuPerSoal = {};
      APP_STATE.activeQuestionId = null;
      APP_STATE.activeQuestionEnteredAt = 0;
      APP_STATE.violationCount = 0;
      APP_STATE.serverDeadlineMs = 0;
      APP_STATE.preStartInfo = null;
      APP_STATE.lastExtraMinutes = null;
      APP_STATE.isDirty = false;
      APP_STATE.isSubmitting = false;
      if (res.message) showToast(res.message, 'warning');
      renderStudentResultView(res.resultSummary);
    } else {
      executeExamSubmission(true);
    }
  }
  } catch (e) {
  if (e?.isSessionExpired) return;
    const isSameActiveSession =
      APP_STATE.role === 'student' &&
      APP_STATE.token === reqToken &&
      APP_STATE.idSesi === reqSessionId &&
      !APP_STATE.isSubmitting;
    if (!isSameActiveSession) return;
    APP_STATE.isDirty = true;
    updateExamSyncStatus('offline');
  }
}

export function sanitizeGuideHtml(dirtyHtml) {
  const allowedTags = new Set([
    'H2', 'H3', 'P', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'SPAN', 'BR', 'DIV'
  ]);
  const blockedDropTags = new Set([
    'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'NOSCRIPT', 'TEMPLATE',
    'SVG', 'MATH', 'HEAD', 'TITLE', 'TEXTAREA', 'SELECT', 'OPTION'
  ]);
  const allowedSizes = new Set(['12px', '13px', '14px', '15px', '16px', '18px']);

  const parser = new DOMParser();
  const parsedDoc = parser.parseFromString(String(dirtyHtml || ''), 'text/html');

  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      return document.createTextNode(node.nodeValue || '');
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return document.createDocumentFragment();
    }

    const tag = node.tagName.toUpperCase();
    if (blockedDropTags.has(tag)) {
      return document.createDocumentFragment();
    }
    if (!allowedTags.has(tag)) {
      const frag = document.createDocumentFragment();
      Array.from(node.childNodes).forEach(child => frag.appendChild(cleanNode(child)));
      return frag;
    }

    const targetTag = tag === 'B' ? 'STRONG' : (tag === 'I' ? 'EM' : tag);
    const el = document.createElement(targetTag);
    if (targetTag === 'BR') return el;

    const fontSize = node.style && node.style.fontSize ? node.style.fontSize.trim().toLowerCase() : '';
    if (allowedSizes.has(fontSize)) {
      el.style.fontSize = fontSize;
    }

    Array.from(node.childNodes).forEach(child => el.appendChild(cleanNode(child)));
    return el;
  };

  const output = document.createElement('div');
  if (parsedDoc && parsedDoc.body) {
    Array.from(parsedDoc.body.childNodes).forEach(child => output.appendChild(cleanNode(child)));
  }
  return output.innerHTML.trim();
}
