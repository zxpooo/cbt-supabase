import { APP_STATE } from './state.js';
import { runServer } from './api.js';
import { executeExamSubmission } from './exam-student.js';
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
  const key = getExamBackupKey(idSesi);
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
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
  if (APP_STATE.role !== 'student' || !APP_STATE.idSesi || isWaitingPreStart) {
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
export function getLocalStorageKey(idSesi) {
  return 'cbt_progress_' + String(idSesi || APP_STATE.idSesi || '');
}

export function saveProgressToLocal() {
  if (!APP_STATE.idSesi) return;
  flushCurrentQuestionTime();
  try {
    const payload = {
      answers: APP_STATE.answers,
      doubtful: APP_STATE.doubtful,
      waktuPerSoal: APP_STATE.waktuPerSoal || {},
      currentIndex: APP_STATE.currentIndex,
      updatedAt: Date.now()
    };
    localStorage.setItem(getLocalStorageKey(APP_STATE.idSesi), JSON.stringify(payload));
    APP_STATE.isDirty = true;
    saveLocalExamBackup();
    if (!navigator.onLine) {
      updateExamSyncStatus('offline');
    }
  } catch (e) {}
}

export function restoreExamProgress(serverSaved) {
  const mergedAnswers = Object.assign({}, (serverSaved && serverSaved.answers) || {});
  let mergedDoubtful = Array.isArray(serverSaved && serverSaved.doubtful) ? [...serverSaved.doubtful] : [];
  const mergedWaktu = Object.assign({}, (serverSaved && serverSaved.waktuPerSoal) || {});
  let savedIndex = 0;

  try {
    const rawLocal = localStorage.getItem(getLocalStorageKey(APP_STATE.idSesi));
    if (rawLocal) {
      const parsed = JSON.parse(rawLocal);
      if (parsed && typeof parsed === 'object') {
        if (parsed.answers && typeof parsed.answers === 'object') {
          Object.assign(mergedAnswers, parsed.answers);
        }
        if (Array.isArray(parsed.doubtful)) {
          mergedDoubtful = Array.from(new Set([...mergedDoubtful, ...parsed.doubtful]));
        }
        if (parsed.waktuPerSoal && typeof parsed.waktuPerSoal === 'object') {
          Object.entries(parsed.waktuPerSoal).forEach(([k, v]) => {
            mergedWaktu[k] = Math.max(Number(mergedWaktu[k]) || 0, Number(v) || 0);
          });
        }
        if (typeof parsed.currentIndex === 'number' && parsed.currentIndex >= 0 && parsed.currentIndex < APP_STATE.questions.length) {
          savedIndex = parsed.currentIndex;
        }
      }
    }

    const localBackup = loadLocalExamBackup(APP_STATE.idSesi);
    if (localBackup && typeof localBackup === 'object') {
      if (localBackup.answers && typeof localBackup.answers === 'object') {
        Object.assign(mergedAnswers, localBackup.answers);
      }
      if (Array.isArray(localBackup.doubtful)) {
        mergedDoubtful = Array.from(new Set([...mergedDoubtful, ...localBackup.doubtful]));
      }
      if (localBackup.waktuPerSoal && typeof localBackup.waktuPerSoal === 'object') {
        Object.entries(localBackup.waktuPerSoal).forEach(([k, v]) => {
          mergedWaktu[k] = Math.max(Number(mergedWaktu[k]) || 0, Number(v) || 0);
        });
      }
    }
  } catch (e) {}

  APP_STATE.answers = mergedAnswers;
  APP_STATE.doubtful = mergedDoubtful;
  APP_STATE.waktuPerSoal = mergedWaktu;
  APP_STATE.currentIndex = savedIndex;

  const activeQ = Array.isArray(APP_STATE.questions) ? APP_STATE.questions[savedIndex] : null;
  if (activeQ && activeQ.idSoal) {
    APP_STATE.activeQuestionId = String(activeQ.idSoal);
    APP_STATE.activeQuestionEnteredAt = Date.now();
  }

  saveProgressToLocal();
  updateExamSyncStatus(navigator.onLine ? 'synced' : 'offline');
}

export function clearLocalExamStorage(idSesi) {
  try {
    if (idSesi) {
      localStorage.removeItem(getLocalStorageKey(idSesi));
    }
    clearLocalExamBackup(idSesi);
  } catch (e) {}
}

export async function syncProgressToServer(forceSync = false) {
  const preStartModal = document.getElementById('modal-exam-start');
  const isWaitingPreStart = preStartModal && !preStartModal.classList.contains('hidden');
  if (APP_STATE.role !== 'student' || !APP_STATE.token || APP_STATE.isSubmitting || isWaitingPreStart) {
    return;
  }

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
      APP_STATE.token,
      APP_STATE.answers,
      APP_STATE.doubtful,
      APP_STATE.waktuPerSoal
    );

    if (res && (res.sessionKicked || res.sessionReset)) {
      clearLocalExamStorage(APP_STATE.idSesi);
      forceLogoutKickedSession(res.message);
      return;
    }

    if (res && res.success) {
      APP_STATE.isDirty = false;
      updateExamSyncStatus('synced');
      if (typeof res.sisaDetik === 'number') {
        APP_STATE.serverDeadlineMs = Date.now() + res.sisaDetik * 1000;
      }
      const ind = document.getElementById('exam-sync-indicator');
      if (ind) {
        ind.classList.remove('hidden');
      }
    } else if (res && res.waitingStart) {
      return;
    } else if (res && res.timeExpired) {
      executeExamSubmission(true);
    }
  } catch (e) {
    APP_STATE.isDirty = true;
    updateExamSyncStatus('offline');
  }
}

export function sanitizeGuideHtml(dirtyHtml) {
  const allowedTags = new Set([
    'H2', 'H3', 'P', 'UL', 'OL', 'LI', 'STRONG', 'B', 'EM', 'I', 'SPAN', 'BR', 'DIV'
  ]);
  const allowedSizes = new Set(['12px', '13px', '14px', '15px', '16px', '18px']);

  const temp = document.createElement('div');
  temp.innerHTML = String(dirtyHtml || '');

  const cleanNode = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      return node.cloneNode(true);
    }
    if (node.nodeType !== Node.ELEMENT_NODE) {
      return document.createDocumentFragment();
    }

    const tag = node.tagName.toUpperCase();
    if (!allowedTags.has(tag)) {
      const frag = document.createDocumentFragment();
      Array.from(node.childNodes).forEach(child => frag.appendChild(cleanNode(child)));
      return frag;
    }

    const targetTag = tag === 'B' ? 'STRONG' : (tag === 'I' ? 'EM' : tag);
    const el = document.createElement(targetTag);

    const fontSize = node.style && node.style.fontSize ? node.style.fontSize.trim() : '';
    if (allowedSizes.has(fontSize)) {
      el.style.fontSize = fontSize;
    }

    Array.from(node.childNodes).forEach(child => el.appendChild(cleanNode(child)));
    return el;
  };

  const output = document.createElement('div');
  Array.from(temp.childNodes).forEach(child => output.appendChild(cleanNode(child)));
  return output.innerHTML.trim();
}
