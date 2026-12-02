// ============================================================================
// APLIKASI CBT (COMPUTER-BASED TEST) SPA - VERCEL SERVERLESS + SUPABASE
// File: api/cbt.js
// Pengganti penuh Code.gs (GAS) dengan keamanan Service Role & PostgreSQL
// ============================================================================

const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');

const DEFAULT_CONFIG = {
  JENIS_UJIAN: '[JENIS_UJIAN]',
  NAMA_MAPEL: '[NAMA_MAPEL]',
  NAMA_UNIVERSITAS: '[NAMA_UNIVERSITAS]',
  NAMA_KELAS: '[NAMA_KELAS/FASE]',
  DURASI_MENIT: 60,
  PASSWORD_ADMIN_AWAL: 'admin123',
  TAMPILKAN_PEMBAHASAN: 'TIDAK',
  STATUS_UJIAN: 'AKTIF',
  KODE_SESI: 'SESI-01'
};

const TABLES = {
  KONFIGURASI: 'konfigurasi_ujian',
  SOAL: 'master_soal',
  MAHASISWA: 'master_mahasiswa',
  HASIL: 'hasil_ujian',
  SESI: 'log_sesi_ujian'
};

const ADMIN_SESSION_TTL_MS = 6 * 60 * 60 * 1000; // 6 jam
const SUBMIT_GRACE_PERIOD_MS = 30 * 1000;       // Toleransi 30 detik

function getSupabase_() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('Environment variable SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di Vercel.');
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

// ============================================================================
// UTILITAS KEAMANAN, HASHING, SANITASI & WAKTU
// ============================================================================

function hashPassword_(plainPassword, existingSalt) {
  const raw = String(plainPassword || '');
  const salt = existingSalt || crypto.randomBytes(8).toString('hex');
  const hex = crypto
    .createHash('sha256')
    .update(`${salt}:${raw}`, 'utf8')
    .digest('hex');
  return `sha256$${salt}$${hex}`;
}

function constantTimeEqual_(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPassword_(plainPassword, storedValue) {
  const input = String(plainPassword || '');
  const stored = String(storedValue || '').trim();
  if (!input || !stored) return false;

  if (stored.startsWith('sha256$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const recomputed = hashPassword_(input, parts[1]);
    return constantTimeEqual_(recomputed, stored);
  }
  return constantTimeEqual_(input, stored);
}

function hashToken_(rawToken) {
  return crypto
    .createHash('sha256')
    .update(String(rawToken || ''), 'utf8')
    .digest('hex');
}

function sanitizeText_(value, allowSafeHtml, maxLength) {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (maxLength && str.length > maxLength) {
    str = str.substring(0, maxLength);
  }
  str = str.replace(/<\s*(script|iframe|object|embed|style|form|meta|link)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  str = str.replace(/<\s*(script|iframe|object|embed|style|form|meta|link)[^>]*\/?>/gi, '');
  str = str.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
  str = str.replace(/javascript\s*:/gi, '');

  if (!allowSafeHtml) {
    str = str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
  return str.trim();
}

function sanitizeImageUrl_(url) {
  const clean = String(url || '').trim();
  if (!clean) return '';
  if (/^https?:\/\/[^\s"'<>]+$/i.test(clean)) return clean;
  return '';
}

function normalizeOptionList_(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw) ? raw : String(raw).split(',');
  const validSet = {};
  for (const item of arr) {
    const ch = String(item || '').trim().toUpperCase();
    if (ch === 'A' || ch === 'B' || ch === 'C' || ch === 'D') {
      validSet[ch] = true;
    }
  }
  return Object.keys(validSet).sort();
}

function sanitizeAnswersMap_(rawMap) {
  const clean = {};
  if (!rawMap || typeof rawMap !== 'object') return clean;
  for (const key of Object.keys(rawMap)) {
    const id = String(key || '').trim();
    if (!id) continue;
    const normalized = normalizeOptionList_(rawMap[key]);
    if (normalized.length > 0) {
      clean[id] = normalized.join(',');
    }
  }
  return clean;
}

function formatTimestampWIB_(dateInput) {
  const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(dt.getTime())) return String(dateInput || '');
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).formatToParts(dt);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '00';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}:${get('second')}`;
}

// ============================================================================
// DATABASE & SESSION HELPERS
// ============================================================================

async function setupDatabase(supabase) {
  const { data: existing, error } = await supabase
    .from(TABLES.KONFIGURASI)
    .select('kunci_pengaturan');
  if (error) throw new Error('Gagal memeriksa tabel konfigurasi: ' + error.message);

  if (!existing || existing.length === 0) {
    const adminHash = hashPassword_(DEFAULT_CONFIG.PASSWORD_ADMIN_AWAL);
    const defaultRows = [
      { kunci_pengaturan: 'JENIS_UJIAN', nilai_pengaturan: DEFAULT_CONFIG.JENIS_UJIAN, keterangan: 'Judul atau jenis evaluasi ujian' },
      { kunci_pengaturan: 'NAMA_MAPEL', nilai_pengaturan: DEFAULT_CONFIG.NAMA_MAPEL, keterangan: 'Nama mata pelajaran atau mata kuliah' },
      { kunci_pengaturan: 'NAMA_UNIVERSITAS', nilai_pengaturan: DEFAULT_CONFIG.NAMA_UNIVERSITAS, keterangan: 'Nama institusi atau universitas' },
      { kunci_pengaturan: 'NAMA_KELAS', nilai_pengaturan: DEFAULT_CONFIG.NAMA_KELAS, keterangan: 'Target kelas atau fase peserta ujian' },
      { kunci_pengaturan: 'DURASI_MENIT', nilai_pengaturan: String(DEFAULT_CONFIG.DURASI_MENIT), keterangan: 'Durasi pengerjaan ujian dalam menit' },
      { kunci_pengaturan: 'TAMPILKAN_PEMBAHASAN', nilai_pengaturan: DEFAULT_CONFIG.TAMPILKAN_PEMBAHASAN, keterangan: 'YA atau TIDAK' },
      { kunci_pengaturan: 'STATUS_UJIAN', nilai_pengaturan: DEFAULT_CONFIG.STATUS_UJIAN, keterangan: 'AKTIF atau DITUTUP' },
      { kunci_pengaturan: 'KODE_SESI', nilai_pengaturan: DEFAULT_CONFIG.KODE_SESI, keterangan: 'Kode gelombang sesi ujian' },
      { kunci_pengaturan: 'ADMIN_PASSWORD_HASH', nilai_pengaturan: adminHash, keterangan: 'Hash SHA-256 password admin' }
    ];
    await supabase.from(TABLES.KONFIGURASI).upsert(defaultRows, { onConflict: 'kunci_pengaturan' });
  }

  return {
    success: true,
    message: 'Database Supabase CBT siap digunakan.'
  };
}

async function getExamConfig_(supabase) {
  const { data, error } = await supabase
    .from(TABLES.KONFIGURASI)
    .select('kunci_pengaturan, nilai_pengaturan');

  if (error) throw new Error('Gagal membaca konfigurasi ujian: ' + error.message);
  if (!data || data.length === 0) {
    await setupDatabase(supabase);
    return getExamConfig_(supabase);
  }

  const map = {};
  for (const row of data) {
    const k = String(row.kunci_pengaturan || '').trim();
    if (k) map[k] = row.nilai_pengaturan;
  }

  return {
    jenisUjian: String(map.JENIS_UJIAN || DEFAULT_CONFIG.JENIS_UJIAN),
    namaMapel: String(map.NAMA_MAPEL || DEFAULT_CONFIG.NAMA_MAPEL),
    namaUniversitas: String(map.NAMA_UNIVERSITAS || DEFAULT_CONFIG.NAMA_UNIVERSITAS),
    namaKelas: String(map.NAMA_KELAS || DEFAULT_CONFIG.NAMA_KELAS),
    durasiMenit: Math.max(1, parseInt(map.DURASI_MENIT, 10) || DEFAULT_CONFIG.DURASI_MENIT),
    tampilkanPembahasan: String(map.TAMPILKAN_PEMBAHASAN || DEFAULT_CONFIG.TAMPILKAN_PEMBAHASAN).toUpperCase() === 'YA' ? 'YA' : 'TIDAK',
    statusUjian: String(map.STATUS_UJIAN || DEFAULT_CONFIG.STATUS_UJIAN).toUpperCase() === 'DITUTUP' ? 'DITUTUP' : 'AKTIF',
    kodeSesi: String(map.KODE_SESI || DEFAULT_CONFIG.KODE_SESI),
    adminPasswordHash: String(map.ADMIN_PASSWORD_HASH || '')
  };
}

async function getSessionByToken_(supabase, rawToken, expectedRole) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const tokenHash = hashToken_(rawToken.trim());

  let query = supabase
    .from(TABLES.SESI)
    .select('*')
    .eq('token_hash', tokenHash)
    .order('last_updated', { ascending: false })
    .limit(1);

  if (expectedRole) {
    query = query.eq('role', expectedRole);
  }

  const { data, error } = await query;
  if (error || !data || data.length === 0) return null;

  const row = data[0];
  return {
    idSesi: String(row.id_sesi),
    role: String(row.role),
    namaUser: String(row.nama_user),
    kelas: String(row.kelas || ''),
    tokenHash: String(row.token_hash),
    waktuMulaiMs: Number(row.waktu_mulai_ms) || 0,
    batasWaktuMs: Number(row.batas_waktu_ms) || 0,
    kodeSesiUjian: String(row.kode_sesi_ujian || ''),
    statusSesi: String(row.status_sesi || ''),
    pelanggaranTab: Number(row.pelanggaran_tab) || 0,
    logPelanggaran: Array.isArray(row.log_pelanggaran_json) ? row.log_pelanggaran_json : [],
    jawabanSementara: (row.jawaban_sementara_json && typeof row.jawaban_sementara_json === 'object')
      ? row.jawaban_sementara_json
      : {}
  };
}

async function requireAdminSession_(supabase, token) {
  const session = await getSessionByToken_(supabase, token, 'ADMIN');
  if (!session) throw new Error('Sesi admin tidak valid. Silakan login ulang sebagai Admin.');
  if (session.statusSesi !== 'AKTIF') throw new Error('Sesi admin telah berakhir. Silakan login kembali.');
  if (Date.now() > session.batasWaktuMs) throw new Error('Masa berlaku sesi admin telah habis. Silakan login kembali.');
  return session;
}

async function requireStudentSession_(supabase, token) {
  const session = await getSessionByToken_(supabase, token, 'MAHASISWA');
  if (!session) throw new Error('Sesi ujian tidak ditemukan atau tidak valid. Silakan login kembali.');
  if (session.statusSesi === 'SELESAI') throw new Error('Ujian Anda sudah dikumpulkan sebelumnya.');
  if (session.statusSesi !== 'AKTIF') throw new Error('Status sesi ujian tidak aktif. Hubungi pengawas ujian.');
  return session;
}

// ============================================================================
// AUTENTIKASI MULTI-ROLE (MAHASISWA & ADMIN)
// ============================================================================

async function verifyStudentLogin(supabase, namaMahasiswa, password) {
  const namaInput = String(namaMahasiswa || '').trim();
  const passInput = String(password || '');

  if (!namaInput || !passInput) {
    return { success: false, message: 'Nama mahasiswa dan password wajib diisi.' };
  }

  const config = await getExamConfig_(supabase);
  if (config.statusUjian !== 'AKTIF') {
    return { success: false, message: 'Akses ujian saat ini sedang DITUTUP oleh administrator.' };
  }

  const { data: mhsRows, error: mhsErr } = await supabase
    .from(TABLES.MAHASISWA)
    .select('nama_mahasiswa, kelas, password');
  if (mhsErr) throw new Error(mhsErr.message);

  let matchedStudent = null;
  for (const r of (mhsRows || [])) {
    const rowNama = String(r.nama_mahasiswa || '').trim();
    if (rowNama.toLowerCase() === namaInput.toLowerCase()) {
      if (verifyPassword_(passInput, r.password)) {
        matchedStudent = {
          nama: rowNama,
          kelas: String(r.kelas || '').trim()
        };
      }
      break;
    }
  }

  if (!matchedStudent) {
    return { success: false, message: 'Nama mahasiswa tidak terdaftar atau password salah.' };
  }

  // Cek apakah sudah pernah mengumpulkan pada kode_sesi ini
  const existingResult = await findSubmittedResult_(supabase, matchedStudent.nama, matchedStudent.kelas, config.kodeSesi);
  if (existingResult) {
    const reviewData = config.tampilkanPembahasan === 'YA'
      ? await buildStudentReviewFromDetail_(supabase, existingResult.detailJawaban)
      : [];
    return {
      success: true,
      alreadySubmitted: true,
      message: 'Anda telah menyelesaikan dan mengumpulkan ujian pada sesi ini.',
      student: matchedStudent,
      examInfo: {
        jenisUjian: config.jenisUjian,
        namaMapel: config.namaMapel,
        namaUniversitas: config.namaUniversitas,
        namaKelas: config.namaKelas,
        durasiMenit: config.durasiMenit,
        kodeSesi: config.kodeSesi
      },
      resultSummary: {
        timestamp: existingResult.timestamp,
        nilaiAkhir: existingResult.nilaiAkhir,
        totalBenar: existingResult.totalBenar,
        totalSalah: existingResult.totalSalah,
        pelanggaranTab: existingResult.pelanggaranTab,
        tampilkanPembahasan: config.tampilkanPembahasan === 'YA',
        reviewSoal: reviewData
      }
    };
  }

  // Cek apakah ada sesi AKTIF yang sedang berjalan
  const { data: sesiRows } = await supabase
    .from(TABLES.SESI)
    .select('*')
    .eq('role', 'MAHASISWA')
    .eq('kode_sesi_ujian', config.kodeSesi)
    .eq('status_sesi', 'AKTIF')
    .order('last_updated', { ascending: false });

  const activeSession = (sesiRows || []).find(
    (r) => String(r.nama_user || '').trim().toLowerCase() === matchedStudent.nama.toLowerCase()
  );

  const now = Date.now();
  const rawToken = `${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const tokenHash = hashToken_(rawToken);

  if (activeSession && now >= Number(activeSession.batas_waktu_ms)) {
    await supabase
      .from(TABLES.SESI)
      .update({ token_hash: tokenHash, last_updated: new Date().toISOString() })
      .eq('id_sesi', activeSession.id_sesi);

    const autoResult = await submitStudentExam(supabase, rawToken, null, true);
    return {
      success: true,
      alreadySubmitted: true,
      message: 'Waktu pengerjaan ujian Anda telah habis dan jawaban telah dikumpulkan otomatis.',
      student: matchedStudent,
      examInfo: {
        jenisUjian: config.jenisUjian,
        namaMapel: config.namaMapel,
        namaUniversitas: config.namaUniversitas,
        namaKelas: config.namaKelas,
        durasiMenit: config.durasiMenit,
        kodeSesi: config.kodeSesi
      },
      resultSummary: autoResult.resultSummary
    };
  }

  let idSesi;
  let waktuMulaiMs;
  let batasWaktuMs;
  let pelanggaranTab = 0;

  if (activeSession) {
    idSesi = String(activeSession.id_sesi);
    waktuMulaiMs = Number(activeSession.waktu_mulai_ms);
    batasWaktuMs = Number(activeSession.batas_waktu_ms);
    pelanggaranTab = Number(activeSession.pelanggaran_tab) || 0;

    await supabase
      .from(TABLES.SESI)
      .update({ token_hash: tokenHash, last_updated: new Date().toISOString() })
      .eq('id_sesi', idSesi);
  } else {
    idSesi = 'SES-' + crypto.randomUUID().substring(0, 8).toUpperCase();
    waktuMulaiMs = now;
    batasWaktuMs = now + config.durasiMenit * 60 * 1000;

    const { error: insErr } = await supabase.from(TABLES.SESI).insert({
      id_sesi: idSesi,
      role: 'MAHASISWA',
      nama_user: matchedStudent.nama,
      kelas: matchedStudent.kelas,
      token_hash: tokenHash,
      waktu_mulai_ms: waktuMulaiMs,
      batas_waktu_ms: batasWaktuMs,
      kode_sesi_ujian: config.kodeSesi,
      status_sesi: 'AKTIF',
      pelanggaran_tab: 0,
      log_pelanggaran_json: [],
      jawaban_sementara_json: {},
      last_updated: new Date().toISOString()
    });
    if (insErr) throw new Error('Gagal membuat sesi ujian: ' + insErr.message);
  }

  return {
    success: true,
    alreadySubmitted: false,
    message: activeSession
      ? 'Sesi ujian sebelumnya dipulihkan. Sisa waktu melanjutkan dari server.'
      : 'Login berhasil. Selamat mengerjakan ujian.',
    token: rawToken,
    idSesi: idSesi,
    student: matchedStudent,
    examInfo: {
      jenisUjian: config.jenisUjian,
      namaMapel: config.namaMapel,
      namaUniversitas: config.namaUniversitas,
      namaKelas: config.namaKelas,
      durasiMenit: config.durasiMenit,
      kodeSesi: config.kodeSesi,
      waktuMulaiMs: waktuMulaiMs,
      batasWaktuMs: batasWaktuMs,
      sisaDetik: Math.max(0, Math.floor((batasWaktuMs - Date.now()) / 1000)),
      pelanggaranTab: pelanggaranTab
    }
  };
}

async function verifyAdminLogin(supabase, password) {
  const passInput = String(password || '');
  if (!passInput) return { success: false, message: 'Password admin wajib diisi.' };

  const config = await getExamConfig_(supabase);
  if (!verifyPassword_(passInput, config.adminPasswordHash)) {
    return { success: false, message: 'Password admin tidak valid.' };
  }

  const rawToken = `ADM-${crypto.randomUUID()}-${crypto.randomUUID()}`;
  const tokenHash = hashToken_(rawToken);
  const now = Date.now();
  const idSesi = 'ADM-' + crypto.randomUUID().substring(0, 8).toUpperCase();

  const { error } = await supabase.from(TABLES.SESI).insert({
    id_sesi: idSesi,
    role: 'ADMIN',
    nama_user: 'Administrator',
    kelas: 'ADMIN',
    token_hash: tokenHash,
    waktu_mulai_ms: now,
    batas_waktu_ms: now + ADMIN_SESSION_TTL_MS,
    kode_sesi_ujian: config.kodeSesi,
    status_sesi: 'AKTIF',
    pelanggaran_tab: 0,
    log_pelanggaran_json: [],
    jawaban_sementara_json: {},
    last_updated: new Date().toISOString()
  });
  if (error) throw new Error(error.message);

  return {
    success: true,
    message: 'Login Admin berhasil.',
    token: rawToken,
    config: {
      jenisUjian: config.jenisUjian,
      namaMapel: config.namaMapel,
      namaUniversitas: config.namaUniversitas,
      namaKelas: config.namaKelas,
      durasiMenit: config.durasiMenit,
      tampilkanPembahasan: config.tampilkanPembahasan,
      statusUjian: config.statusUjian,
      kodeSesi: config.kodeSesi
    }
  };
}

async function logoutSession(supabase, token) {
  const session = await getSessionByToken_(supabase, token, null);
  if (session && session.role === 'ADMIN') {
    await supabase
      .from(TABLES.SESI)
      .update({ status_sesi: 'LOGOUT', last_updated: new Date().toISOString() })
      .eq('id_sesi', session.idSesi);
  }
  return { success: true };
}

// ============================================================================
// PENGAMBILAN SOAL, SINKRONISASI & PELANGGARAN TAB (MAHASISWA)
// ============================================================================

async function getQuestionsForStudent(supabase, token) {
  const session = await requireStudentSession_(supabase, token);
  const config = await getExamConfig_(supabase);

  if (config.statusUjian !== 'AKTIF') {
    throw new Error('Status ujian sedang ditutup oleh administrator.');
  }

  const now = Date.now();
  const sisaDetik = Math.max(0, Math.floor((session.batasWaktuMs - now) / 1000));
  if (sisaDetik <= 0) {
    const autoRes = await submitStudentExam(supabase, token, null, true);
    return {
      success: true,
      timeExpired: true,
      resultSummary: autoRes.resultSummary
    };
  }

  // KEAMANAN: Kolom kunci_jawaban & pembahasan TIDAK PERNAH diambil untuk mahasiswa!
  const { data: rows, error } = await supabase
    .from(TABLES.SOAL)
    .select('id_soal, nomor_soal, jenis_soal, teks_stimulus, gambar_stimulus_url, teks_soal, gambar_soal_url, pilihan_a, pilihan_b, pilihan_c, pilihan_d, bobot')
    .order('nomor_soal', { ascending: true });

  if (error) throw new Error('Gagal memuat daftar soal: ' + error.message);

  const questions = (rows || []).map((r, idx) => {
    const jenisRaw = String(r.jenis_soal || 'Pilihan Ganda').trim();
    const isKompleks = jenisRaw.toLowerCase().includes('kompleks');
    return {
      idSoal: String(r.id_soal),
      nomorSoal: Number(r.nomor_soal) || idx + 1,
      jenisSoal: isKompleks ? 'Pilihan Ganda Kompleks' : 'Pilihan Ganda',
      teksStimulus: sanitizeText_(r.teks_stimulus, true, 15000),
      gambarStimulusUrl: sanitizeImageUrl_(r.gambar_stimulus_url),
      teksSoal: sanitizeText_(r.teks_soal, false, 5000),
      gambarSoalUrl: sanitizeImageUrl_(r.gambar_soal_url),
      pilihan: {
        A: sanitizeText_(r.pilihan_a, false, 2000),
        B: sanitizeText_(r.pilihan_b, false, 2000),
        C: sanitizeText_(r.pilihan_c, false, 2000),
        D: sanitizeText_(r.pilihan_d, false, 2000)
      },
      bobot: Math.max(0, Number(r.bobot) || 1)
    };
  });

  const savedProgress = {
    answers: (session.jawabanSementara && session.jawabanSementara.answers) || {},
    doubtful: Array.isArray(session.jawabanSementara && session.jawabanSementara.doubtful)
      ? session.jawabanSementara.doubtful
      : []
  };

  return {
    success: true,
    timeExpired: false,
    questions,
    sisaDetik,
    batasWaktuMs: session.batasWaktuMs,
    pelanggaranTab: session.pelanggaranTab,
    savedProgress,
    examInfo: {
      jenisUjian: config.jenisUjian,
      namaMapel: config.namaMapel,
      namaUniversitas: config.namaUniversitas,
      namaKelas: config.namaKelas,
      durasiMenit: config.durasiMenit
    }
  };
}

async function syncStudentProgress(supabase, token, answersMap, doubtfulList) {
  const session = await requireStudentSession_(supabase, token);
  const now = Date.now();

  if (now > session.batasWaktuMs + SUBMIT_GRACE_PERIOD_MS) {
    return { success: false, timeExpired: true, message: 'Waktu ujian telah habis.' };
  }

  const sanitizedAnswers = sanitizeAnswersMap_(answersMap);
  const sanitizedDoubtful = Array.isArray(doubtfulList)
    ? doubtfulList.map((id) => String(id).trim()).slice(0, 500)
    : [];

  const { error } = await supabase
    .from(TABLES.SESI)
    .update({
      jawaban_sementara_json: {
        answers: sanitizedAnswers,
        doubtful: sanitizedDoubtful
      },
      last_updated: new Date().toISOString()
    })
    .eq('id_sesi', session.idSesi);

  if (error) throw new Error(error.message);

  return {
    success: true,
    sisaDetik: Math.max(0, Math.floor((session.batasWaktuMs - now) / 1000))
  };
}

async function recordTabViolation(supabase, token, reason) {
  const session = await requireStudentSession_(supabase, token);

  const { data: latestRow } = await supabase
    .from(TABLES.SESI)
    .select('pelanggaran_tab, log_pelanggaran_json')
    .eq('id_sesi', session.idSesi)
    .single();

  const currentCount = Number(latestRow && latestRow.pelanggaran_tab) || 0;
  const newCount = currentCount + 1;

  let logs = Array.isArray(latestRow && latestRow.log_pelanggaran_json)
    ? [...latestRow.log_pelanggaran_json]
    : [];

  logs.push({
    ke: newCount,
    waktu: new Date().toISOString(),
    alasan: sanitizeText_(reason || 'Perpindahan tab/jendela terdeteksi', false, 200)
  });

  if (logs.length > 100) {
    logs = logs.slice(logs.length - 100);
  }

  await supabase
    .from(TABLES.SESI)
    .update({
      pelanggaran_tab: newCount,
      log_pelanggaran_json: logs,
      last_updated: new Date().toISOString()
    })
    .eq('id_sesi', session.idSesi);

  return {
    success: true,
    pelanggaranTab: newCount
  };
}

// ============================================================================
// PENILAIAN OTOMATIS & PENGUMPULAN UJIAN (ANTI-DOUBLE-SUBMIT)
// ============================================================================

async function submitStudentExam(supabase, token, finalAnswersMap, isAutoSubmit) {
  const session = await getSessionByToken_(supabase, token, 'MAHASISWA');
  if (!session) {
    return { success: false, message: 'Sesi ujian tidak valid atau tidak ditemukan.' };
  }

  const config = await getExamConfig_(supabase);

  // 1. Cek idempotensi (cegah pengumpulan ganda)
  const existingResult = await findSubmittedResult_(supabase, session.namaUser, session.kelas, session.kodeSesiUjian);
  if (existingResult || session.statusSesi === 'SELESAI') {
    const reviewData = config.tampilkanPembahasan === 'YA' && existingResult
      ? await buildStudentReviewFromDetail_(supabase, existingResult.detailJawaban)
      : [];
    return {
      success: true,
      duplicatePrevented: true,
      message: 'Ujian sudah dikumpulkan sebelumnya. Menampilkan hasil tersimpan.',
      resultSummary: existingResult
        ? {
            timestamp: existingResult.timestamp,
            nilaiAkhir: existingResult.nilaiAkhir,
            totalBenar: existingResult.totalBenar,
            totalSalah: existingResult.totalSalah,
            pelanggaranTab: existingResult.pelanggaranTab,
            tampilkanPembahasan: config.tampilkanPembahasan === 'YA',
            reviewSoal: reviewData
          }
        : null
    };
  }

  // Kunci sesi secara atomik sebelum menilai agar request paralel tidak menggandakan hasil
  const { data: lockedRows, error: lockErr } = await supabase
    .from(TABLES.SESI)
    .update({ status_sesi: 'SELESAI', last_updated: new Date().toISOString() })
    .eq('id_sesi', session.idSesi)
    .eq('status_sesi', 'AKTIF')
    .select('pelanggaran_tab, jawaban_sementara_json');

  if (lockErr || !lockedRows || lockedRows.length === 0) {
    const retryResult = await findSubmittedResult_(supabase, session.namaUser, session.kelas, session.kodeSesiUjian);
    return {
      success: true,
      duplicatePrevented: true,
      message: 'Ujian sedang diproses atau sudah dikumpulkan.',
      resultSummary: retryResult
        ? {
            timestamp: retryResult.timestamp,
            nilaiAkhir: retryResult.nilaiAkhir,
            totalBenar: retryResult.totalBenar,
            totalSalah: retryResult.totalSalah,
            pelanggaranTab: retryResult.pelanggaranTab,
            tampilkanPembahasan: false,
            reviewSoal: []
          }
        : null
    };
  }

  const now = Date.now();
  const isLate = now > session.batasWaktuMs + SUBMIT_GRACE_PERIOD_MS;

  const serverSavedAnswers = (lockedRows[0].jawaban_sementara_json && lockedRows[0].jawaban_sementara_json.answers) || {};
  const clientAnswers = sanitizeAnswersMap_(finalAnswersMap);
  const effectiveAnswers = isLate && Object.keys(serverSavedAnswers).length > 0
    ? serverSavedAnswers
    : Object.assign({}, serverSavedAnswers, clientAnswers);

  // 2. Ambil soal lengkap beserta kunci & bobot
  const { data: soalList, error: soalErr } = await supabase
    .from(TABLES.SOAL)
    .select('*')
    .order('nomor_soal', { ascending: true });
  if (soalErr) throw new Error(soalErr.message);

  let totalBenar = 0;
  let totalSalah = 0;
  let skorDiperoleh = 0;
  let totalBobotMaksimal = 0;
  const detailJawaban = [];

  for (let i = 0; i < (soalList || []).length; i++) {
    const soal = soalList[i];
    const jenisSoal = String(soal.jenis_soal || 'Pilihan Ganda').trim();
    const isKompleks = jenisSoal.toLowerCase().includes('kompleks');
    const rawUserAns = effectiveAnswers[soal.id_soal] || '';
    const normalizedUserArr = normalizeOptionList_(rawUserAns);
    const normalizedKeyArr = normalizeOptionList_(soal.kunci_jawaban);

    let isCorrect = false;
    if (normalizedKeyArr.length > 0 && normalizedUserArr.length > 0) {
      if (isKompleks) {
        isCorrect =
          normalizedUserArr.length === normalizedKeyArr.length &&
          normalizedUserArr.every((val, idx) => val === normalizedKeyArr[idx]);
      } else {
        isCorrect = normalizedUserArr.length === 1 && normalizedUserArr[0] === normalizedKeyArr[0];
      }
    }

    const bobot = Math.max(0, Number(soal.bobot) || 1);
    const poinSoal = isCorrect ? bobot : 0;
    totalBobotMaksimal += bobot;
    skorDiperoleh += poinSoal;

    if (isCorrect) totalBenar++;
    else totalSalah++;

    detailJawaban.push({
      idSoal: soal.id_soal,
      nomorSoal: Number(soal.nomor_soal) || i + 1,
      jenisSoal,
      jawabanPeserta: normalizedUserArr.join(','),
      benar: isCorrect,
      bobot,
      skor: poinSoal
    });
  }

  const nilaiAkhir = totalBobotMaksimal > 0
    ? Math.round((skorDiperoleh / totalBobotMaksimal) * 10000) / 100
    : 0;

  const latestViolations = Number(lockedRows[0].pelanggaran_tab) || 0;
  const statusPengumpulan = isAutoSubmit || isLate ? 'OTOMATIS_WAKTU_HABIS' : 'DIKUMPULKAN_MANUAL';
  const waktuSubmit = new Date();

  const { error: insHasilErr } = await supabase.from(TABLES.HASIL).insert({
    timestamp: waktuSubmit.toISOString(),
    nama_mahasiswa: session.namaUser,
    kelas: session.kelas,
    nilai_akhir: nilaiAkhir,
    total_benar: totalBenar,
    total_salah: totalSalah,
    pelanggaran_tab: latestViolations,
    detail_jawaban_json: detailJawaban,
    id_sesi: session.idSesi,
    kode_sesi_ujian: session.kodeSesiUjian,
    status_pengumpulan: statusPengumpulan
  });
  if (insHasilErr) throw new Error('Gagal menyimpan hasil ujian: ' + insHasilErr.message);

  const allowReview = config.tampilkanPembahasan === 'YA';
  const reviewSoal = allowReview
    ? (soalList || []).map((soal, idx) => {
        const det = detailJawaban[idx];
        return {
          idSoal: soal.id_soal,
          nomorSoal: Number(soal.nomor_soal) || idx + 1,
          jenisSoal: String(soal.jenis_soal || 'Pilihan Ganda'),
          teksSoal: String(soal.teks_soal || ''),
          pilihan: {
            A: String(soal.pilihan_a || ''),
            B: String(soal.pilihan_b || ''),
            C: String(soal.pilihan_c || ''),
            D: String(soal.pilihan_d || '')
          },
          jawabanPeserta: det.jawabanPeserta || '-',
          kunciJawaban: String(soal.kunci_jawaban || ''),
          benar: det.benar,
          bobot: Math.max(0, Number(soal.bobot) || 1),
          pembahasan: String(soal.pembahasan || '')
        };
      })
    : [];

  return {
    success: true,
    message: 'Ujian berhasil dikumpulkan dan dinilai.',
    resultSummary: {
      timestamp: formatTimestampWIB_(waktuSubmit),
      nilaiAkhir,
      totalBenar,
      totalSalah,
      totalSoal: (soalList || []).length,
      pelanggaranTab: latestViolations,
      statusPengumpulan,
      tampilkanPembahasan: allowReview,
      reviewSoal
    }
  };
}

async function findSubmittedResult_(supabase, namaMahasiswa, kelas, kodeSesi) {
  const { data: rows } = await supabase
    .from(TABLES.HASIL)
    .select('*')
    .order('id', { ascending: false });

  for (const r of (rows || [])) {
    const rNama = String(r.nama_mahasiswa || '').trim();
    const rKelas = String(r.kelas || '').trim();
    const rKodeSesi = String(r.kode_sesi_ujian || '').trim();

    if (
      rNama.toLowerCase() === namaMahasiswa.toLowerCase() &&
      rKelas.toLowerCase() === kelas.toLowerCase() &&
      (!rKodeSesi || rKodeSesi === kodeSesi)
    ) {
      return {
        timestamp: formatTimestampWIB_(r.timestamp),
        namaMahasiswa: rNama,
        kelas: rKelas,
        nilaiAkhir: Number(r.nilai_akhir) || 0,
        totalBenar: Number(r.total_benar) || 0,
        totalSalah: Number(r.total_salah) || 0,
        pelanggaranTab: Number(r.pelanggaran_tab) || 0,
        detailJawaban: Array.isArray(r.detail_jawaban_json) ? r.detail_jawaban_json : []
      };
    }
  }
  return null;
}

async function buildStudentReviewFromDetail_(supabase, detailArr) {
  const detailMap = {};
  for (const d of (detailArr || [])) {
    detailMap[d.idSoal] = d;
  }

  const { data: soalRows } = await supabase
    .from(TABLES.SOAL)
    .select('*')
    .order('nomor_soal', { ascending: true });

  return (soalRows || []).map((r, idx) => {
    const det = detailMap[r.id_soal] || {};
    return {
      idSoal: r.id_soal,
      nomorSoal: Number(r.nomor_soal) || idx + 1,
      jenisSoal: String(r.jenis_soal || 'Pilihan Ganda'),
      teksSoal: String(r.teks_soal || ''),
      pilihan: {
        A: String(r.pilihan_a || ''),
        B: String(r.pilihan_b || ''),
        C: String(r.pilihan_c || ''),
        D: String(r.pilihan_d || '')
      },
      jawabanPeserta: det.jawabanPeserta || '-',
      kunciJawaban: String(r.kunci_jawaban || ''),
      benar: Boolean(det.benar),
      bobot: Number(r.bobot) || 1,
      pembahasan: String(r.pembahasan || '')
    };
  });
}

// ============================================================================
// FUNGSI DASHBOARD ADMIN (SOAL, KONFIGURASI, MAHASISWA, REKAP, ANALISIS BUTIR)
// ============================================================================

async function getAdminDashboardData(supabase, token) {
  await requireAdminSession_(supabase, token);
  const config = await getExamConfig_(supabase);

  const { data: soalRows } = await supabase
    .from(TABLES.SOAL)
    .select('*')
    .order('nomor_soal', { ascending: true });

  const questions = (soalRows || []).map((r, idx) => ({
    idSoal: String(r.id_soal),
    nomorSoal: Number(r.nomor_soal) || idx + 1,
    jenisSoal: String(r.jenis_soal || 'Pilihan Ganda').trim(),
    teksStimulus: String(r.teks_stimulus || ''),
    gambarStimulusUrl: String(r.gambar_stimulus_url || ''),
    teksSoal: String(r.teks_soal || ''),
    gambarSoalUrl: String(r.gambar_soal_url || ''),
    pilihanA: String(r.pilihan_a || ''),
    pilihanB: String(r.pilihan_b || ''),
    pilihanC: String(r.pilihan_c || ''),
    pilihanD: String(r.pilihan_d || ''),
    kunciJawaban: String(r.kunci_jawaban || '').trim(),
    pembahasan: String(r.pembahasan || ''),
    bobot: Number(r.bobot) || 1
  }));

  const { data: mhsRows } = await supabase
    .from(TABLES.MAHASISWA)
    .select('nama_mahasiswa, kelas, nim')
    .order('id', { ascending: true });

  const students = (mhsRows || []).map((m) => ({
    namaMahasiswa: String(m.nama_mahasiswa || '').trim(),
    kelas: String(m.kelas || '').trim(),
    nim: String(m.nim || '').trim()
  }));

  const hasNimCol = students.some((s) => s.nim !== '');
  const resultsRes = await getExamResultsForAdmin(supabase, token, '');
  const analysisRes = await getItemAnalysisForAdmin(supabase, token, '');

  return {
    success: true,
    config: {
      jenisUjian: config.jenisUjian,
      namaMapel: config.namaMapel,
      namaUniversitas: config.namaUniversitas,
      namaKelas: config.namaKelas,
      durasiMenit: config.durasiMenit,
      tampilkanPembahasan: config.tampilkanPembahasan,
      statusUjian: config.statusUjian,
      kodeSesi: config.kodeSesi
    },
    questions,
    students,
    hasNimColumn: hasNimCol,
    results: resultsRes.results || [],
    analysis: analysisRes.analysis || null
  };
}

async function saveSingleQuestion(supabase, token, questionPayload) {
  await requireAdminSession_(supabase, token);
  if (!questionPayload || typeof questionPayload !== 'object') {
    throw new Error('Data soal tidak valid.');
  }

  const nomorSoal = parseInt(questionPayload.nomorSoal, 10);
  if (Number.isNaN(nomorSoal) || nomorSoal < 1) {
    throw new Error('Nomor soal harus berupa angka bulat positif (>= 1).');
  }

  const jenisRaw = String(questionPayload.jenisSoal || 'Pilihan Ganda').trim();
  const isKompleks = jenisRaw.toLowerCase().includes('kompleks');
  const jenisSoal = isKompleks ? 'Pilihan Ganda Kompleks' : 'Pilihan Ganda';

  const teksStimulus = sanitizeText_(questionPayload.teksStimulus, true, 15000);
  const gambarStimulusUrl = sanitizeImageUrl_(questionPayload.gambarStimulusUrl);
  const teksSoal = sanitizeText_(questionPayload.teksSoal, false, 5000);
  const gambarSoalUrl = sanitizeImageUrl_(questionPayload.gambarSoalUrl);

  const pilihanA = sanitizeText_(questionPayload.pilihanA, false, 2000);
  const pilihanB = sanitizeText_(questionPayload.pilihanB, false, 2000);
  const pilihanC = sanitizeText_(questionPayload.pilihanC, false, 2000);
  const pilihanD = sanitizeText_(questionPayload.pilihanD, false, 2000);

  if (!teksSoal) throw new Error('Teks pertanyaan wajib diisi.');
  if (!pilihanA || !pilihanB || !pilihanC || !pilihanD) {
    throw new Error('Seluruh pilihan jawaban (A, B, C, dan D) wajib diisi.');
  }

  const kunciArr = normalizeOptionList_(questionPayload.kunciJawaban);
  if (kunciArr.length === 0) throw new Error('Kunci jawaban wajib dipilih (minimal 1 opsi A-D).');
  if (!isKompleks && kunciArr.length > 1) {
    throw new Error('Soal Pilihan Ganda tunggal hanya boleh memiliki 1 kunci jawaban.');
  }
  if (isKompleks && kunciArr.length < 2) {
    throw new Error('Soal Pilihan Ganda Kompleks minimal memiliki 2 kunci jawaban.');
  }

  const pembahasan = sanitizeText_(questionPayload.pembahasan, false, 5000);
  const bobot = Number(questionPayload.bobot);
  if (Number.isNaN(bobot) || bobot <= 0) {
    throw new Error('Bobot soal harus lebih besar dari 0.');
  }

  let idSoal = String(questionPayload.idSoal || '').trim();
  let isUpdate = false;

  if (idSoal) {
    const { data: exist } = await supabase
      .from(TABLES.SOAL)
      .select('id_soal')
      .eq('id_soal', idSoal)
      .limit(1);
    if (exist && exist.length > 0) isUpdate = true;
  } else {
    idSoal = 'SOAL-' + crypto.randomUUID().substring(0, 6).toUpperCase();
  }

  const rowObj = {
    id_soal: idSoal,
    nomor_soal: nomorSoal,
    jenis_soal: jenisSoal,
    teks_stimulus: teksStimulus,
    gambar_stimulus_url: gambarStimulusUrl,
    teks_soal: teksSoal,
    gambar_soal_url: gambarSoalUrl,
    pilihan_a: pilihanA,
    pilihan_b: pilihanB,
    pilihan_c: pilihanC,
    pilihan_d: pilihanD,
    kunci_jawaban: kunciArr.join(','),
    pembahasan,
    bobot
  };

  const { error } = await supabase
    .from(TABLES.SOAL)
    .upsert(rowObj, { onConflict: 'id_soal' });
  if (error) throw new Error('Gagal menyimpan soal: ' + error.message);

  return {
    success: true,
    message: isUpdate
      ? `Soal nomor ${nomorSoal} berhasil diperbarui.`
      : `Soal nomor ${nomorSoal} berhasil ditambahkan.`,
    idSoal
  };
}

async function deleteSingleQuestion(supabase, token, idSoal) {
  await requireAdminSession_(supabase, token);
  const targetId = String(idSoal || '').trim();
  if (!targetId) throw new Error('ID Soal tidak valid.');

  const { data, error } = await supabase
    .from(TABLES.SOAL)
    .delete()
    .eq('id_soal', targetId)
    .select('id_soal');

  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error('Soal dengan ID tersebut tidak ditemukan.');

  return { success: true, message: 'Soal berhasil dihapus dari bank soal.' };
}

async function saveExamConfig(supabase, token, configPayload) {
  await requireAdminSession_(supabase, token);
  if (!configPayload || typeof configPayload !== 'object') {
    throw new Error('Data konfigurasi tidak valid.');
  }

  const durasi = parseInt(configPayload.durasiMenit, 10);
  if (Number.isNaN(durasi) || durasi < 1 || durasi > 600) {
    throw new Error('Durasi ujian harus antara 1 hingga 600 menit.');
  }

  const updates = [
    { kunci_pengaturan: 'JENIS_UJIAN', nilai_pengaturan: sanitizeText_(configPayload.jenisUjian, false, 200) || DEFAULT_CONFIG.JENIS_UJIAN },
    { kunci_pengaturan: 'NAMA_MAPEL', nilai_pengaturan: sanitizeText_(configPayload.namaMapel, false, 200) || DEFAULT_CONFIG.NAMA_MAPEL },
    { kunci_pengaturan: 'NAMA_UNIVERSITAS', nilai_pengaturan: sanitizeText_(configPayload.namaUniversitas, false, 200) || DEFAULT_CONFIG.NAMA_UNIVERSITAS },
    { kunci_pengaturan: 'NAMA_KELAS', nilai_pengaturan: sanitizeText_(configPayload.namaKelas, false, 150) || DEFAULT_CONFIG.NAMA_KELAS },
    { kunci_pengaturan: 'DURASI_MENIT', nilai_pengaturan: String(durasi) },
    { kunci_pengaturan: 'TAMPILKAN_PEMBAHASAN', nilai_pengaturan: String(configPayload.tampilkanPembahasan).toUpperCase() === 'YA' ? 'YA' : 'TIDAK' },
    { kunci_pengaturan: 'STATUS_UJIAN', nilai_pengaturan: String(configPayload.statusUjian).toUpperCase() === 'DITUTUP' ? 'DITUTUP' : 'AKTIF' },
    { kunci_pengaturan: 'KODE_SESI', nilai_pengaturan: sanitizeText_(configPayload.kodeSesi, false, 60) || DEFAULT_CONFIG.KODE_SESI }
  ].map((item) => ({ ...item, updated_at: new Date().toISOString() }));

  const { error } = await supabase
    .from(TABLES.KONFIGURASI)
    .upsert(updates, { onConflict: 'kunci_pengaturan' });
  if (error) throw new Error(error.message);

  return { success: true, message: 'Konfigurasi ujian berhasil disimpan.' };
}

async function changeAdminPassword(supabase, token, oldPassword, newPassword) {
  await requireAdminSession_(supabase, token);
  const config = await getExamConfig_(supabase);
  if (!verifyPassword_(oldPassword, config.adminPasswordHash)) {
    throw new Error('Password admin lama tidak cocok.');
  }
  if (!newPassword || String(newPassword).length < 6) {
    throw new Error('Password admin baru minimal 6 karakter.');
  }

  const newHash = hashPassword_(String(newPassword));
  const { error } = await supabase
    .from(TABLES.KONFIGURASI)
    .upsert(
      { kunci_pengaturan: 'ADMIN_PASSWORD_HASH', nilai_pengaturan: newHash, updated_at: new Date().toISOString() },
      { onConflict: 'kunci_pengaturan' }
    );
  if (error) throw new Error(error.message);

  return { success: true, message: 'Password admin berhasil diperbarui.' };
}

async function saveStudentAccount(supabase, token, studentPayload) {
  await requireAdminSession_(supabase, token);
  const nama = sanitizeText_(studentPayload.namaMahasiswa, false, 150);
  const kelas = sanitizeText_(studentPayload.kelas, false, 100);
  const rawPassword = String(studentPayload.password || '');
  const nim = studentPayload.nim !== undefined ? sanitizeText_(studentPayload.nim, false, 50) : undefined;

  if (!nama || !kelas) {
    throw new Error('Nama mahasiswa dan kelas wajib diisi.');
  }

  const { data: rows } = await supabase
    .from(TABLES.MAHASISWA)
    .select('id, nama_mahasiswa');

  const existing = (rows || []).find(
    (r) => String(r.nama_mahasiswa || '').trim().toLowerCase() === nama.toLowerCase()
  );

  if (existing) {
    const updatePayload = { nama_mahasiswa: nama, kelas };
    if (rawPassword) updatePayload.password = hashPassword_(rawPassword);
    if (nim !== undefined) updatePayload.nim = nim;

    const { error } = await supabase
      .from(TABLES.MAHASISWA)
      .update(updatePayload)
      .eq('id', existing.id);
    if (error) throw new Error(error.message);
  } else {
    if (!rawPassword || rawPassword.length < 4) {
      throw new Error('Password awal mahasiswa minimal 4 karakter.');
    }
    const { error } = await supabase.from(TABLES.MAHASISWA).insert({
      nama_mahasiswa: nama,
      kelas,
      password: hashPassword_(rawPassword),
      nim: nim || ''
    });
    if (error) throw new Error(error.message);
  }

  return { success: true, message: 'Data akun mahasiswa berhasil disimpan.' };
}

async function deleteStudentAccount(supabase, token, namaMahasiswa) {
  await requireAdminSession_(supabase, token);
  const target = String(namaMahasiswa || '').trim().toLowerCase();
  if (!target) throw new Error('Nama mahasiswa tidak valid.');

  const { data: rows } = await supabase
    .from(TABLES.MAHASISWA)
    .select('id, nama_mahasiswa');

  const matched = (rows || []).find(
    (r) => String(r.nama_mahasiswa || '').trim().toLowerCase() === target
  );
  if (!matched) throw new Error('Akun mahasiswa tidak ditemukan.');

  const { error } = await supabase
    .from(TABLES.MAHASISWA)
    .delete()
    .eq('id', matched.id);
  if (error) throw new Error(error.message);

  return { success: true, message: 'Akun mahasiswa berhasil dihapus.' };
}

async function getExamResultsForAdmin(supabase, token, kodeSesiFilter) {
  await requireAdminSession_(supabase, token);

  const { data: mhsRows } = await supabase
    .from(TABLES.MAHASISWA)
    .select('nama_mahasiswa, nim');

  const nimLookup = {};
  let hasNimCol = false;
  for (const m of (mhsRows || [])) {
    const nm = String(m.nama_mahasiswa || '').trim().toLowerCase();
    const nimVal = String(m.nim || '').trim();
    if (nimVal) hasNimCol = true;
    if (nm) nimLookup[nm] = nimVal;
  }

  const filterSesi = String(kodeSesiFilter || '').trim();
  const { data: rows, error } = await supabase
    .from(TABLES.HASIL)
    .select('*')
    .order('id', { ascending: false });

  if (error) throw new Error(error.message);

  const results = [];
  for (const r of (rows || [])) {
    const nama = String(r.nama_mahasiswa || '').trim();
    if (!nama) continue;

    const kodeSesi = String(r.kode_sesi_ujian || '').trim();
    if (filterSesi && kodeSesi && kodeSesi !== filterSesi) continue;

    results.push({
      timestampIso: String(r.timestamp || ''),
      timestamp: formatTimestampWIB_(r.timestamp),
      namaMahasiswa: nama,
      nim: nimLookup[nama.toLowerCase()] || '',
      kelas: String(r.kelas || '').trim(),
      nilaiAkhir: Number(r.nilai_akhir) || 0,
      totalBenar: Number(r.total_benar) || 0,
      totalSalah: Number(r.total_salah) || 0,
      pelanggaranTab: Number(r.pelanggaran_tab) || 0,
      idSesi: String(r.id_sesi || '').trim(),
      kodeSesi,
      statusPengumpulan: String(r.status_pengumpulan || 'DIKUMPULKAN').trim()
    });
  }

  return {
    success: true,
    results,
    hasNimColumn: hasNimCol
  };
}

// ============================================================================
// ANALISIS BUTIR SOAL PSIKOMETRIK (P, D, POINT-BISERIAL r, ALPHA CRONBACH)
// ============================================================================

async function getItemAnalysisForAdmin(supabase, token, kodeSesiFilter) {
  await requireAdminSession_(supabase, token);

  const { data: soalRows } = await supabase
    .from(TABLES.SOAL)
    .select('*')
    .order('nomor_soal', { ascending: true });

  const soalList = (soalRows || []).map((r, idx) => ({
    idSoal: String(r.id_soal || '').trim(),
    nomorSoal: Number(r.nomor_soal) || idx + 1,
    jenisSoal: String(r.jenis_soal || 'Pilihan Ganda').trim(),
    teksStimulus: String(r.teks_stimulus || '').trim(),
    gambarStimulusUrl: String(r.gambar_stimulus_url || '').trim(),
    teksSoal: String(r.teks_soal || '').trim(),
    gambarSoalUrl: String(r.gambar_soal_url || '').trim(),
    pilihanA: String(r.pilihan_a || '').trim(),
    pilihanB: String(r.pilihan_b || '').trim(),
    pilihanC: String(r.pilihan_c || '').trim(),
    pilihanD: String(r.pilihan_d || '').trim(),
    kunciJawaban: String(r.kunci_jawaban || '').trim(),
    pembahasan: String(r.pembahasan || '').trim(),
    bobot: Number(r.bobot) || 1
  }));

  const { data: hasilRows } = await supabase
    .from(TABLES.HASIL)
    .select('nama_mahasiswa, nilai_akhir, detail_jawaban_json, kode_sesi_ujian');

  const filterSesi = String(kodeSesiFilter || '').trim();
  const participants = [];

  for (const r of (hasilRows || [])) {
    const nama = String(r.nama_mahasiswa || '').trim();
    if (!nama) continue;
    const kodeSesi = String(r.kode_sesi_ujian || '').trim();
    if (filterSesi && kodeSesi && kodeSesi !== filterSesi) continue;

    const detailArr = Array.isArray(r.detail_jawaban_json) ? r.detail_jawaban_json : [];
    const detailById = {};
    for (const d of detailArr) {
      detailById[d.idSoal] = d;
    }

    participants.push({
      nama,
      totalSkor: Number(r.nilai_akhir) || 0,
      detailById
    });
  }

  const N = participants.length;
  const K = soalList.length;

  const sortedParticipants = [...participants].sort((a, b) => b.totalSkor - a.totalSkor);
  const groupSize = N >= 6 ? Math.max(2, Math.round(N * 0.27)) : (N >= 2 ? Math.floor(N / 2) : 0);
  const upperGroup = groupSize > 0 ? sortedParticipants.slice(0, groupSize) : [];
  const lowerGroup = groupSize > 0 ? sortedParticipants.slice(N - groupSize) : [];
  const rTabelKritis = N >= 3 ? getCriticalRValue_(N - 2) : null;

  let sumItemVariances = 0;
  const totalScores = participants.map((p) => p.totalSkor);
  const totalVariance = calculateSampleVariance_(totalScores);

  const itemsAnalysis = soalList.map((soal) => {
    const kualitatifNotes = [];
    if (!soal.teksStimulus && !soal.gambarStimulusUrl) kualitatifNotes.push('Tanpa stimulus');
    else kualitatifNotes.push('Memiliki stimulus');
    if (!soal.pembahasan) kualitatifNotes.push('Belum ada pembahasan');

    const optLengths = [soal.pilihanA.length, soal.pilihanB.length, soal.pilihanC.length, soal.pilihanD.length];
    const maxOpt = Math.max(...optLengths);
    const minOpt = Math.min(...optLengths);
    if (minOpt > 0 && maxOpt / minOpt > 3.5) kualitatifNotes.push('Panjang opsi kurang homogen');
    else kualitatifNotes.push('Konstruksi opsi A-D lengkap & proporsional');

    if (N === 0) {
      return {
        idSoal: soal.idSoal,
        nomorSoal: soal.nomorSoal,
        jenisSoal: soal.jenisSoal,
        kunciJawaban: soal.kunciJawaban,
        jumlahPeserta: 0,
        analisisKualitatif: kualitatifNotes.join('; '),
        distribusiOpsi: 'Belum ada data jawaban',
        tingkatKesukaran: null,
        kategoriKesukaran: 'Data Belum Cukup (N = 0)',
        dayaPembeda: null,
        kategoriDayaPembeda: 'Data Belum Cukup (N = 0)',
        validitasR: null,
        rTabel: null,
        kategoriValiditas: 'Data Belum Cukup (N = 0)',
        statusButir: 'Menunggu Data Ujian',
        tindakLanjut: 'Laksanakan ujian terlebih dahulu agar perhitungan kuantitatif dapat dilakukan dari jawaban nyata.'
      };
    }

    let jumlahBenar = 0;
    const optionCounts = { A: 0, B: 0, C: 0, D: 0, KOSONG: 0 };
    const itemScores = [];

    for (let i = 0; i < N; i++) {
      const det = participants[i].detailById[soal.idSoal];
      const isCorrect = det && det.benar ? 1 : 0;
      if (isCorrect === 1) jumlahBenar++;
      itemScores.push(isCorrect);

      const ansStr = det && det.jawabanPeserta ? String(det.jawabanPeserta) : '';
      if (!ansStr) {
        optionCounts.KOSONG++;
      } else {
        for (const ch of ansStr.split(',')) {
          const opt = ch.trim().toUpperCase();
          if (Object.prototype.hasOwnProperty.call(optionCounts, opt)) {
            optionCounts[opt]++;
          }
        }
      }
    }

    sumItemVariances += calculateSampleVariance_(itemScores);

    const distribusiOpsi =
      `A:${optionCounts.A}, B:${optionCounts.B}, C:${optionCounts.C}, D:${optionCounts.D}` +
      (optionCounts.KOSONG > 0 ? `, Kosong:${optionCounts.KOSONG}` : '');

    const pVal = Math.round((jumlahBenar / N) * 1000) / 1000;
    let katKesukaran = 'Sedang (Ideal)';
    if (pVal > 0.70) katKesukaran = 'Mudah';
    else if (pVal < 0.30) katKesukaran = 'Sukar';

    let dVal = null;
    let katDayaPembeda = 'Data Belum Cukup (Minimal N >= 2)';
    if (groupSize >= 1) {
      let upperCorrect = 0;
      let lowerCorrect = 0;
      for (const u of upperGroup) {
        if (u.detailById[soal.idSoal] && u.detailById[soal.idSoal].benar) upperCorrect++;
      }
      for (const l of lowerGroup) {
        if (l.detailById[soal.idSoal] && l.detailById[soal.idSoal].benar) lowerCorrect++;
      }
      dVal = Math.round(((upperCorrect / groupSize) - (lowerCorrect / groupSize)) * 1000) / 1000;

      if (dVal >= 0.40) katDayaPembeda = 'Sangat Baik';
      else if (dVal >= 0.30) katDayaPembeda = 'Baik';
      else if (dVal >= 0.20) katDayaPembeda = 'Cukup (Perlu Revisi)';
      else if (dVal >= 0) katDayaPembeda = 'Jelek';
      else katDayaPembeda = 'Sangat Jelek (Negatif)';
    }

    let rVal = null;
    let katValiditas = 'Data Belum Cukup (Minimal N >= 3)';
    if (N >= 3) {
      const rawR = calculatePearsonCorrelation_(itemScores, totalScores);
      if (rawR === null) {
        katValiditas = 'Tidak Terdefinisi (Varians Skor 0 / Semua Benar atau Semua Salah)';
      } else {
        rVal = Math.round(rawR * 1000) / 1000;
        katValiditas = rVal > rTabelKritis
          ? `Valid (r > ${rTabelKritis.toFixed(3)})`
          : `Tidak Valid (r <= ${rTabelKritis.toFixed(3)})`;
      }
    }

    let statusButir = '';
    let tindakLanjut = '';
    if (N < 5) {
      statusButir = `Indikatif (Sampel N = ${N} Masih Terbatas)`;
      tindakLanjut = `Statistik dihitung dari ${N} peserta aktual, namun disarankan minimal N >= 10 peserta sebelum menarik keputusan psikometrik final.`;
    } else if (rVal !== null && rVal > rTabelKritis && dVal !== null && dVal >= 0.30 && pVal >= 0.25 && pVal <= 0.80) {
      statusButir = 'Diterima (Layak)';
      tindakLanjut = 'Pertahankan butir soal di bank soal; validitas empiris dan daya pembeda memenuhi kriteria.';
    } else if (dVal !== null && dVal < 0) {
      statusButir = 'Ditolak (Kritis)';
      tindakLanjut = 'Periksa kemungkinan kunci jawaban tertukar atau redaksi soal ambigu karena kelompok bawah menjawab benar lebih banyak daripada kelompok atas.';
    } else if ((rVal !== null && rVal <= rTabelKritis) || (dVal !== null && dVal < 0.20)) {
      statusButir = 'Perlu Revisi / Ganti';
      tindakLanjut = `Evaluasi pengecoh (distraktor) yang tidak berfungsi (${distribusiOpsi}) dan perjelas pokok soal.`;
    } else {
      statusButir = 'Revisi Ringan';
      tindakLanjut = `Butir cukup berfungsi, namun sesuaikan tingkat kesukaran (${katKesukaran}) atau perbaiki distribusi pengecoh.`;
    }

    return {
      idSoal: soal.idSoal,
      nomorSoal: soal.nomorSoal,
      jenisSoal: soal.jenisSoal,
      kunciJawaban: soal.kunciJawaban,
      jumlahPeserta: N,
      analisisKualitatif: kualitatifNotes.join('; '),
      distribusiOpsi,
      tingkatKesukaran: pVal,
      kategoriKesukaran: katKesukaran,
      dayaPembeda: dVal,
      kategoriDayaPembeda: katDayaPembeda,
      validitasR: rVal,
      rTabel: rTabelKritis ? Math.round(rTabelKritis * 1000) / 1000 : null,
      kategoriValiditas: katValiditas,
      statusButir,
      tindakLanjut
    };
  });

  let reliabilitasAlpha = null;
  let kategoriReliabilitas = 'Data Belum Cukup (Minimal N >= 2 dan K >= 2)';
  if (N >= 2 && K >= 2 && totalVariance > 0) {
    const alpha = (K / (K - 1)) * (1 - sumItemVariances / totalVariance);
    reliabilitasAlpha = Math.round(alpha * 1000) / 1000;
    if (reliabilitasAlpha >= 0.80) kategoriReliabilitas = 'Reliabilitas Sangat Tinggi';
    else if (reliabilitasAlpha >= 0.70) kategoriReliabilitas = 'Reliabilitas Tinggi (Memenuhi Standar)';
    else if (reliabilitasAlpha >= 0.50) kategoriReliabilitas = 'Reliabilitas Sedang';
    else kategoriReliabilitas = 'Reliabilitas Rendah';
  } else if (N >= 2 && K >= 2 && totalVariance === 0) {
    kategoriReliabilitas = 'Tidak Terdefinisi (Seluruh Peserta Memperoleh Nilai Identik)';
  }

  return {
    success: true,
    analysis: {
      jumlahPeserta: N,
      jumlahSoal: K,
      metodeDayaPembeda: N >= 6
        ? `Kelompok Atas & Bawah 27% Kelley (n = ${groupSize} per kelompok)`
        : (N >= 2 ? `Belah Dua 50% Atas & Bawah (n = ${groupSize} per kelompok)` : 'Belum tersedia'),
      rTabelAlpha05: rTabelKritis ? Math.round(rTabelKritis * 1000) / 1000 : null,
      reliabilitasAlpha,
      kategoriReliabilitas,
      catatanStatistik: N < 10
        ? `Peringatan Statistik: Jumlah responden nyata saat ini baru N = ${N}. Seluruh angka dihitung murni dari jawaban peserta yang masuk tanpa simulasi, namun stabilitas psikometrik memerlukan sampel lebih besar.`
        : `Analisis dihitung dari ${N} data jawaban peserta aktual menggunakan rumus Tingkat Kesukaran (P), Daya Pembeda (D), Korelasi Point-Biserial (r), dan Reliabilitas Alpha Cronbach.`,
      items: itemsAnalysis
    }
  };
}

function calculateSampleVariance_(arr) {
  const n = arr.length;
  if (n < 2) return 0;
  const mean = arr.reduce((acc, v) => acc + v, 0) / n;
  const sqDiff = arr.reduce((acc, v) => acc + (v - mean) ** 2, 0);
  return sqDiff / (n - 1);
}

function calculatePearsonCorrelation_(xArr, yArr) {
  const n = Math.min(xArr.length, yArr.length);
  if (n < 3) return null;
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0;
  for (let i = 0; i < n; i++) {
    sumX += xArr[i];
    sumY += yArr[i];
    sumXY += xArr[i] * yArr[i];
    sumX2 += xArr[i] * xArr[i];
    sumY2 += yArr[i] * yArr[i];
  }
  const num = n * sumXY - sumX * sumY;
  const denX = n * sumX2 - sumX * sumX;
  const denY = n * sumY2 - sumY * sumY;
  if (denX <= 0 || denY <= 0) return null;
  return num / Math.sqrt(denX * denY);
}

function getCriticalRValue_(df) {
  if (df < 1) return 1;
  const tTable = {
    1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571,
    6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228,
    11: 2.201, 12: 2.179, 13: 2.160, 14: 2.145, 15: 2.131,
    16: 2.120, 17: 2.110, 18: 2.101, 19: 2.093, 20: 2.086,
    21: 2.080, 22: 2.074, 23: 2.069, 24: 2.064, 25: 2.060,
    26: 2.056, 27: 2.052, 28: 2.048, 29: 2.045, 30: 2.042
  };
  const z = 1.959964;
  const tCrit = tTable[df] || (z + (Math.pow(z, 3) + z) / (4 * df));
  return tCrit / Math.sqrt(df + tCrit * tCrit);
}

// ============================================================================
// OPERASI BATCH (IMPOR & HAPUS MASSAL)
// ============================================================================

async function importQuestionsBatch(supabase, token, rowsArray) {
  await requireAdminSession_(supabase, token);
  if (!Array.isArray(rowsArray) || rowsArray.length === 0) {
    throw new Error('Tidak ada baris soal yang ditemukan di dalam file.');
  }

  let inserted = 0;
  let updated = 0;

  for (let i = 0; i < rowsArray.length; i++) {
    const item = rowsArray[i] || {};
    const payload = {
      idSoal: String(item.ID_Soal || item.idSoal || '').trim(),
      nomorSoal: parseInt(item.Nomor_Soal || item.nomorSoal || (i + 1), 10),
      jenisSoal: String(item.Jenis_Soal || item.jenisSoal || 'Pilihan Ganda').trim(),
      teksStimulus: item.Teks_Stimulus || item.teksStimulus || '',
      gambarStimulusUrl: item.Gambar_Stimulus_URL || item.gambarStimulusUrl || '',
      teksSoal: item.Teks_Soal || item.teksSoal || '',
      gambarSoalUrl: item.Gambar_Soal_URL || item.gambarSoalUrl || '',
      pilihanA: item.Pilihan_A || item.pilihanA || '',
      pilihanB: item.Pilihan_B || item.pilihanB || '',
      pilihanC: item.Pilihan_C || item.pilihanC || '',
      pilihanD: item.Pilihan_D || item.pilihanD || '',
      kunciJawaban: item.Kunci_Jawaban || item.kunciJawaban || '',
      pembahasan: item.Pembahasan || item.pembahasan || '',
      bobot: Number(item.Bobot || item.bobot || 10)
    };

    const existedBefore = Boolean(payload.idSoal);
    try {
      await saveSingleQuestion(supabase, token, payload);
    } catch (e) {
      throw new Error(`Baris data ke-${i + 1}: ${e.message}`);
    }
    if (existedBefore) updated++;
    else inserted++;
  }

  return {
    success: true,
    message: `Impor soal selesai: ${inserted} soal baru ditambahkan, ${updated} soal diperbarui.`
  };
}

async function importStudentsBatch(supabase, token, studentsArray) {
  await requireAdminSession_(supabase, token);
  if (!Array.isArray(studentsArray) || studentsArray.length === 0) {
    throw new Error('Tidak ada baris akun mahasiswa di dalam file.');
  }

  let count = 0;
  for (let i = 0; i < studentsArray.length; i++) {
    const s = studentsArray[i] || {};
    const nama = sanitizeText_(s.Nama_Mahasiswa || s.namaMahasiswa || '', false, 150);
    const kelas = sanitizeText_(s.Kelas || s.kelas || '', false, 100);
    const rawPass = String(s.Password || s.password || '').trim();
    const nim = sanitizeText_(s.NIM || s.nim || '', false, 50);

    if (!nama || !kelas) {
      throw new Error(`Baris mahasiswa ke-${i + 1}: Nama_Mahasiswa dan Kelas wajib diisi.`);
    }

    try {
      await saveStudentAccount(supabase, token, {
        namaMahasiswa: nama,
        kelas,
        password: rawPass,
        nim
      });
    } catch (e) {
      throw new Error(`Baris mahasiswa ke-${i + 1}: ${e.message}`);
    }
    count++;
  }

  return {
    success: true,
    message: `Berhasil mengimpor ${count} akun mahasiswa.`
  };
}

async function deleteQuestionsBatch(supabase, token, idSoalArray, deleteAll) {
  await requireAdminSession_(supabase, token);

  if (deleteAll === true) {
    const { data } = await supabase.from(TABLES.SOAL).select('id_soal');
    const total = (data || []).length;
    if (total === 0) return { success: true, message: 'Tidak ada data soal untuk dihapus.' };
    await supabase.from(TABLES.SOAL).delete().neq('id_soal', '');
    return { success: true, message: `Seluruh bank soal (${total} butir) berhasil dihapus.` };
  }

  if (!Array.isArray(idSoalArray) || idSoalArray.length === 0) {
    throw new Error('Pilih minimal satu soal yang ingin dihapus.');
  }

  const cleanIds = idSoalArray.map((id) => String(id || '').trim()).filter(Boolean);
  const { data } = await supabase
    .from(TABLES.SOAL)
    .delete()
    .in('id_soal', cleanIds)
    .select('id_soal');

  return {
    success: true,
    message: `${(data || []).length} butir soal terpilih berhasil dihapus.`
  };
}

async function deleteStudentsBatch(supabase, token, namesArray, deleteAll) {
  await requireAdminSession_(supabase, token);

  if (deleteAll === true) {
    const { data } = await supabase.from(TABLES.MAHASISWA).select('id');
    const total = (data || []).length;
    if (total === 0) return { success: true, message: 'Tidak ada akun mahasiswa untuk dihapus.' };
    await supabase.from(TABLES.MAHASISWA).delete().gt('id', 0);
    return { success: true, message: `Seluruh akun mahasiswa (${total} akun) berhasil dihapus.` };
  }

  if (!Array.isArray(namesArray) || namesArray.length === 0) {
    throw new Error('Pilih minimal satu akun mahasiswa yang ingin dihapus.');
  }

  const targetSet = new Set(namesArray.map((nm) => String(nm || '').trim().toLowerCase()).filter(Boolean));
  const { data: rows } = await supabase.from(TABLES.MAHASISWA).select('id, nama_mahasiswa');
  const idsToDelete = (rows || [])
    .filter((r) => targetSet.has(String(r.nama_mahasiswa || '').trim().toLowerCase()))
    .map((r) => r.id);

  if (idsToDelete.length > 0) {
    await supabase.from(TABLES.MAHASISWA).delete().in('id', idsToDelete);
  }

  return {
    success: true,
    message: `${idsToDelete.length} akun mahasiswa terpilih berhasil dihapus.`
  };
}

async function deleteExamResultsBatch(supabase, token, targetsArray, deleteAll) {
  await requireAdminSession_(supabase, token);

  if (deleteAll === true) {
    const { data } = await supabase.from(TABLES.HASIL).select('id');
    const total = (data || []).length;
    if (total === 0) return { success: true, message: 'Tidak ada data hasil ujian untuk dihapus.' };
    await supabase.from(TABLES.HASIL).delete().gt('id', 0);
    return { success: true, message: `Seluruh rekap hasil ujian (${total} data) berhasil dihapus.` };
  }

  if (!Array.isArray(targetsArray) || targetsArray.length === 0) {
    throw new Error('Pilih minimal satu baris rekap hasil ujian yang ingin dihapus.');
  }

  const keySet = new Set();
  for (const t of targetsArray) {
    if (!t) continue;
    const k = String(t.idSesi || '').trim() ||
      `${String(t.namaMahasiswa || '').trim().toLowerCase()}||${String(t.timestampIso || '').trim()}`;
    if (k) keySet.add(k);
  }

  const { data: rows } = await supabase.from(TABLES.HASIL).select('id, nama_mahasiswa, timestamp, id_sesi');
  const idsToDelete = (rows || [])
    .filter((r) => {
      const rNama = String(r.nama_mahasiswa || '').trim().toLowerCase();
      const rTsIso = String(r.timestamp || '');
      const rIdSesi = String(r.id_sesi || '').trim();
      return (rIdSesi && keySet.has(rIdSesi)) || keySet.has(`${rNama}||${rTsIso}`);
    })
    .map((r) => r.id);

  if (idsToDelete.length > 0) {
    await supabase.from(TABLES.HASIL).delete().in('id', idsToDelete);
  }

  return {
    success: true,
    message: `${idsToDelete.length} data rekap hasil ujian berhasil dihapus.`
  };
}

// ============================================================================
// ENTRY POINT VERCEL SERVERLESS FUNCTION (POST /api/cbt)
// ============================================================================

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Method Not Allowed. Gunakan POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const action = String(body.action || '').trim();
    const args = Array.isArray(body.args) ? body.args : [];
    const supabase = getSupabase_();

    const handlers = {
      setupDatabase: () => setupDatabase(supabase),
      verifyStudentLogin: () => verifyStudentLogin(supabase, args[0], args[1]),
      verifyAdminLogin: () => verifyAdminLogin(supabase, args[0]),
      logoutSession: () => logoutSession(supabase, args[0]),
      getQuestionsForStudent: () => getQuestionsForStudent(supabase, args[0]),
      syncStudentProgress: () => syncStudentProgress(supabase, args[0], args[1], args[2]),
      recordTabViolation: () => recordTabViolation(supabase, args[0], args[1]),
      submitStudentExam: () => submitStudentExam(supabase, args[0], args[1], args[2]),
      getAdminDashboardData: () => getAdminDashboardData(supabase, args[0]),
      saveSingleQuestion: () => saveSingleQuestion(supabase, args[0], args[1]),
      deleteSingleQuestion: () => deleteSingleQuestion(supabase, args[0], args[1]),
      saveExamConfig: () => saveExamConfig(supabase, args[0], args[1]),
      changeAdminPassword: () => changeAdminPassword(supabase, args[0], args[1], args[2]),
      saveStudentAccount: () => saveStudentAccount(supabase, args[0], args[1]),
      deleteStudentAccount: () => deleteStudentAccount(supabase, args[0], args[1]),
      getExamResultsForAdmin: () => getExamResultsForAdmin(supabase, args[0], args[1]),
      getItemAnalysisForAdmin: () => getItemAnalysisForAdmin(supabase, args[0], args[1]),
      importQuestionsBatch: () => importQuestionsBatch(supabase, args[0], args[1]),
      importStudentsBatch: () => importStudentsBatch(supabase, args[0], args[1]),
      deleteQuestionsBatch: () => deleteQuestionsBatch(supabase, args[0], args[1], args[2]),
      deleteStudentsBatch: () => deleteStudentsBatch(supabase, args[0], args[1], args[2]),
      deleteExamResultsBatch: () => deleteExamResultsBatch(supabase, args[0], args[1], args[2])
    };

    if (!Object.prototype.hasOwnProperty.call(handlers, action)) {
      return res.status(400).json({ success: false, message: `Fungsi backend '${action}' tidak dikenali.` });
    }

    const result = await handlers[action]();
    return res.status(200).json(result);
  } catch (err) {
    console.error('API CBT Error:', err);
    return res.status(200).json({
      success: false,
      message: err.message || 'Terjadi kesalahan pada server.'
    });
  }
};