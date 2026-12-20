import { APP_STATE, UI_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import { loadAdminDashboard, confirmDestructiveAction } from './admin-core.js';

// =========================================================================
// A. MANAJEMEN DATA MAHASISWA & PROCTORING LANGSUNG
// =========================================================================
export function populateStudentsClassFilter() {
  const select = document.getElementById('filter-student-class');
  if (!select) return;
  const currentVal = select.value;
  const students = Array.isArray(APP_STATE.adminData?.students) ? APP_STATE.adminData.students : [];
  const classes = Array.from(new Set(students.map(s => s.kelas).filter(Boolean))).sort();
  select.innerHTML = '<option value="">Semua Kelas</option>' +
    classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (classes.includes(currentVal)) {
    select.value = currentVal;
  }
}

export function getFilteredStudents() {
  const search = (document.getElementById('filter-student-search')?.value || '').trim().toLowerCase();
  const kelasFilter = document.getElementById('filter-student-class')?.value || '';
  const students = Array.isArray(APP_STATE.adminData?.students) ? APP_STATE.adminData.students : [];

  return students.filter(s => {
    const nama = String(s.namaMahasiswa || '').toLowerCase();
    const nim = String(s.nim || '').toLowerCase();
    const kelas = String(s.kelas || '').toLowerCase();
    const matchSearch = !search || nama.includes(search) || nim.includes(search) || kelas.includes(search);
    const matchKelas = !kelasFilter || s.kelas === kelasFilter;
    return matchSearch && matchKelas;
  });
}

export function renderStudentsTable() {
  populateStudentsClassFilter();
  ensureStudentsBatchDeleteDropdownUi();

  const tbody = document.getElementById('admin-students-tbody');
  const countBadge = document.getElementById('students-total-count');
  const students = Array.isArray(APP_STATE.adminData?.students) ? APP_STATE.adminData.students : [];
  const filtered = getFilteredStudents();

  if (countBadge) {
    countBadge.textContent = filtered.length === students.length
      ? `${students.length} Mahasiswa`
      : `${filtered.length} / ${students.length} Mahasiswa`;
  }

  if (!tbody) return;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="py-10 text-center text-[#615d59]">Belum ada data mahasiswa yang sesuai filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((s) => {
    const idVal = escapeHtml(s.id || '');
    const namaVal = escapeHtml(s.namaMahasiswa || '-');
    const nimVal = escapeHtml(s.nim || '-');
    const kelasVal = escapeHtml(s.kelas || '-');
    return `
      <tr class="hover:bg-[#f6f5f4]/70 transition-colors">
        <td class="py-3 px-4 w-10">
          <input type="checkbox" class="student-row-check w-4 h-4 rounded accent-[#0075de]"
            data-id="${idVal}"
            data-nama="${namaVal}"
            data-nim="${nimVal}" />
        </td>
        <td class="py-3 px-4 font-semibold text-[#000000]">${namaVal}</td>
        <td class="py-3 px-4 font-mono text-[13px] text-[#615d59]">${nimVal}</td>
        <td class="py-3 px-4 whitespace-nowrap">
          <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${kelasVal}</span>
        </td>
        <td class="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
          <button type="button" onclick="openEditStudentModal('${idVal}')"
            class="notion-btn-utility py-1 px-2.5 text-[12px] text-[#0075de] border-[#0075de]/30 hover:bg-[#0075de]/10">
            Edit
          </button>
          <button type="button" onclick="handleDeleteSingleStudent('${idVal}', '${namaVal}')"
            class="notion-btn-utility py-1 px-2.5 text-[12px] text-[#793400] border-[#dd5b00]/30 hover:bg-[#dd5b00]/10">
            Hapus
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

export function openAddStudentModal() {
  const modal = document.getElementById('modal-student-form');
  if (!modal) return;
  document.getElementById('student-form-title').textContent = 'Tambah Mahasiswa Baru';
  document.getElementById('student-id-input').value = '';
  document.getElementById('student-name-input').value = '';
  document.getElementById('student-nim-input').value = '';
  document.getElementById('student-class-input').value = '';
  modal.classList.remove('hidden');
}

export function openEditStudentModal(studentId) {
  const students = Array.isArray(APP_STATE.adminData?.students) ? APP_STATE.adminData.students : [];
  const s = students.find(item => String(item.id) === String(studentId));
  if (!s) {
    showToast('Data mahasiswa tidak ditemukan.', 'warning');
    return;
  }
  const modal = document.getElementById('modal-student-form');
  if (!modal) return;
  document.getElementById('student-form-title').textContent = 'Edit Data Mahasiswa';
  document.getElementById('student-id-input').value = s.id || '';
  document.getElementById('student-name-input').value = s.namaMahasiswa || '';
  document.getElementById('student-nim-input').value = s.nim || '';
  document.getElementById('student-class-input').value = s.kelas || '';
  modal.classList.remove('hidden');
}

export function closeStudentFormModal() {
  document.getElementById('modal-student-form')?.classList.add('hidden');
}

export async function handleSaveStudentForm(e) {
  if (e) e.preventDefault();
  const id = (document.getElementById('student-id-input')?.value || '').trim();
  const namaMahasiswa = (document.getElementById('student-name-input')?.value || '').trim();
  const nim = (document.getElementById('student-nim-input')?.value || '').trim();
  const kelas = (document.getElementById('student-class-input')?.value || '').trim();

  if (!namaMahasiswa || !kelas) {
    showToast('Nama Mahasiswa dan Kelas wajib diisi.', 'warning');
    return;
  }

  showLoader('Menyimpan data mahasiswa...');
  try {
    const res = await runServer('saveStudent', APP_STATE.token, { id, namaMahasiswa, nim, kelas }, APP_STATE.selectedExamId);
    if (!res.success) {
      hideLoader();
      showToast(res.message || 'Gagal menyimpan data mahasiswa.', 'error');
      return;
    }
    closeStudentFormModal();
    await loadAdminDashboard(false);
    hideLoader();
    showToast(res.message || 'Data mahasiswa berhasil disimpan.', 'success');
  } catch (err) {
    hideLoader();
    showToast('Error menyimpan mahasiswa: ' + err.message, 'error');
  }
}

export async function handleDeleteSingleStudent(studentId, nama) {
  if (!confirm(`Hapus mahasiswa "${nama}" dari daftar peserta?`)) return;
  showLoader('Menghapus mahasiswa...');
  try {
    const res = await runServer('deleteStudentsBatch', APP_STATE.token, [studentId], false, APP_STATE.selectedExamId);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message || 'Gagal menghapus mahasiswa.', 'error');
      return;
    }
    showToast(res.message || 'Mahasiswa berhasil dihapus.', 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menghapus mahasiswa: ' + err.message, 'error');
  }
}

export async function handleBatchDeleteStudents(deleteAll) {
  const students = Array.isArray(APP_STATE.adminData?.students) ? APP_STATE.adminData.students : [];
  if (students.length === 0) {
    showToast('Tidak ada data mahasiswa untuk dihapus.', 'info');
    return;
  }

  let ids = [];
  if (!deleteAll) {
    const checkedBoxes = Array.from(document.querySelectorAll('.student-row-check:checked'));
    if (checkedBoxes.length === 0) {
      showToast('Centang minimal satu mahasiswa terlebih dahulu.', 'warning');
      return;
    }
    ids = checkedBoxes.map(cb => cb.dataset.id).filter(Boolean);
    if (!confirm(`Hapus ${ids.length} data mahasiswa terpilih?`)) return;
  } else if (!confirmDestructiveAction(true, 'data mahasiswa', students.length)) {
    showToast('Penghapusan seluruh data mahasiswa dibatalkan.', 'info');
    return;
  }

  showLoader('Menghapus data mahasiswa...');
  try {
    const res = await runServer('deleteStudentsBatch', APP_STATE.token, ids, Boolean(deleteAll), APP_STATE.selectedExamId);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message || 'Gagal menghapus data mahasiswa.', 'error');
      return;
    }
    showToast(res.message || 'Data mahasiswa berhasil dihapus.', 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menghapus data mahasiswa: ' + err.message, 'error');
  }
}

export function downloadStudentExcelTemplate() {
  if (typeof window.XLSX === 'undefined') {
    const csvContent = '\uFEFFNama_Mahasiswa,NIM,Kelas\nBudi Santoso,2024001,3A\nSiti Aminah,2024002,3A\n';
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Template_Mahasiswa_CBT.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }

  const ws = window.XLSX.utils.json_to_sheet([
    { Nama_Mahasiswa: 'Budi Santoso', NIM: '2024001', Kelas: '3A' },
    { Nama_Mahasiswa: 'Siti Aminah', NIM: '2024002', Kelas: '3A' }
  ]);
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, 'Daftar_Mahasiswa');
  window.XLSX.writeFile(wb, 'Template_Mahasiswa_CBT.xlsx');
}

export async function handleImportStudentsFile(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  event.target.value = '';

  showLoader('Membaca file daftar mahasiswa...');
  try {
    let rows = [];
    if (file.name.toLowerCase().endsWith('.csv')) {
      const text = await file.text();
      const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      if (lines.length < 2) throw new Error('File CSV kosong atau tidak memiliki baris data.');
      const headers = lines[0].split(/[,;]/).map(h => h.replace(/^"|"$/g, '').trim().toLowerCase());
      rows = lines.slice(1).map(line => {
        const cols = line.split(/[,;]/).map(c => c.replace(/^"|"$/g, '').trim());
        const obj = {};
        headers.forEach((h, i) => { obj[h] = cols[i] || ''; });
        return obj;
      });
    } else if (typeof window.XLSX !== 'undefined') {
      const buffer = await file.arrayBuffer();
      const wb = window.XLSX.read(buffer, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rawJson = window.XLSX.utils.sheet_to_json(ws, { defval: '' });
      rows = rawJson.map(r => {
        const norm = {};
        Object.keys(r).forEach(k => { norm[k.trim().toLowerCase()] = String(r[k] ?? '').trim(); });
        return norm;
      });
    } else {
      throw new Error('Library SheetJS (XLSX) belum termuat. Gunakan file CSV atau muat ulang halaman.');
    }

    const studentsPayload = rows.map(r => ({
      namaMahasiswa: r.nama_mahasiswa || r['nama mahasiswa'] || r.nama || '',
      nim: r.nim || r['nomor induk'] || r.nomor_induk || '',
      kelas: r.kelas || r['nama kelas'] || r.nama_kelas || ''
    })).filter(s => s.namaMahasiswa && s.kelas);

    if (studentsPayload.length === 0) {
      throw new Error('Tidak ditemukan baris valid. Pastikan terdapat kolom Nama_Mahasiswa dan Kelas.');
    }

    showLoader(`Mengimpor ${studentsPayload.length} mahasiswa...`);
    const res = await runServer('importStudentsBulk', APP_STATE.token, studentsPayload, APP_STATE.selectedExamId);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message || 'Gagal mengimpor mahasiswa.', 'error');
      return;
    }
    showToast(res.message || `${studentsPayload.length} mahasiswa berhasil diimpor.`, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal impor mahasiswa: ' + err.message, 'error');
  }
}

// =========================================================================
// B. PEMANTAUAN PROGRES LANGSUNG (LIVE PROCTORING)
// =========================================================================
export function renderLiveMonitoringTable() {
  const tbody = document.getElementById('admin-live-tbody');
  const activeCountEl = document.getElementById('live-active-count');
  const list = Array.isArray(APP_STATE.adminData?.liveSessions) ? APP_STATE.adminData.liveSessions : [];

  if (activeCountEl) activeCountEl.textContent = `${list.length} Aktif`;
  if (!tbody) return;

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Belum ada peserta yang sedang mengerjakan ujian saat ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(s => {
    const idSesi = escapeHtml(s.idSesi || s.id || '');
    const nama = escapeHtml(s.namaMahasiswa || '-');
    const nim = escapeHtml(s.nim || '-');
    const kelas = escapeHtml(s.kelas || '-');
    const terjawab = Number(s.terjawab) || 0;
    const totalSoal = Number(s.totalSoal) || 0;
    const pct = totalSoal > 0 ? Math.round((terjawab / totalSoal) * 100) : 0;
    const viol = Number(s.pelanggaranTab) || 0;
    const extraMin = Number(s.extraTimeMinutes) || 0;

    return `
      <tr class="hover:bg-[#f6f5f4]/70 transition-colors">
        <td class="py-3 px-4 font-semibold text-[#000000]">${nama}</td>
        <td class="py-3 px-4 font-mono text-[13px] text-[#615d59]">${nim}</td>
        <td class="py-3 px-4 whitespace-nowrap"><span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${kelas}</span></td>
        <td class="py-3 px-4 min-w-[160px]">
          <div class="flex items-center justify-between text-[12px] mb-1">
            <span>${terjawab} / ${totalSoal}</span>
            <span class="font-semibold text-[#0075de]">${pct}%</span>
          </div>
          <div class="w-full h-1.5 bg-[#f6f5f4] border border-[#e6e6e6] rounded-full overflow-hidden">
            <div class="h-full bg-[#0075de] rounded-full" style="width:${pct}%"></div>
          </div>
        </td>
        <td class="py-3 px-4">
          ${viol > 0
            ? `<span class="notion-pill px-2 py-0.5 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 font-semibold">${viol}x</span>`
            : `<span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6]">0</span>`
          }
        </td>
        <td class="py-3 px-4 text-[12.5px] text-[#615d59]">
          ${extraMin > 0 ? `<span class="font-semibold text-[#1aae39]">+${extraMin} mnt</span>` : '-'}
        </td>
        <td class="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
          <button type="button" onclick="handleAddExtraTime('${idSesi}', '${nama}')"
            class="notion-btn-utility py-1 px-2.5 text-[12px] text-[#1aae39] border-[#1aae39]/30 hover:bg-[#1aae39]/10">
            +Waktu
          </button>
          <button type="button" onclick="handleResetStudentSession('${idSesi}', '${nama}')"
            class="notion-btn-utility py-1 px-2.5 text-[12px] text-[#0075de] border-[#0075de]/30 hover:bg-[#0075de]/10">
            Reset
          </button>
          <button type="button" onclick="handleForceFinishSession('${idSesi}', '${nama}')"
            class="notion-btn-utility py-1 px-2.5 text-[12px] text-[#793400] border-[#dd5b00]/30 hover:bg-[#dd5b00]/10">
            Paksa Selesai
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

export async function handleAddExtraTime(idSesi, nama) {
  const raw = prompt(`Tambahkan waktu ekstra (menit) untuk "${nama}":`, '10');
  if (raw === null) return;
  const minutes = parseInt(raw, 10);
  if (!Number.isFinite(minutes) || minutes <= 0) {
    showToast('Masukkan jumlah menit yang valid (angka positif).', 'warning');
    return;
  }
  showLoader('Menambahkan waktu ekstra...');
  try {
    const res = await runServer('addSessionExtraTime', APP_STATE.token, idSesi, minutes);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message || 'Gagal menambahkan waktu ekstra.', 'error');
      return;
    }
    showToast(res.message || `Waktu ekstra +${minutes} menit diberikan.`, 'success');
  } catch (err) {
    hideLoader();
    showToast('Error: ' + err.message, 'error');
  }
}

export async function handleResetStudentSession(idSesi, nama) {
  if (!confirm(`Reset sesi & pelanggaran untuk "${nama}" agar dapat login kembali?`)) return;
  showLoader('Mereset sesi peserta...');
  try {
    const res = await runServer('resetStudentSession', APP_STATE.token, idSesi);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message || 'Gagal mereset sesi.', 'error');
      return;
    }
    showToast(res.message || 'Sesi peserta berhasil direset.', 'success');
  } catch (err) {
    hideLoader();
    showToast('Error: ' + err.message, 'error');
  }
}

export async function handleForceFinishSession(idSesi, nama) {
  if (!confirm(`Paksa selesaikan dan kumpulkan jawaban ujian milik "${nama}" sekarang?`)) return;
  showLoader('Menyelesaikan sesi peserta...');
  try {
    const res = await runServer('forceFinishStudentSession', APP_STATE.token, idSesi);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message || 'Gagal memaksa selesai sesi.', 'error');
      return;
    }
    showToast(res.message || 'Sesi peserta telah diselesaikan.', 'success');
  } catch (err) {
    hideLoader();
    showToast('Error: ' + err.message, 'error');
  }
}

// =========================================================================
// C. DROPDOWN IKON HAPUS TERPILIH & HAPUS SEMUA (DATA MAHASISWA)
// =========================================================================
function ensureStudentsBatchDeleteDropdownUi() {
  if (typeof window.toggleBatchDeleteDropdown !== 'function') {
    window.toggleBatchDeleteDropdown = function(scopeKey) {
      const targetMenu = document.getElementById(`menu-batch-delete-dd-${scopeKey}`);
      const willOpen = targetMenu ? targetMenu.classList.contains('hidden') : false;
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

  const scopeKey = 'students';
  if (document.getElementById(`batch-delete-dd-${scopeKey}`)) return;

  const panel = document.getElementById('admin-panel-students');
  const batchBtns = Array.from((panel || document).querySelectorAll('[onclick*="handleBatchDeleteStudents"]'));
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
        onclick="closeAllBatchDeleteDropdowns(); handleBatchDeleteStudents(false)"
        class="w-full px-3.5 py-2 text-left text-[13px] font-medium text-[#31302e] hover:bg-[#f6f5f4] flex items-center gap-2">
        <span class="w-1.5 h-1.5 rounded-full bg-[#dd5b00]"></span>
        <span>Hapus Terpilih</span>
      </button>
      <button type="button"
        onclick="closeAllBatchDeleteDropdowns(); handleBatchDeleteStudents(true)"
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

window.populateStudentsClassFilter = populateStudentsClassFilter;
window.renderStudentsTable = renderStudentsTable;
window.openAddStudentModal = openAddStudentModal;
window.openEditStudentModal = openEditStudentModal;
window.closeStudentFormModal = closeStudentFormModal;
window.handleSaveStudentForm = handleSaveStudentForm;
window.handleDeleteSingleStudent = handleDeleteSingleStudent;
window.handleBatchDeleteStudents = handleBatchDeleteStudents;
window.downloadStudentExcelTemplate = downloadStudentExcelTemplate;
window.handleImportStudentsFile = handleImportStudentsFile;
window.renderLiveMonitoringTable = renderLiveMonitoringTable;
window.handleAddExtraTime = handleAddExtraTime;
window.handleResetStudentSession = handleResetStudentSession;
window.handleForceFinishSession = handleForceFinishSession;

export { renderStudentsTable as renderAdminStudentsTable };

