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

function ensureStudentsSortByNimUi() {
  const classSelect = document.getElementById('filter-student-class');
  if (!classSelect) return;

  let sortSelect = document.getElementById('filter-student-sort');
  if (!sortSelect) {
    sortSelect = document.createElement('select');
    sortSelect.id = 'filter-student-sort';
    sortSelect.setAttribute('aria-label', 'Urutkan Akun Mahasiswa');
    sortSelect.className = 'notion-input px-3 py-2 text-[14px] w-full sm:w-44 bg-white';
    sortSelect.innerHTML = `
      <option value="">Urut: Default</option>
      <option value="name_asc">Urut: Nama (A–Z)</option>
      <option value="nim_asc">Urut: NIM</option>
    `;
    sortSelect.addEventListener('change', () => {
      renderAdminStudentsTable();
    });
    classSelect.parentNode.insertBefore(sortSelect, classSelect.nextSibling);
    return;
  }

  const exists = Array.from(sortSelect.options).some(opt => opt.value === 'nim_asc');
  if (!exists) {
    const opt = document.createElement('option');
    opt.value = 'nim_asc';
    opt.textContent = 'Urut: NIM';
    sortSelect.appendChild(opt);
  }
}

export function renderAdminStudentsTable() {
  ensureStudentPrintCardsUi();
  ensureStudentsBatchDeleteDropdownUi();
  ensureStudentsSortByNimUi();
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

  const sortSelect = document.getElementById('filter-student-sort');
  const sortBy = sortSelect ? sortSelect.value : '';

  const filtered = allStudents
    .filter(s => {
      const matchSearch = !search ||
        s.namaMahasiswa.toLowerCase().includes(search) ||
        s.kelas.toLowerCase().includes(search) ||
        (s.nim && s.nim.toLowerCase().includes(search));
      const matchKelas = !kelasFilter || s.kelas === kelasFilter;
      return matchSearch && matchKelas;
    })
    .slice()
    .sort((a, b) => {
      if (sortBy === 'nim_asc') {
        const nimA = String(a?.nim ?? a?.NIM ?? a?.nimMahasiswa ?? a?.nim_mahasiswa ?? '').trim();
        const nimB = String(b?.nim ?? b?.NIM ?? b?.nimMahasiswa ?? b?.nim_mahasiswa ?? '').trim();
        if (!nimA && !nimB) return 0;
        if (!nimA) return 1;
        if (!nimB) return -1;
        return nimA.localeCompare(nimB, undefined, { numeric: true, sensitivity: 'base' });
      }
      if (sortBy === 'name_asc') {
        return String(a.namaMahasiswa || '').localeCompare(String(b.namaMahasiswa || ''), undefined, { sensitivity: 'base' });
      }
      return 0;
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
        <td class="py-3.5 px-4 whitespace-nowrap">
          <span class="notion-pill whitespace-nowrap inline-block px-2.5 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${escapeHtml(s.kelas)}</span>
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

// -------------------------------------------------------------------------
// E. CETAK KARTU PESERTA UJIAN (FORMAT A4 GRID 2x4 - FASE 3)
// -------------------------------------------------------------------------
function ensureStudentPrintCardsUi() {
  const addBtn = document.querySelector('#admin-panel-students button[onclick="openStudentAccountModal(\'add\')"]');
  if (!addBtn || document.getElementById('btn-print-student-cards')) return;

  const printBtn = document.createElement('button');
  printBtn.type = 'button';
  printBtn.id = 'btn-print-student-cards';
  printBtn.setAttribute('onclick', 'openPrintStudentCardsModal()');
  printBtn.className = 'notion-btn-utility inline-flex items-center gap-1.5 text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1]';
  printBtn.innerHTML = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 shrink-0" aria-hidden="true">
      <polyline points="6 9 6 2 18 2 18 9"/>
      <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
      <rect width="12" height="8" x="6" y="14"/>
    </svg>
    <span>Cetak Kartu Peserta</span>
  `;

  addBtn.parentNode.insertBefore(printBtn, addBtn);

  if (!document.getElementById('modal-print-student-cards')) {
    const modalWrap = document.createElement('div');
    modalWrap.innerHTML = `
      <div id="modal-print-student-cards" onclick="if(event.target === this) closePrintStudentCardsModal()"
        class="hidden fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
        <div class="notion-modal max-w-lg w-full p-6 space-y-5 bg-white">
          <div class="flex items-center justify-between border-b border-[#e6e6e6] pb-3.5">
            <h3 class="notion-title text-[#000000] flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span>
              <span>Cetak Kartu Peserta Ujian (A4)</span>
            </h3>
            <button type="button" onclick="closePrintStudentCardsModal()"
              class="notion-btn-utility px-2.5 py-1 text-[13px]">Tutup</button>
          </div>

          <form onsubmit="executePrintStudentCards(event)" class="space-y-4">
            <div>
              <label for="print-cards-scope" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                Peserta yang Dicetak
              </label>
              <select id="print-cards-scope" class="notion-input w-full px-3 py-2">
                <option value="filtered">Semua Peserta Tampil sesuai Filter</option>
                <option value="checked">Hanya Peserta yang Dicentang</option>
              </select>
              <p id="print-cards-scope-hint" class="text-[12px] text-[#615d59] mt-1">-</p>
            </div>

            <div>
              <label for="print-cards-schedule" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                Jadwal &amp; Ruang Ujian (Opsional)
              </label>
              <input type="text" id="print-cards-schedule"
                placeholder="Contoh: Senin, 14 Des 2026 • 08.00 WIB • Lab CBT 1"
                class="notion-input w-full px-3 py-2" />
            </div>

            <div>
              <label for="print-cards-pass-note" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                Keterangan Password pada Kartu
              </label>
              <input type="text" id="print-cards-pass-note"
                value="Sesuai password akun terdaftar"
                placeholder="Isi password seragam atau catatan sandi peserta"
                class="notion-input w-full px-3 py-2" />
              <p class="text-[12px] text-[#615d59] mt-1">
                Demi keamanan, password akun tidak ditampilkan otomatis. Anda dapat menuliskan sandi kelas atau membiarkan catatan default.
              </p>
            </div>

            <div class="flex items-center justify-end gap-2.5 pt-2">
              <button type="button" onclick="closePrintStudentCardsModal()" class="notion-btn-secondary">
                Batal
              </button>
              <button type="submit" class="notion-btn-primary">
                Buka Pratinjau &amp; Cetak A4
              </button>
            </div>
          </form>
        </div>
      </div>
    `;
    document.body.appendChild(modalWrap.firstElementChild);
  }
}

export function openPrintStudentCardsModal() {
  ensureStudentPrintCardsUi();
  const filtered = UI_STATE.currentFilteredStudents || [];
  if (filtered.length === 0) {
    showToast('Tidak ada data akun mahasiswa untuk dicetak.', 'warning');
    return;
  }

  const checkedNames = getCheckedValues('mhs-row-check');
  const scopeSelect = document.getElementById('print-cards-scope');
  const hintEl = document.getElementById('print-cards-scope-hint');

  scopeSelect.options[0].text = `Semua Peserta Tampil sesuai Filter (${filtered.length} peserta)`;
  scopeSelect.options[1].text = `Hanya Peserta yang Dicentang (${checkedNames.length} peserta)`;
  scopeSelect.options[1].disabled = checkedNames.length === 0;

  if (checkedNames.length > 0) {
    scopeSelect.value = 'checked';
    hintEl.textContent = `${checkedNames.length} kartu peserta terpilih siap dicetak (8 kartu per lembar A4).`;
  } else {
    scopeSelect.value = 'filtered';
    hintEl.textContent = `${filtered.length} kartu peserta siap dicetak (8 kartu per lembar A4).`;
  }

  document.getElementById('modal-print-student-cards').classList.remove('hidden');
}

export function closePrintStudentCardsModal() {
  const modal = document.getElementById('modal-print-student-cards');
  if (modal) modal.classList.add('hidden');
}

export function executePrintStudentCards(e) {
  if (e) e.preventDefault();

  const scope = document.getElementById('print-cards-scope').value;
  const scheduleText = document.getElementById('print-cards-schedule').value.trim();
  const passNote = document.getElementById('print-cards-pass-note').value.trim() || 'Sesuai akun terdaftar';
  const filtered = UI_STATE.currentFilteredStudents || [];

  let targetStudents = filtered;
  if (scope === 'checked') {
    const checkedSet = new Set(getCheckedValues('mhs-row-check'));
    targetStudents = filtered.filter(s => checkedSet.has(s.namaMahasiswa));
  }

  if (targetStudents.length === 0) {
    showToast('Tidak ada peserta yang dipilih untuk dicetak.', 'warning');
    return;
  }

  const cfg = APP_STATE.adminData.config || {};
  const hasNim = Boolean(APP_STATE.adminData.hasNimColumn);
  const examUrl = `${window.location.origin}${window.location.pathname}`;

  const cardsHtml = targetStudents.map((s, idx) => `
    <div class="card-item">
      <div class="card-header">
        <div class="univ-name">${escapeHtml(cfg.namaUniv || 'INSTITUSI PENDIDIKAN')}</div>
        <div class="card-title">KARTU PESERTA UJIAN CBT • ${escapeHtml(cfg.jenisUjian || 'UJIAN')}</div>
      </div>

      <table class="info-table">
        <tr>
          <td class="lbl">No. Peserta</td>
          <td class="val"><strong>#${String(idx + 1).padStart(3, '0')}</strong> &bull; Kelas: <strong>${escapeHtml(s.kelas || '-')}</strong></td>
        </tr>
        <tr>
          <td class="lbl">Nama / Login</td>
          <td class="val"><strong>${escapeHtml(s.namaMahasiswa || '-')}</strong></td>
        </tr>
        ${hasNim ? `
        <tr>
          <td class="lbl">NIM</td>
          <td class="val font-mono">${escapeHtml(s.nim || '-')}</td>
        </tr>` : ''}
        <tr>
          <td class="lbl">Password</td>
          <td class="val font-mono">${escapeHtml(passNote)}</td>
        </tr>
        <tr>
          <td class="lbl">Kode Ujian</td>
          <td class="val"><span class="code-box">${escapeHtml(cfg.kodeUjian || '-')}</span> — ${escapeHtml(cfg.namaMapel || '-')}</td>
        </tr>
        ${scheduleText ? `
        <tr>
          <td class="lbl">Jadwal/Ruang</td>
          <td class="val">${escapeHtml(scheduleText)}</td>
        </tr>` : ''}
        <tr>
          <td class="lbl">Tautan CBT</td>
          <td class="val url-text">${escapeHtml(examUrl)}</td>
        </tr>
      </table>

      <div class="card-footer">
        <span class="note-text">Dilarang berpindah tab/jendela selama ujian berlangsung.</span>
        <span class="sign-box">Paraf Pengawas</span>
      </div>
    </div>
  `).join('');

  const printWin = window.open('', '_blank', 'width=960,height=760');
  if (!printWin) {
    showToast('Pop-up diblokir browser. Izinkan pop-up untuk membuka halaman cetak.', 'warning');
    return;
  }

  printWin.document.open();
  printWin.document.write(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Kartu Peserta Ujian - ${escapeHtml(cfg.kodeUjian || 'CBT')}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 10mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    body {
      margin: 0;
      padding: 0;
      font-family: Arial, Helvetica, sans-serif;
      color: #111827;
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
      font-size: 13px;
    }
    .toolbar button:hover {
      background: #005bab;
    }
    .sheet-wrap {
      max-width: 210mm;
      margin: 14px auto;
      background: #ffffff;
      padding: 8mm;
      box-shadow: 0 2px 10px rgba(0,0,0,0.08);
    }
    .cards-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 6mm;
    }
    .card-item {
      border: 1px dashed #64748b;
      border-radius: 6px;
      padding: 3.5mm 4mm;
      background: #ffffff;
      page-break-inside: avoid;
      break-inside: avoid;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      min-height: 62mm;
    }
    .card-header {
      border-bottom: 1.5px solid #1e293b;
      padding-bottom: 2mm;
      margin-bottom: 2mm;
      text-align: center;
    }
    .univ-name {
      font-size: 9pt;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.3px;
    }
    .card-title {
      font-size: 8pt;
      font-weight: 600;
      color: #334155;
      margin-top: 0.5mm;
    }
    .info-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 8.2pt;
    }
    .info-table td {
      padding: 0.8mm 0;
      vertical-align: top;
    }
    .info-table td.lbl {
      width: 24mm;
      color: #475569;
      font-weight: 600;
    }
    .info-table td.val {
      color: #0f172a;
    }
    .font-mono {
      font-family: "Courier New", Courier, monospace;
      font-weight: 700;
    }
    .code-box {
      display: inline-block;
      border: 1px solid #0f172a;
      padding: 0.2mm 1.5mm;
      font-weight: 700;
      font-family: "Courier New", Courier, monospace;
      background: #f1f5f9;
    }
    .url-text {
      font-size: 7.2pt;
      color: #334155;
      word-break: break-all;
    }
    .card-footer {
      margin-top: 2mm;
      padding-top: 1.5mm;
      border-top: 1px solid #cbd5e1;
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      gap: 3mm;
    }
    .note-text {
      font-size: 6.8pt;
      color: #475569;
      line-height: 1.25;
      max-width: 58mm;
    }
    .sign-box {
      font-size: 6.8pt;
      color: #475569;
      border-top: 1px dotted #64748b;
      padding-top: 5mm;
      min-width: 24mm;
      text-align: center;
    }
    @media print {
      body {
        background: #ffffff;
      }
      .toolbar {
        display: none !important;
      }
      .sheet-wrap {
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
    <span>Pratinjau Kartu Peserta (${targetStudents.length} Kartu • Format A4)</span>
    <button type="button" onclick="window.print()">Cetak / Simpan PDF (A4)</button>
  </div>
  <div class="sheet-wrap">
    <div class="cards-grid">
      ${cardsHtml}
    </div>
  </div>
</body>
</html>`);
  printWin.document.close();
  closePrintStudentCardsModal();
}

window.openPrintStudentCardsModal = openPrintStudentCardsModal;
window.closePrintStudentCardsModal = closePrintStudentCardsModal;
window.executePrintStudentCards = executePrintStudentCards;

// =========================================================================
// F. DROPDOWN IKON HAPUS TERPILIH & HAPUS SEMUA (AKUN MAHASISWA)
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

window.handleBatchDeleteStudents = handleBatchDeleteStudents;
