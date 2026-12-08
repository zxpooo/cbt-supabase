// =========================================================================
// STATE GLOBAL APLIKASI & STATE TABEL/MODAL UI
// =========================================================================
export const APP_STATE = {
  role: null, // 'student' | 'admin'
  token: null,
  idSesi: null,
  student: null,
  examInfo: null,
  questions: [],
  currentIndex: 0,
  answers: {},       // { [idSoal]: 'A' atau 'A,C' }
  doubtful: [],      // ['SOAL-001', ...]
  violationCount: 0,
  serverDeadlineMs: 0,
  timerIntervalId: null,
  syncIntervalId: null,
  isDirty: false,
  isSubmitting: false,
  lastViolationTimestamp: 0,
  selectedExamId: null,
  adminData: {
    exams: [],
    activeExamId: 'UJIAN-01',
    config: {},
    questions: [],
    students: [],
    hasNimColumn: false,
    results: [],
    analysis: null
  }
};

export const UI_STATE = {
  currentFilteredResults: [],
  activeDetailResult: null,
  activeDetailFilter: 'all',
  currentFilteredStudents: []
};
