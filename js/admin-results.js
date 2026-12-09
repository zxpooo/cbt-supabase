import { APP_STATE, UI_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import { loadAdminDashboard, confirmDestructiveAction } from './admin-core.js';

// =========================================================================
// B. REKAP HASIL UJIAN & INSPEKSI JAWABAN PER BUTIR
// =========================================================================
export function populateResultsClassFilter() {
  const select = document.getElementById('filter-result-class');
  const currentVal = select.value;
  const classes = Array.from(new Set(APP_STATE.adminData.results.map(r => r.kelas).filter(Boolean))).sort();
  select.innerHTML = '<option value="">Semua Kelas</option>' +
    classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (classes.includes(currentVal)) {
    select.value = currentVal;
  }
}

export function getFilteredSortedResults() {
  const search = document.getElementById('filter-result-search').value.trim().toLowerCase();
  const kelasFilter = document.getElementById('filter-result-class').value;
  const sortBy = document.getElementById('filter-result-sort').value;

  let rows = APP_STATE.adminData.results.filter(r => {
    const matchSearch = !search ||
      r.namaMahasiswa.toLowerCase().includes(search) ||
      r.kelas.toLowerCase().includes(search) ||
      (r.nim && r.nim.toLowerCase().includes(search));
    const matchKelas = !kelasFilter || r.kelas === kelasFilter;
    return matchSearch && matchKelas;
  });

  rows = rows.slice().sort((a, b) => {
    if (sortBy === 'score_desc') return b.nilaiAkhir - a.nilaiAkhir;
    if (sortBy === 'score_asc') return a.nilaiAkhir - b.nilaiAkhir;
    if (sortBy === 'name_asc') return a.namaMahasiswa.localeCompare(b.namaMahasiswa);
    if (sortBy === 'violation_desc') return b.pelanggaranTab - a.pelanggaranTab;
    return 0;
  });

  return rows;
}

export function renderResultsTable() {
  const allResults = APP_STATE.adminData.results;
  const filtered = getFilteredSortedResults();
  const hasNim = APP_STATE.adminData.hasNimColumn;

  document.getElementById('kpi-total-participants').textContent = allResults.length;
  if (allResults.length > 0) {
    const sumScore = allResults.reduce((acc, r) => acc + r.nilaiAkhir, 0);
    const maxScore = Math.max(...allResults.map(r => r.nilaiAkhir));
    const sumViol = allResults.reduce((acc, r) => acc + r.pelanggaranTab, 0);
    document.getElementById('kpi-avg-score').textContent = (sumScore / allResults.length).toFixed(2);
    document.getElementById('kpi-max-score').textContent = maxScore;
    document.getElementById('kpi-total-violations').textContent = sumViol;
  } else {
    document.getElementById('kpi-avg-score').textContent = '0';
    document.getElementById('kpi-max-score').textContent = '0';
    document.getElementById('kpi-total-violations').textContent = '0';
  }

  const headRow = document.getElementById('results-table-head-row');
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

  const tbody = document.getElementById('admin-results-tbody');
  const colSpan = hasNim ? 9 : 8;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="py-10 text-center text-[#615d59]">Belum ada data hasil ujian pada mata kuliah ini.</td></tr>`;
    return;
  }

  UI_STATE.currentFilteredResults = filtered;

  tbody.innerHTML = filtered.map((r, idx) => {
    const violBadge = r.pelanggaranTab > 0
      ? `<button type="button" onclick="event.stopPropagation(); openViolationLogModal(${idx})"
          title="Klik untuk melihat linimasa kronologi pelanggaran peserta"
          class="notion-pill px-2.5 py-1 bg-[#dd5b00]/[0.08] hover:bg-[#dd5b00]/[0.16] text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5 transition-colors cursor-pointer">
          <span class="w-1.5 h-1.5 rounded-full bg-[#dd5b00]"></span>
          <span>${r.pelanggaranTab}x</span>
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3 h-3 text-[#dd5b00] shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
        </button>`
      : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">0</span>`;
    return `
      <tr onclick="openStudentResultDetailModal(${idx})"
        title="Klik untuk melihat rincian jawaban per soal"
        class="hover:bg-[#0075de]/[0.04] cursor-pointer transition-colors group">
        <td class="py-3.5 px-4" onclick="event.stopPropagation()">
          <input type="checkbox" class="res-row-check w-4 h-4 rounded accent-[#0075de]"
            data-nama="${escapeHtml(r.namaMahasiswa)}"
            data-ts="${escapeHtml(r.timestampIso)}"
            data-sesi="${escapeHtml(r.idSesi)}" />
        </td>
        <td class="py-3.5 px-4 text-[13px] text-[#615d59] whitespace-nowrap">${escapeHtml(r.timestamp)}</td>
        <td class="py-3.5 px-4">
          <div class="font-semibold text-[#000000] group-hover:text-[#0075de] transition-colors flex items-center gap-1.5">
            <span>${escapeHtml(r.namaMahasiswa)}</span>
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#0075de] opacity-0 group-hover:opacity-100 transition-opacity shrink-0" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /> <circle cx="12" cy="12" r="3" /></svg>
          </div>
        </td>
        ${hasNim ? `<td class="py-3.5 px-4 text-[13px] font-mono text-[#615d59]">${escapeHtml(r.nim || '-')}</td>` : ''}
        <td class="py-3.5 px-4"><span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${escapeHtml(r.kelas)}</span></td>
        <td class="py-3.5 px-4 font-bold text-[#0075de] text-[15px]">${r.nilaiAkhir}</td>
        <td class="py-3.5 px-4 text-[13px]">
          <span class="text-[#000000] font-medium">${r.totalBenar} Benar</span>
          <span class="text-[#a39e98] mx-1">/</span>
          <span class="text-[#615d59]">${r.totalSalah} Salah</span>
        </td>
        <td class="py-3.5 px-4">${violBadge}</td>
        <td class="py-3.5 px-4 text-[13px] text-[#615d59]">${escapeHtml(r.statusPengumpulan)}</td>
      </tr>
    `;
  }).join('');
}

export function openStudentResultDetailModal(filteredIdx) {
  const record = UI_STATE.currentFilteredResults[filteredIdx];
  if (!record) return;

  UI_STATE.activeDetailResult = record;
  UI_STATE.activeDetailFilter = 'all';

  const cfg = APP_STATE.adminData.config || {};
  document.getElementById('detail-modal-student-name').textContent = record.namaMahasiswa || '-';
  document.getElementById('detail-modal-student-class').textContent = record.kelas || '-';

  const nimEl = document.getElementById('detail-modal-student-nim');
  if (record.nim) {
    nimEl.textContent = 'NIM: ' + record.nim;
    nimEl.classList.remove('hidden');
  } else {
    nimEl.classList.add('hidden');
  }

  document.getElementById('detail-modal-subtitle').textContent =
    `[${cfg.kodeUjian || record.kodeSesi || '-'}] ${cfg.namaMapel || 'Mata Kuliah'} • Dikumpulkan: ${record.timestamp} (${record.statusPengumpulan})`;

  document.getElementById('detail-modal-score').textContent = record.nilaiAkhir;
  document.getElementById('detail-modal-correct').textContent = record.totalBenar;
  document.getElementById('detail-modal-wrong').textContent = record.totalSalah;
  document.getElementById('detail-modal-violation').textContent = `${record.pelanggaranTab}x`;

  filterStudentResultDetailItems('all');
  document.getElementById('modal-result-detail').classList.remove('hidden');
}

export function closeStudentResultDetailModal() {
  document.getElementById('modal-result-detail').classList.add('hidden');
  UI_STATE.activeDetailResult = null;
}
export function openViolationLogModal(filteredIdx) {
  const record = typeof filteredIdx === 'number'
    ? UI_STATE.currentFilteredResults[filteredIdx]
    : UI_STATE.activeDetailResult;
  if (!record) return;

  const cfg = APP_STATE.adminData.config || {};
  const logs = Array.isArray(record.logPelanggaran) ? record.logPelanggaran : [];

  document.getElementById('vlog-modal-total-badge').textContent = `${record.pelanggaranTab}x Pelanggaran`;
  document.getElementById('vlog-modal-student-info').textContent =
    `${record.namaMahasiswa}${record.nim ? ` (NIM: ${record.nim})` : ''} • ${record.kelas} • [${cfg.kodeUjian || record.kodeSesi || '-'}] ${cfg.namaMapel || ''}`;

  const bodyEl = document.getElementById('vlog-modal-body');

  if (logs.length === 0) {
    bodyEl.innerHTML = record.pelanggaranTab > 0
      ? `<div class="p-4 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[14px] text-[#793400]">
          Tercatat <strong>${record.pelanggaranTab}x</strong> pelanggaran tab/jendela pada sesi ini, namun rincian stempel waktu tidak tersedia (data direkam sebelum fitur audit log diaktifkan).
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
            #${nomor}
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
  document.getElementById('modal-violation-log').classList.add('hidden');
}

window.openViolationLogModal = openViolationLogModal;
window.closeViolationLogModal = closeViolationLogModal;

export function filterStudentResultDetailItems(filterMode) {
  UI_STATE.activeDetailFilter = filterMode;

  document.querySelectorAll('.detail-filter-btn').forEach(btn => {
    const isSelected = btn.dataset.filter === filterMode;
    btn.className = isSelected
      ? 'detail-filter-btn min-h-[36px] px-3 py-1 rounded-full text-[13px] font-semibold bg-[#0075de] text-white transition-colors'
      : 'detail-filter-btn min-h-[36px] px-3 py-1 rounded-full text-[13px] font-medium bg-white text-[#31302e] border border-[#e6e6e6] hover:bg-[#f6f5f4] transition-colors';
  });

  renderStudentResultDetailBody();
}

export function renderStudentResultDetailBody() {
  const container = document.getElementById('detail-modal-body');
  const record = UI_STATE.activeDetailResult;
  if (!record) return;

  const questions = (APP_STATE.adminData.questions || []).slice().sort((a, b) => a.nomorSoal - b.nomorSoal);
  const detailMap = record.detailJawaban && typeof record.detailJawaban === 'object' ? record.detailJawaban : {};

  if (questions.length === 0) {
    container.innerHTML = `<div class="py-10 text-center text-[14px] text-[#615d59]">Bank soal pada mata kuliah ini kosong atau telah dihapus.</div>`;
    return;
  }

  const itemsWithStatus = questions.map(q => {
    const det = detailMap[q.idSoal] || {};
    const studentAns = det.jawaban && det.jawaban !== '-' ? String(det.jawaban) : '';
    const isCorrect = Boolean(det.benar);
    const earnedScore = typeof det.skor === 'number' ? det.skor : (isCorrect ? q.bobot : 0);
    return { q, studentAns, isCorrect, earnedScore };
  });

  const filteredItems = itemsWithStatus.filter(item => {
    if (UI_STATE.activeDetailFilter === 'correct') return item.isCorrect;
    if (UI_STATE.activeDetailFilter === 'wrong') return !item.isCorrect;
    return true;
  });

  document.getElementById('detail-modal-footer-note').textContent =
    `Menampilkan ${filteredItems.length} dari ${questions.length} butir soal.`;

  if (filteredItems.length === 0) {
    container.innerHTML = `<div class="py-10 text-center text-[14px] text-[#615d59]">Tidak ada butir soal untuk kategori filter ini.</div>`;
    return;
  }

  const hasAnyDetail = Object.keys(detailMap).length > 0;
  const legacyNotice = !hasAnyDetail
    ? `<div class="p-3.5 rounded-[8px] bg-[#f6f5f4] border border-[#e6e6e6] text-[13px] text-[#793400]">Catatan: Data riwayat ini tidak memiliki rincian jawaban tersimpan per nomor soal.</div>`
    : '';

  container.innerHTML = legacyNotice + filteredItems.map(({ q, studentAns, isCorrect, earnedScore }) => {
    const statusBadge = isCorrect
      ? `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> Benar</span>`
      : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5"><span class="w-2 h-2 rounded-full bg-[#ff64c8]"></span> Salah</span>`;

    const studentChoices = studentAns ? studentAns.split(',').map(s => s.trim()) : [];
    const keyChoices = q.kunciJawaban ? String(q.kunciJawaban).split(',').map(s => s.trim()) : [];

    const optionKeys = ['A', 'B', 'C', 'D', 'E'].filter(k => {
      if (k === 'E') return Boolean(q['pilihan' + k] && String(q['pilihan' + k]).trim());
      return true;
    });

    const optionsHtml = optionKeys.map(k => {
      const isPicked = studentChoices.includes(k);
      const isKey = keyChoices.includes(k);
      const optText = q['pilihan' + k] || '';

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
      <div class="border border-[#e6e6e6] rounded-[12px] p-4 sm:p-5 space-y-3 bg-white">
        <div class="flex flex-wrap items-center justify-between gap-2 border-b border-[#e6e6e6] pb-2.5">
          <div class="flex items-center gap-2">
            <span class="font-semibold text-[14px] text-[#000000]">Soal No. ${q.nomorSoal}</span>
            <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">${escapeHtml(q.jenisSoal)}</span>
          </div>
          <div class="flex items-center gap-2.5">
            <span class="text-[13px] text-[#615d59]">Skor: <strong class="text-[#000000]">${earnedScore}</strong> / ${q.bobot}</span>
            ${statusBadge}
          </div>
        </div>

        <p class="text-[14px] text-[#000000] leading-relaxed whitespace-pre-line">${escapeHtml(q.teksSoal)}</p>

        <div class="space-y-1.5">
          ${optionsHtml}
        </div>

        <div class="flex flex-wrap items-center justify-between gap-2 pt-1 text-[13px] bg-[#f6f5f4] px-3.5 py-2 rounded-[8px] border border-[#e6e6e6]">
          <span>Jawaban Peserta: <strong class="${isCorrect ? 'text-[#000000]' : 'text-[#793400]'}">${escapeHtml(studentAns || 'Tidak Dijawab')}</strong></span>
          <span>Kunci Jawaban: <strong class="text-[#0075de]">${escapeHtml(q.kunciJawaban || '-')}</strong></span>
        </div>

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
  const hasNim = APP_STATE.adminData.hasNimColumn;
  const kodeUjian = APP_STATE.adminData.config.kodeUjian || 'CBT';
  const headers = hasNim
    ? ['Timestamp', 'Nama_Mahasiswa', 'NIM', 'Kelas', 'Nilai_Akhir', 'Total_Benar', 'Total_Salah', 'Pelanggaran_Tab', 'Kode_Ujian']
    : ['Timestamp', 'Nama_Mahasiswa', 'Kelas', 'Nilai_Akhir', 'Total_Benar', 'Total_Salah', 'Pelanggaran_Tab', 'Kode_Ujian'];

  const csvLines = [headers.join(',')];
  rows.forEach(r => {
    const vals = hasNim
      ? [r.timestamp, r.namaMahasiswa, r.nim, r.kelas, r.nilaiAkhir, r.totalBenar, r.totalSalah, r.pelanggaranTab, kodeUjian]
      : [r.timestamp, r.namaMahasiswa, r.kelas, r.nilaiAkhir, r.totalBenar, r.totalSalah, r.pelanggaranTab, kodeUjian];
    csvLines.push(vals.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','));
  });

  const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Rekap_Hasil_${kodeUjian}_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export async function handleBatchDeleteResults(deleteAll) {
  const totalCount = APP_STATE.adminData.results.length;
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
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menghapus rekap hasil: ' + err.message, 'error');
  }
}

// -------------------------------------------------------------------------
// C. ANALISIS BUTIR SOAL
// -------------------------------------------------------------------------
export function renderItemAnalysisTable() {
  const analysis = APP_STATE.adminData.analysis;
  const tbody = document.getElementById('admin-analysis-tbody');

  if (!analysis) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Data analisis belum tersedia.</td></tr>`;
    return;
  }

  document.getElementById('analysis-method-note').textContent =
    `Jumlah Responden Nyata (N) = ${analysis.jumlahPeserta} | Jumlah Butir (K) = ${analysis.jumlahSoal} | Metode Daya Pembeda: ${analysis.metodeDayaPembeda}`;

  const isValidNum = (v) => typeof v === 'number' && !Number.isNaN(v);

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

  if (!analysis.items || analysis.items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Belum ada butir soal untuk dianalisis.</td></tr>`;
    return;
  }

  tbody.innerHTML = analysis.items.map(item => {
    const pDisplay = isValidNum(item.tingkatKesukaran)
      ? `<strong class="font-semibold text-[#000000]">${item.tingkatKesukaran.toFixed(3)}</strong><br><span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriKesukaran)}</span>`
      : `<span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriKesukaran || 'Belum Cukup Data')}</span>`;
    const dDisplay = isValidNum(item.dayaPembeda)
      ? `<strong class="font-semibold text-[#000000]">${item.dayaPembeda.toFixed(3)}</strong><br><span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriDayaPembeda)}</span>`
      : `<span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriDayaPembeda || 'Belum Cukup Data')}</span>`;
    const rDisplay = isValidNum(item.validitasR)
      ? `<strong class="font-semibold text-[#000000]">${item.validitasR.toFixed(3)}</strong><br><span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriValiditas)}</span>`
      : `<span class="text-[#615d59] text-[13px]">${escapeHtml(item.kategoriValiditas || 'Belum Cukup Data')}</span>`;

    const statusText = String(item.statusButir || 'Menunggu Data');
    let dotColor = 'bg-[#a39e98]';
    if (statusText.includes('Diterima')) dotColor = 'bg-[#1aae39]';
    else if (statusText.includes('Ditolak')) dotColor = 'bg-[#ff64c8]';
    else if (statusText.includes('Revisi') || statusText.includes('Indikatif')) dotColor = 'bg-[#dd5b00]';

    return `
      <tr class="hover:bg-[#f6f5f4]/70 align-top transition-colors">
        <td class="py-3.5 px-4 font-semibold text-[#000000]">${item.nomorSoal}</td>
        <td class="py-3.5 px-4 space-y-1.5 max-w-xs">
          <div class="text-[#000000]">${escapeHtml(item.analisisKualitatif)}</div>
          <div class="text-[12px] font-mono text-[#615d59] bg-[#f6f5f4] border border-[#e6e6e6] px-2 py-0.5 rounded-[4px] inline-block">
            Sebaran: ${escapeHtml(item.distribusiOpsi)}
          </div>
        </td>
        <td class="py-3.5 px-4">${pDisplay}</td>
        <td class="py-3.5 px-4">${dDisplay}</td>
        <td class="py-3.5 px-4">${rDisplay}</td>
        <td class="py-3.5 px-4">
          <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5">
            <span class="w-2 h-2 rounded-full ${dotColor}"></span>
            <span>${escapeHtml(statusText)}</span>
          </span>
        </td>
        <td class="py-3.5 px-4 text-[#31302e] max-w-xs leading-relaxed text-[13px]">${escapeHtml(item.tindakLanjut)}</td>
      </tr>
    `;
  }).join('');
}
