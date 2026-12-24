import { APP_STATE, UI_STATE } from './state.js';
import {
  showLoader,
  hideLoader,
  showToast,
  escapeHtml,
  runServer,
  switchView
} from './api.js';
import * as AuthModule from './auth.js';
import * as ExamModule from './exam-student.js';
import * as SimulationModule from './simulation.js';
import * as StorageModule from './storage.js';
import * as AdminCoreModule from './admin-core.js';
import * as AdminQuestionsModule from './admin-questions.js';
import * as AdminResultsModule from './admin-results.js';
import * as AdminStudentsModule from './admin-students.js';

// Ekspos seluruh fungsi dari semua modul ke window agar onclick/onchange di index.html berjalan
Object.assign(
  window,
  { APP_STATE, UI_STATE, showLoader, hideLoader, showToast, escapeHtml, runServer, switchView },
  AuthModule,
  ExamModule,
  SimulationModule,
  StorageModule,
  AdminCoreModule,
  AdminQuestionsModule,
  AdminResultsModule,
  AdminStudentsModule
);

function attachGlobalExamListeners() {
  if (window.__CBT_GLOBAL_LISTENERS_ATTACHED__) return;
  window.__CBT_GLOBAL_LISTENERS_ATTACHED__ = true;

  // 1. Deteksi pindah tab / minimize browser (aktif setelah klik Mulai Sekarang)
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) return;
    if (
      APP_STATE.role === 'student' &&
      !APP_STATE.isSimulation &&
      APP_STATE.isExamStarted &&
      !APP_STATE.isSubmitting &&
      !APP_STATE.isReenteringFullscreen &&
      !APP_STATE.fullscreenResumeRequired
    ) {
      ExamModule.handleTabOrWindowViolation({
        jenis: 'Pindah Tab / Aplikasi',
        keterangan: 'Peserta berpindah tab atau meminimalkan jendela browser'
      });
    }
  });

  // 2. Deteksi kehilangan fokus jendela (Alt+Tab / pindah jendela lain)
  window.addEventListener('blur', () => {
    setTimeout(() => {
      if (document.hasFocus()) return;
      if (
        APP_STATE.role === 'student' &&
        !APP_STATE.isSimulation &&
        APP_STATE.isExamStarted &&
        !APP_STATE.isSubmitting &&
        !APP_STATE.isReenteringFullscreen &&
        !APP_STATE.fullscreenResumeRequired
      ) {
        ExamModule.handleTabOrWindowViolation({
          jenis: 'Keluar Jendela Ujian',
          keterangan: 'Fokus jendela ujian berpindah ke jendela atau aplikasi lain'
        });
      }
    }, 150);
  });

  // 3. Koneksi terputus / pulih -> aktifkan mesin antrean offline di exam-student.js
  window.addEventListener('offline', () => {
    if (typeof ExamModule.handleExamNetworkOffline === 'function') {
      ExamModule.handleExamNetworkOffline();
    }
  });

  window.addEventListener('online', () => {
    if (typeof ExamModule.flushExamSyncQueue === 'function') {
      ExamModule.flushExamSyncQueue(true);
    }
  });

  // 4. Peringatan jika menutup tab saat masih ada antrean jawaban belum terkirim
  window.addEventListener('beforeunload', (e) => {
    if (
      APP_STATE.role === 'student' &&
      !APP_STATE.isSimulation &&
      APP_STATE.isExamStarted &&
      typeof ExamModule.hasPendingQueueItems === 'function' &&
      ExamModule.hasPendingQueueItems()
    ) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  // 5. Tombol Escape menutup satu modal admin teratas yang sedang terbuka
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const modalActions = [
      ['modal-item-analysis-chart', AdminResultsModule.closeItemAnalysisChartModal],
      ['modal-violation-log', AdminResultsModule.closeViolationLogModal],
      ['modal-result-detail', AdminResultsModule.closeStudentResultDetailModal],
      ['modal-print-exam-report', AdminResultsModule.closeExamReportPrintModal]
    ];
    for (const [modalId, closeFn] of modalActions) {
      const el = document.getElementById(modalId);
      if (el && !el.classList.contains('hidden') && typeof closeFn === 'function') {
        closeFn();
        return;
      }
    }
  });
}

attachGlobalExamListeners();

// Inisialisasi aplikasi saat DOM siap
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof AuthModule.initApp === 'function') AuthModule.initApp();
  });
} else {
  if (typeof AuthModule.initApp === 'function') AuthModule.initApp();
}
