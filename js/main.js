import { APP_STATE, UI_STATE } from './state.js';
import {
  showLoader,
  hideLoader,
  showToast,
  escapeHtml,
  sanitizeStimulusHtml,
  runServer,
  switchView,
  togglePasswordVisibility,
  handleImageLoadError
} from './api.js';
import {
  saveLocalExamBackup,
  updateExamSyncStatus,
  syncProgressToServer
} from './storage.js';
import {
  loadPublicExamList,
  renderLoginCbtGuide,
  fillExamCode,
  switchLoginRole,
  showLoginAlert,
  hideLoginAlert,
  triggerInitialSetup,
  handleStudentLogin,
  handleAdminLogin,
  handleAdminLogout,
  resetToLogin
} from './auth.js';
import {
  startStudentExamSession,
  startExamCountdownTimer,
  renderCurrentQuestion,
  selectAnswerOption,
  toggleCurrentDoubtful,
  navigateQuestion,
  jumpToQuestion,
  renderNavigationGrid,
  toggleMobilePanel,
  closeMobilePanels,
  handleTabOrWindowViolation,
  closeViolationModal,
  openSubmitConfirmationModal,
  closeSubmitConfirmationModal,
  executeExamSubmission,
  renderStudentResultView,
  enqueueExamStateChange,
  flushExamSyncQueue,
  handleExamNetworkOffline,
  hasPendingQueueItems
} from './exam-student.js';
import {
  startExamSimulation,
  repeatExamSimulation,
  exitExamSimulation,
  finishExamSimulation,
  restartSimulationTour,
  nextSimulationTourStep,
  prevSimulationTourStep,
  closeSimulationTour,
  triggerSimulationViolationDemo
} from './simulation.js';
import {
  refreshAdminData,
  handleAdminExamSwitch,
  openNewExamModal,
  closeNewExamModal,
  handleCreateNewExam,
  handleDeleteCurrentExam,
  loadAdminDashboard,
  switchAdminTab,
  populateAdminConfigForm,
  handleSaveConfig,
  handleChangeAdminPassword,
  downloadExcelTemplate,
  handleExcelImport,
  toggleSelectAll,
  getCheckedValues,
  confirmDestructiveAction
} from './admin-core.js';
import {
  resetQuestionForm,
  onQuestionTypeChange,
  getSelectedKunciArray,
  insertSampleTableToStimulus,
  updateLivePreview,
  editQuestionInForm,
  handleSaveQuestion,
  handleDeleteQuestion,
  handleBatchDeleteQuestions,
  renderAdminQuestionsTable
} from './admin-questions.js';
import {
  populateResultsClassFilter,
  getFilteredSortedResults,
  renderResultsTable,
  openStudentResultDetailModal,
  closeStudentResultDetailModal,
  filterStudentResultDetailItems,
  renderStudentResultDetailBody,
  exportResultsToCsv,
  handleBatchDeleteResults,
  renderItemAnalysisTable
} from './admin-results.js';
import {
  populateStudentsClassFilter,
  renderAdminStudentsTable,
  openStudentAccountModal,
  closeStudentAccountModal,
  handleSaveStudentAccount,
  handleResetStudentSession,
  handleForceSubmitStudentSession,
  handleDeleteStudentAccount,
  handleBatchDeleteStudents
} from './admin-students.js';

// =========================================================================
// EKSPOS FUNGSI & STATE KE GLOBAL WINDOW (KOMPATIBILITAS INLINE HANDLER)
// =========================================================================
Object.assign(window, {
  APP_STATE,
  UI_STATE,
  // api.js
  showLoader,
  hideLoader,
  showToast,
  escapeHtml,
  sanitizeStimulusHtml,
  runServer,
  switchView,
  togglePasswordVisibility,
  handleImageLoadError,
  // storage.js
  saveLocalExamBackup,
  updateExamSyncStatus,
  syncProgressToServer,
  // auth.js
  loadPublicExamList,
  fillExamCode,
  switchLoginRole,
  showLoginAlert,
  hideLoginAlert,
  triggerInitialSetup,
  handleStudentLogin,
  handleAdminLogin,
  handleAdminLogout,
  resetToLogin,
  // exam-student.js
  startStudentExamSession,
  startExamCountdownTimer,
  renderCurrentQuestion,
  selectAnswerOption,
  toggleCurrentDoubtful,
  navigateQuestion,
  jumpToQuestion,
  renderNavigationGrid,
  toggleMobilePanel,
  closeMobilePanels,
  handleTabOrWindowViolation,
  closeViolationModal,
  openSubmitConfirmationModal,
  closeSubmitConfirmationModal,
  executeExamSubmission,
  renderStudentResultView,
  enqueueExamStateChange,
  flushExamSyncQueue,
  handleExamNetworkOffline,
  hasPendingQueueItems,
  // simulation.js
  startExamSimulation,
  repeatExamSimulation,
  exitExamSimulation,
  finishExamSimulation,
  restartSimulationTour,
  nextSimulationTourStep,
  prevSimulationTourStep,
  closeSimulationTour,
  triggerSimulationViolationDemo,
  // admin-core.js
  refreshAdminData,
  handleAdminExamSwitch,
  openNewExamModal,
  closeNewExamModal,
  handleCreateNewExam,
  handleDeleteCurrentExam,
  loadAdminDashboard,
  switchAdminTab,
  populateAdminConfigForm,
  handleSaveConfig,
  handleChangeAdminPassword,
  downloadExcelTemplate,
  handleExcelImport,
  toggleSelectAll,
  getCheckedValues,
  confirmDestructiveAction,
  // admin-questions.js
  resetQuestionForm,
  onQuestionTypeChange,
  getSelectedKunciArray,
  insertSampleTableToStimulus,
  updateLivePreview,
  editQuestionInForm,
  handleSaveQuestion,
  handleDeleteQuestion,
  handleBatchDeleteQuestions,
  renderAdminQuestionsTable,
  // admin-results.js
  populateResultsClassFilter,
  getFilteredSortedResults,
  renderResultsTable,
  openStudentResultDetailModal,
  closeStudentResultDetailModal,
  filterStudentResultDetailItems,
  renderStudentResultDetailBody,
  exportResultsToCsv,
  handleBatchDeleteResults,
  renderItemAnalysisTable,
  // admin-students.js
  populateStudentsClassFilter,
  renderAdminStudentsTable,
  openStudentAccountModal,
  closeStudentAccountModal,
  handleSaveStudentAccount,
  handleResetStudentSession,
  handleForceSubmitStudentSession,
  handleDeleteStudentAccount,
  handleBatchDeleteStudents
});

// =========================================================================
// GLOBAL EVENT LISTENERS (JARINGAN, ANTI-KECURANGAN & INISIALISASI)
// =========================================================================
window.addEventListener('online', () => {
  if (APP_STATE.role === 'student' && APP_STATE.idSesi && !APP_STATE.isSimulation) {
    showToast('Koneksi internet kembali pulih. Mengirim antrean jawaban...', 'success');
    flushExamSyncQueue(true);
  }
});

window.addEventListener('offline', () => {
  if (APP_STATE.role === 'student' && APP_STATE.idSesi && !APP_STATE.isSimulation) {
    handleExamNetworkOffline();
    showToast('Koneksi terputus. Jawaban Anda disimpan aman di antrean perangkat.', 'warning');
  }
});

window.addEventListener('beforeunload', e => {
  if (hasPendingQueueItems()) {
    e.preventDefault();
    e.returnValue = 'Masih ada jawaban ujian yang sedang menunggu koneksi untuk dikirim ke server.';
    return e.returnValue;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    handleTabOrWindowViolation('Tab browser disembunyikan / berpindah tab');
  } else if (APP_STATE.role === 'student' && APP_STATE.idSesi && !APP_STATE.isSimulation && hasPendingQueueItems()) {
    flushExamSyncQueue(false);
  }
});

window.addEventListener('blur', () => {
  handleTabOrWindowViolation('Jendela browser kehilangan fokus');
});

document.addEventListener('contextmenu', e => {
  if (APP_STATE.role === 'student' && !document.getElementById('view-exam').classList.contains('hidden')) {
    e.preventDefault();
  }
});

['copy', 'cut', 'paste'].forEach(evtName => {
  document.addEventListener(evtName, e => {
    if (APP_STATE.role === 'student' && !document.getElementById('view-exam').classList.contains('hidden')) {
      e.preventDefault();
      showToast('Fitur salin/tempel dinonaktifkan selama ujian.', 'warning');
    }
  });
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const simTour = document.getElementById('sim-tour-overlay');
    if (simTour && !simTour.classList.contains('hidden')) {
      closeSimulationTour();
      return;
    }
  }
  if (e.key === 'Escape' && !document.getElementById('modal-result-detail').classList.contains('hidden')) {
    closeStudentResultDetailModal();
  }

  if (APP_STATE.role !== 'student' || document.getElementById('view-exam').classList.contains('hidden')) {
    return;
  }
  const key = e.key.toUpperCase();
  if (
    e.key === 'F12' ||
    (e.ctrlKey && e.shiftKey && ['I', 'J', 'C'].includes(key)) ||
    (e.ctrlKey && ['U', 'S', 'P', 'C', 'V', 'X'].includes(key))
  ) {
    e.preventDefault();
    showToast('Pintasan keyboard tersebut dibatasi selama ujian berlangsung.', 'warning');
  }
});

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    renderLoginCbtGuide();
    loadPublicExamList();
  });
} else {
  renderLoginCbtGuide();
  loadPublicExamList();
}
