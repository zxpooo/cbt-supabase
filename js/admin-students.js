import { APP_STATE, UI_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import { loadAdminDashboard, getCheckedValues, confirmDestructiveAction } from './admin-core.js';

// =========================================================================
// D. MANAJEMEN AKUN & KONTROL SESI MAHASISWA
// =========================================================================
export function populateStudentsClassFilter() {
  const select = document.getElementById('filter-student-class');
  if (!select) return;
  const currentVal = select.value;
  const classes = Array.from(new Set((APP_STATE.adminData.students || []).map(s => s.kelas).filter(Boolean))).sort();
  select.innerHTML = '<option value="">Semua Kelas</option>' +
    classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (classes.includes(currentVal)) {
    select.value = currentVal;
  }
}

export function renderAdminStudentsTable() {
  const allStudents = APP_STATE.adminData.students || [];
  const searchInput = document.getElementById('filter-student-search');
  const classSelect = document.getElementById('filter-student-class');
  const search = searchInput ? searchInput.value.trim().toLowerCase() : '';
  const kelasFilter = classSelect ? classSelect.value : '';
  const hasNim = APP_STATE.adminData.hasNimColumn;

  // Perbarui KPI Status Mahasiswa
  const onlineTotal = allStudents.filter(s => s.isOnline).length;
  const offlineTotal = allStudents.length - onlineTotal;
  document.getElementById('kpi-students-total').textContent = allStudents.length;
  document.getElementById('kpi-students-online').textContent = onlineTotal;
  document.getElementById('kpi-students-offline').textContent = offlineTotal;

  const filtered = allStudents.filter(s => {
    const matchSearch = !search ||
      s.namaMahasiswa.toLowerCase().includes(search) ||
      s.kelas.toLowerCase().includes(search) ||
      (s.nim && s.nim.toLowerCase().includes(search));
    const matchKelas = !kelasFilter || s.kelas === kelasFilter;
    return matchSearch && matchKelas;
  });

  UI_STATE.currentFilteredStudents = filtered;

  const headRow = document.getElementById('students-table-head-row');
  headRow.innerHTML = `
    <th class="py-3 px-4 w-10">
      <input type="checkbox" id="check-all-students" onchange="toggleSelectAll('mhs-row-check', this.checked)" class="w-4 h-4 rounded accent-[#0075de]" />
    </th>
    <th class="py-3 px-4">Nama Mahasiswa</th>
    <th class="py-3 px-4">Kelas</th>
    ${hasNim ? '<th class="py-3 px-4">NIM</th>' : ''}
    <th class="py-3 px-4">Status</th>
    <th class="py-3 px-4 text-right">Aksi</th>
  `;

  const tbody = document.getElementById('admin-students-tbody');
  const colSpan = hasNim ? 6 : 5;

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="py-10 text-center text-[#615d59]">Tidak ada akun mahasiswa yang sesuai filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((s, idx) => {
    let statusBadge = `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] border border-[#e6e6e6] inline-flex items-center gap-1.5">
        <span class="w-2 h-2 rounded-full bg-[#a39e98]"></span>
        <span>Offline</span>
      </span>`;

    if (s.isOnline) {
      statusBadge = `<span class="notion-pill px-2.5 py-0.5 bg-[#1aae39]/[0.08] text-[#000000] border border-[#1aae39]/30 inline-flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-[#1aae39] animate-pulse"></span>
          <span>Online</span>
          <span class="text-[11px] font-mono text-[#0075de]">(${escapeHtml(s.activeKodeUjian)})</span>
        </span>`;
    } else if (s.hasActiveSession) {
      statusBadge = `<span title="Koneksi peserta terputus atau tidak mengirim pembaruan > 90 detik"
          class="notion-pill px-2.5 py-0.5 bg-[#dd5b00]/[0.08] text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span>
          <span>Terputus</span>
          <span class="text-[11px] font-mono text-[#793400]">(${escapeHtml(s.activeKodeUjian)})</span>
        </span>`;
    }

    const sessionControls = ((s.hasActiveSession || s.isOnline) && s.activeIdSesi)
      ? `
        <button type="button" onclick="handleResetStudentSession(${idx})"
          title="Reset sesi aktif agar peserta dapat login dan memulai ulang"
          class="notion-btn-utility inline-flex items-center justify-center gap-1 text-[#0075de] hover:bg-[#0075de]/10">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 shrink-0" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>
          <span>Reset Sesi</span>
        </button>
        <button type="button" onclick="handleForceSubmitStudentSession(${idx})"
          title="Hentikan paksa ujian dan hitung nilai dari jawaban terakhir"
          class="notion-btn-utility inline-flex items-center justify-center gap-1 text-[#793400] hover:bg-[#dd5b00]/10">
          <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#dd5b00] shrink-0" aria-hidden="true"><circle cx="12" cy="12" r="10"/><rect x="9" y="9" width="6" height="6"/></svg>
          <span>Paksa Selesai</span>
        </button>
      `
      : '';

    return `
      <tr class="hover:bg-[#f6f5f4]/70 transition-colors">
        <td class="py-3.5 px-4">
          <input type="checkbox" class="mhs-row-check w-4 h-4 rounded accent-[#0075de]" value="${escapeHtml(s.namaMahasiswa)}" />
        </td>
        <td class="py-3.5 px-4 font-semibold text-[#000000]">${escapeHtml(s.namaMahasiswa)}</td>
        <td class="py-3.5 px-4">
          <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${escapeHtml(s.kelas)}</span>
        </td>
        ${hasNim ? `<td class="py-3.5 px-4 text-[13px] font-mono text-[#615d59]">${escapeHtml(s.nim || '-')}</td>` : ''}
        <td class="py-3.5 px-4">${statusBadge}</td>
        <td class="py-3.5 px-4 text-right whitespace-nowrap">
          <div class="inline-flex items-center justify-end gap-1.5">
            ${sessionControls}
            <button type="button" onclick="openStudentAccountModal('edit', ${idx})"
              class="notion-btn-utility inline-flex items-center justify-center gap-1.5">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#615d59] shrink-0" aria-hidden="true"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /> <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" /></svg>
              <span>Edit</span>
            </button>
            <button type="button" onclick="handleDeleteStudentAccount('${escapeHtml(s.namaMahasiswa)}')"
              aria-label="Hapus akun ${escapeHtml(s.namaMahasiswa)}"
              class="notion-btn-utility inline-flex items-center justify-center text-[#793400] hover:bg-[#dd5b00]/10">
              <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#dd5b00] shrink-0" aria-hidden="true"><path d="M10 11v6" /> <path d="M14 11v6" /> <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /> <path d="M3 6h18" /> <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
            </button>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

export function openStudentAccountModal(mode, filteredIdx) {
  const form = document.getElementById('form-student-account-modal');
  form.reset();

  const nimGroup = document.getElementById('mhs-modal-nim-group');
  if (APP_STATE.adminData.hasNimColumn) {
    nimGroup.classList.remove('hidden');
  } else {
    nimGroup.classList.add('hidden');
  }

  const passInput = document.getElementById('mhs-password');
  passInput.type = 'password';

  if (mode === 'edit') {
    const student = UI_STATE.currentFilteredStudents[filteredIdx];
    if (!student) return;

    document.getElementById('student-modal-title').innerHTML =
      '<span class="w-2.5 h-2.5 rounded-full bg-[#dd5b00]"></span><span>Edit Akun Mahasiswa</span>';
    document.getElementById('mhs-original-nama').value = student.namaMahasiswa;
    document.getElementById('mhs-nama').value = student.namaMahasiswa;
    document.getElementById('mhs-kelas').value = student.kelas;
    document.getElementById('mhs-nim').value = student.nim || '';
    document.getElementById('mhs-pass-label-hint').textContent = '(Opsional — kosongkan jika tidak diubah)';
    passInput.required = false;
    passInput.placeholder = 'Kosongkan jika tidak ganti sandi';
    document.getElementById('btn-submit-student-modal').textContent = 'Simpan Perubahan';
  } else {
    document.getElementById('student-modal-title').innerHTML =
      '<span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span><span>Tambah Akun Mahasiswa</span>';
    document.getElementById('mhs-original-nama').value = '';
    document.getElementById('mhs-pass-label-hint').textContent = '* (Wajib diisi)';
    passInput.required = true;
    passInput.placeholder = 'Masukkan password akun baru';
    document.getElementById('btn-submit-student-modal').textContent = 'Tambah Akun';
  }

  document.getElementById('modal-student-account').classList.remove('hidden');
}

export function closeStudentAccountModal() {
  document.getElementById('modal-student-account').classList.add('hidden');
}

export async function handleSaveStudentAccount(e) {
  e.preventDefault();
  const payload = {
    originalNamaMahasiswa: document.getElementById('mhs-original-nama').value.trim(),
    namaMahasiswa: document.getElementById('mhs-nama').value.trim(),
    kelas: document.getElementById('mhs-kelas').value.trim(),
    nim: document.getElementById('mhs-nim').value.trim(),
    password: document.getElementById('mhs-password').value
  };

  showLoader('Menyimpan data akun mahasiswa...');
  try {
    const res = await runServer('saveStudentAccount', APP_STATE.token, payload);
    if (!res.success) {
      hideLoader();
      showToast(res.message, 'error');
      return;
    }
    closeStudentAccountModal();
    await loadAdminDashboard(false);
    hideLoader();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menyimpan akun mahasiswa: ' + err.message, 'error');
  }
}

export async function handleResetStudentSession(filteredIdx) {
  const student = UI_STATE.currentFilteredStudents[filteredIdx];
  if (!student || !student.activeIdSesi) return;

  const confirmed = confirm(
    `Reset sesi ujian aktif milik "${student.namaMahasiswa}" (${student.activeKodeUjian})?\n\n` +
    `Sesi yang sedang berjalan akan dihapus sehingga peserta dapat login kembali dari awal.`
  );
  if (!confirmed) return;

  showLoader('Mereset sesi ujian peserta...');
  try {
    const res = await runServer('resetStudentSession', APP_STATE.token, student.activeIdSesi);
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
    showToast('Gagal mereset sesi: ' + err.message, 'error');
  }
}

export async function handleForceSubmitStudentSession(filteredIdx) {
  const student = UI_STATE.currentFilteredStudents[filteredIdx];
  if (!student || !student.activeIdSesi) return;

  const confirmed = confirm(
    `Hentikan paksa ujian milik "${student.namaMahasiswa}" (${student.activeKodeUjian}) sekarang?\n\n` +
    `Sistem akan langsung menghitung nilai berdasarkan jawaban terakhir yang tersimpan.`
  );
  if (!confirmed) return;

  showLoader('Menghentikan paksa & menghitung nilai...');
  try {
    const res = await runServer('forceSubmitStudentSession', APP_STATE.token, student.activeIdSesi);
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
    showToast('Gagal menghentikan sesi: ' + err.message, 'error');
  }
}

export async function handleDeleteStudentAccount(namaMahasiswa) {
  if (!confirm(`Hapus akun mahasiswa "${namaMahasiswa}"?`)) return;
  showLoader('Menghapus akun mahasiswa...');
  try {
    const res = await runServer('deleteStudentAccount', APP_STATE.token, namaMahasiswa);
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
    showToast('Gagal menghapus akun: ' + err.message, 'error');
  }
}

export async function handleBatchDeleteStudents(deleteAll) {
  const totalCount = APP_STATE.adminData.students.length;
  if (totalCount === 0) {
    showToast('Tidak ada akun mahasiswa untuk dihapus.', 'info');
    return;
  }

  const selectedNames = deleteAll ? [] : getCheckedValues('mhs-row-check');
  if (!deleteAll && selectedNames.length === 0) {
    showToast('Centang minimal satu akun mahasiswa terlebih dahulu.', 'warning');
    return;
  }

  if (!deleteAll) {
    if (!confirm(`Hapus ${selectedNames.length} akun mahasiswa terpilih?`)) return;
  } else if (!confirmDestructiveAction(true, 'akun mahasiswa', totalCount)) {
    showToast('Penghapusan seluruh akun mahasiswa dibatalkan.', 'info');
    return;
  }

  showLoader('Menghapus akun mahasiswa...');
  try {
    const res = await runServer('deleteStudentsBatch', APP_STATE.token, selectedNames, Boolean(deleteAll));
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menghapus akun mahasiswa: ' + err.message, 'error');
  }
}
