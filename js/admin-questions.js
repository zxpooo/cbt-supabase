import { APP_STATE } from './state.js';
import { showLoader, hideLoader, showToast, escapeHtml, sanitizeStimulusHtml, runServer } from './api.js';
import { loadAdminDashboard, getCheckedValues, confirmDestructiveAction } from './admin-core.js';

// =========================================================================
// A. PENGELOLAAN BANK SOAL & LIVE PREVIEW
// =========================================================================
export function resetQuestionForm() {
  document.getElementById('q-id-soal').value = '';
  const existingNums = (APP_STATE.adminData.questions || []).map(q => Number(q.nomorSoal) || 0);
  const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;

  document.getElementById('q-nomor').value = nextNum;
  document.getElementById('q-jenis').value = 'Pilihan Ganda';
  document.getElementById('q-bobot').value = 10;
  document.getElementById('q-stimulus-text').value = '';
  document.getElementById('q-stimulus-img').value = '';
  document.getElementById('q-teks-soal').value = '';
  document.getElementById('q-soal-img').value = '';
  document.getElementById('q-opt-a').value = '';
  document.getElementById('q-opt-b').value = '';
  document.getElementById('q-opt-c').value = '';
  document.getElementById('q-opt-d').value = '';
  document.getElementById('q-opt-e').value = '';
  document.getElementById('q-pembahasan').value = '';

  onQuestionTypeChange([]);
  updateLivePreview();

  document.getElementById('question-form-title').innerHTML =
    '<span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span><span>Tambah Soal Baru</span>';
}

export function onQuestionTypeChange(presetKeys) {
  const jenis = document.getElementById('q-jenis').value;
  const isKompleks = jenis === 'Pilihan Ganda Kompleks';
  const inputType = isKompleks ? 'checkbox' : 'radio';
  const selected = Array.isArray(presetKeys) ? presetKeys : [];

  document.getElementById('kunci-helper-text').textContent = isKompleks
    ? '(Centang minimal 2 jawaban benar)'
    : '(Pilih 1 jawaban benar)';

  const container = document.getElementById('kunci-selector-group');
  container.innerHTML = ['A', 'B', 'C', 'D', 'E'].map(opt => `
    <label class="min-h-[44px] px-3.5 py-2 bg-white rounded-[8px] border border-[#e6e6e6] inline-flex items-center gap-2 text-[14px] font-medium text-[#000000] cursor-pointer hover:bg-[#f6f5f4]">
      <input type="${inputType}" name="kunci_opt" value="${opt}" ${selected.includes(opt) ? 'checked' : ''}
        onchange="updateLivePreview()" class="w-4 h-4 accent-[#0075de]" /> Opsi ${opt}
    </label>
  `).join('');
}

export function getSelectedKunciArray() {
  return Array.from(document.querySelectorAll('input[name="kunci_opt"]:checked'))
    .map(el => String(el.value || '').trim().toUpperCase())
    .filter(Boolean);
}

export function insertSampleTableToStimulus() {
  const el = document.getElementById('q-stimulus-text');
  if (!el) return;
  const sampleTable = '<table><thead><tr><th>Variabel</th><th>Nilai</th></tr></thead><tbody><tr><td>Data 1</td><td>...</td></tr><tr><td>Data 2</td><td>...</td></tr></tbody></table>';
  el.value = el.value ? (el.value + '\n' + sampleTable) : sampleTable;
  updateLivePreview();
}

export function updateLivePreview() {
  const nomor = document.getElementById('q-nomor').value || '1';
  const jenis = document.getElementById('q-jenis').value;
  const bobot = document.getElementById('q-bobot').value || '0';
  const stimText = document.getElementById('q-stimulus-text').value;
  const stimImg = document.getElementById('q-stimulus-img').value.trim();
  const teksSoal = document.getElementById('q-teks-soal').value;
  const soalImg = document.getElementById('q-soal-img').value.trim();
  const opts = {
    A: document.getElementById('q-opt-a').value,
    B: document.getElementById('q-opt-b').value,
    C: document.getElementById('q-opt-c').value,
    D: document.getElementById('q-opt-d').value,
    E: document.getElementById('q-opt-e').value
  };
  const kunciArr = getSelectedKunciArray();
  const pembahasan = document.getElementById('q-pembahasan').value;

  document.getElementById('prev-nomor').textContent = nomor;
  document.getElementById('prev-jenis').textContent = jenis;
  document.getElementById('prev-bobot').textContent = bobot;

  const stimBox = document.getElementById('prev-stimulus-box');
  const stimTextEl = document.getElementById('prev-stimulus-text');
  const stimImgWrap = document.getElementById('prev-stimulus-img-wrap');

  if (stimText.trim() || stimImg) {
    stimBox.classList.remove('hidden');
    stimTextEl.innerHTML = sanitizeStimulusHtml(stimText);
    if (stimImg) {
      stimImgWrap.classList.remove('hidden');
      stimImgWrap.innerHTML = `<img src="${escapeHtml(stimImg)}" alt="Preview Stimulus" class="max-h-40 rounded-[8px] mx-auto" onerror="handleImageLoadError(this, 'URL gambar stimulus tidak dapat dimuat')" />`;
    } else {
      stimImgWrap.classList.add('hidden');
      stimImgWrap.innerHTML = '';
    }
  } else {
    stimBox.classList.add('hidden');
  }

  document.getElementById('prev-teks-soal').textContent =
    teksSoal.trim() || '(Pratinjau teks pertanyaan akan muncul di sini saat Anda mengetik...)';

  const soalImgWrap = document.getElementById('prev-soal-img-wrap');
  if (soalImg) {
    soalImgWrap.classList.remove('hidden');
    soalImgWrap.innerHTML = `<img src="${escapeHtml(soalImg)}" alt="Preview Gambar Soal" class="max-h-44 rounded-[8px] mx-auto border border-[#e6e6e6]" onerror="handleImageLoadError(this, 'URL gambar soal tidak dapat dimuat')" />`;
  } else {
    soalImgWrap.classList.add('hidden');
    soalImgWrap.innerHTML = '';
  }

  const isKompleks = jenis === 'Pilihan Ganda Kompleks';
  const inputType = isKompleks ? 'checkbox' : 'radio';
  document.getElementById('prev-options-list').innerHTML = ['A', 'B', 'C', 'D', 'E'].map(k => {
    const isKey = kunciArr.includes(k);
    return `
      <div class="flex items-start gap-2.5 p-2.5 rounded-[8px] border ${isKey ? 'border-[#0075de] bg-[#0075de]/[0.04] text-[#000000]' : 'border-[#e6e6e6] bg-white text-[#31302e]'}">
        <input type="${inputType}" disabled ${isKey ? 'checked' : ''} class="mt-0.5 accent-[#0075de]" />
        <div><strong class="font-semibold text-[#000000]">${k}.</strong> ${escapeHtml(opts[k] || `(Opsi ${k})`)}</div>
      </div>
    `;
  }).join('');

  document.getElementById('prev-kunci').textContent = kunciArr.length > 0 ? kunciArr.join(', ') : '-';
  document.getElementById('prev-pembahasan').textContent = pembahasan.trim() || '-';
}

export function editQuestionInForm(idSoal) {
  const q = APP_STATE.adminData.questions.find(item => item.idSoal === idSoal);
  if (!q) return;

  document.getElementById('q-id-soal').value = q.idSoal;
  document.getElementById('q-nomor').value = q.nomorSoal;
  document.getElementById('q-jenis').value = q.jenisSoal;
  document.getElementById('q-bobot').value = q.bobot;
  document.getElementById('q-stimulus-text').value = q.teksStimulus;
  document.getElementById('q-stimulus-img').value = q.gambarStimulusUrl;
  document.getElementById('q-teks-soal').value = q.teksSoal;
  document.getElementById('q-soal-img').value = q.gambarSoalUrl;
  document.getElementById('q-opt-a').value = q.pilihanA || '';
  document.getElementById('q-opt-b').value = q.pilihanB || '';
  document.getElementById('q-opt-c').value = q.pilihanC || '';
  document.getElementById('q-opt-d').value = q.pilihanD || '';
  document.getElementById('q-opt-e').value = q.pilihanE || '';
  document.getElementById('q-pembahasan').value = q.pembahasan;

  const keys = q.kunciJawaban ? q.kunciJawaban.split(',').map(s => s.trim()) : [];
  onQuestionTypeChange(keys);
  updateLivePreview();

  document.getElementById('question-form-title').innerHTML =
    `<span class="w-2.5 h-2.5 rounded-full bg-[#dd5b00]"></span><span>Edit Soal Nomor ${q.nomorSoal} (${escapeHtml(q.idSoal)})</span>`;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

export async function handleSaveQuestion(e) {
  e.preventDefault();
  const jenis = document.getElementById('q-jenis').value;
  const kunciArr = getSelectedKunciArray();

  if (kunciArr.length === 0) {
    showToast('Pilih minimal satu kunci jawaban.', 'warning');
    return;
  }
  if (jenis === 'Pilihan Ganda' && kunciArr.length > 1) {
    showToast('Pilihan Ganda tunggal hanya boleh memiliki 1 kunci jawaban.', 'warning');
    return;
  }
  if (jenis === 'Pilihan Ganda Kompleks' && kunciArr.length < 2) {
    showToast('Pilihan Ganda Kompleks minimal memiliki 2 kunci jawaban.', 'warning');
    return;
  }

  const payload = {
    idSoal: document.getElementById('q-id-soal').value,
    idUjian: APP_STATE.selectedExamId,
    nomorSoal: Number(document.getElementById('q-nomor').value),
    jenisSoal: jenis,
    teksStimulus: document.getElementById('q-stimulus-text').value,
    gambarStimulusUrl: document.getElementById('q-stimulus-img').value.trim(),
    teksSoal: document.getElementById('q-teks-soal').value,
    gambarSoalUrl: document.getElementById('q-soal-img').value.trim(),
    pilihanA: document.getElementById('q-opt-a').value,
    pilihanB: document.getElementById('q-opt-b').value,
    pilihanC: document.getElementById('q-opt-c').value,
    pilihanD: document.getElementById('q-opt-d').value,
    pilihanE: document.getElementById('q-opt-e').value,
    kunciJawaban: kunciArr.join(','),
    pembahasan: document.getElementById('q-pembahasan').value,
    bobot: Number(document.getElementById('q-bobot').value)
  };

  showLoader('Menyimpan soal ke database...');
  try {
    const res = await runServer('saveSingleQuestion', APP_STATE.token, payload, APP_STATE.selectedExamId);
    if (!res.success) {
      hideLoader();
      showToast(res.message, 'error');
      return;
    }
    await loadAdminDashboard(true);
    hideLoader();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menyimpan soal: ' + err.message, 'error');
  }
}

export async function handleDeleteQuestion(idSoal, nomorSoal) {
  if (!confirm(`Hapus Soal Nomor ${nomorSoal} (${idSoal}) secara permanen?`)) return;
  showLoader('Menghapus soal...');
  try {
    const res = await runServer('deleteSingleQuestion', APP_STATE.token, idSoal, APP_STATE.selectedExamId);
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
    showToast('Gagal menghapus soal: ' + err.message, 'error');
  }
}

export async function handleBatchDeleteQuestions(deleteAll) {
  const totalCount = APP_STATE.adminData.questions.length;
  if (totalCount === 0) {
    showToast('Tidak ada soal untuk dihapus.', 'info');
    return;
  }

  const selectedIds = deleteAll ? [] : getCheckedValues('q-row-check');
  if (!deleteAll && selectedIds.length === 0) {
    showToast('Centang minimal satu soal terlebih dahulu.', 'warning');
    return;
  }

  if (!deleteAll) {
    if (!confirm(`Hapus ${selectedIds.length} butir soal terpilih secara permanen?`)) return;
  } else if (!confirmDestructiveAction(true, 'butir soal', totalCount)) {
    showToast('Penghapusan seluruh soal dibatalkan.', 'info');
    return;
  }

  showLoader('Menghapus data soal...');
  try {
    const res = await runServer('deleteQuestionsBatch', APP_STATE.token, selectedIds, Boolean(deleteAll), APP_STATE.selectedExamId);
    await loadAdminDashboard(false);
    hideLoader();
    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal menghapus soal: ' + err.message, 'error');
  }
}

export function renderAdminQuestionsTable() {
  const list = APP_STATE.adminData.questions;
  document.getElementById('admin-total-questions').textContent = list.length;
  const tbody = document.getElementById('admin-questions-tbody');

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="py-10 text-center text-[#615d59]">Belum ada butir soal tersimpan pada mata kuliah ini.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(q => {
    const isKompleks = q.jenisSoal === 'Pilihan Ganda Kompleks';
    return `
      <tr class="hover:bg-[#f6f5f4]/70 align-top transition-colors">
        <td class="py-3.5 px-4">
          <input type="checkbox" class="q-row-check w-4 h-4 rounded accent-[#0075de]" value="${escapeHtml(q.idSoal)}" />
        </td>
        <td class="py-3.5 px-4 font-semibold text-[#000000]">${q.nomorSoal}</td>
        <td class="py-3.5 px-4">
          <span class="text-[12px] font-mono text-[#615d59] block">${escapeHtml(q.idSoal)}</span>
          <span class="notion-pill inline-block mt-1 px-2.5 py-0.5 bg-[#f6f5f4] border border-[#e6e6e6] ${isKompleks ? 'text-[#0075de]' : 'text-[#31302e]'}">
            ${escapeHtml(q.jenisSoal)}
          </span>
        </td>
        <td class="py-3.5 px-4 max-w-md">
          <p class="text-[#000000] line-clamp-2">${escapeHtml(q.teksSoal)}</p>
          <div class="text-[12px] text-[#615d59] mt-1 flex gap-3">
            ${q.teksStimulus || q.gambarStimulusUrl ? '<span class="inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-[#62aef0]"></span> Ada Stimulus</span>' : ''}
            ${q.gambarSoalUrl ? '<span class="inline-flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-[#2a9d99]"></span> Gambar Soal</span>' : ''}
          </div>
        </td>
        <td class="py-3.5 px-4">
          <span class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#0075de] border border-[#e6e6e6]">${escapeHtml(q.kunciJawaban)}</span>
        </td>
        <td class="py-3.5 px-4 font-medium text-[#31302e]">${q.bobot}</td>
        <td class="py-3.5 px-4 text-right whitespace-nowrap space-x-1.5">
          <button type="button" onclick="editQuestionInForm('${escapeHtml(q.idSoal)}')"
            class="notion-btn-utility inline-flex items-center gap-1.5">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#615d59] shrink-0" aria-hidden="true"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" /> <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" /></svg> Edit
          </button>
          <button type="button" onclick="handleDeleteQuestion('${escapeHtml(q.idSoal)}', ${q.nomorSoal})"
            aria-label="Hapus soal ${q.nomorSoal}"
            class="notion-btn-utility text-[#793400] hover:bg-[#dd5b00]/10">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-3.5 h-3.5 text-[#dd5b00] shrink-0" aria-hidden="true"><path d="M10 11v6" /> <path d="M14 11v6" /> <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /> <path d="M3 6h18" /> <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" /></svg>
          </button>
        </td>
      </tr>
    `;
  }).join('');
}
