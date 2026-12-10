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
