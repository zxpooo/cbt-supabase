import { APP_STATE } from './state.js';
import { showToast } from './api.js';
import { updateExamSyncStatus } from './storage.js';
import {
  startStudentExamSession,
  closeMobilePanels,
  toggleMobilePanel,
  closeViolationModal,
  closeSubmitConfirmationModal,
  handleTabOrWindowViolation,
  renderStudentResultView
} from './exam-student.js';

// =========================================================================
// DATASET STATIS 4 SOAL SIMULASI (100% PILIHAN GANDA A-E, DETERMINISTIK)
// =========================================================================
const SIMULATION_STIMULUS_SVG = 'data:image/svg+xml;utf8,' + encodeURIComponent(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 460 210" width="460" height="210">
  <rect width="460" height="210" rx="10" fill="#ffffff" stroke="#e6e6e6" stroke-width="1.5"/>
  <text x="230" y="28" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="13" font-weight="700" fill="#000000">
    Alur Pemeriksaan Awal Peserta Ujian CBT
  </text>

  <rect x="24" y="52" width="120" height="58" rx="8" fill="#f6f5f4" stroke="#0075de" stroke-width="1.5"/>
  <text x="84" y="77" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="600" fill="#0075de">1. Baca Stimulus</text>
  <text x="84" y="94" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" fill="#31302e">Panel Kiri / Atas</text>

  <path d="M148 81 L168 81" stroke="#615d59" stroke-width="2" marker-end="url(#arrow)"/>

  <rect x="170" y="52" width="120" height="58" rx="8" fill="#f6f5f4" stroke="#2a9d99" stroke-width="1.5"/>
  <text x="230" y="77" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="600" fill="#2a9d99">2. Pilih Opsi A–E</text>
  <text x="230" y="94" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" fill="#31302e">Panel Utama Soal</text>

  <path d="M294 81 L314 81" stroke="#615d59" stroke-width="2" marker-end="url(#arrow)"/>

  <rect x="316" y="52" width="120" height="58" rx="8" fill="#f6f5f4" stroke="#dd5b00" stroke-width="1.5"/>
  <text x="376" y="77" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="11" font-weight="600" fill="#dd5b00">3. Cek Navigasi</text>
  <text x="376" y="94" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" fill="#31302e">Hijau / Oranye</text>

  <rect x="75" y="134" width="310" height="52" rx="8" fill="#213183"/>
  <text x="230" y="157" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="11.5" font-weight="600" fill="#ffffff">
    4. Klik "Selesai &amp; Kirim Ujian" Sebelum Waktu Habis
  </text>
  <text x="230" y="174" text-anchor="middle" font-family="Inter, Arial, sans-serif" font-size="10" fill="#62aef0">
    Pastikan tidak ada nomor soal yang masih kosong
  </text>

  <defs>
    <marker id="arrow" markerWidth="8" markerHeight="8" refX="6" refY="3" orient="auto">
      <path d="M0,0 L0,6 L7,3 z" fill="#615d59"/>
    </marker>
  </defs>
</svg>
`);

const BASE_SIMULATION_QUESTIONS = [
  {
    idSoal: 'SIM-Q1',
    nomorSoal: 1,
    jenisSoal: 'Pilihan Ganda',
    bobot: 25,
    teksStimulus: '',
    gambarStimulusUrl: '',
    teksSoal:
      'Ketika Anda masih belum yakin terhadap pilihan jawaban pada suatu nomor soal dan ingin menandainya agar mudah ditinjau kembali sebelum ujian berakhir, tombol manakah yang sebaiknya Anda tekan?',
    gambarSoalUrl: '',
    pilihan: {
      A: 'Tombol Keluar dari browser agar waktu ujian berhenti sementara',
      B: 'Tombol Selesai & Kirim Ujian di panel sebelah kanan',
      C: 'Tombol Ragu-Ragu di bagian bawah area soal (indikator berwarna oranye)',
      D: 'Tombol Perkecil Ukuran Teks (A-) di sudut kanan atas soal',
      E: 'Tombol Muat Ulang (Refresh) pada bilah alamat browser'
    },
    optionOrder: ['A', 'B', 'C', 'D', 'E'],
    kunciJawaban: 'C',
    pembahasan:
      'Tombol Ragu-Ragu akan memberikan tanda titik oranye pada nomor soal di panel Navigasi Soal sehingga Anda dapat meninjaunya kembali dengan cepat sebelum menekan Selesai & Kirim Ujian.'
  },
  {
    idSoal: 'SIM-Q2',
    nomorSoal: 2,
    jenisSoal: 'Pilihan Ganda',
    bobot: 25,
    teksStimulus: `
      <p><strong>Panduan Membaca Stimulus Tabel:</strong> Pada ujian sesungguhnya, data kasus, hasil laboratorium, atau wacana bacaan akan tampil di panel kiri ini.</p>
      <table>
        <thead>
          <tr>
            <th>Indikator Warna Nomor Soal</th>
            <th>Arti Status Pengerjaan</th>
          </tr>
        </thead>
        <tbody>
         <tr>
           <td>Lingkaran Hijau</td>
           <td>Soal sudah dijawab</td>
         </tr>
         <tr>
           <td>Lingkaran Oranye</td>
           <td>Soal ditandai Ragu-Ragu</td>
         </tr>
         <tr>
           <td>Lingkaran Abu-abu</td>
           <td>Soal belum dijawab</td>
         </tr>
         <tr>
           <td>Lingkaran Hitam</td>
           <td>Nomor soal yang sedang dibuka saat ini</td>
         </tr>
       </tbody>
      </table>
    `,
    gambarStimulusUrl: '',
    teksSoal:
      'Berdasarkan tabel informasi pada panel Stimulus di sebelah kiri (atau tombol Stimulus / Bacaan di ponsel), apa arti nomor soal yang memiliki lingkaran berwarna oranye pada panel Navigasi Soal?',
    gambarSoalUrl: '',
    pilihan: {
      A: 'Soal tersebut memiliki stimulus gambar yang belum dibuka',
      B: 'Soal tersebut ditandai Ragu-Ragu oleh peserta untuk ditinjau ulang',
      C: 'Jawaban pada soal tersebut sudah terkunci permanen dan tidak bisa diubah',
      D: 'Waktu pengerjaan untuk nomor soal tersebut telah habis',
      E: 'Soal tersebut memiliki bobot nilai paling tinggi'
    },
    optionOrder: ['A', 'B', 'C', 'D', 'E'],
    kunciJawaban: 'B',
    pembahasan:
      'Sesuai tabel stimulus, lingkaran berwarna oranye menandakan soal sedang ditandai Ragu-Ragu. Jawaban tetap tersimpan, namun Anda diingatkan untuk memeriksa kembali soal tersebut sebelum mengirim ujian.'
  },
  {
    idSoal: 'SIM-Q3',
    nomorSoal: 3,
    jenisSoal: 'Pilihan Ganda',
    bobot: 25,
    teksStimulus:
      'Perhatikan diagram alur pengerjaan ujian berbasis komputer di bawah ini:',
    gambarStimulusUrl: SIMULATION_STIMULUS_SVG,
    teksSoal:
      'Berdasarkan diagram pada panel Stimulus, langkah terakhir yang wajib dilakukan peserta setelah memastikan tidak ada nomor soal yang kosong pada panel Navigasi Soal adalah...',
    gambarSoalUrl: '',
    pilihan: {
      A: 'Menutup langsung jendela browser tanpa konfirmasi',
      B: 'Menghapus seluruh jawaban yang bertanda titik hijau',
      C: 'Mengubah semua status soal menjadi Ragu-Ragu',
      D: 'Menekan tombol "Selesai & Kirim Ujian" sebelum waktu habis',
      E: 'Membuka tab baru untuk mencari kunci jawaban'
    },
    optionOrder: ['A', 'B', 'C', 'D', 'E'],
    kunciJawaban: 'D',
    pembahasan:
      'Pada langkah ke-4 dalam diagram stimulus dijelaskan bahwa peserta wajib menekan tombol "Selesai & Kirim Ujian" sebelum batas waktu berakhir agar seluruh jawaban tercatat resmi.'
  },
  {
    idSoal: 'SIM-Q4',
    nomorSoal: 4,
    jenisSoal: 'Pilihan Ganda',
    bobot: 25,
    teksStimulus: '',
    gambarStimulusUrl: '',
    teksSoal:
      'Seorang mahasiswa sedang mengerjakan ujian CBT dan merasa ukuran huruf soal terlalu kecil di layar perangkatnya. Selain itu, ia tidak sengaja menekan tombol tab lain di browser sehingga muncul peringatan pelanggaran. Tindakan paling tepat yang harus dilakukan mahasiswa tersebut adalah...',
    gambarSoalUrl: '',
    pilihan: {
      A: 'Menutup peringatan pelanggaran, tetap berada di layar ujian hingga selesai, dan menggunakan tombol A+ untuk memperbesar huruf',
      B: 'Segera menutup aplikasi browser dan masuk kembali menggunakan akun milik teman',
      C: 'Membiarkan peringatan pelanggaran terbuka hingga waktu ujian habis',
      D: 'Berpindah tab berkali-kali untuk menguji apakah penghitung pelanggaran bertambah',
      E: 'Mengosongkan seluruh jawaban pada nomor soal sebelumnya'
    },
    optionOrder: ['A', 'B', 'C', 'D', 'E'],
    kunciJawaban: 'A',
    pembahasan:
      'Peserta cukup menutup modal peringatan, tetap fokus di halaman ujian agar pelanggaran tidak bertambah, dan memanfaatkan tombol A- / A / A+ di bagian kanan atas kartu soal untuk menyesuaikan ukuran teks.'
  }
];

// =========================================================================
// DAFTAR 9 LANGKAH PANDUAN TUR INTERAKTIF (SPOTLIGHT TOUR)
// =========================================================================
const SIMULATION_TOUR_STEPS = [
  {
    targetId: 'exam-timer-box',
    title: '1. Waktu Ujian (Timer Hitung Mundur)',
    desc: 'Menampilkan sisa waktu ujian Anda secara real-time. Jika sisa waktu kurang dari 5 menit, kotak akan berkedip oranye. Bila waktu habis, jawaban otomatis dikumpulkan oleh sistem.'
  },
  {
    targetId: 'exam-violation-badge',
    title: '2. Penghitung Pelanggaran Tab / Jendela',
    desc: 'Sistem mendeteksi otomatis apabila Anda berpindah tab, membuka aplikasi lain, atau keluar dari layar ujian. Jaga fokus tetap pada halaman ujian selama sesi berlangsung.',
    extraActionHtml: `
      <button type="button" onclick="triggerSimulationViolationDemo()"
        class="notion-btn-utility min-h-[36px] px-3 py-1.5 text-[12.5px] border-[#dd5b00]/40 text-[#793400] hover:bg-[#dd5b00]/10 w-full flex items-center justify-center gap-1.5">
        <span>Coba Simulasikan Peringatan Pelanggaran</span>
      </button>
    `
  },
  {
    targetId: 'panel-stimulus',
    mobilePanel: 'stimulus',
    title: '3. Panel Stimulus & Informasi',
    desc: 'Area ini menampilkan wacana bacaan, data tabel, atau gambar pendukung soal. Jika Anda mengakses dari ponsel, ketuk tombol "Stimulus / Bacaan" di bilah atas untuk membukanya.'
  },
  {
    targetId: 'exam-font-controls',
    title: '4. Pengatur Ukuran Teks (A-, A, A+)',
    desc: 'Gunakan tombol A- untuk memperkecil, A untuk mengembalikan ke ukuran normal, dan A+ untuk memperbesar teks soal maupun bacaan stimulus agar nyaman dibaca.'
  },
  {
    targetId: 'panel-question-main',
    title: '5. Area Pertanyaan & Pilihan Jawaban (A–E)',
    desc: 'Bacalah pertanyaan dengan cermat lalu klik salah satu opsi A, B, C, D, atau E. Opsi yang terpilih akan disorot biru dan dapat Anda ganti kapan saja sebelum ujian dikirim.'
  },
  {
    targetId: 'btn-toggle-doubtful',
    title: '6. Tombol Penanda Ragu-Ragu',
    desc: 'Klik tombol "Ragu-Ragu" berwarna oranye jika Anda ingin menandai nomor soal dengan lingkaran oranye agar mudah dicek kembali sebelum mengumpulkan ujian.'
  },
  {
    targetId: 'question-nav-footer',
    title: '7. Navigasi Sebelumnya & Selanjutnya',
    desc: 'Gunakan tombol "Sebelumnya" dan "Selanjutnya" untuk berpindah antar soal secara berurutan. Pada nomor terakhir, tombol ini berubah menjadi tombol "Selesai".'
  },
  {
    targetId: 'panel-nav',
    mobilePanel: 'nav',
    title: '8. Panel Navigasi Soal & Legenda Warna',
    desc: 'Klik nomor mana saja untuk melompat langsung ke soal tersebut. Lingkaran hijau berarti sudah dijawab, oranye berarti ragu-ragu, abu-abu berarti kosong, dan hitam adalah soal yang sedang dibuka.'
  },
  {
    targetId: 'btn-submit-exam',
    mobilePanel: 'nav',
    title: '9. Tombol Selesai & Kirim Ujian',
    desc: 'Setelah seluruh soal selesai dikerjakan dan diperiksa, tekan tombol hitam ini untuk mengonfirmasi dan mengakhiri ujian. Sekarang silakan coba kerjakan 4 soal latihan ini!'
  }
];

let simTourCurrentStep = 0;
let simTourListenersAttached = false;

function cloneSimulationQuestions() {
  return BASE_SIMULATION_QUESTIONS.map(q => ({
    ...q,
    pilihan: { ...q.pilihan },
    optionOrder: [...q.optionOrder]
  }));
}

function setSimulationUiActive(isActive) {
  const banner = document.getElementById('sim-mode-banner');
  if (banner) {
    if (isActive) {
      banner.classList.remove('hidden');
    } else {
      banner.classList.add('hidden');
    }
  }
}

function handleTourViewportChange() {
  const overlay = document.getElementById('sim-tour-overlay');
  if (!overlay || overlay.classList.contains('hidden')) return;
  positionSimulationSpotlight(simTourCurrentStep);
}

function attachTourViewportListeners() {
  if (simTourListenersAttached) return;
  simTourListenersAttached = true;
  window.addEventListener('resize', handleTourViewportChange);
  window.addEventListener('scroll', handleTourViewportChange, true);
}

// =========================================================================
// MULAI & ULANGI SIMULASI UJIAN (STATELESS, TANPA LOGIN, SELALU IDENTIK)
// =========================================================================
export function startExamSimulation() {
  if (APP_STATE.timerIntervalId) {
    clearInterval(APP_STATE.timerIntervalId);
    APP_STATE.timerIntervalId = null;
  }
  if (APP_STATE.syncIntervalId) {
    clearInterval(APP_STATE.syncIntervalId);
    APP_STATE.syncIntervalId = null;
  }
  if (APP_STATE.fullscreenReenterTimerId) {
    clearTimeout(APP_STATE.fullscreenReenterTimerId);
    APP_STATE.fullscreenReenterTimerId = null;
  }

  document.getElementById('modal-exam-start')?.classList.add('hidden');
  document.getElementById('modal-fullscreen-resume')?.classList.add('hidden');
  closeViolationModal(false);
  closeSubmitConfirmationModal();
  closeMobilePanels();

  APP_STATE.isSimulation = true;
  APP_STATE.role = 'student';
  APP_STATE.token = 'SIMULATION_MODE';
  APP_STATE.idSesi = null;
  APP_STATE.isSubmitting = false;
  APP_STATE.isExamStarted = false;
  APP_STATE.preStartInfo = null;
  APP_STATE.fullscreenResumeRequired = false;
  APP_STATE.isReenteringFullscreen = false;
  APP_STATE.isDirty = false;
  APP_STATE.lastExtraMinutes = null;
  APP_STATE.waktuPerSoal = {};
  APP_STATE.activeQuestionId = null;
  APP_STATE.activeQuestionEnteredAt = 0;
  APP_STATE.lastViolationTimestamp = 0;
  APP_STATE.violationCount = 0;
  APP_STATE.currentIndex = 0;
  APP_STATE.answers = {};
  APP_STATE.doubtful = [];
  APP_STATE.questions = cloneSimulationQuestions();

  APP_STATE.examInfo = {
    kodeUjian: 'SIM-01',
    jenisUjian: 'Simulasi & Tutorial Ujian',
    namaMapel: 'Pengenalan Fitur CBT',
    namaUniversitas: 'Mode Latihan Mandiri',
    durasiMenit: 15,
    tampilkanPembahasan: true
  };

  APP_STATE.student = {
    nama: 'Peserta Simulasi',
    kelas: 'Kelas Latihan'
  };

  APP_STATE.serverDeadlineMs = Date.now() + 15 * 60 * 1000;

  setSimulationUiActive(true);
  startStudentExamSession();
  updateExamSyncStatus('done');

  requestAnimationFrame(() => {
    restartSimulationTour();
  });
}

export function repeatExamSimulation() {
  startExamSimulation();
  showToast('Simulasi dan panduan tur diulang dari awal.', 'info');
}

export function exitExamSimulation() {
  closeSimulationTour();
  closeViolationModal(false);
  closeSubmitConfirmationModal();
  closeMobilePanels();

  if (APP_STATE.timerIntervalId) {
    clearInterval(APP_STATE.timerIntervalId);
    APP_STATE.timerIntervalId = null;
  }
  if (APP_STATE.syncIntervalId) {
    clearInterval(APP_STATE.syncIntervalId);
    APP_STATE.syncIntervalId = null;
  }
  if (APP_STATE.fullscreenReenterTimerId) {
    clearTimeout(APP_STATE.fullscreenReenterTimerId);
    APP_STATE.fullscreenReenterTimerId = null;
  }

  APP_STATE.isSimulation = false;
  APP_STATE.isExamStarted = false;
  APP_STATE.fullscreenResumeRequired = false;
  APP_STATE.isReenteringFullscreen = false;
  setSimulationUiActive(false);
  updateExamSyncStatus('done');

  if (typeof window.resetToLogin === 'function') {
    window.resetToLogin();
  }
}

export function finishExamSimulation(isAutoSubmit) {
  closeSimulationTour();
  closeViolationModal(false);
  closeSubmitConfirmationModal();
  closeMobilePanels();

  if (APP_STATE.timerIntervalId) {
    clearInterval(APP_STATE.timerIntervalId);
    APP_STATE.timerIntervalId = null;
  }
  if (APP_STATE.syncIntervalId) {
    clearInterval(APP_STATE.syncIntervalId);
    APP_STATE.syncIntervalId = null;
  }
  if (APP_STATE.fullscreenReenterTimerId) {
    clearTimeout(APP_STATE.fullscreenReenterTimerId);
    APP_STATE.fullscreenReenterTimerId = null;
  }

  let totalBenar = 0;
  let totalSalah = 0;
  let skorDiperoleh = 0;
  let skorMaksimal = 0;

  const reviewSoal = APP_STATE.questions.map(q => {
    const jawabanPeserta = String(APP_STATE.answers[q.idSoal] || '').trim().toUpperCase();
    const kunci = String(q.kunciJawaban || '').trim().toUpperCase();
    const benar = jawabanPeserta !== '' && jawabanPeserta === kunci;
    const bobot = Number(q.bobot) || 25;

    skorMaksimal += bobot;
    if (benar) {
      totalBenar++;
      skorDiperoleh += bobot;
    } else {
      totalSalah++;
    }

    return {
      nomorSoal: q.nomorSoal,
      jenisSoal: q.jenisSoal,
      teksSoal: q.teksSoal,
      pilihan: { ...q.pilihan },
      jawabanPeserta: jawabanPeserta || '(Tidak Dijawab)',
      kunciJawaban: kunci,
      benar,
      pembahasan: q.pembahasan
    };
  });

  const nilaiAkhir = skorMaksimal > 0 ? Math.round((skorDiperoleh / skorMaksimal) * 100) : 0;
  const nowStr = new Date().toLocaleTimeString('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  }) + ' WIB (Mode Simulasi)';

  APP_STATE.role = null;
  APP_STATE.token = null;
  APP_STATE.idSesi = null;
  APP_STATE.isSimulation = false;
  APP_STATE.isExamStarted = false;
  APP_STATE.fullscreenResumeRequired = false;
  APP_STATE.isReenteringFullscreen = false;
  APP_STATE.isSubmitting = false;
  setSimulationUiActive(false);
  updateExamSyncStatus('done');

  renderStudentResultView({
    isSimulation: true,
    timestamp: isAutoSubmit ? `${nowStr} — Waktu Habis` : nowStr,
    nilaiAkhir,
    totalBenar,
    totalSalah,
    pelanggaranTab: APP_STATE.violationCount,
    tampilkanPembahasan: true,
    reviewSoal
  });
}

// =========================================================================
// KONTROL GUIDED SPOTLIGHT TOUR (8/9 ZONA UI UJIAN)
// =========================================================================
export function restartSimulationTour() {
  simTourCurrentStep = 0;
  attachTourViewportListeners();
  const overlay = document.getElementById('sim-tour-overlay');
  if (overlay) overlay.classList.remove('hidden');
  renderSimulationTourStep(0);
}

export function closeSimulationTour() {
  const overlay = document.getElementById('sim-tour-overlay');
  if (overlay) overlay.classList.add('hidden');
  closeMobilePanels();
}

export function nextSimulationTourStep() {
  if (simTourCurrentStep < SIMULATION_TOUR_STEPS.length - 1) {
    simTourCurrentStep += 1;
    renderSimulationTourStep(simTourCurrentStep);
  } else {
    closeSimulationTour();
    showToast('Panduan selesai! Silakan kerjakan 4 soal simulasi.', 'success');
  }
}

export function prevSimulationTourStep() {
  if (simTourCurrentStep > 0) {
    simTourCurrentStep -= 1;
    renderSimulationTourStep(simTourCurrentStep);
  }
}

export function triggerSimulationViolationDemo() {
  APP_STATE.lastViolationTimestamp = 0;
  handleTabOrWindowViolation({
    jenis: 'Simulasi Pindah Tab',
    keterangan: 'Simulasi perpindahan tab browser'
  });
}

function renderSimulationTourStep(stepIndex) {
  const step = SIMULATION_TOUR_STEPS[stepIndex];
  if (!step) return;

  const isMobile = window.innerWidth < 1024;
  if (isMobile) {
    if (step.mobilePanel) {
      toggleMobilePanel(step.mobilePanel);
    } else {
      closeMobilePanels();
    }
  } else {
    closeMobilePanels();
  }

  document.getElementById('sim-tour-step-badge').textContent =
    `Langkah ${stepIndex + 1} dari ${SIMULATION_TOUR_STEPS.length}`;
  document.getElementById('sim-tour-title').textContent = step.title;
  document.getElementById('sim-tour-desc').textContent = step.desc;

  const extraBox = document.getElementById('sim-tour-extra-action');
  if (step.extraActionHtml) {
    extraBox.innerHTML = step.extraActionHtml;
    extraBox.classList.remove('hidden');
  } else {
    extraBox.innerHTML = '';
    extraBox.classList.add('hidden');
  }

  const btnPrev = document.getElementById('sim-tour-btn-prev');
  const btnNext = document.getElementById('sim-tour-btn-next');
  btnPrev.disabled = stepIndex === 0;
  btnNext.textContent = stepIndex === SIMULATION_TOUR_STEPS.length - 1 ? 'Mulai Latihan' : 'Lanjut';

  requestAnimationFrame(() => {
    positionSimulationSpotlight(stepIndex);
  });
}

function positionSimulationSpotlight(stepIndex) {
  const step = SIMULATION_TOUR_STEPS[stepIndex];
  const spotlight = document.getElementById('sim-tour-spotlight');
  const popover = document.getElementById('sim-tour-popover');
  if (!step || !spotlight || !popover) return;

  const target = document.getElementById(step.targetId);
  if (!target) return;

  const rect = target.getBoundingClientRect();
  const pad = 6;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const spotTop = Math.max(8, rect.top - pad);
  const spotLeft = Math.max(8, rect.left - pad);
  const spotWidth = Math.min(vw - 16, rect.width + pad * 2);
  const spotHeight = Math.min(vh - 16, rect.height + pad * 2);

  spotlight.style.top = `${spotTop}px`;
  spotlight.style.left = `${spotLeft}px`;
  spotlight.style.width = `${spotWidth}px`;
  spotlight.style.height = `${spotHeight}px`;

  // Hitung posisi kartu balon penjelasan agar tidak keluar dari layar
  const popRect = popover.getBoundingClientRect();
  const popW = popRect.width || Math.min(vw - 32, 390);
  const popH = popRect.height || 210;
  const gap = 14;

  let popTop;
  let popLeft = spotLeft + spotWidth / 2 - popW / 2;
  popLeft = Math.max(16, Math.min(vw - popW - 16, popLeft));

  const spaceBelow = vh - (spotTop + spotHeight);
  const spaceAbove = spotTop;

  if (spaceBelow >= popH + gap) {
    popTop = spotTop + spotHeight + gap;
  } else if (spaceAbove >= popH + gap) {
    popTop = spotTop - popH - gap;
  } else {
    // Jika target memenuhi tinggi layar (misal panel tengah/drawer ponsel), tempatkan di bawah layar
    popTop = Math.max(16, vh - popH - 16);
  }

  popover.style.top = `${popTop}px`;
  popover.style.left = `${popLeft}px`;
}
