import { APP_STATE, DEFAULT_CBT_GUIDE_HTML } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import { sanitizeGuideHtml } from './storage.js';
import { renderAdminQuestionsTable, resetQuestionForm } from './admin-questions.js';
import { populateStudentsClassFilter, renderAdminStudentsTable } from './admin-students.js';
import { populateResultsClassFilter, renderResultsTable, renderItemAnalysisTable } from './admin-results.js';

// =========================================================================
// KONSTANTA & HELPER INTERNAL
// =========================================================================
const PROCTOR_POLL_INTERVAL_MS = 15000; // Sinkronisasi server tiap 15 detik
const PROCTOR_OFFLINE_THRESHOLD_SEC = 90; // Status terputus/idle jika > 90 detik tanpa sinyal
const SPEEDING_MIN_ANSWERED = 3; // Minimal 3 soal terjawab bertiming (> 0 dtk) agar evaluasi valid
const SPEEDING_CRITICAL_AVG_SEC = 8; // Rata-rata < 8 dtk/soal -> Speeding Kritis
const SPEEDING_WARNING_AVG_SEC = 15; // Rata-rata < 15 dtk/soal -> Terlalu Cepat
const SPEEDING_FAST_ITEM_SEC = 5; // Butir dijawab <= 5 detik dihitung sebagai jawaban kilat
const WAITING_STALE_THRESHOLD_SEC = 300; // Penanda oranye jika tertahan >= 5 menit di MENUNGGU_MULAI
const MIN_PASSWORD_LENGTH = 6;

let proctorPollTimerId = null;
let proctorCountdownTimerId = null;
let isProctorFetching = false;
let proctorFetchSeq = 0;
let dashboardLoadSeq = 0;
const inFlightMutations = new Set();

function invalidateInFlightProctorFetch() {
  proctorFetchSeq++;
  isProctorFetching = false;
  const syncBtn = document.getElementById('btn-refresh-proctor-now');
  if (syncBtn) {
    syncBtn.disabled = false;
    syncBtn.classList.remove('opacity-70');
  }
}

export function invalidateAdminDashboardSeq() {
  dashboardLoadSeq++;
}

function isMutationLocked(key) {
  return inFlightMutations.has(key);
}

async function runWithMutationGuard(key, submitBtn, taskFn) {
  if (inFlightMutations.has(key)) return;
  inFlightMutations.add(key);
  const prevDisabled = submitBtn ? submitBtn.disabled : false;
  if (submitBtn) submitBtn.disabled = true;
  try {
    return await taskFn();
  } finally {
    inFlightMutations.delete(key);
    if (submitBtn) submitBtn.disabled = prevDisabled;
  }
}

function toLocalDatetimeInput(isoStr) {
  if (!isoStr) return '';
  const d = new Date(isoStr);
  if (Number.isNaN(d.getTime())) return '';
  const offsetMs = d.getTimezoneOffset() * 60 * 1000;
  return new Date(d.getTime() - offsetMs).toISOString().slice(0, 16);
}

function toIsoFromLocalInput(inputVal) {
  if (!inputVal || !String(inputVal).trim()) return '';
  const d = new Date(inputVal);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

function validateScheduleAndDuration(
  durasiMenit,
  waktuBukaIso,
  waktuTutupIso,
  waktuBukaRaw = '',
  waktuTutupRaw = ''
) {
  if (!Number.isFinite(durasiMenit) || durasiMenit < 1 || durasiMenit > 600) {
    return 'Durasi ujian harus berupa angka antara 1 hingga 600 menit.';
  }
  if (String(waktuBukaRaw || '').trim() && !waktuBukaIso) {
    return 'Format waktu buka ujian tidak valid.';
  }
  if (String(waktuTutupRaw || '').trim() && !waktuTutupIso) {
    return 'Format waktu tutup ujian tidak valid.';
  }
  if (waktuBukaIso && waktuTutupIso) {
    const bukaMs = new Date(waktuBukaIso).getTime();
    const tutupMs = new Date(waktuTutupIso).getTime();
    if (!Number.isNaN(bukaMs) && !Number.isNaN(tutupMs) && tutupMs <= bukaMs) {
      return 'Waktu tutup ujian harus lebih akhir dari waktu buka ujian.';
    }
  }
  return '';
}

function toSafeNonNegativeInt(val, fallback = 0) {
  const num = Number(val);
  return Number.isFinite(num) ? Math.max(0, Math.floor(num)) : fallback;
}

function parseJsonSafe(raw, fallback) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function parseBooleanFlag(rawVal) {
  if (rawVal === true) return true;
  if (rawVal === false || rawVal === null || rawVal === undefined) return false;
  const token = String(rawVal).trim().toLowerCase();
  return ['ya', 'true', '1', 'aktif', 'yes', 'y'].includes(token);
}

function readBooleanField(el) {
  if (!el) return false;
  if (String(el.type || '').toLowerCase() === 'checkbox') {
    return Boolean(el.checked);
  }
  return parseBooleanFlag(el.value);
}

function setBooleanField(elId, flag) {
  const el = document.getElementById(elId);
  if (!el) return;
  const boolVal = Boolean(flag);
  if (String(el.type || '').toLowerCase() === 'checkbox') {
    el.checked = boolVal;
    return;
  }
  if (el.tagName === 'SELECT') {
    const opts = Array.from(el.options || []);
    const matched = opts.find(opt => parseBooleanFlag(opt.value) === boolVal);
    if (matched) {
      el.value = matched.value;
      return;
    }
  }
  el.value = boolVal ? 'YA' : 'TIDAK';
}

function parseAssignedExamIds(raw) {
  let assigned = raw ?? [];
  if (typeof assigned === 'string') {
    const parsed = parseJsonSafe(assigned, null);
    if (Array.isArray(parsed)) {
      assigned = parsed;
    } else {
      assigned = assigned
        .split(/[,;|]+/)
        .map(s => s.trim())
        .filter(Boolean);
    }
  }
  if (!Array.isArray(assigned)) return [];
  return Array.from(new Set(assigned.map(id => String(id).trim()).filter(Boolean)));
}

function hasValidId(val) {
  return val !== null && val !== undefined && String(val).trim() !== '';
}

function formatDurationHMS(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hrs = Math.floor(sec / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  return [hrs, mins, secs].map(v => String(v).padStart(2, '0')).join(':');
}

function formatDateTimeWIB(dateInput) {
  if (!dateInput) return '-';
  const dt = new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return String(dateInput);
  try {
    return (
      new Intl.DateTimeFormat('id-ID', {
        timeZone: 'Asia/Jakarta',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      }).format(dt) + ' WIB'
    );
  } catch {
    return dt.toLocaleString('id-ID');
  }
}

function ensureAdminStateDefaults() {
  if (!APP_STATE.adminData || typeof APP_STATE.adminData !== 'object') {
    APP_STATE.adminData = {};
  }
  if (!Array.isArray(APP_STATE.adminData.exams)) {
    APP_STATE.adminData.exams = [];
  }
  if (!Array.isArray(APP_STATE.adminData.allExams)) {
    APP_STATE.adminData.allExams = [];
  }
  if (!Array.isArray(APP_STATE.adminData.dosenList)) {
    APP_STATE.adminData.dosenList = [];
  }
  if (APP_STATE.adminData.cpmkAnalysis === undefined) {
    APP_STATE.adminData.cpmkAnalysis = null;
  }
  if (!Array.isArray(APP_STATE.proctoringSessions)) {
    APP_STATE.proctoringSessions = [];
  }
  if (!Array.isArray(APP_STATE.proctoringWaitingSessions)) {
    APP_STATE.proctoringWaitingSessions = [];
  }
  if (typeof APP_STATE.proctoringWaitingCount !== 'number') {
    APP_STATE.proctoringWaitingCount = 0;
  }
  if (typeof APP_STATE.proctoringWaitingLoaded !== 'boolean') {
    APP_STATE.proctoringWaitingLoaded = false;
  }
  if (typeof APP_STATE.proctoringAutoRefresh !== 'boolean') {
    APP_STATE.proctoringAutoRefresh = true;
  }
  if (!APP_STATE.activeAdminTab) {
    APP_STATE.activeAdminTab = 'questions';
  }
}

function isDosenRoleActive() {
  if (APP_STATE.staffProfile && typeof APP_STATE.staffProfile.isSuperAdmin === 'boolean') {
    return !APP_STATE.staffProfile.isSuperAdmin;
  }
  const rawRole = String(
    APP_STATE.staffProfile?.role || APP_STATE.adminRole || APP_STATE.role || ''
  ).toLowerCase();
  return rawRole === 'dosen';
}

function isProctoringPanelVisible() {
  const panel = document.getElementById('admin-panel-proctoring');
  if (!panel || panel.classList.contains('hidden')) return false;
  if (panel.closest('.hidden')) return false;
  return true;
}

function hasActiveStaffSession() {
  return Boolean(APP_STATE.token) && APP_STATE.role !== 'student' && !APP_STATE.isSimulation;
}

function normalizeDosenRecord(raw = {}) {
  const assignedExamIds = parseAssignedExamIds(
    raw.assignedExamIds ??
      raw.assigned_exam_ids ??
      raw.mataKuliahDiampu ??
      raw.mata_kuliah_diampu ??
      []
  );

  let isActive = true;
  if (typeof raw.isActive === 'boolean') {
    isActive = raw.isActive;
  } else if (typeof raw.is_active === 'boolean') {
    isActive = raw.is_active;
  } else if (raw.isActive !== undefined && raw.isActive !== null && String(raw.isActive).trim() !== '') {
    const actStr = String(raw.isActive).trim().toLowerCase();
    isActive = !['false', '0', 'nonaktif', 'inactive'].includes(actStr);
  } else if (raw.is_active !== undefined && raw.is_active !== null && String(raw.is_active).trim() !== '') {
    const actStr = String(raw.is_active).trim().toLowerCase();
    isActive = !['false', '0', 'nonaktif', 'inactive'].includes(actStr);
  } else {
    const statusRaw = String(raw.status || raw.statusAkun || raw.status_akun || 'AKTIF').toUpperCase();
    isActive = statusRaw !== 'NONAKTIF';
  }

  return {
    id: String(raw.id ?? raw.idDosen ?? raw.id_dosen ?? ''),
    nidn: String(raw.nidn || raw.username || '').trim(),
    nama: String(raw.nama || raw.namaDosen || raw.nama_dosen || raw.nama_lengkap || '-').trim(),
    email: String(raw.email || '').trim(),
    isActive,
    status: isActive ? 'AKTIF' : 'NONAKTIF',
    assignedExamIds
  };
}

function isDosenRecordShape(obj) {
  return (
    obj &&
    typeof obj === 'object' &&
    !Array.isArray(obj) &&
    (hasValidId(obj.id ?? obj.idDosen ?? obj.id_dosen) || Boolean(obj.nidn || obj.username))
  );
}

function applyDosenListMutationResponse(res, { mode, deletedId = '' }) {
  ensureAdminStateDefaults();

  if (Array.isArray(res?.dosenList)) {
    APP_STATE.adminData.dosenList = res.dosenList.map(normalizeDosenRecord);
    renderAdminDosenTable();
    return true;
  }
  if (Array.isArray(res?.dosen)) {
    APP_STATE.adminData.dosenList = res.dosen.map(normalizeDosenRecord);
    renderAdminDosenTable();
    return true;
  }

  if (mode === 'delete' && hasValidId(deletedId)) {
    const targetId = String(deletedId);
    APP_STATE.adminData.dosenList = APP_STATE.adminData.dosenList
      .map(normalizeDosenRecord)
      .filter(d => d.id !== targetId);
    renderAdminDosenTable();
    return true;
  }

  if (mode === 'save') {
    const single = isDosenRecordShape(res?.dosen)
      ? res.dosen
      : isDosenRecordShape(res?.account)
        ? res.account
        : isDosenRecordShape(res?.data)
          ? res.data
          : null;

    if (single) {
      const normalized = normalizeDosenRecord(single);
      const current = APP_STATE.adminData.dosenList.map(normalizeDosenRecord);
      const idx = current.findIndex(
        d => (normalized.id && d.id === normalized.id) || (normalized.nidn && d.nidn === normalized.nidn)
      );
      if (idx !== -1) {
        current[idx] = normalized;
      } else {
        current.push(normalized);
      }
      APP_STATE.adminData.dosenList = current;
      renderAdminDosenTable();
      return true;
    }
  }

  return false;
}

function applyRoleBasedAdminUI() {
  const isDosen = isDosenRoleActive();
  const userObj = APP_STATE.adminUser || {};

  const titleEl = document.getElementById('admin-header-title');
  const badgeEl = document.getElementById('admin-role-badge');
  const examCrudActions = document.getElementById('admin-exam-crud-actions');
  const examMoreMenuWrap = document.getElementById('admin-exam-more-menu-wrap');
  const dosenTabBtn = document.getElementById('admin-tab-btn-dosen');
  const superAdminPassSection = document.getElementById('admin-superadmin-password-section');
  const cbtGuideSection = document.getElementById('admin-cbt-guide-section');
  const globalGuideBtn = document.getElementById('admin-tab-btn-global-guide');

  if (isDosen) {
    const namaDosen = userObj.nama || userObj.namaDosen || userObj.nidn || 'Dosen Pengampu';
    if (titleEl) {
      titleEl.textContent = namaDosen;
    }
    if (badgeEl) {
      badgeEl.textContent = userObj.nidn ? `Dosen • ${userObj.nidn}` : 'Dosen Pengampu';
      badgeEl.className =
        'notion-pill px-2.5 py-0.5 bg-[#2a9d99]/10 text-[#2a9d99] border border-[#2a9d99]/25 text-[11px] font-semibold';
    }
    examCrudActions?.classList.add('hidden');
    examMoreMenuWrap?.classList.add('hidden');
    dosenTabBtn?.classList.add('hidden');
    superAdminPassSection?.classList.add('hidden');
    cbtGuideSection?.classList.add('hidden');
    globalGuideBtn?.classList.add('hidden');

    if (APP_STATE.activeAdminTab === 'dosen') {
      switchAdminTab('questions');
    }
  } else {
    if (titleEl) {
      titleEl.textContent = 'Dashboard Pengelola CBT';
    }
    if (badgeEl) {
      badgeEl.textContent = 'Super Admin';
      badgeEl.className =
        'notion-pill px-2.5 py-0.5 bg-[#0075de]/10 text-[#0075de] border border-[#0075de]/25 text-[11px] font-semibold';
    }
    examCrudActions?.classList.remove('hidden');
    examMoreMenuWrap?.classList.remove('hidden');
    dosenTabBtn?.classList.remove('hidden');
    superAdminPassSection?.classList.remove('hidden');
    cbtGuideSection?.classList.remove('hidden');
    globalGuideBtn?.classList.remove('hidden');
  }
}

function normalizeProctorSession(raw = {}, fetchedAtMs = Date.now()) {
  let logs = raw.violationLogs ?? raw.logPelanggaran ?? raw.violation_logs ?? raw.log_pelanggaran ?? [];
  logs = parseJsonSafe(logs, []);
  if (!Array.isArray(logs)) logs = [];

  const rawWaktu = raw.waktuPerSoal ?? raw.waktu_per_soal ?? {};
  const parsedWaktu = parseJsonSafe(rawWaktu, {});
  const waktuPerSoal =
    parsedWaktu && typeof parsedWaktu === 'object' && !Array.isArray(parsedWaktu) ? parsedWaktu : {};

  const rawItemTimings = parseJsonSafe(raw.itemTimings ?? raw.item_timings ?? [], []);
  const itemTimings = Array.isArray(rawItemTimings) ? rawItemTimings : [];

  const rawRem = raw.remainingSeconds ?? raw.remaining_seconds;
  let remainingSeconds = null;
  if (rawRem !== null && rawRem !== undefined && rawRem !== '') {
    const remNum = Number(rawRem);
    if (Number.isFinite(remNum)) {
      remainingSeconds = Math.max(0, remNum);
    }
  }

  const rawTotal = Number(
    raw.totalQuestions ??
      raw.totalSoal ??
      raw.total_questions ??
      (APP_STATE.adminData?.questions?.length || 1)
  );
  const totalQuestions = Math.max(1, Number.isFinite(rawTotal) ? Math.floor(rawTotal) : 1);

  return {
    sessionId: String(raw.sessionId ?? raw.session_id ?? raw.id ?? ''),
    studentName: raw.studentName || raw.namaMahasiswa || raw.student_name || raw.nama_mahasiswa || '-',
    studentNim: raw.studentNim || raw.nim || raw.student_nim || '',
    studentClass: raw.studentClass || raw.kelas || raw.student_class || '-',
    examId: String(raw.examId ?? raw.idUjian ?? raw.exam_id ?? raw.id_ujian ?? '').trim(),
    examCode: String(raw.examCode || raw.kodeUjian || raw.exam_code || raw.kode_ujian || '-').trim(),
    examMapel: raw.examMapel || raw.namaMapel || raw.exam_mapel || raw.nama_mapel || '-',
    answeredCount: toSafeNonNegativeInt(
      raw.answeredCount ?? raw.jumlahTerjawab ?? raw.answered_count ?? 0,
      0
    ),
    totalQuestions,
    expiresAt: raw.expiresAt || raw.waktuBerakhir || raw.expires_at || raw.end_time || null,
    remainingSeconds,
    _remainingFetchedAtMs: fetchedAtMs,
    lastHeartbeatAt:
      raw.lastHeartbeatAt || raw.lastSeenAt || raw.last_heartbeat_at || raw.updated_at || raw.started_at || null,
    extraMinutes: toSafeNonNegativeInt(
      raw.extraMinutes ?? raw.tambahanMenit ?? raw.extra_minutes ?? 0,
      0
    ),
    extraTimeReason: raw.extraTimeReason || raw.alasanTambahanWaktu || raw.extra_time_reason || '',
    violationCount: toSafeNonNegativeInt(
      raw.violationCount ?? raw.jumlahPelanggaran ?? raw.violation_count ?? raw.jumlah_pelanggaran ?? 0,
      0
    ),
    violationLogs: logs,
    waktuPerSoal,
    itemTimings
  };
}

function normalizeWaitingSession(raw = {}, fetchedAtMs = Date.now()) {
  const rawTotal = Number(raw.totalQuestions ?? raw.totalSoal ?? raw.total_questions ?? 0);
  const totalQuestions = Number.isFinite(rawTotal) && rawTotal > 0 ? Math.floor(rawTotal) : 0;
  const createdAt =
    raw.createdAt ||
    raw.created_at ||
    raw.waktuMasuk ||
    raw.waktu_masuk ||
    raw.loginAt ||
    raw.login_at ||
    raw.startedAt ||
    raw.started_at ||
    raw.lastHeartbeatAt ||
    raw.lastSeenAt ||
    raw.last_heartbeat_at ||
    raw.updatedAt ||
    raw.updated_at ||
    null;

  return {
    sessionId: String(raw.sessionId ?? raw.session_id ?? raw.id ?? ''),
    studentName: raw.studentName || raw.namaMahasiswa || raw.student_name || raw.nama_mahasiswa || '-',
    studentNim: raw.studentNim || raw.nim || raw.student_nim || '',
    studentClass: raw.studentClass || raw.kelas || raw.student_class || '-',
    examId: String(raw.examId ?? raw.idUjian ?? raw.exam_id ?? raw.id_ujian ?? '').trim(),
    examCode: String(raw.examCode || raw.kodeUjian || raw.exam_code || raw.kode_ujian || '-').trim(),
    examMapel: raw.examMapel || raw.namaMapel || raw.exam_mapel || raw.nama_mapel || '-',
    status: String(raw.status || 'MENUNGGU_MULAI').toUpperCase(),
    totalQuestions,
    createdAt,
    _fetchedAtMs: fetchedAtMs
  };
}

function formatWaitingElapsed(createdAt) {
  if (!createdAt) return { label: '-', isStale: false };
  const startMs = new Date(createdAt).getTime();
  if (Number.isNaN(startMs)) return { label: '-', isStale: false };
  const diffSec = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
  const isStale = diffSec >= WAITING_STALE_THRESHOLD_SEC;
  if (diffSec < 15) return { label: 'Baru masuk', isStale: false };
  if (diffSec < 60) return { label: `${diffSec} dtk lalu`, isStale: false };
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  if (mins < 60) {
    return { label: `${mins} mnt ${secs} dtk`, isStale };
  }
  const hrs = Math.floor(mins / 60);
  return { label: `${hrs} jam ${mins % 60} mnt`, isStale };
}

function normalizeMixedModeToken(raw) {
  const mode = String(raw || '').trim().toUpperCase();
  if (mode === 'FIXED_SECTION_RATIO') return 'FIXED_SECTION_RATIO';
  if (mode === 'FIXED_RATIO_HURDLE') return 'FIXED_RATIO_HURDLE';
  return 'PROPORTIONAL_WEIGHT';
}

function normalizeReleasePolicyToken(raw) {
  const policy = String(raw || '').trim().toUpperCase();
  if (policy === 'SHOW_PG_ONLY') return 'SHOW_PG_ONLY';
  if (policy === 'SHOW_PROVISIONAL_SCORE') return 'SHOW_PROVISIONAL_SCORE';
  return 'PENDING_LOCK';
}

function parsePercentValueOrDefault(raw, fallback = 0) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(100, Math.max(0, num)) * 100) / 100;
}

function parseSafePercentInput(elementId, fallback = 0) {
  const raw = String(document.getElementById(elementId)?.value ?? '').trim();
  if (raw === '') return { ok: true, value: fallback };
  const num = Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    return { ok: false, value: fallback };
  }
  return { ok: true, value: Math.round(num * 100) / 100 };
}

function parseSafeKkmInput(elementId, fallback = 70) {
  return parseSafePercentInput(elementId, fallback);
}

export function updateMixedWeightSumBadge(prefix = 'cfg') {
  const badge = document.getElementById(`${prefix}-weight-sum-badge`);
  const pgEl = document.getElementById(`${prefix}-bobot-pg`);
  const esaiEl = document.getElementById(`${prefix}-bobot-esai`);
  if (!badge || !pgEl || !esaiEl) return;

  const modeEl = document.getElementById(`${prefix}-mode-campuran`);
  const mode = normalizeMixedModeToken(modeEl ? modeEl.value : 'PROPORTIONAL_WEIGHT');
  const useFixedRatio = mode === 'FIXED_SECTION_RATIO' || mode === 'FIXED_RATIO_HURDLE';
  if (modeEl && !useFixedRatio) {
    badge.classList.add('hidden');
    return;
  }

  const pgRaw = String(pgEl.value ?? '').trim();
  const esaiRaw = String(esaiEl.value ?? '').trim();
  const pgVal = pgRaw === '' ? NaN : Number(pgRaw);
  const esaiVal = esaiRaw === '' ? NaN : Number(esaiRaw);

  if (!Number.isFinite(pgVal) || !Number.isFinite(esaiVal) || pgVal < 0 || pgVal > 100 || esaiVal < 0 || esaiVal > 100) {
    badge.textContent = 'Total: Isi 0–100%';
    badge.className = 'notion-pill px-2.5 py-0.5 bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30 text-[12px] font-semibold tabular';
    return;
  }

  const total = Math.round((pgVal + esaiVal) * 100) / 100;

  if (Math.abs(total - 100) <= 0.01) {
    badge.textContent = `Total: ${total}% (Valid)`;
    badge.className = 'notion-pill px-2.5 py-0.5 bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30 text-[12px] font-semibold tabular';
  } else {
    badge.textContent = `Total: ${total}% (Harus 100%)`;
    badge.className = 'notion-pill px-2.5 py-0.5 bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30 text-[12px] font-semibold tabular';
  }
}

export function onMixedGradingModeChange(prefix = 'cfg') {
  const modeEl = document.getElementById(`${prefix}-mode-campuran`);
  const mode = normalizeMixedModeToken(modeEl ? modeEl.value : 'PROPORTIONAL_WEIGHT');
  const ratioWrap = document.getElementById(`${prefix}-ratio-wrap`);
  const hurdleWrap = document.getElementById(`${prefix}-hurdle-wrap`);
  const badge = document.getElementById(`${prefix}-weight-sum-badge`);

  const useFixedRatio = mode === 'FIXED_SECTION_RATIO' || mode === 'FIXED_RATIO_HURDLE';
  const useHurdle = mode === 'FIXED_RATIO_HURDLE';

  if (ratioWrap) ratioWrap.classList.toggle('hidden', !useFixedRatio);
  if (hurdleWrap) hurdleWrap.classList.toggle('hidden', !useHurdle);
  if (useFixedRatio) {
    updateMixedWeightSumBadge(prefix);
  } else if (badge) {
    badge.classList.add('hidden');
  }
}

function readAndValidateMixedGradingFields(prefix = 'cfg') {
  const modeEl = document.getElementById(`${prefix}-mode-campuran`);
  const wPgEl = document.getElementById(`${prefix}-bobot-pg`);
  const wEsaiEl = document.getElementById(`${prefix}-bobot-esai`);
  const minPgEl = document.getElementById(`${prefix}-min-pg`);
  const minEsaiEl = document.getElementById(`${prefix}-min-esai`);
  const policyEl = document.getElementById(`${prefix}-kebijakan-rilis`);

  if (!modeEl && !wPgEl && !wEsaiEl && !minPgEl && !minEsaiEl && !policyEl) {
    return { ok: true, hasAny: false, fields: {} };
  }

  const fields = {};
  if (modeEl) {
    fields.modePenilaianCampuran = normalizeMixedModeToken(modeEl.value);
  }
  if (wPgEl) {
    const check = parseSafePercentInput(`${prefix}-bobot-pg`, 60);
    if (!check.ok) return { ok: false, message: 'Bobot PG (%) harus berupa angka antara 0 hingga 100.' };
    fields.bobotPgPersen = check.value;
  }
  if (wEsaiEl) {
    const check = parseSafePercentInput(`${prefix}-bobot-esai`, 40);
    if (!check.ok) return { ok: false, message: 'Bobot Esai (%) harus berupa angka antara 0 hingga 100.' };
    fields.bobotEsaiPersen = check.value;
  }
  if (minPgEl) {
    const check = parseSafePercentInput(`${prefix}-min-pg`, 0);
    if (!check.ok) return { ok: false, message: 'Syarat nilai minimal PG harus antara 0 hingga 100.' };
    fields.minNilaiPg = check.value;
  }
  if (minEsaiEl) {
    const check = parseSafePercentInput(`${prefix}-min-esai`, 0);
    if (!check.ok) return { ok: false, message: 'Syarat nilai minimal Esai harus antara 0 hingga 100.' };
    fields.minNilaiEsai = check.value;
  }
  if (policyEl) {
    fields.kebijakanRilisNilai = normalizeReleasePolicyToken(policyEl.value);
  }

  const effMode = fields.modePenilaianCampuran || 'PROPORTIONAL_WEIGHT';
  const useFixedRatio = effMode === 'FIXED_SECTION_RATIO' || effMode === 'FIXED_RATIO_HURDLE';
  if (useFixedRatio && wPgEl && wEsaiEl) {
    if (String(wPgEl.value ?? '').trim() === '' || String(wEsaiEl.value ?? '').trim() === '') {
      return {
        ok: false,
        message: `Untuk model ${effMode}, Bobot PG (%) dan Bobot Esai (%) wajib diisi dan berjumlah tepat 100%.`
      };
    }
    const sum = Math.round(((fields.bobotPgPersen ?? 0) + (fields.bobotEsaiPersen ?? 0)) * 100) / 100;
    if (Math.abs(sum - 100) > 0.01) {
      return {
        ok: false,
        message: `Untuk model ${effMode}, jumlah Bobot PG (%) dan Bobot Esai (%) wajib tepat 100% (saat ini: ${sum}%).`
      };
    }
  }

  return { ok: true, hasAny: true, fields };
}

async function refreshDashboardAfterMutation(successMessage) {
  try {
    await loadAdminDashboard(false);
    hideLoader();
    showToast(successMessage, 'success');
  } catch (refreshErr) {
    hideLoader();
    if (refreshErr?.isSessionExpired) return;
    showToast(`${successMessage} Namun gagal menyegarkan tampilan: ${refreshErr.message}`, 'warning');
  }
}

function bindDosenTableActions(tbody) {
  if (!tbody || tbody.dataset.delegatedBound === '1') return;
  tbody.dataset.delegatedBound = '1';
  tbody.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !tbody.contains(btn)) return;
    const action = btn.dataset.action;
    const dosenId = btn.dataset.id || '';
    if (action === 'edit-dosen') {
      openDosenAccountModal('edit', dosenId);
    } else if (action === 'delete-dosen') {
      handleDeleteDosenAccount(dosenId);
    }
  });
}

function bindProctoringTableActions(tbody) {
  if (!tbody || tbody.dataset.delegatedBound === '1') return;
  tbody.dataset.delegatedBound = '1';
  tbody.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !tbody.contains(btn)) return;
    const action = btn.dataset.action;
    const sessionId = btn.dataset.id || '';
    if (!sessionId) return;
    if (action === 'violation-log') {
      openProctorViolationLogModal(sessionId);
    } else if (action === 'item-timing') {
      openProctorItemTimingModal(sessionId);
    } else if (action === 'add-time') {
      openAddExtraTimeModal(sessionId);
    } else if (action === 'reset-session') {
      handleResetStudentSessionFromProctor(sessionId);
    } else if (action === 'force-finish') {
      handleForceFinishSession(sessionId);
    }
  });
}

// =========================================================================
// DASHBOARD ADMIN & DOSEN: PENGENDALI UTAMA, MULTI-MATA KULIAH & KONFIGURASI
// =========================================================================
export async function refreshAdminData() {
  showLoader('Memuat ulang data terbaru dari database...');
  try {
    await loadAdminDashboard(false);
    hideLoader();
    showToast('Data dashboard berhasil diperbarui.', 'success');
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    showToast('Gagal menyegarkan data: ' + err.message, 'error');
  }
}

export async function handleAdminExamSwitch(newExamId) {
  const prevExamId = APP_STATE.selectedExamId;
  APP_STATE.selectedExamId = String(newExamId ?? '');
  showLoader('Memuat data mata kuliah terpilih...');
  try {
    await loadAdminDashboard(true);
    hideLoader();
    const mapelName = APP_STATE.adminData?.config?.namaMapel || APP_STATE.selectedExamId;
    showToast(`Beralih ke mata kuliah: ${mapelName}`, 'info');
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    APP_STATE.selectedExamId = prevExamId;
    const selector = document.getElementById('admin-exam-selector');
    if (selector) selector.value = prevExamId || '';
    showToast('Gagal mengganti mata kuliah: ' + err.message, 'error');
  }
}

export function openNewExamModal() {
  ensureAdminStateDefaults();
  if (isDosenRoleActive()) {
    showToast('Hanya Super Admin yang dapat menambah paket mata kuliah baru.', 'warning');
    return;
  }
  const form = document.getElementById('form-new-exam');
  const codeInput = document.getElementById('new-exam-code');
  const modal = document.getElementById('modal-new-exam');
  if (!modal) return;
  form?.reset();
  const nextIdx = (APP_STATE.adminData?.exams ? APP_STATE.adminData.exams.length : 0) + 1;
  onMixedGradingModeChange('new-exam');
  if (codeInput) codeInput.value = 'MK-' + String(nextIdx).padStart(2, '0');
  modal.classList.remove('hidden');
}

export function closeNewExamModal() {
  document.getElementById('modal-new-exam')?.classList.add('hidden');
}

export async function handleCreateNewExam(e) {
  e.preventDefault();
  if (isDosenRoleActive()) {
    showToast('Akses ditolak: Hanya Super Admin yang dapat membuat mata kuliah.', 'error');
    return;
  }

  const durasiMenit = Number(document.getElementById('new-exam-duration')?.value);
  const waktuBukaRaw = document.getElementById('new-exam-waktu-buka')?.value || '';
  const waktuTutupRaw = document.getElementById('new-exam-waktu-tutup')?.value || '';
  const waktuBuka = toIsoFromLocalInput(waktuBukaRaw);
  const waktuTutup = toIsoFromLocalInput(waktuTutupRaw);
  const validationError = validateScheduleAndDuration(
    durasiMenit,
    waktuBuka,
    waktuTutup,
    waktuBukaRaw,
    waktuTutupRaw
  );
  if (validationError) {
    showToast(validationError, 'warning');
    return;
  }

  const kkmCheck = parseSafeKkmInput('new-exam-kkm');
  if (!kkmCheck.ok) {
    showToast('Nilai KKM harus berada di antara 0 hingga 100.', 'warning');
    return;
  }

  const payload = {
    kodeUjian: (document.getElementById('new-exam-code')?.value || '').trim().toUpperCase(),
    durasiMenit: Math.floor(durasiMenit),
    kkm: kkmCheck.value,
    namaMapel: (document.getElementById('new-exam-mapel')?.value || '').trim(),
    jenisUjian: (document.getElementById('new-exam-jenis')?.value || '').trim(),
    namaKelas: (document.getElementById('new-exam-kelas')?.value || '').trim(),
    namaUniversitas: (document.getElementById('new-exam-univ')?.value || '').trim(),
    waktuBuka,
    waktuTutup,
    acakSoal: document.getElementById('new-exam-acak-soal')?.value === 'YA',
    acakOpsi: document.getElementById('new-exam-acak-opsi')?.value === 'YA',
    jumlahSoalTampil: toSafeNonNegativeInt(document.getElementById('new-exam-jumlah-tampil')?.value, 0),
    statusUjian: 'AKTIF',
    tampilkanPembahasan: 'TIDAK'
  };
  const newGunakanKelompokEl = document.getElementById('new-exam-gunakan-kelompok');
  if (newGunakanKelompokEl) {
    payload.gunakanKelompokSoal = readBooleanField(newGunakanKelompokEl);
  }
  const newMixedCheck = readAndValidateMixedGradingFields('new-exam');
  if (!newMixedCheck.ok) {
    showToast(newMixedCheck.message, 'warning');
    return;
  }
  if (newMixedCheck.hasAny) {
    Object.assign(payload, newMixedCheck.fields);
  }

  if (!payload.kodeUjian || !payload.namaMapel) {
    showToast('Kode ujian dan nama mata kuliah wajib diisi.', 'warning');
    return;
  }

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runWithMutationGuard('createNewExam', submitBtn, async () => {
    showLoader('Membuat paket mata kuliah baru...');
    try {
      const res = await runServer('createNewExam', APP_STATE.token, payload);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal membuat mata kuliah baru.', 'error');
        return;
      }
      closeNewExamModal();
      APP_STATE.selectedExamId = hasValidId(res.exam?.idUjian) ? String(res.exam.idUjian) : null;
      resetQuestionForm();
      await refreshDashboardAfterMutation(res.message || 'Paket mata kuliah baru berhasil dibuat.');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menambah mata kuliah: ' + err.message, 'error');
    }
  });
}

export async function handleDeleteCurrentExam() {
  if (isDosenRoleActive()) {
    showToast('Akses ditolak: Hanya Super Admin yang dapat menghapus mata kuliah.', 'error');
    return;
  }
  if (!hasValidId(APP_STATE.selectedExamId)) {
    showToast('Tidak ada mata kuliah terpilih untuk dihapus.', 'warning');
    return;
  }
  if (!APP_STATE.adminData?.exams || APP_STATE.adminData.exams.length <= 1) {
    showToast('Minimal harus tersisa 1 mata kuliah aktif di sistem.', 'warning');
    return;
  }
  if (isMutationLocked('deleteExam')) return;

  const cfg = APP_STATE.adminData.config || {};
  const typed = prompt(
    `PERINGATAN: Menghapus "${cfg.namaMapel || '-'}" (${cfg.kodeUjian || '-'}) juga akan menghapus seluruh soal dan rekap nilai pada mata kuliah ini.\nKetik HAPUS untuk melanjutkan:`
  );
  if (typed !== 'HAPUS') {
    showToast('Penghapusan mata kuliah dibatalkan.', 'info');
    return;
  }

  await runWithMutationGuard('deleteExam', null, async () => {
    showLoader('Menghapus mata kuliah...');
    try {
      const res = await runServer('deleteExam', APP_STATE.token, APP_STATE.selectedExamId);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menghapus mata kuliah.', 'error');
        return;
      }
      APP_STATE.selectedExamId = null;
      await refreshDashboardAfterMutation(res.message || 'Mata kuliah berhasil dihapus.');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menghapus mata kuliah: ' + err.message, 'error');
    }
  });
}

export async function loadAdminDashboard(resetFormAfter) {
  ensureAdminStateDefaults();
  const currentSeq = ++dashboardLoadSeq;
  const res = await runServer('getAdminDashboardData', APP_STATE.token, APP_STATE.selectedExamId);
  if (currentSeq !== dashboardLoadSeq) {
    return;
  }
  if (!res || !res.success) {
    throw new Error((res && res.message) || 'Gagal memuat dashboard pengelola.');
  }

  const staffProfile = res.staffProfile || APP_STATE.staffProfile || res.user || res.dosen || null;
  if (staffProfile) {
    APP_STATE.staffProfile = staffProfile;
    APP_STATE.adminUser = staffProfile;
  } else if (!isDosenRoleActive()) {
    APP_STATE.adminUser = null;
  }

  if (staffProfile?.role) {
    APP_STATE.adminRole = String(staffProfile.role).toLowerCase();
  } else if (res.role) {
    APP_STATE.adminRole = String(res.role).toLowerCase();
  } else if (APP_STATE.role) {
    APP_STATE.adminRole = String(APP_STATE.role).toLowerCase();
  } else {
    APP_STATE.adminRole = 'superadmin';
  }

  const allExamsFromServer = Array.isArray(res.allExams) ? res.allExams : res.exams || [];
  let visibleExams = Array.isArray(res.exams) ? res.exams : [];

  if (isDosenRoleActive()) {
    const profileSource = APP_STATE.staffProfile || APP_STATE.adminUser;
    const rawAssignedIds =
      (profileSource &&
        (profileSource.assignedExamIds ??
          profileSource.assigned_exam_ids ??
          profileSource.mataKuliahDiampu ??
          profileSource.mata_kuliah_diampu)) ??
      res.assignedExamIds;

    if (rawAssignedIds !== undefined && rawAssignedIds !== null) {
      const allowedSet = new Set(parseAssignedExamIds(rawAssignedIds));
      visibleExams = visibleExams.filter(ex => allowedSet.has(String(ex.idUjian).trim()));
    }
    APP_STATE.adminData.dosenList = [];
    APP_STATE.adminData.allExams = visibleExams;
  } else {
    APP_STATE.adminData.allExams = allExamsFromServer;
  }

  APP_STATE.adminData.exams = visibleExams;
  const resActiveId = hasValidId(res.activeExamId) ? String(res.activeExamId) : '';
  APP_STATE.adminData.activeExamId =
    resActiveId && visibleExams.some(e => String(e.idUjian) === resActiveId)
      ? resActiveId
      : hasValidId(visibleExams[0]?.idUjian)
        ? String(visibleExams[0].idUjian)
        : '';
  APP_STATE.selectedExamId = APP_STATE.adminData.activeExamId;
  APP_STATE.adminData.config = res.config || visibleExams[0] || {};
  APP_STATE.adminData.questions = res.questions || [];
  APP_STATE.adminData.students = res.students || [];
  APP_STATE.adminData.hasNimColumn = Boolean(res.hasNimColumn);
  APP_STATE.adminData.results = res.results || [];
  APP_STATE.adminData.analysis = res.analysis || null;
  APP_STATE.adminData.cpmkAnalysis = res.cpmkAnalysis || null;

  if (!isDosenRoleActive()) {
    if (Array.isArray(res.dosenList)) {
      APP_STATE.adminData.dosenList = res.dosenList.map(normalizeDosenRecord);
    } else if (Array.isArray(res.dosen)) {
      APP_STATE.adminData.dosenList = res.dosen.map(normalizeDosenRecord);
    }
  }

  const hasProctoringInPayload = Array.isArray(res.proctoringSessions);
  const hasWaitingInPayload = Array.isArray(res.waitingSessions);
  const hasWaitingCountInPayload =
    typeof res.waitingCount === 'number' && Number.isFinite(res.waitingCount);

  if (hasProctoringInPayload || hasWaitingInPayload || hasWaitingCountInPayload) {
    const fetchedAt = new Date();
    const fetchedAtMs = fetchedAt.getTime();
    invalidateInFlightProctorFetch();

    if (hasProctoringInPayload) {
      APP_STATE.proctoringSessions = res.proctoringSessions.map(s => normalizeProctorSession(s, fetchedAtMs));
    }
    if (hasWaitingInPayload) {
      APP_STATE.proctoringWaitingSessions = res.waitingSessions.map(s => normalizeWaitingSession(s, fetchedAtMs));
      APP_STATE.proctoringWaitingLoaded = true;
      APP_STATE.proctoringWaitingCount = hasWaitingCountInPayload
        ? toSafeNonNegativeInt(res.waitingCount, APP_STATE.proctoringWaitingSessions.length)
        : APP_STATE.proctoringWaitingSessions.length;
    } else if (hasWaitingCountInPayload) {
      const nextWaitingCount = toSafeNonNegativeInt(res.waitingCount, 0);
      APP_STATE.proctoringWaitingCount = nextWaitingCount;
      APP_STATE.proctoringWaitingLoaded = false;
      if (nextWaitingCount === 0) {
        APP_STATE.proctoringWaitingSessions = [];
      }
    }

    APP_STATE.proctoringLastFetchedAt = fetchedAt;
    const updatedLabel = document.getElementById('proctor-last-updated-label');
    if (updatedLabel) {
      updatedLabel.textContent = `Terakhir diperbarui: ${formatDateTimeWIB(fetchedAt)}`;
    }
  }

  applyRoleBasedAdminUI();

  const selector = document.getElementById('admin-exam-selector');
  if (selector) {
    if (visibleExams.length === 0) {
      selector.innerHTML = `<option value="">-- Belum Ada Mata Kuliah Ditugaskan --</option>`;
      selector.disabled = true;
    } else {
      selector.disabled = false;
      selector.innerHTML = visibleExams
        .map(ex => {
          const exId = String(ex.idUjian);
          return `
        <option value="${escapeHtml(exId)}" ${exId === APP_STATE.selectedExamId ? 'selected' : ''}>
          [${escapeHtml(ex.kodeUjian)}] ${escapeHtml(ex.namaMapel)} — ${escapeHtml(ex.jenisUjian)} (${escapeHtml(ex.statusUjian)})
        </option>
      `;
        })
        .join('');
    }
  }

  const cfg = APP_STATE.adminData.config || {};
  const statusBadge = document.getElementById('admin-exam-status-badge');
  if (statusBadge) {
    if (!visibleExams.length) {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#a39e98]"></span> MENUNGGU PENUGASAN';
    } else if (cfg.statusUjian === 'AKTIF') {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> AKTIF';
    } else if (cfg.statusUjian === 'BELUM_DIBUKA') {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> TERJADWAL (BELUM DIBUKA)';
    } else {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> DITUTUP';
    }
  }

  const subtitleEl = document.getElementById('admin-header-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = visibleExams.length
      ? `[${cfg.kodeUjian || '-'}] ${cfg.jenisUjian || 'Ujian'} • ${cfg.namaMapel || 'Mata Kuliah'}`
      : 'Belum ada mata kuliah yang ditugaskan oleh Super Admin.';
  }
  const mapelLabelEl = document.getElementById('admin-questions-mapel-label');
  if (mapelLabelEl) {
    mapelLabelEl.textContent = visibleExams.length
      ? `[${cfg.kodeUjian || '-'}] ${cfg.namaMapel || 'Mata Kuliah'}`
      : 'Belum ada mata kuliah';
  }
  const courseHeadingTitleEl = document.getElementById('admin-course-heading-title');
  if (courseHeadingTitleEl) {
    courseHeadingTitleEl.textContent = visibleExams.length
      ? `[${cfg.kodeUjian || '-'}] ${cfg.namaMapel || 'Mata Kuliah'}`
      : 'Belum Ada Mata Kuliah Ditugaskan';
  }
  const courseHeadingSubtitleEl = document.getElementById('admin-course-heading-subtitle');
  if (courseHeadingSubtitleEl) {
    courseHeadingSubtitleEl.textContent = visibleExams.length
      ? `${cfg.jenisUjian || 'Ujian'} • Target: ${cfg.namaKelas || 'Semua Kelas'} • Durasi: ${cfg.durasiMenit || 60} Menit`
      : 'Hubungi Super Admin untuk penugasan mata kuliah.';
  }

  renderAdminQuestionsTable();
  updateQuestionsTabBadge();
  populateAdminConfigForm();
  populateStudentsClassFilter();
  renderAdminStudentsTable();
  populateResultsClassFilter();
  renderResultsTable();
  renderItemAnalysisTable();
  updateProctoringTabBadge();
  syncProctoringAutoRefreshUI();

  if (!isDosenRoleActive()) {
    renderAdminDosenTable();
  }

  if (resetFormAfter) {
    resetQuestionForm();
  }

  const rawGuide = res.cbtGuideHtml || APP_STATE.cbtGuideHtml || '';
  const cleanGuide = sanitizeGuideHtml(rawGuide);
  APP_STATE.cbtGuideHtml = cleanGuide || DEFAULT_CBT_GUIDE_HTML;
  syncAdminGuideEditorFromState();
  initAdminGuideEditorEvents();

  if (APP_STATE.activeAdminTab === 'proctoring') {
    startProctoringAutoRefresh();
    startProctoringLocalTicker();
    if (!hasProctoringInPayload || !hasWaitingInPayload) {
      await refreshProctoringDataNow(true, true);
    } else {
      renderLiveProctoringTable();
    }
  } else {
    renderLiveProctoringTable();
  }
}

export function switchAdminTab(tabName) {
  ensureAdminStateDefaults();
  const isDosen = isDosenRoleActive();
  const allTabs = ['questions', 'results', 'analysis', 'proctoring', 'students', 'dosen', 'settings'];

  let target = allTabs.includes(tabName) ? tabName : 'questions';
  if (isDosen && target === 'dosen') {
    target = 'questions';
  }
  APP_STATE.activeAdminTab = target;

  allTabs.forEach(t => {
    const panel = document.getElementById(`admin-panel-${t}`);
    const btn = document.getElementById(`admin-tab-btn-${t}`);
    if (panel) panel.classList.add('hidden');
    if (btn) {
      const keepHidden = isDosen && t === 'dosen' ? 'hidden ' : '';
      const justifyCls = (t === 'questions' || t === 'proctoring') ? ' justify-between' : '';
      btn.className = `${keepHidden}admin-tab-btn admin-sidebar-nav-btn border-b-2 border-transparent text-[#615d59]${justifyCls}`;
    }
  });

  const activePanel = document.getElementById(`admin-panel-${target}`);
  const activeBtn = document.getElementById(`admin-tab-btn-${target}`);
  if (activePanel) activePanel.classList.remove('hidden');
  if (activeBtn) {
    const justifyCls = (target === 'questions' || target === 'proctoring') ? ' justify-between' : '';
    activeBtn.className =
      `admin-tab-btn admin-sidebar-nav-btn border-b-2 border-[#0075de] text-[#0075de] font-semibold${justifyCls}`;
  }

  if (target === 'dosen' && !isDosen) {
    renderAdminDosenTable();
  }

  if (target === 'proctoring') {
    syncProctoringAutoRefreshUI();
    startProctoringAutoRefresh();
    startProctoringLocalTicker();
    refreshProctoringDataNow(true);
  } else {
    stopProctoringTimers();
  }
}

// =========================================================================
// TAB E2: MANAJEMEN AKUN DOSEN & PENUGASAN MATA KULIAH (KHUSUS SUPER ADMIN)
// =========================================================================
export function renderAdminDosenTable() {
  ensureAdminStateDefaults();
  const tbody = document.getElementById('admin-dosen-tbody');
  if (!tbody) return;
  bindDosenTableActions(tbody);

  const dosenList = (APP_STATE.adminData.dosenList || []).map(normalizeDosenRecord);
  const allExams = APP_STATE.adminData.allExams.length
    ? APP_STATE.adminData.allExams
    : APP_STATE.adminData.exams || [];

  const examLookup = {};
  allExams.forEach(ex => {
    examLookup[String(ex.idUjian)] = ex;
  });

  const totalCount = dosenList.length;
  const activeCount = dosenList.filter(d => d.status === 'AKTIF').length;

  const elKpiTotal = document.getElementById('kpi-dosen-total');
  const elKpiActive = document.getElementById('kpi-dosen-active');
  const elKpiExams = document.getElementById('kpi-dosen-assigned-exams');

  if (elKpiTotal) elKpiTotal.textContent = String(totalCount);
  if (elKpiActive) elKpiActive.textContent = String(activeCount);
  if (elKpiExams) elKpiExams.textContent = String(allExams.length);

  const searchVal = (document.getElementById('filter-dosen-search')?.value || '').trim().toLowerCase();
  const statusVal = (document.getElementById('filter-dosen-status')?.value || '').trim().toUpperCase();

  const filtered = dosenList.filter(d => {
    if (statusVal && d.status !== statusVal) return false;
    if (searchVal) {
      const assignedNames = d.assignedExamIds
        .map(id => {
          const ex = examLookup[id];
          return ex ? `${ex.kodeUjian} ${ex.namaMapel}` : id;
        })
        .join(' ');
      const hay = `${d.nidn} ${d.nama} ${assignedNames}`.toLowerCase();
      if (!hay.includes(searchVal)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    const isFiltered = dosenList.length > 0 && Boolean(searchVal || statusVal);
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="py-10 px-4 text-center text-[#615d59]">
          <div class="max-w-md mx-auto space-y-1">
            <p class="font-medium text-[#000000]">${
              isFiltered ? 'Tidak ada akun dosen yang cocok dengan filter.' : 'Tidak ada akun dosen yang ditemukan.'
            }</p>
            <p class="text-[13px]">${
              isFiltered
                ? 'Ubah kata kunci pencarian atau filter status untuk melihat akun lainnya.'
                : 'Klik tombol <strong>Tambah Dosen</strong> untuk membuat akun dosen pengampu dan menugaskan mata kuliah.'
            }</p>
          </div>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = filtered
    .map(dosen => {
      const statusBadge =
        dosen.status === 'AKTIF'
          ? `<span class="notion-pill px-2.5 py-0.5 bg-[#1aae39]/10 text-[#000000] border border-[#1aae39]/30 inline-flex items-center gap-1.5">
               <span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> AKTIF
             </span>`
          : `<span class="notion-pill px-2.5 py-0.5 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5">
               <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> NONAKTIF
             </span>`;

      const assignedBadges =
        dosen.assignedExamIds.length > 0
          ? `<div class="flex flex-wrap gap-1.5">
               ${dosen.assignedExamIds
                 .map(examId => {
                   const ex = examLookup[examId];
                   if (!ex) {
                     return `<span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] font-mono text-[11.5px]">${escapeHtml(examId)}</span>`;
                   }
                   return `
                     <span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6] text-[12px] inline-flex items-center gap-1">
                       <strong class="font-mono text-[#0075de]">${escapeHtml(ex.kodeUjian)}</strong>
                       <span>${escapeHtml(ex.namaMapel)}</span>
                     </span>
                   `;
                 })
                 .join('')}
             </div>`
          : `<span class="text-[12.5px] text-[#793400] italic">Belum ada mata kuliah ditugaskan</span>`;

      return `
        <tr class="hover:bg-[#f6f5f4]/60 transition-colors">
          <td class="py-3.5 px-4 align-top whitespace-nowrap">
            <span class="font-mono font-semibold text-[#000000] bg-[#f6f5f4] border border-[#e6e6e6] px-2.5 py-1 rounded-[6px] text-[13px]">
              ${escapeHtml(dosen.nidn || '-')}
            </span>
          </td>
          <td class="py-3.5 px-4 align-top">
            <div class="font-semibold text-[#000000]">${escapeHtml(dosen.nama)}</div>
          </td>
          <td class="py-3.5 px-4 align-top">
            ${assignedBadges}
          </td>
          <td class="py-3.5 px-4 align-top whitespace-nowrap">
            ${statusBadge}
          </td>
          <td class="py-3.5 px-4 align-top text-right whitespace-nowrap">
            <div class="inline-flex items-center justify-end gap-1.5">
              <button type="button" data-action="edit-dosen" data-id="${escapeHtml(dosen.id)}"
                class="notion-btn-utility min-h-[36px] px-3 py-1 text-[13px] font-medium text-[#0075de] border-[#0075de]/30 hover:bg-[#0075de]/10">
                Edit &amp; Tugas MK
              </button>
              <button type="button" data-action="delete-dosen" data-id="${escapeHtml(dosen.id)}"
                class="notion-btn-utility min-h-[36px] px-3 py-1 text-[13px] text-[#793400] hover:bg-[#dd5b00]/10">
                Hapus
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderDosenExamCheckboxes(selectedIds = []) {
  ensureAdminStateDefaults();
  const container = document.getElementById('dosen-assigned-exams-list');
  if (!container) return;

  const allExams = APP_STATE.adminData.allExams.length
    ? APP_STATE.adminData.allExams
    : APP_STATE.adminData.exams || [];
  const selectedSet = new Set((selectedIds || []).map(id => String(id).trim()));

  if (allExams.length === 0) {
    container.innerHTML = `
      <p class="text-[13px] text-[#615d59] italic py-2">
        Belum ada paket mata kuliah tersedia. Buat paket mata kuliah terlebih dahulu.
      </p>
    `;
    return;
  }

  container.innerHTML = allExams
    .map(ex => {
      const checked = selectedSet.has(String(ex.idUjian).trim()) ? 'checked' : '';
      return `
        <label class="flex items-start gap-2.5 p-2 rounded-[6px] bg-white border border-[#e6e6e6] hover:border-[#0075de]/40 cursor-pointer transition-colors">
          <input type="checkbox" class="dosen-exam-checkbox mt-0.5 w-4 h-4 accent-[#0075de] rounded"
            value="${escapeHtml(ex.idUjian)}" ${checked} />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-mono font-semibold text-[#0075de] text-[12px]">[${escapeHtml(ex.kodeUjian)}]</span>
              <span class="font-semibold text-[#000000] text-[13px]">${escapeHtml(ex.namaMapel)}</span>
            </div>
            <div class="text-[11.5px] text-[#615d59]">
              ${escapeHtml(ex.jenisUjian || 'Ujian')} • Target: ${escapeHtml(ex.namaKelas || 'Semua Kelas')}
            </div>
          </div>
        </label>
      `;
    })
    .join('');
}

export function openDosenAccountModal(mode = 'add', dosenId = '') {
  ensureAdminStateDefaults();
  if (isDosenRoleActive()) {
    showToast('Akses ditolak: Hanya Super Admin yang dapat mengelola akun dosen.', 'error');
    return;
  }

  const modal = document.getElementById('modal-dosen-account');
  const form = document.getElementById('form-dosen-account-modal');
  const titleEl = document.getElementById('dosen-modal-title');
  const editIdInput = document.getElementById('dosen-edit-id');
  const nidnInput = document.getElementById('dosen-nidn');
  const statusSelect = document.getElementById('dosen-status');
  const namaInput = document.getElementById('dosen-nama');
  const passInput = document.getElementById('dosen-password');
  const passHint = document.getElementById('dosen-pass-label-hint');

  if (!modal || !form) return;
  form.reset();

  if (mode === 'edit' && hasValidId(dosenId)) {
    const existing = (APP_STATE.adminData.dosenList || [])
      .map(normalizeDosenRecord)
      .find(d => d.id === String(dosenId));

    if (!existing) {
      showToast('Data akun dosen tidak ditemukan.', 'warning');
      return;
    }

    if (titleEl) titleEl.textContent = 'Edit Akun Dosen';
    if (editIdInput) editIdInput.value = existing.id;
    if (nidnInput) nidnInput.value = existing.nidn;
    if (statusSelect) statusSelect.value = existing.status;
    if (namaInput) namaInput.value = existing.nama;
    if (passInput) {
      passInput.value = '';
      passInput.required = false;
      passInput.placeholder = 'Kosongkan jika tidak ingin mengganti password';
    }
    if (passHint) passHint.textContent = '(Opsional saat edit)';
    renderDosenExamCheckboxes(existing.assignedExamIds);
  } else {
    if (titleEl) titleEl.textContent = 'Tambah Akun Dosen';
    if (editIdInput) editIdInput.value = '';
    if (statusSelect) statusSelect.value = 'AKTIF';
    if (passInput) {
      passInput.value = '';
      passInput.required = true;
      passInput.placeholder = 'Masukkan password login dosen';
    }
    if (passHint) passHint.textContent = '*';
    renderDosenExamCheckboxes([]);
  }

  modal.classList.remove('hidden');
  setTimeout(() => nidnInput?.focus(), 60);
}

export function closeDosenAccountModal() {
  document.getElementById('modal-dosen-account')?.classList.add('hidden');
}

export async function handleSaveDosenAccount(e) {
  e.preventDefault();
  if (isDosenRoleActive()) {
    showToast('Akses ditolak: Hanya Super Admin yang dapat menyimpan akun dosen.', 'error');
    return;
  }

  const editId = (document.getElementById('dosen-edit-id')?.value || '').trim();
  const nidn = (document.getElementById('dosen-nidn')?.value || '').trim();
  const status = (document.getElementById('dosen-status')?.value || 'AKTIF').trim().toUpperCase();
  const nama = (document.getElementById('dosen-nama')?.value || '').trim();
  const trimmedPassword = (document.getElementById('dosen-password')?.value || '').trim();

  const assignedExamIds = Array.from(
    new Set(
      Array.from(document.querySelectorAll('.dosen-exam-checkbox:checked'))
        .map(cb => String(cb.value).trim())
        .filter(Boolean)
    )
  );

  if (!nidn || !nama) {
    showToast('NIDN/Username dan Nama Lengkap Dosen wajib diisi.', 'warning');
    return;
  }
  if (!editId && !trimmedPassword) {
    showToast('Password login wajib diisi untuk akun dosen baru.', 'warning');
    return;
  }
  if (trimmedPassword && trimmedPassword.length < MIN_PASSWORD_LENGTH) {
    showToast(`Password dosen minimal ${MIN_PASSWORD_LENGTH} karakter.`, 'warning');
    return;
  }

  const isActive = status !== 'NONAKTIF';
  const payload = {
    id: editId,
    nidn,
    username: nidn,
    namaDosen: nama,
    nama,
    password: trimmedPassword,
    isActive,
    status: isActive ? 'AKTIF' : 'NONAKTIF',
    assignedExamIds
  };

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runWithMutationGuard('saveDosen', submitBtn, async () => {
    showLoader(editId ? 'Memperbarui akun dosen...' : 'Menyimpan akun dosen baru...');
    try {
      const res = await runServer('saveDosenAccount', APP_STATE.token, payload);
      if (!res || res.success === false) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menyimpan akun dosen.', 'error');
        return;
      }

      closeDosenAccountModal();
      const updatedLocally = applyDosenListMutationResponse(res, { mode: 'save' });
      if (updatedLocally) {
        hideLoader();
        showToast(res.message || 'Akun dosen berhasil disimpan.', 'success');
      } else {
        await refreshDashboardAfterMutation(res.message || 'Akun dosen berhasil disimpan.');
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menyimpan akun dosen: ' + err.message, 'error');
    }
  });
}

export async function handleDeleteDosenAccount(dosenId) {
  if (isDosenRoleActive()) {
    showToast('Akses ditolak: Hanya Super Admin yang dapat menghapus akun dosen.', 'error');
    return;
  }
  if (!hasValidId(dosenId)) return;

  const lockKey = `deleteDosen:${dosenId}`;
  if (isMutationLocked(lockKey)) return;

  const target = (APP_STATE.adminData.dosenList || [])
    .map(normalizeDosenRecord)
    .find(d => d.id === String(dosenId));
  const label = target ? `${target.nama} (${target.nidn})` : dosenId;

  const confirmed = window.confirm(
    `Hapus akun dosen "${label}" secara permanen?\n\nDosen tersebut tidak akan lagi dapat masuk ke Dashboard Pengelola CBT.`
  );
  if (!confirmed) return;

  await runWithMutationGuard(lockKey, null, async () => {
    showLoader('Menghapus akun dosen...');
    try {
      const res = await runServer('deleteDosenAccount', APP_STATE.token, dosenId);
      if (!res || res.success === false) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menghapus akun dosen.', 'error');
        return;
      }

      const updatedLocally = applyDosenListMutationResponse(res, { mode: 'delete', deletedId: dosenId });
      if (updatedLocally) {
        hideLoader();
        showToast(res.message || `Akun dosen ${label} berhasil dihapus.`, 'success');
      } else {
        await refreshDashboardAfterMutation(res.message || `Akun dosen ${label} berhasil dihapus.`);
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menghapus akun dosen: ' + err.message, 'error');
    }
  });
}

// -------------------------------------------------------------------------
// FASE 3: LIVE PROCTORING & TAMBAH WAKTU EKSTRA PER PESERTA
// -------------------------------------------------------------------------
function syncProctoringAutoRefreshUI() {
  const badge = document.getElementById('proctor-live-status-badge');
  const statusText = document.getElementById('proctor-live-status-text');
  const btn = document.getElementById('btn-toggle-proctor-autorefresh');
  const btnLabel = document.getElementById('proctor-autorefresh-btn-label');

  if (APP_STATE.proctoringAutoRefresh) {
    if (badge) {
      badge.className =
        'notion-pill px-3 py-1.5 bg-[#1aae39]/[0.08] text-[#000000] border border-[#1aae39]/30 inline-flex items-center gap-2';
      const dot = badge.querySelector('span:first-child');
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-[#1aae39] animate-pulse';
    }
    if (statusText) statusText.textContent = 'Auto-Sync: 15 dtk';
    if (btnLabel) {
      btnLabel.textContent = 'Jeda Live';
    } else if (btn) {
      btn.textContent = 'Jeda Live';
    }
  } else {
    if (badge) {
      badge.className =
        'notion-pill px-3 py-1.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] inline-flex items-center gap-2';
      const dot = badge.querySelector('span:first-child');
      if (dot) dot.className = 'w-2 h-2 rounded-full bg-[#a39e98]';
    }
    if (statusText) statusText.textContent = 'Auto-Sync: Dijeda';
    if (btnLabel) {
      btnLabel.textContent = 'Aktifkan Live';
    } else if (btn) {
      btn.textContent = 'Aktifkan Live';
    }
  }
}

function startProctoringAutoRefresh() {
  stopProctoringAutoRefreshOnly();
  if (!APP_STATE.proctoringAutoRefresh || !hasActiveStaffSession()) return;

  proctorPollTimerId = setInterval(() => {
    if (!hasActiveStaffSession()) {
      stopProctoringTimers();
      return;
    }
    if (
      APP_STATE.activeAdminTab === 'proctoring' &&
      APP_STATE.proctoringAutoRefresh &&
      !document.hidden &&
      isProctoringPanelVisible()
    ) {
      refreshProctoringDataNow(true);
    }
  }, PROCTOR_POLL_INTERVAL_MS);
}

function stopProctoringAutoRefreshOnly() {
  if (proctorPollTimerId) {
    clearInterval(proctorPollTimerId);
    proctorPollTimerId = null;
  }
}

function startProctoringLocalTicker() {
  if (proctorCountdownTimerId) {
    clearInterval(proctorCountdownTimerId);
  }
  proctorCountdownTimerId = setInterval(() => {
    if (!hasActiveStaffSession()) {
      stopProctoringTimers();
      return;
    }
    if (APP_STATE.activeAdminTab !== 'proctoring' || !isProctoringPanelVisible()) return;
    tickProctoringCountdowns();
  }, 1000);
}

export function stopProctoringTimers() {
  stopProctoringAutoRefreshOnly();
  if (proctorCountdownTimerId) {
    clearInterval(proctorCountdownTimerId);
    proctorCountdownTimerId = null;
  }
  invalidateInFlightProctorFetch();
}

export function toggleProctoringAutoRefresh() {
  ensureAdminStateDefaults();
  APP_STATE.proctoringAutoRefresh = !APP_STATE.proctoringAutoRefresh;
  syncProctoringAutoRefreshUI();

  if (APP_STATE.proctoringAutoRefresh) {
    startProctoringAutoRefresh();
    refreshProctoringDataNow(true);
  } else {
    stopProctoringAutoRefreshOnly();
  }
}

export async function refreshProctoringDataNow(silent = false, force = false) {
  ensureAdminStateDefaults();
  const shouldForce = force || !silent;
  if ((!shouldForce && isProctorFetching) || !hasActiveStaffSession()) return;
  isProctorFetching = true;
  const currentFetchSeq = ++proctorFetchSeq;

  const syncBtn = document.getElementById('btn-refresh-proctor-now');
  if (syncBtn && !silent) {
    syncBtn.disabled = true;
    syncBtn.classList.add('opacity-70');
  }

  try {
    const res = await runServer('getLiveProctoringSessions', APP_STATE.token, '');
    if (currentFetchSeq !== proctorFetchSeq) {
      return;
    }
    if (!res || res.success === false) {
      throw new Error((res && res.message) || 'Gagal mengambil data sesi aktif peserta.');
    }

    const fetchedAt = new Date();
    const fetchedAtMs = fetchedAt.getTime();
    const rawSessions = Array.isArray(res.sessions) ? res.sessions : [];
    APP_STATE.proctoringSessions = rawSessions.map(s => normalizeProctorSession(s, fetchedAtMs));

    if (Array.isArray(res.waitingSessions)) {
      APP_STATE.proctoringWaitingSessions = res.waitingSessions.map(s => normalizeWaitingSession(s, fetchedAtMs));
      APP_STATE.proctoringWaitingLoaded = true;
      APP_STATE.proctoringWaitingCount =
        typeof res.waitingCount === 'number' && Number.isFinite(res.waitingCount)
          ? toSafeNonNegativeInt(res.waitingCount, APP_STATE.proctoringWaitingSessions.length)
          : APP_STATE.proctoringWaitingSessions.length;
    } else if (typeof res.waitingCount === 'number' && Number.isFinite(res.waitingCount)) {
      const nextWaitingCount = toSafeNonNegativeInt(res.waitingCount, 0);
      APP_STATE.proctoringWaitingCount = nextWaitingCount;
      APP_STATE.proctoringWaitingLoaded = false;
      if (nextWaitingCount === 0) {
        APP_STATE.proctoringWaitingSessions = [];
      }
    }

    APP_STATE.proctoringLastFetchedAt = fetchedAt;

    const updatedLabel = document.getElementById('proctor-last-updated-label');
    if (updatedLabel) {
      updatedLabel.textContent = `Terakhir diperbarui: ${formatDateTimeWIB(fetchedAt)}`;
    }

    updateProctoringTabBadge();
    renderLiveProctoringTable();

    if (!silent) {
      showToast('Data Live Proctoring berhasil disinkronkan.', 'success');
    }
  } catch (err) {
    if (currentFetchSeq === proctorFetchSeq) {
      if (err?.isSessionExpired) return;
      console.error('[LiveProctoring] Gagal menyegarkan data:', err);
      if (!silent) {
        showToast('Gagal mengambil data Live Proctoring: ' + err.message, 'error');
      }
    }
  } finally {
    if (currentFetchSeq === proctorFetchSeq) {
      isProctorFetching = false;
      if (syncBtn) {
        syncBtn.disabled = false;
        syncBtn.classList.remove('opacity-70');
      }
    }
  }
}

function computeSessionRemainingSeconds(session) {
  if (session.expiresAt) {
    const endMs = new Date(session.expiresAt).getTime();
    if (!Number.isNaN(endMs)) {
      return Math.max(0, Math.floor((endMs - Date.now()) / 1000));
    }
  }
  if (typeof session.remainingSeconds === 'number' && Number.isFinite(session.remainingSeconds)) {
    const fetchedMs =
      typeof session._remainingFetchedAtMs === 'number'
        ? session._remainingFetchedAtMs
        : APP_STATE.proctoringLastFetchedAt
          ? APP_STATE.proctoringLastFetchedAt.getTime()
          : Date.now();
    const elapsedSec = Math.max(0, Math.floor((Date.now() - fetchedMs) / 1000));
    return Math.max(0, Math.floor(session.remainingSeconds - elapsedSec));
  }
  return 0;
}

function isSessionOnline(session) {
  if (!session.lastHeartbeatAt) return false;
  const lastMs = new Date(session.lastHeartbeatAt).getTime();
  if (Number.isNaN(lastMs)) return false;
  const diffSec = Math.floor((Date.now() - lastMs) / 1000);
  return diffSec <= PROCTOR_OFFLINE_THRESHOLD_SEC;
}

function formatLastSeenRelative(session) {
  if (!session.lastHeartbeatAt) return 'Belum ada sinyal';
  const lastMs = new Date(session.lastHeartbeatAt).getTime();
  if (Number.isNaN(lastMs)) return '-';
  const diffSec = Math.max(0, Math.floor((Date.now() - lastMs) / 1000));
  if (diffSec < 15) return 'Baru saja';
  if (diffSec < 60) return `${diffSec} dtk lalu`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} mnt lalu`;
  const hrs = Math.floor(mins / 60);
  return `${hrs} jam ${mins % 60} mnt lalu`;
}

function formatCompactSeconds(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  if (sec < 60) return `${sec} dtk`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} mnt ${s} dtk` : `${m} mnt`;
}

function getSessionItemTimings(session) {
  const questionLookup = {};
  const isSameExam =
    session.examId && APP_STATE.selectedExamId && session.examId === String(APP_STATE.selectedExamId);
  if (isSameExam) {
    (APP_STATE.adminData?.questions || []).forEach(q => {
      if (hasValidId(q.idSoal)) {
        questionLookup[String(q.idSoal)] = {
          nomorSoal: Number(q.nomorSoal) || 0,
          jenisSoal: q.jenisSoal || 'Pilihan Ganda',
          ambangWaktuDetik: Number(
            q.ambangWaktuDetik ?? q.ambangWaktu ?? q.ambang_waktu_detik ?? q.ambang_waktu ?? 0
          ) || 0
        };
      }
    });
  }

  if (Array.isArray(session.itemTimings) && session.itemTimings.length > 0) {
    return session.itemTimings
      .map((item, idx) => {
        const localMeta = questionLookup[String(item.idSoal)] || {};
        return {
          idSoal: String(item.idSoal ?? ''),
          nomorSoal: Number(item.nomorSoal) || localMeta.nomorSoal || idx + 1,
          jenisSoal: item.jenisSoal || localMeta.jenisSoal || 'Pilihan Ganda',
          ambangWaktuDetik: Number(
            item.ambangWaktuDetik ?? item.ambangWaktu ?? localMeta.ambangWaktuDetik ?? 0
          ) || 0,
          detik: Math.max(0, Math.round(Number(item.detik) || 0)),
          dijawab: Boolean(item.dijawab),
          jawaban: item.jawaban || ''
        };
      })
      .sort((a, b) => a.nomorSoal - b.nomorSoal);
  }

  const waktuMap = session.waktuPerSoal || {};
  return Object.entries(waktuMap)
    .map(([idSoal, sec], idx) => {
      const localMeta = questionLookup[String(idSoal)] || {};
      return {
        idSoal: String(idSoal),
        nomorSoal: localMeta.nomorSoal || idx + 1,
        jenisSoal: localMeta.jenisSoal || 'Pilihan Ganda',
        ambangWaktuDetik: Number(localMeta.ambangWaktuDetik) || 0,
        detik: Math.max(0, Math.round(Number(sec) || 0)),
        dijawab: true,
        jawaban: ''
      };
    })
    .sort((a, b) => a.nomorSoal - b.nomorSoal);
}

function evaluateSessionSpeeding(session) {
  const items = getSessionItemTimings(session);
  const answeredItems = items.filter(it => it.dijawab);
  const answeredCount = Math.max(toSafeNonNegativeInt(session.answeredCount, 0), answeredItems.length);

  const timedAnsweredItems = answeredItems.filter(it => it.detik > 0);
  const timedBaseItems =
    timedAnsweredItems.length > 0 ? timedAnsweredItems : items.filter(it => it.detik > 0);
  const timedCount = timedBaseItems.length;
  const totalTimedSec = timedBaseItems.reduce((sum, it) => sum + it.detik, 0);

  const avgSecPerItem = timedCount > 0 ? Math.round((totalTimedSec / timedCount) * 10) / 10 : 0;
  const fastItemsCount = timedAnsweredItems.filter(it => {
    const threshold = Number(it.ambangWaktuDetik) > 0 ? Number(it.ambangWaktuDetik) : SPEEDING_FAST_ITEM_SEC;
    return it.detik <= threshold;
  }).length;

  let level = 'normal';
  if (timedAnsweredItems.length >= SPEEDING_MIN_ANSWERED && totalTimedSec > 0) {
    const evalBaseCount = timedAnsweredItems.length;
    if (
      avgSecPerItem < SPEEDING_CRITICAL_AVG_SEC ||
      fastItemsCount >= Math.max(3, Math.ceil(evalBaseCount * 0.6))
    ) {
      level = 'critical';
    } else if (
      avgSecPerItem < SPEEDING_WARNING_AVG_SEC ||
      fastItemsCount >= Math.ceil(evalBaseCount * 0.4)
    ) {
      level = 'warning';
    }
  }

  return {
    isSpeeding: level !== 'normal',
    level,
    avgSecPerItem,
    totalTimedSec,
    fastItemsCount,
    answeredCount,
    timedCount,
    hasTimingData: timedCount > 0,
    items
  };
}

function filterSessionsByRole(sessions = []) {
  if (!isDosenRoleActive()) return sessions;

  const allowedExamIds = new Set(
    (APP_STATE.adminData.exams || []).map(ex => String(ex.idUjian ?? '').trim()).filter(Boolean)
  );
  const allowedExamCodes = new Set(
    (APP_STATE.adminData.exams || [])
      .map(ex => String(ex.kodeUjian || '').trim().toUpperCase())
      .filter(code => code && code !== '-')
  );

  return sessions.filter(s => {
    if (s.examId) return allowedExamIds.has(String(s.examId).trim());
    const code = String(s.examCode || '').trim().toUpperCase();
    return Boolean(code && code !== '-' && allowedExamCodes.has(code));
  });
}

function getRoleScopedProctoringSessions() {
  return filterSessionsByRole(APP_STATE.proctoringSessions || []);
}

function getRoleScopedWaitingSessions() {
  return filterSessionsByRole(APP_STATE.proctoringWaitingSessions || []);
}

function filterSessionsByExamScope(sessions = [], scopeVal = 'current') {
  const activeExamId = String(APP_STATE.selectedExamId || '').trim();
  const activeExamCode = String(APP_STATE.adminData?.config?.kodeUjian || '').trim().toUpperCase();

  return sessions.filter(s => {
    if (scopeVal === 'current') {
      if (!activeExamId && (!activeExamCode || activeExamCode === '-')) return false;
      if (activeExamId && s.examId) return s.examId === activeExamId;
      if (activeExamCode && activeExamCode !== '-' && s.examCode && s.examCode !== '-') {
        return String(s.examCode).toUpperCase() === activeExamCode;
      }
      return false;
    }
    return true;
  });
}

function updateQuestionsTabBadge() {
  const badge = document.getElementById('questions-tab-badge');
  if (!badge) return;
  const count = Array.isArray(APP_STATE.adminData?.questions)
    ? APP_STATE.adminData.questions.length
    : 0;
  badge.textContent = String(count);
}

function updateProctoringTabBadge() {
  const badge = document.getElementById('proctoring-tab-badge');
  if (!badge) return;
  const activeCount = getRoleScopedProctoringSessions().length;
  const waitingCount = APP_STATE.proctoringWaitingLoaded
    ? getRoleScopedWaitingSessions().length
    : toSafeNonNegativeInt(APP_STATE.proctoringWaitingCount, 0);

  if (waitingCount > 0) {
    badge.textContent = `${activeCount} (+${waitingCount})`;
    badge.title = `${activeCount} sesi berlangsung • ${waitingCount} peserta menunggu mulai`;
    badge.className = 'notion-pill px-2 py-0.5 bg-[#fceee6] text-[#793400] text-[11px] font-semibold shrink-0 tabular whitespace-nowrap';
  } else {
    badge.textContent = String(activeCount);
    badge.title = `${activeCount} sesi berlangsung`;
    badge.className = 'notion-pill px-2 py-0.5 bg-[#e7f6ea] text-[#116424] text-[11px] font-semibold shrink-0 tabular whitespace-nowrap';
  }
}

export function toggleProctorWaitingFilter() {
  const statusSelect = document.getElementById('filter-proctor-status');
  if (!statusSelect) return;
  statusSelect.value = statusSelect.value === 'waiting' ? 'all' : 'waiting';
  renderLiveProctoringTable();
}

export function renderLiveProctoringTable() {
  ensureAdminStateDefaults();
  const tbody = document.getElementById('admin-proctoring-tbody');
  const waitingTbody = document.getElementById('admin-proctoring-waiting-tbody');
  if (!tbody && !waitingTbody) return;
  if (tbody) bindProctoringTableActions(tbody);
  if (waitingTbody) bindProctoringTableActions(waitingTbody);

  const searchVal = (document.getElementById('filter-proctor-search')?.value || '').trim().toLowerCase();
  const scopeVal = document.getElementById('filter-proctor-exam-scope')?.value || 'current';
  const statusFilter = document.getElementById('filter-proctor-status')?.value || 'all';

  const scopedSessions = filterSessionsByExamScope(getRoleScopedProctoringSessions(), scopeVal);
  const scopedWaiting = filterSessionsByExamScope(getRoleScopedWaitingSessions(), scopeVal);
  const waitingKpiValue = APP_STATE.proctoringWaitingLoaded
    ? scopedWaiting.length
    : toSafeNonNegativeInt(APP_STATE.proctoringWaitingCount, 0);

  let onlineCount = 0;
  let disconnectedCount = 0;
  let flaggedCount = 0;
  let speedingCount = 0;

  scopedSessions.forEach(s => {
    if (isSessionOnline(s)) onlineCount++;
    else disconnectedCount++;
    if (Number(s.violationCount || 0) >= 1) flaggedCount++;
    if (evaluateSessionSpeeding(s).isSpeeding) speedingCount++;
  });

  const elTotal = document.getElementById('kpi-proctor-total');
  const elWaiting = document.getElementById('kpi-proctor-waiting');
  const elWaitingKpiCard = document.getElementById('kpi-proctor-waiting-card');
  const elOnline = document.getElementById('kpi-proctor-online');
  const elDisc = document.getElementById('kpi-proctor-disconnected');
  const elFlag = document.getElementById('kpi-proctor-flagged');
  const elSpeed = document.getElementById('kpi-proctor-speeding');

  if (elTotal) elTotal.textContent = String(scopedSessions.length);
  if (elWaiting) elWaiting.textContent = String(waitingKpiValue);
  if (elOnline) elOnline.textContent = String(onlineCount);
  if (elDisc) elDisc.textContent = String(disconnectedCount);
  if (elFlag) elFlag.textContent = String(flaggedCount);
  if (elSpeed) elSpeed.textContent = String(speedingCount);

  if (elWaitingKpiCard) {
    const isWaitingFocused = statusFilter === 'waiting';
    elWaitingKpiCard.className = isWaitingFocused
      ? 'notion-card p-5 text-left bg-[#fceee6] border-[#dd5b00]/60 transition-colors cursor-pointer'
      : 'notion-card p-5 text-left hover:border-[#dd5b00]/45 transition-colors cursor-pointer';
  }

  const activeCard = document.getElementById('proctor-active-card');
  const waitingCard = document.getElementById('proctor-waiting-card');
  const activeCountBadge = document.getElementById('proctor-active-count-badge');
  const waitingCountBadge = document.getElementById('proctor-waiting-count-badge');
  const waitingHeader = document.getElementById('proctor-waiting-card-header');

  if (activeCard) activeCard.classList.toggle('hidden', statusFilter === 'waiting');
  if (waitingCard) {
    const hideWaiting = ['online', 'disconnected', 'flagged', 'speeding'].includes(statusFilter);
    waitingCard.classList.toggle('hidden', hideWaiting);
  }
  if (activeCountBadge) activeCountBadge.textContent = String(scopedSessions.length);
  if (waitingCountBadge) {
    waitingCountBadge.textContent = String(waitingKpiValue);
    waitingCountBadge.className = waitingKpiValue > 0
      ? 'notion-pill px-2.5 py-0.5 bg-[#fceee6] text-[#793400] tabular'
      : 'notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] tabular';
  }
  if (waitingHeader) {
    waitingHeader.className = waitingKpiValue > 0
      ? 'px-6 py-3.5 border-b border-[#efefef] bg-[#fceee6]/55 flex flex-wrap items-center justify-between gap-2'
      : 'px-6 py-3.5 border-b border-[#efefef] flex flex-wrap items-center justify-between gap-2';
  }

  // 1. Render Tabel Sesi Berlangsung
  if (tbody && statusFilter !== 'waiting') {
    const filteredSessions = scopedSessions.filter(s => {
      const online = isSessionOnline(s);
      const violations = Number(s.violationCount || 0);
      const speedInfo = evaluateSessionSpeeding(s);

      if (statusFilter === 'online' && !online) return false;
      if (statusFilter === 'disconnected' && online) return false;
      if (statusFilter === 'flagged' && violations < 1) return false;
      if (statusFilter === 'speeding' && !speedInfo.isSpeeding) return false;

      if (searchVal) {
        const hay = `${s.studentName} ${s.studentNim} ${s.studentClass} ${s.examCode} ${s.examMapel}`.toLowerCase();
        if (!hay.includes(searchVal)) return false;
      }
      return true;
    });

    if (filteredSessions.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="7" class="py-10 px-4 text-center text-[#615d59]">
            <div class="max-w-md mx-auto space-y-1">
              <p class="font-medium text-[#000000]">Tidak ada sesi ujian aktif yang cocok dengan filter saat ini.</p>
              <p class="text-[13px]">Peserta yang sedang mengerjakan ujian akan tampil secara otomatis di tabel ini.</p>
            </div>
          </td>
        </tr>
      `;
    } else {
      tbody.innerHTML = filteredSessions
        .map(session => {
          const online = isSessionOnline(session);
          const remainingSec = computeSessionRemainingSeconds(session);
          const answered = session.answeredCount;
          const totalQ = Math.max(1, session.totalQuestions);
          const pct = Math.min(100, Math.round((answered / totalQ) * 100));
          const extraMins = session.extraMinutes;
          const violations = session.violationCount;
          const isUrgentTime = remainingSec > 0 && remainingSec <= 300;
          const isExpiredTime = remainingSec <= 0;

          const connBadge = online
            ? `<span class="notion-pill px-2.5 py-0.5 bg-[#1aae39]/10 text-[#000000] border border-[#1aae39]/30 inline-flex items-center gap-1.5">
                 <span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> Online
               </span>`
            : `<span class="notion-pill px-2.5 py-0.5 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5">
                 <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> Terputus / Idle
               </span>`;

          const timerClass = isExpiredTime
            ? 'text-[#793400] font-semibold'
            : isUrgentTime
              ? 'text-[#dd5b00] font-bold'
              : 'text-[#000000] font-semibold';

          const timerLabel = isExpiredTime ? '00:00:00 (Habis)' : formatDurationHMS(remainingSec);

          const extraBadge =
            extraMins > 0
              ? `<div class="mt-1">
                   <span title="${escapeHtml(session.extraTimeReason || 'Tambahan waktu dari pengawas')}"
                     class="notion-pill px-2 py-0.5 bg-[#0075de]/10 text-[#0075de] border border-[#0075de]/25 text-[11px] inline-block">
                     +${extraMins} mnt ekstra
                   </span>
                 </div>`
              : '';

          const violationBadge =
            violations > 0
              ? `<button type="button" data-action="violation-log" data-id="${escapeHtml(session.sessionId)}"
                   title="Klik untuk melihat kronologi pelanggaran tab"
                   class="notion-pill px-2.5 py-1 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 hover:bg-[#dd5b00]/20 inline-flex items-center gap-1.5 transition-colors">
                   <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span>
                   <span>${violations}x Tab</span>
                 </button>`
              : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">0x Aman</span>`;

          const speedInfo = evaluateSessionSpeeding(session);
          const speedBadgeHtml = speedInfo.isSpeeding
            ? `<button type="button" data-action="item-timing" data-id="${escapeHtml(session.sessionId)}"
                 title="Klik untuk melihat rincian waktu pengerjaan per soal"
                 class="mt-1.5 notion-pill px-2.5 py-0.5 ${
                   speedInfo.level === 'critical'
                     ? 'bg-[#dd5b00]/15 text-[#793400] border border-[#dd5b00]/40 font-bold'
                     : 'bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 font-semibold'
                 } hover:bg-[#dd5b00]/25 inline-flex items-center gap-1.5 text-[11.5px] transition-colors">
                 <span class="w-2 h-2 rounded-full bg-[#dd5b00] animate-pulse"></span>
                 <span>Speeding • ~${speedInfo.avgSecPerItem} dtk/soal</span>
               </button>`
            : speedInfo.hasTimingData
              ? `<button type="button" data-action="item-timing" data-id="${escapeHtml(session.sessionId)}"
                   title="Klik untuk melihat rincian waktu pengerjaan per soal"
                   class="mt-1.5 notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] hover:border-[#0075de]/40 hover:text-[#0075de] inline-flex items-center gap-1 text-[11.5px] transition-colors">
                   <span>⏱ ~${speedInfo.avgSecPerItem} dtk/soal</span>
                 </button>`
              : '';

          return `
            <tr class="hover:bg-[#f6f5f4]/60 transition-colors">
              <td class="py-3.5 px-4 align-top">
                <div class="font-semibold text-[#000000]">${escapeHtml(session.studentName)}</div>
                <div class="text-[12.5px] text-[#615d59] mt-0.5">
                  ${session.studentNim ? `<span class="font-mono">${escapeHtml(session.studentNim)}</span> • ` : ''}
                  <span>${escapeHtml(session.studentClass)}</span>
                </div>
              </td>
              <td class="py-3.5 px-4 align-top">
                <span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#0075de] border border-[#e6e6e6] font-mono">
                  ${escapeHtml(session.examCode)}
                </span>
                <div class="text-[12.5px] text-[#31302e] mt-1 line-clamp-1">${escapeHtml(session.examMapel)}</div>
              </td>
              <td class="py-3.5 px-4 align-top">
                ${connBadge}
                <div class="text-[11.5px] text-[#615d59] mt-1">${escapeHtml(formatLastSeenRelative(session))}</div>
              </td>
              <td class="py-3.5 px-4 align-top min-w-[140px]">
                <div class="flex items-center justify-between text-[12.5px] mb-1">
                  <span class="font-semibold text-[#000000]">${answered}/${totalQ} Soal</span>
                  <span class="text-[#615d59]">${pct}%</span>
                </div>
                <div class="w-full h-2 bg-[#f6f5f4] rounded-full overflow-hidden border border-[#e6e6e6]">
                  <div class="h-full bg-[#0075de] rounded-full transition-all duration-300" style="width: ${pct}%"></div>
                </div>
                ${speedBadgeHtml}
              </td>
              <td class="py-3.5 px-4 align-top whitespace-nowrap">
                <div data-proctor-timer="${escapeHtml(session.sessionId)}" class="font-mono text-[14px] ${timerClass}">
                  ${timerLabel}
                </div>
                ${extraBadge}
              </td>
              <td class="py-3.5 px-4 align-top whitespace-nowrap">
                ${violationBadge}
              </td>
              <td class="py-3.5 px-4 align-top text-right whitespace-nowrap">
                <div class="inline-flex items-center justify-end gap-1.5">
                  <button type="button" data-action="add-time" data-id="${escapeHtml(session.sessionId)}"
                    title="Berikan tambahan waktu ujian untuk peserta ini"
                    class="notion-btn-utility min-h-[36px] px-2.5 py-1 text-[12.5px] font-semibold text-[#0075de] border-[#0075de]/30 hover:bg-[#0075de]/10">
                    + Waktu
                  </button>
                  <button type="button" data-action="reset-session" data-id="${escapeHtml(session.sessionId)}"
                    title="Reset sesi aktif peserta agar dapat mengulang ujian"
                    class="notion-btn-utility min-h-[36px] px-2.5 py-1 text-[12.5px] text-[#31302e]">
                    Reset
                  </button>
                  <button type="button" data-action="force-finish" data-id="${escapeHtml(session.sessionId)}"
                    title="Paksa selesaikan ujian peserta sekarang dan hitung nilai"
                    class="notion-btn-utility min-h-[36px] px-2.5 py-1 text-[12.5px] text-[#793400] hover:bg-[#dd5b00]/10">
                    Paksa Selesai
                  </button>
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }
  }

  // 2. Render Tabel Peserta Menunggu Mulai (MENUNGGU_MULAI)
  if (waitingTbody && !['online', 'disconnected', 'flagged', 'speeding'].includes(statusFilter)) {
    const filteredWaiting = scopedWaiting.filter(s => {
      if (!searchVal) return true;
      const hay = `${s.studentName} ${s.studentNim} ${s.studentClass} ${s.examCode} ${s.examMapel}`.toLowerCase();
      return hay.includes(searchVal);
    });

    if (filteredWaiting.length === 0) {
      const emptyMsg = !APP_STATE.proctoringWaitingLoaded && waitingKpiValue > 0
        ? `Terdapat ${waitingKpiValue} peserta menunggu mulai, tetapi daftar detail belum diterima dari server. Klik Sinkronkan.`
        : scopedWaiting.length === 0
          ? 'Tidak ada peserta yang sedang menunggu di gerbang pra-ujian.'
          : 'Tidak ada peserta menunggu mulai yang cocok dengan kata kunci pencarian.';
      waitingTbody.innerHTML = `
        <tr>
          <td colspan="5" class="py-7 px-4 text-center text-[13.5px] text-[#615d59]">${emptyMsg}</td>
        </tr>
      `;
    } else {
      waitingTbody.innerHTML = filteredWaiting
        .map(session => {
          const elapsed = formatWaitingElapsed(session.createdAt);
          const elapsedBadgeClass = elapsed.isStale
            ? 'notion-pill px-2 py-0.5 bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30 text-[11.5px] tabular inline-block mt-1'
            : 'text-[11.5px] text-[#615d59] tabular block mt-1';
          const elapsedTitle = elapsed.isStale
            ? 'Tertahan >= 5 menit. Klik Reset Sesi jika peserta menutup browser.'
            : '';

          return `
            <tr class="hover:bg-[#f6f5f4]/60 transition-colors">
              <td class="py-3.5 px-4 align-top">
                <div class="font-semibold text-[#000000]">${escapeHtml(session.studentName)}</div>
                <div class="text-[12.5px] text-[#615d59] mt-0.5">
                  ${session.studentNim ? `<span class="font-mono">${escapeHtml(session.studentNim)}</span> • ` : ''}
                  <span>${escapeHtml(session.studentClass)}</span>
                </div>
              </td>
              <td class="py-3.5 px-4 align-top">
                <span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#0075de] border border-[#e6e6e6] font-mono">
                  ${escapeHtml(session.examCode)}
                </span>
                <div class="text-[12.5px] text-[#31302e] mt-1 line-clamp-1">${escapeHtml(session.examMapel)}</div>
              </td>
              <td class="py-3.5 px-4 align-top whitespace-nowrap">
                <span class="notion-pill px-2.5 py-0.5 bg-[#e8f3fc] text-[#213183] border border-[#62aef0]/40 inline-flex items-center gap-1.5">
                  <span class="w-2 h-2 rounded-full bg-[#0075de]"></span> Menunggu Mulai
                </span>
                ${session.totalQuestions > 0 ? `<div class="text-[11.5px] text-[#615d59] mt-1">${session.totalQuestions} soal disiapkan</div>` : ''}
              </td>
              <td class="py-3.5 px-4 align-top whitespace-nowrap">
                <div class="text-[13px] text-[#31302e] tabular">${escapeHtml(formatDateTimeWIB(session.createdAt))}</div>
                <span data-waiting-since="${escapeHtml(session.sessionId)}" title="${escapeHtml(elapsedTitle)}" class="${elapsedBadgeClass}">
                  ${escapeHtml(elapsed.label)}
                </span>
              </td>
              <td class="py-3.5 px-4 align-top text-right whitespace-nowrap">
                <button type="button" data-action="reset-session" data-id="${escapeHtml(session.sessionId)}"
                  ${!session.sessionId ? 'disabled' : ''}
                  title="Hapus sesi menunggu mulai agar peserta dapat login ulang atau ganti perangkat"
                  class="notion-btn-utility min-h-[36px] px-3 py-1 text-[12.5px] font-semibold text-[#793400] border-[#dd5b00]/30 hover:bg-[#fceee6] disabled:opacity-40">
                  Reset Sesi
                </button>
              </td>
            </tr>
          `;
        })
        .join('');
    }
  }
}

function tickProctoringCountdowns() {
  const hasCssEscape = typeof CSS !== 'undefined' && typeof CSS.escape === 'function';
  const esc = id => (hasCssEscape ? CSS.escape(id) : String(id).replace(/["\\]/g, '\\$&'));

  const tbody = document.getElementById('admin-proctoring-tbody');
  if (tbody && Array.isArray(APP_STATE.proctoringSessions) && APP_STATE.proctoringSessions.length > 0) {
    APP_STATE.proctoringSessions.forEach(session => {
      if (!session.sessionId) return;
      const timerEl = tbody.querySelector(`[data-proctor-timer="${esc(session.sessionId)}"]`);
      if (!timerEl) return;

      const remainingSec = computeSessionRemainingSeconds(session);
      if (remainingSec <= 0) {
        timerEl.textContent = '00:00:00 (Habis)';
        timerEl.className = 'font-mono text-[14px] text-[#793400] font-semibold';
      } else if (remainingSec <= 300) {
        timerEl.textContent = formatDurationHMS(remainingSec);
        timerEl.className = 'font-mono text-[14px] text-[#dd5b00] font-bold';
      } else {
        timerEl.textContent = formatDurationHMS(remainingSec);
        timerEl.className = 'font-mono text-[14px] text-[#000000] font-semibold';
      }
    });
  }

  const waitingTbody = document.getElementById('admin-proctoring-waiting-tbody');
  if (waitingTbody && Array.isArray(APP_STATE.proctoringWaitingSessions) && APP_STATE.proctoringWaitingSessions.length > 0) {
    APP_STATE.proctoringWaitingSessions.forEach(session => {
      if (!session.sessionId) return;
      const elapsedEl = waitingTbody.querySelector(`[data-waiting-since="${esc(session.sessionId)}"]`);
      if (!elapsedEl) return;

      const elapsed = formatWaitingElapsed(session.createdAt);
      elapsedEl.textContent = elapsed.label;
      elapsedEl.className = elapsed.isStale
        ? 'notion-pill px-2 py-0.5 bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30 text-[11.5px] tabular inline-block mt-1'
        : 'text-[11.5px] text-[#615d59] tabular block mt-1';
      elapsedEl.title = elapsed.isStale
        ? 'Tertahan >= 5 menit. Klik Reset Sesi jika peserta menutup browser.'
        : '';
    });
  }
}

// -------------------------------------------------------------------------
// MODAL TAMBAH WAKTU EKSTRA PER PESERTA & INTERVENSI SESI
// -------------------------------------------------------------------------
export function openAddExtraTimeModal(sessionId) {
  const session = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === String(sessionId));
  if (!session) {
    showToast('Sesi peserta tidak ditemukan atau sudah selesai.', 'warning');
    return;
  }

  const modal = document.getElementById('modal-add-extra-time');
  const idInput = document.getElementById('extra-time-session-id');
  const nameEl = document.getElementById('extra-time-student-name');
  const metaEl = document.getElementById('extra-time-student-meta');
  const remEl = document.getElementById('extra-time-current-remaining');
  const minInput = document.getElementById('extra-time-minutes');
  const reasonInput = document.getElementById('extra-time-reason');

  const remainingSec = computeSessionRemainingSeconds(session);
  const extraExisting = Number(session.extraMinutes || 0);

  if (idInput) idInput.value = session.sessionId;
  if (nameEl) nameEl.textContent = session.studentName;
  if (metaEl) {
    metaEl.textContent = `${session.studentClass} • [${session.examCode}] ${session.examMapel}${
      extraExisting > 0 ? ` (Sudah ditambah +${extraExisting} mnt)` : ''
    }`;
  }
  if (remEl) remEl.textContent = formatDurationHMS(remainingSec);
  if (minInput) minInput.value = '10';
  if (reasonInput) reasonInput.value = session.extraTimeReason || '';

  modal?.classList.remove('hidden');
  setTimeout(() => minInput?.focus(), 60);
}

export function closeAddExtraTimeModal() {
  document.getElementById('modal-add-extra-time')?.classList.add('hidden');
}

export function setExtraTimePreset(minutes) {
  const minInput = document.getElementById('extra-time-minutes');
  if (minInput) {
    minInput.value = String(minutes);
    minInput.focus();
  }
}

export async function handleAddExtraTimeSubmit(e) {
  e.preventDefault();
  const sessionId = (document.getElementById('extra-time-session-id')?.value || '').trim();
  const rawMinutes = (document.getElementById('extra-time-minutes')?.value || '').trim();
  const extraMinutes = Number(rawMinutes);
  const reason = (document.getElementById('extra-time-reason')?.value || '').trim();

  if (!sessionId) {
    showToast('ID sesi peserta tidak valid.', 'error');
    return;
  }
  if (!rawMinutes || !Number.isInteger(extraMinutes) || extraMinutes < 1 || extraMinutes > 180) {
    showToast('Durasi tambahan harus bilangan bulat antara 1 hingga 180 menit.', 'warning');
    return;
  }

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runWithMutationGuard(`addTime:${sessionId}`, submitBtn, async () => {
    showLoader(`Menambahkan +${extraMinutes} menit waktu ekstra...`);
    try {
      const res = await runServer('addExtraTimeToSession', APP_STATE.token, sessionId, extraMinutes, reason);
      hideLoader();
      if (!res || res.success === false) {
        showToast((res && res.message) || 'Gagal menambahkan waktu ekstra.', 'error');
        return;
      }

      invalidateInFlightProctorFetch();
      const nowMs = Date.now();
      const idx = APP_STATE.proctoringSessions.findIndex(s => s.sessionId === String(sessionId));
      if (idx !== -1) {
        const cur = APP_STATE.proctoringSessions[idx];
        if (res.session) {
          const s = res.session;
          const serverExpires = s.expiresAt || s.waktuBerakhir || s.expires_at || s.end_time || null;
          const hasServerRem =
            (s.remainingSeconds !== undefined && s.remainingSeconds !== null && s.remainingSeconds !== '') ||
            (s.remaining_seconds !== undefined && s.remaining_seconds !== null && s.remaining_seconds !== '');
          const serverExtraMins = s.extraMinutes ?? s.tambahanMenit ?? s.extra_minutes;
          const serverExtraReason = s.extraTimeReason ?? s.alasanTambahanWaktu ?? s.extra_time_reason;
          const serverViolCount = s.violationCount ?? s.jumlahPelanggaran ?? s.violation_count ?? s.jumlah_pelanggaran;
          const serverViolLogs = s.violationLogs ?? s.logPelanggaran ?? s.violation_logs ?? s.log_pelanggaran;
          const serverWaktu = s.waktuPerSoal ?? s.waktu_per_soal;
          const serverItemTimings = s.itemTimings ?? s.item_timings;

          const merged = { ...cur, ...s };
          if (serverExpires) merged.expiresAt = serverExpires;
          if (hasServerRem) {
            const newRem = Math.max(0, Number(s.remainingSeconds ?? s.remaining_seconds));
            if (Number.isFinite(newRem)) {
              merged.remainingSeconds = newRem;
              if (!serverExpires) {
                merged.expiresAt = new Date(nowMs + newRem * 1000).toISOString();
              }
            }
          }
          if (serverExtraMins !== undefined && serverExtraMins !== null && serverExtraMins !== '') {
            merged.extraMinutes = serverExtraMins;
          }
          if (serverExtraReason !== undefined && serverExtraReason !== null) {
            merged.extraTimeReason = serverExtraReason;
          }
          if (serverViolCount !== undefined && serverViolCount !== null && serverViolCount !== '') {
            merged.violationCount = serverViolCount;
          }
          if (
            serverViolLogs === undefined ||
            serverViolLogs === null ||
            (Array.isArray(serverViolLogs) && serverViolLogs.length === 0 && Array.isArray(cur.violationLogs) && cur.violationLogs.length > 0)
          ) {
            merged.violationLogs = cur.violationLogs;
          } else {
            merged.violationLogs = serverViolLogs;
          }
          if (
            serverWaktu === undefined ||
            serverWaktu === null ||
            (typeof serverWaktu === 'object' && !Array.isArray(serverWaktu) && Object.keys(serverWaktu).length === 0 && cur.waktuPerSoal && Object.keys(cur.waktuPerSoal).length > 0)
          ) {
            merged.waktuPerSoal = cur.waktuPerSoal;
          } else {
            merged.waktuPerSoal = serverWaktu;
          }
          const parsedServerItemTimings = parseJsonSafe(serverItemTimings, null);
          if (
            (!Array.isArray(parsedServerItemTimings) || parsedServerItemTimings.length === 0) &&
            Array.isArray(cur.itemTimings) &&
            cur.itemTimings.length > 0
          ) {
            merged.itemTimings = cur.itemTimings;
          } else if (Array.isArray(parsedServerItemTimings)) {
            merged.itemTimings = parsedServerItemTimings;
          }
          APP_STATE.proctoringSessions[idx] = normalizeProctorSession(merged, nowMs);
        } else {
          const currentRemainingSec = computeSessionRemainingSeconds(cur);
          const updatedRemainingSec = currentRemainingSec + extraMinutes * 60;
          APP_STATE.proctoringSessions[idx] = {
            ...cur,
            expiresAt: new Date(nowMs + updatedRemainingSec * 1000).toISOString(),
            remainingSeconds: updatedRemainingSec,
            _remainingFetchedAtMs: nowMs,
            extraMinutes: Number(cur.extraMinutes || 0) + extraMinutes,
            extraTimeReason: reason || cur.extraTimeReason || ''
          };
        }
      }

      closeAddExtraTimeModal();
      renderLiveProctoringTable();
      const targetName = idx !== -1 ? APP_STATE.proctoringSessions[idx].studentName : 'peserta';
      showToast(res.message || `Berhasil menambahkan +${extraMinutes} menit untuk ${targetName}.`, 'success');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menambahkan waktu ekstra: ' + err.message, 'error');
    }
  });
}

export async function handleForceFinishSession(sessionId) {
  if (!sessionId) return;
  const lockKey = `forceFinish:${sessionId}`;
  if (isMutationLocked(lockKey)) return;

  const session = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === String(sessionId));
  const label = session ? `${session.studentName} (${session.examCode})` : sessionId;

  const confirmed = window.confirm(
    `Paksa selesaikan ujian untuk ${label}?\n\nSistem akan langsung mengunci ujian peserta dan menghitung nilai akhir berdasarkan jawaban terakhir yang tersimpan.`
  );
  if (!confirmed) return;

  await runWithMutationGuard(lockKey, null, async () => {
    showLoader('Menyelesaikan sesi ujian peserta...');
    try {
      const res = await runServer('forceFinishStudentSession', APP_STATE.token, sessionId);
      if (!res || res.success === false) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menyelesaikan sesi ujian peserta.', 'error');
        return;
      }

      invalidateInFlightProctorFetch();
      APP_STATE.proctoringSessions = APP_STATE.proctoringSessions.filter(
        s => s.sessionId !== String(sessionId)
      );
      updateQuestionsTabBadge();
      updateProctoringTabBadge();
      renderLiveProctoringTable();
      await refreshDashboardAfterMutation(res.message || `Sesi ujian ${label} berhasil diselesaikan.`);
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menyelesaikan sesi ujian peserta: ' + err.message, 'error');
    }
  });
}

export async function handleResetStudentSessionFromProctor(sessionId) {
  const targetId = String(sessionId ?? '').trim();
  if (!targetId) return;
  const lockKey = `resetSession:${targetId}`;
  if (isMutationLocked(lockKey)) return;

  const activeSession = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === targetId);
  const waitingSession = !activeSession
    ? (APP_STATE.proctoringWaitingSessions || []).find(s => s.sessionId === targetId)
    : null;
  const session = activeSession || waitingSession;
  const isWaiting = Boolean(waitingSession);
  const label = session ? `${session.studentName} (${session.examCode})` : targetId;

  const confirmText = isWaiting
    ? `Reset sesi MENUNGGU MULAI untuk ${label}?\n\nSesi pra-ujian akan dihapus sehingga peserta dapat login ulang atau mengganti perangkat tanpa terblokir.`
    : `Reset sesi ujian aktif untuk ${label}?\n\nSesi berjalan akan dihapus sehingga peserta dapat masuk ulang dan memulai ujian dari awal.`;

  if (!window.confirm(confirmText)) return;

  await runWithMutationGuard(lockKey, null, async () => {
    showLoader('Mereset sesi ujian peserta...');
    try {
      const res = await runServer('resetStudentExamSession', APP_STATE.token, targetId);
      hideLoader();
      if (!res || res.success === false) {
        showToast((res && res.message) || 'Gagal mereset sesi ujian peserta.', 'error');
        return;
      }

      invalidateInFlightProctorFetch();
      APP_STATE.proctoringSessions = (APP_STATE.proctoringSessions || []).filter(s => s.sessionId !== targetId);
      APP_STATE.proctoringWaitingSessions = (APP_STATE.proctoringWaitingSessions || []).filter(s => s.sessionId !== targetId);
      if (isWaiting && typeof APP_STATE.proctoringWaitingCount === 'number') {
        APP_STATE.proctoringWaitingCount = Math.max(0, APP_STATE.proctoringWaitingCount - 1);
      }
      updateProctoringTabBadge();
      renderLiveProctoringTable();
      showToast(res.message || `Sesi ujian ${label} berhasil direset.`, 'success');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal mereset sesi ujian peserta: ' + err.message, 'error');
    }
  });
}

export function openProctorViolationLogModal(sessionId) {
  const session = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === String(sessionId));
  if (!session) {
    showToast('Data log pelanggaran sesi aktif tidak ditemukan.', 'warning');
    return;
  }

  const totalBadge = document.getElementById('vlog-modal-total-badge');
  const studentInfo = document.getElementById('vlog-modal-student-info');
  const body = document.getElementById('vlog-modal-body');

  if (totalBadge) totalBadge.textContent = `${session.violationCount}x`;
  if (studentInfo) {
    studentInfo.textContent = `${session.studentName} • ${session.studentClass} • [${session.examCode}] ${session.examMapel}`;
  }

  if (body) {
    if (!session.violationLogs || session.violationLogs.length === 0) {
      body.innerHTML =
        session.violationCount > 0
          ? `<div class="p-4 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[14px] text-[#31302e]">
               Tercatat <strong>${session.violationCount} kali</strong> perpindahan tab/jendela selama ujian berlangsung.
             </div>`
          : `<div class="p-4 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[14px] text-[#615d59]">
               Tidak ada pelanggaran aktivitas tab yang tercatat untuk peserta ini.
             </div>`;
    } else {
      body.innerHTML = session.violationLogs
        .map((item, idx) => {
          const entry =
            typeof item === 'string'
              ? { reason: item }
              : item && typeof item === 'object'
                ? item
                : {};
          const ts = formatDateTimeWIB(entry.timestamp || entry.timestampIso || entry.waktu || entry.created_at);
          const reason = entry.reason || entry.jenis || 'Meninggalkan tab / jendela ujian';
          const detail = entry.detail || entry.keterangan || '';
          return `
            <div class="flex items-start gap-3 p-3.5 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6]">
              <span class="w-6 h-6 rounded-full bg-[#dd5b00]/15 text-[#793400] text-[12px] font-bold flex items-center justify-center shrink-0 mt-0.5">
                ${idx + 1}
              </span>
              <div class="min-w-0 flex-1">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <strong class="text-[14px] font-semibold text-[#000000]">${escapeHtml(reason)}</strong>
                  <span class="text-[12px] font-mono text-[#615d59]">${escapeHtml(ts)}</span>
                </div>
                ${detail ? `<p class="text-[13px] text-[#31302e] mt-1">${escapeHtml(detail)}</p>` : ''}
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  document.getElementById('modal-violation-log')?.classList.remove('hidden');
}

export function closeViolationLogModal() {
  document.getElementById('modal-violation-log')?.classList.add('hidden');
  const bodyEl = document.getElementById('vlog-modal-body');
  if (bodyEl) bodyEl.innerHTML = '';
}

export function openProctorItemTimingModal(sessionId) {
  const session = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === String(sessionId));
  if (!session) {
    showToast('Data sesi peserta tidak ditemukan atau sudah selesai.', 'warning');
    return;
  }

  const speedInfo = evaluateSessionSpeeding(session);
  const badgeEl = document.getElementById('item-timing-speed-badge');
  const studentInfoEl = document.getElementById('item-timing-student-info');
  const summaryEl = document.getElementById('item-timing-summary-bar');
  const bodyEl = document.getElementById('item-timing-modal-body');

  if (badgeEl) {
    if (speedInfo.isSpeeding) {
      badgeEl.textContent = speedInfo.level === 'critical' ? 'Speeding Kritis' : 'Terlalu Cepat';
      badgeEl.className =
        'notion-pill px-2.5 py-0.5 bg-[#dd5b00]/15 text-[#793400] border border-[#dd5b00]/40 font-semibold';
    } else {
      badgeEl.textContent = 'Tempo Normal';
      badgeEl.className =
        'notion-pill px-2.5 py-0.5 bg-[#1aae39]/10 text-[#000000] border border-[#1aae39]/30 font-semibold';
    }
  }

  if (studentInfoEl) {
    studentInfoEl.textContent = `${session.studentName} • ${session.studentClass} • [${session.examCode}] ${session.examMapel}`;
  }

  if (summaryEl) {
    const hasCustomThreshold = (speedInfo.items || []).some(it => Number(it.ambangWaktuDetik) > 0);
    const fastLabel = hasCustomThreshold
      ? 'Jawaban Kilat (&le;ambang soal)'
      : `Jawaban Kilat (&le;${SPEEDING_FAST_ITEM_SEC} dtk)`;
    summaryEl.innerHTML = `
      <span class="bg-white border border-[#e6e6e6] px-3 py-1 rounded-[8px] text-[#31302e]">
        Rata-rata: <strong class="text-[#000000]">${speedInfo.hasTimingData ? `${speedInfo.avgSecPerItem} dtk/soal` : '-'}</strong>
      </span>
      <span class="bg-white border border-[#e6e6e6] px-3 py-1 rounded-[8px] text-[#31302e]">
        Total Tercatat: <strong class="text-[#000000]">${escapeHtml(formatCompactSeconds(speedInfo.totalTimedSec))}</strong>
      </span>
      <span class="bg-white border border-[#e6e6e6] px-3 py-1 rounded-[8px] text-[#31302e]">
        ${fastLabel}: <strong class="${
          speedInfo.fastItemsCount > 0 ? 'text-[#793400]' : 'text-[#000000]'
        }">${speedInfo.fastItemsCount} butir</strong>
      </span>
    `;
  }

  if (bodyEl) {
    if (!speedInfo.items || speedInfo.items.length === 0) {
      bodyEl.innerHTML = `
        <div class="p-4 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[14px] text-[#615d59]">
          Belum ada catatan durasi pengerjaan per soal untuk sesi ini (menunggu sinkronisasi berikutnya dari perangkat peserta).
        </div>
      `;
    } else {
      const maxSec = speedInfo.items.reduce((max, it) => Math.max(max, it.detik), 30);
      bodyEl.innerHTML = speedInfo.items
        .map(it => {
          const threshold = Number(it.ambangWaktuDetik) > 0 ? Number(it.ambangWaktuDetik) : SPEEDING_FAST_ITEM_SEC;
          const isFast = it.dijawab && it.detik > 0 && it.detik <= threshold;
          const isWarn = it.dijawab && it.detik > threshold && it.detik < SPEEDING_WARNING_AVG_SEC;
          const barPct = Math.min(100, Math.max(4, Math.round((it.detik / maxSec) * 100)));
          const barColor = isFast ? 'bg-[#dd5b00]' : isWarn ? 'bg-[#62aef0]' : 'bg-[#1aae39]';

          return `
            <div class="p-3.5 rounded-[8px] bg-[#f6f5f4] border ${
              isFast ? 'border-[#dd5b00]/40' : 'border-[#e6e6e6]'
            } space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="font-semibold text-[14px] text-[#000000]">Soal No. ${it.nomorSoal}</span>
                  <span class="notion-pill px-2 py-0.5 bg-white text-[#615d59] border border-[#e6e6e6] text-[11.5px]">
                    ${escapeHtml(it.jenisSoal)}
                  </span>
                  ${
                    it.dijawab
                      ? `<span class="notion-pill px-2 py-0.5 bg-[#1aae39]/10 text-[#000000] border border-[#1aae39]/30 text-[11.5px]">Dijawab</span>`
                      : `<span class="notion-pill px-2 py-0.5 bg-white text-[#615d59] border border-[#e6e6e6] text-[11.5px]">Belum Dijawab</span>`
                  }
                  ${
                    isFast
                      ? `<span class="notion-pill px-2 py-0.5 bg-[#dd5b00]/15 text-[#793400] border border-[#dd5b00]/30 text-[11.5px] font-semibold">Terlalu Cepat</span>`
                      : ''
                  }
                </div>
                <span class="font-mono text-[13.5px] font-semibold ${
                  isFast ? 'text-[#793400]' : 'text-[#000000]'
                }">
                  ${escapeHtml(formatCompactSeconds(it.detik))}
                </span>
              </div>
              <div class="w-full h-1.5 bg-white rounded-full overflow-hidden border border-[#e6e6e6]">
                <div class="h-full ${barColor} rounded-full" style="width: ${barPct}%"></div>
              </div>
            </div>
          `;
        })
        .join('');
    }
  }

  document.getElementById('modal-proctor-item-timing')?.classList.remove('hidden');
}

export function closeProctorItemTimingModal() {
  document.getElementById('modal-proctor-item-timing')?.classList.add('hidden');
}

// -------------------------------------------------------------------------
// PENGATURAN UJIAN & KEAMANAN ADMIN
// -------------------------------------------------------------------------
export function populateAdminConfigForm() {
  const cfg = APP_STATE.adminData?.config || {};
  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  setVal('cfg-jenis-ujian', cfg.jenisUjian || '');
  setVal('cfg-nama-mapel', cfg.namaMapel || '');
  setVal('cfg-nama-univ', cfg.namaUniversitas || cfg.namaUniv || '');
  setVal('cfg-nama-kelas', cfg.namaKelas || '');
  const rawKkm = cfg.kkm;
  const safeKkm = rawKkm === null || rawKkm === undefined || String(rawKkm).trim() === ''
    ? 70
    : (Number.isFinite(Number(rawKkm)) ? Number(rawKkm) : 70);
  setVal('cfg-kkm', safeKkm);
  setVal('cfg-durasi', cfg.durasiMenit || 60);
  setVal('cfg-kode-sesi', cfg.kodeUjian || cfg.kodeSesi || 'MK-01');
  setVal('cfg-status-ujian', cfg.statusManual || (cfg.statusUjian === 'DITUTUP' ? 'DITUTUP' : 'AKTIF'));
  setVal('cfg-tampilkan-pembahasan', cfg.tampilkanPembahasan || 'TIDAK');
  setVal('cfg-waktu-buka', toLocalDatetimeInput(cfg.waktuBuka));
  setVal('cfg-waktu-tutup', toLocalDatetimeInput(cfg.waktuTutup));
  setVal('cfg-acak-soal', cfg.acakSoal ? 'YA' : 'TIDAK');
  setVal('cfg-acak-opsi', cfg.acakOpsi ? 'YA' : 'TIDAK');
  setVal('cfg-jumlah-tampil', toSafeNonNegativeInt(cfg.jumlahSoalTampil, 0));
  const rawGunakanKelompok = cfg.gunakanKelompokSoal ?? cfg.gunakan_kelompok_soal;
  setBooleanField('cfg-gunakan-kelompok', parseBooleanFlag(rawGunakanKelompok));
  setVal('cfg-max-pelanggaran', toSafeNonNegativeInt(cfg.maxPelanggaranTab ?? cfg.max_pelanggaran_tab, 0));
  setVal(
    'cfg-aksi-pelanggaran',
    String(cfg.aksiPelanggaranTab ?? cfg.aksi_pelanggaran_tab ?? 'PERINGATAN').toUpperCase() === 'AUTO_SUBMIT'
      ? 'AUTO_SUBMIT'
      : 'PERINGATAN'
  );
  const rawWajibFs = cfg.wajibFullscreen ?? cfg.wajib_fullscreen;
  const isWajibFs = rawWajibFs === true || String(rawWajibFs ?? '').trim().toUpperCase() === 'YA' || String(rawWajibFs ?? '').trim().toLowerCase() === 'true';
  setVal('cfg-wajib-fullscreen', isWajibFs ? 'YA' : 'TIDAK');
  setVal(
    'cfg-mode-pgk',
    String(cfg.modePenilaianPgk ?? cfg.mode_penilaian_pgk ?? 'ALL_OR_NOTHING').toUpperCase() === 'PARTIAL_CORRECT'
      ? 'PARTIAL_CORRECT'
      : 'ALL_OR_NOTHING'
  );
  setVal(
    'cfg-mode-campuran',
    normalizeMixedModeToken(cfg.modePenilaianCampuran ?? cfg.mode_penilaian_campuran)
  );
  setVal('cfg-bobot-pg', parsePercentValueOrDefault(cfg.bobotPgPersen ?? cfg.bobot_pg_persen, 60));
  setVal('cfg-bobot-esai', parsePercentValueOrDefault(cfg.bobotEsaiPersen ?? cfg.bobot_esai_persen, 40));
  setVal('cfg-min-pg', parsePercentValueOrDefault(cfg.minNilaiPg ?? cfg.min_nilai_pg, 0));
  setVal('cfg-min-esai', parsePercentValueOrDefault(cfg.minNilaiEsai ?? cfg.min_nilai_esai, 0));
  setVal(
    'cfg-kebijakan-rilis',
    normalizeReleasePolicyToken(cfg.kebijakanRilisNilai ?? cfg.kebijakan_rilis_nilai)
  );
  onMixedGradingModeChange('cfg');
}

export async function handleSaveConfig(e) {
  e.preventDefault();
  if (!hasValidId(APP_STATE.selectedExamId)) {
    showToast('Tidak ada mata kuliah aktif yang dipilih.', 'warning');
    return;
  }

  const durasiMenit = Number(document.getElementById('cfg-durasi')?.value);
  const waktuBukaRaw = document.getElementById('cfg-waktu-buka')?.value || '';
  const waktuTutupRaw = document.getElementById('cfg-waktu-tutup')?.value || '';
  const waktuBuka = toIsoFromLocalInput(waktuBukaRaw);
  const waktuTutup = toIsoFromLocalInput(waktuTutupRaw);
  const validationError = validateScheduleAndDuration(
    durasiMenit,
    waktuBuka,
    waktuTutup,
    waktuBukaRaw,
    waktuTutupRaw
  );
  if (validationError) {
    showToast(validationError, 'warning');
    return;
  }

  const kkmCheck = parseSafeKkmInput('cfg-kkm');
  if (!kkmCheck.ok) {
    showToast('Nilai KKM harus berada di antara 0 hingga 100.', 'warning');
    return;
  }

  const payload = {
    idUjian: APP_STATE.selectedExamId,
    jenisUjian: (document.getElementById('cfg-jenis-ujian')?.value || '').trim(),
    namaMapel: (document.getElementById('cfg-nama-mapel')?.value || '').trim(),
    namaUniversitas: (document.getElementById('cfg-nama-univ')?.value || '').trim(),
    namaKelas: (document.getElementById('cfg-nama-kelas')?.value || '').trim(),
    durasiMenit: Math.floor(durasiMenit),
    kkm: kkmCheck.value,
    kodeUjian: (document.getElementById('cfg-kode-sesi')?.value || '').trim().toUpperCase(),
    statusUjian: document.getElementById('cfg-status-ujian')?.value || 'AKTIF',
    tampilkanPembahasan: document.getElementById('cfg-tampilkan-pembahasan')?.value || 'TIDAK',
    waktuBuka,
    waktuTutup,
    acakSoal: document.getElementById('cfg-acak-soal')?.value === 'YA',
    acakOpsi: document.getElementById('cfg-acak-opsi')?.value === 'YA',
    jumlahSoalTampil: toSafeNonNegativeInt(document.getElementById('cfg-jumlah-tampil')?.value, 0),
    maxPelanggaranTab: toSafeNonNegativeInt(document.getElementById('cfg-max-pelanggaran')?.value, 0),
    aksiPelanggaranTab:
      document.getElementById('cfg-aksi-pelanggaran')?.value === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN',
    wajibFullscreen: document.getElementById('cfg-wajib-fullscreen')?.value === 'YA',
    modePenilaianPgk:
      document.getElementById('cfg-mode-pgk')?.value === 'PARTIAL_CORRECT' ? 'PARTIAL_CORRECT' : 'ALL_OR_NOTHING'
  };
  
  const gunakanKelompokEl = document.getElementById('cfg-gunakan-kelompok');
  if (gunakanKelompokEl) {
    payload.gunakanKelompokSoal = readBooleanField(gunakanKelompokEl);
  }
  const cfgMixedCheck = readAndValidateMixedGradingFields('cfg');
  if (!cfgMixedCheck.ok) {
    showToast(cfgMixedCheck.message, 'warning');
    return;
  }
  if (cfgMixedCheck.hasAny) {
    Object.assign(payload, cfgMixedCheck.fields);
  }

  if (!payload.kodeUjian || !payload.namaMapel) {
    showToast('Kode ujian dan nama mata kuliah wajib diisi.', 'warning');
    return;
  }

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runWithMutationGuard('saveConfig', submitBtn, async () => {
    showLoader('Menyimpan konfigurasi mata kuliah...');
    try {
      const res = await runServer('saveExamConfig', APP_STATE.token, payload, APP_STATE.selectedExamId);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menyimpan konfigurasi.', 'error');
        return;
      }
      await refreshDashboardAfterMutation(res.message || 'Konfigurasi mata kuliah berhasil disimpan.');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menyimpan konfigurasi: ' + err.message, 'error');
    }
  });
}

export async function handleChangeAdminPassword(e) {
  e.preventDefault();
  if (isDosenRoleActive()) {
    showToast('Akses ditolak: Hanya Super Admin yang dapat mengubah password Super Administrator.', 'error');
    return;
  }

  const oldPassEl = document.getElementById('cfg-old-admin-pass');
  const newPassEl = document.getElementById('cfg-new-admin-pass');
  const oldPass = oldPassEl?.value || '';
  const newPass = newPassEl?.value || '';

  if (!oldPass || !newPass) {
    showToast('Password lama dan password baru wajib diisi.', 'warning');
    return;
  }
  if (newPass.trim().length < MIN_PASSWORD_LENGTH) {
    showToast(`Password baru minimal ${MIN_PASSWORD_LENGTH} karakter.`, 'warning');
    return;
  }
  if (newPass === oldPass) {
    showToast('Password baru tidak boleh sama dengan password lama.', 'warning');
    return;
  }

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runWithMutationGuard('changeAdminPassword', submitBtn, async () => {
    showLoader('Memperbarui password admin...');
    try {
      const res = await runServer('changeAdminPassword', APP_STATE.token, oldPass, newPass);
      hideLoader();
      if (!res || !res.success) {
        showToast((res && res.message) || 'Gagal memperbarui password admin.', 'error');
        return;
      }
      if (oldPassEl) oldPassEl.value = '';
      if (newPassEl) newPassEl.value = '';
      showToast(res.message || 'Password admin berhasil diperbarui.', 'success');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal memperbarui password: ' + err.message, 'error');
    }
  });
}

// -------------------------------------------------------------------------
// UTILITAS EXCEL (SHEETJS) & AKSI MASSAL (BATCH CHECKBOX)
// -------------------------------------------------------------------------
export function downloadExcelTemplate(type) {
  if (typeof XLSX === 'undefined') {
    showToast('Pustaka Excel (SheetJS) belum termuat. Periksa koneksi internet.', 'error');
    return;
  }

  let rows = [];
  let fileName = 'Template_CBT.xlsx';

  if (type === 'soal') {
    const rawKode = APP_STATE.adminData?.config?.kodeUjian || 'MK';
    const safeKode = String(rawKode).replace(/[^a-zA-Z0-9_-]/g, '_');
    fileName = `Template_Soal_${safeKode}.xlsx`;
    rows = [
      {
        ID_Soal: '',
        Nomor_Soal: 1,
        Jenis_Soal: 'Pilihan Ganda',
        Teks_Stimulus: 'Contoh stimulus bacaan atau informasi singkat.',
        Gambar_Stimulus_URL: '',
        Teks_Soal: 'Contoh pertanyaan pilihan ganda tunggal?',
        Gambar_Soal_URL: '',
        Pilihan_A: 'Pilihan A',
        Pilihan_B: 'Pilihan B',
        Pilihan_C: 'Pilihan C',
        Pilihan_D: 'Pilihan D',
        Pilihan_E: 'Pilihan E',
        Kunci_Jawaban: 'A',
        Pembahasan: 'Penjelasan jawaban benar.',
        Bobot: 10,
        Ambang_Waktu_Detik: 0,
        Aktif: 'YA',
        Kelompok_Soal: '',
        Kode_CPMK: 'CPMK-01',
        Indikator_CPMK: 'Menjelaskan konsep dasar',
        Rubrik_Penilaian: '',
        Panduan_Koreksi: ''
      },
      {
        ID_Soal: '',
        Nomor_Soal: 2,
        Jenis_Soal: 'Pilihan Ganda Kompleks',
        Teks_Stimulus: '',
        Gambar_Stimulus_URL: '',
        Teks_Soal: 'Pilih semua pernyataan yang benar:',
        Gambar_Soal_URL: '',
        Pilihan_A: 'Pernyataan 1',
        Pilihan_B: 'Pernyataan 2',
        Pilihan_C: 'Pernyataan 3',
        Pilihan_D: 'Pernyataan 4',
        Pilihan_E: 'Pernyataan 5',
        Kunci_Jawaban: 'A,C,E',
        Pembahasan: 'Pernyataan 1, 3, dan 5 benar.',
        Bobot: 15,
        Ambang_Waktu_Detik: 0,
        Aktif: 'YA',
        Kelompok_Soal: '',
        Kode_CPMK: 'CPMK-01',
        Indikator_CPMK: 'Menganalisis pernyataan majemuk',
        Rubrik_Penilaian: '',
        Panduan_Koreksi: ''
      },
      {
        ID_Soal: '',
        Nomor_Soal: 3,
        Jenis_Soal: 'Esai',
        Teks_Stimulus: 'Contoh kasus singkat untuk dianalisis peserta.',
        Gambar_Stimulus_URL: '',
        Teks_Soal: 'Jelaskan mekanisme kerja dan berikan contoh penerapannya.',
        Gambar_Soal_URL: '',
        Pilihan_A: '',
        Pilihan_B: '',
        Pilihan_C: '',
        Pilihan_D: '',
        Pilihan_E: '',
        Kunci_Jawaban: '',
        Pembahasan: 'Ringkasan jawaban ideal untuk referensi pasca-ujian.',
        Bobot: 20,
        Ambang_Waktu_Detik: 60,
        Aktif: 'YA',
        Kelompok_Soal: '',
        Kode_CPMK: 'CPMK-02',
        Indikator_CPMK: 'Mengevaluasi kasus secara tertulis',
        Rubrik_Penilaian: 'Ketepatan Konsep:10 | Kedalaman Analisis:10',
        Panduan_Koreksi: 'Skor penuh bila konsep tepat dan disertai minimal 1 contoh relevan.'
      }
    ];
  } else {
    fileName = 'Template_Akun_Mahasiswa_CBT.xlsx';
    rows = [
      { Nama_Mahasiswa: 'Contoh Mahasiswa 1', Kelas: 'Kelas A', Password: 'mhs123', NIM: '2401001' },
      { Nama_Mahasiswa: 'Contoh Mahasiswa 2', Kelas: 'Kelas B', Password: 'mhs123', NIM: '2401002' }
    ];
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Template');
  XLSX.writeFile(wb, fileName);
}

export async function handleExcelImport(event, type) {
  const inputEl = event?.target;
  const file = inputEl?.files?.[0];
  if (inputEl) inputEl.value = '';
  if (!file) return;

  if (type !== 'soal' && type !== 'mahasiswa' && type !== 'siswa' && type !== 'students') {
    showToast('Jenis impor Excel tidak dikenali.', 'warning');
    return;
  }

  if (type === 'soal' && !hasValidId(APP_STATE.selectedExamId)) {
    showToast('Pilih mata kuliah aktif terlebih dahulu sebelum mengimpor soal.', 'warning');
    return;
  }

  if (typeof XLSX === 'undefined') {
    showToast('Pustaka Excel (SheetJS) belum termuat.', 'error');
    return;
  }

  await runWithMutationGuard(`importExcel:${type}`, null, async () => {
    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      if (!wb.SheetNames || wb.SheetNames.length === 0) {
        showToast('File Excel tidak memiliki lembar kerja (sheet).', 'warning');
        return;
      }
      const firstSheetName = wb.SheetNames[0];
      const ws = wb.Sheets[firstSheetName];
      const rawRows = XLSX.utils.sheet_to_json(ws, { defval: '' });
      const jsonRows = rawRows.filter(row =>
        row && typeof row === 'object' && Object.values(row).some(v => String(v ?? '').trim() !== '')
      );

      if (!jsonRows.length) {
        showToast('File Excel kosong atau tidak memiliki baris data valid.', 'warning');
        return;
      }

      showLoader(
        type === 'soal'
          ? 'Mengimpor soal ke mata kuliah aktif...'
          : 'Mengimpor akun mahasiswa dari file Excel...'
      );

      const res =
        type === 'soal'
          ? await runServer('importQuestionsBatch', APP_STATE.token, jsonRows, APP_STATE.selectedExamId)
          : await runServer('importStudentsBatch', APP_STATE.token, jsonRows);

      if (!res || !res.success) {
        if (res && Number(res.importedCount) > 0) {
          try {
            await loadAdminDashboard(false);
          } catch (refreshErr) {
            if (refreshErr?.isSessionExpired) {
              hideLoader();
              return;
            }
            console.error('[ExcelImport] Gagal menyegarkan dashboard setelah impor parsial:', refreshErr);
          }
        }
        hideLoader();
        showToast((res && res.message) || 'Gagal mengimpor data dari file Excel.', 'error');
        return;
      }

      await refreshDashboardAfterMutation(res.message || 'Data dari file Excel berhasil diimpor.');
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal membaca atau mengimpor file Excel: ' + err.message, 'error');
    }
  });
}

export function toggleSelectAll(checkboxClass, checked) {
  document.querySelectorAll('.' + checkboxClass).forEach(cb => {
    cb.checked = checked;
  });
}

export function getCheckedValues(checkboxClass) {
  return Array.from(document.querySelectorAll('.' + checkboxClass + ':checked')).map(cb => cb.value);
}

export function confirmDestructiveAction(deleteAll, labelItem, totalCount) {
  if (deleteAll) {
    const typed = prompt(
      `PERINGATAN: Anda akan menghapus SELURUH ${totalCount} ${labelItem} pada mata kuliah ini secara permanen!\nKetik HAPUS untuk melanjutkan:`
    );
    return typed === 'HAPUS';
  }
  return true;
}

export function syncAdminGuideEditorFromState() {
  const editor = document.getElementById('cbt-guide-editor');
  const preview = document.getElementById('cbt-guide-preview');
  if (!editor || !preview) return;

  const clean = sanitizeGuideHtml(APP_STATE.cbtGuideHtml || '') || DEFAULT_CBT_GUIDE_HTML;
  editor.innerHTML = clean;
  preview.innerHTML = clean;
}

function updateGuideLivePreview() {
  const editor = document.getElementById('cbt-guide-editor');
  const preview = document.getElementById('cbt-guide-preview');
  if (!editor || !preview) return;

  preview.innerHTML = sanitizeGuideHtml(editor.innerHTML);
}

function applyGuideFontSize(sizePx) {
  const editor = document.getElementById('cbt-guide-editor');
  if (!editor || !sizePx || !/^\d{1,2}(\.\d+)?(px|em|rem|%)$/.test(sizePx)) return;
  editor.focus();

  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return;

  if (!range.collapsed) {
    const span = document.createElement('span');
    span.style.fontSize = sizePx;
    try {
      range.surroundContents(span);
    } catch {
      const fragment = range.extractContents();
      span.appendChild(fragment);
      range.insertNode(span);
    }
    sel.removeAllRanges();
    const newRange = document.createRange();
    newRange.selectNodeContents(span);
    sel.addRange(newRange);
  }
  updateGuideLivePreview();
}

export function initAdminGuideEditorEvents() {
  const toolbar = document.getElementById('cbt-guide-toolbar');
  const editor = document.getElementById('cbt-guide-editor');
  const sizeSelect = document.getElementById('cbt-guide-fontsize');
  const btnSave = document.getElementById('btn-save-cbt-guide');
  const btnReset = document.getElementById('btn-reset-cbt-guide');

  if (toolbar && editor && toolbar.dataset.guideBound !== '1') {
    toolbar.dataset.guideBound = '1';
    toolbar.addEventListener('click', e => {
      const cmdBtn = e.target.closest('[data-cmd]');
      const blockBtn = e.target.closest('[data-block]');
      if (!cmdBtn && !blockBtn) return;

      editor.focus();
      if (cmdBtn) {
        document.execCommand(cmdBtn.dataset.cmd, false, null);
      } else if (blockBtn) {
        document.execCommand('formatBlock', false, blockBtn.dataset.block);
      }
      updateGuideLivePreview();
    });
  }

  if (sizeSelect && sizeSelect.dataset.guideBound !== '1') {
    sizeSelect.dataset.guideBound = '1';
    sizeSelect.addEventListener('change', e => {
      if (e.target.value) {
        applyGuideFontSize(e.target.value);
        e.target.value = '';
      }
    });
  }

  if (editor && editor.dataset.guideBound !== '1') {
    editor.dataset.guideBound = '1';
    editor.addEventListener('input', updateGuideLivePreview);
  }

  if (btnReset && btnReset.dataset.guideBound !== '1') {
    btnReset.dataset.guideBound = '1';
    btnReset.addEventListener('click', () => {
      const defaultClean = sanitizeGuideHtml(DEFAULT_CBT_GUIDE_HTML);
      const currentEditor = document.getElementById('cbt-guide-editor');
      const currentPreview = document.getElementById('cbt-guide-preview');
      if (currentEditor) currentEditor.innerHTML = defaultClean;
      if (currentPreview) currentPreview.innerHTML = defaultClean;
      showToast('Konten editor dikembalikan ke petunjuk default (belum disimpan ke server).', 'info');
    });
  }

  if (btnSave && btnSave.dataset.guideBound !== '1') {
    btnSave.dataset.guideBound = '1';
    btnSave.addEventListener('click', async () => {
      if (isDosenRoleActive()) {
        showToast('Akses ditolak: Hanya Super Admin yang dapat mengubah petunjuk global.', 'error');
        return;
      }
      const currentEditor = document.getElementById('cbt-guide-editor');
      if (!currentEditor) return;
      const cleanHtml = sanitizeGuideHtml(currentEditor.innerHTML);

      await runWithMutationGuard('saveCbtGuide', btnSave, async () => {
        showLoader('Menyimpan petunjuk CBT...');
        try {
          const res = await runServer('saveCbtGuide', APP_STATE.token, cleanHtml);
          hideLoader();
          if (res && res.success) {
            const savedHtml = sanitizeGuideHtml(res.cbtGuideHtml || cleanHtml);
            APP_STATE.cbtGuideHtml = savedHtml;
            syncAdminGuideEditorFromState();
            const loginGuide = document.getElementById('login-cbt-guide-content');
            if (loginGuide) loginGuide.innerHTML = savedHtml;
            showToast(res.message || 'Petunjuk penggunaan CBT berhasil disimpan.', 'success');
          } else {
            showToast((res && res.message) || 'Gagal menyimpan petunjuk CBT.', 'error');
          }
        } catch (err) {
          hideLoader();
          if (err?.isSessionExpired) return;
          showToast(err.message || 'Terjadi kesalahan saat menyimpan petunjuk CBT.', 'error');
        }
      });
    });
  }
}

// =========================================================================
// BINDING GLOBAL WINDOW UNTUK INLINE EVENT HANDLERS DI index.html
// =========================================================================
const windowAdminCoreBindings = {
  refreshAdminData,
  handleAdminExamSwitch,
  openNewExamModal,
  closeNewExamModal,
  handleCreateNewExam,
  handleDeleteCurrentExam,
  loadAdminDashboard,
  invalidateAdminDashboardSeq,
  switchAdminTab,
  renderAdminDosenTable,
  openDosenAccountModal,
  closeDosenAccountModal,
  handleSaveDosenAccount,
  handleDeleteDosenAccount,
  stopProctoringTimers,
  toggleProctoringAutoRefresh,
  toggleProctorWaitingFilter,
  refreshProctoringDataNow,
  renderLiveProctoringTable,
  updateQuestionsTabBadge,
  openAddExtraTimeModal,
  closeAddExtraTimeModal,
  setExtraTimePreset,
  handleAddExtraTimeSubmit,
  handleForceFinishSession,
  handleResetStudentSessionFromProctor,
  openProctorViolationLogModal,
  closeViolationLogModal,
  openProctorItemTimingModal,
  closeProctorItemTimingModal,
  populateAdminConfigForm,
  onMixedGradingModeChange,
  updateMixedWeightSumBadge,
  handleSaveConfig,
  handleChangeAdminPassword,
  downloadExcelTemplate,
  handleExcelImport,
  toggleSelectAll,
  getCheckedValues,
  confirmDestructiveAction,
  syncAdminGuideEditorFromState,
  initAdminGuideEditorEvents
};

Object.entries(windowAdminCoreBindings).forEach(([fnName, fnRef]) => {
  window[fnName] = fnRef;
});

if (!window.__adminCoreGlobalListenersBound) {
  window.__adminCoreGlobalListenersBound = true;

  document.addEventListener('visibilitychange', () => {
    if (
      !document.hidden &&
      hasActiveStaffSession() &&
      APP_STATE.activeAdminTab === 'proctoring' &&
      APP_STATE.proctoringAutoRefresh &&
      isProctoringPanelVisible()
    ) {
      refreshProctoringDataNow(true);
    }
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;

    const modalStack = [
      ['modal-item-analysis-chart', window.closeItemAnalysisChartModal],
      ['modal-proctor-item-timing', closeProctorItemTimingModal],
      ['modal-violation-log', closeViolationLogModal],
      ['modal-add-extra-time', closeAddExtraTimeModal],
      ['modal-result-detail', window.closeStudentResultDetailModal],
      ['modal-print-exam-report', window.closeExamReportPrintModal],
      ['modal-print-qbank', window.closePrintQuestionBankModal],
      ['modal-student-account', window.closeStudentAccountModal],
      ['modal-dosen-account', closeDosenAccountModal],
      ['modal-new-exam', closeNewExamModal]
    ];

    for (const [modalId, closeFn] of modalStack) {
      const el = document.getElementById(modalId);
      if (!el || el.classList.contains('hidden')) continue;
      if (typeof closeFn === 'function') {
        closeFn();
      } else {
        el.classList.add('hidden');
      }
      return;
    }

    const sidebar = document.getElementById('admin-sidebar');
    if (
      sidebar &&
      !sidebar.classList.contains('-translate-x-full') &&
      typeof window.toggleAdminMobileSidebar === 'function'
    ) {
      window.toggleAdminMobileSidebar(false);
    }
  });
}

