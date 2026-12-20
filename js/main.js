import { APP_STATE, UI_STATE } from './state.js';
import {
  showLoader,
  hideLoader,
  showToast,
  escapeHtml,
  runServer,
  switchView
} from './api.js';
import {
  initApp,
  handleAdminLogin,
  handleStudentLogin,
  handleLogout,
  openAdminGuideModal,
  closeAdminGuideModal,
  openExamSimulationModal,
  closeExamSimulationModal
} from './auth.js';
import {
  renderCurrentQuestion,
  selectAnswerOption,
  toggleFlagQuestion,
  navigateQuestion,
  jumpToQuestion,
  openConfirmFinishModal,
  closeConfirmFinishModal,
  submitExamNow
} from './exam.js';
import {
  loadAdminDashboard,
  switchAdminTab,
  handleExamSelectorChange,
  openCreateExamModal,
  closeCreateExamModal,
  handleCreateExamSubmit,
  handleSaveExamConfig,
  toggleSelectAll,
  confirmDestructiveAction
} from './admin-core.js';
import {
  renderQuestionsTable,
  openAddQuestionModal,
  openEditQuestionModal,
  closeQuestionFormModal,
  handleSaveQuestionForm,
  handleDeleteSingleQuestion,
  handleBatchDeleteQuestions,
  downloadQuestionExcelTemplate,
  handleImportQuestionsFile
} from './admin-questions.js';
import {
  populateResultsClassFilter,
  getFilteredSortedResults,
  renderResultsTable,
  openStudentResultDetailModal,
  closeStudentResultDetailModal,
  openViolationLogModal,
  closeViolationLogModal,
  filterStudentResultDetailItems,
  renderStudentResultDetailBody,
  exportResultsToCsv,
  exportResultsToExcel,
  exportResultsToPdf,
  handleBatchDeleteResults,
  filterItemAnalysisList,
  renderItemAnalysisTable,
  openItemAnalysisChartModal,
  navigateItemAnalysisChartModal,
  closeItemAnalysisChartModal,
  openExamReportPrintModal,
  closeExamReportPrintModal,
  executePrintExamReport
} from './admin-results.js';
import {
  populateStudentsClassFilter,
  getFilteredStudents,
  renderStudentsTable,
  openAddStudentModal,
  openEditStudentModal,
  closeStudentFormModal,
  handleSaveStudentForm,
  handleDeleteSingleStudent,
  handleBatchDeleteStudents,
  downloadStudentExcelTemplate,
  handleImportStudentsFile,
  renderLiveMonitoringTable,
  handleAddExtraTime,
  handleResetStudentSession,
  handleForceFinishSession
} from './admin-students.js';

// Ekspos seluruh fungsi global ke window untuk kompatibilitas handler inline di index.html
Object.assign(window, {
  // State & Core API
  APP_STATE,
  UI_STATE,
  showLoader,
  hideLoader,
  showToast,
  escapeHtml,
  runServer,
  switchView,

  // Auth & Navigation
  initApp,
  handleAdminLogin,
  handleStudentLogin,
  handleLogout,
  openAdminGuideModal,
  closeAdminGuideModal,
  openExamSimulationModal,
  closeExamSimulationModal,

  // Exam Engine
  renderCurrentQuestion,
  selectAnswerOption,
  toggleFlagQuestion,
  navigateQuestion,
  jumpToQuestion,
  openConfirmFinishModal,
  closeConfirmFinishModal,
  submitExamNow,

  // Admin Core
  loadAdminDashboard,
  switchAdminTab,
  handleExamSelectorChange,
  openCreateExamModal,
  closeCreateExamModal,
  handleCreateExamSubmit,
  handleSaveExamConfig,
  toggleSelectAll,
  confirmDestructiveAction,

  // Admin Questions
  renderQuestionsTable,
  openAddQuestionModal,
  openEditQuestionModal,
  closeQuestionFormModal,
  handleSaveQuestionForm,
  handleDeleteSingleQuestion,
  handleBatchDeleteQuestions,
  downloadQuestionExcelTemplate,
  handleImportQuestionsFile,

  // Admin Results & Analysis
  populateResultsClassFilter,
  getFilteredSortedResults,
  renderResultsTable,
  openStudentResultDetailModal,
  closeStudentResultDetailModal,
  openViolationLogModal,
  closeViolationLogModal,
  filterStudentResultDetailItems,
  renderStudentResultDetailBody,
  exportResultsToCsv,
  exportResultsToExcel,
  exportResultsToPdf,
  handleBatchDeleteResults,
  filterItemAnalysisList,
  renderItemAnalysisTable,
  openItemAnalysisChartModal,
  navigateItemAnalysisChartModal,
  closeItemAnalysisChartModal,
  openExamReportPrintModal,
  closeExamReportPrintModal,
  executePrintExamReport,

  // Admin Students & Live Proctoring
  populateStudentsClassFilter,
  getFilteredStudents,
  renderStudentsTable,
  openAddStudentModal,
  openEditStudentModal,
  closeStudentFormModal,
  handleSaveStudentForm,
  handleDeleteSingleStudent,
  handleBatchDeleteStudents,
  downloadStudentExcelTemplate,
  handleImportStudentsFile,
  renderLiveMonitoringTable,
  handleAddExtraTime,
  handleResetStudentSession,
  handleForceFinishSession
});

// Inisialisasi aplikasi saat DOM siap
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof initApp === 'function') initApp();
  });
} else {
  if (typeof initApp === 'function') initApp();
}
