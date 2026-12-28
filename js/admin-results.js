import { APP_STATE, UI_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import { loadAdminDashboard, confirmDestructiveAction } from './admin-core.js';

// =========================================================================
// B. REKAP HASIL UJIAN & INSPEKSI JAWABAN PER BUTIR
// =========================================================================
function buildStudentNimLookup() {
  const students = Array.isArray(APP_STATE.adminData?.students) ? APP_STATE.adminData.students : [];
  const byNameClass = new Map();
  const byNameOnly = new Map();

  students.forEach(s => {
    const nimVal = String(
      s?.nim ?? s?.NIM ?? s?.nimMahasiswa ?? s?.nim_mahasiswa ?? s?.nomorInduk ?? ''
    ).trim();
    if (!nimVal) return;

    const nameKey = String(s?.namaMahasiswa ?? s?.nama_mahasiswa ?? s?.nama ?? '').trim().toLowerCase();
    const classKey = String(s?.kelas ?? s?.namaKelas ?? s?.nama_kelas ?? '').trim().toLowerCase();

    if (nameKey && classKey) {
      byNameClass.set(`${nameKey}|||${classKey}`, nimVal);
    }
    if (nameKey && !byNameOnly.has(nameKey)) {
      byNameOnly.set(nameKey, nimVal);
    }
  });

  return { byNameClass, byNameOnly };
}

function sanitizeSpreadsheetCell(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  const s = String(val);
  if (/^\s*[=+\-@\t\r\n]/.test(s) && s.trim() !== '-') {
    return `'${s}`;
  }
  return s;
}

function getNumericMinMax(values) {
  if (!Array.isArray(values) || values.length === 0) return { min: 0, max: 0 };
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    const n = Number(values[i]) || 0;
    if (n < min) min = n;
    if (n > max) max = n;
  }
  return { min, max };
}

function getSafeKkmValue(cfg) {
  const raw = cfg?.kkm;
  if (raw === null || raw === undefined || String(raw).trim() === '') return 70;
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 && num <= 100 ? num : 70;
}

function isEssayQuestionType(val) {
  const token = String(val || '').trim().toLowerCase();
  return token === 'esai' || token === 'essay' || token === 'uraian';
}

function getQuestionEssayStatus(q, det) {
  if (!isEssayQuestionType(q?.jenisSoal)) return null;
  if (det?.dikoreksi === true) return 'graded';
  if (det?.dikoreksi === false) return 'pending';

  const rawStatus = String(det?.statusKoreksi ?? det?.status_koreksi ?? det?.statusPenilaian ?? '').trim().toLowerCase();
  const hasNumericScore = det?.skor !== undefined && det?.skor !== null && String(det.skor).trim() !== '' && Number.isFinite(Number(det.skor));
  if (
    rawStatus === 'graded' ||
    rawStatus === 'selesai' ||
    rawStatus === 'dinilai' ||
    det?.sudahDinilai === true ||
    det?.koreksiSelesai === true
  ) {
    return 'graded';
  }
  if (
    rawStatus === 'pending' ||
    rawStatus === 'belum' ||
    rawStatus === 'menunggu' ||
    rawStatus === 'menunggu_koreksi' ||
    rawStatus === 'sebagian_dikoreksi' ||
    det?.perluKoreksi === true ||
    !hasNumericScore
  ) {
    return 'pending';
  }
  return 'graded';
}

function getResultGraduationMeta(record, kkmValue) {
  const safeKkm = Number.isFinite(Number(kkmValue)) ? Number(kkmValue) : 70;
  const rawKoreksi = String(record?.statusKoreksi ?? 'SELESAI').trim().toUpperCase();
  const isPending = rawKoreksi === 'MENUNGGU_KOREKSI' || rawKoreksi === 'SEBAGIAN_DIKOREKSI';
  if (isPending) {
    return {
      status: 'MENUNGGU_KOREKSI',
      label: 'Menunggu Koreksi',
      shortLabel: 'Pending',
      isPending: true,
      reason: record?.alasanKelulusan || 'Menunggu penyelesaian koreksi manual soal esai.'
    };
  }

  const rawKelulusan = String(record?.statusKelulusan || '').trim().toUpperCase();
  if (rawKelulusan === 'TIDAK_LULUS') {
    return {
      status: 'TIDAK_LULUS',
      label: 'Belum Lulus',
      shortLabel: 'Belum',
      isPending: false,
      reason: record?.alasanKelulusan || `Belum memenuhi KKM (${safeKkm}) atau syarat minimal tiap bagian.`
    };
  }
  if (rawKelulusan === 'LULUS') {
    return {
      status: 'LULUS',
      label: 'Lulus KKM',
      shortLabel: 'Lulus',
      isPending: false,
      reason: record?.alasanKelulusan || `Memenuhi KKM (${safeKkm}).`
    };
  }

  const nilaiAkhir = Number(record?.nilaiAkhir) || 0;
  const isPassed = nilaiAkhir >= safeKkm;
  return {
    status: isPassed ? 'LULUS' : 'TIDAK_LULUS',
    label: isPassed ? 'Lulus KKM' : 'Belum Lulus',
    shortLabel: isPassed ? 'Lulus' : 'Belum',
    isPending: false,
    reason: isPassed ? `Memenuhi KKM (${safeKkm}).` : `Nilai akhir (${nilaiAkhir}) di bawah KKM (${safeKkm}).`
  };
}

export function resolveStudentNim(record, cachedLookup = null) {
  if (!record || typeof record !== 'object') return '';

  const directNim = String(
    record.nim ??
    record.NIM ??
    record.nimMahasiswa ??
    record.nim_mahasiswa ??
    record.nomorInduk ??
    ''
  ).trim();
  if (directNim && directNim !== '-') return directNim;

  const { byNameClass, byNameOnly } = cachedLookup || buildStudentNimLookup();
  const nameKey = String(record.namaMahasiswa ?? record.nama_mahasiswa ?? record.nama ?? '').trim().toLowerCase();
  const classKey = String(record.kelas ?? record.namaKelas ?? record.nama_kelas ?? '').trim().toLowerCase();

  if (nameKey && classKey && byNameClass.has(`${nameKey}|||${classKey}`)) {
    return byNameClass.get(`${nameKey}|||${classKey}`);
  }
  if (nameKey && byNameOnly.has(nameKey)) {
    return byNameOnly.get(nameKey);
  }
  return '';
}

function shouldShowNimColumn(rows, cachedLookup = null) {
  if (APP_STATE.adminData?.hasNimColumn) return true;
  const list = Array.isArray(rows) ? rows : (APP_STATE.adminData?.results || []);
  const lookup = cachedLookup || buildStudentNimLookup();
  return list.some(r => Boolean(resolveStudentNim(r, lookup)));
}

function ensureResultsSortByNimOption() {
  document.getElementById('filter-result-nim')?.remove();
  const sortSelect = document.getElementById('filter-result-sort');
  if (!sortSelect) return;

  const exists = Array.from(sortSelect.options).some(opt => opt.value === 'nim_asc');
  if (!exists) {
    const opt = document.createElement('option');
    opt.value = 'nim_asc';
    opt.textContent = 'Urut: NIM';
    sortSelect.appendChild(opt);
  }
}

export function populateResultsClassFilter() {
  ensureResultsSortByNimOption();
  const select = document.getElementById('filter-result-class');
  if (!select) return;
  const currentVal = select.value;
  const classes = Array.from(new Set((APP_STATE.adminData?.results || []).map(r => r.kelas).filter(Boolean))).sort();
  select.innerHTML = '<option value="">Semua Kelas</option>' +
    classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (classes.includes(currentVal)) {
    select.value = currentVal;
  }
}

export function getFilteredSortedResults() {
  ensureResultsSortByNimOption();
  const search = (document.getElementById('filter-result-search')?.value || '').trim().toLowerCase();
  const kelasFilter = document.getElementById('filter-result-class')?.value || '';
  const sortBy = document.getElementById('filter-result-sort')?.value || '';
  const nimLookup = buildStudentNimLookup();

  let rows = (APP_STATE.adminData?.results || []).filter(r => {
    const resolvedNim = resolveStudentNim(r, nimLookup).toLowerCase();
    const namaStr = String(r.namaMahasiswa || '').toLowerCase();
    const kelasStr = String(r.kelas || '').toLowerCase();

    const matchSearch = !search ||
      namaStr.includes(search) ||
      kelasStr.includes(search) ||
      resolvedNim.includes(search);

    const matchKelas = !kelasFilter || r.kelas === kelasFilter;

    return matchSearch && matchKelas;
  });

  rows = rows.slice().sort((a, b) => {
    if (sortBy === 'nim_asc') {
      const nimA = resolveStudentNim(a, nimLookup);
      const nimB = resolveStudentNim(b, nimLookup);
      if (!nimA && !nimB) return 0;
      if (!nimA) return 1;
      if (!nimB) return -1;
      return nimA.localeCompare(nimB, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (sortBy === 'score_desc') return (Number(b.nilaiAkhir) || 0) - (Number(a.nilaiAkhir) || 0);
    if (sortBy === 'score_asc') return (Number(a.nilaiAkhir) || 0) - (Number(b.nilaiAkhir) || 0);
    if (sortBy === 'name_asc') {
      return String(a.namaMahasiswa || '').localeCompare(String(b.namaMahasiswa || ''), 'id', { sensitivity: 'base' });
    }
    if (sortBy === 'newest') {
      const tA = a.timestampIso ? Date.parse(a.timestampIso) : 0;
      const tB = b.timestampIso ? Date.parse(b.timestampIso) : 0;
      return (Number.isFinite(tB) ? tB : 0) - (Number.isFinite(tA) ? tA : 0);
    }
    if (sortBy === 'violation_desc') {
      return (Number(b.pelanggaranTab) || 0) - (Number(a.pelanggaranTab) || 0);
    }
    return 0;
  });

  return rows;
}

export function renderResultsTable() {
  ensureResultsSortByNimOption();
  ensureResultsExcelExportUi();
  ensureExamReportPrintUi();
  ensureResultsBatchDeleteDropdownUi();
  const allResults = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results : [];
  const filtered = getFilteredSortedResults();
  const nimLookup = buildStudentNimLookup();
  const hasNim = shouldShowNimColumn(allResults, nimLookup);
  const questionMap = new Map(
    (Array.isArray(APP_STATE.adminData?.questions) ? APP_STATE.adminData.questions : [])
      .map(q => [String(q?.idSoal ?? '').trim(), q])
  );
  const kpiTotal = document.getElementById('kpi-total-participants');
  const kpiAvg = document.getElementById('kpi-avg-score');
  const kpiMax = document.getElementById('kpi-max-score');
  const kpiViol = document.getElementById('kpi-total-violations');

  if (kpiTotal) kpiTotal.textContent = allResults.length;
  const kkmValue = getSafeKkmValue(APP_STATE.adminData?.config);
  if (allResults.length > 0) {
    const sumScore = allResults.reduce((acc, r) => acc + (Number(r.nilaiAkhir) || 0), 0);
    const { max: maxScore } = getNumericMinMax(allResults.map(r => r.nilaiAkhir));
    const sumViol = allResults.reduce((acc, r) => acc + (Number(r.pelanggaranTab) || 0), 0);
    const gradMetas = allResults.map(r => getResultGraduationMeta(r, kkmValue));
    const pendingCount = gradMetas.filter(m => m.isPending).length;
    const finalCount = allResults.length - pendingCount;
    const passedCount = gradMetas.filter(m => m.status === 'LULUS').length;
    const passPct = finalCount > 0 ? ((passedCount / finalCount) * 100).toFixed(1) : '0.0';

    if (kpiAvg) {
      const pendingNote = pendingCount > 0
        ? `<span class="block text-[11.5px] font-medium tracking-normal leading-normal text-[#92400e] mt-0.5">Menunggu koreksi esai: ${pendingCount} peserta</span>`
        : '';
      kpiAvg.innerHTML = `${(sumScore / allResults.length).toFixed(2)}${pendingCount > 0 ? ' <span class="text-[11px] font-medium text-[#92400e] tracking-normal">(sementara)</span>' : ''} <span class="block text-[12px] font-semibold tracking-normal leading-normal text-[#1aae39] mt-0.5">Lulus KKM ${kkmValue}: ${passedCount}/${finalCount || allResults.length} (${passPct}%)</span>${pendingNote}`;
    }
    if (kpiMax) kpiMax.textContent = maxScore;
    if (kpiViol) kpiViol.textContent = sumViol;
  } else {
    if (kpiAvg) kpiAvg.textContent = '0';
    if (kpiMax) kpiMax.textContent = '0';
    if (kpiViol) kpiViol.textContent = '0';
  }

  const headRow = document.getElementById('results-table-head-row');
  const tbody = document.getElementById('admin-results-tbody');
  if (!headRow || !tbody) return;
  headRow.innerHTML = `
    <th class="py-3 px-4 w-10">
      <input type="checkbox" id="check-all-results" onchange="toggleSelectAll('res-row-check', this.checked)" class="w-4 h-4 rounded accent-[#0075de]" />
    </th>
    <th class="py-3 px-4">Waktu Kumpul</th>
    <th class="py-3 px-4">Nama Mahasiswa</th>
    ${hasNim ? '<th class="py-3 px-4">NIM</th>' : ''}
    <th class="py-3 px-4">Kelas</th>
    <th class="py-3 px-4">Nilai Akhir</th>
    <th class="py-3 px-4">Benar / Salah</th>
    <th class="py-3 px-4">Pelanggaran Tab</th>
    <th class="py-3 px-4">Status</th>
  `;

  const colSpan = hasNim ? 9 : 8;
  UI_STATE.currentFilteredResults = filtered;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="py-10 text-center text-[#615d59]">Belum ada data hasil ujian yang cocok dengan filter ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((r, idx) => {
    const nimVal = resolveStudentNim(r, nimLookup);
    const violCount = Number(r.pelanggaranTab) || 0;
    const nilaiAkhir = Number(r.nilaiAkhir) || 0;
    const totalBenar = Number(r.totalBenar) || 0;
    const totalSalah = Number(r.totalSalah) || 0;
    const violBadge = violCount > 0
      ? `<button type="button" onclick="event.stopPropagation(); openViolationLogModal(${idx})"
          title="Klik untuk melihat linimasa kronologi pelanggaran peserta"
          class="notion-pill px-2.5 py-1 bg-[#dd5b00]/[0.08] hover:bg-[#dd5b00]/[0.16] text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5 transition-colors cursor-pointer">
          <span class="w-1.5 h-1.5 rounded-full bg-[#dd5b00]"></span>
          <span>${escapeHtml(violCount)}x</span>
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3 text-[#dd5b00] shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        </button>`
      : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">0</span>`;
    const gradMeta = getResultGraduationMeta(r, kkmValue);
    const kkmBadgeHtml = gradMeta.isPending
      ? `<div class="mt-1"><span class="notion-pill px-2 py-0.5 bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40 text-[11px] font-semibold inline-block" title="${escapeHtml(gradMeta.reason)}">Nilai Sementara</span></div>`
      : gradMeta.status === 'LULUS'
        ? `<div class="mt-1"><span class="notion-pill px-2 py-0.5 bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30 text-[11px] font-semibold inline-block" title="${escapeHtml(gradMeta.reason)}">Lulus KKM</span></div>`
        : `<div class="mt-1"><span class="notion-pill px-2 py-0.5 bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30 text-[11px] font-semibold inline-block" title="${escapeHtml(gradMeta.reason)}">Belum Lulus</span></div>`;

    const jmlPgRow = Number(r.jumlahSoalPg) || 0;
    const jmlEsaiRow = Number(r.jumlahSoalEsai) || 0;
    const esaiDoneRow = Number(r.esaiSudahDikoreksi) || 0;
    const essayBadgeHtml = jmlEsaiRow > 0
      ? (gradMeta.isPending
          ? `<div class="mt-1">
              <button type="button" onclick="event.stopPropagation(); openEssayGradingModalFromRow(${idx})"
                title="Klik untuk membuka modal koreksi rubrik esai peserta ini"
                class="notion-pill px-2 py-0.5 bg-[#fef3c7] hover:bg-[#fde68a] text-[#92400e] border border-[#f59e0b]/50 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors">
                <span class="w-1.5 h-1.5 rounded-full bg-[#f59e0b]"></span>
                <span>Perlu Koreksi Esai (${esaiDoneRow}/${jmlEsaiRow})</span>
              </button>
            </div>`
          : `<div class="mt-1">
              <button type="button" onclick="event.stopPropagation(); openEssayGradingModalFromRow(${idx})"
                title="Klik untuk meninjau atau mengubah nilai esai"
                class="notion-pill px-2 py-0.5 bg-[#e7f6ea] hover:bg-[#d1f0d8] text-[#116424] border border-[#1aae39]/30 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer transition-colors">
                <span class="w-1.5 h-1.5 rounded-full bg-[#1aae39]"></span>
                <span>Esai Selesai (${esaiDoneRow}/${jmlEsaiRow})</span>
              </button>
            </div>`)
      : '';
    const speedInfo = evaluateResultTimingStats(r, null, questionMap);
    const speedHintHtml = speedInfo.isSpeeding
      ? `<div class="mt-1">
          <span class="notion-pill px-2 py-0.5 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 text-[11px] font-semibold inline-flex items-center gap-1"
            title="Klik baris ini untuk memeriksa rincian durasi per soal">
            <span class="w-1.5 h-1.5 rounded-full bg-[#dd5b00]"></span>
            <span>Speeding &bull; ~${speedInfo.avgSecPerItem} dtk/soal</span>
          </span>
        </div>`
      : '';
    return `
      <tr onclick="openStudentResultDetailModal(${idx})"
        title="Klik untuk melihat rincian jawaban per soal"
        class="hover:bg-[#0075de]/[0.04] cursor-pointer transition-colors group">
        <td class="py-3.5 px-4" onclick="event.stopPropagation()">
          <input type="checkbox" class="res-row-check w-4 h-4 rounded accent-[#0075de]"
            data-id="${escapeHtml(r.id || '')}"
            data-mhs-id="${escapeHtml(r.mahasiswaId || '')}"
            data-nim="${escapeHtml(nimVal || '')}"
            data-nama="${escapeHtml(r.namaMahasiswa || '')}"
            data-ts="${escapeHtml(r.timestampIso || '')}"
            data-sesi="${escapeHtml(r.idSesi || '')}" />
        </td>
        <td class="py-3.5 px-4 text-[13px] text-[#615d59] whitespace-nowrap">${escapeHtml(r.timestamp)}</td>
        <td class="py-3.5 px-4">
          <div class="font-semibold text-[#000000] group-hover:text-[#0075de] transition-colors flex items-center gap-1.5">
            <span>${escapeHtml(r.namaMahasiswa)}</span>
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#0075de] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /> <circle cx="12" cy="12" r="3" /></svg>
          </div>
        </td>
        ${hasNim ? `<td class="py-3.5 px-4 text-[13px] font-mono text-[#615d59]">${escapeHtml(nimVal || '-')}</td>` : ''}
        <td class="py-3.5 px-4 whitespace-nowrap"><span class="notion-pill whitespace-nowrap inline-block px-2.5 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${escapeHtml(r.kelas)}</span></td>
        <td class="py-3.5 px-4">
          <div class="font-bold text-[#0075de] text-[15px]">${escapeHtml(nilaiAkhir)}</div>
          ${kkmBadgeHtml}
        </td>
        <td class="py-3.5 px-4 text-[13px]">
          ${jmlEsaiRow > 0 && jmlPgRow === 0
            ? `<span class="text-[#31302e] font-medium">Esai: ${esaiDoneRow}/${jmlEsaiRow} dikoreksi</span>`
            : `<div><span class="text-[#000000] font-medium">${escapeHtml(totalBenar)} Benar</span><span class="text-[#a39e98] mx-1">/</span><span class="text-[#615d59]">${escapeHtml(totalSalah)} Salah</span></div>${jmlEsaiRow > 0 ? `<div class="text-[11px] text-[#615d59] mt-0.5">Esai: ${esaiDoneRow}/${jmlEsaiRow} dinilai</div>` : ''}`}
        </td>
        <td class="py-3.5 px-4">${violBadge}</td>
        <td class="py-3.5 px-4 text-[13px] text-[#615d59]">
          <div>${escapeHtml(r.statusPengumpulan)}</div>
          ${speedHintHtml}
          ${essayBadgeHtml}
        </td>
      </tr>
    `;
  }).join('');
}

export function openStudentResultDetailModal(filteredIdx) {
  const record = UI_STATE.currentFilteredResults[filteredIdx];
  if (!record) return;

  UI_STATE.activeDetailResult = record;
  UI_STATE.activeDetailFilter = 'all';

  const cfg = APP_STATE.adminData?.config || {};
  document.getElementById('detail-modal-student-name').textContent = record.namaMahasiswa || '-';
  document.getElementById('detail-modal-student-class').textContent = record.kelas || '-';

  const nimVal = resolveStudentNim(record);
  const nimEl = document.getElementById('detail-modal-student-nim');
  if (nimVal) {
    nimEl.textContent = 'NIM: ' + nimVal;
    nimEl.classList.remove('hidden');
  } else {
    nimEl.classList.add('hidden');
  }

  syncOpenDetailModalSummary(record);
  document.getElementById('detail-modal-violation').textContent = `${Number(record.pelanggaranTab) || 0}x`;

  filterStudentResultDetailItems('all');
  document.getElementById('modal-result-detail').classList.remove('hidden');
}

export function closeStudentResultDetailModal() {
  const modal = document.getElementById('modal-result-detail');
  if (modal) modal.classList.add('hidden');
  const body = document.getElementById('detail-modal-body');
  if (body) body.innerHTML = '';
  UI_STATE.activeDetailResult = null;
  UI_STATE.activeDetailFilter = 'all';
}

export function openViolationLogModal(filteredIdx) {
  const record = typeof filteredIdx === 'number'
    ? UI_STATE.currentFilteredResults[filteredIdx]
    : UI_STATE.activeDetailResult;
  if (!record) return;

  const cfg = APP_STATE.adminData?.config || {};
  const logs = Array.isArray(record.logPelanggaran) ? record.logPelanggaran : [];

  const violCount = Number(record.pelanggaranTab) || 0;
  document.getElementById('vlog-modal-total-badge').textContent = `${violCount}x Pelanggaran`;
  const nimVal = resolveStudentNim(record);
  document.getElementById('vlog-modal-student-info').textContent =
    `${record.namaMahasiswa}${nimVal ? ` (NIM: ${nimVal})` : ''} • ${record.kelas} • [${cfg.kodeUjian || record.kodeSesi || '-'}] ${cfg.namaMapel || ''}`;

  const bodyEl = document.getElementById('vlog-modal-body');

  if (logs.length === 0) {
    bodyEl.innerHTML = violCount > 0
      ? `<div class="p-4 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[14px] text-[#793400]">
          Tercatat <strong>${escapeHtml(violCount)}x</strong> pelanggaran tab/jendela pada sesi ini, namun rincian stempel waktu tidak tersedia (data direkam sebelum fitur audit log diaktifkan).
        </div>`
      : `<div class="py-8 text-center text-[14px] text-[#615d59]">Tidak ada pelanggaran yang tercatat pada sesi ini.</div>`;
  } else {
    bodyEl.innerHTML = logs.map((item, idx) => {
      const nomor = item.no || (idx + 1);
      const waktu = item.waktu || (item.timestampIso ? new Date(item.timestampIso).toLocaleString('id-ID') : '-');
      const jenis = item.jenis || 'Pindah Tab / Jendela';
      const keterangan = item.keterangan || 'Peserta terdeteksi meninggalkan layar ujian';

      return `
        <div class="flex items-start gap-3.5 p-3.5 rounded-[10px] border border-[#e6e6e6] bg-[#f6f5f4]/50">
          <div class="w-7 h-7 rounded-full bg-[#dd5b00]/10 border border-[#dd5b00]/30 text-[#793400] font-semibold text-[12px] flex items-center justify-center shrink-0 mt-0.5">
            #${escapeHtml(nomor)}
          </div>
          <div class="flex-1 min-w-0 space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="notion-pill px-2.5 py-0.5 bg-white text-[#793400] border border-[#dd5b00]/30">
                ${escapeHtml(jenis)}
              </span>
              <span class="text-[12px] font-mono text-[#615d59]">
                ${escapeHtml(waktu)}
              </span>
            </div>
            <p class="text-[14px] text-[#31302e] leading-snug">
              ${escapeHtml(keterangan)}
            </p>
          </div>
        </div>
      `;
    }).join('');
  }

  document.getElementById('modal-violation-log').classList.remove('hidden');
}

export function closeViolationLogModal() {
  const modal = document.getElementById('modal-violation-log');
  if (modal) modal.classList.add('hidden');
  const bodyEl = document.getElementById('vlog-modal-body');
  if (bodyEl) bodyEl.innerHTML = '';
}

window.openViolationLogModal = openViolationLogModal;
window.closeViolationLogModal = closeViolationLogModal;

const SPEEDING_MIN_ANSWERED = 3; // Minimal 3 soal terukur agar evaluasi rata-rata valid
const SPEEDING_CRITICAL_AVG_SEC = 8; // Rata-rata < 8 dtk/soal -> Speeding Kritis
const SPEEDING_WARNING_AVG_SEC = 15; // Rata-rata < 15 dtk/soal -> Terlalu Cepat
const SPEEDING_FAST_ITEM_SEC = 5; // Butir dijawab <= 5 detik dihitung sebagai jawaban kilat

function formatCompactSeconds(totalSec) {
  const sec = Math.max(0, Math.round(Number(totalSec) || 0));
  if (sec < 60) return `${sec} dtk`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} mnt ${s} dtk` : `${m} mnt`;
}

function normalizeDetailJawabanMap(record) {
  let raw = record?.detailJawaban ?? record?.detail_jawaban ?? null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (_) {
      raw = null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const clean = {};
  Object.entries(raw).forEach(([idSoal, detailVal]) => {
    const key = String(idSoal || '').trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') return;
    clean[key] = detailVal;
  });
  return clean;
}

function normalizeResultWaktuPerSoal(record) {
  let raw = record?.waktuPerSoal ?? record?.waktu_per_soal ?? null;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch (_) {
      raw = null;
    }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const clean = {};
  Object.entries(raw).forEach(([idSoal, secVal]) => {
    const key = String(idSoal || '').trim();
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') return;
    const sec = Number(secVal);
    clean[key] = Number.isFinite(sec) ? Math.min(86400, Math.max(0, Math.round(sec))) : 0;
  });
  return clean;
}

function getQuestionSpeedThresholdSec(qMeta) {
  const custom = Number(
    qMeta?.ambangWaktuDetik ??
    qMeta?.ambang_waktu_detik ??
    qMeta?.ambangWaktu ??
    qMeta?.ambang_waktu ??
    qMeta?.speedThreshold ??
    0
  );
  if (Number.isFinite(custom) && custom > 0) return custom;
  return SPEEDING_FAST_ITEM_SEC;
}

function evaluateResultTimingStats(record, itemsWithStatus = null, questionMap = null) {
  const waktuMap = normalizeResultWaktuPerSoal(record);
  const hasAnyTiming = Object.keys(waktuMap).length > 0;
  const detailMap = normalizeDetailJawabanMap(record);

  let answeredTimedCount = 0;
  let totalTimedSec = 0;
  let fastItemsCount = 0;
  let fastestItem = null;
  let slowestItem = null;
  let maxBarSec = 30;
  const usedThresholds = new Set();

  if (hasAnyTiming) {
    if (Array.isArray(itemsWithStatus) && itemsWithStatus.length > 0) {
      const timedItems = itemsWithStatus.filter(it => it.itemSeconds !== null);
      const answeredTimedItems = timedItems.filter(it => Boolean(it.studentAns));
      const baseItems = answeredTimedItems.length > 0 ? answeredTimedItems : timedItems;

      if (baseItems.length > 0) {
        answeredTimedCount = baseItems.length;
        totalTimedSec = baseItems.reduce((sum, it) => sum + it.itemSeconds, 0);
        baseItems.forEach(it => {
          const threshold = getQuestionSpeedThresholdSec(it.q);
          usedThresholds.add(threshold);
          if (Boolean(it.studentAns) && it.itemSeconds > 0 && it.itemSeconds <= threshold) {
            fastItemsCount += 1;
          }
        });

        const positiveItems = baseItems.filter(it => it.itemSeconds > 0);
        if (positiveItems.length > 0) {
          fastestItem = positiveItems.reduce((min, it) => (it.itemSeconds < min.itemSeconds ? it : min), positiveItems[0]);
          slowestItem = positiveItems.reduce((max, it) => (it.itemSeconds > max.itemSeconds ? it : max), positiveItems[0]);
        }
        maxBarSec = Math.max(30, ...timedItems.map(it => it.itemSeconds || 0));
      } else {
        const vals = Object.values(waktuMap);
        answeredTimedCount = vals.length;
        totalTimedSec = vals.reduce((sum, sec) => sum + sec, 0);
        usedThresholds.add(SPEEDING_FAST_ITEM_SEC);
        fastItemsCount = vals.filter(sec => sec > 0 && sec <= SPEEDING_FAST_ITEM_SEC).length;
      }
    } else {
      const entries = Object.entries(waktuMap);
      const answeredEntries = entries.filter(([idSoal]) => {
        const ans = Object.prototype.hasOwnProperty.call(detailMap, idSoal) ? detailMap[idSoal]?.jawaban : undefined;
        return ans !== undefined && ans !== null && String(ans).trim() !== '' && String(ans).trim() !== '-';
      });
      const baseEntries = answeredEntries.length > 0 ? answeredEntries : entries;
      answeredTimedCount = baseEntries.length;
      totalTimedSec = baseEntries.reduce((sum, [, sec]) => sum + sec, 0);
      fastItemsCount = 0;
      if (answeredEntries.length > 0) {
        answeredEntries.forEach(([idSoal, sec]) => {
          const key = String(idSoal || '').trim();
          const qMeta = questionMap ? (questionMap.get(key) || null) : getQuestionMetaById(key);
          const threshold = getQuestionSpeedThresholdSec(qMeta);
          usedThresholds.add(threshold);
          if (sec > 0 && sec <= threshold) {
            fastItemsCount += 1;
          }
        });
      } else {
        usedThresholds.add(SPEEDING_FAST_ITEM_SEC);
      }
    }
  }

  const thresholdList = Array.from(usedThresholds).sort((a, b) => a - b);
  const isMixedThreshold = thresholdList.length > 1;
  const singleThreshold = thresholdList.length === 1 ? thresholdList[0] : SPEEDING_FAST_ITEM_SEC;
  const fastThresholdLabel = isMixedThreshold ? 'sesuai ambang soal' : `≤${singleThreshold} dtk`;
  const fastThresholdTitle = isMixedThreshold
    ? `Dihitung per soal sesuai kolom Ambang (Dtk) (${thresholdList[0]}–${thresholdList[thresholdList.length - 1]} dtk)`
    : `Batas jawaban kilat: ≤${singleThreshold} dtk`;

  const avgSecPerItem = answeredTimedCount > 0 ? Math.round((totalTimedSec / answeredTimedCount) * 10) / 10 : 0;

  let level = 'normal';
  if (hasAnyTiming && answeredTimedCount >= SPEEDING_MIN_ANSWERED && totalTimedSec > 0) {
    if (
      avgSecPerItem < SPEEDING_CRITICAL_AVG_SEC ||
      fastItemsCount >= Math.max(3, Math.ceil(answeredTimedCount * 0.6))
    ) {
      level = 'critical';
    } else if (
      avgSecPerItem < SPEEDING_WARNING_AVG_SEC ||
      fastItemsCount >= Math.ceil(answeredTimedCount * 0.4)
    ) {
      level = 'warning';
    }
  }

  return {
    waktuMap,
    hasAnyTiming,
    isSpeeding: level !== 'normal',
    level,
    answeredTimedCount,
    totalTimedSec,
    avgSecPerItem,
    fastItemsCount,
    fastThresholdLabel,
    fastThresholdTitle,
    fastestItem,
    slowestItem,
    maxBarSec
  };
}

export function filterStudentResultDetailItems(filterMode) {
  UI_STATE.activeDetailFilter = filterMode;

  document.querySelectorAll('.detail-filter-btn').forEach(btn => {
    const isSelected = btn.dataset.filter === filterMode;
    btn.className = isSelected
      ? 'detail-filter-btn min-h-[36px] px-3 py-1 rounded-full text-[13px] font-semibold bg-[#0075de] text-white transition-colors'
      : 'detail-filter-btn min-h-[36px] px-3 py-1 rounded-full text-[13px] font-normal bg-white text-[#31302e] border border-[#e6e6e6] hover:bg-[#f6f5f4] transition-colors';
  });

  renderStudentResultDetailBody();
}

window.filterStudentResultDetailItems = filterStudentResultDetailItems;

export function renderStudentResultDetailBody() {
  const container = document.getElementById('detail-modal-body');
  const record = UI_STATE.activeDetailResult;
  if (!container || !record) return;

  const questions = (APP_STATE.adminData?.questions || []).slice().sort((a, b) => a.nomorSoal - b.nomorSoal);
  const detailMap = normalizeDetailJawabanMap(record);
  const waktuMap = normalizeResultWaktuPerSoal(record);

  if (questions.length === 0) {
    container.innerHTML = `<div class="py-10 text-center text-[14px] text-[#615d59]">Bank soal pada mata kuliah ini kosong atau telah dihapus.</div>`;
    return;
  }

  const hasAnyDetail = Object.keys(detailMap).length > 0;
  const assignedQuestions = hasAnyDetail
    ? questions.filter(q => Object.prototype.hasOwnProperty.call(detailMap, String(q.idSoal ?? '').trim()))
    : questions;
  const targetQuestions = assignedQuestions.length > 0 ? assignedQuestions : questions;
  const isPartialPool = hasAnyDetail && assignedQuestions.length > 0 && assignedQuestions.length < questions.length;

  const itemsWithStatus = targetQuestions.map(q => {
    const qKey = String(q.idSoal ?? '').trim();
    const det = Object.prototype.hasOwnProperty.call(detailMap, qKey) && detailMap[qKey] && typeof detailMap[qKey] === 'object'
      ? detailMap[qKey]
      : {};
    const isEssay = isEssayQuestionType(q.jenisSoal);
    const studentAns = det.jawaban && det.jawaban !== '-' ? String(det.jawaban) : '';
    const isCorrect = Boolean(det.benar);
    const essayStatus = isEssay ? getQuestionEssayStatus(q, det) : null;
    const parsedSkor = det.skor !== undefined && det.skor !== null && String(det.skor).trim() !== ''
      ? Number(det.skor)
      : NaN;
    const earnedScore = isEssay && essayStatus === 'pending' && !Number.isFinite(parsedSkor)
      ? null
      : (Number.isFinite(parsedSkor) ? parsedSkor : (isCorrect ? (Number(q.bobot) || 0) : 0));
    const kodeCpmk = String(q.kodeCpmk || det.kodeCpmk || '').trim().toUpperCase();

    const hasTimingKey = Object.prototype.hasOwnProperty.call(waktuMap, qKey);
    const itemSeconds = hasTimingKey ? waktuMap[qKey] : null;
    const itemThreshold = getQuestionSpeedThresholdSec(q);
    const isFastItem = Boolean(studentAns) && itemSeconds !== null && itemSeconds > 0 && itemSeconds <= itemThreshold;
    const isWarnItem = Boolean(studentAns) && itemSeconds !== null && itemSeconds > itemThreshold && itemSeconds < SPEEDING_WARNING_AVG_SEC;

    return { q, det, studentAns, isCorrect, earnedScore, isEssay, essayStatus, kodeCpmk, itemSeconds, isFastItem, isWarnItem };
  });

  const stats = evaluateResultTimingStats(record, itemsWithStatus);

  const filteredItems = itemsWithStatus.filter(item => {
    if (UI_STATE.activeDetailFilter === 'correct') return item.isCorrect;
    if (UI_STATE.activeDetailFilter === 'wrong') return !item.isEssay && !item.isCorrect;
    if (UI_STATE.activeDetailFilter === 'fast') return item.isFastItem;
    return true;
  });

  const totalTimeNote = stats.hasAnyTiming && stats.totalTimedSec > 0
    ? ` • Total waktu tercatat: ${formatCompactSeconds(stats.totalTimedSec)}`
    : '';
  const footerNoteEl = document.getElementById('detail-modal-footer-note');
  if (footerNoteEl) {
    const poolSuffix = isPartialPool ? ` (paket peserta dari ${questions.length} bank soal)` : '';
    footerNoteEl.textContent = `Menampilkan ${filteredItems.length} dari ${targetQuestions.length} butir soal${poolSuffix}.${totalTimeNote}`;
  }
  const legacyNotice = !hasAnyDetail
    ? `<div class="p-3.5 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[13px] text-[#793400]">Catatan: Data riwayat ini tidak memiliki rincian jawaban tersimpan per nomor soal.</div>`
    : '';

  const isFastFilterActive = UI_STATE.activeDetailFilter === 'fast';
  const timingSummaryHtml = stats.hasAnyTiming
    ? `
      <div class="p-4 rounded-[12px] border ${
        stats.isSpeeding ? 'border-[#dd5b00]/40 bg-[#dd5b00]/[0.05]' : 'border-[#e6e6e6] bg-[#f6f5f4]'
      } space-y-2.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="notion-eyebrow uppercase text-[#31302e]">Analisis Waktu &amp; Kecepatan Pengerjaan</span>
            ${
              stats.isSpeeding
                ? `<span class="notion-pill px-2.5 py-0.5 bg-[#dd5b00]/15 text-[#793400] border border-[#dd5b00]/40 font-semibold text-[11.5px] inline-flex items-center gap-1.5">
                    <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span>
                    <span>${stats.level === 'critical' ? 'Speeding Kritis' : 'Terlalu Cepat'}</span>
                  </span>`
                : `<span class="notion-pill px-2.5 py-0.5 bg-[#1aae39]/10 text-[#000000] border border-[#1aae39]/30 font-semibold text-[11.5px]">Tempo Normal</span>`
            }
          </div>
          ${
            stats.fastItemsCount > 0
              ? `<button type="button"
                  onclick="filterStudentResultDetailItems('${isFastFilterActive ? 'all' : 'fast'}')"
                  class="notion-pill px-2.5 py-1 text-[11.5px] font-semibold transition-colors cursor-pointer ${
                    isFastFilterActive
                      ? 'bg-[#dd5b00] text-white border border-[#dd5b00]'
                      : 'bg-white text-[#793400] border border-[#dd5b00]/40 hover:bg-[#dd5b00]/10'
                  }">
                  ${isFastFilterActive ? 'Tampilkan Semua Soal' : `Filter Jawaban Kilat (${stats.fastItemsCount})`}
                </button>`
              : ''
          }
        </div>
        <div class="flex flex-wrap items-center gap-2 text-[12.5px]">
          <span class="bg-white border border-[#e6e6e6] px-2.5 py-1 rounded-[8px] text-[#31302e]">
            Rata-rata: <strong class="text-[#000000]">${stats.avgSecPerItem} dtk/soal</strong>
          </span>
          <span class="bg-white border border-[#e6e6e6] px-2.5 py-1 rounded-[8px] text-[#31302e]">
            Total Tercatat: <strong class="text-[#000000]">${escapeHtml(formatCompactSeconds(stats.totalTimedSec))}</strong>
          </span>
          <span class="bg-white border border-[#e6e6e6] px-2.5 py-1 rounded-[8px] text-[#31302e]" title="${escapeHtml(stats.fastThresholdTitle)}">
            Kilat (${escapeHtml(stats.fastThresholdLabel)}): <strong class="${ stats.fastItemsCount > 0 ? 'text-[#793400]' : 'text-[#000000]' }">${stats.fastItemsCount} butir</strong>
          </span>
          ${
            stats.fastestItem
              ? `<span class="bg-white border border-[#e6e6e6] px-2.5 py-1 rounded-[8px] text-[#31302e]">
                  Tercepat: <strong class="text-[#000000]">No. ${escapeHtml(stats.fastestItem.q.nomorSoal)}</strong> (${escapeHtml(formatCompactSeconds(stats.fastestItem.itemSeconds))})
                </span>`
              : ''
          }
          ${
            stats.slowestItem
              ? `<span class="bg-white border border-[#e6e6e6] px-2.5 py-1 rounded-[8px] text-[#31302e]">
                  Terlama: <strong class="text-[#000000]">No. ${escapeHtml(stats.slowestItem.q.nomorSoal)}</strong> (${escapeHtml(formatCompactSeconds(stats.slowestItem.itemSeconds))})
                </span>`
              : ''
          }
        </div>
      </div>
    `
    : `<div class="p-3 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[12.5px] text-[#615d59]">Catatan waktu pengerjaan per soal belum tersedia untuk riwayat ujian ini (data dikumpulkan sebelum pelacakan durasi aktif).</div>`;

  const cfgActive = APP_STATE.adminData?.config || {};
  const kkmActive = getSafeKkmValue(cfgActive);
  const gradMetaDetail = getResultGraduationMeta(record, kkmActive);
  const essayItemsAll = itemsWithStatus.filter(it => it.isEssay);
  const essayGradedCount = essayItemsAll.filter(it => it.essayStatus === 'graded').length;
  const hasPgDetail = (Number(record.jumlahSoalPg) || 0) > 0 || itemsWithStatus.some(it => !it.isEssay);
  const hasEsaiDetail = essayItemsAll.length > 0 || (Number(record.jumlahSoalEsai) || 0) > 0;

  const mixedSummaryHtml = hasEsaiDetail
    ? `
      <div class="p-4 rounded-[12px] border ${gradMetaDetail.isPending ? 'border-[#f59e0b]/40 bg-[#fef3c7]/40' : 'border-[#1aae39]/30 bg-[#e7f6ea]/40'} flex flex-wrap items-center justify-between gap-3">
        <div class="space-y-1 text-[12.5px] text-[#31302e]">
          <div class="flex flex-wrap items-center gap-2">
            <span class="notion-eyebrow uppercase text-[#000000]">Ringkasan Penilaian Campuran &amp; Koreksi Esai</span>
            <span class="notion-pill px-2 py-0.5 text-[11px] font-semibold ${gradMetaDetail.isPending ? 'bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40' : gradMetaDetail.status === 'LULUS' ? 'bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30' : 'bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30'}">${escapeHtml(gradMetaDetail.label)}</span>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            ${hasPgDetail ? `<span>PG/PGK: <strong>${escapeHtml(record.skorPg ?? 0)} / ${escapeHtml(record.skorPgMaks ?? 0)}</strong> (Nilai ${escapeHtml(record.nilaiPg ?? 0)})</span>` : ''}
            <span>Esai: <strong>${escapeHtml(record.skorEsai ?? 0)} / ${escapeHtml(record.skorEsaiMaks ?? 0)}</strong>${record.nilaiEsai !== null && record.nilaiEsai !== undefined ? ` (Nilai ${escapeHtml(record.nilaiEsai)})` : ''} &bull; Terkoreksi: <strong>${essayGradedCount}/${essayItemsAll.length}</strong></span>
          </div>
          ${gradMetaDetail.reason ? `<div class="text-[12px] text-[#615d59]">${escapeHtml(gradMetaDetail.reason)}</div>` : ''}
        </div>
        <button type="button" onclick="openEssayGradingModal()"
          class="notion-btn-primary py-2 px-3.5 text-[13px] shrink-0">
          ${essayGradedCount < essayItemsAll.length ? `Koreksi Semua Esai (${essayGradedCount}/${essayItemsAll.length})` : 'Tinjau / Edit Nilai Esai'}
        </button>
      </div>
    `
    : '';

  if (filteredItems.length === 0) {
    container.innerHTML =
      legacyNotice +
      mixedSummaryHtml +
      timingSummaryHtml +
      `<div class="py-10 text-center text-[14px] text-[#615d59]">Tidak ada butir soal untuk kategori filter ini.</div>`;
    return;
  }

  container.innerHTML = legacyNotice + mixedSummaryHtml + timingSummaryHtml + filteredItems.map(({ q, det, studentAns, isCorrect, earnedScore, isEssay, essayStatus, kodeCpmk, itemSeconds, isFastItem, isWarnItem }) => {
    const isPartial = !isEssay && !isCorrect && Number(earnedScore) > 0;
    const statusBadge = isEssay
      ? (essayStatus === 'graded'
          ? `<span class="notion-pill px-2.5 py-0.5 bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30 inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> Sudah Dinilai</span>`
          : essayStatus === 'pending'
            ? `<span class="notion-pill px-2.5 py-0.5 bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40 inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#f59e0b]"></span> Menunggu Koreksi</span>`
            : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> Koreksi Manual</span>`)
      : isCorrect
        ? `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> Benar</span>`
        : isPartial
          ? `<span class="notion-pill px-2.5 py-0.5 bg-[#fceee6] text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> Parsial</span>`
          : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#ff64c8]"></span> Salah</span>`;

    const timingBadgeHtml = itemSeconds !== null
      ? `<span class="notion-pill px-2.5 py-0.5 inline-flex items-center gap-1 text-[11.5px] font-mono ${
          isFastItem
            ? 'bg-[#dd5b00]/15 text-[#793400] border border-[#dd5b00]/30 font-semibold'
            : 'bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]'
        }" title="Durasi pengerjaan peserta pada butir soal ini">
          <span>&#9201; ${escapeHtml(formatCompactSeconds(itemSeconds))}</span>${isFastItem ? '<span class="font-sans font-semibold">&bull; Kilat</span>' : ''}
        </span>`
      : `<span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#a39e98] border border-[#e6e6e6] text-[11.5px]">Durasi: -</span>`;

    const barPct = itemSeconds !== null && itemSeconds > 0
      ? Math.min(100, Math.max(4, Math.round((itemSeconds / stats.maxBarSec) * 100)))
      : 0;
    const barColor = isFastItem ? 'bg-[#dd5b00]' : isWarnItem ? 'bg-[#62aef0]' : 'bg-[#1aae39]';
    const timingBarHtml = itemSeconds !== null && itemSeconds > 0
      ? `<div class="w-full h-1.5 bg-[#f6f5f4] rounded-full overflow-hidden border border-[#e6e6e6]" title="Perbandingan durasi soal ini terhadap soal terlama (${escapeHtml(formatCompactSeconds(stats.maxBarSec))})">
          <div class="h-full ${barColor} rounded-full transition-all duration-300" style="width: ${barPct}%"></div>
        </div>`
      : '';

    const answerBlockHtml = isEssay
      ? `
        <div class="rounded-[10px] border border-[#e6e6e6] bg-[#fafafa] p-3.5 space-y-2">
          <div class="text-[12px] font-semibold uppercase tracking-wide text-[#615d59]">Jawaban Uraian Peserta</div>
          <div class="text-[13.5px] text-[#000000] leading-relaxed whitespace-pre-line break-words max-h-72 overflow-y-auto">${escapeHtml(studentAns || '(Tidak Dijawab)')}</div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-[13px] ${essayStatus === 'graded' ? 'bg-[#e7f6ea]/60 border-[#1aae39]/30' : 'bg-[#fef3c7]/50 border-[#f59e0b]/30'} px-3.5 py-2 rounded-[8px] border">
          <div class="space-y-0.5">
            <div class="${essayStatus === 'graded' ? 'text-[#116424]' : 'text-[#92400e]'} font-medium">
              ${essayStatus === 'graded'
                ? `Sudah Dinilai${det?.dikoreksiOleh ? ` oleh ${escapeHtml(det.dikoreksiOleh)}` : ''}`
                : 'Penilaian: Koreksi Manual (Esai)'}
            </div>
            ${det?.catatanKoreksi ? `<div class="text-[12px] text-[#31302e]">Catatan: ${escapeHtml(det.catatanKoreksi)}</div>` : ''}
          </div>
          <div data-slot="essay-grade-action" data-question-id="${escapeHtml(q.idSoal)}">
            <button type="button" data-question-id="${escapeHtml(q.idSoal)}"
              onclick="openEssayGradingModal(this.dataset.questionId)"
              class="notion-btn-utility min-h-[34px] py-1 px-3 text-[12px] font-semibold ${essayStatus === 'graded' ? 'text-[#116424] border-[#1aae39]/40 bg-white hover:bg-[#e7f6ea]' : 'text-[#92400e] border-[#f59e0b]/50 bg-white hover:bg-[#fef3c7]'}">
              ${essayStatus === 'graded' ? 'Edit Nilai Esai' : 'Koreksi dengan Rubrik'}
            </button>
          </div>
        </div>
      `
      : (() => {
          const studentChoices = studentAns ? studentAns.split(',').map(s => s.trim().toUpperCase()) : [];
          const keyChoices = q.kunciJawaban ? String(q.kunciJawaban).split(',').map(s => s.trim().toUpperCase()) : [];
          const optionKeys = ['A', 'B', 'C', 'D', 'E'].filter(k => {
            if (k === 'E') {
              const eVal = q.pilihanE ?? q.opsiE ?? '';
              return Boolean(String(eVal).trim()) || studentChoices.includes('E') || keyChoices.includes('E');
            }
            return true;
          });
          const optionsHtml = optionKeys.map(k => {
            const isPicked = studentChoices.includes(k);
            const isKey = keyChoices.includes(k);
            const optText = q['pilihan' + k] ?? q['opsi' + k] ?? '';
            let rowStyle = 'border-[#e6e6e6] bg-white text-[#31302e]';
            let tagsHtml = '';
            if (isPicked && isKey) {
              rowStyle = 'border-[#1aae39] bg-[#1aae39]/[0.06] text-[#000000]';
              tagsHtml = `<span class="notion-pill px-2 py-0.5 bg-white border border-[#1aae39]/40 text-[#000000] text-[11px]">Jawaban Peserta &bull; Kunci</span>`;
            } else if (isPicked && !isKey) {
              rowStyle = 'border-[#dd5b00] bg-[#dd5b00]/[0.06] text-[#000000]';
              tagsHtml = `<span class="notion-pill px-2 py-0.5 bg-white border border-[#dd5b00]/40 text-[#793400] text-[11px]">Dipilih Peserta</span>`;
            } else if (!isPicked && isKey) {
              rowStyle = 'border-[#0075de] bg-[#0075de]/[0.05] text-[#000000]';
              tagsHtml = `<span class="notion-pill px-2 py-0.5 bg-white border border-[#0075de]/40 text-[#0075de] text-[11px]">Kunci Jawaban</span>`;
            }
            return `
              <div class="flex items-start justify-between gap-2 p-2.5 rounded-[8px] border text-[13px] ${rowStyle}">
                <div><strong class="font-semibold text-[#000000]">${k}.</strong> ${escapeHtml(optText)}</div>
                <div class="shrink-0">${tagsHtml}</div>
              </div>
            `;
          }).join('');
          return `
            <div class="space-y-1.5">${optionsHtml}</div>
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-[13px] bg-[#f6f5f4] px-3.5 py-2 rounded-[8px] border border-[#e6e6e6]">
              <span>Jawaban Peserta: <strong class="${isCorrect ? 'text-[#000000]' : 'text-[#793400]'}">${escapeHtml(studentAns || 'Tidak Dijawab')}</strong></span>
              <span>Kunci Jawaban: <strong class="text-[#0075de]">${escapeHtml(q.kunciJawaban || '-')}</strong></span>
            </div>
          `;
        })();

    return `
      <div class="border ${isFastItem ? 'border-[#dd5b00]/40' : 'border-[#e6e6e6]'} rounded-[12px] p-4 sm:p-5 space-y-3 bg-white">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#e6e6e6] pb-2.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-semibold text-[14px] text-[#000000]">Soal No. ${escapeHtml(q.nomorSoal)}</span>
            <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">${escapeHtml(q.jenisSoal)}</span>${kodeCpmk ? `<span class="notion-pill px-2 py-0.5 bg-[#0075de]/[0.07] text-[#0075de] border border-[#0075de]/25 text-[11px] font-mono">${escapeHtml(kodeCpmk)}</span>` : ''}${timingBadgeHtml}
          </div>
          <div class="flex items-center gap-2.5">
            <span class="text-[13px] text-[#615d59]">Skor: <strong class="text-[#000000]">${earnedScore === null ? '-' : escapeHtml(earnedScore)}</strong> / ${escapeHtml(q.bobot)}</span>${statusBadge}
          </div>
        </div>

        ${timingBarHtml}

        <p class="text-[14px] text-[#000000] leading-relaxed whitespace-pre-line">${escapeHtml(q.teksSoal)}</p>

        ${answerBlockHtml}

        ${q.pembahasan ? `
          <div class="text-[13px] text-[#31302e] bg-[#f6f5f4]/60 border border-[#e6e6e6] p-3 rounded-[8px]">
            <strong class="font-semibold text-[#000000]">Pembahasan:</strong> ${escapeHtml(q.pembahasan)}
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

export function exportResultsToCsv() {
  const rows = getFilteredSortedResults();
  if (rows.length === 0) {
    showToast('Tidak ada data hasil ujian untuk diekspor.', 'warning');
    return;
  }
  const nimLookup = buildStudentNimLookup();
  const hasNim = shouldShowNimColumn(rows, nimLookup);
  const kodeUjian = APP_STATE.adminData?.config?.kodeUjian || 'CBT';
  const safeCode = String(kodeUjian).replace(/[^a-zA-Z0-9_-]/g, '_');
  const kkmValue = getSafeKkmValue(APP_STATE.adminData?.config);
  const headers = hasNim
    ? ['Timestamp', 'Nama_Mahasiswa', 'NIM', 'Kelas', 'Nilai_Akhir', 'Total_Benar', 'Total_Salah', 'Pelanggaran_Tab', 'Kode_Ujian', 'Status_KKM', 'Status_Pengumpulan']
    : ['Timestamp', 'Nama_Mahasiswa', 'Kelas', 'Nilai_Akhir', 'Total_Benar', 'Total_Salah', 'Pelanggaran_Tab', 'Kode_Ujian', 'Status_KKM', 'Status_Pengumpulan'];

  const csvLines = [headers.join(',')];
  rows.forEach(r => {
    const nimVal = resolveStudentNim(r, nimLookup);
    const nilaiAkhir = Number(r.nilaiAkhir) || 0;
    const statusKkm = getResultGraduationMeta(r, kkmValue).label;
    const vals = hasNim
      ? [r.timestamp, r.namaMahasiswa, nimVal, r.kelas, nilaiAkhir, Number(r.totalBenar) || 0, Number(r.totalSalah) || 0, Number(r.pelanggaranTab) || 0, kodeUjian, statusKkm, r.statusPengumpulan || '-']
      : [r.timestamp, r.namaMahasiswa, r.kelas, nilaiAkhir, Number(r.totalBenar) || 0, Number(r.totalSalah) || 0, Number(r.pelanggaranTab) || 0, kodeUjian, statusKkm, r.statusPengumpulan || '-'];
    csvLines.push(vals.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','));
  });

  const blob = new Blob(['\uFEFF' + csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Rekap_Hasil_${safeCode}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function ensureResultsExcelExportUi() {
  const csvBtn = document.querySelector('#admin-panel-results button[onclick="exportResultsToCsv()"]');
  if (!csvBtn?.parentNode || document.getElementById('btn-export-results-xlsx')) return;

  csvBtn.className = 'notion-btn-utility min-h-[42px] py-2 px-3.5 flex items-center gap-1.5';

  const xlsxBtn = document.createElement('button');
  xlsxBtn.type = 'button';
  xlsxBtn.id = 'btn-export-results-xlsx';
  xlsxBtn.setAttribute('onclick', 'exportResultsToExcel()');
  xlsxBtn.className = 'notion-btn-primary py-2 px-4 text-[14px] flex items-center gap-1.5';
  xlsxBtn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true">
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      <path d="M8 13h2" /><path d="M14 13h2" />
      <path d="M8 17h2" /><path d="M14 17h2" />
    </svg>
    <span>Ekspor Excel (.xlsx)</span>
  `;

  csvBtn.parentNode.insertBefore(xlsxBtn, csvBtn);

  if (!document.getElementById('btn-export-results-pdf')) {
    const pdfBtn = document.createElement('button');
    pdfBtn.type = 'button';
    pdfBtn.id = 'btn-export-results-pdf';
    pdfBtn.setAttribute('onclick', 'exportResultsToPdf()');
    pdfBtn.className = 'notion-btn-utility flex items-center gap-1.5 text-[#793400] border-[#dd5b00]/30 bg-[#dd5b00]/[0.05] hover:bg-[#dd5b00]/[0.12]';
    pdfBtn.innerHTML = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
        <polyline points="14 2 14 8 20 8"/>
        <path d="M12 18v-6"/>
        <path d="m9 15 3 3 3-3"/>
      </svg>
      <span>Unduh PDF</span>
    `;
    csvBtn.parentNode.insertBefore(pdfBtn, csvBtn);
  }
}

function applyExcelHeaderStyle(row) {
  row.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF0075DE' }
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFD0D7DE' } },
      left: { style: 'thin', color: { argb: 'FFD0D7DE' } },
      bottom: { style: 'thin', color: { argb: 'FFD0D7DE' } },
      right: { style: 'thin', color: { argb: 'FFD0D7DE' } }
    };
  });
}

function applyExcelDataBorders(row) {
  row.eachCell((cell) => {
    cell.border = {
      top: { style: 'thin', color: { argb: 'FFE6E6E6' } },
      left: { style: 'thin', color: { argb: 'FFE6E6E6' } },
      bottom: { style: 'thin', color: { argb: 'FFE6E6E6' } },
      right: { style: 'thin', color: { argb: 'FFE6E6E6' } }
    };
  });
}

function autoFitExcelJsColumns(sheet, minW = 10, maxW = 42, skipRows = []) {
  const skipSet = new Set(skipRows);
  sheet.columns.forEach((col) => {
    let widest = minW;
    col.eachCell({ includeEmpty: false }, (cell) => {
      if (skipSet.has(Number(cell.row))) return;
      const val = cell.value !== null && cell.value !== undefined ? String(cell.value) : '';
      const longest = val.split('\n').reduce((m, s) => Math.max(m, s.length), 0);
      if (longest + 3 > widest) widest = Math.min(maxW, longest + 3);
    });
    col.width = widest;
  });
}

export async function exportResultsToExcel() {
  if (typeof window.ExcelJS === 'undefined') {
    showToast('Library ExcelJS belum termuat. Periksa koneksi internet atau muat ulang halaman.', 'error');
    return;
  }

  const rows = getFilteredSortedResults();
  if (rows.length === 0) {
    showToast('Tidak ada data hasil ujian untuk diekspor.', 'warning');
    return;
  }

  const cfg = APP_STATE.adminData?.config || {};
  const questions = (APP_STATE.adminData?.questions || []).slice().sort((a, b) => a.nomorSoal - b.nomorSoal);
  const analysis = APP_STATE.adminData?.analysis || null;
  const nimLookup = buildStudentNimLookup();
  const hasNim = shouldShowNimColumn(rows, nimLookup);
  const kodeUjian = cfg.kodeUjian || 'CBT';
  const kelasFilterEl = document.getElementById('filter-result-class');
  const activeClassFilter = kelasFilterEl && kelasFilterEl.value ? kelasFilterEl.value : 'Semua Kelas';
  const exportedAt = new Date().toLocaleString('id-ID');

  const scores = rows.map(r => Number(r.nilaiAkhir) || 0);
  const nRows = scores.length;
  const meanScore = scores.reduce((acc, v) => acc + v, 0) / nRows;
  const { min: minScore, max: maxScore } = getNumericMinMax(scores);
  const stdDevScore = nRows > 1
    ? Math.sqrt(scores.reduce((acc, v) => acc + Math.pow(v - meanScore, 2), 0) / (nRows - 1))
    : 0;
  const totalViolations = rows.reduce((acc, r) => acc + (Number(r.pelanggaranTab) || 0), 0);
  const kkmValue = getSafeKkmValue(cfg);
  const pendingCount = rows.filter(r => getResultGraduationMeta(r, kkmValue).isPending).length;
  const finalRowsCount = nRows - pendingCount;
  const passedCount = rows.filter(r => getResultGraduationMeta(r, kkmValue).status === 'LULUS').length;
  const passPct = finalRowsCount > 0 ? ((passedCount / finalRowsCount) * 100).toFixed(1) : '0.0';

  showLoader('Menyusun file ExcelJS multi-sheet...');
  try {
    const wb = new window.ExcelJS.Workbook();
    wb.creator = 'CBT System';
    wb.created = new Date();

    // SHEET 1: REKAP NILAI & STATISTIK
    const ws1 = wb.addWorksheet('Rekap Nilai & Statistik', {
      views: [{ state: 'frozen', ySplit: 13 }]
    });
    const title1 = ws1.addRow(['LAPORAN REKAPITULASI HASIL UJIAN BERBASIS KOMPUTER (CBT)']);
    title1.font = { bold: true, size: 13 };
    ws1.addRow(['Institusi / Universitas', sanitizeSpreadsheetCell(cfg.namaUniversitas || cfg.namaUniv || '-')]);
    ws1.addRow(['Mata Kuliah / Pelajaran', sanitizeSpreadsheetCell(`[${kodeUjian}] ${cfg.namaMapel || '-'}`)]);
    ws1.addRow(['Jenis Ujian & Kelas Target', sanitizeSpreadsheetCell(`${cfg.jenisUjian || '-'} | ${cfg.namaKelas || '-'}`)]);
    ws1.addRow(['Filter Kelas Aktif', sanitizeSpreadsheetCell(activeClassFilter), '', 'Waktu Ekspor', exportedAt]);
    ws1.addRow([]);
    const statTitle = ws1.addRow(['RINGKASAN STATISTIK NILAI']);
    statTitle.font = { bold: true };
    ws1.addRow(['Jumlah Peserta (N)', nRows, 'Nilai Tertinggi (Maks)', Number(maxScore.toFixed(2))]);
    ws1.addRow(['Rata-Rata Nilai (Mean)', Number(meanScore.toFixed(2)), 'Nilai Terendah (Min)', Number(minScore.toFixed(2))]);
    ws1.addRow(['Standar Deviasi (SD)', Number(stdDevScore.toFixed(2)), 'Total Pelanggaran Tab', totalViolations]);
    ws1.addRow([`Lulus KKM (${kkmValue})`, `${passedCount} / ${nRows} (${passPct}%)`, 'Tidak Lulus', nRows - passedCount]);
    ws1.addRow([]);

    const header1Cols = hasNim
      ? ['No', 'Waktu Pengumpulan', 'Nama Mahasiswa', 'NIM', 'Kelas', 'Nilai Akhir', 'Status KKM', 'Total Benar', 'Total Salah', 'Pelanggaran Tab', 'Status Pengumpulan', 'Kode Ujian']
      : ['No', 'Waktu Pengumpulan', 'Nama Mahasiswa', 'Kelas', 'Nilai Akhir', 'Status KKM', 'Total Benar', 'Total Salah', 'Pelanggaran Tab', 'Status Pengumpulan', 'Kode Ujian'];
    applyExcelHeaderStyle(ws1.addRow(header1Cols));

    rows.forEach((r, idx) => {
      const nimVal = resolveStudentNim(r, nimLookup);
      const nilaiAkhir = Number(r.nilaiAkhir) || 0;
      const statusKkm = getResultGraduationMeta(r, kkmValue).label;
      const dataRow = ws1.addRow(hasNim
        ? [idx + 1, sanitizeSpreadsheetCell(r.timestamp || '-'), sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(nimVal || '-'), sanitizeSpreadsheetCell(r.kelas || '-'), nilaiAkhir, statusKkm, Number(r.totalBenar) || 0, Number(r.totalSalah) || 0, Number(r.pelanggaranTab) || 0, sanitizeSpreadsheetCell(r.statusPengumpulan || '-'), sanitizeSpreadsheetCell(kodeUjian)]
        : [idx + 1, sanitizeSpreadsheetCell(r.timestamp || '-'), sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(r.kelas || '-'), nilaiAkhir, statusKkm, Number(r.totalBenar) || 0, Number(r.totalSalah) || 0, Number(r.pelanggaranTab) || 0, sanitizeSpreadsheetCell(r.statusPengumpulan || '-'), sanitizeSpreadsheetCell(kodeUjian)]
      );
      applyExcelDataBorders(dataRow);
    });

    const avgCorrect = rows.reduce((acc, r) => acc + (Number(r.totalBenar) || 0), 0) / nRows;
    const avgWrong = rows.reduce((acc, r) => acc + (Number(r.totalSalah) || 0), 0) / nRows;
    const sumRow1 = ws1.addRow(hasNim
      ? ['', '', 'RATA-RATA / TOTAL', '', '', Number(meanScore.toFixed(2)), '', Number(avgCorrect.toFixed(2)), Number(avgWrong.toFixed(2)), totalViolations, '', '']
      : ['', '', 'RATA-RATA / TOTAL', '', Number(meanScore.toFixed(2)), '', Number(avgCorrect.toFixed(2)), Number(avgWrong.toFixed(2)), totalViolations, '', '']
    );
    sumRow1.font = { bold: true };
    applyExcelDataBorders(sumRow1);
    autoFitExcelJsColumns(ws1, 10, 38, [1]);

    // SHEET 2: MATRIKS JAWABAN MENTAH
    const ws2 = wb.addWorksheet('Matriks Jawaban Mentah', {
      views: [{ state: 'frozen', xSplit: hasNim ? 4 : 3, ySplit: 6 }]
    });
    const idColsHeader = hasNim ? ['No', 'Nama Mahasiswa', 'NIM', 'Kelas'] : ['No', 'Nama Mahasiswa', 'Kelas'];
    const qHeaders = questions.map(q => `Q${q.nomorSoal}`);
    const qKeySubHeaders = questions.map(q => `Kunci: ${q.kunciJawaban || '-'}`);

    ws2.addRow([sanitizeSpreadsheetCell(`MATRIKS JAWABAN MENTAH PESERTA — [${kodeUjian}] ${cfg.namaMapel || ''}`)]).font = { bold: true, size: 12 };
    ws2.addRow(['Keterangan Skor: 1 = Benar | 0 = Salah / Tidak Dijawab | N/A = Tidak diujikan']);
    ws2.addRow([]);
    ws2.addRow(['TABEL A: MATRIKS SKOR DIKOTOMI (SIAP OLAH STATISTIK / SPSS)']).font = { bold: true };
    applyExcelHeaderStyle(ws2.addRow([...idColsHeader, ...qHeaders, 'Total Benar', 'Nilai Akhir']));
    ws2.addRow([...(hasNim ? ['', '', '', ''] : ['', '', '']), ...qKeySubHeaders, '', '']).font = { italic: true, size: 9 };

    rows.forEach((r, idx) => {
      const detMap = normalizeDetailJawabanMap(r);
      const idPrefix = hasNim
        ? [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(resolveStudentNim(r, nimLookup) || '-'), sanitizeSpreadsheetCell(r.kelas || '-')]
        : [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(r.kelas || '-')];
      const itemCells = questions.map(q => {
        const qKey = String(q.idSoal ?? '').trim();
        if (!Object.prototype.hasOwnProperty.call(detMap, qKey)) return 'N/A';
        if (isEssayQuestionType(q.jenisSoal)) return 'ESAI';
        return detMap[qKey]?.benar ? 1 : 0;
      });
      applyExcelDataBorders(ws2.addRow([...idPrefix, ...itemCells, Number(r.totalBenar) || 0, Number(r.nilaiAkhir) || 0]));
    });

    ws2.addRow([]);
    ws2.addRow(['TABEL B: MATRIKS HURUF OPSI JAWABAN DIPILIH (A–E)']).font = { bold: true };
    applyExcelHeaderStyle(ws2.addRow([...idColsHeader, ...qHeaders, 'Pelanggaran Tab']));
    rows.forEach((r, idx) => {
      const detMap = normalizeDetailJawabanMap(r);
      const idPrefix = hasNim
        ? [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(resolveStudentNim(r, nimLookup) || '-'), sanitizeSpreadsheetCell(r.kelas || '-')]
        : [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(r.kelas || '-')];
      const choiceCells = questions.map(q => {
        const qKey = String(q.idSoal ?? '').trim();
        if (!Object.prototype.hasOwnProperty.call(detMap, qKey)) return 'N/A';
        return sanitizeSpreadsheetCell(detMap[qKey]?.jawaban ? String(detMap[qKey].jawaban).trim() : '-');
      });
      applyExcelDataBorders(ws2.addRow([...idPrefix, ...choiceCells, Number(r.pelanggaranTab) || 0]));
    });
ws2.addRow([]);
const tblCRow = ws2.addRow(['TABEL C: MATRIKS SKOR PER BUTIR (KONTINU / POLITOMUS — MENDUKUNG PGK PARSIAL & ESAI)']);
tblCRow.font = { bold: true };
applyExcelHeaderStyle(ws2.addRow([...idColsHeader, ...qHeaders, 'Skor PG', 'Skor Esai', 'Nilai Akhir', 'Status Koreksi']));
rows.forEach((r, idx) => {
  const detMap = normalizeDetailJawabanMap(r);
  const idPrefix = hasNim
    ? [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(resolveStudentNim(r, nimLookup) || '-'), sanitizeSpreadsheetCell(r.kelas || '-')]
    : [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(r.kelas || '-')];
  const scoreCells = questions.map(q => {
    const qKey = String(q.idSoal ?? '').trim();
    if (!Object.prototype.hasOwnProperty.call(detMap, qKey)) return 'N/A';
    const det = detMap[qKey] && typeof detMap[qKey] === 'object' ? detMap[qKey] : {};
    if (isEssayQuestionType(q.jenisSoal) && getQuestionEssayStatus(q, det) !== 'graded') return 'PENDING';
    const num = Number(det.skor);
    return Number.isFinite(num) ? num : (det.benar ? (Number(q.bobot) || 0) : 0);
  });
  applyExcelDataBorders(ws2.addRow([
    ...idPrefix,
    ...scoreCells,
    Number(r.skorPg) || 0,
    Number(r.skorEsai) || 0,
    Number(r.nilaiAkhir) || 0,
    sanitizeSpreadsheetCell(r.statusKoreksi || 'SELESAI')
  ]));
});
autoFitExcelJsColumns(ws2, 8, 32, [1, 2, 4, 8 + rows.length, tblCRow.number]);


    // SHEET 3: MATRIKS JAWABAN & DURASI PER SOAL (#14)
    const wsDurasi = wb.addWorksheet('Jawaban & Durasi per Soal', {
      views: [{ state: 'frozen', xSplit: hasNim ? 4 : 3, ySplit: 4 }]
    });
    wsDurasi.addRow([sanitizeSpreadsheetCell(`MATRIKS JAWABAN & DURASI PER SOAL — [${kodeUjian}] ${cfg.namaMapel || ''}`)]).font = { bold: true, size: 12 };
    wsDurasi.addRow(['Format sel: Jawaban (B/S) | Durasi (detik). Nilai durasi diambil dari waktuPerSoal peserta.']);
    wsDurasi.addRow([]);
    const qDurHeaders = questions.flatMap(q => [`Q${q.nomorSoal} Jwb`, `Q${q.nomorSoal} (dtk)`]);
    applyExcelHeaderStyle(wsDurasi.addRow([...idColsHeader, ...qDurHeaders, 'Total Durasi (dtk)', 'Rata-rata (dtk/soal)']));

    rows.forEach((r, idx) => {
      const detMap = normalizeDetailJawabanMap(r);
      const waktuMap = normalizeResultWaktuPerSoal(r);
      const idPrefix = hasNim
        ? [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(resolveStudentNim(r, nimLookup) || '-'), sanitizeSpreadsheetCell(r.kelas || '-')]
        : [idx + 1, sanitizeSpreadsheetCell(r.namaMahasiswa || '-'), sanitizeSpreadsheetCell(r.kelas || '-')];

      let totalSec = 0;
      let timedCount = 0;
      const cells = [];
      questions.forEach(q => {
        const qKey = String(q.idSoal ?? '').trim();
        const det = Object.prototype.hasOwnProperty.call(detMap, qKey) && detMap[qKey] && typeof detMap[qKey] === 'object'
          ? detMap[qKey]
          : null;
        const jwb = !det
          ? 'N/A'
          : isEssayQuestionType(q.jenisSoal)
            ? `Esai (${getQuestionEssayStatus(q, det) === 'graded' ? `${det.skor ?? 0}/${det.skorMaks ?? q.bobot}` : 'Pending'})`
            : (!det.benar && Number(det.skor) > 0
                ? `${det.jawaban || '-'} (P:${det.skor})`
                : `${det.jawaban || '-'} (${det.benar ? 'B' : 'S'})`);
        const sec = Object.prototype.hasOwnProperty.call(waktuMap, qKey) ? waktuMap[qKey] : null;
        if (sec !== null) {
          totalSec += sec;
          timedCount += 1;
        }
        cells.push(sanitizeSpreadsheetCell(jwb), sec !== null ? sec : '-');
      });
      const avgSec = timedCount > 0 ? Number((totalSec / timedCount).toFixed(1)) : '-';
      applyExcelDataBorders(wsDurasi.addRow([...idPrefix, ...cells, timedCount > 0 ? totalSec : '-', avgSec]));
    });
    autoFitExcelJsColumns(wsDurasi, 9, 28, [1, 2]);

    // SHEET 4: ANALISIS BUTIR SOAL & PSIKOMETRI
    const isValidNum = (v) => typeof v === 'number' && Number.isFinite(v);
    const ws3 = wb.addWorksheet('Analisis Butir Soal', {
      views: [{ state: 'frozen', ySplit: 6 }]
    });
    const isResultFiltered = Boolean(
      (document.getElementById('filter-result-search')?.value || '').trim() ||
      (document.getElementById('filter-result-class')?.value || '').trim()
    );
    ws3.addRow([sanitizeSpreadsheetCell(`LAPORAN ANALISIS KUALITAS BUTIR SOAL — [${kodeUjian}] ${cfg.namaMapel || ''}${isResultFiltered ? ' (Data Global Seluruh Peserta)' : ''}`)]).font = { bold: true, size: 12 };
    ws3.addRow(['Jumlah Responden Nyata (N)', analysis ? analysis.jumlahPeserta : rows.length, 'Reliabilitas (Cronbach Alpha)', analysis && isValidNum(analysis.reliabilitasAlpha) ? Number(analysis.reliabilitasAlpha.toFixed(3)) : 'Belum Cukup Data']);
    ws3.addRow(['Jumlah Butir Soal (K)', analysis ? analysis.jumlahSoal : questions.length, 'Kategori Reliabilitas', sanitizeSpreadsheetCell(analysis ? (analysis.kategoriReliabilitas || '-') : '-')]);
    ws3.addRow(['Metode Daya Pembeda', sanitizeSpreadsheetCell(analysis ? (analysis.metodeDayaPembeda || '-') : '-'), 'Catatan Statistik', sanitizeSpreadsheetCell(analysis && analysis.catatanStatistik ? analysis.catatanStatistik : 'Memenuhi syarat analisis')]);
    ws3.addRow([]);
    applyExcelHeaderStyle(ws3.addRow([
      'No. Soal', 'ID Soal', 'Jenis Soal', 'Bobot', 'Kunci Jawaban', 'Pokok Pertanyaan',
      'Responden Butir', 'Pemilih A', 'Pemilih B', 'Pemilih C', 'Pemilih D', 'Pemilih E', 'Kosong',
      'Tingkat Kesukaran (P)', 'Kategori Kesukaran', 'Daya Pembeda (D)', 'Kategori Daya Pembeda',
      'Validitas (r)', 'Kategori Validitas', 'Status Butir', 'Rekomendasi Tindak Lanjut'
    ]));

    const analysisItems = analysis && Array.isArray(analysis.items) ? analysis.items : [];
    analysisItems.forEach(item => {
      const qMeta = getQuestionMetaById(item.idSoal);
      const counts = parseOptionDistributionString(item.distribusiOpsi);
      const distMetrics = computeDetailedDistractorMetrics(item, qMeta, analysis ? analysis.jumlahPeserta : rows.length);
      applyExcelDataBorders(ws3.addRow([
        item.nomorSoal, sanitizeSpreadsheetCell(item.idSoal || '-'), sanitizeSpreadsheetCell(qMeta ? (qMeta.jenisSoal || '-') : '-'),
        qMeta ? (Number(qMeta.bobot) || 0) : '-', sanitizeSpreadsheetCell(qMeta ? (qMeta.kunciJawaban || '-') : '-'),
        sanitizeSpreadsheetCell(qMeta ? (qMeta.teksSoal || '-') : '-'), distMetrics.denom,
        counts.A || 0, counts.B || 0, counts.C || 0, counts.D || 0, counts.E || 0, distMetrics.blankCount || 0,
        isValidNum(item.tingkatKesukaran) ? Number(item.tingkatKesukaran.toFixed(3)) : 'Belum Cukup Data',
        sanitizeSpreadsheetCell(item.kategoriKesukaran || '-'),
        isValidNum(item.dayaPembeda) ? Number(item.dayaPembeda.toFixed(3)) : 'Belum Cukup Data',
        sanitizeSpreadsheetCell(item.kategoriDayaPembeda || '-'),
        isValidNum(item.validitasR) ? Number(item.validitasR.toFixed(3)) : 'Belum Cukup Data',
        sanitizeSpreadsheetCell(item.kategoriValiditas || '-'),
        sanitizeSpreadsheetCell(item.statusButir || '-'),
        sanitizeSpreadsheetCell(item.tindakLanjut || '-')
      ]));
    });
    autoFitExcelJsColumns(ws3, 10, 48, [1]);

    const buffer = await wb.xlsx.writeBuffer();
    const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const safeCode = String(kodeUjian).replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStamp = new Date().toISOString().slice(0, 10);
    const filename = `Laporan_CBT_${safeCode}_${dateStamp}.xlsx`;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast(`File ExcelJS multi-sheet (${filename}) berhasil diunduh.`, 'success');
  } catch (err) {
    showToast('Gagal membuat file ExcelJS: ' + (err?.message || String(err)), 'error');
  } finally {
    hideLoader();
  }
}

window.exportResultsToExcel = exportResultsToExcel;

export function exportResultsToPdf() {
  const jspdfLib = window.jspdf;
  if (!jspdfLib || !jspdfLib.jsPDF) {
    showToast('Library jsPDF belum termuat. Periksa koneksi internet atau muat ulang halaman.', 'error');
    return;
  }

  const rows = getFilteredSortedResults();
  if (rows.length === 0) {
    showToast('Tidak ada data hasil ujian untuk diekspor ke PDF.', 'warning');
    return;
  }

  const cfg = APP_STATE.adminData?.config || {};
  const nimLookup = buildStudentNimLookup();
  const hasNim = shouldShowNimColumn(rows, nimLookup);
  const kodeUjian = cfg.kodeUjian || 'CBT';
  const safeCode = String(kodeUjian).replace(/[^a-zA-Z0-9_-]/g, '_');
  const dateStamp = new Date().toISOString().slice(0, 10);

  const scores = rows.map(r => Number(r.nilaiAkhir) || 0);
  const meanScore = (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(2);
  const { min: minScore, max: maxScore } = getNumericMinMax(scores);
  const kkmValue = getSafeKkmValue(cfg);
  ingCount = rows.filter(r => getResultGraduationMeta(r, kkmValue).isPending).length;
  const finalCount = rows.length - pendingCount;
  const passedCount = rows.filter(r => getResultGraduationMeta(r, kkmValue).status === 'LULUS').length;
  const passPct = finalCount > 0 ? ((passedCount / finalCount) * 100).toFixed(1) : '0.0';

  const doc = new jspdfLib.jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFontSize(13);
  doc.setFont('helvetica', 'bold');
  doc.text('LAPORAN REKAPITULASI HASIL UJIAN CBT', 105, 16, { align: 'center' });

  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  const metaLines = doc.splitTextToSize(
    `[${kodeUjian}] ${cfg.namaMapel || '-'}  |  ${cfg.jenisUjian || '-'}  |  Peserta: ${rows.length}`,
    184
  );
  doc.text(metaLines, 105, 22, { align: 'center' });
  const statStartY = 22 + metaLines.length * 4.5;
  const statLines = doc.splitTextToSize(
    `Rata-rata: ${meanScore}  |  Tertinggi: ${maxScore}  |  Terendah: ${minScore}  |  Lulus KKM ${kkmValue}: ${passedCount}/${rows.length} (${passPct}%)  |  Dicetak: ${new Date().toLocaleString('id-ID')}`,
    184
  );
  doc.text(statLines, 105, statStartY, { align: 'center' });
  const tableStartY = statStartY + statLines.length * 4.5 + 2;

  const head = [hasNim
    ? ['No', 'Nama Mahasiswa', 'NIM', 'Kelas', 'Nilai', 'KKM', 'Benar/Salah', 'Tab', 'Waktu Kumpul']
    : ['No', 'Nama Mahasiswa', 'Kelas', 'Nilai', 'KKM', 'Benar/Salah', 'Tab', 'Waktu Kumpul']
  ];

  const body = rows.map((r, idx) => {
    const nimVal = resolveStudentNim(r, nimLookup) || '-';
    const nilaiAkhir = Number(r.nilaiAkhir) || 0;
    const statusKkm = getResultGraduationMeta(r, kkmValue).shortLabel;
    const bs = `${Number(r.totalBenar) || 0} / ${Number(r.totalSalah) || 0}`;
    const viol = `${Number(r.pelanggaranTab) || 0}x`;
    return hasNim
      ? [idx + 1, r.namaMahasiswa || '-', nimVal, r.kelas || '-', nilaiAkhir, statusKkm, bs, viol, r.timestamp || '-']
      : [idx + 1, r.namaMahasiswa || '-', r.kelas || '-', nilaiAkhir, statusKkm, bs, viol, r.timestamp || '-'];
  });

  if (typeof doc.autoTable === 'function') {
    doc.autoTable({
      startY: tableStartY,
      head,
      body,
      theme: 'grid',
      styles: { fontSize: 8, cellPadding: 2.2 },
      headStyles: { fillColor: [0, 117, 222], textColor: 255, halign: 'center' },
      columnStyles: hasNim
        ? { 0: { halign: 'center', cellWidth: 9 }, 4: { halign: 'center', cellWidth: 12 }, 5: { halign: 'center', cellWidth: 14 }, 7: { halign: 'center', cellWidth: 11 } }
        : { 0: { halign: 'center', cellWidth: 9 }, 3: { halign: 'center', cellWidth: 12 }, 4: { halign: 'center', cellWidth: 14 }, 6: { halign: 'center', cellWidth: 11 } }
    });
  } else {
    showToast('Plugin jspdf-autotable belum termuat. Silakan muat ulang halaman.', 'error');
    return;
  }

  doc.save(`Rekap_CBT_${safeCode}_${dateStamp}.pdf`);
  showToast(`PDF vektor (Rekap_CBT_${safeCode}_${dateStamp}.pdf) berhasil diunduh.`, 'success');
}

window.exportResultsToPdf = exportResultsToPdf;

export async function handleBatchDeleteResults(deleteAll) {
  const totalCount = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results.length : 0;
  if (totalCount === 0) {
    showToast('Tidak ada rekap hasil ujian untuk dihapus.', 'info');
    return;
  }

  let targets = [];
  if (!deleteAll) {
    const checkedBoxes = Array.from(document.querySelectorAll('.res-row-check:checked'));
    if (checkedBoxes.length === 0) {
      showToast('Centang minimal satu baris rekap hasil ujian terlebih dahulu.', 'warning');
      return;
    }
    targets = checkedBoxes.map(cb => ({
      id: cb.dataset.id || '',
      mahasiswaId: cb.dataset.mhsId || '',
      nim: cb.dataset.nim || '',
      namaMahasiswa: cb.dataset.nama || '',
      timestampIso: cb.dataset.ts || '',
      idSesi: cb.dataset.sesi || ''
    }));
    if (!confirm(`Hapus ${targets.length} data rekap hasil ujian terpilih? (Analisis Butir Soal juga akan ikut berubah)`)) return;
  } else if (!confirmDestructiveAction(true, 'rekap hasil ujian', totalCount)) {
    showToast('Penghapusan seluruh rekap hasil dibatalkan.', 'info');
    return;
  }

  showLoader('Menghapus data rekap hasil ujian...');
  try {
    const res = await runServer('deleteExamResultsBatch', APP_STATE.token, targets, Boolean(deleteAll), APP_STATE.selectedExamId);
    if (!res || !res.success) {
      hideLoader();
      showToast((res && res.message) || 'Gagal menghapus rekap hasil ujian.', 'error');
      return;
    }
    try {
      await loadAdminDashboard(false);
    } catch (reloadErr) {
      hideLoader();
      if (reloadErr?.isSessionExpired) return;
      showToast((res.message || 'Rekap berhasil dihapus.') + ' Namun gagal menyegarkan tampilan: ' + (reloadErr?.message || String(reloadErr)), 'warning');
      return;
    }
    hideLoader();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    showToast('Gagal menghapus rekap hasil ujian: ' + (err?.message || String(err)), 'error');
  }
}

// -------------------------------------------------------------------------
// C. ANALISIS BUTIR SOAL & GRAFIK DIAGNOSTIK PER SOAL (FASE 1)
// -------------------------------------------------------------------------
let ANALYSIS_FILTER_STATUS = 'all';
let ANALYSIS_SEARCH_QUERY = '';
let ANALYSIS_ACTIVE_MODAL_INDEX = 0;

function parseOptionDistributionString(distStr) {
  const counts = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  const raw = String(distStr || '');
  const regex = /\b([A-E])\s*:\s*(\d+)/gi;
  let match;
  while ((match = regex.exec(raw)) !== null) {
    const key = match[1].toUpperCase();
    if (counts[key] !== undefined) {
      counts[key] = Number(match[2]) || 0;
    }
  }
  return counts;
}

function getQuestionMetaById(idSoal) {
  const key = String(idSoal ?? '').trim();
  const questions = Array.isArray(APP_STATE.adminData?.questions) ? APP_STATE.adminData.questions : [];
  return questions.find(q => String(q?.idSoal ?? '').trim() === key) || null;
}

function extractKeyList(item, questionMeta) {
  if (questionMeta && questionMeta.kunciJawaban) {
    return String(questionMeta.kunciJawaban)
      .toUpperCase()
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
  }
  const qual = String(item.analisisKualitatif || '');
  const m = qual.match(/Kunci\s*:\s*([A-E,\s]+)/i);
  if (!m) return [];
  return m[1]
    .toUpperCase()
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function computeItemResponseTimeStats(idSoal) {
  const results = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results : [];
  const durations = [];
  const key = String(idSoal ?? '').trim();
  if (!key) return { count: 0, avgSec: null, medianSec: null };
  results.forEach(r => {
    const waktuMap = normalizeResultWaktuPerSoal(r);
    if (Object.prototype.hasOwnProperty.call(waktuMap, key)) {
      const sec = Number(waktuMap[key]);
      if (Number.isFinite(sec) && sec > 0) durations.push(sec);
    }
  });
  if (durations.length === 0) return { count: 0, avgSec: null, medianSec: null };
  durations.sort((a, b) => a - b);
  const avgSec = Math.round((durations.reduce((s, v) => s + v, 0) / durations.length) * 10) / 10;
  const mid = Math.floor(durations.length / 2);
  const medianSec = durations.length % 2 === 0
    ? Math.round(((durations[mid - 1] + durations[mid]) / 2) * 10) / 10
    : durations[mid];
  return { count: durations.length, avgSec, medianSec };
}

function computeDetailedDistractorMetrics(item, questionMeta, totalParticipantsFallback) {
  const results = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results : [];
  const counts = parseOptionDistributionString(item.distribusiOpsi);
  const keys = extractKeyList(item, questionMeta);

  const upperCounts = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  const lowerCounts = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  let itemRespondents = 0;
  let blankCount = 0;

  const N = results.length;
  if (N > 0 && item.idSoal) {
    const sorted = results.slice().sort((a, b) => {
      if ((b.totalBenar || 0) !== (a.totalBenar || 0)) {
        return (b.totalBenar || 0) - (a.totalBenar || 0);
      }
      return (b.nilaiAkhir || 0) - (a.nilaiAkhir || 0);
    });

    const groupSize = N >= 10 ? Math.max(1, Math.round(N * 0.27)) : Math.max(1, Math.floor(N / 2));
    const upperSet = new Set(sorted.slice(0, groupSize));
    const lowerSet = N >= 2 ? new Set(sorted.slice(N - groupSize)) : new Set();

    const itemKey = String(item?.idSoal ?? '').trim();
    results.forEach(r => {
      const detMap = normalizeDetailJawabanMap(r);
      const hasItem = Boolean(itemKey) && Object.prototype.hasOwnProperty.call(detMap, itemKey);
      if (!hasItem) return;

      itemRespondents += 1;
      const ansRaw = String((detMap[itemKey] && detMap[itemKey].jawaban) || '').trim().toUpperCase();
      if (!ansRaw || ansRaw === '-') {
        blankCount += 1;
        return;
      }

      const picks = ansRaw.split(',').map(s => s.trim()).filter(Boolean);
      picks.forEach(opt => {
        if (upperSet.has(r) && upperCounts[opt] !== undefined) upperCounts[opt] += 1;
        if (lowerSet.has(r) && lowerCounts[opt] !== undefined) lowerCounts[opt] += 1;
      });
    });
  }

  const totalOptSum = counts.A + counts.B + counts.C + counts.D + counts.E;
  const denom = itemRespondents > 0
    ? itemRespondents
    : Math.max(totalParticipantsFallback || 0, totalOptSum);

  const visibleOptionKeys = ['A', 'B', 'C', 'D', 'E'].filter(k => {
    if (k !== 'E') return true;
    const optEVal = questionMeta ? (questionMeta.pilihanE ?? questionMeta.opsiE ?? '') : '';
    const hasOptText = Boolean(optEVal && String(optEVal).trim());
    return hasOptText || counts.E > 0 || keys.includes('E');
  });

  const options = visibleOptionKeys.map(k => {
    const count = counts[k] || 0;
    const pct = denom > 0 ? Math.round((count / denom) * 1000) / 10 : 0;
    const isKey = keys.includes(k);
    const isDeadDistractor = !isKey && denom >= 5 && pct < 5;
    const isMisleadingUpper = !isKey && denom >= 6 && upperCounts[k] > lowerCounts[k] && count >= 2;
    const optText = questionMeta ? (questionMeta['pilihan' + k] ?? questionMeta['opsi' + k] ?? '') : '';

    return {
      key: k,
      text: optText,
      count,
      pct,
      isKey,
      isDeadDistractor,
      isMisleadingUpper,
      upperCount: upperCounts[k] || 0,
      lowerCount: lowerCounts[k] || 0
    };
  });

  return {
    denom,
    blankCount,
    keys,
    options,
    hasUpperLowerData: N >= 2 && itemRespondents >= 2
  };
}

function buildInlineOptionBarsHtml(metrics) {
  return `
    <div class="space-y-1.5 pt-1">
      ${metrics.options.map(opt => {
        const barWidth = Math.min(100, Math.max(opt.count > 0 ? 4 : 0, opt.pct));
        let barColor = 'bg-[#62aef0]';
        let labelBadge = '';

        if (opt.isKey) {
          barColor = 'bg-[#1aae39]';
          labelBadge = '<span class="text-[10px] font-semibold text-[#1aae39] ml-1">✓ Kunci</span>';
        } else if (opt.isDeadDistractor) {
          barColor = 'bg-[#dd5b00]';
          labelBadge = '<span class="text-[10px] font-medium text-[#793400] ml-1">&lt;5%</span>';
        }

        return `
          <div class="flex items-center gap-2 text-[12px]">
            <span class="w-4 font-mono font-semibold ${opt.isKey ? 'text-[#1aae39]' : 'text-[#31302e]'} shrink-0">${opt.key}</span>
            <div class="flex-1 h-2 bg-[#f6f5f4] border border-[#e6e6e6] rounded-full overflow-hidden">
              <div class="h-full ${barColor} rounded-full transition-all duration-300" style="width: ${barWidth}%;"></div>
            </div>
            <span class="w-20 text-right font-mono text-[11px] text-[#615d59] shrink-0">
              ${opt.count} (${opt.pct.toFixed(0)}%)${labelBadge}
            </span>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function buildPsychometricMeterHtml(value, type) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '';

  let pct = 0;
  let fillColor = 'bg-[#0075de]';
  let idealNote = '';

  if (type === 'P') {
    pct = Math.max(0, Math.min(100, value * 100));
    fillColor = value >= 0.3 && value <= 0.7 ? 'bg-[#1aae39]' : 'bg-[#dd5b00]';
    idealNote = 'Ideal 0,30–0,70';
  } else if (type === 'D') {
    pct = Math.max(0, Math.min(100, ((value + 1) / 2) * 100));
    fillColor = value >= 0.3 ? 'bg-[#1aae39]' : (value >= 0.2 ? 'bg-[#dd5b00]' : 'bg-[#ff64c8]');
    idealNote = 'Baik ≥ 0,30';
  } else if (type === 'r') {
    pct = Math.max(0, Math.min(100, ((value + 1) / 2) * 100));
    fillColor = value >= 0.3 ? 'bg-[#1aae39]' : (value >= 0.15 ? 'bg-[#dd5b00]' : 'bg-[#ff64c8]');
    idealNote = 'Valid ≥ 0,30';
  }

  return `
    <div class="mt-1.5 space-y-1">
      <div class="w-full h-1.5 bg-[#f6f5f4] border border-[#e6e6e6] rounded-full overflow-hidden">
        <div class="h-full ${fillColor} rounded-full" style="width: ${pct}%;"></div>
      </div>
      <span class="block text-[11px] text-[#a39e98]">${idealNote}</span>
    </div>
  `;
}

function ensureItemAnalysisEnhancementsUi() {
  const panel = document.getElementById('admin-panel-analysis');
  const tbody = document.getElementById('admin-analysis-tbody');
  if (!tbody) return;
  const tableCard = tbody ? tbody.closest('.notion-card') : null;

  if (panel && tableCard && !document.getElementById('analysis-visual-summary-card')) {
    const summaryCard = document.createElement('div');
    summaryCard.id = 'analysis-visual-summary-card';
    summaryCard.className = 'notion-card p-5 space-y-4';
    summaryCard.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 class="notion-eyebrow uppercase text-[#31302e] flex items-center gap-2">
            <span class="w-2 h-2 rounded-full bg-[#0075de]"></span>
            <span>Distribusi Kualitas &amp; Filter Butir Soal</span>
          </h3>
          <p class="text-[12px] text-[#615d59] mt-0.5">
            Batang hijau pada grafik soal menandai <strong>Kunci Jawaban</strong>, biru menandai pengecoh aktif, dan oranye menandai pengecoh pasif (&lt;5%).
          </p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <input type="text" id="filter-analysis-search" oninput="filterItemAnalysisList()"
            placeholder="Cari no. atau teks soal..."
            class="notion-input px-3 py-1.5 text-[13px] min-h-[38px] w-48 sm:w-56" />
          <select id="filter-analysis-status" onchange="filterItemAnalysisList()"
            class="notion-input px-3 py-1.5 text-[13px] min-h-[38px]">
            <option value="all">Semua Status Butir</option>
            <option value="diterima">Diterima</option>
            <option value="revisi">Perlu Revisi</option>
            <option value="ditolak">Ditolak</option>
          </select>
          <button type="button" onclick="exportResultsToExcel()"
            title="Mengekspor laporan multi-sheet (Sheet 1–3 mengikuti filter di tab Rekap Hasil Ujian, Sheet 4 global seluruh peserta)"
            class="notion-btn-utility min-h-[38px] py-1.5 px-3 text-[13px] text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1] inline-flex items-center gap-1.5">
            <span>Ekspor Excel (.xlsx)</span>
          </button>
        </div>
      </div>

      <div class="space-y-2">
        <div id="analysis-status-stacked-bar" class="w-full h-3 bg-[#f6f5f4] border border-[#e6e6e6] rounded-full overflow-hidden flex"></div>
        <div id="analysis-status-legend" class="flex flex-wrap items-center gap-3 text-[12px] text-[#31302e]"></div>
      </div>
    `;
    if (tableCard.parentNode) {
      tableCard.parentNode.insertBefore(summaryCard, tableCard);
    }
  }

  if (panel && tableCard && !document.getElementById('analysis-cpmk-panel')) {
    const cpmkCard = document.createElement('div');
    cpmkCard.id = 'analysis-cpmk-panel';
    cpmkCard.className = 'notion-card p-5 space-y-4';
    cpmkCard.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div class="flex items-center gap-2 flex-wrap">
            <h3 class="notion-eyebrow uppercase text-[#31302e] flex items-center gap-2">
              <span class="w-2 h-2 rounded-full bg-[#1aae39]"></span>
              <span>Analisis Ketercapaian CPMK</span>
            </h3>
            <span id="analysis-cpmk-summary-badge" class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] border border-[#e6e6e6] text-[#31302e] text-[11px] font-semibold">-</span>
          </div>
          <p class="text-[12px] text-[#615d59] mt-0.5">
            Capaian dihitung dari skor final tiap butir soal (PG, PGK, dan Esai yang sudah dikoreksi).
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <select id="filter-cpmk-class" onchange="renderCpmkAnalysisPanel()"
            class="notion-input px-3 py-1.5 text-[13px] min-h-[38px]">
            <option value="">Semua Kelas</option>
          </select>
          <button type="button" onclick="exportCpmkToCsv()"
            class="notion-btn-utility min-h-[38px] py-1.5 px-3 text-[13px] text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1]">
            Ekspor CSV CPMK
          </button>
        </div>
      </div>
      <div id="analysis-cpmk-body"></div>
    `;
    if (tableCard.parentNode) {
      tableCard.parentNode.insertBefore(cpmkCard, tableCard);
    }
  }

  if (!document.getElementById('modal-item-analysis-chart')) {
    const modalWrap = document.createElement('div');
    modalWrap.innerHTML = `
      <div id="modal-item-analysis-chart" onclick="if(event.target === this) closeItemAnalysisChartModal()"
        class="hidden fixed inset-0 bg-black/40 backdrop-blur-sm z-[70] flex items-center justify-center p-4">
        <div class="notion-modal max-w-3xl w-full max-h-[90vh] flex flex-col overflow-hidden bg-white">
          <div class="px-6 py-4 bg-white border-b border-[#e6e6e6] flex items-start justify-between gap-4 shrink-0">
            <div>
              <div class="flex items-center gap-2 flex-wrap">
                <span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span>
                <h3 id="ichart-modal-title" class="notion-title text-[#000000]">Grafik Analisis Butir Soal</h3>
                <span id="ichart-modal-status-pill" class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] border border-[#e6e6e6] text-[#000000]">-</span>
              </div>
              <p id="ichart-modal-subtitle" class="text-[13px] text-[#615d59] mt-0.5">-</p>
            </div>
            <button type="button" onclick="closeItemAnalysisChartModal()"
              class="notion-btn-utility px-2.5 py-1.5 text-[13px] shrink-0">Tutup</button>
          </div>

          <div id="ichart-modal-body" class="p-6 overflow-y-auto custom-scroll space-y-5 flex-1"></div>

          <div class="px-6 py-3.5 bg-[#f6f5f4] border-t border-[#e6e6e6] flex items-center justify-between gap-3 shrink-0">
            <div class="flex items-center gap-2">
              <button type="button" id="ichart-btn-prev" onclick="navigateItemAnalysisChartModal(-1)"
                class="notion-btn-utility px-3 py-1.5 text-[13px] disabled:opacity-40">
                &larr; Soal Sebelumnya
              </button>
              <button type="button" id="ichart-btn-next" onclick="navigateItemAnalysisChartModal(1)"
                class="notion-btn-utility px-3 py-1.5 text-[13px] disabled:opacity-40">
                Soal Berikutnya &rarr;
              </button>
            </div>
            <button type="button" onclick="closeItemAnalysisChartModal()" class="notion-btn-secondary py-2 px-5 text-[14px]">
              Tutup
            </button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalWrap.firstElementChild);
  }
}

export function filterItemAnalysisList() {
  const searchEl = document.getElementById('filter-analysis-search');
  const statusEl = document.getElementById('filter-analysis-status');
  ANALYSIS_SEARCH_QUERY = searchEl ? searchEl.value.trim().toLowerCase() : '';
  ANALYSIS_FILTER_STATUS = statusEl ? statusEl.value : 'all';
  renderItemAnalysisTable();
}

export function renderItemAnalysisTable() {
  ensureItemAnalysisEnhancementsUi();

  const analysis = APP_STATE.adminData?.analysis || null;
  const tbody = document.getElementById('admin-analysis-tbody');
  if (!tbody) return;

  if (!analysis) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Data analisis belum tersedia.</td></tr>`;
    return;
  }

  document.getElementById('analysis-method-note').textContent =
    `Jumlah Responden Nyata (N) = ${analysis.jumlahPeserta} | Jumlah Butir (K) = ${analysis.jumlahSoal} | Metode Daya Pembeda: ${analysis.metodeDayaPembeda}`;

  const isValidNum = (v) => typeof v === 'number' && Number.isFinite(v);

  document.getElementById('analysis-reliability-value').textContent =
    isValidNum(analysis.reliabilitasAlpha) ? analysis.reliabilitasAlpha.toFixed(3) : 'Belum Cukup Data';
  document.getElementById('analysis-reliability-cat').textContent = analysis.kategoriReliabilitas || '-';

  const warnBox = document.getElementById('analysis-sample-warning');
  if (analysis.catatanStatistik) {
    warnBox.textContent = analysis.catatanStatistik;
    warnBox.classList.remove('hidden');
  } else {
    warnBox.classList.add('hidden');
  }
  renderCpmkAnalysisPanel();
  const allItems = Array.isArray(analysis.items) ? analysis.items : [];

  const isRejectedStatus = (s) => s.includes('ditolak') || s.includes('tidak diterima');
  const countDitolak = allItems.filter(it => isRejectedStatus(String(it.statusButir || '').toLowerCase())).length;
  const countDiterima = allItems.filter(it => {
    const s = String(it.statusButir || '').toLowerCase();
    return s.includes('diterima') && !isRejectedStatus(s);
  }).length;
  const countRevisi = allItems.filter(it => {
    const s = String(it.statusButir || '').toLowerCase();
    return s.includes('revisi') && !isRejectedStatus(s);
  }).length;
  const countLainnya = Math.max(0, allItems.length - countDiterima - countRevisi - countDitolak);

  const stackedBarEl = document.getElementById('analysis-status-stacked-bar');
  const legendEl = document.getElementById('analysis-status-legend');
  if (stackedBarEl && legendEl) {
    if (allItems.length === 0) {
      stackedBarEl.innerHTML = '';
      legendEl.innerHTML = '<span class="text-[#615d59]">Belum ada butir soal.</span>';
    } else {
      const total = allItems.length;
      const pctOk = (countDiterima / total) * 100;
      const pctRev = (countRevisi / total) * 100;
      const pctRej = (countDitolak / total) * 100;
      const pctOther = (countLainnya / total) * 100;

      stackedBarEl.innerHTML = `
        ${pctOk > 0 ? `<div class="h-full bg-[#1aae39]" style="width:${pctOk}%" title="Diterima: ${countDiterima}"></div>` : ''}
        ${pctRev > 0 ? `<div class="h-full bg-[#dd5b00]" style="width:${pctRev}%" title="Revisi: ${countRevisi}"></div>` : ''}
        ${pctRej > 0 ? `<div class="h-full bg-[#ff64c8]" style="width:${pctRej}%" title="Ditolak: ${countDitolak}"></div>` : ''}
        ${pctOther > 0 ? `<div class="h-full bg-[#a39e98]" style="width:${pctOther}%" title="Indikatif/Menunggu: ${countLainnya}"></div>` : ''}
      `;

      legendEl.innerHTML = `
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-[#1aae39]"></span> Diterima: <strong>${countDiterima}</strong></span>
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-[#dd5b00]"></span> Revisi: <strong>${countRevisi}</strong></span>
        <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-[#ff64c8]"></span> Ditolak: <strong>${countDitolak}</strong></span>
        ${countLainnya > 0 ? `<span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-full bg-[#a39e98]"></span> Indikatif / Menunggu: <strong>${countLainnya}</strong></span>` : ''}
      `;
    }
  }

  if (allItems.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Belum ada butir soal untuk dianalisis.</td></tr>`;
    return;
  }

  const filteredItems = allItems
    .map((item, originalIdx) => ({ item, originalIdx }))
    .filter(({ item }) => {
      const statusLower = String(item.statusButir || '').toLowerCase();
      const isRej = statusLower.includes('ditolak') || statusLower.includes('tidak diterima');
      if (ANALYSIS_FILTER_STATUS === 'diterima' && (!statusLower.includes('diterima') || isRej)) return false;
      if (ANALYSIS_FILTER_STATUS === 'revisi' && (!statusLower.includes('revisi') || isRej)) return false;
      if (ANALYSIS_FILTER_STATUS === 'ditolak' && !isRej) return false;

      if (ANALYSIS_SEARCH_QUERY) {
        const qMeta = getQuestionMetaById(item.idSoal);
        const hay = `${item.nomorSoal} ${item.idSoal} ${item.analisisKualitatif} ${qMeta ? qMeta.teksSoal : ''}`.toLowerCase();
        if (!hay.includes(ANALYSIS_SEARCH_QUERY)) return false;
      }
      return true;
    });

  if (filteredItems.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Tidak ada butir soal yang sesuai dengan filter pencarian.</td></tr>`;
    return;
  }

  tbody.innerHTML = filteredItems.map(({ item, originalIdx }) => {
    const qMeta = getQuestionMetaById(item.idSoal);
    const metrics = computeDetailedDistractorMetrics(item, qMeta, analysis.jumlahPeserta);
    const isEssayItem = isEssayQuestionType(qMeta?.jenisSoal) || String(item.tipeAnalisis || '').toUpperCase() === 'ESAI';
    const rtStats = computeItemResponseTimeStats(item.idSoal);
    const rtBadgeHtml = rtStats.count > 0
      ? `<span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6] text-[11px] font-mono inline-flex items-center gap-1"
          title="Rata-rata dan median durasi pengerjaan dari ${rtStats.count} peserta">
          &#9201; Rata2: ${rtStats.avgSec} dtk &bull; Median: ${rtStats.medianSec} dtk
        </span>`
      : '';

    const pDisplay = isValidNum(item.tingkatKesukaran)
      ? `<strong class="font-semibold text-[#000000]">${item.tingkatKesukaran.toFixed(3)}</strong><br><span class="text-[#615d59] text-[12px]">${escapeHtml(item.kategoriKesukaran)}</span>${buildPsychometricMeterHtml(item.tingkatKesukaran, 'P')}`
      : `<span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriKesukaran || 'Belum Cukup Data')}</span>`;

    const dDisplay = isValidNum(item.dayaPembeda)
      ? `<strong class="font-semibold text-[#000000]">${item.dayaPembeda.toFixed(3)}</strong><br><span class="text-[#615d59] text-[12px]">${escapeHtml(item.kategoriDayaPembeda)}</span>${buildPsychometricMeterHtml(item.dayaPembeda, 'D')}`
      : `<span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriDayaPembeda || 'Belum Cukup Data')}</span>`;

    const rDisplay = isValidNum(item.validitasR)
      ? `<strong class="font-semibold text-[#000000]">${item.validitasR.toFixed(3)}</strong><br><span class="text-[#615d59] text-[12px]">${escapeHtml(item.kategoriValiditas)}</span>${buildPsychometricMeterHtml(item.validitasR, 'r')}`
      : `<span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriValiditas || 'Belum Cukup Data')}</span>`;

    const statusText = String(item.statusButir || 'Menunggu Data');
    const statusLower = statusText.toLowerCase();
    let dotColor = 'bg-[#a39e98]';
    if (statusLower.includes('ditolak') || statusLower.includes('tidak diterima')) dotColor = 'bg-[#ff64c8]';
    else if (statusLower.includes('diterima')) dotColor = 'bg-[#1aae39]';
    else if (statusLower.includes('revisi') || statusLower.includes('indikatif')) dotColor = 'bg-[#dd5b00]';

    const stemPreview = qMeta && qMeta.teksSoal
      ? `<p class="text-[12px] text-[#615d59] line-clamp-2">${escapeHtml(qMeta.teksSoal)}</p>`
      : '';

    return `
      <tr class="hover:bg-[#f6f5f4]/70 align-top transition-colors">
        <td class="py-3.5 px-4 font-semibold text-[#000000]">${escapeHtml(item.nomorSoal)}</td>
        <td class="py-3.5 px-4 space-y-1.5 min-w-[240px] max-w-sm">
          <div class="text-[13px] font-medium text-[#000000]">${escapeHtml(item.analisisKualitatif)}</div>
          ${stemPreview}
          ${rtBadgeHtml}
          ${isEssayItem
            ? `<div class="pt-1"><span class="notion-pill px-2.5 py-0.5 bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/30 text-[11px] font-medium inline-block">Soal Esai &mdash; Penilaian Manual (tanpa opsi A&ndash;E)</span></div>`
            : buildInlineOptionBarsHtml(metrics)}
          <div class="pt-1">
            <button type="button" onclick="openItemAnalysisChartModal(${originalIdx})"
              class="notion-btn-utility min-h-[34px] py-1 px-2.5 text-[12px] text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1] inline-flex items-center gap-1.5">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>
              <span>Detail Grafik</span>
            </button>
          </div>
        </td>
        <td class="py-3.5 px-4 min-w-[125px]">${pDisplay}</td>
        <td class="py-3.5 px-4 min-w-[125px]">${dDisplay}</td>
        <td class="py-3.5 px-4 min-w-[125px]">${rDisplay}</td>
        <td class="py-3.5 px-4">
          <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5 whitespace-nowrap">
            <span class="w-2 h-2 rounded-full ${dotColor}"></span>
            <span>${escapeHtml(statusText)}</span>
          </span>
        </td>
        <td class="py-3.5 px-4 text-[#31302e] max-w-xs leading-relaxed text-[13px]">${escapeHtml(item.tindakLanjut)}</td>
      </tr>
    `;
  }).join('');
}

export function openItemAnalysisChartModal(itemIdx) {
  ensureItemAnalysisEnhancementsUi();
  const analysis = APP_STATE.adminData?.analysis;
  if (!analysis || !Array.isArray(analysis.items) || !analysis.items[itemIdx]) return;

  ANALYSIS_ACTIVE_MODAL_INDEX = itemIdx;
  const item = analysis.items[itemIdx];
  const qMeta = getQuestionMetaById(item.idSoal);
  const metrics = computeDetailedDistractorMetrics(item, qMeta, analysis.jumlahPeserta);
  const isValidNum = (v) => typeof v === 'number' && Number.isFinite(v);

  document.getElementById('ichart-modal-title').textContent = `Grafik Analisis Soal No. ${item.nomorSoal}`;
  document.getElementById('ichart-modal-subtitle').textContent =
    `ID: ${item.idSoal} • Responden Butir: ${metrics.denom} peserta${metrics.blankCount > 0 ? ` (${metrics.blankCount} tidak menjawab)` : ''}`;

  const statusPill = document.getElementById('ichart-modal-status-pill');
  statusPill.textContent = item.statusButir || 'Menunggu Data';

  const prevBtn = document.getElementById('ichart-btn-prev');
  const nextBtn = document.getElementById('ichart-btn-next');
  if (prevBtn) prevBtn.disabled = itemIdx <= 0;
  if (nextBtn) nextBtn.disabled = itemIdx >= analysis.items.length - 1;

  const isEssayItem = isEssayQuestionType(qMeta?.jenisSoal) || String(item.tipeAnalisis || '').toUpperCase() === 'ESAI';
  const distractorAlerts = [];
  if (!isEssayItem) {
    metrics.options.forEach(opt => {
      if (opt.isDeadDistractor) {
        distractorAlerts.push(`Opsi <strong>${opt.key}</strong> hanya dipilih oleh ${opt.count} peserta (${opt.pct.toFixed(1)}%) — pengecoh kurang berfungsi (&lt;5%).`);
      }
      if (opt.isMisleadingUpper) {
        distractorAlerts.push(`Opsi <strong>${opt.key}</strong> lebih banyak dipilih kelompok atas (${opt.upperCount}) dibanding kelompok bawah (${opt.lowerCount}) — periksa potensi ambiguitas redaksi.`);
      }
    });
  }

  const essayGuideText = String(qMeta?.panduanKoreksi ?? qMeta?.panduan_koreksi ?? '').trim();
  const distractorSectionHtml = isEssayItem
    ? `
      <div class="p-4 rounded-[10px] border border-[#f59e0b]/40 bg-[#fef3c7]/40 space-y-1.5 text-[13px] text-[#92400e]">
        <div class="font-semibold">Distribusi Opsi Tidak Berlaku untuk Soal Esai</div>
        <p>Butir ini bertipe uraian (Esai), sehingga tidak memiliki analisis pengecoh opsi A&ndash;E.</p>
        ${essayGuideText ? `<div class="pt-1 text-[#31302e]"><strong>Panduan Koreksi:</strong> <span class="whitespace-pre-line">${escapeHtml(essayGuideText)}</span></div>` : ''}
      </div>
    `
    : `
      <div class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="notion-eyebrow uppercase text-[#31302e]">Distribusi Jawaban &amp; Efektivitas Pengecoh</h4>
          ${metrics.hasUpperLowerData ? `
            <div class="flex items-center gap-3 text-[12px] text-[#615d59]">
              <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-[2px] bg-[#0075de]"></span> Kelompok Atas</span>
              <span class="inline-flex items-center gap-1.5"><span class="w-2.5 h-2.5 rounded-[2px] bg-[#a39e98]"></span> Kelompok Bawah</span>
            </div>
          ` : ''}
        </div>
        <div class="space-y-2.5">
          ${metrics.options.map(opt => {
            const totalWidth = Math.min(100, Math.max(opt.count > 0 ? 3 : 0, opt.pct));
            let barColor = 'bg-[#62aef0]';
            let badgeHtml = '<span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] text-[11px]">Pengecoh</span>';
            if (opt.isKey) {
              barColor = 'bg-[#1aae39]';
              badgeHtml = '<span class="notion-pill px-2 py-0.5 bg-[#1aae39]/10 text-[#1aae39] border border-[#1aae39]/30 text-[11px]">Kunci Jawaban</span>';
            } else if (opt.isMisleadingUpper) {
              barColor = 'bg-[#ff64c8]';
              badgeHtml = '<span class="notion-pill px-2 py-0.5 bg-[#ff64c8]/10 text-[#793400] border border-[#ff64c8]/40 text-[11px]">Menjebak Kelompok Atas</span>';
            } else if (opt.isDeadDistractor) {
              barColor = 'bg-[#dd5b00]';
              badgeHtml = '<span class="notion-pill px-2 py-0.5 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 text-[11px]">Pengecoh Pasif (&lt;5%)</span>';
            }
            return `
              <div class="p-3.5 rounded-[10px] border ${opt.isKey ? 'border-[#1aae39]/50 bg-[#1aae39]/[0.03]' : 'border-[#e6e6e6] bg-white'} space-y-2">
                <div class="flex flex-wrap items-center justify-between gap-2">
                  <div class="flex items-center gap-2">
                    <span class="w-6 h-6 rounded-[4px] border ${opt.isKey ? 'bg-[#1aae39] text-white border-[#1aae39]' : 'bg-[#f6f5f4] text-[#000000] border-[#e6e6e6]'} font-semibold text-[12px] flex items-center justify-center">
                      ${opt.key}
                    </span>
                    ${badgeHtml}
                  </div>
                  <div class="flex items-center gap-3 text-[12px]">
                    ${metrics.hasUpperLowerData ? `
                      <span class="text-[#615d59]">
                        Atas: <strong class="text-[#0075de]">${opt.upperCount}</strong> &bull;
                        Bawah: <strong class="text-[#31302e]">${opt.lowerCount}</strong>
                      </span>
                    ` : ''}
                    <span class="font-mono font-semibold text-[#000000]">${opt.count} peserta (${opt.pct.toFixed(1)}%)</span>
                  </div>
                </div>
                ${opt.text ? `<p class="text-[13px] text-[#31302e] leading-snug">${escapeHtml(opt.text)}</p>` : ''}
                <div class="w-full h-3 bg-[#f6f5f4] border border-[#e6e6e6] rounded-full overflow-hidden">
                  <div class="h-full ${barColor} rounded-full transition-all duration-300" style="width: ${totalWidth}%;"></div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;

  const bodyEl = document.getElementById('ichart-modal-body');
  bodyEl.innerHTML = `
    <div class="bg-[#f6f5f4] border border-[#e6e6e6] rounded-[10px] p-4 space-y-1.5">
      <span class="notion-eyebrow uppercase text-[#615d59] block">${escapeHtml(item.analisisKualitatif)}</span>
      <p class="text-[14px] text-[#000000] leading-relaxed whitespace-pre-line">
        ${escapeHtml(qMeta && qMeta.teksSoal ? qMeta.teksSoal : '(Teks pertanyaan tidak tersedia)')}
      </p>
    </div>

    ${distractorSectionHtml}

    ${distractorAlerts.length > 0 ? `
      <div class="p-3.5 rounded-[10px] bg-[#dd5b00]/[0.06] border border-[#dd5b00]/30 space-y-1 text-[13px] text-[#793400]">
        <div class="font-semibold">Catatan Diagnostik Pengecoh:</div>
        <ul class="list-disc list-inside space-y-0.5">
          ${distractorAlerts.map(msg => `<li>${msg}</li>`).join('')}
        </ul>
      </div>
    ` : ''}

    <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
      <div class="p-3.5 rounded-[10px] border border-[#e6e6e6] bg-[#f6f5f4]/50">
        <span class="notion-eyebrow uppercase text-[#615d59] block">Tingkat Kesukaran (P)</span>
        <div class="text-xl font-bold text-[#000000] mt-1">
          ${isValidNum(item.tingkatKesukaran) ? item.tingkatKesukaran.toFixed(3) : '-'}
        </div>
        <span class="text-[12px] text-[#615d59]">${escapeHtml(item.kategoriKesukaran || '-')}</span>
        ${buildPsychometricMeterHtml(item.tingkatKesukaran, 'P')}
      </div>

      <div class="p-3.5 rounded-[10px] border border-[#e6e6e6] bg-[#f6f5f4]/50">
        <span class="notion-eyebrow uppercase text-[#615d59] block">Daya Pembeda (D)</span>
        <div class="text-xl font-bold text-[#000000] mt-1">
          ${isValidNum(item.dayaPembeda) ? item.dayaPembeda.toFixed(3) : '-'}
        </div>
        <span class="text-[12px] text-[#615d59]">${escapeHtml(item.kategoriDayaPembeda || '-')}</span>
        ${buildPsychometricMeterHtml(item.dayaPembeda, 'D')}
      </div>

      <div class="p-3.5 rounded-[10px] border border-[#e6e6e6] bg-[#f6f5f4]/50">
        <span class="notion-eyebrow uppercase text-[#615d59] block">Validitas Butir (r)</span>
        <div class="text-xl font-bold text-[#000000] mt-1">
          ${isValidNum(item.validitasR) ? item.validitasR.toFixed(3) : '-'}
        </div>
        <span class="text-[12px] text-[#615d59]">${escapeHtml(item.kategoriValiditas || '-')}</span>
        ${buildPsychometricMeterHtml(item.validitasR, 'r')}
      </div>
    </div>

    <div class="p-3.5 rounded-[10px] border border-[#e6e6e6] bg-white text-[13px] text-[#31302e]">
      <strong class="font-semibold text-[#000000]">Rekomendasi Tindak Lanjut:</strong> ${escapeHtml(item.tindakLanjut || '-')}
    </div>
  `;

  document.getElementById('modal-item-analysis-chart').classList.remove('hidden');
}

export function navigateItemAnalysisChartModal(delta) {
  const analysis = APP_STATE.adminData?.analysis;
  if (!analysis || !Array.isArray(analysis.items)) return;
  const nextIdx = ANALYSIS_ACTIVE_MODAL_INDEX + delta;
  if (nextIdx >= 0 && nextIdx < analysis.items.length) {
    openItemAnalysisChartModal(nextIdx);
  }
}

export function closeItemAnalysisChartModal() {
  const modal = document.getElementById('modal-item-analysis-chart');
  if (modal) modal.classList.add('hidden');
  const bodyEl = document.getElementById('ichart-modal-body');
  if (bodyEl) bodyEl.innerHTML = '';
  ANALYSIS_ACTIVE_MODAL_INDEX = 0;
}

window.filterItemAnalysisList = filterItemAnalysisList;
window.openItemAnalysisChartModal = openItemAnalysisChartModal;
window.navigateItemAnalysisChartModal = navigateItemAnalysisChartModal;
window.closeItemAnalysisChartModal = closeItemAnalysisChartModal;

// =========================================================================
// GELOMBANG 3: MODAL KOREKSI RUBRIK ESAI (z-[75], SINKRON api/cbt.js 5C)
// =========================================================================
let ESSAY_GRADING_CONTEXT = null;

function syncOpenDetailModalSummary(record) {
  if (!record) return;
  const cfg = APP_STATE.adminData?.config || {};
  const kkmVal = getSafeKkmValue(cfg);
  const gradMeta = getResultGraduationMeta(record, kkmVal);
  const jmlEsai = Number(record.jumlahSoalEsai) || 0;
  const esaiDone = Number(record.esaiSudahDikoreksi) || 0;
  const essayNote = jmlEsai > 0
    ? (gradMeta.isPending
        ? ` • Esai: ${esaiDone}/${jmlEsai} dikoreksi (Menunggu Final)`
        : ` • Esai: ${esaiDone}/${jmlEsai} selesai${record.dikoreksiOleh ? ` (${record.dikoreksiOleh})` : ''}`)
    : '';

  const subtitleEl = document.getElementById('detail-modal-subtitle');
  if (subtitleEl) {
    subtitleEl.textContent = `[${cfg.kodeUjian || record.kodeSesi || '-'}] ${cfg.namaMapel || 'Mata Kuliah'} • Dikumpulkan: ${record.timestamp} (${record.statusPengumpulan})${essayNote}`;
  }
  const scoreEl = document.getElementById('detail-modal-score');
  if (scoreEl) scoreEl.textContent = gradMeta.isPending ? `${record.nilaiAkhir} *` : record.nilaiAkhir;
  const correctEl = document.getElementById('detail-modal-correct');
  if (correctEl) correctEl.textContent = record.totalBenar;
  const wrongEl = document.getElementById('detail-modal-wrong');
  if (wrongEl) wrongEl.textContent = record.totalSalah;
}

function getNormalizedQuestionRubrik(q) {
  const raw = q?.rubrikPenilaian ?? q?.rubrik_penilaian ?? [];
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null;
      const kriteria = String(item.kriteria || item.nama || item.aspek || '').trim();
      if (!kriteria) return null;
      return {
        id: String(item.id || `K${idx + 1}`).trim() || `K${idx + 1}`,
        kriteria,
        deskripsi: String(item.deskripsi || item.keterangan || '').trim(),
        skorMaksimal: Math.max(0, Number(item.skorMaksimal ?? item.skor_maksimal ?? item.maxScore ?? 0) || 0)
      };
    })
    .filter(Boolean);
}

function computeRubrikPreviewScore(rubrikList, skorRubrikMap, bobot) {
  const safeBobot = Number(bobot) || 0;
  let sum = 0;
  let maxSum = 0;
  let allFilled = rubrikList.length > 0;
  let outOfRangeLabel = '';

  rubrikList.forEach(crit => {
    const cMax = Number(crit.skorMaksimal) || 0;
    maxSum += cMax;
    const raw = skorRubrikMap ? skorRubrikMap[crit.id] : undefined;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
      allFilled = false;
      return;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || (cMax > 0 && n > cMax)) {
      allFilled = false;
      outOfRangeLabel = `Kriteria "${crit.kriteria}" harus 0–${cMax}`;
      return;
    }
    sum += n;
  });

  if (!allFilled) {
    return {
      valid: false,
      sum: Math.round(sum * 100) / 100,
      maxSum: Math.round(maxSum * 100) / 100,
      scaled: null,
      outOfRangeLabel
    };
  }
  const scaled = (maxSum > 0 && Math.abs(maxSum - safeBobot) > 0.01)
    ? Math.round((sum / maxSum) * safeBobot * 100) / 100
    : Math.round(Math.min(safeBobot, sum) * 100) / 100;
  return {
    valid: true,
    sum: Math.round(sum * 100) / 100,
    maxSum: Math.round(maxSum * 100) / 100,
    scaled,
    outOfRangeLabel: ''
  };
}

function ensureEssayGradingModalUi() {
  if (document.getElementById('modal-essay-grading')) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = `
    <div id="modal-essay-grading" onclick="if(event.target === this) closeEssayGradingModal()"
      class="hidden fixed inset-0 bg-black/50 backdrop-blur-sm z-[75] flex items-center justify-center p-4">
      <div class="notion-modal max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden bg-white">
        <div class="px-6 py-4 bg-white border-b border-[#e6e6e6] flex items-start justify-between gap-4 shrink-0">
          <div>
            <div class="flex items-center gap-2 flex-wrap">
              <span class="w-2.5 h-2.5 rounded-full bg-[#f59e0b]"></span>
              <h3 class="notion-title text-[#000000]">Koreksi Rubrik Esai</h3>
              <span id="egrad-modal-status-pill" class="notion-pill px-2.5 py-0.5 bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40 text-[11px] font-semibold">-</span>
            </div>
            <p id="egrad-modal-subtitle" class="text-[13px] text-[#615d59] mt-0.5">-</p>
          </div>
          <button type="button" onclick="closeEssayGradingModal()"
            class="notion-btn-utility px-2.5 py-1.5 text-[13px] shrink-0">Tutup</button>
        </div>

        <form id="egrad-form" onsubmit="submitEssayGrades(event)" class="flex flex-col flex-1 min-h-0">
          <div id="egrad-modal-body" class="p-6 overflow-y-auto custom-scroll space-y-5 flex-1"></div>

          <div class="px-6 py-3.5 bg-[#f6f5f4] border-t border-[#e6e6e6] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <span id="egrad-modal-footer-note" class="text-[12.5px] text-[#615d59]">Anda dapat menyimpan per butir soal atau sekaligus.</span>
            <div class="flex items-center gap-2.5">
              <button type="button" onclick="closeEssayGradingModal()" class="notion-btn-secondary py-2 px-4 text-[14px]">Batal</button>
              <button type="submit" id="egrad-submit-all-btn" class="notion-btn-primary py-2 px-5 text-[14px]">Simpan Semua yang Terisi</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  `;
  document.body.appendChild(wrap.firstElementChild);
}

export function openEssayGradingModalFromRow(filteredIdx) {
  const record = UI_STATE.currentFilteredResults?.[filteredIdx];
  if (!record) return;
  openEssayGradingModal(null, record);
}

export function openEssayGradingModal(focusQuestionId = null, explicitRecord = null) {
  ensureEssayGradingModalUi();
  const record = explicitRecord || UI_STATE.activeDetailResult;
  if (!record) {
    showToast('Pilih peserta terlebih dahulu untuk mengoreksi esai.', 'warning');
    return;
  }

  const allQuestions = (Array.isArray(APP_STATE.adminData?.questions) ? APP_STATE.adminData.questions : [])
    .slice()
    .sort((a, b) => (Number(a.nomorSoal) || 0) - (Number(b.nomorSoal) || 0));
  const detailMap = normalizeDetailJawabanMap(record);
  const hasAnyDetail = Object.keys(detailMap).length > 0;

  const essayQuestions = allQuestions.filter(q => {
    if (!isEssayQuestionType(q.jenisSoal)) return false;
    const qKey = String(q.idSoal ?? '').trim();
    return !hasAnyDetail || Object.prototype.hasOwnProperty.call(detailMap, qKey);
  });

  if (essayQuestions.length === 0) {
    showToast('Tidak ada butir soal esai pada paket ujian peserta ini.', 'info');
    return;
  }

  const targetList = focusQuestionId
    ? essayQuestions.filter(q => String(q.idSoal ?? '').trim() === String(focusQuestionId).trim())
    : essayQuestions;
  const displayQuestions = targetList.length > 0 ? targetList : essayQuestions;

  ESSAY_GRADING_CONTEXT = {
    record,
    essayQuestionIds: essayQuestions.map(q => String(q.idSoal ?? '').trim()),
    displayQuestionIds: displayQuestions.map(q => String(q.idSoal ?? '').trim())
  };

  const nimVal = resolveStudentNim(record);
  const gradedCount = essayQuestions.filter(q => getQuestionEssayStatus(q, detailMap[String(q.idSoal ?? '').trim()] || {}) === 'graded').length;
  document.getElementById('egrad-modal-subtitle').textContent =
    `${record.namaMahasiswa || '-'}${nimVal ? ` (NIM: ${nimVal})` : ''} • ${record.kelas || '-'} • Total Esai Terkoreksi: ${gradedCount}/${essayQuestions.length}`;

  const pillEl = document.getElementById('egrad-modal-status-pill');
  if (pillEl) {
    const isAllDone = gradedCount === essayQuestions.length;
    pillEl.textContent = isAllDone ? 'Semua Dinilai' : `${gradedCount}/${essayQuestions.length} Dinilai`;
    pillEl.className = isAllDone
      ? 'notion-pill px-2.5 py-0.5 bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30 text-[11px] font-semibold'
      : 'notion-pill px-2.5 py-0.5 bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40 text-[11px] font-semibold';
  }

  const bodyEl = document.getElementById('egrad-modal-body');
  bodyEl.innerHTML = displayQuestions.map(q => {
    const qKey = String(q.idSoal ?? '').trim();
    const det = detailMap[qKey] && typeof detailMap[qKey] === 'object' ? detailMap[qKey] : {};
    const bobot = Number(q.bobot) || 0;
    const rubrikList = getNormalizedQuestionRubrik(q);
    const hasRubrik = rubrikList.length > 0;
    const savedRubrik = det.skorRubrik && typeof det.skorRubrik === 'object' && !Array.isArray(det.skorRubrik)
      ? det.skorRubrik
      : {};
    const isGraded = getQuestionEssayStatus(q, det) === 'graded';
    const useManualInitially = hasRubrik && isGraded && Object.keys(savedRubrik).length === 0;
    const savedScore = det.skor !== null && det.skor !== undefined && String(det.skor).trim() !== '' ? String(det.skor) : '';
    const panduan = String(q.panduanKoreksi ?? q.panduan_koreksi ?? '').trim();
    const studentAns = det.jawaban && det.jawaban !== '-' ? String(det.jawaban) : '(Tidak Dijawab)';
    const maxRubrikSum = rubrikList.reduce((s, c) => s + (Number(c.skorMaksimal) || 0), 0);
    const willScale = hasRubrik && maxRubrikSum > 0 && Math.abs(maxRubrikSum - bobot) > 0.01;
    const previewInit = hasRubrik && !useManualInitially
      ? computeRubrikPreviewScore(rubrikList, savedRubrik, bobot)
      : null;

    const rubrikTableHtml = hasRubrik
      ? `
        <div class="space-y-2 ${useManualInitially ? 'hidden' : ''}" data-egrad-rubrik-panel>
          <div class="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#615d59]">
            <span class="font-semibold uppercase tracking-wide text-[#31302e]">Rubrik Penilaian Kriteria</span>
            <span>${willScale ? `Total rubrik (${maxRubrikSum}) akan diskalakan proporsional ke bobot ${bobot}.` : `Total maksimal rubrik: ${maxRubrikSum} / bobot soal ${bobot}.`}</span>
          </div>
          <div class="space-y-2">
            ${rubrikList.map(crit => {
              const curVal = savedRubrik[crit.id] !== undefined && savedRubrik[crit.id] !== null ? String(savedRubrik[crit.id]) : '';
              return `
                <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-[8px] border border-[#e6e6e6] bg-[#fafafa]">
                  <div class="min-w-0 flex-1">
                    <div class="text-[13px] font-semibold text-[#000000]">${escapeHtml(crit.kriteria)} <span class="font-mono font-normal text-[#615d59]">(Maks ${escapeHtml(crit.skorMaksimal)})</span></div>
                    ${crit.deskripsi ? `<div class="text-[12px] text-[#615d59] mt-0.5">${escapeHtml(crit.deskripsi)}</div>` : ''}
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <input type="number" step="0.01" min="0" ${crit.skorMaksimal > 0 ? `max="${escapeHtml(crit.skorMaksimal)}"` : ''}
                      value="${escapeHtml(curVal)}"
                      placeholder="0–${escapeHtml(crit.skorMaksimal)}"
                      data-crit-id="${escapeHtml(crit.id)}"
                      data-crit-max="${escapeHtml(crit.skorMaksimal)}"
                      data-crit-label="${escapeHtml(crit.kriteria)}"
                      oninput="handleEssayRubrikInput(this)"
                      class="egrad-rubrik-input notion-input w-24 px-2.5 py-1.5 text-[13px] text-right font-mono" />
                    <button type="button" data-fill-val="${escapeHtml(crit.skorMaksimal)}"
                      onclick="const inp=this.previousElementSibling; inp.value=this.dataset.fillVal; handleEssayRubrikInput(inp);"
                      title="Isi skor maksimal kriteria ini"
                      class="notion-btn-utility min-h-[34px] px-2 py-1 text-[11px]">Maks</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
          <div data-egrad-preview class="text-[12.5px] px-3 py-2 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[#31302e]">
            ${previewInit && previewInit.valid
              ? `Skor Akhir Soal (otomatis): <strong class="text-[#0075de]">${previewInit.scaled}</strong> / ${escapeHtml(bobot)}${willScale ? ` (dari total rubrik ${previewInit.sum}/${previewInit.maxSum})` : ''}`
              : 'Isi seluruh kriteria rubrik untuk melihat kalkulasi skor otomatis.'}
          </div>
        </div>
      `
      : '';

    return `
      <div class="egrad-card border border-[#e6e6e6] rounded-[12px] p-4 sm:p-5 space-y-3.5 bg-white"
        data-question-id="${escapeHtml(qKey)}"
        data-nomor-soal="${escapeHtml(q.nomorSoal)}"
        data-bobot="${escapeHtml(bobot)}"
        data-has-rubrik="${hasRubrik ? '1' : '0'}"
        data-manual-override="${useManualInitially ? '1' : '0'}">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#e6e6e6] pb-2.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="font-semibold text-[14.5px] text-[#000000]">Soal No. ${escapeHtml(q.nomorSoal)}</span>
            <span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] border border-[#e6e6e6] text-[#615d59] text-[11px]">Bobot Maks: ${escapeHtml(bobot)}</span>
            ${q.kodeCpmk ? `<span class="notion-pill px-2 py-0.5 bg-[#0075de]/[0.07] text-[#0075de] border border-[#0075de]/25 text-[11px] font-mono">${escapeHtml(q.kodeCpmk)}</span>` : ''}
            <span class="notion-pill px-2 py-0.5 text-[11px] font-semibold ${isGraded ? 'bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30' : 'bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40'}">
              ${isGraded ? `Sudah Dinilai (${escapeHtml(savedScore)}/${escapeHtml(bobot)})` : 'Menunggu Koreksi'}
            </span>
          </div>
          <button type="button" data-question-id="${escapeHtml(qKey)}"
            onclick="saveSingleEssayGrade(this.dataset.questionId)"
            class="notion-btn-utility min-h-[34px] py-1 px-3 text-[12px] text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1] font-semibold">
            Simpan Butir Ini
          </button>
        </div>

        <div class="text-[13.5px] text-[#000000] leading-relaxed whitespace-pre-line">${escapeHtml(q.teksSoal || '')}</div>

        ${panduan ? `
          <div class="rounded-[8px] border border-[#0075de]/25 bg-[#0075de]/[0.04] p-3 text-[12.5px] text-[#31302e]">
            <strong class="text-[#0075de]">Panduan Koreksi:</strong>
            <span class="whitespace-pre-line">${escapeHtml(panduan)}</span>
          </div>
        ` : ''}

        <div class="rounded-[10px] border border-[#e6e6e6] bg-[#fafafa] p-3.5 space-y-1">
          <div class="text-[11px] font-semibold uppercase tracking-wide text-[#615d59]">Jawaban Peserta</div>
          <div class="text-[13.5px] text-[#000000] leading-relaxed whitespace-pre-line break-words max-h-56 overflow-y-auto">${escapeHtml(studentAns)}</div>
        </div>

        ${rubrikTableHtml}

        ${hasRubrik ? `
          <label class="inline-flex items-center gap-2 text-[12.5px] text-[#31302e] cursor-pointer select-none">
            <input type="checkbox" class="w-4 h-4 rounded accent-[#0075de]" ${useManualInitially ? 'checked' : ''}
              onchange="toggleEssayManualOverride(this)" />
            <span>Override skor total manual (tanpa memakai rubrik)</span>
          </label>
        ` : ''}

        <div class="flex flex-wrap items-center gap-3 ${hasRubrik && !useManualInitially ? 'hidden' : ''}" data-egrad-manual-panel>
          <label class="text-[13px] font-semibold text-[#31302e]">Skor Manual (0–${escapeHtml(bobot)}):</label>
          <input type="number" step="0.01" min="0" max="${escapeHtml(bobot)}"
            value="${escapeHtml(savedScore)}"
            placeholder="0–${escapeHtml(bobot)}"
            class="egrad-manual-score notion-input w-28 px-3 py-1.5 text-[13.5px] font-mono text-right" />
        </div>

        <div class="space-y-1">
          <label class="block text-[12px] font-semibold uppercase tracking-wide text-[#615d59]">Catatan / Umpan Balik Koreksi (Opsional)</label>
          <textarea rows="2" maxlength="2000"
            placeholder="Catatan alasan pemberian skor atau saran perbaikan..."
            class="egrad-note notion-input w-full px-3 py-2 text-[13px]">${escapeHtml(det.catatanKoreksi || '')}</textarea>
        </div>
      </div>
    `;
  }).join('');

  document.getElementById('modal-essay-grading').classList.remove('hidden');
}

export function closeEssayGradingModal() {
  const modal = document.getElementById('modal-essay-grading');
  if (modal) modal.classList.add('hidden');
  const bodyEl = document.getElementById('egrad-modal-body');
  if (bodyEl) bodyEl.innerHTML = '';
  ESSAY_GRADING_CONTEXT = null;
}

export function toggleEssayManualOverride(checkboxEl) {
  const card = checkboxEl.closest('.egrad-card');
  if (!card) return;
  const isManual = Boolean(checkboxEl.checked);
  card.dataset.manualOverride = isManual ? '1' : '0';
  card.querySelector('[data-egrad-rubrik-panel]')?.classList.toggle('hidden', isManual);
  card.querySelector('[data-egrad-manual-panel]')?.classList.toggle('hidden', !isManual);
}

export function handleEssayRubrikInput(inputEl) {
  const card = inputEl.closest('.egrad-card');
  if (!card) return;
  const bobot = Number(card.dataset.bobot) || 0;
  const inputs = Array.from(card.querySelectorAll('.egrad-rubrik-input'));
  const rubrikList = inputs.map(inp => ({
    id: inp.dataset.critId,
    kriteria: inp.dataset.critLabel || inp.dataset.critId,
    skorMaksimal: Number(inp.dataset.critMax) || 0
  }));
  const map = {};
  inputs.forEach(inp => {
    map[inp.dataset.critId] = inp.value;
  });

  const preview = computeRubrikPreviewScore(rubrikList, map, bobot);
  const previewEl = card.querySelector('[data-egrad-preview]');
  if (!previewEl) return;

  if (preview.outOfRangeLabel) {
    previewEl.innerHTML = `<span class="text-[#793400] font-semibold">${escapeHtml(preview.outOfRangeLabel)}</span>`;
    return;
  }
  if (!preview.valid) {
    previewEl.textContent = `Progres sementara total rubrik: ${preview.sum} / ${preview.maxSum}. Lengkapi semua kriteria.`;
    return;
  }
  const willScale = preview.maxSum > 0 && Math.abs(preview.maxSum - bobot) > 0.01;
  previewEl.innerHTML = `Skor Akhir Soal (otomatis): <strong class="text-[#0075de]">${preview.scaled}</strong> / ${escapeHtml(bobot)}${willScale ? ` (diskalakan dari ${preview.sum}/${preview.maxSum})` : ''}`;
}

function collectEssayGradeFromCard(card, allowEmpty) {
  const qId = card.dataset.questionId;
  const nomorSoal = card.dataset.nomorSoal || qId;
  const bobot = Number(card.dataset.bobot) || 0;
  const hasRubrik = card.dataset.hasRubrik === '1';
  const useManual = !hasRubrik || card.dataset.manualOverride === '1';
  const catatanKoreksi = String(card.querySelector('.egrad-note')?.value || '').trim().slice(0, 2000);

  if (useManual) {
    const rawVal = String(card.querySelector('.egrad-manual-score')?.value ?? '').trim();
    if (!rawVal) {
      if (allowEmpty) return { skipped: true };
      return { error: `Skor manual Soal No. ${nomorSoal} belum diisi.` };
    }
    const parsed = Number(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > bobot) {
      return { error: `Skor manual Soal No. ${nomorSoal} harus antara 0 hingga ${bobot}.` };
    }
    return { qId, data: { skor: Math.round(parsed * 100) / 100, skorRubrik: {}, catatanKoreksi } };
  }

  const inputs = Array.from(card.querySelectorAll('.egrad-rubrik-input'));
  const filledCount = inputs.filter(inp => String(inp.value ?? '').trim() !== '').length;
  if (filledCount === 0 && allowEmpty) return { skipped: true };

  const skorRubrik = {};
  for (const inp of inputs) {
    const rawVal = String(inp.value ?? '').trim();
    const label = inp.dataset.critLabel || inp.dataset.critId;
    const cMax = Number(inp.dataset.critMax) || 0;
    if (!rawVal) {
      return { error: `Kriteria "${label}" pada Soal No. ${nomorSoal} belum diisi.` };
    }
    const parsed = Number(rawVal);
    if (!Number.isFinite(parsed) || parsed < 0 || (cMax > 0 && parsed > cMax)) {
      return { error: `Skor kriteria "${label}" pada Soal No. ${nomorSoal} harus 0 hingga ${cMax}.` };
    }
    skorRubrik[inp.dataset.critId] = Math.round(parsed * 100) / 100;
  }

  return { qId, data: { skorRubrik, catatanKoreksi } };
}

async function sendEssayGradesToServer(gradesPayload, closeOnSuccess) {
  const ctx = ESSAY_GRADING_CONTEXT;
  if (!ctx?.record) return;
  const record = ctx.record;

  showLoader('Menyimpan nilai koreksi esai & menghitung ulang CPMK...');
  try {
    const res = await runServer('gradeEssaySubmission', APP_STATE.token, {
      resultId: record.id || '',
      idSesi: record.idSesi || '',
      grades: gradesPayload
    });

    if (!res || !res.success) {
      hideLoader();
      showToast((res && res.message) || 'Gagal menyimpan nilai koreksi esai.', 'error');
      return;
    }

    if (res.updatedResult && typeof res.updatedResult === 'object') {
      const matchFn = (r) => (
        (record.id && r.id && String(r.id) === String(record.id)) ||
        (record.idSesi && r.idSesi && String(r.idSesi) === String(record.idSesi))
      );
      if (Array.isArray(APP_STATE.adminData?.results)) {
        const hit = APP_STATE.adminData.results.find(matchFn);
        if (hit) Object.assign(hit, res.updatedResult);
      }
      if (UI_STATE.activeDetailResult && matchFn(UI_STATE.activeDetailResult)) {
        Object.assign(UI_STATE.activeDetailResult, res.updatedResult);
      }
      Object.assign(record, res.updatedResult);
    }

    const expectedCount = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results.length : 0;
    if (res.analysis && Array.isArray(res.analysis.items) && (res.analysis.jumlahPeserta > 0 || expectedCount === 0)) {
      APP_STATE.adminData.analysis = res.analysis;
    }
    if (res.cpmkAnalysis && typeof res.cpmkAnalysis === 'object') {
      APP_STATE.adminData.cpmkAnalysis = res.cpmkAnalysis;
    }

    renderResultsTable();
    renderItemAnalysisTable();

    const detailModal = document.getElementById('modal-result-detail');
    if (detailModal && !detailModal.classList.contains('hidden') && UI_STATE.activeDetailResult) {
      syncOpenDetailModalSummary(UI_STATE.activeDetailResult);
      renderStudentResultDetailBody();
    }

    hideLoader();
    showToast(res.message || 'Nilai koreksi esai berhasil disimpan.', 'success');

    if (closeOnSuccess) {
      closeEssayGradingModal();
    } else {
      const stayFocus = ctx.displayQuestionIds.length === 1 ? ctx.displayQuestionIds[0] : null;
      openEssayGradingModal(stayFocus, record);
    }
  } catch (err) {
    hideLoader();
    if (err?.isSessionExpired) return;
    showToast('Gagal menyimpan nilai koreksi esai: ' + (err?.message || String(err)), 'error');
  }
}

export async function saveSingleEssayGrade(questionId) {
  const cards = Array.from(document.querySelectorAll('#egrad-modal-body .egrad-card'));
  const card = cards.find(el => el.dataset.questionId === String(questionId));
  if (!card) return;
  const collected = collectEssayGradeFromCard(card, false);
  if (collected.error) {
    showToast(collected.error, 'warning');
    return;
  }
  await sendEssayGradesToServer({ [collected.qId]: collected.data }, false);
}

export async function submitEssayGrades(event) {
  if (event) event.preventDefault();
  const cards = Array.from(document.querySelectorAll('#egrad-modal-body .egrad-card'));
  if (cards.length === 0) return;

  const grades = {};
  for (const card of cards) {
    const collected = collectEssayGradeFromCard(card, cards.length > 1);
    if (collected.error) {
      showToast(collected.error, 'warning');
      return;
    }
    if (!collected.skipped) {
      grades[collected.qId] = collected.data;
    }
  }

  if (Object.keys(grades).length === 0) {
    showToast('Isi minimal satu skor butir esai sebelum menyimpan.', 'warning');
    return;
  }
  await sendEssayGradesToServer(grades, true);
}

window.openEssayGradingModal = openEssayGradingModal;
window.openEssayGradingModalFromRow = openEssayGradingModalFromRow;
window.closeEssayGradingModal = closeEssayGradingModal;
window.handleEssayRubrikInput = handleEssayRubrikInput;
window.toggleEssayManualOverride = toggleEssayManualOverride;
window.saveSingleEssayGrade = saveSingleEssayGrade;
window.submitEssayGrades = submitEssayGrades;

// =========================================================================
// GELOMBANG 4: PANEL ANALISIS KETERCAPAIAN CPMK (CLIENT AGGREGATION AMAN)
// =========================================================================
function computeClientCpmkBreakdown(classFilter = '') {
  const questions = Array.isArray(APP_STATE.adminData?.questions) ? APP_STATE.adminData.questions : [];
  const allResults = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results : [];
  const kkmValue = getSafeKkmValue(APP_STATE.adminData?.config);
  const targetResults = classFilter
    ? allResults.filter(r => String(r.kelas || '') === classFilter)
    : allResults;

  const map = new Map();
  const ensureBucket = (kode, indikator = '') => {
    const key = String(kode || '').trim().toUpperCase();
    if (!key) return null;
    if (!map.has(key)) {
      map.set(key, {
        kodeCpmk: key,
        indikator: String(indikator || '').trim(),
        jumlahSoalPg: 0,
        jumlahSoalEsai: 0,
        bobotTotal: 0,
        finalScores: [],
        pendingCount: 0,
        tuntasCount: 0
      });
    } else if (!map.get(key).indikator && indikator) {
      map.get(key).indikator = String(indikator).trim();
    }
    return map.get(key);
  };

  questions.forEach(q => {
    const bucket = ensureBucket(q.kodeCpmk, q.indikatorCpmk);
    if (!bucket) return;
    if (isEssayQuestionType(q.jenisSoal)) bucket.jumlahSoalEsai += 1;
    else bucket.jumlahSoalPg += 1;
    bucket.bobotTotal += Number(q.bobot) || 0;
  });

  targetResults.forEach(r => {
    const rekap = r.rekapCpmk && typeof r.rekapCpmk === 'object' && !Array.isArray(r.rekapCpmk)
      ? r.rekapCpmk
      : null;

    if (rekap && Object.keys(rekap).length > 0) {
      Object.values(rekap).forEach(entry => {
        if (!entry || typeof entry !== 'object') return;
        const bucket = ensureBucket(entry.kodeCpmk, entry.indikator);
        if (!bucket) return;
        const isPending = entry.status === 'MENUNGGU_KOREKSI' || (Number(entry.jumlahEsaiPending) || 0) > 0 || entry.persentase === null || entry.persentase === undefined;
        if (isPending) {
          bucket.pendingCount += 1;
        } else {
          const pct = Number(entry.persentase);
          if (Number.isFinite(pct)) {
            bucket.finalScores.push(pct);
            if (pct >= kkmValue) bucket.tuntasCount += 1;
          }
        }
      });
      return;
    }

    // Fallback data lama tanpa kolom rekap_cpmk
    const detMap = normalizeDetailJawabanMap(r);
    const local = {};
    questions.forEach(q => {
      const kode = String(q.kodeCpmk || '').trim().toUpperCase();
      if (!kode) return;
      const qKey = String(q.idSoal ?? '').trim();
      if (!Object.prototype.hasOwnProperty.call(detMap, qKey)) return;
      const det = detMap[qKey] && typeof detMap[qKey] === 'object' ? detMap[qKey] : {};
      if (!local[kode]) local[kode] = { earned: 0, max: 0, pending: false, indikator: q.indikatorCpmk || '' };
      const bobot = Number(q.bobot) || 0;
      local[kode].max += bobot;
      if (isEssayQuestionType(q.jenisSoal)) {
        if (getQuestionEssayStatus(q, det) === 'graded' && Number.isFinite(Number(det.skor))) {
          local[kode].earned += Math.max(0, Math.min(bobot > 0 ? bobot : Number(det.skor), Number(det.skor)));
        } else {
          local[kode].pending = true;
        }
      } else {
        local[kode].earned += Math.max(0, Number(det.skor) || (det.benar ? bobot : 0));
      }
    });

    Object.entries(local).forEach(([kode, stat]) => {
      const bucket = ensureBucket(kode, stat.indikator);
      if (!bucket) return;
      if (stat.pending) {
        bucket.pendingCount += 1;
      } else if (stat.max > 0) {
        const pct = Math.round((stat.earned / stat.max) * 10000) / 100;
        bucket.finalScores.push(pct);
        if (pct >= kkmValue) bucket.tuntasCount += 1;
      }
    });
  });

  const rows = Array.from(map.values())
    .sort((a, b) => a.kodeCpmk.localeCompare(b.kodeCpmk, 'id', { numeric: true, sensitivity: 'base' }))
    .map(b => {
      const nFinal = b.finalScores.length;
      const meanPct = nFinal > 0 ? Math.round((b.finalScores.reduce((s, v) => s + v, 0) / nFinal) * 100) / 100 : null;
      const { min, max } = nFinal > 0 ? getNumericMinMax(b.finalScores) : { min: null, max: null };
      const tuntasPct = nFinal > 0 ? Math.round((b.tuntasCount / nFinal) * 1000) / 10 : null;
      return {
        ...b,
        bobotTotal: Math.round(b.bobotTotal * 100) / 100,
        respondenFinal: nFinal,
        meanPct,
        minPct: min !== null ? Math.round(min * 100) / 100 : null,
        maxPct: max !== null ? Math.round(max * 100) / 100 : null,
        tuntasPct
      };
    });

  return { rows, totalParticipants: targetResults.length, kkmValue };
}

export function renderCpmkAnalysisPanel() {
  ensureItemAnalysisEnhancementsUi();
  const bodyEl = document.getElementById('analysis-cpmk-body');
  const classSelect = document.getElementById('filter-cpmk-class');
  const summaryBadgeEl = document.getElementById('analysis-cpmk-summary-badge');
  if (!bodyEl) return;

  const allResults = Array.isArray(APP_STATE.adminData?.results) ? APP_STATE.adminData.results : [];
  let activeClass = '';
  if (classSelect) {
    const prevVal = classSelect.value;
    const classes = Array.from(new Set(allResults.map(r => r.kelas).filter(Boolean))).sort();
    classSelect.innerHTML = '<option value="">Semua Kelas</option>' +
      classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (classes.includes(prevVal)) {
      classSelect.value = prevVal;
      activeClass = prevVal;
    }
  }

  const { rows, totalParticipants, kkmValue } = computeClientCpmkBreakdown(activeClass);
  if (summaryBadgeEl) {
    const withMean = rows.filter(r => r.meanPct !== null);
    const avgAll = withMean.length > 0
      ? (withMean.reduce((s, r) => s + r.meanPct, 0) / withMean.length).toFixed(1)
      : null;
    summaryBadgeEl.textContent = rows.length > 0
      ? `${rows.length} CPMK • ${totalParticipants} Peserta${avgAll !== null ? ` • Rata-rata: ${avgAll}%` : ''}`
      : 'Belum Dipetakan';
  }

  if (rows.length === 0) {
    bodyEl.innerHTML = `<div class="p-4 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[13px] text-[#615d59]">Belum ada butir soal yang memiliki <strong>Kode CPMK</strong>. Tambahkan pemetaan CPMK melalui form Bank Soal atau impor Excel untuk melihat ketercapaian CPL/CPMK per kelas.</div>`;
    return;
  }

  bodyEl.innerHTML = `
    <div class="overflow-x-auto">
      <table class="w-full text-left border-collapse text-[13px]">
        <thead>
          <tr class="border-b border-[#e6e6e6] text-[11.5px] uppercase tracking-wide text-[#615d59]">
            <th class="py-2.5 px-3">Kode CPMK &amp; Indikator</th>
            <th class="py-2.5 px-3 text-center">Butir Soal</th>
            <th class="py-2.5 px-3 min-w-[200px]">Rata-rata Capaian</th>
            <th class="py-2.5 px-3 text-center">Tuntas (&ge;${escapeHtml(kkmValue)}%)</th>
            <th class="py-2.5 px-3 text-center">Min / Maks</th>
            <th class="py-2.5 px-3 text-center">Status Data</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-[#e6e6e6]">
          ${rows.map(r => {
            const hasMean = r.meanPct !== null;
            const barWidth = hasMean ? Math.min(100, Math.max(0, r.meanPct)) : 0;
            const barColor = !hasMean
              ? 'bg-[#a39e98]'
              : r.meanPct >= kkmValue
                ? 'bg-[#1aae39]'
                : r.meanPct >= kkmValue * 0.75
                  ? 'bg-[#dd5b00]'
                  : 'bg-[#ff64c8]';
            const statusText = r.respondenFinal === 0 && r.pendingCount === 0
              ? '<span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] text-[11px]">Menunggu Peserta</span>'
              : r.pendingCount > 0
                ? `<span class="notion-pill px-2 py-0.5 bg-[#fef3c7] text-[#92400e] border border-[#f59e0b]/40 text-[11px]">${r.pendingCount} Menunggu Esai</span>`
                : '<span class="notion-pill px-2 py-0.5 bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30 text-[11px]">Final</span>';

            return `
              <tr class="hover:bg-[#f6f5f4]/60 align-top">
                <td class="py-3 px-3">
                  <div class="font-mono font-semibold text-[#0075de]">${escapeHtml(r.kodeCpmk)}</div>
                  ${r.indikator ? `<div class="text-[12px] text-[#615d59] mt-0.5 leading-snug max-w-sm">${escapeHtml(r.indikator)}</div>` : ''}
                </td>
                <td class="py-3 px-3 text-center whitespace-nowrap">
                  <span class="font-semibold text-[#000000]">${r.jumlahSoalPg + r.jumlahSoalEsai}</span>
                  <div class="text-[11px] text-[#615d59]">${r.jumlahSoalPg} PG &bull; ${r.jumlahSoalEsai} Esai</div>
                </td>
                <td class="py-3 px-3">
                  <div class="flex items-center justify-between text-[12.5px] mb-1">
                    <strong class="text-[#000000]">${hasMean ? `${r.meanPct.toFixed(1)}%` : 'Belum Ada Nilai'}</strong>
                    <span class="text-[11px] text-[#615d59]">n = ${r.respondenFinal} final</span>
                  </div>
                  <div class="w-full h-2 bg-[#f6f5f4] border border-[#e6e6e6] rounded-full overflow-hidden">
                    <div class="h-full ${barColor} rounded-full transition-all duration-300" style="width:${barWidth}%;"></div>
                  </div>
                </td>
                <td class="py-3 px-3 text-center whitespace-nowrap">
                  ${r.tuntasPct !== null ? `<strong class="text-[#000000]">${r.tuntasCount}/${r.respondenFinal}</strong><div class="text-[11px] text-[#615d59]">${r.tuntasPct.toFixed(1)}%</div>` : '-'}
                </td>
                <td class="py-3 px-3 text-center font-mono text-[12px] whitespace-nowrap">
                  ${r.minPct !== null ? `${r.minPct.toFixed(1)}% / ${r.maxPct.toFixed(1)}%` : '-'}
                </td>
                <td class="py-3 px-3 text-center whitespace-nowrap">${statusText}</td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function exportCpmkToCsv() {
  const activeClass = document.getElementById('filter-cpmk-class')?.value || '';
  const { rows, kkmValue } = computeClientCpmkBreakdown(activeClass);
  if (rows.length === 0) {
    showToast('Belum ada data pemetaan CPMK untuk diekspor.', 'warning');
    return;
  }
  const kodeUjian = APP_STATE.adminData?.config?.kodeUjian || 'CBT';
  const safeCode = String(kodeUjian).replace(/[^a-zA-Z0-9_-]/g, '_');
  const headers = ['Kode_CPMK', 'Indikator', 'Jml_Soal_PG', 'Jml_Soal_Esai', 'Bobot_Total', 'Responden_Final', 'Menunggu_Esai', 'Rata_Rata_Persen', `Tuntas_KKM_${kkmValue}`, 'Tuntas_Persen', 'Min_Persen', 'Maks_Persen'];
  const lines = [headers.join(',')];
  rows.forEach(r => {
    const vals = [
      r.kodeCpmk, r.indikator, r.jumlahSoalPg, r.jumlahSoalEsai, r.bobotTotal,
      r.respondenFinal, r.pendingCount, r.meanPct ?? '', r.tuntasCount,
      r.tuntasPct ?? '', r.minPct ?? '', r.maxPct ?? ''
    ];
    lines.push(vals.map(v => `"${String(sanitizeSpreadsheetCell(v)).replace(/"/g, '""')}"`).join(','));
  });
  const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Analisis_CPMK_${safeCode}_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

window.renderCpmkAnalysisPanel = renderCpmkAnalysisPanel;
window.exportCpmkToCsv = exportCpmkToCsv;

// -------------------------------------------------------------------------
// D. CETAK BERITA ACARA PELAKSANAAN UJIAN & LAMPIRAN NILAI (FORMAT A4)
// -------------------------------------------------------------------------
function ensureExamReportPrintUi() {
  const csvBtn = document.querySelector('#admin-panel-results button[onclick="exportResultsToCsv()"]');
  if (!csvBtn?.parentNode || document.getElementById('btn-print-exam-report')) return;

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.id = 'btn-print-exam-report';
  printBtn.setAttribute('onclick', 'openExamReportPrintModal()');
  printBtn.className = 'notion-btn-utility flex items-center gap-1.5 text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1]';
  printBtn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 shrink-0" aria-hidden="true">
      <polyline points="6 9 6 2 18 2 18 9"/>
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
      <rect width="12" height="8" x="6" y="14"/>
    </svg>
    <span>Cetak Berita Acara</span>
  `;

  csvBtn.parentNode.insertBefore(printBtn, csvBtn);

  if (!document.getElementById('modal-print-exam-report')) {
    const modalWrap = document.createElement('div');
    modalWrap.innerHTML = `
      <div id="modal-print-exam-report" onclick="if(event.target === this) closeExamReportPrintModal()"
        class="hidden fixed inset-0 bg-black/40 backdrop-blur-sm z-[65] flex items-center justify-center p-4">
        <div class="notion-modal max-w-xl w-full p-6 space-y-5 bg-white">
          <div class="flex items-center justify-between border-b border-[#e6e6e6] pb-3.5">
            <h3 class="notion-title text-[#000000] flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span>
              <span>Cetak Berita Acara Pelaksanaan Ujian (A4)</span>
            </h3>
            <button type="button" onclick="closeExamReportPrintModal()"
              class="notion-btn-utility px-2.5 py-1 text-[13px]">Tutup</button>
          </div>

          <form onsubmit="executePrintExamReport(event)" class="space-y-3.5">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="ba-hari-tanggal" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Hari &amp; Tanggal Ujian *
                </label>
                <input type="text" id="ba-hari-tanggal" required
                  class="notion-input w-full px-3 py-2" />
              </div>
              <div>
                <label for="ba-waktu" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Waktu Pelaksanaan *
                </label>
                <input type="text" id="ba-waktu" required
                  placeholder="Contoh: 08.00 – 09.30 WIB"
                  class="notion-input w-full px-3 py-2" />
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="ba-ruang" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Ruang / Media Pelaksanaan
                </label>
                <input type="text" id="ba-ruang" value="Ruang CBT / Daring Terawas"
                  class="notion-input w-full px-3 py-2" />
              </div>
              <div>
                <label for="ba-terdaftar" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Jumlah Peserta Terdaftar *
                </label>
                <input type="number" id="ba-terdaftar" min="0" required
                  class="notion-input w-full px-3 py-2" />
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="ba-pengawas" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Nama Pengawas Ujian
                </label>
                <input type="text" id="ba-pengawas" placeholder="Nama lengkap & gelar"
                  class="notion-input w-full px-3 py-2" />
              </div>
              <div>
                <label for="ba-nip-pengawas" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  NIP / NIDN Pengawas
                </label>
                <input type="text" id="ba-nip-pengawas" placeholder="Opsional"
                  class="notion-input w-full px-3 py-2" />
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="ba-koordinator" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Dosen Pengampu / Koordinator MK
                </label>
                <input type="text" id="ba-koordinator" placeholder="Nama lengkap & gelar"
                  class="notion-input w-full px-3 py-2" />
              </div>
              <div>
                <label for="ba-nip-koordinator" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  NIP / NIDN Dosen Pengampu
                </label>
                <input type="text" id="ba-nip-koordinator" placeholder="Opsional"
                  class="notion-input w-full px-3 py-2" />
              </div>
            </div>

            <div>
              <label for="ba-catatan" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                Catatan Kejadian Selama Ujian
              </label>
              <textarea id="ba-catatan" rows="2"
                class="notion-input w-full px-3 py-2"></textarea>
            </div>

            <div class="flex items-center justify-end gap-2.5 pt-2">
              <button type="button" onclick="closeExamReportPrintModal()" class="notion-btn-secondary">
                Batal
              </button>
              <button type="submit" class="notion-btn-primary">
                Buka Berita Acara (A4)
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.appendChild(modalWrap.firstElementChild);
  }
}

export function openExamReportPrintModal() {
  ensureExamReportPrintUi();

  const cfg = APP_STATE.adminData?.config || {};
  const results = getFilteredSortedResults();
  const students = APP_STATE.adminData?.students || [];
  const kelasFilter = document.getElementById('filter-result-class')?.value || '';

  const now = new Date();
  const dateFormatted = now.toLocaleDateString('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric'
  });

  const normKelas = kelasFilter.trim().toLowerCase();
  const registeredCount = normKelas
    ? students.filter(s => String(s.kelas || '').trim().toLowerCase() === normKelas).length
    : students.length;

  const activeSearchVal = (document.getElementById('filter-result-search')?.value || '').trim();
  if (activeSearchVal) {
    showToast(`Perhatian: filter pencarian "${activeSearchVal}" sedang aktif. Jumlah peserta Hadir pada Berita Acara hanya menghitung hasil yang tampil.`, 'warning');
  }
  const violators = results.filter(r => (Number(r.pelanggaranTab) || 0) > 0);
  const defaultNote = violators.length > 0
    ? `Ujian berlangsung tertib. Tercatat ${violators.length} peserta mengalami peringatan perpindahan tab/jendela oleh sistem (rincian terlampir).`
    : 'Ujian berlangsung dengan tertib, lancar, dan tidak terdapat kendala teknis maupun pelanggaran tata tertib.';

  document.getElementById('ba-hari-tanggal').value = dateFormatted;
  const durasiMenit = Number(cfg.durasiMenit ?? cfg.durasi) || 60;
  document.getElementById('ba-waktu').value = `Sesuai Jadwal (${durasiMenit} Menit)`;
  document.getElementById('ba-terdaftar').value = Math.max(registeredCount, results.length);
  document.getElementById('ba-catatan').value = defaultNote;

  document.getElementById('modal-print-exam-report').classList.remove('hidden');
}

export function closeExamReportPrintModal() {
  const modal = document.getElementById('modal-print-exam-report');
  if (modal) modal.classList.add('hidden');
}

export function executePrintExamReport(e) {
  if (e) e.preventDefault();

  const cfg = APP_STATE.adminData?.config || {};
  const questions = APP_STATE.adminData?.questions || [];
  const rows = getFilteredSortedResults();
  const nimLookup = buildStudentNimLookup();
  const hasNim = shouldShowNimColumn(rows, nimLookup);
  const kelasFilter = document.getElementById('filter-result-class')?.value || '';

  const hariTanggal = document.getElementById('ba-hari-tanggal').value.trim();
  const waktu = document.getElementById('ba-waktu').value.trim();
  const ruang = document.getElementById('ba-ruang').value.trim() || '-';
  const terdaftar = Math.max(0, Number(document.getElementById('ba-terdaftar').value) || 0);
  const pengawas = document.getElementById('ba-pengawas').value.trim() || '........................................';
  const nipPengawas = document.getElementById('ba-nip-pengawas').value.trim();
  const koordinator = document.getElementById('ba-koordinator').value.trim() || '........................................';
  const nipKoordinator = document.getElementById('ba-nip-koordinator').value.trim();
  const catatan = document.getElementById('ba-catatan').value.trim() || '-';

  const durasiMenit = Number(cfg.durasiMenit ?? cfg.durasi) || 60;
  const waktuLabel = /menit/i.test(waktu) ? waktu : `${waktu} (${durasiMenit} Menit)`;

  const hadir = rows.length;
  const tidakHadir = Math.max(0, terdaftar - hadir);
  const scores = rows.map(r => Number(r.nilaiAkhir) || 0);
  const avgScore = hadir > 0 ? (scores.reduce((a, b) => a + b, 0) / hadir).toFixed(2) : '0.00';
  const { min: minScore, max: maxScore } = getNumericMinMax(scores);
  const totalTabViolations = rows.reduce((a, r) => a + (Number(r.pelanggaranTab) || 0), 0);
  const kkmValue = getSafeKkmValue(cfg);
  const pendingCount = hadir > 0 ? rows.filter(r => getResultGraduationMeta(r, kkmValue).isPending).length : 0;
  const finalHadir = hadir - pendingCount;
  const passedCount = hadir > 0 ? rows.filter(r => getResultGraduationMeta(r, kkmValue).status === 'LULUS').length : 0;
  const passPct = finalHadir > 0 ? ((passedCount / finalHadir) * 100).toFixed(1) : '0.0';

  const participantRowsHtml = rows.length > 0
    ? rows.map((r, idx) => {
      const nimVal = resolveStudentNim(r, nimLookup);
      const nilaiAkhir = Number(r.nilaiAkhir) || 0;
      const totalBenar = Number(r.totalBenar) || 0;
      const totalSalah = Number(r.totalSalah) || 0;
      const violCount = Number(r.pelanggaranTab) || 0;
      return `
      <tr>
        <td class="c">${idx + 1}</td>
        <td>${escapeHtml(r.namaMahasiswa || '-')}</td>
        ${hasNim ? `<td class="c mono">${escapeHtml(nimVal || '-')}</td>` : ''}
        <td class="c">${escapeHtml(r.kelas || '-')}</td>
        <td class="c">${escapeHtml(r.timestamp || '-')}</td>
        <td class="c"><strong>${escapeHtml(nilaiAkhir)}</strong></td>
        <td class="c">${escapeHtml(totalBenar)} / ${escapeHtml(totalSalah)}</td>
        <td class="c">${escapeHtml(getResultGraduationMeta(r, kkmValue).label)} &bull; ${violCount > 0 ? `${escapeHtml(violCount)}x Tab` : 'Tertib'}</td>
      </tr>
    `;
    }).join('')
    : `<tr><td colspan="${hasNim ? 8 : 7}" class="c">Belum ada data peserta yang mengumpulkan ujian.</td></tr>`;

  const printWin = window.open('', '_blank', 'width=960,height=760');
  if (!printWin) {
    showToast('Pop-up diblokir browser. Izinkan pop-up untuk membuka Berita Acara.', 'warning');
    return;
  }

  try { printWin.opener = null; } catch (_) {}
  printWin.document.open();
  printWin.document.write(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Berita Acara Ujian - ${escapeHtml(cfg.kodeUjian || 'CBT')}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 15mm 18mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    body {
      margin: 0;
      padding: 0;
      font-family: "Times New Roman", Times, serif;
      font-size: 11.5pt;
      line-height: 1.45;
      color: #000000;
      background: #f3f4f6;
    }
    .toolbar {
      position: sticky;
      top: 0;
      z-index: 20;
      background: #1e293b;
      color: #ffffff;
      padding: 10px 18px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-family: Arial, sans-serif;
      font-size: 13px;
    }
    .toolbar button {
      background: #0075de;
      color: #ffffff;
      border: none;
      border-radius: 6px;
      padding: 8px 16px;
      font-weight: 600;
      cursor: pointer;
    }
    .page-sheet {
      max-width: 210mm;
      margin: 14px auto;
      background: #ffffff;
      padding: 14mm 16mm;
      box-shadow: 0 2px 10px rgba(0,0,0,0.08);
    }
    .kop {
      text-align: center;
      border-bottom: 3px double #000000;
      padding-bottom: 3mm;
      margin-bottom: 5mm;
    }
    .kop h1 {
      margin: 0;
      font-size: 14pt;
      text-transform: uppercase;
      letter-spacing: 0.4px;
    }
    .kop p {
      margin: 1mm 0 0;
      font-size: 10.5pt;
    }
    .doc-title {
      text-align: center;
      margin: 4mm 0 5mm;
    }
    .doc-title h2 {
      margin: 0;
      font-size: 12.5pt;
      text-decoration: underline;
      text-transform: uppercase;
    }
    .doc-title span {
      font-size: 10.5pt;
    }
    .meta-table {
      width: 100%;
      border-collapse: collapse;
      margin: 3mm 0 4mm;
    }
    .meta-table td {
      padding: 1mm 1.5mm;
      vertical-align: top;
    }
    .meta-table td.lbl {
      width: 48mm;
    }
    .meta-table td.sep {
      width: 4mm;
    }
    .grid-stats {
      width: 100%;
      border-collapse: collapse;
      margin: 3mm 0 4mm;
      font-size: 10.5pt;
    }
    .grid-stats th, .grid-stats td {
      border: 1px solid #000000;
      padding: 2mm 3mm;
      text-align: center;
    }
    .grid-stats th {
      background: #f1f5f9;
    }
    .note-box {
      border: 1px solid #000000;
      padding: 2.5mm 3.5mm;
      min-height: 18mm;
      margin: 2mm 0 5mm;
      white-space: pre-line;
      word-break: break-word;
    }
    .sign-grid {
      width: 100%;
      border-collapse: collapse;
      margin-top: 6mm;
      page-break-inside: avoid;
    }
    .sign-grid td {
      width: 50%;
      text-align: center;
      vertical-align: top;
      padding: 0 4mm;
    }
    .sign-space {
      height: 18mm;
    }
    .appendix-break {
      page-break-before: always;
      break-before: page;
      margin-top: 8mm;
    }
    .data-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.5pt;
      margin-top: 3mm;
    }
    .data-table th, .data-table td {
      border: 1px solid #000000;
      padding: 1.6mm 2mm;
    }
    .data-table th {
      background: #f1f5f9;
      text-align: center;
    }
    .c { text-align: center; }
    .mono { font-family: "Courier New", Courier, monospace; }
    @media print {
      body { background: #ffffff; }
      .toolbar { display: none !important; }
      .page-sheet {
        max-width: none;
        margin: 0;
        padding: 0;
        box-shadow: none;
      }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <span>Pratinjau Berita Acara Ujian &amp; Lampiran Nilai (A4)</span>
    <button type="button" onclick="window.print()">Cetak / Simpan PDF (A4)</button>
  </div>

  <div class="page-sheet">
    <div class="kop">
      <h1>${escapeHtml(cfg.namaUniversitas || cfg.namaUniv || 'INSTITUSI PENDIDIKAN TINGGI')}</h1>
      <p>PANITIA PENYELENGGARA UJIAN BERBASIS KOMPUTER (CBT)</p>
    </div>

    <div class="doc-title">
      <h2>BERITA ACARA PELAKSANAAN UJIAN</h2>
      <span>${escapeHtml(cfg.jenisUjian || 'Evaluasi Pembelajaran')}</span>
    </div>

    <p>
      Pada hari ini, <strong>${escapeHtml(hariTanggal)}</strong>, telah diselenggarakan Ujian Berbasis Komputer (CBT) dengan rincian pelaksanaan sebagai berikut:
    </p>

    <table class="meta-table">
      <tr>
        <td class="lbl">Mata Kuliah / Pelajaran</td>
        <td class="sep">:</td>
        <td><strong>[${escapeHtml(cfg.kodeUjian || '-')}] ${escapeHtml(cfg.namaMapel || '-')}</strong></td>
      </tr>
      <tr>
        <td class="lbl">Kelas / Kelompok Peserta</td>
        <td class="sep">:</td>
        <td>${escapeHtml(kelasFilter || cfg.namaKelas || 'Semua Kelas')}</td>
      </tr>
      <tr>
        <td class="lbl">Waktu &amp; Durasi Ujian</td>
        <td class="sep">:</td>
        <td>${escapeHtml(waktuLabel)}</td>
      </tr>
      <tr>
        <td class="lbl">Ruang / Media Ujian</td>
        <td class="sep">:</td>
        <td>${escapeHtml(ruang)}</td>
      </tr>
      <tr>
        <td class="lbl">Jumlah Butir Soal</td>
        <td class="sep">:</td>
        <td>${questions.length} Butir Soal</td>
      </tr>
    </table>

    <p><strong>Rekapitulasi Kehadiran &amp; Capaian Hasil Peserta:</strong></p>
    <table class="grid-stats">
      <thead>
        <tr>
          <th>Peserta Terdaftar</th>
          <th>Peserta Hadir / Selesai</th>
          <th>Tidak Hadir</th>
          <th>Nilai Tertinggi</th>
          <th>Nilai Terendah</th>
          <th>Rata-Rata Nilai</th>
          <th>Lulus (KKM ${kkmValue})</th>
          <th>Peringatan Tab</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>${terdaftar}</strong></td>
          <td><strong>${hadir}</strong></td>
          <td>${tidakHadir}</td>
          <td>${maxScore}</td>
          <td>${minScore}</td>
          <td><strong>${avgScore}</strong></td>
          <td><strong>${passedCount} (${passPct}%)</strong></td>
          <td>${totalTabViolations}x</td>
        </tr>
      </tbody>
    </table>

    <p><strong>Catatan Kejadian Khusus Selama Ujian Berlangsung:</strong></p>
    <div class="note-box">${escapeHtml(catatan)}</div>

    <p>
      Demikian berita acara ini dibuat dengan sesungguhnya untuk dipergunakan sebagaimana mestinya.
    </p>

    <table class="sign-grid">
      <tr>
        <td>
          <div>Mengetahui,</div>
          <div>Dosen Pengampu / Koordinator Mata Kuliah</div>
          <div class="sign-space"></div>
          <div><strong><u>${escapeHtml(koordinator)}</u></strong></div>
          <div>${nipKoordinator ? 'NIP/NIDN. ' + escapeHtml(nipKoordinator) : '&nbsp;'}</div>
        </td>
        <td>
          <div>${escapeHtml(hariTanggal)}</div>
          <div>Pengawas Ujian CBT</div>
          <div class="sign-space"></div>
          <div><strong><u>${escapeHtml(pengawas)}</u></strong></div>
          <div>${nipPengawas ? 'NIP/NIDN. ' + escapeHtml(nipPengawas) : '&nbsp;'}</div>
        </td>
      </tr>
    </table>

    <div class="appendix-break">
      <div class="kop">
        <h1>LAMPIRAN BERITA ACARA UJIAN CBT</h1>
        <p>[${escapeHtml(cfg.kodeUjian || '-')}] ${escapeHtml(cfg.namaMapel || '-')} &bull; ${escapeHtml(hariTanggal)}</p>
      </div>

      <table class="data-table">
        <thead>
          <tr>
            <th style="width: 8mm;">No</th>
            <th>Nama Mahasiswa</th>
            ${hasNim ? '<th style="width: 24mm;">NIM</th>' : ''}
            <th style="width: 16mm;">Kelas</th>
            <th style="width: 26mm;">Waktu Kumpul</th>
            <th style="width: 12mm;">Nilai</th>
            <th style="width: 18mm;">Benar/Salah</th>
            <th style="width: 20mm;">Keterangan</th>
          </tr>
        </thead>
        <tbody>
          ${participantRowsHtml}
        </tbody>
      </table>
    </div>
  </div>
</body>
</html>`);
  printWin.document.close();
  closeExamReportPrintModal();
}

window.openExamReportPrintModal = openExamReportPrintModal;
window.closeExamReportPrintModal = closeExamReportPrintModal;
window.executePrintExamReport = executePrintExamReport;

// =========================================================================
// E. DROPDOWN IKON HAPUS TERPILIH & HAPUS SEMUA (REKAP HASIL UJIAN)
// =========================================================================
function ensureResultsBatchDeleteDropdownUi() {
  if (typeof window.toggleBatchDeleteDropdown !== 'function') {
    window.toggleBatchDeleteDropdown = function(scopeKey) {
      const targetMenu = document.getElementById(`menu-batch-delete-dd-${scopeKey}`);
      const willOpen = targetMenu ? targetMenu.classList.contains('hidden') : false;
      if (willOpen && typeof window.closeAdminExamMoreMenu === 'function') window.closeAdminExamMoreMenu();
      document.querySelectorAll('[id^="menu-batch-delete-dd-"]').forEach(el => el.classList.add('hidden'));
      if (targetMenu && willOpen) targetMenu.classList.remove('hidden');
    };
  }
  if (typeof window.closeAllBatchDeleteDropdowns !== 'function') {
    window.closeAllBatchDeleteDropdowns = function() {
      document.querySelectorAll('[id^="menu-batch-delete-dd-"]').forEach(el => el.classList.add('hidden'));
    };
  }
  if (!window.__batchDeleteDdBound) {
    window.__batchDeleteDdBound = true;
    document.addEventListener('click', () => {
      document.querySelectorAll('[id^="menu-batch-delete-dd-"]').forEach(el => el.classList.add('hidden'));
    });
  }

  const scopeKey = 'results';
  if (document.getElementById(`batch-delete-dd-${scopeKey}`)) return;

  const panel = document.getElementById('admin-panel-results');
  const batchBtns = Array.from((panel || document).querySelectorAll('[onclick*="handleBatchDeleteResults"]'));
  if (batchBtns.length === 0) return;

  const firstBtn = batchBtns[0];
  if (!firstBtn?.parentNode) return;
  const wrapper = document.createElement('div');
  wrapper.id = `batch-delete-dd-${scopeKey}`;
  wrapper.className = 'relative inline-block text-left';
  wrapper.innerHTML = `
    <button type="button" id="btn-batch-delete-dd-${scopeKey}"
      onclick="event.stopPropagation(); toggleBatchDeleteDropdown('${scopeKey}')"
      title="Opsi Hapus"
      aria-label="Opsi Hapus"
      class="notion-btn-utility inline-flex items-center justify-center p-2 text-[#793400] border-[#dd5b00]/30 hover:bg-[#dd5b00]/10">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 text-[#dd5b00] shrink-0" aria-hidden="true">
        <path d="M10 11v6"/><path d="M14 11v6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
      </svg>
    </button>
    <div id="menu-batch-delete-dd-${scopeKey}"
      onclick="event.stopPropagation()"
      class="hidden absolute right-0 mt-1.5 w-44 rounded-[8px] bg-white border border-[#e6e6e6] shadow-lg py-1 z-40">
      <button type="button"
        onclick="closeAllBatchDeleteDropdowns(); handleBatchDeleteResults(false)"
        class="w-full px-3.5 py-2 text-left text-[13px] font-medium text-[#31302e] hover:bg-[#f6f5f4] flex items-center gap-2">
        <span class="w-1.5 h-1.5 rounded-full bg-[#dd5b00]"></span>
        <span>Hapus Terpilih</span>
      </button>
      <button type="button"
        onclick="closeAllBatchDeleteDropdowns(); handleBatchDeleteResults(true)"
        class="w-full px-3.5 py-2 text-left text-[13px] font-medium text-[#793400] hover:bg-[#dd5b00]/10 flex items-center gap-2 border-t border-[#e6e6e6]">
        <span class="w-1.5 h-1.5 rounded-full bg-[#793400]"></span>
        <span>Hapus Semua</span>
      </button>
    </div>
  `;

  firstBtn.parentNode.insertBefore(wrapper, firstBtn);
  batchBtns.forEach(btn => {
    btn.style.display = 'none';
  });
}

window.openStudentResultDetailModal = openStudentResultDetailModal;
window.closeStudentResultDetailModal = closeStudentResultDetailModal;
window.exportResultsToCsv = exportResultsToCsv;
window.handleBatchDeleteResults = handleBatchDeleteResults;

