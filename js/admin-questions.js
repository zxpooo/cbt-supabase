import { APP_STATE } from './state.js';
import {
  showLoader,
  hideLoader,
  showToast,
  escapeHtml,
  isSafeMediaUrl,
  sanitizeStimulusHtml,
  runServer
} from './api.js';
import {
  loadAdminDashboard,
  toggleSelectAll,
  getCheckedValues,
  confirmDestructiveAction
} from './admin-core.js';

// =========================================================================
// MANAJEMEN BANK SOAL (CRUD + STIMULUS + GAMBAR + PG KOMPLEKS)
// =========================================================================
const questionInFlightMutations = new Set();

function hasValidQuestionId(val) {
  return val !== null && val !== undefined && String(val).trim() !== '';
}

function getActiveExamId() {
  return hasValidQuestionId(APP_STATE.selectedExamId) ? String(APP_STATE.selectedExamId) : '';
}

async function runQuestionMutationGuard(key, submitBtn, taskFn) {
  if (questionInFlightMutations.has(key)) return;
  questionInFlightMutations.add(key);
  const prevDisabled = submitBtn ? submitBtn.disabled : false;
  if (submitBtn) submitBtn.disabled = true;
  try {
    return await taskFn();
  } finally {
    questionInFlightMutations.delete(key);
    if (submitBtn) submitBtn.disabled = prevDisabled;
  }
}

function isComplexQuestionType(val) {
  return String(val || '').trim().toLowerCase() === 'pilihan ganda kompleks';
}

function getQuestionThresholdVal(q) {
  const num = Number(
    q?.ambangWaktuDetik ?? q?.ambangWaktu ?? q?.ambang_waktu_detik ?? q?.ambang_waktu ?? 0
  );
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : 0;
}

function parseQuestionAktifValue(rawVal) {
  if (rawVal === undefined || rawVal === null || rawVal === '') return true;
  if (typeof rawVal === 'boolean') return rawVal;
  const token = String(rawVal).trim().toLowerCase();
  return !['false', '0', 'tidak', 'nonaktif', 'no', 'n', 'off', 'f', 'inactive'].includes(token);

}

function getQuestionAktifInput() {
  const el = document.getElementById('q-aktif');
  if (!el) return true;
  if (String(el.type || '').toLowerCase() === 'checkbox') {
    return Boolean(el.checked);
  }
  return parseQuestionAktifValue(el.value);
}

function setQuestionAktifInput(isAktif) {
  const el = document.getElementById('q-aktif');
  if (!el) return;
  const flag = Boolean(isAktif);
  if (String(el.type || '').toLowerCase() === 'checkbox') {
    el.checked = flag;
    return;
  }
  if (el.tagName === 'SELECT') {
    const opts = Array.from(el.options || []);
    const matched = opts.find(opt => parseQuestionAktifValue(opt.value) === flag);
    if (matched) {
      el.value = matched.value;
      return;
    }
  }
  el.value = flag ? 'true' : 'false';
}

function getQuestionGroupVal(q) {
  return String(q?.kelompokSoal ?? q?.kelompok_soal ?? '').trim();
}

function isQuestionAktif(q) {
  return parseQuestionAktifValue(q?.aktif);
}

function normalizeQuestionKeys(rawKeys) {
  return Array.from(
    new Set(
      String(rawKeys || '')
        .toUpperCase()
        .split(',')
        .map(s => s.trim())
        .filter(k => ['A', 'B', 'C', 'D', 'E'].includes(k))
    )
  ).sort();
}

function bindQuestionsTableActions(tbody) {
  if (!tbody || tbody.dataset.delegatedBound === '1') return;
  tbody.dataset.delegatedBound = '1';
  tbody.addEventListener('click', e => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !tbody.contains(btn)) return;
    const action = btn.dataset.action;
    const qId = btn.dataset.id || '';
    if (!hasValidQuestionId(qId)) return;
    if (action === 'edit-question') {
      editQuestionInForm(qId);
    } else if (action === 'delete-question') {
      handleDeleteSingleQuestion(qId);
    }
  });
}

export function insertSampleTableToStimulus() {
  const el = document.getElementById('q-stimulus-text');
  if (!el) return;
  const sampleTable = [
    '<table>',
    '  <thead>',
    '    <tr><th>Variabel</th><th>Kelompok A</th><th>Kelompok B</th></tr>',
    '  </thead>',
    '  <tbody>',
    '    <tr><td>Parameter 1</td><td>Nilai</td><td>Nilai</td></tr>',
    '    <tr><td>Parameter 2</td><td>Nilai</td><td>Nilai</td></tr>',
    '  </tbody>',
    '</table>'
  ].join('\n');
  const sep = el.value.trim() ? '\n\n' : '';
  el.value = el.value.trimEnd() + sep + sampleTable;
  updateLivePreview();
  el.focus();
  showToast('Contoh tabel HTML berhasil disisipkan ke stimulus.', 'success');
}

export function onQuestionTypeChange() {
  const jenisEl = document.getElementById('q-jenis');
  const jenis = jenisEl ? jenisEl.value : 'Pilihan Ganda';
  const hint = document.getElementById('kunci-helper-text');
  const isComplex = isComplexQuestionType(jenis);
  if (hint) {
    hint.textContent = isComplex ? '(Centang 2 atau lebih kunci benar)' : '(Pilih 1 jawaban benar)';
  }
  let hasCheckedSingle = false;
  document.querySelectorAll('input[name="kunci_opt"]').forEach(inp => {
    inp.type = isComplex ? 'checkbox' : 'radio';
    if (!isComplex && inp.checked) {
      if (!hasCheckedSingle) hasCheckedSingle = true;
      else inp.checked = false;
    }
  });
}

export function toggleQuestionFormCard(forceOpen) {
  const body = document.getElementById('question-form-body');
  const icon = document.getElementById('question-form-toggle-icon');
  if (!body) return;
  const isCurrentlyHidden = body.classList.contains('hidden');
  const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : isCurrentlyHidden;

  if (shouldOpen) {
    body.classList.remove('hidden');
    if (icon) icon.style.transform = 'rotate(180deg)';
  } else {
    body.classList.add('hidden');
    if (icon) icon.style.transform = 'rotate(0deg)';
  }
}

export function previewStimulusImageInput() {
  const url = (document.getElementById('q-stimulus-img')?.value ?? document.getElementById('q-stimulus-img-url')?.value ?? '').trim();
  const wrap = document.getElementById('q-stimulus-img-preview-wrap');
  const img = document.getElementById('q-stimulus-img-preview');
  if (!wrap || !img) return;
  if (url && isSafeMediaUrl(url)) {
    img.src = url;
    wrap.classList.remove('hidden');
  } else {
    img.removeAttribute('src');
    wrap.classList.add('hidden');
  }
}

export function previewQuestionImageInput() {
  const url = (document.getElementById('q-soal-img')?.value ?? document.getElementById('q-img-url')?.value ?? '').trim();
  const wrap = document.getElementById('q-img-preview-wrap');
  const img = document.getElementById('q-img-preview');
  if (!wrap || !img) return;
  if (url && isSafeMediaUrl(url)) {
    img.src = url;
    wrap.classList.remove('hidden');
  } else {
    img.removeAttribute('src');
    wrap.classList.add('hidden');
  }
}

export function updateLivePreview() {
  const setText = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };

  const nomor = (document.getElementById('q-nomor')?.value || '1').trim();
  const jenis = document.getElementById('q-jenis')?.value || 'Pilihan Ganda';
  const bobot = (document.getElementById('q-bobot')?.value || '10').trim();
  const ambang = Number(document.getElementById('q-ambang-waktu')?.value || 0);
  const kelompokSoal = (document.getElementById('q-kelompok-soal')?.value || '').trim();
  const isAktif = getQuestionAktifInput();

  const stimulusRaw = document.getElementById('q-stimulus-text')?.value || '';
  const stimulusImg = (document.getElementById('q-stimulus-img')?.value || '').trim();
  const teksSoal = (document.getElementById('q-teks-soal')?.value || '').trim();
  const soalImg = (document.getElementById('q-soal-img')?.value || '').trim();
  const pembahasan = (document.getElementById('q-pembahasan')?.value || '').trim();

  setText('prev-nomor', nomor || '1');
  setText('prev-jenis', jenis);
  setText('prev-bobot', bobot || '10');

  const ambangWrap = document.getElementById('prev-ambang-waktu-wrap');
  if (ambangWrap) ambangWrap.classList.toggle('hidden', !(ambang > 0));
  setText('prev-ambang-waktu', `${ambang} dtk`);

  const kelompokWrap = document.getElementById('prev-kelompok-wrap');
  if (kelompokWrap) kelompokWrap.classList.toggle('hidden', !kelompokSoal);
  setText('prev-kelompok', kelompokSoal || '-');

  const aktifBadge = document.getElementById('prev-aktif-badge');
  const aktifDot = document.getElementById('prev-aktif-dot');
  if (aktifBadge) {
    aktifBadge.style.backgroundColor = isAktif ? '#e7f6ea' : 'rgba(221, 91, 0, 0.1)';
    aktifBadge.style.color = isAktif ? '#116424' : '#793400';
    aktifBadge.style.borderColor = isAktif ? 'rgba(26, 174, 57, 0.4)' : 'rgba(221, 91, 0, 0.3)';
    aktifBadge.dataset.status = isAktif ? 'aktif' : 'nonaktif';
  }
  if (aktifDot) {
    aktifDot.style.backgroundColor = isAktif ? '#1aae39' : '#dd5b00';
  }
  setText('prev-aktif-text', isAktif ? 'Aktif' : 'Nonaktif');

  const checkedKeys = Array.from(document.querySelectorAll('input[name="kunci_opt"]:checked'))
    .map(el => String(el.value || '').trim().toUpperCase())
    .filter(k => ['A', 'B', 'C', 'D', 'E'].includes(k));
  const keySet = new Set(checkedKeys);

  const stimBox = document.getElementById('prev-stimulus-box');
  const stimTextEl = document.getElementById('prev-stimulus-text');
  const stimImgWrap = document.getElementById('prev-stimulus-img-wrap');
  const cleanStim = sanitizeStimulusHtml(stimulusRaw).trim();
  const hasStimImg = Boolean(stimulusImg && isSafeMediaUrl(stimulusImg));

  if (stimBox) stimBox.classList.toggle('hidden', !cleanStim && !hasStimImg);
  if (stimTextEl) stimTextEl.innerHTML = cleanStim;
  if (stimImgWrap) {
    if (hasStimImg) {
      stimImgWrap.classList.remove('hidden');
      stimImgWrap.innerHTML = `<img src="${escapeHtml(stimulusImg)}" alt="Preview Stimulus" class="max-h-48 rounded-[12px] border border-[#e0d5c1] object-contain bg-white" />`;
    } else {
      stimImgWrap.classList.add('hidden');
      stimImgWrap.innerHTML = '';
    }
  }

  setText('prev-teks-soal', teksSoal || '(Pratinjau teks pertanyaan...)');

  const soalImgWrap = document.getElementById('prev-soal-img-wrap');
  const hasSoalImg = Boolean(soalImg && isSafeMediaUrl(soalImg));
  if (soalImgWrap) {
    if (hasSoalImg) {
      soalImgWrap.classList.remove('hidden');
      soalImgWrap.innerHTML = `<img src="${escapeHtml(soalImg)}" alt="Preview Gambar Soal" class="max-h-56 rounded-[12px] border border-[#e6e6e6] object-contain bg-white" />`;
    } else {
      soalImgWrap.classList.add('hidden');
      soalImgWrap.innerHTML = '';
    }
  }

  const optsList = document.getElementById('prev-options-list');
  if (optsList) {
    const letters = ['A', 'B', 'C', 'D', 'E'];
    optsList.innerHTML = letters
      .map(letter => {
        const val = (document.getElementById(`q-opt-${letter.toLowerCase()}`)?.value || '').trim();
        const isKey = keySet.has(letter);
        const cls = isKey
          ? 'border-[#1aae39] bg-[#e7f6ea] text-[#116424]'
          : 'border-[#e6e6e6] bg-white text-[#31302e]';
        return `
          <div class="flex items-start justify-between gap-2 px-3.5 py-2.5 rounded-[14px] border ${cls}">
            <div><strong class="text-black">${letter}.</strong> ${escapeHtml(val || '(Kosong)')}</div>
            ${isKey ? '<span class="notion-pill px-2 py-0.5 bg-white text-[#116424] border border-[#1aae39]/40 shrink-0">Kunci</span>' : ''}
          </div>
        `;
      })
      .join('');
  }

  setText('prev-kunci', checkedKeys.length ? checkedKeys.join(', ') : '-');
  setText('prev-pembahasan', pembahasan || '-');
}

export function resetQuestionForm() {
  const form = document.getElementById('form-admin-question');
  if (form) form.reset();
  const idEl = document.getElementById('q-id-soal');
  if (idEl) idEl.value = '';
  const jenisEl = document.getElementById('q-jenis');
  if (jenisEl) jenisEl.value = 'Pilihan Ganda';
  const bobotEl = document.getElementById('q-bobot');
  if (bobotEl) bobotEl.value = '10';
  const ambangEl = document.getElementById('q-ambang-waktu');
  if (ambangEl) ambangEl.value = '0';
  const kelompokEl = document.getElementById('q-kelompok-soal');
  if (kelompokEl) kelompokEl.value = '';
  setQuestionAktifInput(true);
  const numEl = document.getElementById('q-nomor');
  if (numEl) {
    const qs = APP_STATE.adminData?.questions || [];
    const maxNum = qs.reduce((m, q) => Math.max(m, Number(q.nomorSoal) || 0), 0);
    numEl.value = String(maxNum + 1);
  }
  document.querySelectorAll('input[name="kunci_opt"]').forEach(cb => {
    cb.checked = false;
  });
  previewStimulusImageInput();
  previewQuestionImageInput();
  onQuestionTypeChange();
  updateLivePreview();
  const titleEl = document.getElementById('question-form-title');
  if (titleEl) titleEl.textContent = 'Tambah Soal Baru';
}

export function editQuestionInForm(idSoal) {
  const q = (APP_STATE.adminData?.questions || []).find(item => String(item.idSoal) === String(idSoal));
  if (!q) {
    showToast('Data soal tidak ditemukan.', 'error');
    return;
  }

  const setVal = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.value = val ?? '';
  };

  setVal('q-id-soal', q.idSoal);
  setVal('q-nomor', q.nomorSoal || '');
  setVal('q-jenis', q.jenisSoal || 'Pilihan Ganda');
  setVal('q-bobot', q.bobot || 10);
  setVal('q-ambang-waktu', getQuestionThresholdVal(q));
  setVal('q-kelompok-soal', getQuestionGroupVal(q));
  setQuestionAktifInput(isQuestionAktif(q));
  setVal('q-stimulus-text', q.teksStimulus || '');
  setVal('q-stimulus-img', q.gambarStimulusUrl || '');
  setVal('q-teks-soal', q.teksSoal || '');
  setVal('q-soal-img', q.gambarSoalUrl || '');
  setVal('q-opt-a', q.pilihanA ?? q.opsiA ?? '');
  setVal('q-opt-b', q.pilihanB ?? q.opsiB ?? '');
  setVal('q-opt-c', q.pilihanC ?? q.opsiC ?? '');
  setVal('q-opt-d', q.pilihanD ?? q.opsiD ?? '');
  setVal('q-opt-e', q.pilihanE ?? q.opsiE ?? '');
  setVal('q-pembahasan', q.pembahasan || '');

  previewStimulusImageInput();
  previewQuestionImageInput();
  onQuestionTypeChange();

  const keys = normalizeQuestionKeys(q.kunciJawaban);
  document.querySelectorAll('input[name="kunci_opt"]').forEach(inp => {
    inp.checked = keys.includes(String(inp.value || '').toUpperCase());
  });

  updateLivePreview();

  const titleEl = document.getElementById('question-form-title');
  if (titleEl) titleEl.textContent = `Edit Soal #${q.nomorSoal || q.idSoal}`;

  toggleQuestionFormCard(true);
  document.getElementById('form-admin-question')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

export async function handleSaveQuestion(e) {
  e.preventDefault();
  const activeExamId = getActiveExamId();
  if (!activeExamId) {
    showToast('Pilih mata kuliah aktif terlebih dahulu sebelum menyimpan soal.', 'warning');
    return;
  }

  const jenisSoal = document.getElementById('q-jenis')?.value || 'Pilihan Ganda';
  const checkedKeys = Array.from(document.querySelectorAll('input[name="kunci_opt"]:checked'))
    .map(el => String(el.value || '').trim().toUpperCase())
    .filter(k => ['A', 'B', 'C', 'D', 'E'].includes(k));

  let kunciJawaban = '';
  if (isComplexQuestionType(jenisSoal)) {
    if (checkedKeys.length < 2) {
      showToast('Untuk Pilihan Ganda Kompleks, centang minimal 2 kunci jawaban benar.', 'warning');
      return;
    }
    kunciJawaban = normalizeQuestionKeys(checkedKeys.join(',')).join(',');
  } else {
    kunciJawaban = checkedKeys[0] || '';
    if (!kunciJawaban) {
      showToast('Kunci jawaban wajib dipilih untuk Pilihan Ganda.', 'warning');
      return;
    }
  }

  const optionValueMap = {
    A: (document.getElementById('q-opt-a')?.value || '').trim(),
    B: (document.getElementById('q-opt-b')?.value || '').trim(),
    C: (document.getElementById('q-opt-c')?.value || '').trim(),
    D: (document.getElementById('q-opt-d')?.value || '').trim(),
    E: (document.getElementById('q-opt-e')?.value || '').trim()
  };
  const emptyKeyOpts = checkedKeys.filter(k => !optionValueMap[k]);
  if (emptyKeyOpts.length > 0) {
    showToast(`Opsi ${emptyKeyOpts.join(', ')} dipilih sebagai kunci tetapi teks jawabannya masih kosong.`, 'warning');
    return;
  }

  const stimulusImgUrl = (document.getElementById('q-stimulus-img')?.value || '').trim();
  const questionImgUrl = (document.getElementById('q-soal-img')?.value || '').trim();
  if (stimulusImgUrl && !isSafeMediaUrl(stimulusImgUrl)) {
    showToast('URL gambar stimulus harus menggunakan http://, https://, atau path relatif aman.', 'warning');
    return;
  }
  if (questionImgUrl && !isSafeMediaUrl(questionImgUrl)) {
    showToast('URL gambar soal harus menggunakan http://, https://, atau path relatif aman.', 'warning');
    return;
  }

  const teksSoal = (document.getElementById('q-teks-soal')?.value || '').trim();
  if (!teksSoal) {
    showToast('Teks pertanyaan/soal wajib diisi.', 'warning');
    return;
  }

  const bobotVal = Number(document.getElementById('q-bobot')?.value);
  const payload = {
    idSoal: (document.getElementById('q-id-soal')?.value || '').trim(),
    idUjian: activeExamId,
    nomorSoal: Math.max(1, parseInt(document.getElementById('q-nomor')?.value, 10) || 1),
    jenisSoal,
    bobot: Number.isFinite(bobotVal) && bobotVal > 0 ? bobotVal : 10,
    ambangWaktuDetik: Math.max(0, parseInt(document.getElementById('q-ambang-waktu')?.value, 10) || 0),
    teksStimulus: (document.getElementById('q-stimulus-text')?.value || '').trim(),
    gambarStimulusUrl: stimulusImgUrl,
    teksSoal,
    gambarSoalUrl: questionImgUrl,
    pilihanA: (document.getElementById('q-opt-a')?.value || '').trim(),
    pilihanB: (document.getElementById('q-opt-b')?.value || '').trim(),
    pilihanC: (document.getElementById('q-opt-c')?.value || '').trim(),
    pilihanD: (document.getElementById('q-opt-d')?.value || '').trim(),
    pilihanE: (document.getElementById('q-opt-e')?.value || '').trim(),
    kunciJawaban,
    pembahasan: (document.getElementById('q-pembahasan')?.value || '').trim()
  };

  const kelompokEl = document.getElementById('q-kelompok-soal');
  if (kelompokEl) {
    payload.kelompokSoal = kelompokEl.value.trim();
  }
  const aktifEl = document.getElementById('q-aktif');
  if (aktifEl) {
    payload.aktif = getQuestionAktifInput();
  }

  const submitBtn = e.submitter || e.target?.querySelector?.('[type="submit"]') || null;
  await runQuestionMutationGuard(`saveSingleQuestion:${payload.idSoal || 'new'}`, submitBtn, async () => {
    showLoader('Menyimpan soal ke database...');
    try {
      const res = await runServer('saveSingleQuestion', APP_STATE.token, payload, activeExamId);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menyimpan soal.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        resetQuestionForm();
        hideLoader();
        showToast(res.message || 'Soal berhasil disimpan.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast((res.message || 'Soal berhasil disimpan.') + ' Namun gagal menyegarkan tabel: ' + refreshErr.message, 'warning');
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menyimpan soal: ' + err.message, 'error');
    }
  });
}

export async function handleDeleteSingleQuestion(idSoal) {
  if (!hasValidQuestionId(idSoal)) return;
  const activeExamId = getActiveExamId();
  if (!activeExamId) {
    showToast('Pilih mata kuliah aktif terlebih dahulu.', 'warning');
    return;
  }
  if (!confirm('Hapus soal ini secara permanen?')) return;

  await runQuestionMutationGuard(`deleteQuestion:${idSoal}`, null, async () => {
    showLoader('Menghapus soal...');
    try {
      const res = await runServer('deleteSingleQuestion', APP_STATE.token, idSoal, activeExamId);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menghapus soal.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(res.message || 'Soal berhasil dihapus.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast((res.message || 'Soal berhasil dihapus.') + ' Namun gagal menyegarkan tabel: ' + refreshErr.message, 'warning');
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menghapus soal: ' + err.message, 'error');
    }
  });
}

export async function handleBatchDeleteQuestions(deleteAll) {
  const activeExamId = getActiveExamId();
  if (!activeExamId) {
    showToast('Pilih mata kuliah aktif terlebih dahulu.', 'warning');
    return;
  }
  const questions = APP_STATE.adminData?.questions || [];
  const ids = deleteAll ? questions.map(q => q.idSoal) : getCheckedValues('q-row-checkbox');

  if (!ids.length) {
    showToast('Pilih minimal satu soal terlebih dahulu.', 'warning');
    return;
  }
  if (deleteAll) {
    if (!confirmDestructiveAction(true, 'soal', questions.length)) return;
  } else if (!confirm(`Hapus ${ids.length} soal terpilih secara permanen?`)) {
    return;
  }

  await runQuestionMutationGuard(deleteAll ? 'deleteAllQuestions' : 'deleteSelectedQuestions', null, async () => {
    showLoader(deleteAll ? 'Menghapus seluruh soal...' : `Menghapus ${ids.length} soal terpilih...`);
    try {
      const res = await runServer('deleteQuestionsBatch', APP_STATE.token, ids, Boolean(deleteAll), activeExamId);
      if (!res || !res.success) {
        hideLoader();
        showToast((res && res.message) || 'Gagal menghapus soal.', 'error');
        return;
      }
      try {
        await loadAdminDashboard(false);
        hideLoader();
        showToast(res.message || 'Penghapusan soal berhasil.', 'success');
      } catch (refreshErr) {
        hideLoader();
        if (refreshErr?.isSessionExpired) return;
        showToast((res.message || 'Penghapusan soal berhasil.') + ' Namun gagal menyegarkan tabel: ' + refreshErr.message, 'warning');
      }
    } catch (err) {
      hideLoader();
      if (err?.isSessionExpired) return;
      showToast('Gagal menghapus soal: ' + err.message, 'error');
    }
  });
}

export function renderAdminQuestionsTable() {
  const tbody = document.getElementById('admin-questions-tbody');
  const selectAll = document.getElementById('select-all-questions');
  if (selectAll) selectAll.checked = false;
  if (!tbody) return;
  bindQuestionsTableActions(tbody);

  const questions = APP_STATE.adminData?.questions || [];
  if (typeof window.updateQuestionsTabBadge === 'function') {
    window.updateQuestionsTabBadge();
  } else {
    const qBadge = document.getElementById('questions-tab-badge');
    if (qBadge) qBadge.textContent = String(questions.length);
  }
  const totalQEl = document.getElementById('admin-total-questions');
  if (totalQEl) totalQEl.textContent = String(questions.length);

  if (!questions.length) {
    tbody.innerHTML =
      '<tr><td colspan="8" class="py-8 text-center text-[#615d59]">Belum ada soal pada mata kuliah ini. Gunakan form di atas atau impor Excel.</td></tr>';
    return;
  }

  tbody.innerHTML = questions
    .map(q => {
      const isComplex = isComplexQuestionType(q.jenisSoal);
      const badgeClass = isComplex
        ? 'bg-[#62aef0]/15 text-[#0075de] border border-[#62aef0]/40'
        : 'bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]';
      const hasStimulus = Boolean(
        (q.teksStimulus && String(q.teksStimulus).trim()) ||
          (q.gambarStimulusUrl && String(q.gambarStimulusUrl).trim())
      );
      const hasImg = Boolean(q.gambarSoalUrl && String(q.gambarSoalUrl).trim());
      const isAktif = isQuestionAktif(q);
      const kelompokSoal = getQuestionGroupVal(q);
      const mediaBadges = [
        isAktif
          ? '<span class="inline-block mr-1 mt-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#e7f6ea] text-[#116424] border border-[#1aae39]/30">Aktif</span>'
          : '<span class="inline-block mr-1 mt-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30">Nonaktif</span>',
        kelompokSoal
          ? `<span class="inline-block mr-1 mt-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#f6f5f4] text-[#31302e] border border-[#d4d4d8]">Kelompok: ${escapeHtml(kelompokSoal)}</span>`
          : '',
        hasStimulus
          ? '<span class="inline-block mr-1 mt-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#0075de]/10 text-[#0075de]">Stimulus</span>'
          : '',
        hasImg
          ? '<span class="inline-block mr-1 mt-1 px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#1aae39]/15 text-[#000000]">Gambar Soal</span>'
          : ''
      ].join('');

      const cleanStimulusPreview = sanitizeStimulusHtml(q.teksStimulus || '').replace(/<[^>]+>/g, ' ').trim();
      const qIdSafe = escapeHtml(q.idSoal);
      const rowCls = isAktif
        ? 'hover:bg-[#f6f5f4]/60 transition-colors'
        : 'bg-[#f6f5f4]/40 opacity-75 hover:bg-[#f6f5f4]/70 transition-colors';

      return `
        <tr class="${rowCls}">
          <td class="py-3 px-3 text-center">
            <input type="checkbox" class="q-row-checkbox w-4 h-4 accent-[#0075de] rounded cursor-pointer" value="${qIdSafe}" />
          </td>
          <td class="py-3 px-3 font-semibold text-[#000000] whitespace-nowrap">${escapeHtml(q.nomorSoal)}</td>
          <td class="py-3 px-3">
            <span class="notion-pill px-2.5 py-0.5 ${badgeClass}">${escapeHtml(q.jenisSoal || 'Pilihan Ganda')}</span>
            <div>${mediaBadges}</div>
          </td>
          <td class="py-3 px-3 max-w-md">
            ${
              cleanStimulusPreview
                ? `<div class="text-[11.5px] text-[#0075de] line-clamp-1 mb-0.5">Stimulus: ${escapeHtml(cleanStimulusPreview)}</div>`
                : ''
            }
            <div class="text-[#000000] line-clamp-2">${escapeHtml(q.teksSoal)}</div>
          </td>
          <td class="py-3 px-3 font-semibold text-[#0075de] whitespace-nowrap">${escapeHtml(q.kunciJawaban)}</td>
          <td class="py-3 px-3 font-semibold text-[#000000] whitespace-nowrap">${escapeHtml(q.bobot ?? 0)}</td>
          <td class="py-3 px-3 text-[#615d59] whitespace-nowrap">${getQuestionThresholdVal(q) > 0 ? escapeHtml(getQuestionThresholdVal(q)) + ' dtk' : '-'}</td>
          <td class="py-3 px-3 text-right whitespace-nowrap">
            <button type="button" data-action="edit-question" data-id="${qIdSafe}" class="notion-btn-utility px-2.5 py-1 text-[12px] mr-1">Edit</button>
            <button type="button" data-action="delete-question" data-id="${qIdSafe}" class="notion-btn-utility px-2.5 py-1 text-[12px] text-[#793400] hover:bg-[#dd5b00]/10">Hapus</button>
          </td>
        </tr>
      `;
    })
    .join('');
}

export function exportQuestionsToExcel() {
  if (typeof XLSX === 'undefined') {
    showToast('Pustaka Excel (SheetJS) belum termuat.', 'error');
    return;
  }
  const questions = APP_STATE.adminData?.questions || [];
  if (!questions.length) {
    showToast('Tidak ada data soal untuk diekspor.', 'warning');
    return;
  }
  const cfg = APP_STATE.adminData?.config || {};
  const safeCell = val => {
    if (val === null || val === undefined) return '';
    if (typeof val === 'number' || typeof val === 'boolean') return val;
    const s = String(val);
    return /^\s*[=+\-@\t\r\n]/.test(s) && s.trim() !== '-' ? `'${s}` : s;
  };
  const rows = questions.map(q => ({
    ID_Soal: safeCell(q.idSoal),
    Nomor_Soal: q.nomorSoal,
    Jenis_Soal: safeCell(q.jenisSoal),
    Teks_Stimulus: safeCell(q.teksStimulus || ''),
    Gambar_Stimulus_URL: safeCell(q.gambarStimulusUrl || ''),
    Teks_Soal: safeCell(q.teksSoal),
    Gambar_Soal_URL: safeCell(q.gambarSoalUrl || ''),
    Pilihan_A: safeCell(q.pilihanA ?? q.opsiA ?? ''),
    Pilihan_B: safeCell(q.pilihanB ?? q.opsiB ?? ''),
    Pilihan_C: safeCell(q.pilihanC ?? q.opsiC ?? ''),
    Pilihan_D: safeCell(q.pilihanD ?? q.opsiD ?? ''),
    Pilihan_E: safeCell(q.pilihanE ?? q.opsiE ?? ''),
    Kunci_Jawaban: safeCell(q.kunciJawaban),
    Pembahasan: safeCell(q.pembahasan || ''),
    Bobot: q.bobot,
    Ambang_Waktu_Detik: getQuestionThresholdVal(q),
    Aktif: isQuestionAktif(q) ? 'YA' : 'TIDAK',
    Kelompok_Soal: safeCell(getQuestionGroupVal(q))
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Bank_Soal');
  const safeKode = String(cfg.kodeUjian || 'MK').replace(/[^a-zA-Z0-9_-]/g, '_');
  XLSX.writeFile(wb, `Bank_Soal_${safeKode}.xlsx`);
}

// =========================================================================
// CETAK BANK SOAL (PRINT PREVIEW DENGAN OPSI KUNCI JAWABAN & PEMBAHASAN)
// =========================================================================
export function openPrintQuestionBankModal() {
  const questions = APP_STATE.adminData?.questions || [];
  if (!questions.length) {
    showToast('Belum ada soal pada mata kuliah ini untuk dicetak.', 'warning');
    return;
  }
  const cfg = APP_STATE.adminData?.config || {};
  const infoEl = document.getElementById('print-qbank-exam-info');
  if (infoEl) {
    infoEl.textContent = `[${cfg.kodeUjian || '-'}] ${cfg.namaMapel || 'Mata Kuliah'} • ${questions.length} butir soal`;
  }
  document.getElementById('modal-print-qbank')?.classList.remove('hidden');
}

export function closePrintQuestionBankModal() {
  document.getElementById('modal-print-qbank')?.classList.add('hidden');
}

export function executePrintQuestionBank() {
  const questions = APP_STATE.adminData?.questions || [];
  if (!questions.length) {
    showToast('Tidak ada soal untuk dicetak.', 'warning');
    return;
  }

  const cfg = APP_STATE.adminData?.config || {};
  const includeKey = Boolean(document.getElementById('print-qbank-include-key')?.checked);
  const includeExplanation = Boolean(document.getElementById('print-qbank-include-explanation')?.checked);
  const includeMedia = Boolean(document.getElementById('print-qbank-include-media')?.checked);
  const instName = cfg.namaUniv || cfg.namaUniversitas || 'INSTITUSI PENYELENGGARA';

  const questionsHtml = questions
    .map((q, idx) => {
      const options = [
        ['A', q.pilihanA ?? q.opsiA],
        ['B', q.pilihanB ?? q.opsiB],
        ['C', q.pilihanC ?? q.opsiC],
        ['D', q.pilihanD ?? q.opsiD],
        ['E', q.pilihanE ?? q.opsiE]
      ].filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '');

      const optionsHtml = options
        .map(([lbl, val]) => `<div class="q-opt"><strong>${lbl}.</strong> ${escapeHtml(val)}</div>`)
        .join('');

      const stimHtml =
        includeMedia && (q.teksStimulus || (q.gambarStimulusUrl && isSafeMediaUrl(q.gambarStimulusUrl)))
          ? `<div class="q-stimulus">
               <div class="q-stim-label">STIMULUS</div>
               ${q.teksStimulus ? `<div>${sanitizeStimulusHtml(q.teksStimulus)}</div>` : ''}
               ${
                 q.gambarStimulusUrl && isSafeMediaUrl(q.gambarStimulusUrl)
                   ? `<img src="${escapeHtml(q.gambarStimulusUrl)}" alt="Stimulus" />`
                   : ''
               }
             </div>`
          : '';

      const qImgHtml =
        includeMedia && q.gambarSoalUrl && isSafeMediaUrl(q.gambarSoalUrl)
          ? `<div class="q-img"><img src="${escapeHtml(q.gambarSoalUrl)}" alt="Gambar Soal" /></div>`
          : '';

      const keyHtml = includeKey
        ? `<div class="q-key">Kunci Jawaban: <strong>${escapeHtml(q.kunciJawaban || '-')}</strong></div>`
        : '';

      const expHtml =
        includeExplanation && q.pembahasan
          ? `<div class="q-exp"><strong>Pembahasan:</strong> ${escapeHtml(q.pembahasan)}</div>`
          : '';

      return `
        <div class="q-card">
          <div class="q-head">
            <span class="q-num">Soal No. ${escapeHtml(q.nomorSoal || idx + 1)}</span>
            <span class="q-meta">${escapeHtml(q.jenisSoal || 'Pilihan Ganda')} • Bobot: ${escapeHtml(q.bobot ?? 10)}${getQuestionGroupVal(q) ? ` • Kelompok: ${escapeHtml(getQuestionGroupVal(q))}` : ''}${!isQuestionAktif(q) ? ' • Nonaktif' : ''}</span>
          </div>
          ${stimHtml}
          <div class="q-text">${escapeHtml(q.teksSoal)}</div>
          ${qImgHtml}
          <div class="q-opts">${optionsHtml}</div>
          ${keyHtml}
          ${expHtml}
        </div>
      `;
    })
    .join('');

  const printWin = window.open('', '_blank', 'width=960,height=720');
  if (!printWin) {
    showToast('Popup cetak diblokir browser. Izinkan pop-up untuk mencetak bank soal.', 'warning');
    return;
  }

  const titleSuffix = includeKey ? 'Kunci Jawaban' : 'Lembar Soal';
  const docHtml = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Bank Soal ${escapeHtml(cfg.kodeUjian || '')} - ${titleSuffix}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: Inter, Arial, sans-serif; color: #111; margin: 24px; line-height: 1.5; font-size: 13px; }
    .doc-header { border-bottom: 2px solid #111; padding-bottom: 12px; margin-bottom: 18px; }
    .doc-header h1 { margin: 0 0 4px; font-size: 18px; }
    .doc-meta { color: #444; font-size: 12px; }
    .q-card { border: 1px solid #d4d4d8; border-radius: 8px; padding: 14px 16px; margin-bottom: 14px; page-break-inside: avoid; }
    .q-head { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #e4e4e7; padding-bottom: 6px; margin-bottom: 10px; }
    .q-num { font-weight: 700; font-size: 13.5px; }
    .q-meta { font-size: 11.5px; color: #52525b; }
    .q-stimulus { background: #f8fafc; border-left: 3px solid #0075de; padding: 10px 12px; margin-bottom: 10px; border-radius: 4px; }
    .q-stim-label { font-size: 10.5px; font-weight: 700; color: #0075de; letter-spacing: 0.05em; margin-bottom: 4px; }
    .q-text { font-weight: 600; margin-bottom: 8px; white-space: pre-line; }
    .q-img img, .q-stimulus img { max-width: 340px; max-height: 220px; border: 1px solid #e4e4e7; border-radius: 4px; margin-top: 6px; display: block; }
    .q-opts { margin-left: 6px; }
    .q-opt { margin: 3px 0; }
    .q-key { margin-top: 10px; padding: 6px 10px; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 4px; color: #065f46; font-size: 12px; }
    .q-exp { margin-top: 6px; padding: 8px 10px; background: #f4f4f5; border-radius: 4px; font-size: 12px; color: #27272a; white-space: pre-line; }
    @media print { body { margin: 12px; } }
  </style>
</head>
<body>
  <div class="doc-header">
    <h1>BANK SOAL — [${escapeHtml(cfg.kodeUjian || '-')}] ${escapeHtml(cfg.namaMapel || 'Mata Kuliah')}</h1>
    <div class="doc-meta">
      ${escapeHtml(instName)} • Jenis: ${escapeHtml(cfg.jenisUjian || '-')} • Kelas: ${escapeHtml(cfg.namaKelas || '-')} • Jumlah Soal: ${questions.length} • Mode: ${titleSuffix}
    </div>
  </div>
  ${questionsHtml}
  <script>
    window.onload = function () {
      setTimeout(function () { window.print(); }, 250);
    };
  </script>
</body>
</html>`;

  try { printWin.opener = null; } catch (_) {}
  printWin.document.open();
  printWin.document.write(docHtml);
  printWin.document.close();
  closePrintQuestionBankModal();
}

const windowAdminQuestionBindings = {
  insertSampleTableToStimulus,
  onQuestionTypeChange,
  toggleQuestionFormCard,
  previewStimulusImageInput,
  previewQuestionImageInput,
  updateLivePreview,
  resetQuestionForm,
  editQuestionInForm,
  handleSaveQuestion,
  handleDeleteSingleQuestion,
  handleBatchDeleteQuestions,
  renderAdminQuestionsTable,
  exportQuestionsToExcel,
  openPrintQuestionBankModal,
  closePrintQuestionBankModal,
  executePrintQuestionBank,
  toggleSelectAll
};

Object.entries(windowAdminQuestionBindings).forEach(([fnName, fnRef]) => {
  window[fnName] = fnRef;
});
