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
  ensureAikenImportUi();
  ensureQuestionBankPrintUi();
  ensureBatchDeleteDropdownUi('questions');
  const list = APP_STATE.adminData.questions || [];
  const totalEl = document.getElementById('admin-total-questions');
  if (totalEl) totalEl.textContent = list.length;
  const tabBadgeEl = document.getElementById('questions-tab-badge');
  if (tabBadgeEl) tabBadgeEl.textContent = list.length;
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

// =========================================================================
// B. IMPOR SOAL CEPAT VIA PASTE TEKS (FORMAT AIKEN + LIVE PREVIEW)
// =========================================================================
let AIKEN_PARSED_VALID_ROWS = [];
let AIKEN_PARSE_TIMER = null;

const AIKEN_SAMPLE_TEXT = `1. Titik akupunktur yang terletak 3 cun di bawah ST35 (Dubi), satu jari lateral dari krista anterior tibia, dan berfungsi memperkuat Qi Limpa serta Lambung adalah...
A. ST36 (Zusanli)
B. SP6 (Sanyinjiao)
C. LI4 (Hegu)
D. LR3 (Taichong)
E. GB34 (Yanglingquan)
ANSWER: A
PEMBAHASAN: ST36 (Zusanli) adalah titik He-Sea meridian Lambung yang menjadi titik utama tonifikasi Qi dan darah.

2. Manakah di bawah ini yang termasuk dalam lima elemen (Wu Xing) pada sistem organ Zang-Fu?
A. Kayu (Hati / Kandung Empedu)
B. Api (Jantung / Usus Kecil)
C. Angin (Paru / Usus Besar)
D. Tanah (Limpa / Lambung)
E. Dingin (Ginjal / Kandung Kemih)
ANSWER: A, B, D
PEMBAHASAN: Lima elemen Wu Xing terdiri atas Kayu, Api, Tanah, Logam, dan Air (Angin dan Dingin adalah faktor patogen luar).`;

export function ensureAikenImportUi() {
  // 1. Sisipkan tombol "Paste Format Aiken" di sebelah tombol Import Excel pada panel Bank Soal
  const panelQuestions = document.getElementById('admin-panel-questions');
  if (panelQuestions && !document.getElementById('btn-open-aiken-modal')) {
    const excelBtnOrInput = panelQuestions.querySelector('[onclick*="downloadExcelTemplate"], [onchange*="handleExcelImport"]');
    const toolbarContainer = excelBtnOrInput ? excelBtnOrInput.parentElement : null;
    if (toolbarContainer) {
      const aikenBtn = document.createElement('button');
      aikenBtn.type = 'button';
      aikenBtn.id = 'btn-open-aiken-modal';
      aikenBtn.onclick = openAikenImportModal;
      aikenBtn.className = 'notion-btn-utility inline-flex items-center gap-1.5 font-medium text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1]';
      aikenBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/><path d="M9 12h6"/><path d="M9 16h4"/></svg>
        <span>Paste Format Aiken</span>
      `;
      toolbarContainer.appendChild(aikenBtn);
    }
  }

  // 2. Sisipkan modal Aiken ke document.body jika belum ada
  if (!document.getElementById('modal-aiken-import')) {
    const modalWrapper = document.createElement('div');
    modalWrapper.innerHTML = `
      <div id="modal-aiken-import" onclick="if(event.target === this) closeAikenImportModal()"
        class="hidden fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
        <div class="notion-modal max-w-5xl w-full max-h-[92vh] flex flex-col overflow-hidden bg-white">
          <!-- Header Modal -->
          <div class="px-6 py-4 bg-white border-b border-[#e6e6e6] flex items-start justify-between gap-4 shrink-0">
            <div>
              <div class="flex items-center gap-2">
                <span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span>
                <h3 class="notion-title text-[#000000]">Impor Soal Cepat — Paste Format Aiken</h3>
              </div>
              <p id="aiken-modal-subtitle" class="text-[13px] text-[#615d59] mt-0.5">
                Tempel naskah soal berformat Aiken dari Word / Notepad untuk divalidasi dan diimpor sekaligus.
              </p>
            </div>
            <button type="button" onclick="closeAikenImportModal()"
              class="notion-btn-utility px-2.5 py-1.5 text-[13px] shrink-0">Tutup</button>
          </div>

          <!-- Body Split: Input Teks & Live Preview -->
          <div class="flex-1 overflow-y-auto p-6 grid grid-cols-1 lg:grid-cols-2 gap-5">
            <!-- Kolom Kiri: Area Paste Teks -->
            <div class="flex flex-col space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <label for="aiken-raw-input" class="notion-eyebrow uppercase text-[#31302e]">
                  Naskah Soal Format Aiken
                </label>
                <button type="button" onclick="fillSampleAikenText()"
                  class="text-[12px] font-medium text-[#0075de] hover:underline">
                  Muat Contoh Format
                </button>
              </div>

              <textarea id="aiken-raw-input" rows="13" oninput="scheduleAikenParse()"
                placeholder="Pertanyaan soal nomor 1...&#10;A. Pilihan pertama&#10;B. Pilihan kedua&#10;C. Pilihan ketiga&#10;D. Pilihan keempat&#10;E. Pilihan kelima&#10;ANSWER: A&#10;&#10;Pertanyaan soal nomor 2..."
                class="notion-input w-full p-3 font-mono text-[13px] leading-relaxed flex-1 resize-y"></textarea>

              <div class="grid grid-cols-2 gap-3 bg-[#f6f5f4] border border-[#e6e6e6] rounded-[8px] p-3">
                <div>
                  <label for="aiken-start-number" class="block text-[11px] font-semibold uppercase text-[#615d59] mb-1">
                    Mulai Nomor Soal
                  </label>
                  <input type="number" id="aiken-start-number" min="1" value="1" oninput="scheduleAikenParse()"
                    class="notion-input w-full px-2.5 py-1.5 text-[13px] bg-white" />
                </div>
                <div>
                  <label for="aiken-default-weight" class="block text-[11px] font-semibold uppercase text-[#615d59] mb-1">
                    Bobot Default per Soal
                  </label>
                  <input type="number" id="aiken-default-weight" min="1" value="10" oninput="scheduleAikenParse()"
                    class="notion-input w-full px-2.5 py-1.5 text-[13px] bg-white" />
                </div>
              </div>

              <p class="text-[12px] text-[#615d59] leading-relaxed">
                <strong>Aturan Format:</strong> Pisahkan antarsoal dengan minimal 1 baris kosong. Opsi diawali <code>A.</code> s/d <code>E.</code> (atau <code>A)</code>), diikuti baris <code>ANSWER: X</code> (gunakan <code>ANSWER: A, C</code> untuk Pilihan Ganda Kompleks).
              </p>
            </div>

            <!-- Kolom Kanan: Live Preview & Validasi -->
            <div class="flex flex-col space-y-3 min-h-[320px]">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="notion-eyebrow uppercase text-[#31302e]">Pratinjau &amp; Validasi Otomatis</span>
                <div class="flex items-center gap-2 text-[12px]">
                  <span id="aiken-valid-badge" class="notion-pill px-2.5 py-0.5 bg-[#f6f5f4] text-[#000000] border border-[#e6e6e6] inline-flex items-center gap-1.5">
                    <span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> 0 Valid
                  </span>
                  <span id="aiken-error-badge" class="hidden notion-pill px-2.5 py-0.5 bg-[#dd5b00]/10 text-[#793400] border border-[#dd5b00]/30 inline-flex items-center gap-1.5">
                    <span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> 0 Error
                  </span>
                </div>
              </div>

              <div id="aiken-preview-list"
                class="flex-1 overflow-y-auto max-h-[430px] border border-[#e6e6e6] rounded-[10px] bg-[#f6f5f4]/60 p-3.5 space-y-3">
                <div class="h-full min-h-[260px] flex items-center justify-center text-center text-[13px] text-[#615d59] p-4">
                  Tempel teks soal di kolom sebelah kiri untuk melihat pratinjau otomatis sebelum diimpor.
                </div>
              </div>
            </div>
          </div>

          <!-- Footer Modal -->
          <div class="px-6 py-3.5 bg-[#f6f5f4] border-t border-[#e6e6e6] flex flex-wrap items-center justify-between gap-3 shrink-0">
            <span id="aiken-footer-hint" class="text-[12px] text-[#615d59]">
              Hanya butir soal berstatus valid yang akan disimpan ke bank soal.
            </span>
            <div class="flex items-center gap-2.5">
              <button type="button" onclick="closeAikenImportModal()" class="notion-btn-secondary">
                Batal
              </button>
              <button type="button" id="btn-submit-aiken-import" onclick="handleImportAikenQuestions()" disabled
                class="notion-btn-primary disabled:opacity-40 disabled:cursor-not-allowed">
                Impor 0 Soal Valid
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(modalWrapper.firstElementChild);
  }
}

export function openAikenImportModal() {
  ensureAikenImportUi();
  const cfg = APP_STATE.adminData.config || {};
  const existingNums = (APP_STATE.adminData.questions || []).map(q => Number(q.nomorSoal) || 0);
  const nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : 1;

  document.getElementById('aiken-modal-subtitle').textContent =
    `Target Mata Kuliah: [${cfg.kodeUjian || 'MK'}] ${cfg.namaMapel || 'Mata Kuliah Aktif'}`;
  document.getElementById('aiken-start-number').value = nextNum;
  document.getElementById('aiken-raw-input').value = '';
  AIKEN_PARSED_VALID_ROWS = [];
  parseAndPreviewAikenInput();
  document.getElementById('modal-aiken-import').classList.remove('hidden');
}

export function closeAikenImportModal() {
  const modal = document.getElementById('modal-aiken-import');
  if (modal) modal.classList.add('hidden');
}

export function fillSampleAikenText() {
  const inputEl = document.getElementById('aiken-raw-input');
  if (!inputEl) return;
  inputEl.value = AIKEN_SAMPLE_TEXT;
  parseAndPreviewAikenInput();
}

export function scheduleAikenParse() {
  if (AIKEN_PARSE_TIMER) clearTimeout(AIKEN_PARSE_TIMER);
  AIKEN_PARSE_TIMER = setTimeout(parseAndPreviewAikenInput, 120);
}

function parseAikenBlocks(rawText, startNum, defaultWeight) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const rawBlocks = normalized.split(/\n\s*\n+/).map(b => b.trim()).filter(Boolean);
  const results = [];

  rawBlocks.forEach((block, idx) => {
    const nomorSoal = startNum + idx;
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const stemLines = [];
    const options = { A: '', B: '', C: '', D: '', E: '' };
    let answerRaw = '';
    let pembahasan = '';
    let bobot = defaultWeight;
    let currentOptionKey = '';

    lines.forEach(line => {
      const ansMatch = line.match(/^(?:ANSWER|KUNCI(?:\s+JAWABAN)?)\s*:\s*(.+)$/i);
      if (ansMatch) {
        answerRaw = ansMatch[1].trim();
        currentOptionKey = '';
        return;
      }

      const pembMatch = line.match(/^(?:PEMBAHASAN|EXPLANATION)\s*:\s*(.+)$/i);
      if (pembMatch) {
        pembahasan = pembMatch[1].trim();
        currentOptionKey = '';
        return;
      }

      const bobotMatch = line.match(/^(?:BOBOT|SCORE)\s*:\s*(\d+(?:\.\d+)?)$/i);
      if (bobotMatch) {
        bobot = Number(bobotMatch[1]) || defaultWeight;
        currentOptionKey = '';
        return;
      }

      const optMatch = line.match(/^([A-Ea-e])[.)]\s+(.+)$/);
      if (optMatch) {
        const key = optMatch[1].toUpperCase();
        options[key] = optMatch[2].trim();
        currentOptionKey = key;
        return;
      }

      if (currentOptionKey) {
        options[currentOptionKey] += ' ' + line;
      } else {
        stemLines.push(line);
      }
    });

    // Bersihkan nomor urut bawaan di awal pertanyaan jika ada (misal "1. " atau "1) ")
    let teksSoal = stemLines.join('\n').trim();
    teksSoal = teksSoal.replace(/^(?:No\.?\s*)?\d+[.)]\s+/i, '').trim();

    const answerKeys = Array.from(
      new Set(
        answerRaw
          .toUpperCase()
          .split(/[\s,;]+/)
          .map(s => s.trim())
          .filter(Boolean)
      )
    ).sort();

    const errors = [];
    if (!teksSoal) {
      errors.push('Teks pertanyaan kosong.');
    }
    if (!options.A || !options.B) {
      errors.push('Minimal harus terdapat pilihan A dan B.');
    }
    if (answerKeys.length === 0) {
      errors.push('Baris "ANSWER: ..." tidak ditemukan.');
    } else {
      const invalidLetters = answerKeys.filter(k => !['A', 'B', 'C', 'D', 'E'].includes(k));
      if (invalidLetters.length > 0) {
        errors.push(`Kunci jawaban tidak valid (${invalidLetters.join(', ')}). Gunakan huruf A–E.`);
      } else {
        const emptyTargetOpts = answerKeys.filter(k => !options[k]);
        if (emptyTargetOpts.length > 0) {
          errors.push(`Kunci "${emptyTargetOpts.join(', ')}" merujuk pada pilihan yang kosong.`);
        }
      }
    }

    const jenisSoal = answerKeys.length > 1 ? 'Pilihan Ganda Kompleks' : 'Pilihan Ganda';

    results.push({
      isValid: errors.length === 0,
      errors,
      nomorSoal,
      jenisSoal,
      teksSoal,
      options,
      kunciJawaban: answerKeys.join(','),
      pembahasan,
      bobot,
      rowPayload: {
        Nomor_Soal: nomorSoal,
        Jenis_Soal: jenisSoal,
        Teks_Stimulus: '',
        Gambar_Stimulus_URL: '',
        Teks_Soal: teksSoal,
        Gambar_Soal_URL: '',
        Pilihan_A: options.A,
        Pilihan_B: options.B,
        Pilihan_C: options.C,
        Pilihan_D: options.D,
        Pilihan_E: options.E,
        Kunci_Jawaban: answerKeys.join(','),
        Pembahasan: pembahasan,
        Bobot: bobot
      }
    });
  });

  return results;
}

export function parseAndPreviewAikenInput() {
  const rawInput = document.getElementById('aiken-raw-input');
  const previewList = document.getElementById('aiken-preview-list');
  const validBadge = document.getElementById('aiken-valid-badge');
  const errorBadge = document.getElementById('aiken-error-badge');
  const submitBtn = document.getElementById('btn-submit-aiken-import');
  if (!rawInput || !previewList) return;

  const startNum = Math.max(1, Number(document.getElementById('aiken-start-number')?.value || 1));
  const defaultWeight = Math.max(1, Number(document.getElementById('aiken-default-weight')?.value || 10));
  const parsed = parseAikenBlocks(rawInput.value, startNum, defaultWeight);

  const validItems = parsed.filter(item => item.isValid);
  const errorItems = parsed.filter(item => !item.isValid);
  AIKEN_PARSED_VALID_ROWS = validItems.map(item => item.rowPayload);

  validBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-[#1aae39]"></span> ${validItems.length} Valid`;
  if (errorItems.length > 0) {
    errorBadge.classList.remove('hidden');
    errorBadge.innerHTML = `<span class="w-2 h-2 rounded-full bg-[#dd5b00]"></span> ${errorItems.length} Error`;
  } else {
    errorBadge.classList.add('hidden');
  }

  submitBtn.disabled = validItems.length === 0;
  submitBtn.textContent = `Impor ${validItems.length} Soal Valid`;

  if (parsed.length === 0) {
    previewList.innerHTML = `
      <div class="h-full min-h-[260px] flex items-center justify-center text-center text-[13px] text-[#615d59] p-4">
        Tempel teks soal di kolom sebelah kiri untuk melihat pratinjau otomatis sebelum diimpor.
      </div>
    `;
    return;
  }

  previewList.innerHTML = parsed.map(item => {
    if (!item.isValid) {
      return `
        <div class="p-3.5 rounded-[8px] border border-[#dd5b00]/40 bg-[#dd5b00]/[0.06] space-y-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[13px] font-semibold text-[#793400]">Blok Soal #${item.nomorSoal} — Format Perlu Diperbaiki</span>
            <span class="notion-pill px-2 py-0.5 bg-white text-[#793400] border border-[#dd5b00]/30">Error</span>
          </div>
          <p class="text-[13px] text-[#31302e] line-clamp-2">${escapeHtml(item.teksSoal || '(Teks pertanyaan tidak terbaca)')}</p>
          <ul class="list-disc list-inside text-[12px] text-[#793400] space-y-0.5">
            ${item.errors.map(err => `<li>${escapeHtml(err)}</li>`).join('')}
          </ul>
        </div>
      `;
    }

    const keysArr = item.kunciJawaban.split(',');
    const optHtml = ['A', 'B', 'C', 'D', 'E']
      .filter(k => item.options[k])
      .map(k => {
        const isKey = keysArr.includes(k);
        return `
          <div class="text-[12px] px-2.5 py-1 rounded-[6px] border ${isKey ? 'border-[#0075de] bg-[#0075de]/[0.06] font-semibold text-[#000000]' : 'border-[#e6e6e6] bg-white text-[#31302e]'}">
            <span>${k}.</span> ${escapeHtml(item.options[k])}
          </div>
        `;
      }).join('');

    return `
      <div class="p-3.5 rounded-[8px] border border-[#e6e6e6] bg-white space-y-2">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="text-[13px] font-semibold text-[#000000]">No. ${item.nomorSoal}</span>
            <span class="notion-pill px-2 py-0.5 bg-[#f6f5f4] text-[#31302e] border border-[#e6e6e6]">${escapeHtml(item.jenisSoal)}</span>
          </div>
          <span class="text-[12px] font-medium text-[#0075de]">Kunci: ${escapeHtml(item.kunciJawaban)} • Bobot: ${item.bobot}</span>
        </div>
        <p class="text-[13px] text-[#000000] leading-snug">${escapeHtml(item.teksSoal)}</p>
        <div class="grid grid-cols-1 gap-1">${optHtml}</div>
        ${item.pembahasan ? `<p class="text-[12px] text-[#615d59] bg-[#f6f5f4] px-2.5 py-1.5 rounded-[6px]"><strong>Pembahasan:</strong> ${escapeHtml(item.pembahasan)}</p>` : ''}
      </div>
    `;
  }).join('');
}

export async function handleImportAikenQuestions() {
  if (!Array.isArray(AIKEN_PARSED_VALID_ROWS) || AIKEN_PARSED_VALID_ROWS.length === 0) {
    showToast('Tidak ada soal berformat valid untuk diimpor.', 'warning');
    return;
  }

  const totalToImport = AIKEN_PARSED_VALID_ROWS.length;
  showLoader(`Mengimpor ${totalToImport} butir soal Aiken ke bank soal...`);

  try {
    const res = await runServer('importQuestionsBatch', APP_STATE.token, AIKEN_PARSED_VALID_ROWS, APP_STATE.selectedExamId);
    await loadAdminDashboard(true);
    hideLoader();

    if (!res.success) {
      showToast(res.message, 'error');
      return;
    }

    closeAikenImportModal();
    showToast(res.message, 'success');
  } catch (err) {
    hideLoader();
    showToast('Gagal mengimpor soal Aiken: ' + err.message, 'error');
  }
}

window.openAikenImportModal = openAikenImportModal;
window.closeAikenImportModal = closeAikenImportModal;
window.fillSampleAikenText = fillSampleAikenText;
window.scheduleAikenParse = scheduleAikenParse;
window.handleImportAikenQuestions = handleImportAikenQuestions;

// =========================================================================
// C. CETAK NASKAH SOAL, KUNCI JAWABAN & PAKET SUSULAN (FORMAT A4 - FASE 4)
// =========================================================================
export function ensureQuestionBankPrintUi() {
  const panelQuestions = document.getElementById('admin-panel-questions');
  if (panelQuestions && !document.getElementById('btn-open-print-questions-modal')) {
    const aikenBtn = document.getElementById('btn-open-aiken-modal');
    const excelBtnOrInput = panelQuestions.querySelector('[onclick*="downloadExcelTemplate"], [onchange*="handleExcelImport"]');
    const toolbarContainer = aikenBtn ? aikenBtn.parentElement : (excelBtnOrInput ? excelBtnOrInput.parentElement : null);

    if (toolbarContainer) {
      const printBtn = document.createElement('button');
      printBtn.type = 'button';
      printBtn.id = 'btn-open-print-questions-modal';
      printBtn.onclick = openPrintQuestionsModal;
      printBtn.className = 'notion-btn-utility inline-flex items-center gap-1.5 font-medium text-[#0075de] border-[#0075de]/30 bg-[#0075de]/[0.04] hover:bg-[#0075de]/[0.1]';
      printBtn.innerHTML = `
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true">
          <polyline points="6 9 6 2 18 2 18 9"/>
          <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/>
          <rect width="12" height="8" x="6" y="14"/>
        </svg>
        <span>Cetak Naskah &amp; Kunci</span>
      `;
      toolbarContainer.appendChild(printBtn);
    }
  }

  if (!document.getElementById('modal-print-questions')) {
    const modalWrap = document.createElement('div');
    modalWrap.innerHTML = `
      <div id="modal-print-questions" onclick="if(event.target === this) closePrintQuestionsModal()"
        class="hidden fixed inset-0 bg-black/40 backdrop-blur-xs z-50 flex items-center justify-center p-4">
        <div class="notion-modal max-w-xl w-full p-6 space-y-5 bg-white">
          <div class="flex items-center justify-between border-b border-[#e6e6e6] pb-3.5">
            <h3 class="notion-title text-[#000000] flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full bg-[#0075de]"></span>
              <span>Cetak Naskah Soal &amp; Kunci Jawaban (A4)</span>
            </h3>
            <button type="button" onclick="closePrintQuestionsModal()"
              class="notion-btn-utility px-2.5 py-1 text-[13px]">Tutup</button>
          </div>

          <form onsubmit="executePrintQuestionBank(event)" class="space-y-4">
            <div>
              <label for="print-q-mode" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                Jenis Dokumen Cetak
              </label>
              <select id="print-q-mode" onchange="togglePrintQuestionOptions()" class="notion-input w-full px-3 py-2">
                <option value="student">Naskah Soal Ujian (Versi Peserta — Tanpa Kunci)</option>
                <option value="teacher">Master Naskah &amp; Kunci Jawaban (Versi Dosen)</option>
                <option value="key_only">Lembar Kunci Jawaban &amp; Kisi-Kisi Ringkas</option>
              </select>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="print-q-scope" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Cakupan Butir Soal
                </label>
                <select id="print-q-scope" class="notion-input w-full px-3 py-2">
                  <option value="all">Semua Soal di Bank Soal</option>
                  <option value="checked">Hanya Soal yang Dicentang</option>
                </select>
              </div>

              <div>
                <label for="print-q-order" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Urutan Nomor Soal
                </label>
                <select id="print-q-order" onchange="onPrintQuestionOrderChange()" class="notion-input w-full px-3 py-2">
                  <option value="original">Urutan Nomor Asli</option>
                  <option value="shuffle">Acak Urutan (Paket Susulan / B)</option>
                </select>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label for="print-q-packet-label" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Label Paket Naskah
                </label>
                <input type="text" id="print-q-packet-label" value="PAKET A (UTAMA)"
                  placeholder="Contoh: PAKET A / PAKET SUSULAN"
                  class="notion-input w-full px-3 py-2" />
              </div>

              <div id="wrap-print-q-layout">
                <label for="print-q-layout" class="block notion-eyebrow uppercase text-[#31302e] mb-1.5">
                  Tata Letak Halaman
                </label>
                <select id="print-q-layout" class="notion-input w-full px-3 py-2">
                  <option value="1col">1 Kolom Standar (Direkomendasikan untuk Tabel/Kasus)</option>
                  <option value="2col">2 Kolom Koran (Hemat Kertas untuk Soal Singkat)</option>
                </select>
              </div>
            </div>

            <div class="bg-[#f6f5f4] border border-[#e6e6e6] rounded-[8px] p-3.5 space-y-2">
              <label id="wrap-opt-ljk" class="flex items-center gap-2.5 text-[13px] text-[#000000] cursor-pointer">
                <input type="checkbox" id="print-q-show-ljk" checked class="w-4 h-4 accent-[#0075de]" />
                <span>Sertakan Lembar Jawaban Peserta (tabel isian) di akhir naskah</span>
              </label>

              <label id="wrap-opt-pembahasan" class="hidden flex items-center gap-2.5 text-[13px] text-[#000000] cursor-pointer">
                <input type="checkbox" id="print-q-show-pembahasan" checked class="w-4 h-4 accent-[#0075de]" />
                <span>Tampilkan Pembahasan &amp; Indikator Psikometri (P, D, Status Butir)</span>
              </label>
            </div>

            <div class="flex items-center justify-end gap-2.5 pt-2">
              <button type="button" onclick="closePrintQuestionsModal()" class="notion-btn-secondary">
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

export function openPrintQuestionsModal() {
  ensureQuestionBankPrintUi();
  const questions = APP_STATE.adminData.questions || [];
  if (questions.length === 0) {
    showToast('Belum ada butir soal di bank soal untuk dicetak.', 'warning');
    return;
  }

  const checkedIds = getCheckedValues('q-row-check');
  const scopeSelect = document.getElementById('print-q-scope');
  scopeSelect.options[0].text = `Semua Soal di Bank Soal (${questions.length} butir)`;
  scopeSelect.options[1].text = `Hanya Soal yang Dicentang (${checkedIds.length} butir)`;
  scopeSelect.options[1].disabled = checkedIds.length === 0;
  scopeSelect.value = checkedIds.length > 0 ? 'checked' : 'all';

  togglePrintQuestionOptions();
  document.getElementById('modal-print-questions').classList.remove('hidden');
}

export function closePrintQuestionsModal() {
  const modal = document.getElementById('modal-print-questions');
  if (modal) modal.classList.add('hidden');
}

export function togglePrintQuestionOptions() {
  const mode = document.getElementById('print-q-mode')?.value || 'student';
  const ljkWrap = document.getElementById('wrap-opt-ljk');
  const pembWrap = document.getElementById('wrap-opt-pembahasan');
  const layoutWrap = document.getElementById('wrap-print-q-layout');

  if (mode === 'student') {
    ljkWrap?.classList.remove('hidden');
    pembWrap?.classList.add('hidden');
    layoutWrap?.classList.remove('hidden');
  } else if (mode === 'teacher') {
    ljkWrap?.classList.add('hidden');
    pembWrap?.classList.remove('hidden');
    layoutWrap?.classList.remove('hidden');
  } else {
    ljkWrap?.classList.add('hidden');
    pembWrap?.classList.remove('hidden');
    layoutWrap?.classList.add('hidden');
  }
}

export function onPrintQuestionOrderChange() {
  const order = document.getElementById('print-q-order')?.value;
  const labelInput = document.getElementById('print-q-packet-label');
  if (!labelInput) return;

  if (order === 'shuffle' && labelInput.value.trim() === 'PAKET A (UTAMA)') {
    labelInput.value = 'PAKET B (SUSULAN / ACAK)';
  } else if (order === 'original' && labelInput.value.trim() === 'PAKET B (SUSULAN / ACAK)') {
    labelInput.value = 'PAKET A (UTAMA)';
  }
}

function shuffleQuestionsCopy(arr) {
  const copy = arr.slice();
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function executePrintQuestionBank(e) {
  if (e) e.preventDefault();

  const allQuestions = (APP_STATE.adminData.questions || []).slice().sort((a, b) => a.nomorSoal - b.nomorSoal);
  const mode = document.getElementById('print-q-mode').value;
  const scope = document.getElementById('print-q-scope').value;
  const order = document.getElementById('print-q-order').value;
  const packetLabel = document.getElementById('print-q-packet-label').value.trim() || 'PAKET A';
  const layout = document.getElementById('print-q-layout').value;
  const showLjk = Boolean(document.getElementById('print-q-show-ljk')?.checked);
  const showPembahasan = Boolean(document.getElementById('print-q-show-pembahasan')?.checked);

  let selectedQuestions = allQuestions;
  if (scope === 'checked') {
    const checkedSet = new Set(getCheckedValues('q-row-check'));
    selectedQuestions = allQuestions.filter(q => checkedSet.has(q.idSoal));
  }

  if (selectedQuestions.length === 0) {
    showToast('Tidak ada butir soal yang dipilih untuk dicetak.', 'warning');
    return;
  }

  if (order === 'shuffle') {
    selectedQuestions = shuffleQuestionsCopy(selectedQuestions);
  }

  const cfg = APP_STATE.adminData.config || {};
  const analysisItems = (APP_STATE.adminData.analysis && Array.isArray(APP_STATE.adminData.analysis.items))
    ? APP_STATE.adminData.analysis.items
    : [];
  const analysisMap = new Map(analysisItems.map(it => [it.idSoal, it]));

  const totalBobot = selectedQuestions.reduce((sum, q) => sum + (Number(q.bobot) || 0), 0);
  const hasComplex = selectedQuestions.some(q => q.jenisSoal === 'Pilihan Ganda Kompleks');
  const isTeacherOrKey = mode === 'teacher' || mode === 'key_only';

  let docSubtitle = 'NASKAH SOAL UJIAN';
  if (mode === 'teacher') docSubtitle = 'MASTER NASKAH & KUNCI JAWABAN (DOKUMEN DOSEN)';
  if (mode === 'key_only') docSubtitle = 'LEMBAR KUNCI JAWABAN & KISI-KISI RINGKAS';

  let mainContentHtml = '';

  if (mode === 'key_only') {
    const tableRows = selectedQuestions.map((q, idx) => {
      const printNo = idx + 1;
      const aItem = analysisMap.get(q.idSoal);
      const pVal = aItem && typeof aItem.tingkatKesukaran === 'number' ? aItem.tingkatKesukaran.toFixed(2) : '-';
      const dVal = aItem && typeof aItem.dayaPembeda === 'number' ? aItem.dayaPembeda.toFixed(2) : '-';
      const statusVal = aItem ? (aItem.statusButir || '-') : '-';
      const shortStem = String(q.teksSoal || '').replace(/\s+/g, ' ').slice(0, 115);

      return `
        <tr>
          <td class="c"><strong>${printNo}</strong></td>
          <td class="c mono">${escapeHtml(q.idSoal)}<br><small>(Asli #${q.nomorSoal})</small></td>
          <td class="c">${q.jenisSoal === 'Pilihan Ganda Kompleks' ? 'PG Kompleks' : 'PG Tunggal'}</td>
          <td class="c"><strong>${escapeHtml(q.kunciJawaban || '-')}</strong></td>
          <td class="c">${Number(q.bobot) || 0}</td>
          <td>
            <div>${escapeHtml(shortStem)}${String(q.teksSoal || '').length > 115 ? '...' : ''}</div>
            ${showPembahasan && q.pembahasan ? `<div class="note-mini"><em>Pembahasan:</em> ${escapeHtml(q.pembahasan)}</div>` : ''}
          </td>
          ${showPembahasan ? `<td class="c"><small>P: ${pVal} | D: ${dVal}<br><strong>${escapeHtml(statusVal)}</strong></small></td>` : ''}
        </tr>
      `;
    }).join('');

    mainContentHtml = `
      <table class="summary-table">
        <thead>
          <tr>
            <th style="width: 10mm;">No</th>
            <th style="width: 24mm;">ID / No. Asli</th>
            <th style="width: 24mm;">Tipe</th>
            <th style="width: 22mm;">Kunci</th>
            <th style="width: 15mm;">Bobot</th>
            <th>Ringkasan Pokok Soal</th>
            ${showPembahasan ? '<th style="width: 34mm;">Psikometri</th>' : ''}
          </tr>
        </thead>
        <tbody>
          ${tableRows}
        </tbody>
        <tfoot>
          <tr>
            <th colspan="4" style="text-align:right;">TOTAL BOBOT SKOR</th>
            <th class="c">${totalBobot}</th>
            <th colspan="${showPembahasan ? 2 : 1}">Jumlah Butir: ${selectedQuestions.length} Soal</th>
          </tr>
        </tfoot>
      </table>
    `;
  } else {
    const questionsHtml = selectedQuestions.map((q, idx) => {
      const printNo = idx + 1;
      const isKompleks = q.jenisSoal === 'Pilihan Ganda Kompleks';
      const keysArr = String(q.kunciJawaban || '').toUpperCase().split(',').map(s => s.trim()).filter(Boolean);
      const aItem = analysisMap.get(q.idSoal);

      const stimHtml = (q.teksStimulus || q.gambarStimulusUrl) ? `
        <div class="stimulus-box">
          ${q.teksStimulus ? `<div class="stimulus-text">${sanitizeStimulusHtml(q.teksStimulus)}</div>` : ''}
          ${q.gambarStimulusUrl ? `<div class="img-wrap"><img src="${escapeHtml(q.gambarStimulusUrl)}" alt="Gambar Stimulus" onerror="this.style.display='none'" /></div>` : ''}
        </div>
      ` : '';

      const optsHtml = ['A', 'B', 'C', 'D', 'E']
        .filter(k => (q['pilihan' + k] && String(q['pilihan' + k]).trim()) || keysArr.includes(k))
        .map(k => {
          const isKey = mode === 'teacher' && keysArr.includes(k);
          const marker = isKompleks ? '☐' : '◯';
          return `
            <div class="opt-row ${isKey ? 'opt-key' : ''}">
              <span class="opt-marker">${isKey ? '✓' : marker}</span>
              <span class="opt-letter">${k}.</span>
              <span class="opt-text">${escapeHtml(q['pilihan' + k] || '')}</span>
            </div>
          `;
        }).join('');

      let teacherBoxHtml = '';
      if (mode === 'teacher') {
        const pStr = aItem && typeof aItem.tingkatKesukaran === 'number' ? `P = ${aItem.tingkatKesukaran.toFixed(3)} (${aItem.kategoriKesukaran})` : '';
        const dStr = aItem && typeof aItem.dayaPembeda === 'number' ? `D = ${aItem.dayaPembeda.toFixed(3)} (${aItem.kategoriDayaPembeda})` : '';
        const stStr = aItem && aItem.statusButir ? `Status: ${aItem.statusButir}` : '';
        const psychoLine = [pStr, dStr, stStr].filter(Boolean).join(' • ');

        teacherBoxHtml = `
          <div class="teacher-note">
            <div><strong>Kunci Jawaban: ${escapeHtml(q.kunciJawaban || '-')}</strong> &bull; Tipe: ${escapeHtml(q.jenisSoal)} &bull; Bobot: ${Number(q.bobot) || 0} &bull; ID: ${escapeHtml(q.idSoal)} (Asli #${q.nomorSoal})</div>
            ${showPembahasan && q.pembahasan ? `<div class="mt-1"><strong>Pembahasan:</strong> ${escapeHtml(q.pembahasan)}</div>` : ''}
            ${showPembahasan && psychoLine ? `<div class="mt-1 psycho-line"><strong>Analisis Butir:</strong> ${escapeHtml(psychoLine)}</div>` : ''}
          </div>
        `;
      }

      return `
        <div class="q-item">
          <div class="q-head">
            <span class="q-num">${printNo}.</span>
            <div class="q-body">
              ${isKompleks ? '<span class="complex-tag">[Pilihan Ganda Kompleks — Pilih lebih dari satu jawaban benar]</span>' : ''}
              ${stimHtml}
              <div class="q-stem">${escapeHtml(q.teksSoal || '')}</div>
              ${q.gambarSoalUrl ? `<div class="img-wrap"><img src="${escapeHtml(q.gambarSoalUrl)}" alt="Gambar Soal" onerror="this.style.display='none'" /></div>` : ''}
              <div class="opts-list">${optsHtml}</div>
              ${teacherBoxHtml}
            </div>
          </div>
        </div>
      `;
    }).join('');

    let ljkHtml = '';
    if (mode === 'student' && showLjk) {
      const ljkCells = selectedQuestions.map((q, idx) => `
        <div class="ljk-cell">
          <span class="ljk-no">${idx + 1}.</span>
          <span class="ljk-ans">${q.jenisSoal === 'Pilihan Ganda Kompleks' ? '[ ___ , ___ ]' : 'A &nbsp; B &nbsp; C &nbsp; D &nbsp; E'}</span>
        </div>
      `).join('');

      ljkHtml = `
        <div class="page-break">
          <div class="kop">
            <h1>LEMBAR JAWABAN PESERTA UJIAN</h1>
            <p>[${escapeHtml(cfg.kodeUjian || '-')}] ${escapeHtml(cfg.namaMapel || '-')} &bull; ${escapeHtml(packetLabel)}</p>
          </div>
          <table class="id-box">
            <tr>
              <td style="width:28mm;">Nama Mahasiswa</td><td>: ........................................................................</td>
              <td style="width:20mm;">Kelas</td><td>: ................................</td>
            </tr>
            <tr>
              <td>NIM</td><td>: ........................................................................</td>
              <td>Tanggal</td><td>: ................................</td>
            </tr>
          </table>
          <p class="ljk-guide">Lingkari huruf jawaban yang benar (atau tuliskan kombinasi huruf untuk soal Pilihan Ganda Kompleks):</p>
          <div class="ljk-grid">${ljkCells}</div>
        </div>
      `;
    }

    mainContentHtml = `
      <div class="questions-container ${layout === '2col' ? 'two-cols' : ''}">
        ${questionsHtml}
      </div>
      ${ljkHtml}
    `;
  }

  const printWin = window.open('', '_blank', 'width=1024,height=780');
  if (!printWin) {
    showToast('Pop-up diblokir browser. Izinkan pop-up untuk membuka pratinjau cetak.', 'warning');
    return;
  }

  printWin.document.open();
  printWin.document.write(`<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(docSubtitle)} - ${escapeHtml(cfg.kodeUjian || 'CBT')}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 14mm 15mm;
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
      font-size: 11pt;
      line-height: 1.42;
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
    .sheet {
      max-width: 210mm;
      margin: 14px auto;
      background: #ffffff;
      padding: 12mm 14mm;
      box-shadow: 0 2px 10px rgba(0,0,0,0.08);
    }
    .kop {
      text-align: center;
      border-bottom: 3px double #000000;
      padding-bottom: 2.5mm;
      margin-bottom: 4mm;
    }
    .kop h1 {
      margin: 0;
      font-size: 13.5pt;
      text-transform: uppercase;
    }
    .kop p {
      margin: 1mm 0 0;
      font-size: 10pt;
      font-weight: 700;
    }
    .meta-box {
      width: 100%;
      border-collapse: collapse;
      font-size: 10pt;
      margin-bottom: 3.5mm;
    }
    .meta-box td {
      border: 1px solid #000000;
      padding: 1.4mm 2.5mm;
    }
    .packet-badge {
      display: inline-block;
      border: 1.5px solid #000000;
      padding: 0.5mm 2.5mm;
      font-weight: 700;
      font-family: Arial, sans-serif;
      font-size: 9.5pt;
    }
    .id-box {
      width: 100%;
      border-collapse: collapse;
      font-size: 10pt;
      margin-bottom: 3.5mm;
    }
    .id-box td {
      border: 1px solid #000000;
      padding: 1.6mm 2.5mm;
    }
    .rules-box {
      border: 1px solid #000000;
      background: #f8fafc;
      padding: 2mm 3mm;
      font-size: 9.5pt;
      margin-bottom: 4.5mm;
    }
    .questions-container.two-cols {
      column-count: 2;
      column-gap: 7mm;
    }
    .q-item {
      break-inside: avoid;
      page-break-inside: avoid;
      margin-bottom: 4.2mm;
    }
    .q-head {
      display: flex;
      align-items: flex-start;
      gap: 2mm;
    }
    .q-num {
      font-weight: 700;
      min-width: 6.5mm;
    }
    .q-body {
      flex: 1;
    }
    .complex-tag {
      display: inline-block;
      font-size: 8.5pt;
      font-style: italic;
      font-weight: 700;
      margin-bottom: 1mm;
    }
    .stimulus-box {
      border: 1px solid #475569;
      background: #f8fafc;
      padding: 2mm 2.5mm;
      margin-bottom: 1.8mm;
      font-size: 10pt;
    }
    .stimulus-text table {
      width: 100%;
      border-collapse: collapse;
      margin-top: 1mm;
      font-size: 9pt;
    }
    .stimulus-text th, .stimulus-text td {
      border: 1px solid #334155;
      padding: 1mm 1.5mm;
    }
    .q-stem {
      white-space: pre-line;
      margin-bottom: 1.5mm;
    }
    .img-wrap {
      margin: 1.5mm 0;
      text-align: center;
    }
    .img-wrap img {
      max-width: 100%;
      max-height: 48mm;
      border: 1px solid #cbd5e1;
    }
    .opts-list {
      display: flex;
      flex-direction: column;
      gap: 0.9mm;
    }
    .opt-row {
      display: flex;
      align-items: flex-start;
      gap: 1.5mm;
      padding: 0.5mm 1.2mm;
    }
    .opt-key {
      border: 1px solid #000000;
      background: #e2e8f0;
      font-weight: 700;
      border-radius: 3px;
    }
    .opt-marker {
      font-size: 9.5pt;
      min-width: 3.5mm;
    }
    .opt-letter {
      font-weight: 700;
      min-width: 4.5mm;
    }
    .teacher-note {
      margin-top: 1.8mm;
      padding: 1.6mm 2.2mm;
      border-left: 3px solid #000000;
      background: #f1f5f9;
      font-size: 9.2pt;
    }
    .mt-1 { margin-top: 1mm; }
    .psycho-line { color: #1e293b; }
    .summary-table {
      width: 100%;
      border-collapse: collapse;
      font-size: 9.5pt;
    }
    .summary-table th, .summary-table td {
      border: 1px solid #000000;
      padding: 1.6mm 2mm;
      vertical-align: top;
    }
    .summary-table th {
      background: #f1f5f9;
    }
    .note-mini {
      margin-top: 1mm;
      font-size: 8.8pt;
      color: #334155;
    }
    .c { text-align: center; }
    .mono { font-family: "Courier New", Courier, monospace; }
    .page-break {
      page-break-before: always;
      break-before: page;
    }
    .ljk-guide {
      font-size: 9.5pt;
      margin: 2mm 0 3mm;
    }
    .ljk-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 2mm;
      font-size: 9.5pt;
    }
    .ljk-cell {
      border: 1px solid #000000;
      padding: 1.5mm 2mm;
      display: flex;
      justify-content: space-between;
    }
    .ljk-no { font-weight: 700; }
    @media print {
      body { background: #ffffff; }
      .toolbar { display: none !important; }
      .sheet {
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
    <span>Pratinjau ${escapeHtml(docSubtitle)} (${selectedQuestions.length} Butir • Format A4)</span>
    <button type="button" onclick="window.print()">Cetak / Simpan PDF (A4)</button>
  </div>

  <div class="sheet">
    <div class="kop">
      <h1>${escapeHtml(cfg.namaUniv || 'INSTITUSI PENDIDIKAN TINGGI')}</h1>
      <p>${escapeHtml(docSubtitle)} &bull; ${escapeHtml(cfg.jenisUjian || 'EVALUASI PEMBELAJARAN')}</p>
    </div>

    <table class="meta-box">
      <tr>
        <td style="width:32mm;"><strong>Mata Kuliah</strong></td>
        <td>[${escapeHtml(cfg.kodeUjian || '-')}] ${escapeHtml(cfg.namaMapel || '-')}</td>
        <td style="width:28mm;"><strong>Paket Soal</strong></td>
        <td style="width:48mm;"><span class="packet-badge">${escapeHtml(packetLabel)}</span></td>
      </tr>
      <tr>
        <td><strong>Kelas / Program</strong></td>
        <td>${escapeHtml(cfg.namaKelas || '-')}</td>
        <td><strong>Waktu / Butir</strong></td>
        <td>${escapeHtml(String(cfg.durasi || 60))} Menit &bull; ${selectedQuestions.length} Soal</td>
      </tr>
    </table>

    ${mode === 'student' ? `
      <table class="id-box">
        <tr>
          <td style="width:32mm;"><strong>Nama Peserta</strong></td>
          <td>.....................................................................</td>
          <td style="width:22mm;"><strong>NIM / Kelas</strong></td>
          <td style="width:48mm;">.................................................</td>
        </tr>
      </table>
      <div class="rules-box">
        <strong>Petunjuk Pengerjaan:</strong>
        1. Periksa kelengkapan nomor soal (${selectedQuestions.length} butir) sebelum mengerjakan.
        2. Untuk soal <em>Pilihan Ganda</em> (◯), pilih <strong>satu</strong> jawaban yang paling tepat.${hasComplex ? ' 3. Untuk soal <em>Pilihan Ganda Kompleks</em> (☐), pilih <strong>lebih dari satu</strong> jawaban yang benar.' : ''}
      </div>
    ` : ''}

    ${mainContentHtml}
  </div>
</body>
</html>`);
  printWin.document.close();
  closePrintQuestionsModal();
}

window.openPrintQuestionsModal = openPrintQuestionsModal;
window.closePrintQuestionsModal = closePrintQuestionsModal;
window.togglePrintQuestionOptions = togglePrintQuestionOptions;
window.onPrintQuestionOrderChange = onPrintQuestionOrderChange;
window.executePrintQuestionBank = executePrintQuestionBank;

// =========================================================================
// D. DROPDOWN IKON HAPUS TERPILIH & HAPUS SEMUA (BANK SOAL)
// =========================================================================
function createTrashDropdownWidget(scopeKey, onSelectedFnName, onAllFnName) {
  const wrapper = document.createElement('div');
  wrapper.id = `batch-delete-dd-${scopeKey}`;
  wrapper.className = 'relative inline-block text-left';
  wrapper.setAttribute('data-batch-dd', 'true');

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
        onclick="closeAllBatchDeleteDropdowns(); ${onSelectedFnName}(false)"
        class="w-full px-3.5 py-2 text-left text-[13px] font-medium text-[#31302e] hover:bg-[#f6f5f4] flex items-center gap-2">
        <span class="w-1.5 h-1.5 rounded-full bg-[#dd5b00]"></span>
        <span>Hapus Terpilih</span>
      </button>
      <button type="button"
        onclick="closeAllBatchDeleteDropdowns(); ${onAllFnName}(true)"
        class="w-full px-3.5 py-2 text-left text-[13px] font-medium text-[#793400] hover:bg-[#dd5b00]/10 flex items-center gap-2 border-t border-[#e6e6e6]">
        <span class="w-1.5 h-1.5 rounded-full bg-[#793400]"></span>
        <span>Hapus Semua</span>
      </button>
    </div>
  `;
  return wrapper;
}

function bindGlobalBatchDeleteDropdownClose() {
  if (window.__batchDeleteDdBound) return;
  window.__batchDeleteDdBound = true;
  document.addEventListener('click', () => {
    document.querySelectorAll('[id^="menu-batch-delete-dd-"]').forEach(el => el.classList.add('hidden'));
  });
}

function toggleBatchDeleteDropdown(scopeKey) {
  bindGlobalBatchDeleteDropdownClose();
  const targetMenu = document.getElementById(`menu-batch-delete-dd-${scopeKey}`);
  const willOpen = targetMenu ? targetMenu.classList.contains('hidden') : false;
  document.querySelectorAll('[id^="menu-batch-delete-dd-"]').forEach(el => el.classList.add('hidden'));
  if (targetMenu && willOpen) {
    targetMenu.classList.remove('hidden');
  }
}

function closeAllBatchDeleteDropdowns() {
  document.querySelectorAll('[id^="menu-batch-delete-dd-"]').forEach(el => el.classList.add('hidden'));
}

export function ensureBatchDeleteDropdownUi(scopeKey = 'questions') {
  bindGlobalBatchDeleteDropdownClose();
  if (document.getElementById(`batch-delete-dd-${scopeKey}`)) return;

  const panel = document.getElementById('admin-panel-questions');
  const batchBtns = Array.from((panel || document).querySelectorAll('[onclick*="handleBatchDeleteQuestions"]'));
  if (batchBtns.length === 0) return;

  const firstBtn = batchBtns[0];
  const widget = createTrashDropdownWidget(scopeKey, 'handleBatchDeleteQuestions', 'handleBatchDeleteQuestions');
  firstBtn.parentNode.insertBefore(widget, firstBtn);

  batchBtns.forEach(btn => {
    btn.style.display = 'none';
  });
}

window.handleBatchDeleteQuestions = handleBatchDeleteQuestions;
window.ensureBatchDeleteDropdownUi = ensureBatchDeleteDropdownUi;
window.toggleBatchDeleteDropdown = toggleBatchDeleteDropdown;
window.closeAllBatchDeleteDropdowns = closeAllBatchDeleteDropdowns;
