import { APP_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, runServer } from './api.js';
import {
  loadAdminDashboard,
  toggleSelectAll,
  getCheckedValues,
  confirmDestructiveAction
} from './admin-core.js';

// =========================================================================
// MANAJEMEN AKUN MAHASISWA (CRUD + RESET SESI + IMPORT CSV/XLSX + EXPORT)
// =========================================================================
const studentInFlightMutations = new Set();

function hasValidStudentId(val) {
  return val !== null && val !== undefined && String(val).trim() !== '';
}

function getStudentFieldEl(primaryId, fallbackId) {
  return document.getElementById(primaryId) || (fallbackId ? document.getElementById(fallbackId) : null);
}

async function runStudentMutationGuard(key, submitBtn, taskFn) {
  if (studentInFlightMutations.has(key)) return;
  studentInFlightMutations.add(key);
  const prevDisabled = submitBtn ? submitBtn.disabled : false;
  if (submitBtn) submitBtn.disabled = true;
  try {
    return await taskFn();
  } finally {
    studentInFlightMutations.delete(key);
    if (submitBtn) submitBtn.disabled = prevDisabled;
  }
}

function detectCsvDelimiter(headerLine) {
  let inQuotes = false;
  let commaCount = 0;
  let semiCount = 0;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') {
      if (inQuotes && headerLine[i + 1] === '"') {
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes) {
      if (ch === ',') commaCount++;
      else if (ch === ';') semiCount++;
    }
  }
  return semiCount > commaCount ? ';' : ',';
}

function parseCsvRows(csvText) {
  const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
  const lines = cleanText
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);
  if (!lines.length) return [];

  const delimiter = detectCsvDelimiter(lines[0]);
  const parseLine = line => {
    const cols = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delimiter && !inQuotes) {
        cols.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cols.push(cur.trim());
    return cols;
  };

  const rows = lines.map(parseLine);
  const firstLower = rows[0].map(c => c.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const looksLikeHeader =
    firstLower.some(c => c.includes('nama') || c.includes('kelas') || c === 'nim' || c.includes('password'));
  const dataRows = looksLikeHeader ? rows.slice(1) : rows;

  const findColIdx = (matcher, fallbackIdx) => {
    if (!looksLikeHeader) return fallbackIdx;
    const found = firstLower.findIndex(matcher);
    return found >= 0 ? found : -1;
  };

  const idxNama = findColIdx(c => c.includes('nama'), 0);
  const idxKelas = findColIdx(c => c.includes('kelas'), 1);
  const idxPass = findColIdx(
    c => c === 'password' || c === 'pass' || c === 'sandi' || c === 'katasandi' || (c.includes('password') && !c.includes('status')),
    2
  );
  const idxNim = findColIdx(c => c === 'nim' || c.includes('nomorinduk') || c.includes('nimmahasiswa'), 3);

  return dataRows
    .map(cols => ({
      Nama_Mahasiswa: idxNama >= 0 ? (cols[idxNama] || '').trim() : '',
      Kelas: idxKelas >= 0 ? (cols[idxKelas] || '').trim() : '',
      Password: idxPass >= 0 ? (cols[idxPass] || '').trim() : '',
      NIM: idxNim >= 0 ? (cols[idxNim] || '').trim() : ''
    }))
    .filter(r => r.Nama_Mahasiswa || r.Kelas || r.NIM);
}

function bindStudentsTableActions(tbody) {
  if (!tbody || tbody.dataset.delegatedBound === '1') return;
  tbody.dataset.delegatedBound = '1';
  tbody.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !tbody.contains(btn)) return;
    const action = btn.dataset.action;
    const studentId = btn.dataset.id || '';
    if (!hasValidStudentId(studentId)) {
      showToast('ID mahasiswa tidak valid; muat ulang data.', 'warning');
      return;
    }
    if (action === 'edit-student') {
      editStudentInForm(studentId);
    } else if (action === 'reset-session') {
      handleResetStudentSession(studentId);
    } else if (action === 'delete-student') {
      const studentName = btn.dataset.name || studentId;
      handleDeleteSingleStudent(studentId, studentName);
    }
  });
}

export function populateStudentsClassFilter() {
  const select = getStudentFieldEl('filter-student-class', 'filter-students-class');
  if (!select) return;
  const prevVal = select.value;
  const students = APP_STATE.adminData?.students || [];
  const classes = Array.from(
    new Set(students.map(s => String(s.kelas || '').trim()).filter(Boolean))
  ).sort();
  select.innerHTML =
    '<option value="">Semua Kelas</option>' +
    classes.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
  if (classes.includes(prevVal)) select.value = prevVal;
}

export function resetStudentForm() {
  const form = getStudentFieldEl('form-student-account-modal', 'form-student');
  if (form) form.reset();
  const idEl = getStudentFieldEl('mhs-original-nama', 's-id');
  if (idEl) {
    idEl.value = '';
    delete idEl.dataset.originalNama;
    delete idEl.dataset.originalNim;
  }
  const passInput = getStudentFieldEl('mhs-password', 's-password');
  if (passInput) {
    passInput.required = true;
    passInput.placeholder = 'Minimal 6 karakter';
  }
  const passHint = document.getElementById('mhs-pass-label-hint');
  if (passHint) passHint.textContent = '*';
  const titleEl = getStudentFieldEl('student-modal-title', 's-form-title');
  if (titleEl) titleEl.textContent = 'Tambah Akun Mahasiswa';
  const cancelBtn = document.getElementById('btn-cancel-edit-s');
  if (cancelBtn) cancelBtn.classList.add('hidden');
}

export function editStudentInForm(idMahasiswa) {
  const rawStudents = APP_STATE.adminData?.students || [];
  const target = String(idMahasiswa ?? '').trim();
  const s = rawStudents
    .map(normalizeStudentItem)
    .filter(Boolean)
    .find(
      item =>
        String(item.id ?? '') === target ||
        String(item.idMahasiswa ?? '') === target ||
        String(item.nim ?? '') === target ||
        String(item.nama ?? '') === target
    );
  if (!s) {
    showToast('Data mahasiswa tidak ditemukan.', 'error');
    return false;
  }
  const setVal = (primaryId, fallbackId, val) => {
    const el = getStudentFieldEl(primaryId, fallbackId);
    if (el) el.value = val ?? '';
  };
  const idEl = getStudentFieldEl('mhs-original-nama', 's-id');
  if (idEl) {
    idEl.value = s.id || '';
    idEl.dataset.originalNama = s.nama || '';
    idEl.dataset.originalNim = s.nim || '';
  }
  setVal('mhs-nama', 's-nama', s.nama);
  setVal('mhs-kelas', 's-kelas', s.kelas);
  setVal('mhs-nim', 's-nim', s.nim || '');
  setVal('mhs-password', 's-password', '');
  const passInput = getStudentFieldEl('mhs-password', 's-password');
  if (passInput) {
    passInput.required = false;
    passInput.placeholder = 'Kosongkan jika tidak ingin mengganti password';
  }
  const passHint = document.getElementById('mhs-pass-label-hint');
  if (passHint) passHint.textContent = '(Opsional saat edit)';
  const titleEl = getStudentFieldEl('student-modal-title', 's-form-title');
  if (titleEl) titleEl.textContent = `Edit Mahasiswa: ${s.nama}`;
  const cancelBtn = document.getElementById('btn-cancel-edit-s');
  if (cancelBtn) cancelBtn.classList.remove('hidden');

  const modal = document.getElementById('modal-student-account');
  if (modal) modal.classList.remove('hidden');
  document.getElementById('form-student')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  return true;
}

export function closeStudentAccountModal() {
  document.getElementById('modal-student-account')?.classList.add('hidden');
}

export function openStudentAccountModal(idMahasiswa = '') {
  if (hasValidStudentId(idMahasiswa) && idMahasiswa !== 'add') {
    if (!editStudentInForm(idMahasiswa)) return;
  } else {
    resetStudentForm();
  }

  const modal = document.getElementById('modal-student-account');
  if (modal) modal.classList.remove('hidden');

  setTimeout(() => {
    getStudentFieldEl('mhs-nama', 's-nama')?.focus();
  }, 50);
}

export async function handleSaveStudent(e) {
  e.preventDefault();
  const idEl = getStudentFieldEl('mhs-original-nama', 's-id');
  const originalNamaMahasiswa = String(idEl?.dataset?.originalNama || '').trim();
  const originalNim = String(idEl?.dataset?.originalNim || '').trim();
  const payload = {
    id: String(idEl?.value || '').trim(),
    idMahasiswa: String(idEl?.value || '').trim(),
    originalNamaMahasiswa,
    originalNim,
    nama: (getStudentFieldEl('mhs-nama', 's-nama')?.value || '').trim(),
    kelas: (getStudentFieldEl('mhs-kelas', 's-kelas')?.value || '').trim(),
    nim: (getStudentFieldEl('mhs-nim', 's-nim')?.value || '').trim(),
    password: (getStudentFieldEl('mhs-password', 's-password')?.value || '').trim()
  };
  const isEditMode = Boolean(payload.id || payload.originalNim || payload.originalNamaMahasiswa);

  if (!payload.nama || !payload.kelas) {
    showToast('Nama mahasiswa dan kelas wajib diisi.', 'warning');
    return;
  }
  if (!isEditMode && !payload.password) {
    showToast('Password wajib diisi untuk akun mahasiswa baru.', 'warning');
    return;
  }
  if (payload.password && payload.password.length < 6) {
    showToast('Password mahasiswa minimal 6 karakter.', 'warning');
    return;
  }

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runStudentMutationGuard(`saveStudent:${payload.id || payload.originalNim || payload.originalNamaMahasiswa || 'new'}`, submitBtn, async () => {
    showLoader(isEditMode ? 'Memperbarui akun mahasiswa...' : 'Menambahkan akun mahasiswa...');
    try {
      const res = await runServer('saveStudent', APP_STATE.token, payload);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menyimpan akun mahasiswa.', 'error');
        return;
      }
      resetStudentForm();
      closeStudentAccountModal();
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(
          res.message ||
            (isEditMode ? 'Akun mahasiswa berhasil diperbarui.' : 'Akun mahasiswa berhasil ditambahkan.'),
          'success'
        );
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast(
          (res.message || 'Akun mahasiswa berhasil disimpan.') +
            ' Namun gagal menyegarkan tabel: ' +
            (refreshErr?.message || String(refreshErr)),
          'warning'
        );
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menyimpan akun mahasiswa: ' + (err?.message || String(err)), 'error');
    }
  });
}

export async function handleDeleteSingleStudent(idMahasiswa, nama) {
  if (!hasValidStudentId(idMahasiswa)) return;
  if (!confirm(`Hapus akun mahasiswa "${nama}" secara permanen?`)) return;

  await runStudentMutationGuard(`deleteStudent:${idMahasiswa}`, null, async () => {
    showLoader('Menghapus akun mahasiswa...');
    try {
      const res = await runServer('deleteStudent', APP_STATE.token, idMahasiswa);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menghapus mahasiswa.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(res.message || 'Akun mahasiswa berhasil dihapus.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast(
          (res.message || 'Akun mahasiswa berhasil dihapus.') +
            ' Namun gagal menyegarkan tabel: ' +
            (refreshErr?.message || String(refreshErr)),
          'warning'
        );
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menghapus mahasiswa: ' + err.message, 'error');
    }
  });
}

export async function handleResetStudentSession(idMahasiswa) {
  if (!hasValidStudentId(idMahasiswa)) return;
  if (!confirm('Reset sesi ujian aktif mahasiswa ini agar dapat login ulang?')) return;

  await runStudentMutationGuard(`resetStudent:${idMahasiswa}`, null, async () => {
    showLoader('Mereset sesi ujian mahasiswa...');
    try {
      const res = await runServer('resetStudentSession', APP_STATE.token, idMahasiswa);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal mereset sesi.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(res.message || 'Sesi ujian berhasil direset.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast(
          (res.message || 'Sesi ujian berhasil direset.') +
            ' Namun gagal menyegarkan tabel: ' +
            (refreshErr?.message || String(refreshErr)),
          'warning'
        );
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal mereset sesi: ' + (err?.message || String(err)), 'error');
    }
  });
}

export async function handleBatchDeleteStudents(deleteAll) {
  const students = (APP_STATE.adminData?.students || []).map(normalizeStudentItem).filter(Boolean);
  const targets = deleteAll
    ? students.map(s => ({ id: s.id || '', nim: s.nim || '', namaMahasiswa: s.nama || '' })).filter(t => t.id || t.nim || t.namaMahasiswa)
    : Array.from(document.querySelectorAll('.s-row-checkbox:checked'))
        .map(cb => ({
          id: String(cb.dataset.id || '').trim(),
          nim: String(cb.dataset.nim || '').trim(),
          namaMahasiswa: String(cb.dataset.nama || '').trim()
        }))
        .filter(t => t.id || t.nim || t.namaMahasiswa);

  if (!targets.length) {
    showToast('Pilih minimal satu mahasiswa terlebih dahulu.', 'warning');
    return;
  }
  if (deleteAll) {
    if (!confirmDestructiveAction(true, 'akun mahasiswa', students.length)) return;
  } else if (!confirm(`Hapus ${targets.length} akun mahasiswa terpilih secara permanen?`)) {
    return;
  }

  await runStudentMutationGuard(deleteAll ? 'deleteAllStudents' : 'deleteSelectedStudents', null, async () => {
    showLoader(deleteAll ? 'Menghapus seluruh akun mahasiswa...' : `Menghapus ${targets.length} akun terpilih...`);
    try {
      const res = await runServer('deleteStudentsBatch', APP_STATE.token, targets, Boolean(deleteAll));
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menghapus akun mahasiswa.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(res.message || 'Penghapusan akun mahasiswa berhasil.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast(
          (res.message || 'Penghapusan akun mahasiswa berhasil.') +
            ' Namun gagal menyegarkan tabel: ' +
            (refreshErr?.message || String(refreshErr)),
          'warning'
        );
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menghapus akun mahasiswa: ' + err.message, 'error');
    }
  });
}

function normalizeStudentItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? raw.idMahasiswa ?? raw.id_mahasiswa ?? '').trim();
  const nama = String(raw.nama ?? raw.namaMahasiswa ?? raw.nama_mahasiswa ?? '').trim();
  const kelas = String(raw.kelas ?? raw.namaKelas ?? raw.nama_kelas ?? '').trim();
  const nim = String(raw.nim ?? raw.NIM ?? raw.nimMahasiswa ?? raw.nim_mahasiswa ?? '').trim();
  const activeIdSesi = String(raw.activeIdSesi ?? raw.active_id_sesi ?? '').trim();
  const isOnline =
    typeof raw.isOnline === 'boolean' ? raw.isOnline :
    typeof raw.online === 'boolean' ? raw.online :
    typeof raw.sessionActive === 'boolean' ? raw.sessionActive :
    ['online', 'aktif', 'active'].includes(
      String(raw.status ?? raw.connectionStatus ?? raw.sessionStatus ?? '').trim().toLowerCase()
    );
  const hasActiveSession =
    Boolean(raw.hasActiveSession ?? raw.has_active_session ?? activeIdSesi) || isOnline;

  return {
    ...raw,
    id,
    idMahasiswa: id || nim || nama,
    nama,
    kelas,
    nim,
    isOnline,
    hasActiveSession,
    activeIdSesi
  };
}

export function renderAdminStudentsTable() {
  const tbody = document.getElementById('admin-students-tbody');
  const selectAll = document.getElementById('select-all-students');
  if (selectAll) selectAll.checked = false;
  if (!tbody) return;
  bindStudentsTableActions(tbody);

  const hasNim = Boolean(APP_STATE.adminData?.hasNimColumn);
  const headRow = document.getElementById('students-table-head-row');
  if (headRow) {
    headRow.innerHTML = `
      <th class="py-3 px-3 w-10 text-center">
        <input type="checkbox" id="select-all-students" onchange="toggleSelectAll('s-row-checkbox', this.checked)" class="w-4 h-4 accent-[#0075de] rounded cursor-pointer" />
      </th>
      <th class="py-3 px-3">Nama Mahasiswa</th>
      <th class="py-3 px-3">Kelas</th>
      ${hasNim ? `<th id="admin-students-nim-header" class="py-3 px-3">NIM</th>` : ''}
      <th class="py-3 px-3">Status</th>
      <th class="py-3 px-3 text-right">Aksi</th>
    `;
  }

  const classFilter = (
    getStudentFieldEl('filter-student-class', 'filter-students-class')?.value || ''
  ).trim();
  const search = (
    getStudentFieldEl('filter-student-search', 'filter-students-search')?.value || ''
  ).trim().toLowerCase();
  const students = APP_STATE.adminData?.students || [];
  const normalizedStudents = students.map(normalizeStudentItem).filter(Boolean);
  const kpiTotalEl =
    document.getElementById('kpi-students-total') ||
    document.getElementById('kpi-total-students') ||
    document.getElementById('kpi-student-count') ||
    document.getElementById('students-total-kpi');
  if (kpiTotalEl) {
    kpiTotalEl.textContent = String(normalizedStudents.length);
  }
  const onlineCount = normalizedStudents.filter(s => s.isOnline).length;
  const activeSessionCount = normalizedStudents.filter(s => s.hasActiveSession).length;
  const idleSessionCount = Math.max(0, activeSessionCount - onlineCount);
  const offlineCount = Math.max(0, normalizedStudents.length - activeSessionCount);

  const kpiOnlineEl = document.getElementById('kpi-students-online');
  if (kpiOnlineEl) {
    kpiOnlineEl.textContent = String(onlineCount);
    kpiOnlineEl.title = `${onlineCount} peserta terhubung online saat ini`;
  }

  const kpiOfflineEl = document.getElementById('kpi-students-offline');
  if (kpiOfflineEl) {
    kpiOfflineEl.textContent = String(offlineCount);
    kpiOfflineEl.title =
      idleSessionCount > 0
        ? `${offlineCount} offline tanpa sesi aktif (${idleSessionCount} peserta lainnya berstatus Sesi Aktif / idle)`
        : `${offlineCount} offline tanpa sesi aktif`;
  }
  
  const filtered = normalizedStudents.filter(s => {
  if (classFilter && String(s.kelas || '').trim() !== classFilter) return false;
  if (!search) return true;
  return (
    String(s.nama || '').toLowerCase().includes(search) ||
    String(s.kelas || '').toLowerCase().includes(search) ||
    String(s.nim || '').toLowerCase().includes(search)
  );
  });

  const colSpan = hasNim ? 6 : 5;
  if (!filtered.length) {
    tbody.innerHTML = `<tr><td colspan="${colSpan}" class="py-8 text-center text-[#615d59]">Tidak ada data mahasiswa yang cocok.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map(s => {
      const sIdSafe = escapeHtml(s.idMahasiswa);
      const sNamaSafe = escapeHtml(s.nama);
      const resetIdSafe = escapeHtml(s.activeIdSesi || '');

      const statusBadge = s.isOnline
        ? `<span class="notion-pill px-2.5 py-0.5 bg-[#e7f6ea] text-[#116424] text-[12px]">Online</span>`
        : s.hasActiveSession
          ? `<span class="notion-pill px-2.5 py-0.5 bg-[#fceee6] text-[#793400] text-[12px]">Sesi Aktif</span>`
          : `<span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#615d59] text-[12px]">Offline</span>`;

      const resetBtn = s.hasActiveSession && s.activeIdSesi
        ? `<button type="button" data-action="reset-session" data-id="${resetIdSafe}" class="notion-btn-utility px-2.5 py-1 text-[12px] mr-1">Reset Sesi</button>`
        : '';

      return `
        <tr class="hover:bg-[#f6f5f4]/60 transition-colors">
          <td class="py-3 px-3 text-center">
            <input type="checkbox" class="s-row-checkbox w-4 h-4 accent-[#0075de] rounded cursor-pointer"
              value="${sIdSafe}"
              data-id="${escapeHtml(s.id || '')}"
              data-nim="${escapeHtml(s.nim || '')}"
              data-nama="${sNamaSafe}" />
          </td>
          <td class="py-3 px-3 font-medium text-[#000000]">${sNamaSafe}</td>
          <td class="py-3 px-3 text-[#31302e]">${escapeHtml(s.kelas)}</td>
          ${hasNim ? `<td class="py-3 px-3 text-[#31302e] font-mono text-[13px]">${escapeHtml(s.nim || '-')}</td>` : ''}
          <td class="py-3 px-3">${statusBadge}</td>
          <td class="py-3 px-3 text-right whitespace-nowrap">
            <button type="button" data-action="edit-student" data-id="${sIdSafe}" class="notion-btn-utility px-2.5 py-1 text-[12px] mr-1">Edit</button>
            ${resetBtn}
            <button type="button" data-action="delete-student" data-id="${sIdSafe}" data-name="${sNamaSafe}" class="notion-btn-utility px-2.5 py-1 text-[12px] text-[#793400] hover:bg-[#dd5b00]/10">Hapus</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

export function exportStudentsToExcel() {
  if (typeof XLSX === 'undefined') {
    showToast('Pustaka Excel (SheetJS) belum termuat.', 'error');
    return;
  }
  const students = (APP_STATE.adminData?.students || []).map(normalizeStudentItem).filter(Boolean);
  if (!students.length) {
    showToast('Tidak ada data mahasiswa untuk diekspor.', 'warning');
    return;
  }
  const safeCell = val => {
    if (val === null || val === undefined) return '';
    const s = String(val);
    return /^\s*[=+\-@\t\r\n]/.test(s) && s.trim() !== '-' ? `'${s}` : s;
  };
  const hasNim = Boolean(APP_STATE.adminData?.hasNimColumn);
  const rows = students.map(s => {
    const row = {
      ID_Mahasiswa: safeCell(s.idMahasiswa),
      Nama_Mahasiswa: safeCell(s.nama),
      Kelas: safeCell(s.kelas)
    };
    if (hasNim) row.NIM = safeCell(s.nim || '');
    row.Status_Password = safeCell(s.passwordMasked || 'Tersimpan');
    return row;
  });
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Akun_Mahasiswa');
  XLSX.writeFile(wb, 'Akun_Mahasiswa_CBT.xlsx');
}

export async function handleImportStudentsFile(event) {
  const inputEl = event?.target;
  const file = inputEl?.files?.[0];
  if (inputEl) inputEl.value = '';
  if (!file) return;

  await runStudentMutationGuard('importStudentsFile', null, async () => {
    try {
      const lowerName = String(file.name || '').toLowerCase();
      let rows = [];

      if (lowerName.endsWith('.xlsx') || lowerName.endsWith('.xls')) {
        if (typeof XLSX === 'undefined') {
          showToast('Pustaka Excel (SheetJS) belum termuat.', 'error');
          return;
        }
        const buffer = await file.arrayBuffer();
        const wb = XLSX.read(buffer, { type: 'array' });
        const firstSheet = wb.SheetNames?.[0];
        if (!firstSheet) {
          showToast('File Excel tidak memiliki sheet.', 'warning');
          return;
        }
        const rawRows = XLSX.utils.sheet_to_json(wb.Sheets[firstSheet], { defval: '' });
        rows = rawRows.filter(
          row => row && typeof row === 'object' && Object.values(row).some(v => String(v ?? '').trim() !== '')
        );
      } else if (lowerName.endsWith('.csv')) {
        const text = await file.text();
        rows = parseCsvRows(text);
      } else {
        showToast('Format file tidak didukung. Gunakan file .xlsx, .xls, atau .csv.', 'warning');
        return;
      }

      if (!rows.length) {
        showToast('File kosong atau tidak memiliki data mahasiswa yang valid.', 'warning');
        return;
      }

      showLoader(`Mengimpor ${rows.length} akun mahasiswa...`);
      const res = await runServer('importStudentsBatch', APP_STATE.token, rows);
      if (!res || !res.success) {
        if (res && Number(res.importedCount) > 0) {
          try {
            await loadAdminDashboard(false);
          } catch (refreshErr) {
            if (refreshErr?.isSessionExpired) {
              hideLoader();
              return;
            }
          }
        }
        hideLoader();
        showToast((res && res.message) || 'Gagal mengimpor data mahasiswa.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(res.message || 'Data mahasiswa berhasil diimpor.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast(
          (res.message || 'Data mahasiswa berhasil diimpor.') +
            ' Namun gagal menyegarkan tabel: ' +
            (refreshErr?.message || String(refreshErr)),
          'warning'
        );
      }
    } catch (err) {
      hideLoader();
      showToast('Gagal mengimpor file mahasiswa: ' + err.message, 'error');
    }
  });
}

const windowAdminStudentBindings = {
  populateStudentsClassFilter,
  resetStudentForm,
  editStudentInForm,
  openStudentAccountModal,
  closeStudentAccountModal,
  handleSaveStudent,
  handleDeleteSingleStudent,
  handleResetStudentSession,
  handleBatchDeleteStudents,
  renderAdminStudentsTable,
  exportStudentsToExcel,
  handleImportStudentsFile,
  toggleSelectAll
};

Object.entries(windowAdminStudentBindings).forEach(([fnName, fnRef]) => {
  window[fnName] = fnRef;
});
