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

let proctorPollTimerId = null;
let proctorCountdownTimerId = null;
let isProctorFetching = false;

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

function ensureProctoringState() {
  if (!Array.isArray(APP_STATE.proctoringSessions)) {
    APP_STATE.proctoringSessions = [];
  }
  if (typeof APP_STATE.proctoringAutoRefresh !== 'boolean') {
    APP_STATE.proctoringAutoRefresh = true;
  }
  if (!APP_STATE.activeAdminTab) {
    APP_STATE.activeAdminTab = 'questions';
  }
}

function normalizeProctorSession(raw = {}) {
  let logs = raw.violationLogs ?? raw.logPelanggaran ?? raw.violation_logs ?? raw.log_pelanggaran ?? [];
  if (typeof logs === 'string') {
    try {
      logs = JSON.parse(logs);
    } catch {
      logs = [];
    }
  }
  if (!Array.isArray(logs)) logs = [];

  return {
    sessionId: String(raw.sessionId || raw.session_id || raw.id || ''),
    studentName: raw.studentName || raw.namaMahasiswa || raw.student_name || raw.nama_mahasiswa || '-',
    studentNim: raw.studentNim || raw.nim || raw.student_nim || '',
    studentClass: raw.studentClass || raw.kelas || raw.student_class || '-',
    examId: String(raw.examId || raw.idUjian || raw.exam_id || raw.id_ujian || ''),
    examCode: raw.examCode || raw.kodeUjian || raw.exam_code || raw.kode_ujian || '-',
    examMapel: raw.examMapel || raw.namaMapel || raw.exam_mapel || raw.nama_mapel || '-',
    answeredCount: Number(raw.answeredCount ?? raw.jumlahTerjawab ?? raw.answered_count ?? 0),
    totalQuestions: Math.max(
      1,
      Number(
        raw.totalQuestions ??
          raw.totalSoal ??
          raw.total_questions ??
          (APP_STATE.adminData?.questions?.length || 1)
      )
    ),
    expiresAt: raw.expiresAt || raw.waktuBerakhir || raw.expires_at || raw.end_time || null,
    remainingSeconds:
      typeof raw.remainingSeconds === 'number'
        ? raw.remainingSeconds
        : typeof raw.remaining_seconds === 'number'
          ? raw.remaining_seconds
          : null,
    lastHeartbeatAt:
      raw.lastHeartbeatAt || raw.lastSeenAt || raw.last_heartbeat_at || raw.updated_at || raw.started_at || null,
    extraMinutes: Number(raw.extraMinutes ?? raw.tambahanMenit ?? raw.extra_minutes ?? 0),
    extraTimeReason: raw.extraTimeReason || raw.alasanTambahanWaktu || raw.extra_time_reason || '',
    violationCount: Number(
      raw.violationCount ?? raw.jumlahPelanggaran ?? raw.violation_count ?? raw.jumlah_pelanggaran ?? 0
    ),
    violationLogs: logs
  };
}

// =========================================================================
// DASHBOARD ADMIN: PENGENDALI UTAMA, MULTI-MATA KULIAH & KONFIGURASI
// =========================================================================
export async function refreshAdminData() {
  showLoader('Memuat ulang data terbaru dari database...');
  try {
    await loadAdminDashboard(false);
    hideLoader();
    showToast('Data dashboard berhasil diperbarui.', 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menyegarkan data: ' + err.message, 'error');
  }
}

export async function handleAdminExamSwitch(newExamId) {
  APP_STATE.selectedExamId = newExamId;
  showLoader('Memuat data mata kuliah terpilih...');
  try {
    await loadAdminDashboard(true);
    hideLoader();
    showToast(`Beralih ke mata kuliah: ${APP_STATE.adminData.config.namaMapel}`, 'info');
  } catch (err) {
    hideLoader();
    showToast('Gagal mengganti mata kuliah: ' + err.message, 'error');
  }
}

export function openNewExamModal() {
  document.getElementById('form-new-exam').reset();
  const nextIdx = (APP_STATE.adminData.exams ? APP_STATE.adminData.exams.length : 0) + 1;
  document.getElementById('new-exam-code').value = 'MK-0' + nextIdx;
  document.getElementById('modal-new-exam').classList.remove('hidden');
}

export function closeNewExamModal() {
  document.getElementById('modal-new-exam').classList.add('hidden');
}

export async function handleCreateNewExam(e) {
  e.preventDefault();
  const payload = {
    kodeUjian: document.getElementById('new-exam-code').value.trim().toUpperCase(),
    durasiMenit: Number(document.getElementById('new-exam-duration').value),
    namaMapel: document.getElementById('new-exam-mapel').value.trim(),
    jenisUjian: document.getElementById('new-exam-jenis').value.trim(),
    namaKelas: document.getElementById('new-exam-kelas').value.trim(),
    namaUniversitas: document.getElementById('new-exam-univ').value.trim(),
    waktuBuka: toIsoFromLocalInput(document.getElementById('new-exam-waktu-buka').value),
    waktuTutup: toIsoFromLocalInput(document.getElementById('new-exam-waktu-tutup').value),
    acakSoal: document.getElementById('new-exam-acak-soal')?.value === 'YA',
    acakOpsi: document.getElementById('new-exam-acak-opsi')?.value === 'YA',
    jumlahSoalTampil: Math.max(0, Number(document.getElementById('new-exam-jumlah-tampil')?.value || 0)),
    statusUjian: 'AKTIF',
    tampilkanPembahasan: 'TIDAK'
  };

  showLoader('Membuat paket mata kuliah baru...');
  try {
    const res = await runServer('createNewExam', APP_STATE.token, payload);
    if (!res.success) {
      hideLoader();
      showToast(res.message, 'error');
      return;
    }
    closeNewExamModal();
    APP_STATE.selectedExamId = res.exam.idUjian;
    await loadAdminDashboard(true);
    hideLoader();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menambah mata kuliah: ' + err.message, 'error');
  }
}

export async function handleDeleteCurrentExam() {
  if (!APP_STATE.adminData.exams || APP_STATE.adminData.exams.length <= 1) {
    showToast('Minimal harus tersisa 1 mata kuliah aktif di sistem.', 'warning');
    return;
  }
  const cfg = APP_STATE.adminData.config;
  const typed = prompt(
    `PERINGATAN: Menghapus "${cfg.namaMapel}" (${cfg.kodeUjian}) juga akan menghapus seluruh soal dan rekap nilai pada mata kuliah ini.\nKetik HAPUS untuk melanjutkan:`
  );
  if (typed !== 'HAPUS') {
    showToast('Penghapusan mata kuliah dibatalkan.', 'info');
    return;
  }

  showLoader('Menghapus mata kuliah...');
  try {
    const res = await runServer('deleteExam', APP_STATE.token, APP_STATE.selectedExamId);
    if (!res.success) {
      hideLoader();
      showToast(res.message, 'error');
      return;
    }
    APP_STATE.selectedExamId = null;
    await loadAdminDashboard(true);
    hideLoader();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menghapus mata kuliah: ' + err.message, 'error');
  }
}

export async function loadAdminDashboard(resetFormAfter) {
  ensureProctoringState();
  const res = await runServer('getAdminDashboardData', APP_STATE.token, APP_STATE.selectedExamId);
  if (!res.success) {
    throw new Error(res.message || 'Gagal memuat dashboard admin.');
  }

  APP_STATE.adminData.exams = res.exams || [];
  APP_STATE.adminData.activeExamId = res.activeExamId || 'UJIAN-01';
  APP_STATE.selectedExamId = APP_STATE.adminData.activeExamId;
  APP_STATE.adminData.config = res.config || {};
  APP_STATE.adminData.questions = res.questions || [];
  APP_STATE.adminData.students = res.students || [];
  APP_STATE.adminData.hasNimColumn = Boolean(res.hasNimColumn);
  APP_STATE.adminData.results = res.results || [];
  APP_STATE.adminData.analysis = res.analysis || null;

  if (Array.isArray(res.proctoringSessions)) {
    APP_STATE.proctoringSessions = res.proctoringSessions.map(normalizeProctorSession);
    APP_STATE.proctoringLastFetchedAt = new Date();
  }

  // Render dropdown pemilih mata kuliah
  const selector = document.getElementById('admin-exam-selector');
  if (selector) {
    selector.innerHTML = APP_STATE.adminData.exams
      .map(
        ex => `
      <option value="${escapeHtml(ex.idUjian)}" ${ex.idUjian === APP_STATE.selectedExamId ? 'selected' : ''}>
        [${escapeHtml(ex.kodeUjian)}] ${escapeHtml(ex.namaMapel)} — ${escapeHtml(ex.jenisUjian)} (${escapeHtml(ex.statusUjian)})
      </option>
    `
      )
      .join('');
  }

  const statusBadge = document.getElementById('admin-exam-status-badge');
  if (statusBadge) {
    if (res.config.statusUjian === 'AKTIF') {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> AKTIF';
    } else if (res.config.statusUjian === 'BELUM_DIBUKA') {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> TERJADWAL (BELUM DIBUKA)';
    } else {
      statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> DITUTUP';
    }
  }

  const subtitleEl = document.getElementById('admin-header-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `[${res.config.kodeUjian}] ${res.config.jenisUjian} • ${res.config.namaMapel}`;
  }
  const mapelLabelEl = document.getElementById('admin-questions-mapel-label');
  if (mapelLabelEl) {
    mapelLabelEl.textContent = `[${res.config.kodeUjian}] ${res.config.namaMapel}`;
  }

  renderAdminQuestionsTable();
  populateAdminConfigForm();
  populateStudentsClassFilter();
  renderAdminStudentsTable();
  populateResultsClassFilter();
  renderResultsTable();
  renderItemAnalysisTable();
  updateProctoringTabBadge();

  if (resetFormAfter) {
    resetQuestionForm();
  }

  const rawGuide = res.cbtGuideHtml || APP_STATE.cbtGuideHtml || '';
  const cleanGuide = sanitizeGuideHtml(rawGuide);
  APP_STATE.cbtGuideHtml = cleanGuide || DEFAULT_CBT_GUIDE_HTML;
  syncAdminGuideEditorFromState();
  initAdminGuideEditorEvents();

  if (APP_STATE.activeAdminTab === 'proctoring') {
    await refreshProctoringDataNow(true);
  } else {
    renderLiveProctoringTable();
  }
}

export function switchAdminTab(tabName) {
  ensureProctoringState();
  const allTabs = ['questions', 'results', 'analysis', 'proctoring', 'students', 'settings'];
  const target = allTabs.includes(tabName) ? tabName : 'questions';
  APP_STATE.activeAdminTab = target;

  allTabs.forEach(t => {
    const panel = document.getElementById(`admin-panel-${t}`);
    const btn = document.getElementById(`admin-tab-btn-${t}`);
    if (panel) panel.classList.add('hidden');
    if (btn) {
      btn.className =
        'admin-tab-btn min-h-[44px] px-4 py-2.5 text-[14px] font-medium border-b-2 border-transparent text-[#615d59] hover:text-[#000000] whitespace-nowrap flex items-center gap-2 transition-colors';
    }
  });

  const activePanel = document.getElementById(`admin-panel-${target}`);
  const activeBtn = document.getElementById(`admin-tab-btn-${target}`);
  if (activePanel) activePanel.classList.remove('hidden');
  if (activeBtn) {
    activeBtn.className =
      'admin-tab-btn min-h-[44px] px-4 py-2.5 text-[14px] font-semibold border-b-2 border-[#0075de] text-[#0075de] whitespace-nowrap flex items-center gap-2 transition-colors';
  }

  if (target === 'proctoring') {
    startProctoringAutoRefresh();
    startProctoringLocalTicker();
    refreshProctoringDataNow(true);
  } else {
    stopProctoringTimers();
  }
}

// -------------------------------------------------------------------------
// FASE 3: LIVE PROCTORING & TAMBAH WAKTU EKSTRA PER PESERTA
// -------------------------------------------------------------------------
function startProctoringAutoRefresh() {
  stopProctoringAutoRefreshOnly();
  if (!APP_STATE.proctoringAutoRefresh) return;

  proctorPollTimerId = setInterval(() => {
    if (APP_STATE.activeAdminTab === 'proctoring' && APP_STATE.proctoringAutoRefresh && !document.hidden) {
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
    if (APP_STATE.activeAdminTab !== 'proctoring') return;
    tickProctoringCountdowns();
  }, 1000);
}

export function stopProctoringTimers() {
  stopProctoringAutoRefreshOnly();
  if (proctorCountdownTimerId) {
    clearInterval(proctorCountdownTimerId);
    proctorCountdownTimerId = null;
  }
}

export function toggleProctoringAutoRefresh() {
  ensureProctoringState();
  APP_STATE.proctoringAutoRefresh = !APP_STATE.proctoringAutoRefresh;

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
    startProctoringAutoRefresh();
    refreshProctoringDataNow(true);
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
    stopProctoringAutoRefreshOnly();
  }
}

export async function refreshProctoringDataNow(silent = false) {
  ensureProctoringState();
  if (isProctorFetching) return;
  isProctorFetching = true;

  const syncBtn = document.getElementById('btn-refresh-proctor-now');
  if (syncBtn && !silent) {
    syncBtn.disabled = true;
    syncBtn.classList.add('opacity-70');
  }

  try {
    const res = await runServer('getLiveProctoringSessions', APP_STATE.token, APP_STATE.selectedExamId);
    if (!res || res.success === false) {
      throw new Error((res && res.message) || 'Gagal mengambil data sesi aktif peserta.');
    }

    const rawSessions = Array.isArray(res.sessions) ? res.sessions : [];
    APP_STATE.proctoringSessions = rawSessions.map(normalizeProctorSession);
    APP_STATE.proctoringLastFetchedAt = new Date();

    const updatedLabel = document.getElementById('proctor-last-updated-label');
    if (updatedLabel) {
      updatedLabel.textContent = `Terakhir diperbarui: ${formatDateTimeWIB(APP_STATE.proctoringLastFetchedAt)}`;
    }

    updateProctoringTabBadge();
    renderLiveProctoringTable();

    if (!silent) {
      showToast('Data Live Proctoring berhasil disinkronkan.', 'success');
    }
  } catch (err) {
    console.error('[LiveProctoring] Gagal menyegarkan data:', err);
    if (!silent) {
      showToast('Gagal mengambil data Live Proctoring: ' + err.message, 'error');
    }
  } finally {
    isProctorFetching = false;
    if (syncBtn) {
      syncBtn.disabled = false;
      syncBtn.classList.remove('opacity-70');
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
  if (typeof session.remainingSeconds === 'number') {
    const fetchedMs = APP_STATE.proctoringLastFetchedAt ? APP_STATE.proctoringLastFetchedAt.getTime() : Date.now();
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

function updateProctoringTabBadge() {
  const badge = document.getElementById('proctoring-tab-badge');
  if (!badge) return;
  badge.textContent = String((APP_STATE.proctoringSessions || []).length);
}

export function renderLiveProctoringTable() {
  ensureProctoringState();
  const tbody = document.getElementById('admin-proctoring-tbody');
  if (!tbody) return;

  const searchVal = (document.getElementById('filter-proctor-search')?.value || '').trim().toLowerCase();
  const scopeVal = document.getElementById('filter-proctor-exam-scope')?.value || 'current';
  const statusFilter = document.getElementById('filter-proctor-status')?.value || 'all';

  const activeExamId = String(APP_STATE.selectedExamId || '');
  const activeExamCode = String(APP_STATE.adminData?.config?.kodeUjian || '').toUpperCase();

  // Filter cakupan mata kuliah
  const scopedSessions = APP_STATE.proctoringSessions.filter(s => {
    if (scopeVal === 'current') {
      if (activeExamId && s.examId) return s.examId === activeExamId;
      if (activeExamCode && s.examCode) return String(s.examCode).toUpperCase() === activeExamCode;
    }
    return true;
  });

  // Hitung KPI dari sesi dalam cakupan terpilih
  let onlineCount = 0;
  let disconnectedCount = 0;
  let flaggedCount = 0;

  scopedSessions.forEach(s => {
    if (isSessionOnline(s)) onlineCount++;
    else disconnectedCount++;
    if (Number(s.violationCount || 0) >= 1) flaggedCount++;
  });

  const elTotal = document.getElementById('kpi-proctor-total');
  const elOnline = document.getElementById('kpi-proctor-online');
  const elDisc = document.getElementById('kpi-proctor-disconnected');
  const elFlag = document.getElementById('kpi-proctor-flagged');

  if (elTotal) elTotal.textContent = String(scopedSessions.length);
  if (elOnline) elOnline.textContent = String(onlineCount);
  if (elDisc) elDisc.textContent = String(disconnectedCount);
  if (elFlag) elFlag.textContent = String(flaggedCount);

  // Terapkan filter pencarian & status koneksi
  const filteredSessions = scopedSessions.filter(s => {
    const online = isSessionOnline(s);
    const violations = Number(s.violationCount || 0);

    if (statusFilter === 'online' && !online) return false;
    if (statusFilter === 'disconnected' && online) return false;
    if (statusFilter === 'flagged' && violations < 1) return false;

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
    return;
  }

  tbody.innerHTML = filteredSessions
    .map(session => {
      const online = isSessionOnline(session);
      const remainingSec = computeSessionRemainingSeconds(session);
      const answered = session.answeredCount;
      const totalQ = session.totalQuestions;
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
          ? `<button type="button" onclick="openProctorViolationLogModal('${escapeHtml(session.sessionId)}')"
               title="Klik untuk melihat kronologi pelanggaran tab"
               class="notion-pill px-2.5 py-1 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 hover:bg-[#dd5b00]/20 inline-flex items-center gap-1.5 transition-colors">
               <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span>
               <span>${violations}x Tab</span>
             </button>`
          : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">0x Aman</span>`;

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
              <button type="button" onclick="openAddExtraTimeModal('${escapeHtml(session.sessionId)}')"
                title="Berikan tambahan waktu ujian untuk peserta ini"
                class="notion-btn-utility min-h-[36px] px-2.5 py-1 text-[12.5px] font-semibold text-[#0075de] border-[#0075de]/30 hover:bg-[#0075de]/10">
                + Waktu
              </button>
              <button type="button" onclick="handleResetStudentSessionFromProctor('${escapeHtml(session.sessionId)}')"
                title="Reset sesi aktif peserta agar dapat mengulang ujian"
                class="notion-btn-utility min-h-[36px] px-2.5 py-1 text-[12.5px] text-[#31302e]">
                Reset
              </button>
              <button type="button" onclick="handleForceFinishSession('${escapeHtml(session.sessionId)}')"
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

function tickProctoringCountdowns() {
  if (!Array.isArray(APP_STATE.proctoringSessions) || APP_STATE.proctoringSessions.length === 0) return;

  APP_STATE.proctoringSessions.forEach(session => {
    const timerEl = document.querySelector(`[data-proctor-timer="${CSS.escape(session.sessionId)}"]`);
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
  const sessionId = document.getElementById('extra-time-session-id')?.value || '';
  const extraMinutes = parseInt(document.getElementById('extra-time-minutes')?.value || '0', 10);
  const reason = (document.getElementById('extra-time-reason')?.value || '').trim();

  if (!sessionId) {
    showToast('ID sesi peserta tidak valid.', 'error');
    return;
  }
  if (!Number.isFinite(extraMinutes) || extraMinutes < 1 || extraMinutes > 180) {
    showToast('Durasi tambahan harus antara 1 hingga 180 menit.', 'warning');
    return;
  }

  showLoader(`Menambahkan +${extraMinutes} menit waktu ekstra...`);
  try {
    const res = await runServer('addExtraTimeToSession', APP_STATE.token, sessionId, extraMinutes, reason);
    hideLoader();
    if (!res || res.success === false) {
      showToast((res && res.message) || 'Gagal menambahkan waktu ekstra.', 'error');
      return;
    }

    const idx = APP_STATE.proctoringSessions.findIndex(s => s.sessionId === String(sessionId));
    if (idx !== -1) {
      if (res.session) {
        APP_STATE.proctoringSessions[idx] = normalizeProctorSession({
          ...APP_STATE.proctoringSessions[idx],
          ...res.session
        });
      } else {
        const cur = APP_STATE.proctoringSessions[idx];
        const baseEnd = cur.expiresAt ? new Date(cur.expiresAt).getTime() : Date.now();
        APP_STATE.proctoringSessions[idx] = {
          ...cur,
          expiresAt: new Date(Math.max(Date.now(), baseEnd) + extraMinutes * 60000).toISOString(),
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
    showToast('Gagal menambahkan waktu ekstra: ' + err.message, 'error');
  }
}

export async function handleForceFinishSession(sessionId) {
  const session = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === String(sessionId));
  const label = session ? `${session.studentName} (${session.examCode})` : sessionId;

  const confirmed = window.confirm(
    `Paksa selesaikan ujian untuk ${label}?\n\nSistem akan langsung mengunci ujian peserta dan menghitung nilai akhir berdasarkan jawaban terakhir yang tersimpan.`
  );
  if (!confirmed) return;

  showLoader('Menyelesaikan sesi ujian peserta...');
  try {
    const res = await runServer('forceFinishStudentSession', APP_STATE.token, sessionId);
    if (!res || res.success === false) {
      hideLoader();
      showToast((res && res.message) || 'Gagal menyelesaikan sesi ujian peserta.', 'error');
      return;
    }

    APP_STATE.proctoringSessions = APP_STATE.proctoringSessions.filter(s => s.sessionId !== String(sessionId));
    updateProctoringTabBadge();
    renderLiveProctoringTable();
    await loadAdminDashboard(false);
    hideLoader();
    showToast(res.message || `Sesi ujian ${label} berhasil diselesaikan.`, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menyelesaikan sesi ujian peserta: ' + err.message, 'error');
  }
}

export async function handleResetStudentSessionFromProctor(sessionId) {
  const session = (APP_STATE.proctoringSessions || []).find(s => s.sessionId === String(sessionId));
  const label = session ? `${session.studentName} (${session.examCode})` : sessionId;

  const confirmed = window.confirm(
    `Reset sesi ujian aktif untuk ${label}?\n\nSesi berjalan akan dihapus sehingga peserta dapat masuk ulang dan memulai ujian dari awal.`
  );
  if (!confirmed) return;

  showLoader('Mereset sesi ujian peserta...');
  try {
    const res = await runServer('resetStudentExamSession', APP_STATE.token, sessionId);
    hideLoader();
    if (!res || res.success === false) {
      showToast((res && res.message) || 'Gagal mereset sesi ujian peserta.', 'error');
      return;
    }

    APP_STATE.proctoringSessions = APP_STATE.proctoringSessions.filter(s => s.sessionId !== String(sessionId));
    updateProctoringTabBadge();
    renderLiveProctoringTable();
    showToast(res.message || `Sesi ujian ${label} berhasil direset.`, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal mereset sesi ujian peserta: ' + err.message, 'error');
  }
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
          const ts = formatDateTimeWIB(item.timestamp || item.waktu || item.created_at);
          const reason = item.reason || item.jenis || 'Meninggalkan tab / jendela ujian';
          const detail = item.detail || item.keterangan || '';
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

// -------------------------------------------------------------------------
// PENGATURAN UJIAN & KEAMANAN ADMIN
// -------------------------------------------------------------------------
export function populateAdminConfigForm() {
  const cfg = APP_STATE.adminData.config;
  document.getElementById('cfg-jenis-ujian').value = cfg.jenisUjian || '';
  document.getElementById('cfg-nama-mapel').value = cfg.namaMapel || '';
  document.getElementById('cfg-nama-univ').value = cfg.namaUniversitas || '';
  document.getElementById('cfg-nama-kelas').value = cfg.namaKelas || '';
  document.getElementById('cfg-durasi').value = cfg.durasiMenit || 60;
  document.getElementById('cfg-kode-sesi').value = cfg.kodeUjian || cfg.kodeSesi || 'MK-01';
  document.getElementById('cfg-status-ujian').value =
    cfg.statusManual || (cfg.statusUjian === 'DITUTUP' ? 'DITUTUP' : 'AKTIF');
  document.getElementById('cfg-tampilkan-pembahasan').value = cfg.tampilkanPembahasan || 'TIDAK';
  document.getElementById('cfg-waktu-buka').value = toLocalDatetimeInput(cfg.waktuBuka);
  document.getElementById('cfg-waktu-tutup').value = toLocalDatetimeInput(cfg.waktuTutup);

  const elAcakSoal = document.getElementById('cfg-acak-soal');
  const elAcakOpsi = document.getElementById('cfg-acak-opsi');
  const elJumlahTampil = document.getElementById('cfg-jumlah-tampil');
  if (elAcakSoal) elAcakSoal.value = cfg.acakSoal ? 'YA' : 'TIDAK';
  if (elAcakOpsi) elAcakOpsi.value = cfg.acakOpsi ? 'YA' : 'TIDAK';
  if (elJumlahTampil) elJumlahTampil.value = Number(cfg.jumlahSoalTampil) > 0 ? Number(cfg.jumlahSoalTampil) : 0;
}

export async function handleSaveConfig(e) {
  e.preventDefault();
  const payload = {
    idUjian: APP_STATE.selectedExamId,
    jenisUjian: document.getElementById('cfg-jenis-ujian').value.trim(),
    namaMapel: document.getElementById('cfg-nama-mapel').value.trim(),
    namaUniversitas: document.getElementById('cfg-nama-univ').value.trim(),
    namaKelas: document.getElementById('cfg-nama-kelas').value.trim(),
    durasiMenit: Number(document.getElementById('cfg-durasi').value),
    kodeUjian: document.getElementById('cfg-kode-sesi').value.trim().toUpperCase(),
    statusUjian: document.getElementById('cfg-status-ujian').value,
    tampilkanPembahasan: document.getElementById('cfg-tampilkan-pembahasan').value,
    waktuBuka: toIsoFromLocalInput(document.getElementById('cfg-waktu-buka').value),
    waktuTutup: toIsoFromLocalInput(document.getElementById('cfg-waktu-tutup').value),
    acakSoal: document.getElementById('cfg-acak-soal')?.value === 'YA',
    acakOpsi: document.getElementById('cfg-acak-opsi')?.value === 'YA',
    jumlahSoalTampil: Math.max(0, Number(document.getElementById('cfg-jumlah-tampil')?.value || 0))
  };

  showLoader('Menyimpan konfigurasi mata kuliah...');
  try {
    const res = await runServer('saveExamConfig', APP_STATE.token, payload, APP_STATE.selectedExamId);
    if (!res.success) {
      hideLoader();
      showToast(res.message, 'error');
      return;
    }
    await loadAdminDashboard(false);
    hideLoader();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menyimpan konfigurasi: ' + err.message, 'error');
  }
}

export async function handleChangeAdminPassword(e) {
  e.preventDefault();
  const oldPass = document.getElementById('cfg-old-admin-pass').value;
  const newPass = document.getElementById('cfg-new-admin-pass').value;

  showLoader('Memperbarui password admin...');
  try {
    const res = await runServer('changeAdminPassword', APP_STATE.token, oldPass, newPass);
    hideLoader();
    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }
    document.getElementById('cfg-old-admin-pass').value = '';
    document.getElementById('cfg-new-admin-pass').value = '';
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal memperbarui password: ' + err.message, 'error');
  }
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
    const kode = APP_STATE.adminData.config.kodeUjian || 'MK';
    fileName = `Template_Soal_${kode}.xlsx`;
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
        Bobot: 10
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
        Bobot: 15
      }
    ];
  } else {
    fileName = 'Template_Akun_Mahasiswa_CBT.xlsx';
    rows = [
      { Nama_Mahasiswa: 'Contoh Mahasiswa 1', Kelas: 'Kelas A', Password: 'mhs123', NIM: '' },
      { Nama_Mahasiswa: 'Contoh Mahasiswa 2', Kelas: 'Kelas B', Password: 'mhs123', NIM: '' }
    ];
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Template');
  XLSX.writeFile(wb, fileName);
}

export async function handleExcelImport(event, type) {
  const file = event.target.files && event.target.files[0];
  event.target.value = '';
  if (!file) return;

  if (typeof XLSX === 'undefined') {
    showToast('Pustaka Excel (SheetJS) belum termuat.', 'error');
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array' });
    const firstSheetName = wb.SheetNames[0];
    const ws = wb.Sheets[firstSheetName];
    const jsonRows = XLSX.utils.sheet_to_json(ws, { defval: '' });

    if (!jsonRows || jsonRows.length === 0) {
      showToast('File Excel kosong atau tidak memiliki baris data.', 'warning');
      return;
    }

    showLoader(type === 'soal' ? 'Mengimpor soal ke mata kuliah aktif...' : 'Mengimpor akun mahasiswa dari file Excel...');

    const res =
      type === 'soal'
        ? await runServer('importQuestionsBatch', APP_STATE.token, jsonRows, APP_STATE.selectedExamId)
        : await runServer('importStudentsBatch', APP_STATE.token, jsonRows);
    await loadAdminDashboard(false);
    hideLoader();

    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal membaca atau mengimpor file Excel: ' + err.message, 'error');
  }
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
  if (!editor || !sizePx) return;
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
    } catch (e) {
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

let isGuideEditorInitialized = false;

export function initAdminGuideEditorEvents() {
  if (isGuideEditorInitialized) return;
  const toolbar = document.getElementById('cbt-guide-toolbar');
  const editor = document.getElementById('cbt-guide-editor');
  const sizeSelect = document.getElementById('cbt-guide-fontsize');
  const btnSave = document.getElementById('btn-save-cbt-guide');
  const btnReset = document.getElementById('btn-reset-cbt-guide');

  if (!editor && !btnSave && !btnReset) return;
  isGuideEditorInitialized = true;

  if (toolbar && editor) {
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

  if (sizeSelect) {
    sizeSelect.addEventListener('change', e => {
      if (e.target.value) {
        applyGuideFontSize(e.target.value);
        e.target.value = '';
      }
    });
  }

  if (editor) {
    editor.addEventListener('input', updateGuideLivePreview);
  }

  if (btnReset) {
    btnReset.addEventListener('click', () => {
      APP_STATE.cbtGuideHtml = sanitizeGuideHtml(DEFAULT_CBT_GUIDE_HTML);
      syncAdminGuideEditorFromState();
      const loginGuide = document.getElementById('login-cbt-guide-content');
      if (loginGuide) loginGuide.innerHTML = APP_STATE.cbtGuideHtml;
      showToast('Konten editor dikembalikan ke petunjuk default (belum disimpan ke server).', 'info');
    });
  }

  if (btnSave) {
    btnSave.addEventListener('click', async () => {
      if (!editor) return;
      const cleanHtml = sanitizeGuideHtml(editor.innerHTML);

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
        showToast(err.message || 'Terjadi kesalahan saat menyimpan petunjuk CBT.', 'error');
      }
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
  switchAdminTab,
  stopProctoringTimers,
  toggleProctoringAutoRefresh,
  refreshProctoringDataNow,
  renderLiveProctoringTable,
  openAddExtraTimeModal,
  closeAddExtraTimeModal,
  setExtraTimePreset,
  handleAddExtraTimeSubmit,
  handleForceFinishSession,
  handleResetStudentSessionFromProctor,
  openProctorViolationLogModal,
  populateAdminConfigForm,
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

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    closeAddExtraTimeModal();
    closeNewExamModal();
  }
});
