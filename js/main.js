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

// Inisialisasi aplikasi saat DOM siap
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    if (typeof AuthModule.initApp === 'function') AuthModule.initApp();
  });
} else {
  if (typeof AuthModule.initApp === 'function') AuthModule.initApp();
}
