export const DEFAULT_CBT_GUIDE_HTML = `
  <h2>Ketentuan Umum Ujian</h2>
  <p>Bacalah seluruh petunjuk sebelum memulai sesi ujian agar proses berjalan lancar.</p>
  <ol>
    <li><strong>Login Peserta:</strong> Masukkan Nama Lengkap/NIM, Password, dan Kode Ujian yang sesuai.</li>
    <li><strong>Ketertiban Layar:</strong> Hindari berpindah tab atau menutup jendela browser selama ujian berlangsung.</li>
  </ol>
  <h3>Hal yang Perlu Diperhatikan</h3>
  <ul>
    <li>Pastikan koneksi internet stabil sebelum menekan tombol mulai/kirim.</li>
    <li>Hubungi pengawas apabila mengalami kendala teknis.</li>
  </ul>
`;

// =========================================================================
// STATE GLOBAL APLIKASI & STATE TABEL/MODAL UI
// =========================================================================
export const APP_STATE = {
  role: null, // 'student' | 'admin'
  token: null,
  staffProfile: null, // { role, isSuperAdmin, dosenId, nidn, nama, assignedExamIds }
  idSesi: null,
  student: null,
  examInfo: null,
  questions: [],
  currentIndex: 0,
  answers: {},          // { [idSoal]: 'A' atau 'A,C' }
  doubtful: [],         // ['SOAL-001', ...]
  waktuPerSoal: {},     // { [idSoal]: detik }
  activeQuestionId: null,
  activeQuestionEnteredAt: 0,
  violationCount: 0,
  lastExtraMinutes: null,
  serverDeadlineMs: 0,
  timerIntervalId: null,
  syncIntervalId: null,
  proctoringIntervalId: null,
  isDirty: false,
  isSubmitting: false,
  lastViolationTimestamp: 0,
  isSimulation: false,
  isExamStarted: false,
  preStartInfo: null,
  fullscreenResumeRequired: false,
  isReenteringFullscreen: false,
  fullscreenReenterTimerId: null,
  fullscreenUnsupportedNotified: false,
  adminRole: null,
  adminUser: null,
  activeAdminTab: 'questions',
  proctoringSessions: [],
  proctoringWaitingSessions: [],
  proctoringWaitingCount: 0,
  proctoringWaitingLoaded: false,
  proctoringAutoRefresh: true,
  proctoringLastFetchedAt: null,
  selectedExamId: null,
  cbtGuideHtml: '',
  adminData: {
    exams: [],
    allExams: [],
    activeExamId: 'UJIAN-01',
    config: {},
    questions: [],
    students: [],
    dosenList: [],
    hasNimColumn: false,
    results: [],
    analysis: null
  }
};

export const UI_STATE = {
  currentFilteredResults: [],
  activeDetailResult: null,
  activeDetailFilter: 'all',
  currentFilteredStudents: [],
  activeProctoringSessionId: null
};
