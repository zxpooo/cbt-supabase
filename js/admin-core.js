import { APP_STATE, DEFAULT_CBT_GUIDE_HTML } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import { sanitizeGuideHtml } from './storage.js';
import { renderAdminQuestionsTable, resetQuestionForm } from './admin-questions.js';
import { populateStudentsClassFilter, renderAdminStudentsTable } from './admin-students.js';
import { populateResultsClassFilter, renderResultsTable, renderItemAnalysisTable } from './admin-results.js';

// =========================================================================
// DASHBOARD ADMIN: PENGENDALI UTAMA, MULTI-MATA KULIAH & KONFIGURASI
// =========================================================================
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

  // Render dropdown pemilih mata kuliah
  const selector = document.getElementById('admin-exam-selector');
  selector.innerHTML = APP_STATE.adminData.exams.map(ex => `
    <option value="${escapeHtml(ex.idUjian)}" ${ex.idUjian === APP_STATE.selectedExamId ? 'selected' : ''}>
      [${escapeHtml(ex.kodeUjian)}] ${escapeHtml(ex.namaMapel)} — ${escapeHtml(ex.jenisUjian)} (${escapeHtml(ex.statusUjian)})
    </option>
  `).join('');
const statusBadge = document.getElementById('admin-exam-status-badge');
  if (res.config.statusUjian === 'AKTIF') {
    statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> AKTIF';
  } else if (res.config.statusUjian === 'BELUM_DIBUKA') {
    statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> TERJADWAL (BELUM DIBUKA)';
  } else {
    statusBadge.innerHTML = '<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> DITUTUP';
  }
  document.getElementById('admin-header-subtitle').textContent =
    `[${res.config.kodeUjian}] ${res.config.jenisUjian} • ${res.config.namaMapel}`;
  document.getElementById('admin-questions-mapel-label').textContent =
    `[${res.config.kodeUjian}] ${res.config.namaMapel}`;

  renderAdminQuestionsTable();
  populateAdminConfigForm();
  populateStudentsClassFilter();
  renderAdminStudentsTable();
  populateResultsClassFilter();
  renderResultsTable();
  renderItemAnalysisTable();

  if (resetFormAfter) {
    resetQuestionForm();
  }
const rawGuide = res.cbtGuideHtml || APP_STATE.cbtGuideHtml || '';
const cleanGuide = sanitizeGuideHtml(rawGuide);
APP_STATE.cbtGuideHtml = cleanGuide || DEFAULT_CBT_GUIDE_HTML;
syncAdminGuideEditorFromState();
initAdminGuideEditorEvents();
}

export function switchAdminTab(tabName) {
  ['questions', 'results', 'analysis', 'students', 'settings'].forEach(t => {
    document.getElementById(`admin-panel-${t}`).classList.add('hidden');
    const btn = document.getElementById(`admin-tab-btn-${t}`);
    btn.className = 'admin-tab-btn min-h-[44px] px-4 py-2.5 text-[14px] font-medium border-b-2 border-transparent text-[#615d59] hover:text-[#000000] whitespace-nowrap flex items-center gap-2 transition-colors';
  });

  document.getElementById(`admin-panel-${tabName}`).classList.remove('hidden');
  const activeBtn = document.getElementById(`admin-tab-btn-${tabName}`);
  activeBtn.className = 'admin-tab-btn min-h-[44px] px-4 py-2.5 text-[14px] font-semibold border-b-2 border-[#0075de] text-[#0075de] whitespace-nowrap flex items-center gap-2 transition-colors';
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
  document.getElementById('cfg-status-ujian').value = cfg.statusManual || (cfg.statusUjian === 'DITUTUP' ? 'DITUTUP' : 'AKTIF');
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

    const res = type === 'soal'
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
    toolbar.addEventListener('click', (e) => {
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
    sizeSelect.addEventListener('change', (e) => {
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
