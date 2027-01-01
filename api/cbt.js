const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

// =========================================================================
// INISIALISASI KLIEN SUPABASE (SERVER-SIDE SERVICE ROLE)
// =========================================================================
function getSupabaseClient() {
  const supabaseUrl = (process.env.SUPABASE_URL || '').trim();
  const supabaseKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  if (!supabaseUrl || !supabaseUrl.startsWith('http')) {
    throw new Error('SUPABASE_URL belum dikonfigurasi dengan benar di Environment Variables Vercel.');
  }
  if (!supabaseKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di Environment Variables Vercel.');
  }

  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
}

// =========================================================================
// KEBIJAKAN CORS WHITELIST DINAMIS (PRODUCTION & PREVIEW VERCEL)
// =========================================================================
function normalizeOrigin(value) {
  return String(value || '').trim().replace(/\/+$/, '').toLowerCase();
}

function getAllowedOrigins() {
  const defaultOrigins = ['https://cbt-supabase-gilt.vercel.app'];

  // Otomatis mengizinkan domain produksi, branch alias, & URL unik deployment Vercel milik proyek ini
  const vercelSystemOrigins = [
    process.env.VERCEL_PROJECT_PRODUCTION_URL,
    process.env.VERCEL_BRANCH_URL,
    process.env.VERCEL_URL
  ]
    .map(host => String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, ''))
    .filter(Boolean)
    .map(host => `https://${host}`);

  // Tambahan domain kustom manual via Environment Variables (opsional, dipisah koma)
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(o => normalizeOrigin(o))
    .filter(Boolean);

  return Array.from(
    new Set([...defaultOrigins, ...vercelSystemOrigins, ...envOrigins].map(normalizeOrigin))
  );
}

function isSamePreviewOrDevOrigin(req, normalizedOrigin) {
  const isNonProduction =
    process.env.VERCEL_ENV === 'preview' ||
    process.env.VERCEL_ENV === 'development' ||
    !process.env.VERCEL;
  if (!isNonProduction) return false;

  const rawHost = String(req.headers.host || '')
    .split(',')[0]
    .trim()
    .replace(/\/+$/, '')
    .toLowerCase();
  if (!rawHost) return false;

  const defaultProto = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(rawHost) ? 'http' : 'https';
  const rawProto = String(req.headers['x-forwarded-proto'] || defaultProto)
    .split(',')[0]
    .trim()
    .toLowerCase();
  const proto = rawProto === 'http' ? 'http' : 'https';

  return normalizedOrigin === `${proto}://${rawHost}`;
}

function applyCorsHeaders(req, res) {
  const origin = normalizeOrigin(req.headers.origin);
  const allowedOrigins = getAllowedOrigins();

  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Vary', 'Origin');

  if (!origin) {
    return true;
  }

  if (allowedOrigins.includes(origin) || isSamePreviewOrDevOrigin(req, origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    return true;
  }

  return false;
}

// =========================================================================
// RATE LIMITER LOGIN (TAHAN COLD START VERCEL & PER-AKUN)
// =========================================================================
const MAX_LOGIN_ATTEMPTS = 5;
const MAX_IP_LOGIN_ATTEMPTS = 60; // Aman untuk 1 kelas di balik 1 IP NAT kampus
const LOCKOUT_DURATION_MS = 5 * 60 * 1000; // Kunci sementara 5 menit

async function checkLoginRateLimit(supabase, rateKey) {
  if (!rateKey) return { allowed: true };
  try {
    const { data, error } = await supabase
      .from('login_rate_limits')
      .select('failed_count, locked_until')
      .eq('identifier', rateKey)
      .limit(1);

    if (error || !data || data.length === 0) {
      if (error) console.error('[RATE LIMIT CHECK ERROR]:', error.message);
      return { allowed: true };
    }

    const row = data[0];
    if (row.locked_until) {
      const lockMs = new Date(row.locked_until).getTime();
      const nowMs = Date.now();
      if (!Number.isNaN(lockMs) && lockMs > nowMs) {
        const sisaDetik = Math.ceil((lockMs - nowMs) / 1000);
        const menit = Math.floor(sisaDetik / 60);
        const detik = sisaDetik % 60;
        const waktuTunggu = menit > 0 ? `${menit} menit ${detik} detik` : `${detik} detik`;
        return {
          allowed: false,
          message: `Terlalu banyak percobaan login gagal. Akun dikunci sementara selama ${waktuTunggu}.`
        };
      }
    }

    return { allowed: true };
  } catch (e) {
    console.error('[RATE LIMIT CHECK ERROR]:', e.message);
    return { allowed: true };
  }
}

function getClientIp(req) {
  const fwd = String((req && req.headers && req.headers['x-forwarded-for']) || '').trim();
  if (fwd) return fwd.split(',')[0].trim().slice(0, 64);
  const realIp = String((req && req.headers && req.headers['x-real-ip']) || '').trim();
  if (realIp) return realIp.slice(0, 64);
  return 'unknown';
}

async function recordFailedLoginAttempt(supabase, rateKey, maxAttempts = MAX_LOGIN_ATTEMPTS) {
  const limit = Math.max(1, Number(maxAttempts) || MAX_LOGIN_ATTEMPTS);
  if (!rateKey) return { locked: false, remaining: limit };
  try {
    const lockoutSeconds = Math.max(30, Math.round(LOCKOUT_DURATION_MS / 1000));
    const { data, error } = await supabase.rpc('increment_login_rate_limit', {
      p_identifier: rateKey,
      p_max_attempts: limit,
      p_lockout_seconds: lockoutSeconds
    });

    if (!error && data) {
      const row = Array.isArray(data) ? data[0] : data;
      const nextCount = Number(row && row.failed_count) || 0;
      const isNowLocked = Boolean(row && row.is_locked);
      return {
        locked: isNowLocked,
        remaining: Math.max(0, limit - nextCount)
      };
    }

    if (error) {
      console.error('[RATE LIMIT RPC FALLBACK]:', error.message);
    }

    // Fallback bila fungsi RPC belum dijalankan di SQL Editor
    const nowMs = Date.now();
    const { data: rows } = await supabase
      .from('login_rate_limits')
      .select('failed_count, locked_until')
      .eq('identifier', rateKey)
      .limit(1);

    let prevCount = 0;
    if (rows && rows.length > 0) {
      const row = rows[0];
      const lockMs = row.locked_until ? new Date(row.locked_until).getTime() : 0;
      prevCount = lockMs && lockMs <= nowMs ? 0 : (Number(row.failed_count) || 0);
    }

    const nextCount = prevCount + 1;
    const isNowLocked = nextCount >= limit;
    const lockedUntil = isNowLocked ? new Date(nowMs + LOCKOUT_DURATION_MS).toISOString() : null;

    await supabase
      .from('login_rate_limits')
      .upsert([{
        identifier: rateKey,
        failed_count: nextCount,
        locked_until: lockedUntil,
        updated_at: new Date(nowMs).toISOString()
      }], { onConflict: 'identifier' });

    return {
      locked: isNowLocked,
      remaining: Math.max(0, limit - nextCount)
    };
  } catch (e) {
    console.error('[RATE LIMIT ERROR]:', e.message);
    return { locked: false, remaining: limit };
  }
}

async function clearLoginRateLimit(supabase, rateKey) {
  if (!rateKey) return;
  try {
    await supabase.from('login_rate_limits').delete().eq('identifier', rateKey);
  } catch (e) {}
}

// =========================================================================
// UTILITAS TOKEN ADMIN & TOKEN SESI TUNGGAL (SINGLE-DEVICE LOCK)
// =========================================================================
function getSigningSecret() {
  const secret = String(process.env.TOKEN_SIGNING_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!secret) {
    throw new Error('TOKEN_SIGNING_SECRET atau SUPABASE_SERVICE_ROLE_KEY belum dikonfigurasi di Environment Variables Vercel.');
  }
  return secret;
}

function createStaffToken(payloadObj) {
  const payload = Object.assign({}, payloadObj, {
    exp: Date.now() + 12 * 60 * 60 * 1000 // Berlaku 12 jam
  });
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', getSigningSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

function decodeAndVerifyStaffToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  let secret;
  try {
    secret = getSigningSecret();
  } catch (e) {
    return null;
  }
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || typeof payload.exp !== 'number' || Date.now() >= payload.exp) return null;
    const rawTv = payload.tokenVersion !== undefined ? payload.tokenVersion : payload.tv;
    const parsedTv = rawTv !== null && rawTv !== undefined && rawTv !== '' ? Number(rawTv) : NaN;
    const tokenVersion = Number.isInteger(parsedTv) && parsedTv >= 1 ? parsedTv : null;

    if (payload.role === 'admin' || payload.role === 'superadmin') {
      return {
        role: 'superadmin',
        dosenId: null,
        nidn: 'ADMIN',
        nama: 'Super Administrator',
        tokenVersion,
        exp: payload.exp
      };
    }
    if (payload.role === 'dosen' && payload.dosenId) {
      return {
        role: 'dosen',
        dosenId: String(payload.dosenId),
        nidn: String(payload.nidn || ''),
        nama: String(payload.nama || 'Dosen Pengampu'),
        tokenVersion,
        exp: payload.exp
      };
    }
    return null;
  } catch (e) {
    return null;
  }
}

function hashTokenForRevocation(token) {
  return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex');
}

function normalizeTokenVersion(val) {
  if (val === null || val === undefined || val === '') return 1;
  const num = Number(val);
  return Number.isInteger(num) && num >= 1 ? num : 1;
}

async function getAdminTokenVersion(supabase) {
  const { data, error } = await supabase
    .from('konfigurasi_ujian')
    .select('nilai_pengaturan')
    .eq('kunci_pengaturan', 'ADMIN_TOKEN_VERSION')
    .limit(1);

  if (error) {
    throw new Error('Gagal memeriksa versi sesi Super Administrator: ' + error.message);
  }
  if (!Array.isArray(data) || data.length === 0) {
    return 1;
  }
  return normalizeTokenVersion(data[0].nilai_pengaturan);
}

async function bumpAdminTokenVersion(supabase) {
  const current = await getAdminTokenVersion(supabase);
  const next = current + 1;
  const { error } = await supabase
    .from('konfigurasi_ujian')
    .upsert([{
      kunci_pengaturan: 'ADMIN_TOKEN_VERSION',
      nilai_pengaturan: String(next),
      keterangan: 'Versi Token Sesi Super Admin (Sub-Fase 5B)',
      updated_at: new Date().toISOString()
    }], { onConflict: 'kunci_pengaturan' });

  if (error) {
    throw new Error('Gagal memperbarui versi token Super Administrator: ' + error.message);
  }
  return next;
}

async function cleanupExpiredSecurityLogs(supabase, rateLimitRetentionHours = 24) {
  const nowIso = new Date().toISOString();
  const safeHours = Math.min(24 * 30, Math.max(1, Number(rateLimitRetentionHours) || 24));
  const cutoffIso = new Date(Date.now() - safeHours * 60 * 60 * 1000).toISOString();

  let deletedRevocations = 0;
  let deletedRateLimits = 0;

  try {
    const revRes = await supabase
      .from('staff_token_revocations')
      .delete({ count: 'exact' })
      .lt('expires_at', nowIso);

    if (revRes.error) {
      const msg = String(revRes.error.message || '').toLowerCase();
      if (revRes.error.code !== '42P01' && !msg.includes('does not exist')) {
        console.error('[CLEANUP REVOCATIONS ERROR]:', revRes.error.message);
      }
    } else {
      deletedRevocations = Number(revRes.count) || 0;
    }

    const [rlNullRes, rlExpiredRes] = await Promise.all([
      supabase
        .from('login_rate_limits')
        .delete({ count: 'exact' })
        .is('locked_until', null)
        .lt('updated_at', cutoffIso),
      supabase
        .from('login_rate_limits')
        .delete({ count: 'exact' })
        .lt('locked_until', nowIso)
        .lt('updated_at', cutoffIso)
    ]);

    [rlNullRes, rlExpiredRes].forEach(res => {
      if (res.error) {
        const msg = String(res.error.message || '').toLowerCase();
        if (res.error.code !== '42P01' && !msg.includes('does not exist')) {
          console.error('[CLEANUP RATE LIMITS ERROR]:', res.error.message);
        }
      } else {
        deletedRateLimits += Number(res.count) || 0;
      }
    });
  } catch (e) {
    console.error('[CLEANUP SECURITY LOGS ERROR]:', e.message);
  }

  return { deletedRevocations, deletedRateLimits };
}

async function cleanupSecurityLogsAction(supabase, token, retentionHoursInput) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  const parsed = Number(retentionHoursInput);
  const hours = Number.isFinite(parsed) ? Math.min(24 * 30, Math.max(1, Math.round(parsed))) : 24;
  const summary = await cleanupExpiredSecurityLogs(supabase, hours);
  return {
    success: true,
    message: `Pembersihan log selesai: ${summary.deletedRevocations} token kedaluwarsa & ${summary.deletedRateLimits} catatan rate limit lama dihapus.`,
    ...summary
  };
}

async function isStaffTokenRevoked(supabase, token) {
  const tokenHash = hashTokenForRevocation(token);
  const { data, error } = await supabase
    .from('staff_token_revocations')
    .select('token_hash')
    .eq('token_hash', tokenHash)
    .limit(1);

  if (error) {
    const msg = String(error.message || '').toLowerCase();
    if (error.code === '42P01' || msg.includes('does not exist')) {
      console.warn('[REVOCATION CHECK WARN]: Tabel staff_token_revocations belum tersedia.');
      return false;
    }
    throw new Error('Gagal memverifikasi status pencabutan sesi: ' + error.message);
  }
  return Array.isArray(data) && data.length > 0;
}

async function logoutSession(supabase, token) {
  const decoded = decodeAndVerifyStaffToken(token);
  if (!decoded) return { success: true };
  try {
    const tokenHash = hashTokenForRevocation(token);
    const expiresIso = new Date(decoded.exp || Date.now() + 12 * 60 * 60 * 1000).toISOString();
    const { error: revErr } = await supabase.from('staff_token_revocations').upsert([{
      token_hash: tokenHash,
      expires_at: expiresIso,
      revoked_at: new Date().toISOString()
    }], { onConflict: 'token_hash' });
    if (revErr) {
      console.error('[LOGOUT REVOCATION ERROR]:', revErr.message);
    }
  } catch (e) {
    console.error('[LOGOUT REVOCATION ERROR]:', e.message);
  }
  await cleanupExpiredSecurityLogs(supabase);
  return { success: true };
}

function createSessionExpiredError(message) {
  const err = new Error(message);
  err.sessionExpired = true;
  err.code = 'SESSION_EXPIRED';
  return err;
}

async function requireStaffContext(supabase, token) {
  const decoded = decodeAndVerifyStaffToken(token);
  if (!decoded) {
    throw createSessionExpiredError('Sesi pengelola telah berakhir atau tidak valid. Silakan login ulang.');
  }
  if (await isStaffTokenRevoked(supabase, token)) {
    throw createSessionExpiredError('Sesi pengelola telah dikeluarkan. Silakan login kembali.');
  }

  if (decoded.role === 'superadmin') {
    const currentAdminTv = await getAdminTokenVersion(supabase);
    if (decoded.tokenVersion === null || decoded.tokenVersion !== currentAdminTv) {
      throw createSessionExpiredError('Sesi Super Administrator telah berakhir karena kredensial diperbarui. Silakan login kembali.');
    }
    return {
      role: 'superadmin',
      isSuperAdmin: true,
      dosenId: null,
      nidn: 'ADMIN',
      nama: 'Super Administrator',
      assignedExamIds: null
    };
  }

  if (decoded.role === 'dosen' && decoded.dosenId) {
    let hasTvCol = true;
    let dosenRes = await supabase
      .from('master_dosen')
      .select('id, nidn, nama_dosen, assigned_exam_ids, is_active, token_version')
      .eq('id', decoded.dosenId)
      .limit(1);

    if (dosenRes.error && isMissingOptionalColumnError(dosenRes.error, ['token_version'])) {
      hasTvCol = false;
      console.warn('[TOKEN_VERSION WARN]: Kolom master_dosen.token_version belum tersedia. Jalankan migrasi SQL Sub-Fase 5B.');
      dosenRes = await supabase
        .from('master_dosen')
        .select('id, nidn, nama_dosen, assigned_exam_ids, is_active')
        .eq('id', decoded.dosenId)
        .limit(1);
    }

    if (dosenRes.error) {
      throw new Error('Gagal memverifikasi otorisasi dosen: ' + dosenRes.error.message);
    }
    const data = dosenRes.data;
    if (!data || data.length === 0) {
      throw createSessionExpiredError('Akun dosen tidak ditemukan atau telah dihapus. Silakan login kembali.');
    }

    const dosenRow = data[0];
    if (dosenRow.is_active === false) {
      throw createSessionExpiredError('Akun dosen Anda telah dinonaktifkan oleh Super Administrator.');
    }

    if (hasTvCol) {
      const dbTv = normalizeTokenVersion(dosenRow.token_version);
      if (decoded.tokenVersion === null || decoded.tokenVersion !== dbTv) {
        throw createSessionExpiredError('Sesi dosen telah berakhir karena kredensial atau status akun diperbarui. Silakan login kembali.');
      }
    }

    const rawAssigned = parseJsonSafe(dosenRow.assigned_exam_ids, []);
    const assignedExamIds = Array.isArray(rawAssigned)
      ? rawAssigned.map(id => String(id).trim()).filter(Boolean)
      : [];

    return {
      role: 'dosen',
      isSuperAdmin: false,
      dosenId: String(dosenRow.id),
      nidn: String(dosenRow.nidn || decoded.nidn || ''),
      nama: String(dosenRow.nama_dosen || decoded.nama || 'Dosen Pengampu'),
      assignedExamIds
    };
  }

  throw createSessionExpiredError('Peran sesi pengelola tidak valid.');
}

function requireSuperAdmin(staffCtx) {
  if (!staffCtx || !staffCtx.isSuperAdmin) {
    throw new Error('Akses ditolak: Fitur ini hanya tersedia untuk Super Administrator.');
  }
}

function assertExamAccess(staffCtx, idUjian) {
  if (!staffCtx) {
    throw new Error('Konteks otorisasi tidak valid.');
  }
  if (staffCtx.isSuperAdmin) return true;
  const targetId = String(idUjian || '').trim();
  if (!targetId || !staffCtx.assignedExamIds.includes(targetId)) {
    throw new Error('Akses ditolak: Anda tidak memiliki hak akses untuk mengelola mata kuliah ini.');
  }
  return true;
}

function createSessionToken(idSesi) {
  return `${idSesi}.${crypto.randomBytes(20).toString('hex')}`;
}

// =========================================================================
// UTILITAS KEAMANAN PASSWORD, IDENTITAS RELASI & SANITASI KUERI
// =========================================================================
function escapeIlike(str) {
  return String(str || '').replace(/[\\%_]/g, '\\$&');
}

function sanitizePostgrestFilterValue(str) {
  return String(str || '')
    .replace(/[,()"';]/g, '')
    .replace(/[\\%_]/g, '\\$&')
    .trim();
}

function buildStudentIdentityOrFilter(studentObj) {
  if (!studentObj) return '';
  const clauses = [];
  const targetId = sanitizePostgrestFilterValue(studentObj.id);
  const targetNim = sanitizePostgrestFilterValue(studentObj.nim);
  const targetNama = sanitizePostgrestFilterValue(studentObj.nama || studentObj.namaMahasiswa);

  if (targetId) {
    clauses.push(`mahasiswa_id.eq.${targetId}`);
  }
  if (targetNim) {
    clauses.push(`nim.ilike.${targetNim}`);
  }
  if (targetNama) {
    clauses.push(`nama_mahasiswa.ilike.${targetNama}`);
  }

  return clauses.join(',');
}

async function fetchAllRows(queryFactory, pageSize = 1000) {
  const safePageSize = Math.max(100, Math.min(1000, Number(pageSize) || 1000));
  const maxPages = 500;
  const allRows = [];
  let offset = 0;

  for (let page = 0; page < maxPages; page++) {
    const { data, error } = await queryFactory().range(offset, offset + safePageSize - 1);
    if (error) {
      return { data: allRows, error };
    }
    const batch = Array.isArray(data) ? data : [];
    if (batch.length > 0) {
      allRows.push(...batch);
    }
    if (batch.length < safePageSize) {
      break;
    }
    offset += safePageSize;
  }

  return { data: allRows, error: null };
}

const MASTER_SOAL_5C_OPTIONAL_COLS = [
  'aktif',
  'kelompok_soal',
  'kode_cpmk',
  'indikator_cpmk',
  'rubrik_penilaian',
  'panduan_koreksi'
];

const HASIL_UJIAN_BASE_COLS =
  'id, id_ujian, id_sesi, kode_sesi, mahasiswa_id, nim, nama_mahasiswa, kelas, nilai_akhir, total_benar, total_salah, pelanggaran_tab, status_pengumpulan, detail_jawaban, timestamp';

const HASIL_UJIAN_5C_OPTIONAL_COLS = [
  'skor_pg',
  'skor_pg_maks',
  'nilai_pg',
  'skor_esai',
  'skor_esai_maks',
  'nilai_esai',
  'jumlah_soal_pg',
  'jumlah_soal_esai',
  'esai_sudah_dikoreksi',
  'status_koreksi',
  'dikoreksi_oleh',
  'dikoreksi_pada',
  'rekap_cpmk',
  'assigned_question_ids'
];

async function fetchMasterSoalRows(supabase, idUjian, baseColumns, extraOptionalCols = ['aktif', 'kelompok_soal']) {
  let optionalCols = Array.isArray(extraOptionalCols) ? extraOptionalCols.slice() : ['aktif', 'kelompok_soal'];
  const maxAttempts = optionalCols.length + 1;
  let lastRes = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const selectStr = optionalCols.length > 0
      ? `${baseColumns}, ${optionalCols.join(', ')}`
      : baseColumns;
    const res = await fetchAllRows(() =>
      supabase
        .from('master_soal')
        .select(selectStr)
        .eq('id_ujian', idUjian)
        .order('nomor_soal', { ascending: true })
        .order('id_soal', { ascending: true })
    );
    lastRes = res;
    if (!res.error) return res;

    const msg = String(res.error.message || '').toLowerCase();
    const isColError = msg.includes('column') || msg.includes('does not exist');
    if (!isColError || optionalCols.length === 0) return res;

    const matchedMissing = optionalCols.filter(c => msg.includes(c.toLowerCase()));
    optionalCols = matchedMissing.length > 0
      ? optionalCols.filter(c => !matchedMissing.includes(c))
      : optionalCols.slice(0, -1);
  }

  return lastRes || { data: [], error: null };
}

async function fetchHasilRowsByStudentWith5C(supabase, idUjian, studentObj, limit = 5) {
  let optionalCols = HASIL_UJIAN_5C_OPTIONAL_COLS.slice();
  const maxAttempts = optionalCols.length + 1;
  let lastRes = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const selectStr = optionalCols.length > 0
      ? `${HASIL_UJIAN_BASE_COLS}, ${optionalCols.join(', ')}`
      : HASIL_UJIAN_BASE_COLS;
    const res = await fetchRowsByStudentIdentity(
      supabase,
      'hasil_ujian',
      selectStr,
      idUjian,
      studentObj,
      { limit }
    );
    lastRes = res;
    if (!res.error) return res;

    const msg = String(res.error.message || '').toLowerCase();
    const isColError = msg.includes('column') || msg.includes('does not exist');
    if (!isColError || optionalCols.length === 0) return res;

    const matchedMissing = optionalCols.filter(c => msg.includes(c.toLowerCase()));
    optionalCols = matchedMissing.length > 0
      ? optionalCols.filter(c => !matchedMissing.includes(c))
      : optionalCols.slice(0, -1);
  }

  return lastRes || { data: [], error: null };
}

async function fetchAdminHasilRowsWith5C(supabase, activeExamId) {
  const baseCols =
    'id, id_ujian, id_sesi, kode_sesi, mahasiswa_id, nim, nama_mahasiswa, kelas, nilai_akhir, total_benar, total_salah, pelanggaran_tab, log_pelanggaran, status_pengumpulan, detail_jawaban, waktu_per_soal, timestamp';
  let optionalCols = HASIL_UJIAN_5C_OPTIONAL_COLS.slice();
  const maxAttempts = optionalCols.length + 1;
  let lastRes = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const selectStr = optionalCols.length > 0
      ? `${baseCols}, ${optionalCols.join(', ')}`
      : baseCols;
    const res = await fetchAllRows(() =>
      supabase
        .from('hasil_ujian')
        .select(selectStr)
        .eq('id_ujian', activeExamId)
        .order('id', { ascending: true })
    );
    lastRes = res;
    if (!res.error) return res;

    const msg = String(res.error.message || '').toLowerCase();
    const isColError = msg.includes('column') || msg.includes('does not exist');
    if (!isColError || optionalCols.length === 0) return res;

    const matchedMissing = optionalCols.filter(c => msg.includes(c.toLowerCase()));
    optionalCols = matchedMissing.length > 0
      ? optionalCols.filter(c => !matchedMissing.includes(c))
      : optionalCols.slice(0, -1);
  }

  return lastRes || { data: [], error: null };
}

async function fetchRowsByStudentIdentity(supabase, tableName, selectCols, idUjian, studentObj, options = {}) {
  if (!studentObj) return { data: [], error: null };
  const targetId = studentObj.id !== undefined && studentObj.id !== null ? String(studentObj.id).trim() : '';
  const targetNim = String(studentObj.nim || '').trim();
  const targetNama = String(studentObj.nama || studentObj.namaMahasiswa || '').trim();
  const perQueryLimit = Math.max(1, Number(options.limit) || 5);
  const statusFilter = options.status ? String(options.status).trim() : '';
  const orderDescCol = options.orderDescCol ? String(options.orderDescCol).trim() : '';

  const buildBaseQuery = () => {
    let q = supabase.from(tableName).select(selectCols);
    if (idUjian) q = q.eq('id_ujian', idUjian);
    if (statusFilter) q = q.eq('status', statusFilter);
    if (orderDescCol) q = q.order(orderDescCol, { ascending: false });
    return q.limit(perQueryLimit);
  };

  const tasks = [];
  if (targetId) {
    tasks.push(buildBaseQuery().eq('mahasiswa_id', targetId));
  }
  if (targetNim) {
    tasks.push(buildBaseQuery().ilike('nim', escapeIlike(targetNim)));
  }
  if (targetNama) {
    tasks.push(buildBaseQuery().ilike('nama_mahasiswa', escapeIlike(targetNama)));
  }

  if (tasks.length === 0) {
    return { data: [], error: null };
  }

  const results = await Promise.all(tasks);
  const firstErr = results.find(r => r && r.error);
  if (firstErr) {
    return { data: [], error: firstErr.error };
  }

  const seenKeys = new Set();
  const merged = [];
  results.forEach(res => {
    (res && Array.isArray(res.data) ? res.data : []).forEach(row => {
      const dedupeKey = row.id_sesi ? `S:${row.id_sesi}` : (row.id !== undefined && row.id !== null ? `I:${row.id}` : JSON.stringify(row));
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        merged.push(row);
      }
    });
  });

  if (orderDescCol) {
    merged.sort((a, b) => new Date(b[orderDescCol] || 0).getTime() - new Date(a[orderDescCol] || 0).getTime());
  }

  return { data: merged, error: null };
}

function hashPassword(plainPassword) {
  const raw = String(plainPassword || '');
  if (!raw) return '';
  if (raw.startsWith('scrypt$')) return raw;
  const salt = crypto.randomBytes(16).toString('hex');
  const derivedKey = crypto.scryptSync(raw, salt, 64).toString('hex');
  return `scrypt$${salt}$${derivedKey}`;
}

function verifyPassword(plainPassword, storedPassword) {
  const input = String(plainPassword || '');
  const stored = String(storedPassword || '');
  if (!input || !stored) return false;

  // 1. Format modern: scrypt$<salt>$<keyHex>
  if (stored.startsWith('scrypt$')) {
    const parts = stored.split('$');
    if (parts.length !== 3) return false;
    const [, salt, keyHex] = parts;
    if (!salt || !keyHex || keyHex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(keyHex)) return false;
    const inputKeyBuf = crypto.scryptSync(input, salt, 64);
    const storedKeyBuf = Buffer.from(keyHex, 'hex');
    if (inputKeyBuf.length !== storedKeyBuf.length) return false;
    return crypto.timingSafeEqual(inputKeyBuf, storedKeyBuf);
  }

  // 2. Format seed warisan schema.sql: SHA-256 hex 64 karakter
  if (/^[0-9a-f]{64}$/i.test(stored)) {
    const inputHexBuf = Buffer.from(
      crypto.createHash('sha256').update(input, 'utf8').digest('hex'),
      'utf8'
    );
    const storedHexBuf = Buffer.from(stored.toLowerCase(), 'utf8');
    return inputHexBuf.length === storedHexBuf.length && crypto.timingSafeEqual(inputHexBuf, storedHexBuf);
  }

  // 3. Tolak plaintext / format tidak dikenal
  return false;
}

function generateRandomId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

function parseJsonSafe(val, fallback) {
  if (val === null || val === undefined) return fallback;
  if (typeof val === 'object') return val;
  try {
    return JSON.parse(String(val));
  } catch (e) {
    return fallback;
  }
}

function ensurePlainObject(val) {
  return val && typeof val === 'object' && !Array.isArray(val) ? val : {};
}

function normalizeWaktuPerSoalMap(rawVal) {
  const src = ensurePlainObject(parseJsonSafe(rawVal, {}));
  const clean = {};
  Object.entries(src).forEach(([idSoal, secVal]) => {
    const cleanKey = String(idSoal || '').trim();
    if (!cleanKey) return;
    clean[cleanKey] = Math.min(86400, Math.max(0, Math.round(Number(secVal) || 0)));
  });
  return clean;
}

function sanitizeCbtGuideHtmlServer(dirtyHtml) {
  const raw = String(dirtyHtml || '');
  if (!raw.trim()) return '';

  let cleaned = raw
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/<object\b[^>]*>[\s\S]*?<\/object>/gi, '')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, '')
    .replace(/<math\b[^>]*>[\s\S]*?<\/math>/gi, '')
    .replace(/<form\b[^>]*>[\s\S]*?<\/form>/gi, '')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<textarea\b[^>]*>[\s\S]*?<\/textarea>/gi, '')
    .replace(/<title\b[^>]*>[\s\S]*?<\/title>/gi, '')
    .replace(/<(embed|base|meta|link|input|button|select|option)\b[^>]*>/gi, '')
    .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/vbscript\s*:/gi, '')
    .replace(/data\s*:\s*text\/html/gi, '');

  const allowedTags = new Set([
    'h2', 'h3', 'p', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'span', 'br', 'div'
  ]);

  cleaned = cleaned.replace(/<\/?([a-z0-9]+)(\s[^>]*)?>/gi, (fullMatch, tagName, attrsStr = '') => {
    const lowerTag = String(tagName || '').toLowerCase();
    if (!allowedTags.has(lowerTag)) return '';

    if (fullMatch.startsWith('</')) {
      const closeTag = lowerTag === 'b' ? 'strong' : (lowerTag === 'i' ? 'em' : lowerTag);
      return `</${closeTag}>`;
    }

    const openTag = lowerTag === 'b' ? 'strong' : (lowerTag === 'i' ? 'em' : lowerTag);
    if (openTag === 'br') return '<br>';

    const fontSizeMatch = String(attrsStr).match(/font-size\s*:\s*(12px|13px|14px|15px|16px|18px)/i);
    if (fontSizeMatch && (openTag === 'span' || openTag === 'p' || openTag === 'div' || openTag === 'li')) {
      return `<${openTag} style="font-size: ${fontSizeMatch[1].toLowerCase()};">`;
    }

    return `<${openTag}>`;
  });

  return cleaned.trim();
}

async function getGlobalCbtGuideHtml(supabase) {
  try {
    const { data: primaryData, error: primaryErr } = await supabase
      .from('konfigurasi_ujian')
      .select('cbt_guide_html, updated_at')
      .eq('kunci_pengaturan', 'CBT_GUIDE_HTML')
      .limit(1);

    if (!primaryErr && Array.isArray(primaryData) && primaryData.length > 0) {
      const val = primaryData[0].cbt_guide_html;
      if (val !== null && val !== undefined) {
        return sanitizeCbtGuideHtmlServer(val);
      }
    }

    const { data, error } = await supabase
      .from('konfigurasi_ujian')
      .select('cbt_guide_html, updated_at')
      .not('cbt_guide_html', 'is', null)
      .neq('cbt_guide_html', '')
      .order('updated_at', { ascending: false })
      .limit(1);

    if (error || !data || data.length === 0) return '';
    return sanitizeCbtGuideHtmlServer(data[0].cbt_guide_html || '');
  } catch (e) {
    return '';
  }
}

function normalizeTimestampOrNull(val) {
  if (!val) return null;
  const str = String(val).trim();
  if (!str) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(str)
    ? `${str}+07:00`
    : str;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function normalizeKkmValue(val, fallback = 70) {
  if (val === null || val === undefined || String(val).trim() === '') {
    return fallback;
  }
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(100, Math.max(0, num));
}

function scoreQuestionAnswer(question, studentAnsRaw, modePenilaianPgk = 'ALL_OR_NOTHING') {
  const bobot = Number(question.bobot) || 0;
  const jenis = String(question.jenis_soal || '').trim();
  const studentSet = new Set(
    String(studentAnsRaw || '')
      .toUpperCase()
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );
  const keySet = new Set(
    String(question.kunci_jawaban || '')
      .toUpperCase()
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
  );

  const isExactMatch =
    keySet.size > 0 &&
    studentSet.size === keySet.size &&
    Array.from(keySet).every(k => studentSet.has(k));

  if (jenis !== 'Pilihan Ganda Kompleks' || modePenilaianPgk !== 'PARTIAL_CORRECT' || keySet.size === 0) {
    return { isCorrect: isExactMatch, earnedScore: isExactMatch ? bobot : 0 };
  }

  let rightPicked = 0;
  let wrongPicked = 0;
  studentSet.forEach(opt => {
    if (keySet.has(opt)) rightPicked += 1;
    else wrongPicked += 1;
  });

  const rawRatio = (rightPicked - wrongPicked) / keySet.size;
  const clampedRatio = Math.max(0, Math.min(1, rawRatio));
  const earnedScore = Math.round(bobot * clampedRatio * 100) / 100;
  return { isCorrect: isExactMatch, earnedScore };
}

// =========================================================================
// SUB-FASE 5C: HELPER ESAI, RUBRIK, CPMK, & MODEL PENILAIAN CAMPURAN
// =========================================================================
const MAX_ESSAY_LENGTH = 20000;

function normalizeJenisSoal(rawJenis) {
  const token = String(rawJenis || '').trim().toLowerCase();
  if (token === 'esai' || token === 'essay' || token === 'uraian') {
    return 'Esai';
  }
  if (token === 'pilihan ganda kompleks' || token === 'pgk') {
    return 'Pilihan Ganda Kompleks';
  }
  return 'Pilihan Ganda';
}

function normalizeMixedGradingMode(rawMode) {
  const mode = String(rawMode || '').trim().toUpperCase();
  if (mode === 'FIXED_SECTION_RATIO') return 'FIXED_SECTION_RATIO';
  if (mode === 'FIXED_RATIO_HURDLE') return 'FIXED_RATIO_HURDLE';
  return 'PROPORTIONAL_WEIGHT';
}

function normalizeReleasePolicy(rawPolicy) {
  const policy = String(rawPolicy || '').trim().toUpperCase();
  if (policy === 'SHOW_PG_ONLY') return 'SHOW_PG_ONLY';
  if (policy === 'SHOW_PROVISIONAL_SCORE') return 'SHOW_PROVISIONAL_SCORE';
  return 'PENDING_LOCK';
}

function normalizePercentageValue(val, fallback = 0) {
  if (val === null || val === undefined || String(val).trim() === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(100, Math.max(0, num)) * 100) / 100;
}

function sanitizeEssayAnswer(rawVal) {
  if (rawVal === null || rawVal === undefined) return '';
  return String(rawVal).replace(/\r\n/g, '\n').trim().slice(0, MAX_ESSAY_LENGTH);
}

function normalizeKodeCpmk(rawVal) {
  return String(rawVal || '').trim().toUpperCase().slice(0, 50);
}

function normalizeRubrikPenilaian(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '') return [];

  let arr = rawVal;
  if (typeof rawVal === 'string') {
    const trimmed = rawVal.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      const parsed = parseJsonSafe(trimmed, null);
      if (Array.isArray(parsed)) {
        arr = parsed;
      } else if (parsed && typeof parsed === 'object') {
        arr = [parsed];
      } else {
        arr = [];
      }
    } else {
      // Dukung format ringkas Excel: "Ketepatan Analisis:10 | Sistematika:5"
      arr = trimmed
        .split(/\s*[|\n;]+\s*/)
        .map((seg, idx) => {
          const cleanSeg = seg.trim();
          if (!cleanSeg) return null;
          const m = cleanSeg.match(/^(.*?)\s*[:=]\s*(\d+(?:[.,]\d+)?)$/);
          if (m) {
            return {
              id: `K${idx + 1}`,
              kriteria: m[1].trim(),
              deskripsi: '',
              skorMaksimal: Number(m[2].replace(',', '.')) || 0
            };
          }
          return {
            id: `K${idx + 1}`,
            kriteria: cleanSeg,
            deskripsi: '',
            skorMaksimal: 0
          };
        })
        .filter(Boolean);
    }
  }

  if (!Array.isArray(arr)) return [];

  return arr
    .map((item, idx) => {
      if (!item || typeof item !== 'object') return null;
      const kriteria = String(item.kriteria || item.nama || item.aspek || '').trim();
      if (!kriteria) return null;
      const deskripsi = String(item.deskripsi || item.keterangan || '').trim();
      const rawMax = item.skorMaksimal !== undefined ? item.skorMaksimal : (item.skor_maksimal ?? item.maxScore ?? 0);
      const skorMaksimal = Math.max(0, Math.round((Number(rawMax) || 0) * 100) / 100);
      const rawId = String(item.id || `K${idx + 1}`).trim();
      return {
        id: rawId || `K${idx + 1}`,
        kriteria: kriteria.slice(0, 200),
        deskripsi: deskripsi.slice(0, 500),
        skorMaksimal
      };
    })
    .filter(Boolean);
}

function evaluateGraduationStatus(nilaiAkhir, examInfo, nilaiPg, nilaiEsai, hasPg, hasEsai, statusKoreksi) {
  if (statusKoreksi !== 'SELESAI') {
    return {
      statusKelulusan: 'MENUNGGU_KOREKSI',
      alasanKelulusan: 'Menunggu penyelesaian koreksi manual soal esai.'
    };
  }

  const kkmValue = normalizeKkmValue(examInfo && examInfo.kkm, 70);
  const mode = normalizeMixedGradingMode(examInfo && examInfo.modePenilaianCampuran);
  const minPg = normalizePercentageValue(examInfo && examInfo.minNilaiPg, 0);
  const minEsai = normalizePercentageValue(examInfo && examInfo.minNilaiEsai, 0);

  if (nilaiAkhir < kkmValue) {
    return {
      statusKelulusan: 'TIDAK_LULUS',
      alasanKelulusan: `Nilai akhir (${nilaiAkhir}) di bawah KKM (${kkmValue}).`
    };
  }

  if (mode === 'FIXED_RATIO_HURDLE') {
    if (hasPg && minPg > 0 && nilaiPg < minPg) {
      return {
        statusKelulusan: 'TIDAK_LULUS',
        alasanKelulusan: `Nilai bagian PG (${nilaiPg}) di bawah syarat minimal (${minPg}).`
      };
    }
    if (hasEsai && minEsai > 0 && nilaiEsai !== null && nilaiEsai < minEsai) {
      return {
        statusKelulusan: 'TIDAK_LULUS',
        alasanKelulusan: `Nilai bagian Esai (${nilaiEsai}) di bawah syarat minimal (${minEsai}).`
      };
    }
  }

  return {
    statusKelulusan: 'LULUS',
    alasanKelulusan: `Memenuhi KKM (${kkmValue})` + (mode === 'FIXED_RATIO_HURDLE' ? ' dan batas minimal tiap bagian.' : '.')
  };
}

function computeMixedScoresAndCpmk(questions, detailJawaban, examInfo) {
  const safeQuestions = Array.isArray(questions) ? questions : [];
  const detMap = ensurePlainObject(detailJawaban);

  let totalBenarPg = 0;
  let totalSalahPg = 0;
  let skorPg = 0;
  let skorPgMaks = 0;
  let skorEsai = 0;
  let skorEsaiMaks = 0;
  let jumlahSoalPg = 0;
  let jumlahSoalEsai = 0;
  let esaiSudahDikoreksi = 0;
  const cpmkBuckets = {};

  safeQuestions.forEach(q => {
    const idSoal = q.id_soal || q.idSoal;
    const jenis = normalizeJenisSoal(q.jenis_soal || q.jenisSoal);
    const bobot = Number(q.bobot) || 0;
    const kodeCpmk = normalizeKodeCpmk(q.kode_cpmk || q.kodeCpmk || (detMap[idSoal] && detMap[idSoal].kodeCpmk));
    const indikatorCpmk = String(q.indikator_cpmk || q.indikatorCpmk || '').trim();
    const det = ensurePlainObject(detMap[idSoal]);

    if (kodeCpmk) {
      if (!cpmkBuckets[kodeCpmk]) {
        cpmkBuckets[kodeCpmk] = {
          kodeCpmk,
          indikator: indikatorCpmk,
          skorDiperoleh: 0,
          skorMaksimal: 0,
          jumlahSoal: 0,
          jumlahEsaiPending: 0
        };
      } else if (!cpmkBuckets[kodeCpmk].indikator && indikatorCpmk) {
        cpmkBuckets[kodeCpmk].indikator = indikatorCpmk;
      }
      cpmkBuckets[kodeCpmk].jumlahSoal += 1;
      cpmkBuckets[kodeCpmk].skorMaksimal += bobot;
    }

    if (jenis === 'Esai') {
      jumlahSoalEsai += 1;
      skorEsaiMaks += bobot;
      const isGraded = det.dikoreksi === true && det.skor !== null && det.skor !== undefined && String(det.skor).trim() !== '' && !Number.isNaN(Number(det.skor));
      if (isGraded) {
        const clampedScore = Math.max(0, Math.min(bobot > 0 ? bobot : Number(det.skor), Number(det.skor)));
        skorEsai += clampedScore;
        esaiSudahDikoreksi += 1;
        if (kodeCpmk) cpmkBuckets[kodeCpmk].skorDiperoleh += clampedScore;
      } else if (kodeCpmk) {
        cpmkBuckets[kodeCpmk].jumlahEsaiPending += 1;
      }
    } else {
      jumlahSoalPg += 1;
      skorPgMaks += bobot;
      const isCorrect = det.benar === true;
      const earned = Math.max(0, Number(det.skor) || 0);
      if (isCorrect) totalBenarPg += 1;
      else totalSalahPg += 1;
      skorPg += earned;
      if (kodeCpmk) cpmkBuckets[kodeCpmk].skorDiperoleh += earned;
    }
  });

  skorPg = Math.round(skorPg * 100) / 100;
  skorPgMaks = Math.round(skorPgMaks * 100) / 100;
  skorEsai = Math.round(skorEsai * 100) / 100;
  skorEsaiMaks = Math.round(skorEsaiMaks * 100) / 100;

  const hasPg = jumlahSoalPg > 0 && skorPgMaks > 0;
  const hasEsai = jumlahSoalEsai > 0 && skorEsaiMaks > 0;
  const nilaiPg = hasPg ? Math.round((skorPg / skorPgMaks) * 10000) / 100 : 0;

  let statusKoreksi = 'SELESAI';
  if (jumlahSoalEsai > 0) {
    if (esaiSudahDikoreksi === 0) statusKoreksi = 'MENUNGGU_KOREKSI';
    else if (esaiSudahDikoreksi < jumlahSoalEsai) statusKoreksi = 'SEBAGIAN_DIKOREKSI';
  }

  const nilaiEsaiFinal = hasEsai && statusKoreksi === 'SELESAI'
    ? Math.round((skorEsai / skorEsaiMaks) * 10000) / 100
    : null;
  const nilaiEsaiSementara = hasEsai
    ? Math.round((skorEsai / skorEsaiMaks) * 10000) / 100
    : 0;

  const mode = normalizeMixedGradingMode(examInfo && examInfo.modePenilaianCampuran);
  const wPg = normalizePercentageValue(examInfo && examInfo.bobotPgPersen, 60);
  const wEsai = normalizePercentageValue(examInfo && examInfo.bobotEsaiPersen, 40);

  const calcCombined = (esValForRatio) => {
    if (hasPg && !hasEsai) return nilaiPg;
    if (!hasPg && hasEsai) return esValForRatio;
    if (!hasPg && !hasEsai) return 0;

    if (mode === 'FIXED_SECTION_RATIO' || mode === 'FIXED_RATIO_HURDLE') {
      const denom = wPg + wEsai > 0 ? wPg + wEsai : 100;
      return Math.round(((nilaiPg * (wPg / denom)) + (esValForRatio * (wEsai / denom))) * 100) / 100;
    }

    const totalMaks = skorPgMaks + skorEsaiMaks;
    return totalMaks > 0 ? Math.round(((skorPg + skorEsai) / totalMaks) * 10000) / 100 : 0;
  };

  const nilaiSementara = calcCombined(nilaiEsaiSementara);
  const nilaiAkhir = statusKoreksi === 'SELESAI' ? calcCombined(nilaiEsaiFinal !== null ? nilaiEsaiFinal : 0) : nilaiSementara;

  const grad = evaluateGraduationStatus(nilaiAkhir, examInfo, nilaiPg, nilaiEsaiFinal, hasPg, hasEsai, statusKoreksi);

  const rekapCpmk = {};
  Object.keys(cpmkBuckets).sort().forEach(kode => {
    const b = cpmkBuckets[kode];
    const maks = Math.round(b.skorMaksimal * 100) / 100;
    const perolehan = Math.round(b.skorDiperoleh * 100) / 100;
    const isPending = b.jumlahEsaiPending > 0;
    rekapCpmk[kode] = {
      kodeCpmk: b.kodeCpmk,
      indikator: b.indikator,
      skorDiperoleh: perolehan,
      skorMaksimal: maks,
      persentase: isPending ? null : (maks > 0 ? Math.round((perolehan / maks) * 10000) / 100 : 0),
      jumlahSoal: b.jumlahSoal,
      jumlahEsaiPending: b.jumlahEsaiPending,
      status: isPending ? 'MENUNGGU_KOREKSI' : 'FINAL'
    };
  });

  return {
    totalBenarPg,
    totalSalahPg,
    skorPg,
    skorPgMaks,
    nilaiPg,
    skorEsai,
    skorEsaiMaks,
    nilaiEsai: nilaiEsaiFinal,
    jumlahSoalPg,
    jumlahSoalEsai,
    esaiSudahDikoreksi,
    statusKoreksi,
    nilaiSementara,
    nilaiAkhir,
    statusKelulusan: grad.statusKelulusan,
    alasanKelulusan: grad.alasanKelulusan,
    rekapCpmk
  };
}

function buildStudentVisibleResultFields(metrics, examInfo) {
  const kebijakan = normalizeReleasePolicy(examInfo && examInfo.kebijakanRilisNilai);
  const kkmValue = normalizeKkmValue(examInfo && examInfo.kkm, 70);
  const isFinal = metrics.statusKoreksi === 'SELESAI';
  const showReviewSetting = Boolean(examInfo && examInfo.tampilkanPembahasan === 'YA');

  if (isFinal) {
    return {
      nilaiAkhir: metrics.nilaiAkhir,
      kkm: kkmValue,
      statusKelulusan: metrics.statusKelulusan,
      alasanKelulusan: metrics.alasanKelulusan,
      statusKoreksi: 'SELESAI',
      kebijakanRilisNilai: kebijakan,
      isProvisionalScore: false,
      totalBenar: metrics.totalBenarPg,
      totalSalah: metrics.totalSalahPg,
      skorPg: metrics.skorPg,
      skorPgMaks: metrics.skorPgMaks,
      nilaiPg: metrics.jumlahSoalPg > 0 ? metrics.nilaiPg : null,
      skorEsai: metrics.skorEsai,
      skorEsaiMaks: metrics.skorEsaiMaks,
      nilaiEsai: metrics.nilaiEsai,
      jumlahSoalPg: metrics.jumlahSoalPg,
      jumlahSoalEsai: metrics.jumlahSoalEsai,
      esaiSudahDikoreksi: metrics.esaiSudahDikoreksi,
      allowFullReview: showReviewSetting,
      allowPgOnlyReview: showReviewSetting
    };
  }

  if (kebijakan === 'SHOW_PG_ONLY') {
    return {
      nilaiAkhir: null,
      kkm: kkmValue,
      statusKelulusan: 'MENUNGGU_KOREKSI',
      alasanKelulusan: 'Menunggu koreksi manual soal esai oleh dosen.',
      statusKoreksi: metrics.statusKoreksi,
      kebijakanRilisNilai: kebijakan,
      isProvisionalScore: false,
      totalBenar: metrics.totalBenarPg,
      totalSalah: metrics.totalSalahPg,
      skorPg: metrics.skorPg,
      skorPgMaks: metrics.skorPgMaks,
      nilaiPg: metrics.jumlahSoalPg > 0 ? metrics.nilaiPg : null,
      skorEsai: null,
      skorEsaiMaks: metrics.skorEsaiMaks,
      nilaiEsai: null,
      jumlahSoalPg: metrics.jumlahSoalPg,
      jumlahSoalEsai: metrics.jumlahSoalEsai,
      esaiSudahDikoreksi: metrics.esaiSudahDikoreksi,
      allowFullReview: false,
      allowPgOnlyReview: showReviewSetting
    };
  }

  if (kebijakan === 'SHOW_PROVISIONAL_SCORE') {
    return {
      nilaiAkhir: metrics.jumlahSoalPg > 0 || metrics.esaiSudahDikoreksi > 0 ? metrics.nilaiSementara : null,
      kkm: kkmValue,
      statusKelulusan: 'MENUNGGU_KOREKSI',
      alasanKelulusan: 'Nilai sementara belum final karena sebagian/seluruh soal esai belum dikoreksi.',
      statusKoreksi: metrics.statusKoreksi,
      kebijakanRilisNilai: kebijakan,
      isProvisionalScore: true,
      totalBenar: metrics.totalBenarPg,
      totalSalah: metrics.totalSalahPg,
      skorPg: metrics.skorPg,
      skorPgMaks: metrics.skorPgMaks,
      nilaiPg: metrics.jumlahSoalPg > 0 ? metrics.nilaiPg : null,
      skorEsai: null,
      skorEsaiMaks: metrics.skorEsaiMaks,
      nilaiEsai: null,
      jumlahSoalPg: metrics.jumlahSoalPg,
      jumlahSoalEsai: metrics.jumlahSoalEsai,
      esaiSudahDikoreksi: metrics.esaiSudahDikoreksi,
      allowFullReview: false,
      allowPgOnlyReview: showReviewSetting
    };
  }

  // Default: PENDING_LOCK
  return {
    nilaiAkhir: null,
    kkm: kkmValue,
    statusKelulusan: 'MENUNGGU_KOREKSI',
    alasanKelulusan: 'Nilai akhir akan ditampilkan setelah seluruh soal esai selesai dikoreksi.',
    statusKoreksi: metrics.statusKoreksi,
    kebijakanRilisNilai: 'PENDING_LOCK',
    isProvisionalScore: false,
    totalBenar: null,
    totalSalah: null,
    skorPg: null,
    skorPgMaks: metrics.skorPgMaks,
    nilaiPg: null,
    skorEsai: null,
    skorEsaiMaks: metrics.skorEsaiMaks,
    nilaiEsai: null,
    jumlahSoalPg: metrics.jumlahSoalPg,
    jumlahSoalEsai: metrics.jumlahSoalEsai,
    esaiSudahDikoreksi: metrics.esaiSudahDikoreksi,
    allowFullReview: false,
    allowPgOnlyReview: false
  };
}

function validateMixedGradingFields(fields, existingRow = null) {
  const mode = fields.mode_penilaian_campuran !== undefined
    ? fields.mode_penilaian_campuran
    : normalizeMixedGradingMode(existingRow && existingRow.mode_penilaian_campuran);

  if (mode !== 'FIXED_SECTION_RATIO' && mode !== 'FIXED_RATIO_HURDLE') {
    return { valid: true };
  }

  const wPg = fields.bobot_pg_persen !== undefined
    ? Number(fields.bobot_pg_persen)
    : normalizePercentageValue(existingRow && existingRow.bobot_pg_persen, 60);
  const wEsai = fields.bobot_esai_persen !== undefined
    ? Number(fields.bobot_esai_persen)
    : normalizePercentageValue(existingRow && existingRow.bobot_esai_persen, 40);
  const total = Math.round((wPg + wEsai) * 100) / 100;

  if (Math.abs(total - 100) > 0.01) {
    return {
      valid: false,
      message: `Untuk model ${mode}, jumlah Bobot PG (%) dan Bobot Esai (%) wajib tepat 100% (saat ini: ${wPg}% + ${wEsai}% = ${total}%).`
    };
  }
  return { valid: true };
}

function normalizeAnswerKey(str) {
  if (!str) return '';
  return Array.from(
    new Set(
      String(str)
        .toUpperCase()
        .split(',')
        .map(s => s.trim())
        .filter(Boolean)
    )
  )
    .sort()
    .join(',');
}

function formatDateTimeId(isoStr) {
  if (!isoStr) return '-';
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr);
    return d.toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit'
    }) + ' WIB';
  } catch (e) {
    return String(isoStr);
  }
}

function isSameStudentRecord(row, studentObj) {
  if (!row || !studentObj) return false;

  const rowMhsId = row.mahasiswa_id ? String(row.mahasiswa_id).trim() : '';
  const targetId = studentObj.id ? String(studentObj.id).trim() : '';
  if (rowMhsId && targetId) {
    return rowMhsId === targetId;
  }

  const rowNim = row.nim ? String(row.nim).trim().toLowerCase() : '';
  const targetNim = studentObj.nim ? String(studentObj.nim).trim().toLowerCase() : '';
  if (rowNim && targetNim) {
    return rowNim === targetNim;
  }

  const rowNama = String(row.nama_mahasiswa || '').trim().toLowerCase();
  const targetNama = String(studentObj.nama || studentObj.namaMahasiswa || '').trim().toLowerCase();
  return Boolean(rowNama && targetNama && rowNama === targetNama);
}

// =========================================================================
// FITUR #4: WHITELIST & VALIDASI KELAS PESERTA PER MATA KULIAH
// =========================================================================
function normalizeClassToken(val) {
  return String(val || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function parseAllowedClasses(examNamaKelas) {
  const raw = String(examNamaKelas || '').trim();
  if (!raw) {
    return { isOpenToAll: true, allowedClasses: [] };
  }

  const openKeywords = new Set([
    'semua kelas',
    'semua',
    'all',
    'all classes',
    '-',
    '[nama_kelas/fase]',
    'lintas kelas'
  ]);

  const parts = raw
    .split(/[,;|]+/)
    .map(s => s.trim().replace(/\s+/g, ' '))
    .filter(Boolean);

  if (parts.length === 0) {
    return { isOpenToAll: true, allowedClasses: [] };
  }

  const hasOpenKeyword = parts.some(p => openKeywords.has(p.toLowerCase()));
  if (hasOpenKeyword) {
    return { isOpenToAll: true, allowedClasses: [] };
  }

  return {
    isOpenToAll: false,
    allowedClasses: Array.from(new Set(parts))
  };
}

function isStudentClassAllowed(studentKelas, examNamaKelas) {
  const { isOpenToAll, allowedClasses } = parseAllowedClasses(examNamaKelas);
  if (isOpenToAll) return true;

  const studentNorm = normalizeClassToken(studentKelas);
  if (!studentNorm || studentNorm === '-') {
    return false;
  }

  const studentStripped = studentNorm.replace(/^kelas\s+/, '');

  return allowedClasses.some(target => {
    const targetNorm = normalizeClassToken(target);
    if (!targetNorm) return false;
    if (studentNorm === targetNorm) return true;

    const targetStripped = targetNorm.replace(/^kelas\s+/, '');
    return Boolean(studentStripped && targetStripped && studentStripped === targetStripped);
  });
}

function evaluateEffectiveExamStatus(row) {
  const manualStatus = row.status_ujian === 'DITUTUP' ? 'DITUTUP' : 'AKTIF';
  if (manualStatus === 'DITUTUP') {
    return 'DITUTUP';
  }

  const nowMs = Date.now();
  if (row.waktu_buka) {
    const openMs = new Date(row.waktu_buka).getTime();
    if (!Number.isNaN(openMs) && nowMs < openMs) {
      return 'BELUM_DIBUKA';
    }
  }

  if (row.waktu_tutup) {
    const closeMs = new Date(row.waktu_tutup).getTime();
    if (!Number.isNaN(closeMs) && nowMs > closeMs) {
      return 'DITUTUP';
    }
  }

  return 'AKTIF';
}

function mapExamRow(row) {
  const effectiveStatus = evaluateEffectiveExamStatus(row);
  const namaKelas = row.nama_kelas || 'Semua Kelas';
  const classPolicy = parseAllowedClasses(namaKelas);

  return {
    idUjian: row.id_ujian,
    kodeUjian: row.kode_ujian,
    kodeSesi: row.kode_ujian,
    jenisUjian: row.jenis_ujian || 'Ujian Tengah Semester',
    namaMapel: row.nama_mapel || 'Mata Kuliah',
    namaUniversitas: row.nama_universitas || 'Universitas',
    namaKelas,
    isOpenToAllClasses: classPolicy.isOpenToAll,
    allowedClasses: classPolicy.allowedClasses,
    durasiMenit: Number(row.durasi_menit) || 60,
    statusUjian: effectiveStatus,
    statusManual: row.status_ujian || 'AKTIF',
    waktuBuka: row.waktu_buka || '',
    waktuTutup: row.waktu_tutup || '',
    tampilkanPembahasan: row.tampilkan_pembahasan || 'TIDAK',
    acakSoal: Boolean(row.acak_soal),
    acakOpsi: Boolean(row.acak_opsi),
    jumlahSoalTampil: Math.max(0, Number(row.jumlah_soal_tampil) || 0),
    gunakanKelompokSoal: Boolean(row.gunakan_kelompok_soal),
    maxPelanggaranTab: Math.max(0, Number(row.max_pelanggaran_tab) || 0),
    aksiPelanggaranTab: row.aksi_pelanggaran_tab === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN',
    wajibFullscreen: Boolean(row.wajib_fullscreen),
    modePenilaianPgk: row.mode_penilaian_pgk === 'PARTIAL_CORRECT' ? 'PARTIAL_CORRECT' : 'ALL_OR_NOTHING',
    modePenilaianCampuran: normalizeMixedGradingMode(row.mode_penilaian_campuran),
    bobotPgPersen: normalizePercentageValue(row.bobot_pg_persen, 60),
    bobotEsaiPersen: normalizePercentageValue(row.bobot_esai_persen, 40),
    minNilaiPg: normalizePercentageValue(row.min_nilai_pg, 0),
    minNilaiEsai: normalizePercentageValue(row.min_nilai_esai, 0),
    kebijakanRilisNilai: normalizeReleasePolicy(row.kebijakan_rilis_nilai),
    kkm: normalizeKkmValue(row.kkm, 70)
  };
}

// =========================================================================
// MESIN PENGACAKAN SEED DETERMINISTIK & QUESTION POOLING
// =========================================================================
function hashSeedString(str) {
  let h = 2166136261;
  const s = String(str || 'default-seed');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createMulberry32(seedInt) {
  let a = seedInt >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededShuffle(items, seedStr) {
  const arr = items.slice();
  const rng = createMulberry32(hashSeedString(seedStr));
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

function getAssignedQuestionsForSession(soalRows, session, examInfo) {
  const rows = Array.isArray(soalRows) ? soalRows.slice() : [];
  if (rows.length === 0) return [];

  const sessionId = session && session.id_sesi ? String(session.id_sesi) : 'DEFAULT-SESI';
  const rowById = new Map(rows.map(r => [String(r.id_soal), r]));

  // 1. Jika snapshot sudah tersimpan di log_sesi_ujian, SELALU gunakan snapshot tersebut
  //    agar edit/tambah soal di tengah ujian tidak pernah mengubah soal & penilaian peserta.
  const rawSnapshot = parseJsonSafe(session && session.assigned_question_ids, null);
  if (Array.isArray(rawSnapshot) && rawSnapshot.length > 0) {
    const pinned = rawSnapshot
      .map(id => rowById.get(String(id)))
      .filter(Boolean);
    if (pinned.length > 0) return pinned;
  }

  // 2. Bangun daftar kandidat dari soal aktif saja (undefined diperlakukan aktif)
  const activeRows = rows
    .filter(r => r.aktif !== false)
    .sort((a, b) => {
      const numDiff = (Number(a.nomor_soal) || 0) - (Number(b.nomor_soal) || 0);
      if (numDiff !== 0) return numDiff;
      return String(a.id_soal || '').localeCompare(String(b.id_soal || ''));
    });

  const poolLimit = Math.max(0, Number(examInfo && examInfo.jumlahSoalTampil) || 0);
  const shuffleQuestions = Boolean(examInfo && examInfo.acakSoal);
  const useGroups = Boolean(examInfo && examInfo.gunakanKelompokSoal);

  // 3. Mode 1 soal per kelompok_soal (varian setara)
  let candidates = activeRows;
  if (useGroups) {
    const groupMap = new Map();
    const standalone = [];

    activeRows.forEach(r => {
      const grpKey = String(r.kelompok_soal || '').trim().toLowerCase();
      if (!grpKey) {
        standalone.push(r);
        return;
      }
      if (!groupMap.has(grpKey)) groupMap.set(grpKey, []);
      groupMap.get(grpKey).push(r);
    });

    const pickedFromGroups = [];
    Array.from(groupMap.keys()).sort().forEach(grpKey => {
      const members = groupMap.get(grpKey)
        .slice()
        .sort((a, b) => String(a.id_soal || '').localeCompare(String(b.id_soal || '')));
      const chosen = seededShuffle(members, `${sessionId}:GRP:${grpKey}`)[0];
      if (chosen) pickedFromGroups.push(chosen);
    });

    candidates = [...pickedFromGroups, ...standalone].sort((a, b) => {
      const numDiff = (Number(a.nomor_soal) || 0) - (Number(b.nomor_soal) || 0);
      if (numDiff !== 0) return numDiff;
      return String(a.id_soal || '').localeCompare(String(b.id_soal || ''));
    });
  }

  let selected = candidates;
  if (poolLimit > 0 && poolLimit < candidates.length) {
    selected = seededShuffle(candidates, `${sessionId}:POOL`).slice(0, poolLimit);
    if (!shuffleQuestions) {
      selected.sort((a, b) => {
        const numDiff = (Number(a.nomor_soal) || 0) - (Number(b.nomor_soal) || 0);
        if (numDiff !== 0) return numDiff;
        return String(a.id_soal || '').localeCompare(String(b.id_soal || ''));
      });
    }
  } else if (shuffleQuestions) {
    selected = seededShuffle(candidates, `${sessionId}:ORDER`);
  }

  return selected;
}

function buildSessionOptionOrders(selectedRows, session, shouldShuffleOptions) {
  const existing = parseJsonSafe(session && session.option_orders, null);
  const existingObj = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : {};
  const sessionId = session && session.id_sesi ? String(session.id_sesi) : 'DEFAULT-SESI';
  const result = {};

  (Array.isArray(selectedRows) ? selectedRows : []).forEach(row => {
    const id = String(row.id_soal || '');
    if (!id) return;
    const savedOrder = existingObj[id];
    if (Array.isArray(savedOrder) && savedOrder.length > 0) {
      result[id] = savedOrder;
    } else {
      result[id] = buildQuestionOptionOrder(row, sessionId, shouldShuffleOptions);
    }
  });
  return result;
}

function buildQuestionOptionOrder(row, sessionId, shouldShuffleOptions) {
  const allCodes = ['A', 'B', 'C', 'D', 'E'];
  if (!shouldShuffleOptions) return allCodes;

  const filledCodes = allCodes.filter(code => {
    const val = row[`pilihan_${code.toLowerCase()}`];
    return val !== null && val !== undefined && String(val).trim() !== '';
  });
  const emptyCodes = allCodes.filter(code => !filledCodes.includes(code));

  if (filledCodes.length <= 1) return allCodes;
  const shuffledFilled = seededShuffle(filledCodes, `${sessionId}:${row.id_soal}:OPTS`);
  return [...shuffledFilled, ...emptyCodes];
}

function sanitizeNonEmptyAnswers(rawObj) {
  const clean = {};
  if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) return clean;
  Object.keys(rawObj).forEach(k => {
    const cleanKey = String(k || '').trim();
    if (!cleanKey) return;
    const val = rawObj[k];
    if (val !== null && val !== undefined && String(val).trim() !== '') {
      clean[cleanKey] = String(val).slice(0, MAX_ESSAY_LENGTH);
    }
  });
  return clean;
}

function mergeSubmittedAnswers(savedRaw, incomingRaw) {
  const saved = parseJsonSafe(savedRaw, {});
  const merged = sanitizeNonEmptyAnswers(saved);

  if (incomingRaw && typeof incomingRaw === 'object' && !Array.isArray(incomingRaw)) {
    Object.keys(incomingRaw).forEach(k => {
      const cleanKey = String(k || '').trim();
      if (!cleanKey) return;
      const val = incomingRaw[k];
      if (val === null || val === undefined || String(val).trim() === '') {
        delete merged[cleanKey]; // Tombstone: hapus jawaban lama yang dikosongkan peserta
      } else {
        merged[cleanKey] = String(val).slice(0, MAX_ESSAY_LENGTH);
      }
    });
  }

  return merged;
}

function mergeItemTimeMaps(existingRaw, incomingRaw, allowedQuestionIds = null) {
  const existing = parseJsonSafe(existingRaw, {});
  const incoming = parseJsonSafe(incomingRaw, {});
  const allowedSet = allowedQuestionIds
    ? new Set(Array.from(allowedQuestionIds).map(id => String(id || '').trim()))
    : null;
  const merged = {};

  const applyMap = (src) => {
    if (!src || typeof src !== 'object' || Array.isArray(src)) return;
    Object.keys(src).forEach(idSoal => {
      const cleanKey = String(idSoal || '').trim();
      if (!cleanKey) return;
      if (allowedSet && !allowedSet.has(cleanKey)) return;
      const valSec = Math.min(86400, Math.max(0, Math.round(Number(src[idSoal]) || 0)));
      const prevSec = Number(merged[cleanKey]) || 0;
      merged[cleanKey] = Math.max(prevSec, valSec);
    });
  };

  applyMap(existing);
  applyMap(incoming);
  return merged;
}

// =========================================================================
// HANDLER UTAMA SERVERLESS VERCEL (/api/cbt)
// =========================================================================
module.exports = async function handler(req, res) {
  const isOriginAllowed = applyCorsHeaders(req, res);

  if (!isOriginAllowed) {
    return res.status(403).json({
      success: false,
      message: 'Akses ditolak: Origin tidak diizinkan oleh kebijakan keamanan CORS.'
    });
  }

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, message: 'Metode HTTP tidak diizinkan. Gunakan POST.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const action = body.action;
    const args = Array.isArray(body.args) ? body.args : [];

    if (!action) {
      return res.status(400).json({ success: false, message: 'Parameter action wajib disertakan.' });
    }

    const supabase = getSupabaseClient();
    const clientIp = getClientIp(req);
    const userAgent = String((req && req.headers && req.headers['user-agent']) || '').trim();
    let result;

    switch (action) {
      // --- PUBLIK & INISIALISASI ---
      case 'setupDatabase':
        result = await setupDatabase(supabase, args[0]);
        break;
      case 'getActiveExamsPublic':
        result = await getActiveExamsPublic(supabase);
        break;

      // --- SESI & UJIAN MAHASISWA ---
      case 'verifyStudentLogin':
        result = await verifyStudentLogin(supabase, args[0], args[1], args[2], clientIp, args[3], userAgent);
        break;
      case 'startStudentExam':
        result = await startStudentExam(supabase, args[0], args[1], userAgent);
        break;
      case 'getQuestionsForStudent':
        result = await getQuestionsForStudent(supabase, args[0], args[1], userAgent);
        break;
      case 'syncStudentProgress':
        result = await syncStudentProgress(supabase, args[0], args[1], args[2], args[3]);
        break;
      case 'recordTabViolation':
        result = await recordTabViolation(supabase, args[0], args[1]);
        break;
      case 'submitStudentExam':
        result = await submitStudentExam(supabase, args[0], args[1], args[2], args[3]);
        break;

      // --- AUTENTIKASI & DASHBOARD ADMIN / DOSEN (FASE 4) ---
      case 'verifyAdminLogin':
      case 'verifyStaffLogin':
        result = args.length >= 2
          ? await verifyStaffLogin(supabase, args[0], args[1], clientIp)
          : await verifyStaffLogin(supabase, 'ADMIN', args[0], clientIp);
        break;
      case 'logoutSession':
        result = await logoutSession(supabase, args[0]);
        break;
      case 'changeAdminPassword':
      case 'changeStaffPassword':
        result = await changeStaffPassword(supabase, args[0], args[1], args[2]);
        break;
      case 'getAdminDashboardData':
        result = await getAdminDashboardData(supabase, args[0], args[1]);
        break;

      // --- FASE 4: MANAJEMEN AKUN DOSEN (KHUSUS SUPER ADMIN) ---
      case 'getDosenList':
        result = await getDosenList(supabase, args[0]);
        break;
      case 'saveDosenAccount':
        result = await saveDosenAccount(supabase, args[0], args[1]);
        break;
      case 'deleteDosenAccount':
        result = await deleteDosenAccount(supabase, args[0], args[1]);
        break;
      case 'cleanupSecurityLogs':
        result = await cleanupSecurityLogsAction(supabase, args[0], args[1]);
        break;

      // --- FASE 3: LIVE PROCTORING & KONTROL WAKTU EKSTRA ---
      case 'getLiveProctoringSessions':
        result = await getLiveProctoringSessions(supabase, args[0], args[1]);
        break;
      case 'addExtraTimeToSession':
        result = await addExtraTimeToSession(supabase, args[0], args[1], args[2], args[3]);
        break;
      case 'forceFinishStudentSession':
      case 'forceSubmitStudentSession':
        result = await forceSubmitStudentSession(supabase, args[0], args[1]);
        break;
      case 'resetStudentExamSession':
      case 'resetStudentSession':
        result = await resetStudentSession(supabase, args[0], args[1]);
        break;

      // --- MANAJEMEN DAFTAR UJIAN / MATA KULIAH ---
      case 'createNewExam':
        result = await createNewExam(supabase, args[0], args[1]);
        break;
      case 'deleteExam':
        result = await deleteExam(supabase, args[0], args[1]);
        break;
      case 'saveExamConfig':
        result = await saveExamConfig(supabase, args[0], args[1], args[2]);
        break;
      case 'saveCbtGuide':
        result = await saveCbtGuide(supabase, args[0], args[1]);
        break;

      // --- MANAJEMEN BANK SOAL (PER MATA KULIAH) ---
      case 'saveQuestion':
      case 'saveSingleQuestion':
        result = await saveSingleQuestion(supabase, args[0], args[1], args[2]);
        break;
      case 'deleteQuestion':
      case 'deleteSingleQuestion':
        result = await deleteSingleQuestion(supabase, args[0], args[1], args[2]);
        break;
      case 'importQuestionsBatch':
        result = await importQuestionsBatch(supabase, args[0], args[1], args[2]);
        break;
      case 'deleteQuestionsBatch':
        result = await deleteQuestionsBatch(supabase, args[0], args[1], args[2], args[3]);
        break;

      // --- MANAJEMEN AKUN MAHASISWA ---
      case 'saveStudent':
      case 'saveStudentAccount':
        result = await saveStudentAccount(supabase, args[0], args[1]);
        break;
      case 'deleteStudent':
      case 'deleteStudentAccount':
        result = await deleteStudentAccount(supabase, args[0], args[1]);
        break;
      case 'importStudentsBatch':
        result = await importStudentsBatch(supabase, args[0], args[1]);
        break;
      case 'deleteStudentsBatch':
        result = await deleteStudentsBatch(supabase, args[0], args[1], args[2]);
        break;

      // --- MANAJEMEN REKAP HASIL (PER MATA KULIAH) ---
      case 'deleteExamResultsBatch':
        result = await deleteExamResultsBatch(supabase, args[0], args[1], args[2], args[3]);
        break;
      case 'gradeEssaySubmission':
        result = await gradeEssaySubmission(supabase, args[0], args[1]);
        break;

      default:
        return res.status(400).json({ success: false, message: `Aksi tidak dikenali: ${action}` });
    }

    return res.status(200).json(result);
  } catch (err) {
    console.error('[CBT API ERROR]:', err);
    const payload = {
      success: false,
      message: err.message || 'Terjadi kesalahan internal pada server.'
    };
    if (err && err.sessionExpired === true) {
      payload.sessionExpired = true;
      payload.code = err.code || 'SESSION_EXPIRED';
    }
    return res.status(200).json(payload);
  }
};

// =========================================================================
// 1. INISIALISASI & DAFTAR UJIAN PUBLIK
// =========================================================================
async function setupDatabase(supabase, token) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);

  const { data: exams, error: examErr } = await supabase
    .from('daftar_ujian')
    .select('id_ujian, kode_ujian, nama_mapel')
    .limit(5);

  if (examErr) {
    throw new Error(`Gagal memeriksa tabel daftar_ujian: ${examErr.message}.`);
  }

  const { data: cfgRows } = await supabase
    .from('konfigurasi_ujian')
    .select('kunci_pengaturan')
    .in('kunci_pengaturan', ['ADMIN_PASSWORD_HASH', 'ADMIN_PASSWORD_PLAIN'])
    .limit(2);

  let configNote = '';
  if (!cfgRows || cfgRows.length === 0) {
    const envAdminPass = String(process.env.ADMIN_PASSWORD || '').trim();
    if (envAdminPass) {
      await supabase.from('konfigurasi_ujian').upsert([{
        kunci_pengaturan: 'ADMIN_PASSWORD_HASH',
        nilai_pengaturan: hashPassword(envAdminPass),
        keterangan: 'Hash Kredensial Administrator CBT',
        updated_at: new Date().toISOString()
      }], { onConflict: 'kunci_pengaturan' });
    } else {
      configNote = ' Peringatan: ADMIN_PASSWORD belum diset di Environment Variables Vercel.';
    }
  }

  return {
    success: true,
    message: `Database Supabase terhubung! Ditemukan ${exams.length} paket mata kuliah siap digunakan.${configNote}`
  };
}

async function getActiveExamsPublic(supabase) {
  const { data, error } = await supabase
    .from('daftar_ujian')
    .select('id_ujian, kode_ujian, jenis_ujian, nama_mapel, nama_universitas, nama_kelas, durasi_menit, status_ujian, waktu_buka, waktu_tutup')
    .order('created_at', { ascending: true });

  if (error) {
    return { success: false, message: error.message, exams: [] };
  }

  const exams = (data || []).map(row => {
    const namaKelas = row.nama_kelas || 'Semua Kelas';
    const classPolicy = parseAllowedClasses(namaKelas);
    return {
      idUjian: row.id_ujian,
      kodeUjian: row.kode_ujian,
      jenisUjian: row.jenis_ujian,
      namaMapel: row.nama_mapel,
      namaUniversitas: row.nama_universitas,
      namaKelas,
      isOpenToAllClasses: classPolicy.isOpenToAll,
      allowedClasses: classPolicy.allowedClasses,
      durasiMenit: Number(row.durasi_menit) || 60,
      statusUjian: evaluateEffectiveExamStatus(row),
      waktuBuka: row.waktu_buka || '',
      waktuTutup: row.waktu_tutup || ''
    };
  });

  const cbtGuideHtml = await getGlobalCbtGuideHtml(supabase);
  return { success: true, exams, cbtGuideHtml };
}

// =========================================================================
// 2. LOGIN & ALUR UJIAN MAHASISWA (WHITELIST KELAS + SINGLE-DEVICE + STATUS LOCK)
// =========================================================================
async function getExpectedQuestionCount(supabase, examInfo) {
  if (!examInfo || !examInfo.idUjian) return 0;
  const { data: soalRows, error } = await fetchMasterSoalRows(
    supabase,
    examInfo.idUjian,
    'id_soal, nomor_soal'
  );
  if (error || !Array.isArray(soalRows)) return null;

  const activeRows = soalRows.filter(r => r.aktif !== false);
  let candidateCount = activeRows.length;

  if (examInfo.gunakanKelompokSoal) {
    const groupSet = new Set();
    let standaloneCount = 0;
    activeRows.forEach(r => {
      const grpKey = String(r.kelompok_soal || '').trim().toLowerCase();
      if (grpKey) groupSet.add(grpKey);
      else standaloneCount += 1;
    });
    candidateCount = groupSet.size + standaloneCount;
  }

  const poolLimit = Math.max(0, Number(examInfo.jumlahSoalTampil) || 0);
  return poolLimit > 0 ? Math.min(poolLimit, candidateCount) : candidateCount;
}

function applyExamSessionFlags(examInfo, pelanggaranTab) {
  examInfo.pelanggaranTab = Number(pelanggaranTab) || 0;
  examInfo.maxPelanggaranTab = Number(examInfo.maxPelanggaranTab) || 0;
  examInfo.aksiPelanggaranTab = examInfo.aksiPelanggaranTab === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN';
  examInfo.wajibFullscreen = Boolean(examInfo.wajibFullscreen);
  examInfo.modePenilaianPgk = examInfo.modePenilaianPgk === 'PARTIAL_CORRECT' ? 'PARTIAL_CORRECT' : 'ALL_OR_NOTHING';
}

async function findActiveStudentSession(supabase, idUjian, student) {
  const [runningRes, waitingRes] = await Promise.all([
    fetchRowsByStudentIdentity(
      supabase,
      'log_sesi_ujian',
      '*',
      idUjian,
      student,
      { status: 'BERLANGSUNG', orderDescCol: 'waktu_mulai', limit: 5 }
    ),
    fetchRowsByStudentIdentity(
      supabase,
      'log_sesi_ujian',
      '*',
      idUjian,
      student,
      { status: 'MENUNGGU_MULAI', orderDescCol: 'waktu_mulai', limit: 5 }
    )
  ]);

  const err = runningRes.error || waitingRes.error;
  if (err) {
    return { session: null, error: err };
  }

  const runningSess = (runningRes.data || []).find(s => isSameStudentRecord(s, student));
  const waitingSess = (waitingRes.data || []).find(s => isSameStudentRecord(s, student));
  return { session: runningSess || waitingSess || null, error: null };
}

async function handleExistingActiveSession(supabase, sess, student, examInfo) {
  const rotatedToken = createSessionToken(sess.id_sesi);
  const nowIso = new Date().toISOString();

  const { data: rotRows, error: rotErr } = await supabase
    .from('log_sesi_ujian')
    .update({
      token: rotatedToken,
      active_token: rotatedToken,
      last_ping_at: nowIso
    })
    .eq('id_sesi', sess.id_sesi)
    .in('status', ['MENUNGGU_MULAI', 'BERLANGSUNG'])
    .select('*')
    .limit(1);

  if (rotErr) {
    return { success: false, message: 'Gagal memperbarui token sesi: ' + rotErr.message };
  }

  if (!Array.isArray(rotRows) || rotRows.length === 0) {
    const { data: checkRows } = await supabase
      .from('log_sesi_ujian')
      .select('*')
      .eq('id_sesi', sess.id_sesi)
      .limit(1);
    if (checkRows && checkRows[0] && checkRows[0].status === 'SELESAI') {
      const autoRes = await finalizeSessionSubmission(supabase, checkRows[0], examInfo, {}, true);
      return {
        success: true,
        alreadySubmitted: true,
        idSesi: checkRows[0].id_sesi,
        student,
        examInfo,
        resultSummary: autoRes
      };
    }
    return {
      success: false,
      message: 'Sesi ujian Anda telah direset atau berakhir. Silakan login kembali.'
    };
  }

  const activeSess = rotRows[0];

  if (activeSess.status === 'BERLANGSUNG') {
    const startMs = new Date(activeSess.waktu_mulai).getTime();
    const durationMs = (Number(activeSess.durasi_menit) || examInfo.durasiMenit) * 60 * 1000;
    const sisaDetik = Math.floor((startMs + durationMs - Date.now()) / 1000);

    if (sisaDetik <= 0) {
      const autoRes = await finalizeSessionSubmission(supabase, activeSess, examInfo, {}, true);
      return {
        success: true,
        alreadySubmitted: true,
        idSesi: activeSess.id_sesi,
        student,
        examInfo,
        resultSummary: autoRes
      };
    }

    applyExamSessionFlags(examInfo, activeSess.pelanggaran_tab);
    return {
      success: true,
      alreadySubmitted: false,
      needsStartConfirmation: false,
      sessionStatus: 'BERLANGSUNG',
      message: `Melanjutkan sesi ujian ${examInfo.namaMapel} (${examInfo.kodeUjian})...`,
      token: rotatedToken,
      idSesi: activeSess.id_sesi,
      student,
      examInfo
    };
  }

  const jumlahSoal = await getExpectedQuestionCount(supabase, examInfo);
  examInfo.jumlahSoal = jumlahSoal !== null ? jumlahSoal : 0;
  applyExamSessionFlags(examInfo, activeSess.pelanggaran_tab);
  return {
    success: true,
    alreadySubmitted: false,
    needsStartConfirmation: true,
    sessionStatus: 'MENUNGGU_MULAI',
    totalQuestions: examInfo.jumlahSoal,
    message: `Silakan periksa detail ujian ${examInfo.namaMapel} (${examInfo.kodeUjian}) sebelum memulai.`,
    token: rotatedToken,
    idSesi: activeSess.id_sesi,
    student,
    examInfo
  };
}

const NON_FULLSCREEN_BLOCK_MESSAGE =
  'Ujian ini mewajibkan mode layar penuh (Fullscreen). Perangkat atau browser ini tidak mendukung layar penuh (misalnya Safari atau browser di iPhone). Silakan gunakan Google Chrome, Microsoft Edge, atau Firefox di laptop/PC maupun HP Android.';

function isClientFullscreenBlocked(examInfo, clientMeta, userAgent = '') {
  if (!examInfo || !examInfo.wajibFullscreen) return false;
  const hasExplicitFlag =
    clientMeta &&
    typeof clientMeta === 'object' &&
    typeof clientMeta.fullscreenSupported === 'boolean';

  if (hasExplicitFlag) {
    return clientMeta.fullscreenSupported === false;
  }

  // Fallback defensif bila request berasal dari klien/cache lama tanpa clientMeta
  return /\b(iPhone|iPod)\b/i.test(String(userAgent || ''));
}

async function verifyStudentLogin(supabase, identifierInput, passwordInput, kodeUjianInput, clientIp = 'unknown', clientMeta = null, userAgent = '') {
  const identifierClean = String(identifierInput || '').trim();
  const passClean = String(passwordInput || '');
  const kodeClean = String(kodeUjianInput || '').trim().toUpperCase();

  if (!identifierClean || !passClean) {
    return { success: false, message: 'Nama lengkap / NIM dan password wajib diisi.' };
  }

  const rateKey = `student:${identifierClean.toLowerCase()}`;
  const ipRateKey = clientIp && clientIp !== 'unknown' ? `ip:${clientIp}` : '';
  const [rateCheck, ipCheck] = await Promise.all([
    checkLoginRateLimit(supabase, rateKey),
    ipRateKey ? checkLoginRateLimit(supabase, ipRateKey) : Promise.resolve({ allowed: true })
  ]);
  if (!rateCheck.allowed) return { success: false, message: rateCheck.message };
  if (!ipCheck.allowed) return { success: false, message: ipCheck.message };

  // 1. Cari paket mata kuliah berdasarkan kode_ujian
  let examRow = null;
  if (kodeClean) {
    const escapedKode = escapeIlike(kodeClean);
    const { data: foundByCode } = await supabase
      .from('daftar_ujian')
      .select('*')
      .ilike('kode_ujian', escapedKode)
      .limit(1);
    if (foundByCode && foundByCode.length > 0) {
      examRow = foundByCode[0];
    } else {
      const { data: foundById } = await supabase
        .from('daftar_ujian')
        .select('*')
        .ilike('id_ujian', escapedKode)
        .limit(1);
      if (foundById && foundById.length > 0) {
        examRow = foundById[0];
      }
    }
    if (!examRow) {
      return {
        success: false,
        message: `Kode Ujian "${kodeClean}" tidak ditemukan. Periksa kembali kode mata kuliah dari pengawas.`
      };
    }
  } else {
    const { data: defaultExams } = await supabase
      .from('daftar_ujian')
      .select('*')
      .order('created_at', { ascending: true })
      .limit(1);
    if (!defaultExams || defaultExams.length === 0) {
      return { success: false, message: 'Belum ada jadwal ujian yang tersedia di database.' };
    }
    examRow = defaultExams[0];
  }

  const examInfo = mapExamRow(examRow);

  // 2. Verifikasi akun mahasiswa (Mendukung NIM atau Nama Lengkap tanpa .or() DSL)
  const escapedId = escapeIlike(identifierClean);
  const [byNimRes, byNamaRes] = await Promise.all([
    supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, kelas, nim, password')
      .ilike('nim', escapedId)
      .limit(10),
    supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, kelas, nim, password')
      .ilike('nama_mahasiswa', escapedId)
      .limit(10)
  ]);

  const mhsErr = byNimRes.error || byNamaRes.error;
  if (mhsErr) {
    return { success: false, message: 'Gagal memeriksa data peserta: ' + mhsErr.message };
  }

  const mhsRows = [...(byNimRes.data || []), ...(byNamaRes.data || [])];
  const needle = identifierClean.toLowerCase();
  const studentRow = mhsRows.find(r => {
    const rNim = String(r.nim || '').trim().toLowerCase();
    const rNama = String(r.nama_mahasiswa || '').trim().toLowerCase();
    return (rNim && rNim === needle) || (rNama && rNama === needle);
  });

if (!studentRow || !verifyPassword(passClean, studentRow.password)) {
  const [failInfo] = await Promise.all([
    recordFailedLoginAttempt(supabase, rateKey, MAX_LOGIN_ATTEMPTS),
    ipRateKey ? recordFailedLoginAttempt(supabase, ipRateKey, MAX_IP_LOGIN_ATTEMPTS) : Promise.resolve(null)
  ]);
    const suffix = failInfo.locked
      ? ' Akun dikunci selama 5 menit karena 5 kali percobaan gagal.'
      : ` (Sisa percobaan: ${failInfo.remaining} kali)`;
    return {
      success: false,
      message: `Identitas peserta (Nama/NIM) atau password tidak sesuai.${suffix}`
    };
  }

  await clearLoginRateLimit(supabase, rateKey);

  // Migrasi otomatis password warisan non-scrypt ke scrypt
  if (!String(studentRow.password || '').startsWith('scrypt$')) {
    const hashed = hashPassword(passClean);
    const updateQuery = supabase.from('master_mahasiswa').update({ password: hashed });
    if (studentRow.id !== undefined && studentRow.id !== null) {
      await updateQuery.eq('id', studentRow.id);
    } else {
      await updateQuery.eq('nama_mahasiswa', studentRow.nama_mahasiswa);
    }
  }

  const student = {
    id: studentRow.id !== undefined && studentRow.id !== null ? String(studentRow.id) : '',
    nim: String(studentRow.nim || '').trim(),
    nama: String(studentRow.nama_mahasiswa || '').trim(),
    namaMahasiswa: String(studentRow.nama_mahasiswa || '').trim(),
    kelas: studentRow.kelas || '-'
  };

   // 3. Cek apakah mahasiswa sudah mengumpulkan ujian untuk MATA KULIAH INI
  const { data: examResults, error: examResultsErr } = await fetchHasilRowsByStudentWith5C(
    supabase,
    examInfo.idUjian,
    student,
    5
  );
  if (examResultsErr) {
    return { success: false, message: 'Gagal memeriksa riwayat pengumpulan ujian: ' + examResultsErr.message };
  }
  const matchedResult = (examResults || []).find(r => isSameStudentRecord(r, student));

  if (matchedResult) {
    const summary = await buildResultSummaryFromRow(supabase, matchedResult, examInfo);
    return {
      success: true,
      alreadySubmitted: true,
      idSesi: matchedResult.id_sesi || '',
      student,
      examInfo,
      resultSummary: summary
    };
  }

  // 4. Validasi Whitelist Kelas Peserta terhadap Target Kelas Mata Kuliah
  if (!isStudentClassAllowed(student.kelas, examInfo.namaKelas)) {
    return {
      success: false,
      message: `Akses ditolak: Ujian "${examInfo.namaMapel}" (${examInfo.kodeUjian}) dikhususkan untuk kelas "${examInfo.namaKelas}". Kelas terdaftar Anda adalah "${student.kelas}".`
    };
  }

  // 5. Cek penjadwalan otomatis & status akses ujian
  if (examInfo.statusUjian === 'BELUM_DIBUKA') {
    return {
      success: false,
      message: `Ujian "${examInfo.namaMapel}" (${examInfo.kodeUjian}) belum dibuka. Jadwal mulai: ${formatDateTimeId(examInfo.waktuBuka)}.`
    };
  }

  if (examInfo.statusUjian !== 'AKTIF') {
    // Jika statusManual masih AKTIF dan hanya melewati waktu_tutup, izinkan peserta dengan
    // sesi BERLANGSUNG (mis. mendapat waktu ekstra dari pengawas) untuk melanjutkan ujian.
    if (examInfo.statusManual === 'AKTIF') {
      const { session: existingSess } = await findActiveStudentSession(supabase, examInfo.idUjian, student);
      if (existingSess && existingSess.status === 'BERLANGSUNG') {
        if (isClientFullscreenBlocked(examInfo, clientMeta, userAgent)) {
          return {
            success: false,
            fullscreenBlocked: true,
            message: NON_FULLSCREEN_BLOCK_MESSAGE
          };
        }
        return await handleExistingActiveSession(supabase, existingSess, student, examInfo);
      }
    }
    const tutupNote = examInfo.waktuTutup && Date.now() > new Date(examInfo.waktuTutup).getTime()
      ? ` pada ${formatDateTimeId(examInfo.waktuTutup)}`
      : '';
    return {
      success: false,
      message: `Akses ujian untuk mata kuliah "${examInfo.namaMapel}" (${examInfo.kodeUjian}) telah DITUTUP${tutupNote}.`
    };
  }

  // 5b. Kebijakan blokir perangkat non-fullscreen (tidak menendang sesi aktif & tidak membuat MENUNGGU_MULAI)
  if (isClientFullscreenBlocked(examInfo, clientMeta, userAgent)) {
    return {
      success: false,
      fullscreenBlocked: true,
      message: NON_FULLSCREEN_BLOCK_MESSAGE
    };
  }

  // 6. Cek apakah sudah ada sesi BERLANGSUNG atau MENUNGGU_MULAI -> Single-Device Lock
  const { session: sess, error: activeSessErr } = await findActiveStudentSession(supabase, examInfo.idUjian, student);
  if (activeSessErr) {
    return { success: false, message: 'Gagal memeriksa sesi aktif: ' + activeSessErr.message };
  }

  if (sess) {
    return await handleExistingActiveSession(supabase, sess, student, examInfo);
  }

  // 7. Buat sesi ujian baru berstatus MENUNGGU_MULAI (timer baru aktif saat klik "Mulai Sekarang")
  const newIdSesi = generateRandomId('SESI');
  const newToken = createSessionToken(newIdSesi);
  const nowIso = new Date().toISOString();

  const { error: insErr } = await supabase.from('log_sesi_ujian').insert([{
    id_sesi: newIdSesi,
    id_ujian: examInfo.idUjian,
    mahasiswa_id: student.id || null,
    nim: student.nim || null,
    nama_mahasiswa: student.nama,
    kelas: student.kelas,
    token: newToken,
    active_token: newToken,
    waktu_mulai: nowIso, // Diperbarui ulang saat startStudentExam dipanggil
    last_ping_at: nowIso,
    durasi_menit: examInfo.durasiMenit,
    status: 'MENUNGGU_MULAI',
    jawaban_sementara: {},
    ragu_ragu: [],
    waktu_per_soal: {},
    pelanggaran_tab: 0,
    log_pelanggaran: []
  }]);

  if (insErr) {
    // Tangani race condition login paralel (unique index violation 23505)
    if (String(insErr.code || '') === '23505') {
      const { session: winningSess } = await findActiveStudentSession(supabase, examInfo.idUjian, student);
      if (winningSess) {
        return await handleExistingActiveSession(supabase, winningSess, student, examInfo);
      }
      return {
        success: false,
        message: 'Terdeteksi permintaan login paralel. Silakan coba masuk kembali.'
      };
    }
    return { success: false, message: 'Gagal membuat sesi ujian: ' + insErr.message };
  }

  const jumlahSoal = await getExpectedQuestionCount(supabase, examInfo);
  examInfo.jumlahSoal = jumlahSoal !== null ? jumlahSoal : 0;
  applyExamSessionFlags(examInfo, 0);
  return {
    success: true,
    alreadySubmitted: false,
    needsStartConfirmation: true,
    sessionStatus: 'MENUNGGU_MULAI',
    totalQuestions: examInfo.jumlahSoal,
    message: `Silakan periksa detail ujian ${examInfo.namaMapel} (${examInfo.kodeUjian}) sebelum memulai.`,
    token: newToken,
    idSesi: newIdSesi,
    student,
    examInfo
  };
}

async function getSessionAndExamByToken(supabase, token) {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken || cleanToken.length > 200 || !/^[a-zA-Z0-9._-]+$/.test(cleanToken)) {
    return {
      sessionReset: true,
      message: 'Token sesi tidak valid. Silakan login kembali.'
    };
  }

  let sessions = null;
  let error = null;

  if (cleanToken.includes('.')) {
    const parts = cleanToken.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return {
        sessionReset: true,
        message: 'Format token sesi tidak valid. Silakan login kembali.'
      };
    }
    const idSesiPart = parts[0];
    const resById = await supabase
      .from('log_sesi_ujian')
      .select('*')
      .eq('id_sesi', idSesiPart)
      .limit(1);
    sessions = resById.data;
    error = resById.error;
  } else {
    const resActive = await supabase
      .from('log_sesi_ujian')
      .select('*')
      .eq('active_token', cleanToken)
      .limit(1);
    if (resActive.error) {
      error = resActive.error;
    } else if (resActive.data && resActive.data.length > 0) {
      sessions = resActive.data;
    } else {
      const resLegacy = await supabase
        .from('log_sesi_ujian')
        .select('*')
        .eq('token', cleanToken)
        .limit(1);
      sessions = resLegacy.data;
      error = resLegacy.error;
    }
  }

  if (error) {
    throw new Error('Gagal memeriksa status sesi: ' + error.message);
  }

  if (!sessions || sessions.length === 0) {
    return {
      sessionReset: true,
      message: 'Sesi ujian Anda telah direset oleh pengawas. Silakan login kembali untuk memulai sesi baru.'
    };
  }

  const session = sessions[0];
  const currentActiveToken = session.active_token || session.token;
  const sessionKicked = Boolean(
    (session.status === 'BERLANGSUNG' || session.status === 'MENUNGGU_MULAI') &&
    (!currentActiveToken || currentActiveToken !== cleanToken)
  );


  const { data: exams } = await supabase
    .from('daftar_ujian')
    .select('*')
    .eq('id_ujian', session.id_ujian || 'UJIAN-01')
    .limit(1);

  const examInfo = exams && exams.length > 0
    ? mapExamRow(exams[0])
    : {
        idUjian: session.id_ujian || 'UJIAN-01',
        kodeUjian: 'MK-01',
        jenisUjian: 'Ujian',
        namaMapel: 'Mata Kuliah',
        namaUniversitas: 'Universitas',
        namaKelas: 'Semua Kelas',
        isOpenToAllClasses: true,
        allowedClasses: [],
        durasiMenit: Number(session.durasi_menit) || 60,
        statusUjian: 'AKTIF',
        statusManual: 'AKTIF',
        tampilkanPembahasan: 'TIDAK',
        acakSoal: false,
        acakOpsi: false,
        jumlahSoalTampil: 0,
        gunakanKelompokSoal: false,
        modePenilaianCampuran: 'PROPORTIONAL_WEIGHT',
        bobotPgPersen: 60,
        bobotEsaiPersen: 40,
        minNilaiPg: 0,
        minNilaiEsai: 0,
        kebijakanRilisNilai: 'PENDING_LOCK',
        kkm: 70
      };

  return { session, examInfo, sessionKicked, sessionReset: false };
}

async function startStudentExam(supabase, token, clientMeta = null, userAgent = '') {
  const { session, examInfo, sessionKicked, sessionReset, message } = await getSessionAndExamByToken(supabase, token);

  if (sessionReset) {
    return { success: false, sessionReset: true, message };
  }

  if (sessionKicked) {
    return {
      success: false,
      sessionKicked: true,
      message: 'Sesi Anda dihentikan karena akun ini login di perangkat lain.'
    };
  }

  if (session.status === 'SELESAI') {
    const summary = await finalizeSessionSubmission(supabase, session, examInfo, {}, true);
    return {
      success: true,
      alreadySubmitted: true,
      timeExpired: true,
      resultSummary: summary
    };
  }

  // Idempoten: bila sudah BERLANGSUNG (mis. double-click), jangan reset waktu_mulai
  if (session.status === 'BERLANGSUNG') {
    if (examInfo.statusManual === 'DITUTUP') {
      const summary = await finalizeSessionSubmission(
        supabase,
        session,
        examInfo,
        {},
        true,
        'Otomatis (Ujian Ditutup Pengawas)'
      );
      return {
        success: true,
        timeExpired: true,
        examClosed: true,
        message: 'Ujian telah ditutup oleh pengawas.',
        resultSummary: summary
      };
    }

    const startMs = new Date(session.waktu_mulai).getTime();
    const durationMs = (Number(session.durasi_menit) || examInfo.durasiMenit) * 60 * 1000;
    const sisaDetik = Math.floor((startMs + durationMs - Date.now()) / 1000);
    if (sisaDetik <= 0) {
      const summary = await finalizeSessionSubmission(supabase, session, examInfo, {}, true);
      return {
        success: true,
        timeExpired: true,
        resultSummary: summary
      };
    }

    if (isClientFullscreenBlocked(examInfo, clientMeta, userAgent)) {
      return {
        success: false,
        fullscreenBlocked: true,
        message: NON_FULLSCREEN_BLOCK_MESSAGE
      };
    }

    applyExamSessionFlags(examInfo, session.pelanggaran_tab);
    return {
      success: true,
      sessionStatus: 'BERLANGSUNG',
      idSesi: session.id_sesi,
      waktuMulai: session.waktu_mulai,
      durasiMenit: Number(session.durasi_menit) || examInfo.durasiMenit,
      sisaDetik,
      examInfo
    };
  }

  // Validasi ulang jadwal & status tepat saat "Mulai Sekarang" ditekan
  if (examInfo.statusUjian === 'BELUM_DIBUKA') {
    return {
      success: false,
      waitingStart: true,
      message: `Ujian "${examInfo.namaMapel}" (${examInfo.kodeUjian}) belum dibuka. Jadwal mulai: ${formatDateTimeId(examInfo.waktuBuka)}.`
    };
  }

  if (examInfo.statusUjian !== 'AKTIF') {
    const tutupNote = examInfo.waktuTutup && Date.now() > new Date(examInfo.waktuTutup).getTime()
      ? ` pada ${formatDateTimeId(examInfo.waktuTutup)}`
      : '';
    return {
      success: false,
      waitingStart: true,
      examClosed: true,
      message: `Akses ujian "${examInfo.namaMapel}" (${examInfo.kodeUjian}) telah DITUTUP${tutupNote}.`
    };
  }

  const jumlahSoal = await getExpectedQuestionCount(supabase, examInfo);
  if (jumlahSoal === 0) {
    return {
      success: false,
      waitingStart: true,
      message: `Belum ada soal aktif pada mata kuliah "${examInfo.namaMapel}". Silakan hubungi pengawas ujian.`
    };
  }

  if (isClientFullscreenBlocked(examInfo, clientMeta, userAgent)) {
    return {
      success: false,
      fullscreenBlocked: true,
      waitingStart: true,
      message: NON_FULLSCREEN_BLOCK_MESSAGE
    };
  }

  const nowIso = new Date().toISOString();
  const { data: startedRows, error: startErr } = await supabase
    .from('log_sesi_ujian')
    .update({
      status: 'BERLANGSUNG',
      waktu_mulai: nowIso,
      last_ping_at: nowIso,
      durasi_menit: examInfo.durasiMenit
    })
    .eq('id_sesi', session.id_sesi)
    .eq('status', 'MENUNGGU_MULAI')
    .eq('active_token', token)
    .select('*')
    .limit(1);

  if (startErr) {
    return { success: false, message: 'Gagal memulai sesi ujian: ' + startErr.message };
  }

  if (!Array.isArray(startedRows) || startedRows.length === 0) {
    const latest = await getSessionAndExamByToken(supabase, token);
    if (latest.sessionReset) {
      return { success: false, sessionReset: true, message: latest.message };
    }
    if (latest.sessionKicked) {
      return {
        success: false,
        sessionKicked: true,
        message: 'Sesi Anda dihentikan karena akun ini login di perangkat lain.'
      };
    }
    if (latest.session && latest.session.status === 'BERLANGSUNG') {
      const s = latest.session;
      const startMs = new Date(s.waktu_mulai).getTime();
      const durationMs = (Number(s.durasi_menit) || examInfo.durasiMenit) * 60 * 1000;
      const sisaDetik = Math.max(0, Math.floor((startMs + durationMs - Date.now()) / 1000));
      applyExamSessionFlags(examInfo, s.pelanggaran_tab);
      return {
        success: true,
        sessionStatus: 'BERLANGSUNG',
        idSesi: s.id_sesi,
        waktuMulai: s.waktu_mulai,
        durasiMenit: Number(s.durasi_menit) || examInfo.durasiMenit,
        sisaDetik,
        examInfo
      };
    }
    return { success: false, message: 'Status sesi berubah saat mencoba memulai ujian. Silakan login kembali.' };
  }

  const activeRow = startedRows[0];
  const durasiMenit = Number(activeRow.durasi_menit) || examInfo.durasiMenit;
  const startMs = new Date(activeRow.waktu_mulai).getTime();
  const sisaDetik = Math.max(1, Math.floor((startMs + durasiMenit * 60 * 1000 - Date.now()) / 1000));

  examInfo.jumlahSoal = jumlahSoal !== null ? jumlahSoal : 0;
  applyExamSessionFlags(examInfo, activeRow.pelanggaran_tab);
  return {
    success: true,
    sessionStatus: 'BERLANGSUNG',
    idSesi: activeRow.id_sesi,
    waktuMulai: activeRow.waktu_mulai,
    durasiMenit,
    sisaDetik,
    examInfo
  };
}

async function getQuestionsForStudent(supabase, token, clientMeta = null, userAgent = '') {
  const { session, examInfo, sessionKicked, sessionReset, message } = await getSessionAndExamByToken(supabase, token);

  if (sessionReset) {
    return { success: false, sessionReset: true, message };
  }

  if (sessionKicked) {
    return {
      success: false,
      sessionKicked: true,
      message: 'Sesi Anda dihentikan karena akun ini login di perangkat lain.'
    };
  }

  if (session.status === 'MENUNGGU_MULAI') {
    const jumlahSoal = await getExpectedQuestionCount(supabase, examInfo);
    examInfo.jumlahSoal = jumlahSoal !== null ? jumlahSoal : 0;
    applyExamSessionFlags(examInfo, session.pelanggaran_tab);
    return {
      success: false,
      waitingStart: true,
      sessionStatus: 'MENUNGGU_MULAI',
      jumlahSoal: examInfo.jumlahSoal,
      totalQuestions: examInfo.jumlahSoal,
      examInfo,
      message: 'Sesi ujian belum dimulai. Silakan klik "Mulai Sekarang" pada layar konfirmasi.'
    };
  }

  if (examInfo.statusManual === 'DITUTUP') {
    const summary = await finalizeSessionSubmission(
      supabase,
      session,
      examInfo,
      {},
      true,
      'Otomatis (Ujian Ditutup Pengawas)'
    );
    return {
      success: true,
      timeExpired: true,
      examClosed: true,
      message: 'Ujian telah ditutup oleh pengawas.',
      resultSummary: summary
    };
  }

  const startMs = new Date(session.waktu_mulai).getTime();
  const durationMs = (Number(session.durasi_menit) || examInfo.durasiMenit) * 60 * 1000;
  const sisaDetik = Math.floor((startMs + durationMs - Date.now()) / 1000);

  if (session.status === 'SELESAI' || sisaDetik <= 0) {
    const summary = await finalizeSessionSubmission(supabase, session, examInfo, {}, true);
    return {
      success: true,
      timeExpired: true,
      resultSummary: summary
    };
  }

  if (isClientFullscreenBlocked(examInfo, clientMeta, userAgent)) {
    return {
      success: false,
      fullscreenBlocked: true,
      message: NON_FULLSCREEN_BLOCK_MESSAGE
    };
  }

  const { data: soalRows, error: soalErr } = await fetchMasterSoalRows(
    supabase,
    examInfo.idUjian,
    'id_soal, nomor_soal, jenis_soal, teks_stimulus, gambar_stimulus_url, teks_soal, gambar_soal_url, pilihan_a, pilihan_b, pilihan_c, pilihan_d, pilihan_e, bobot, ambang_waktu_detik'
  );

  if (soalErr) {
    return { success: false, message: 'Gagal memuat butir soal: ' + soalErr.message };
  }

  const assignedRows = getAssignedQuestionsForSession(soalRows || [], session, examInfo);
  const shouldShuffleOpts = Boolean(examInfo.acakOpsi);
  const optionOrdersMap = buildSessionOptionOrders(assignedRows, session, shouldShuffleOpts);
  const assignedIds = assignedRows.map(r => String(r.id_soal));

  // Simpan snapshot assigned_question_ids & option_orders sekaligus heartbeat dalam 1 kueri
  const existingSnapshot = parseJsonSafe(session.assigned_question_ids, null);
  const existingOptOrders = parseJsonSafe(session.option_orders, null);
  const needSaveSnapshot = !Array.isArray(existingSnapshot) || existingSnapshot.length === 0;
  const needSaveOptOrders = !existingOptOrders || typeof existingOptOrders !== 'object' || Array.isArray(existingOptOrders) || Object.keys(existingOptOrders).length === 0;

  const pingUpdate = { last_ping_at: new Date().toISOString() };
  if (needSaveSnapshot && assignedIds.length > 0) pingUpdate.assigned_question_ids = assignedIds;
  if (needSaveOptOrders && Object.keys(optionOrdersMap).length > 0) pingUpdate.option_orders = optionOrdersMap;

const cleanTokenForPing = typeof token === 'string' ? token.trim() : '';
let pingQuery = supabase
  .from('log_sesi_ujian')
  .update(pingUpdate)
  .eq('id_sesi', session.id_sesi)
  .eq('status', 'BERLANGSUNG');
if (session.active_token) pingQuery = pingQuery.eq('active_token', cleanTokenForPing);
const { error: pingErr } = await pingQuery;

if (pingErr && (needSaveSnapshot || needSaveOptOrders)) {
  const errMsg = String(pingErr.message || '').toLowerCase();
  if (errMsg.includes('assigned_question_ids') || errMsg.includes('option_orders') || errMsg.includes('column')) {
    let fallbackPing = supabase
      .from('log_sesi_ujian')
      .update({ last_ping_at: pingUpdate.last_ping_at })
      .eq('id_sesi', session.id_sesi)
      .eq('status', 'BERLANGSUNG');
    if (session.active_token) fallbackPing = fallbackPing.eq('active_token', cleanTokenForPing);
    await fallbackPing;
  }
}

  const questions = assignedRows.map(row => ({
    idSoal: row.id_soal,
    nomorSoal: Number(row.nomor_soal),
    jenisSoal: normalizeJenisSoal(row.jenis_soal),
    teksStimulus: row.teks_stimulus || '',
    gambarStimulusUrl: row.gambar_stimulus_url || '',
    teksSoal: row.teks_soal || '',
    gambarSoalUrl: row.gambar_soal_url || '',
    optionOrder: optionOrdersMap[row.id_soal] || buildQuestionOptionOrder(row, session.id_sesi, shouldShuffleOpts),
    pilihan: {
      A: row.pilihan_a || '',
      B: row.pilihan_b || '',
      C: row.pilihan_c || '',
      D: row.pilihan_d || '',
      E: row.pilihan_e || ''
    },
    bobot: Number(row.bobot) || 0,
    ambangWaktuDetik: Math.max(0, Number(row.ambang_waktu_detik) || 0)
  }));

  return {
    success: true,
    timeExpired: false,
    questions,
    savedProgress: {
      answers: parseJsonSafe(session.jawaban_sementara, {}),
      doubtful: parseJsonSafe(session.ragu_ragu, []),
      waktuPerSoal: parseJsonSafe(session.waktu_per_soal, {})
    },
    sisaDetik,
    pelanggaranTab: Number(session.pelanggaran_tab) || 0,
    examInfo: examInfo
      ? Object.assign({}, examInfo, {
          pelanggaranTab: Number(session.pelanggaran_tab) || 0,
          maxPelanggaranTab: Number(examInfo.maxPelanggaranTab) || 0,
          aksiPelanggaranTab: examInfo.aksiPelanggaranTab === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN',
          wajibFullscreen: Boolean(examInfo.wajibFullscreen),
          modePenilaianPgk: examInfo.modePenilaianPgk === 'PARTIAL_CORRECT' ? 'PARTIAL_CORRECT' : 'ALL_OR_NOTHING'
        })
      : null
  };
}

async function syncStudentProgress(supabase, token, answersObj, doubtfulArr, waktuPerSoalObj) {
  const { session, examInfo, sessionKicked, sessionReset, message } = await getSessionAndExamByToken(supabase, token);

  if (sessionReset) {
    return { success: false, sessionReset: true, message };
  }

  if (sessionKicked) {
    return {
      success: false,
      sessionKicked: true,
      message: 'Sesi Anda telah dialihkan karena akun ini login di perangkat lain.'
    };
  }

  if (session.status === 'MENUNGGU_MULAI') {
    return {
      success: false,
      waitingStart: true,
      sessionStatus: 'MENUNGGU_MULAI',
      message: 'Sesi ujian belum dimulai.'
    };
  }

  const cleanToken = typeof token === 'string' ? token.trim() : '';
  const cleanAnswers = answersObj && typeof answersObj === 'object' && !Array.isArray(answersObj)
    ? answersObj
    : {};
  const existingSnapshot = parseJsonSafe(session.assigned_question_ids, null);
  const allowedIds = Array.isArray(existingSnapshot) && existingSnapshot.length > 0 ? existingSnapshot : null;
  const mergedWaktuPerSoal = mergeItemTimeMaps(session.waktu_per_soal, waktuPerSoalObj, allowedIds);

  if (examInfo.statusManual === 'DITUTUP') {
    const summary = await finalizeSessionSubmission(
      supabase,
      session,
      examInfo,
      cleanAnswers,
      true,
      'Otomatis (Ujian Ditutup Pengawas)',
      mergedWaktuPerSoal
    );
    return {
      success: false,
      timeExpired: true,
      examClosed: true,
      message: 'Ujian telah ditutup oleh pengawas. Jawaban terakhir Anda telah diamankan.',
      resultSummary: summary
    };
  }

  const startMs = new Date(session.waktu_mulai).getTime();
  const durationMs = (Number(session.durasi_menit) || examInfo.durasiMenit) * 60 * 1000;
  const sisaDetik = Math.floor((startMs + durationMs - Date.now()) / 1000);

  if (session.status === 'SELESAI' || sisaDetik <= 0) {
    const summary = await finalizeSessionSubmission(
      supabase,
      session,
      examInfo,
      cleanAnswers,
      true,
      undefined,
      mergedWaktuPerSoal
    );
    const isStoppedByProctor = session.status === 'SELESAI' &&
      String(summary.statusPengumpulan || '').toLowerCase().includes('pengawas');

    return {
      success: false,
      timeExpired: true,
      forceFinished: isStoppedByProctor,
      message: isStoppedByProctor
        ? 'Ujian Anda telah dihentikan oleh pengawas. Jawaban terakhir Anda telah dikumpulkan.'
        : 'Waktu ujian telah habis. Jawaban Anda telah dikumpulkan.',
      resultSummary: summary
    };
  }

  // Penegakan server-side AUTO_SUBMIT bila batas pelanggaran tab sudah tercapai
  const currentViolations = Number(session.pelanggaran_tab) || 0;
  const maxViolations = Number(examInfo.maxPelanggaranTab) || 0;
  if (examInfo.aksiPelanggaranTab === 'AUTO_SUBMIT' && maxViolations > 0 && currentViolations >= maxViolations) {
    const summary = await finalizeSessionSubmission(
      supabase,
      session,
      examInfo,
      cleanAnswers, // wajib raw agar tombstone "" tidak ter-resurrect
      true,
      'Otomatis (Batas Pelanggaran Tab Tercapai)',
      mergedWaktuPerSoal
    );
    return {
      success: false,
      timeExpired: true,
      forceFinished: true,
      message: 'Batas pelanggaran tab tercapai. Ujian Anda telah dikumpulkan otomatis.',
      resultSummary: summary
    };
  }

  // Bersihkan key "" (tombstone PGK) sebelum disimpan ke log_sesi_ujian
  const mergedAnswers = mergeSubmittedAnswers(session.jawaban_sementara, cleanAnswers);
  const cleanDoubtful = Array.isArray(doubtfulArr) ? doubtfulArr : [];
  const nowIso = new Date().toISOString();

  let syncQuery = supabase
    .from('log_sesi_ujian')
    .update({
      jawaban_sementara: mergedAnswers,
      ragu_ragu: cleanDoubtful,
      waktu_per_soal: mergedWaktuPerSoal,
      last_ping_at: nowIso
    })
    .eq('id_sesi', session.id_sesi)
    .eq('status', 'BERLANGSUNG');

  if (session.active_token) {
    syncQuery = syncQuery.eq('active_token', cleanToken);
  } else if (session.token) {
    syncQuery = syncQuery.eq('token', cleanToken);
  }

  let { data: syncedRows, error: syncErr } = await syncQuery
    .select('id_sesi, durasi_menit, extra_minutes');

  if (syncErr && isMissingOptionalColumnError(syncErr, ['extra_minutes'])) {
    let fallbackSyncQuery = supabase
      .from('log_sesi_ujian')
      .update({
        jawaban_sementara: mergedAnswers,
        ragu_ragu: cleanDoubtful,
        waktu_per_soal: mergedWaktuPerSoal,
        last_ping_at: nowIso
      })
      .eq('id_sesi', session.id_sesi)
      .eq('status', 'BERLANGSUNG');
    if (session.active_token) {
      fallbackSyncQuery = fallbackSyncQuery.eq('active_token', cleanToken);
    } else if (session.token) {
      fallbackSyncQuery = fallbackSyncQuery.eq('token', cleanToken);
    }
    const retrySync = await fallbackSyncQuery.select('id_sesi, durasi_menit');
    syncedRows = retrySync.data;
    syncErr = retrySync.error;
  }

  if (syncErr) {
    return {
      success: false,
      message: 'Gagal menyinkronkan progres ke server: ' + syncErr.message
    };
  }

  if (!Array.isArray(syncedRows) || syncedRows.length === 0) {
    const { data: latestRows } = await supabase
      .from('log_sesi_ujian')
      .select('*')
      .eq('id_sesi', session.id_sesi)
      .limit(1);

    if (!latestRows || latestRows.length === 0) {
      return {
        success: false,
        sessionReset: true,
        message: 'Sesi ujian Anda telah direset oleh pengawas. Silakan login kembali.'
      };
    }

    const latestRow = latestRows[0];
    if (latestRow.status === 'SELESAI') {
      const summary = await finalizeSessionSubmission(
        supabase,
        latestRow,
        examInfo,
        cleanAnswers,
        true,
        undefined,
        mergedWaktuPerSoal
      );
      const isStoppedByProctor = String(summary.statusPengumpulan || '').toLowerCase().includes('pengawas');
      return {
        success: false,
        timeExpired: true,
        forceFinished: isStoppedByProctor,
        message: isStoppedByProctor
          ? 'Ujian Anda telah dihentikan oleh pengawas. Jawaban terakhir Anda telah dikumpulkan.'
          : 'Waktu ujian telah habis. Jawaban Anda telah dikumpulkan.',
        resultSummary: summary
      };
    }

    const latestToken = latestRow.active_token || latestRow.token;
    if (latestToken && latestToken !== cleanToken) {
      return {
        success: false,
        sessionKicked: true,
        message: 'Sesi Anda telah dialihkan karena akun ini login di perangkat lain.'
      };
    }

    return {
      success: false,
      message: 'Status sesi berubah saat sinkronisasi. Silakan ulangi.'
    };
  }

  const latestDurasi = Number(syncedRows[0].durasi_menit) || Number(session.durasi_menit) || examInfo.durasiMenit;
  const latestSisaDetik = Math.floor((startMs + latestDurasi * 60 * 1000 - Date.now()) / 1000);

  return {
    success: true,
    sisaDetik: latestSisaDetik,
    durasiMenit: latestDurasi,
    extraMinutes:
      syncedRows[0].extra_minutes !== undefined && syncedRows[0].extra_minutes !== null
        ? (Number(syncedRows[0].extra_minutes) || 0)
        : (session.extra_minutes !== undefined && session.extra_minutes !== null
            ? (Number(session.extra_minutes) || 0)
            : null),
    lastPingAt: nowIso
  };
}

async function recordTabViolation(supabase, token, reasonOrPayload) {
  const { session, examInfo, sessionKicked, sessionReset, message } = await getSessionAndExamByToken(supabase, token);

  if (sessionReset) {
    return { success: false, sessionReset: true, message };
  }

  if (sessionKicked) {
    return {
      success: false,
      sessionKicked: true,
      message: 'Sesi Anda telah dialihkan ke perangkat lain.'
    };
  }

  if (session.status === 'MENUNGGU_MULAI' || session.status === 'SELESAI' || examInfo.statusManual === 'DITUTUP') {
    return {
      success: true,
      waitingStart: session.status === 'MENUNGGU_MULAI',
      examClosed: examInfo.statusManual === 'DITUTUP',
      pelanggaranTab: Number(session.pelanggaran_tab) || 0
    };
  }

const cleanToken = typeof token === 'string' ? token.trim() : '';
  let jenisKejadian = 'Pindah Tab / Jendela';
  let keteranganKejadian = 'Peserta terdeteksi meninggalkan layar ujian';

  if (reasonOrPayload && typeof reasonOrPayload === 'object') {
    jenisKejadian = String(reasonOrPayload.jenis || reasonOrPayload.type || jenisKejadian).trim();
    keteranganKejadian = String(reasonOrPayload.keterangan || reasonOrPayload.detail || keteranganKejadian).trim();
  } else if (typeof reasonOrPayload === 'string' && reasonOrPayload.trim()) {
    jenisKejadian = reasonOrPayload.trim();
  }
  jenisKejadian = jenisKejadian.slice(0, 100) || 'Pindah Tab / Jendela';
  keteranganKejadian = keteranganKejadian.slice(0, 300) || 'Peserta terdeteksi meninggalkan layar ujian';


  // Jalur utama: RPC atomik append_tab_violation (bebas race condition + batas 100 entri)
  if (session.active_token) {
    const rpcNowIso = new Date().toISOString();
    const { data: rpcData, error: rpcErr } = await supabase.rpc('append_tab_violation', {
      p_id_sesi: session.id_sesi,
      p_active_token: cleanToken,
      p_entry: {
        waktu: formatDateTimeId(rpcNowIso),
        timestampIso: rpcNowIso,
        jenis: jenisKejadian,
        keterangan: keteranganKejadian
      },
      p_max_log_items: 100
    });

    if (!rpcErr && rpcData) {
      const rpcRow = Array.isArray(rpcData) ? rpcData[0] : rpcData;
      if (rpcRow && rpcRow.updated === true) {
        const nextCount = Number(rpcRow.pelanggaran_tab) || 0;
        const maxViol = Number(examInfo?.maxPelanggaranTab) || 0;
        const aksiViol = examInfo?.aksiPelanggaranTab === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN';
        return {
          success: true,
          pelanggaranTab: nextCount,
          logCount: Number(rpcRow.log_count) || 0,
          maxPelanggaranTab: maxViol,
          aksiPelanggaranTab: aksiViol,
          shouldAutoSubmit: aksiViol === 'AUTO_SUBMIT' && maxViol > 0 && nextCount >= maxViol
        };
      }
      // Jika updated=false: cek apakah sesi direset, dialihkan, atau sudah selesai
      const { data: checkRows } = await supabase
        .from('log_sesi_ujian')
        .select('status, active_token, token, pelanggaran_tab')
        .eq('id_sesi', session.id_sesi)
        .limit(1);
      if (!checkRows || checkRows.length === 0) {
        return {
          success: false,
          sessionReset: true,
          message: 'Sesi ujian Anda telah direset oleh pengawas. Silakan login kembali.'
        };
      }
      const latest = checkRows[0];
      const latestToken = latest.active_token || latest.token;
      if (latest.status === 'BERLANGSUNG' && latestToken && latestToken !== cleanToken) {
        return {
          success: false,
          sessionKicked: true,
          message: 'Sesi Anda telah dialihkan ke perangkat lain.'
        };
      }
      return {
        success: true,
        pelanggaranTab: Number(latest.pelanggaran_tab) || 0
      };
    }

    if (rpcErr) {
      console.error('[TAB VIOLATION RPC FALLBACK]:', rpcErr.message);
    }
  }

  // Compare-and-swap retry loop (maks 5x) agar event paralel tidak menghilangkan log pelanggaran
  const MAX_RETRIES = 5;
  let currRow = session;

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    if (attempt > 0) {
    const { data: freshRows, error: freshErr } = await supabase
      .from('log_sesi_ujian')
      .select('status, active_token, token, pelanggaran_tab, log_pelanggaran')
      .eq('id_sesi', session.id_sesi)
      .limit(1);

      if (freshErr || !freshRows || freshRows.length === 0) {
        return {
          success: false,
          message: freshErr ? ('Gagal membaca ulang log pelanggaran: ' + freshErr.message) : 'Sesi ujian tidak ditemukan.'
        };
      }
      currRow = freshRows[0];
    const latestActiveToken = currRow.active_token || currRow.token;
    if (currRow.status === 'BERLANGSUNG' && latestActiveToken && latestActiveToken !== cleanToken) {
      return {
        success: false,
        sessionKicked: true,
        message: 'Sesi Anda telah dialihkan ke perangkat lain.'
      };
    }
      if (currRow.status !== 'BERLANGSUNG') {
        return {
          success: true,
          pelanggaranTab: Number(currRow.pelanggaran_tab) || 0,
          logPelanggaran: parseJsonSafe(currRow.log_pelanggaran, [])
        };
      }
    }

    const rawCurrCount = currRow.pelanggaran_tab;
    const currentCount = Number(rawCurrCount) || 0;
    const nextCount = currentCount + 1;
    const nowIso = new Date().toISOString();
    const existingLogs = parseJsonSafe(currRow.log_pelanggaran, []);
    const logsArray = Array.isArray(existingLogs) ? existingLogs.slice() : [];

    logsArray.push({
      waktu: formatDateTimeId(nowIso),
      timestampIso: nowIso,
      jenis: jenisKejadian,
      keterangan: keteranganKejadian
    });

    if (logsArray.length > 100) {
      logsArray.splice(0, logsArray.length - 100);
    }

  let updQuery = supabase
    .from('log_sesi_ujian')
    .update({
      pelanggaran_tab: nextCount,
      log_pelanggaran: logsArray,
      last_ping_at: nowIso
    })
    .eq('id_sesi', session.id_sesi)
    .eq('status', 'BERLANGSUNG');

  if (currRow.active_token) {
    updQuery = updQuery.eq('active_token', cleanToken);
  } else if (currRow.token) {
    updQuery = updQuery.eq('token', cleanToken);
  }

    updQuery = rawCurrCount === null || rawCurrCount === undefined
      ? updQuery.is('pelanggaran_tab', null)
      : updQuery.eq('pelanggaran_tab', currentCount);

    const { data: updatedRows, error: updErr } = await updQuery.select('pelanggaran_tab, log_pelanggaran');
    if (updErr) {
      return { success: false, message: 'Gagal mencatat pelanggaran tab: ' + updErr.message };
    }
    if (Array.isArray(updatedRows) && updatedRows.length > 0) {
      return {
        success: true,
        pelanggaranTab: Number(updatedRows[0].pelanggaran_tab) || nextCount,
        maxPelanggaranTab: Number(examInfo?.maxPelanggaranTab) || 0,
        aksiPelanggaranTab: examInfo?.aksiPelanggaranTab === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN',
        shouldAutoSubmit:
          examInfo?.aksiPelanggaranTab === 'AUTO_SUBMIT' &&
          (Number(examInfo?.maxPelanggaranTab) || 0) > 0 &&
          (Number(updatedRows[0].pelanggaran_tab) || nextCount) >= (Number(examInfo?.maxPelanggaranTab) || 0),
        logPelanggaran: parseJsonSafe(updatedRows[0].log_pelanggaran, logsArray)
      };
    }
  }

  return {
    success: false,
    message: 'Gagal memperbarui log pelanggaran karena benturan event paralel. Silakan ulangi.'
  };
}

async function submitStudentExam(supabase, token, finalAnswersObj, isAutoSubmit, waktuPerSoalObj) {
  const { session, examInfo, sessionKicked, sessionReset, message } = await getSessionAndExamByToken(supabase, token);

  if (sessionReset) {
    return { success: false, sessionReset: true, message };
  }

  if (sessionKicked) {
    return {
      success: false,
      sessionKicked: true,
      message: 'Sesi Anda telah dialihkan ke perangkat lain. Pengumpulan dari perangkat lama dibatalkan.'
    };
  }

  if (session.status === 'MENUNGGU_MULAI') {
    return {
      success: false,
      waitingStart: true,
      sessionStatus: 'MENUNGGU_MULAI',
      message: 'Ujian belum dimulai sehingga jawaban belum dapat dikumpulkan.'
    };
  }

  const isClosedByProctor = examInfo.statusManual === 'DITUTUP';
  const customStatus = isClosedByProctor ? 'Otomatis (Ujian Ditutup Pengawas)' : undefined;

  const summary = await finalizeSessionSubmission(
    supabase,
    session,
    examInfo,
    finalAnswersObj,
    Boolean(isAutoSubmit) || isClosedByProctor,
    customStatus,
    waktuPerSoalObj
  );

  return {
    success: true,
    examClosed: isClosedByProctor,
    resultSummary: summary
  };
}

async function finalizeSessionSubmission(supabase, session, examInfo, finalAnswersObj, isAutoSubmit, customStatus, finalWaktuPerSoalObj) {
  const studentIdentity = {
    id: session.mahasiswa_id || '',
    nim: session.nim || '',
    nama: session.nama_mahasiswa || ''
  };

  const { data: examResults, error: examResultsErr } = await fetchHasilRowsByStudentWith5C(
    supabase,
    examInfo.idUjian,
    studentIdentity,
    5
  );
  if (examResultsErr) {
    throw new Error('Gagal memverifikasi status hasil ujian: ' + examResultsErr.message);
  }
  const matchedExisting = (examResults || []).find(r => isSameStudentRecord(r, studentIdentity));

  if (matchedExisting) {
    if (session.status !== 'SELESAI') {
      await supabase
        .from('log_sesi_ujian')
        .update({ status: 'SELESAI', waktu_selesai: new Date().toISOString() })
        .eq('id_sesi', session.id_sesi);
    }
    return await buildResultSummaryFromRow(supabase, matchedExisting, examInfo);
  }

  const savedAnswers = parseJsonSafe(session.jawaban_sementara, {});
  const mergedAnswers = mergeSubmittedAnswers(savedAnswers, finalAnswersObj);
  const sessionViolationsLog = parseJsonSafe(session.log_pelanggaran, []);

  const { data: soalRows, error: soalFetchErr } = await fetchMasterSoalRows(
    supabase,
    examInfo.idUjian,
    'id_soal, nomor_soal, jenis_soal, teks_soal, pilihan_a, pilihan_b, pilihan_c, pilihan_d, pilihan_e, kunci_jawaban, pembahasan, bobot',
    MASTER_SOAL_5C_OPTIONAL_COLS
  );
  if (soalFetchErr) {
    throw new Error('Gagal memuat master soal untuk penilaian: ' + soalFetchErr.message);
  }

  const questions = getAssignedQuestionsForSession(soalRows || [], session, examInfo);
  const assignedIds = questions.map(q => String(q.id_soal));
  const mergedWaktuPerSoal = mergeItemTimeMaps(session.waktu_per_soal, finalWaktuPerSoalObj, assignedIds);
  const modePgk = examInfo.modePenilaianPgk === 'PARTIAL_CORRECT' ? 'PARTIAL_CORRECT' : 'ALL_OR_NOTHING';
  const detailJawaban = {};

  questions.forEach(q => {
    const bobot = Number(q.bobot) || 0;
    const jenis = normalizeJenisSoal(q.jenis_soal);
    const kodeCpmk = normalizeKodeCpmk(q.kode_cpmk || '');
    const durasiDetik = Number(mergedWaktuPerSoal[q.id_soal]) || 0;

    if (jenis === 'Esai') {
      const essayText = sanitizeEssayAnswer(mergedAnswers[q.id_soal] || '');
      detailJawaban[q.id_soal] = {
        jenisSoal: 'Esai',
        jawaban: essayText || '-',
        benar: null,
        skor: null,
        skorMaks: bobot,
        kodeCpmk,
        dikoreksi: false,
        skorRubrik: {},
        catatanKoreksi: '',
        dikoreksiOleh: '',
        dikoreksiPada: '',
        durasiDetik
      };
    } else {
      const studentAnsNorm = normalizeAnswerKey(mergedAnswers[q.id_soal] || '');
      const scored = scoreQuestionAnswer(q, studentAnsNorm, modePgk);
      detailJawaban[q.id_soal] = {
        jenisSoal: jenis,
        jawaban: studentAnsNorm || '-',
        benar: scored.isCorrect,
        skor: scored.earnedScore,
        skorMaks: bobot,
        kodeCpmk,
        dikoreksi: true,
        durasiDetik
      };
    }
  });

  const metrics = computeMixedScoresAndCpmk(questions, detailJawaban, examInfo);
  const pelanggaranTab = Number(session.pelanggaran_tab) || 0;
  const statusPengumpulan = customStatus || (isAutoSubmit ? 'Otomatis (Waktu Habis)' : 'Dikumpulkan Peserta');
  const nowIso = new Date().toISOString();

  const hasilInsertPayload = {
    id_ujian: examInfo.idUjian,
    id_sesi: session.id_sesi,
    kode_sesi: examInfo.kodeUjian,
    mahasiswa_id: session.mahasiswa_id || null,
    nim: session.nim || null,
    nama_mahasiswa: session.nama_mahasiswa,
    kelas: session.kelas || '-',
    nilai_akhir: metrics.nilaiAkhir,
    total_benar: metrics.totalBenarPg,
    total_salah: metrics.totalSalahPg,
    pelanggaran_tab: pelanggaranTab,
    log_pelanggaran: Array.isArray(sessionViolationsLog) ? sessionViolationsLog : [],
    status_pengumpulan: statusPengumpulan,
    detail_jawaban: detailJawaban,
    waktu_per_soal: mergedWaktuPerSoal,
    assigned_question_ids: assignedIds,
    skor_pg: metrics.skorPg,
    skor_pg_maks: metrics.skorPgMaks,
    nilai_pg: metrics.nilaiPg,
    skor_esai: metrics.skorEsai,
    skor_esai_maks: metrics.skorEsaiMaks,
    nilai_esai: metrics.nilaiEsai,
    jumlah_soal_pg: metrics.jumlahSoalPg,
    jumlah_soal_esai: metrics.jumlahSoalEsai,
    esai_sudah_dikoreksi: metrics.esaiSudahDikoreksi,
    status_koreksi: metrics.statusKoreksi,
    rekap_cpmk: metrics.rekapCpmk
  };

  let insertedRows = null;
  let insertResErr = null;
  let remainingOptionalCols = HASIL_UJIAN_5C_OPTIONAL_COLS.slice();

  for (let attempt = 0; attempt <= HASIL_UJIAN_5C_OPTIONAL_COLS.length; attempt++) {
    const insRes = await supabase
      .from('hasil_ujian')
      .insert([hasilInsertPayload])
      .select('timestamp');
    insertedRows = insRes.data;
    insertResErr = insRes.error;
    if (!insertResErr) break;

    const errMsg = String(insertResErr.message || '').toLowerCase();
    const isColErr = errMsg.includes('column') || errMsg.includes('does not exist');
    if (!isColErr || remainingOptionalCols.length === 0) break;

    const matched = remainingOptionalCols.filter(c => errMsg.includes(c.toLowerCase()));
    const toDrop = matched.length > 0 ? matched : [remainingOptionalCols[remainingOptionalCols.length - 1]];
    toDrop.forEach(col => {
      delete hasilInsertPayload[col];
    });
    remainingOptionalCols = remainingOptionalCols.filter(c => !toDrop.includes(c));
  }

  if (insertResErr) {
    if (String(insertResErr.code || '') === '23505') {
      const { data: dupRows } = await fetchHasilRowsByStudentWith5C(
        supabase,
        examInfo.idUjian,
        studentIdentity,
        5
      );
      const dupExisting = (dupRows || []).find(r =>
        r.id_sesi === session.id_sesi || isSameStudentRecord(r, studentIdentity)
      );
      if (dupExisting) {
        await supabase
          .from('log_sesi_ujian')
          .update({
            status: 'SELESAI',
            waktu_selesai: nowIso,
            last_ping_at: nowIso,
            jawaban_sementara: mergedAnswers,
            waktu_per_soal: mergedWaktuPerSoal
          })
          .eq('id_sesi', session.id_sesi);
        return await buildResultSummaryFromRow(supabase, dupExisting, examInfo);
      }
    }
    throw new Error('Gagal menyimpan rekap hasil ujian: ' + insertResErr.message);
  }

  const finishPayload = {
    status: 'SELESAI',
    waktu_selesai: nowIso,
    last_ping_at: nowIso,
    jawaban_sementara: mergedAnswers,
    waktu_per_soal: mergedWaktuPerSoal,
    auto_submitted_reason: (isAutoSubmit || customStatus) ? statusPengumpulan : ''
  };
  let { error: finishLogErr } = await supabase
    .from('log_sesi_ujian')
    .update(finishPayload)
    .eq('id_sesi', session.id_sesi);

  if (finishLogErr && isMissingOptionalColumnError(finishLogErr, ['auto_submitted_reason'])) {
    delete finishPayload.auto_submitted_reason;
    const retryFinish = await supabase
      .from('log_sesi_ujian')
      .update(finishPayload)
      .eq('id_sesi', session.id_sesi);
    finishLogErr = retryFinish.error;
  }

  if (finishLogErr) {
    console.error('[FINALIZE LOG_SESI UPDATE ERROR]:', finishLogErr.message);
  }

  const savedTs = insertedRows && insertedRows[0]
    ? (insertedRows[0].timestamp || nowIso)
    : nowIso;

  const visible = buildStudentVisibleResultFields(metrics, examInfo);
  const reviewSoal = [];

  if (visible.allowFullReview || visible.allowPgOnlyReview) {
    questions.forEach((q, idx) => {
      const jenis = normalizeJenisSoal(q.jenis_soal);
      if (jenis === 'Esai' && !visible.allowFullReview) return;
      const det = detailJawaban[q.id_soal] || {};
      reviewSoal.push({
        nomorSoal: idx + 1,
        jenisSoal: jenis,
        teksSoal: q.teks_soal || '',
        pilihan: {
          A: q.pilihan_a || '',
          B: q.pilihan_b || '',
          C: q.pilihan_c || '',
          D: q.pilihan_d || '',
          E: q.pilihan_e || ''
        },
        jawabanPeserta: det.jawaban && det.jawaban !== '-' ? det.jawaban : 'Tidak Dijawab',
        kunciJawaban: jenis === 'Esai' ? '' : normalizeAnswerKey(q.kunci_jawaban || ''),
        benar: jenis === 'Esai' ? null : Boolean(det.benar),
        skor: det.skor !== undefined ? det.skor : null,
        skorMaks: Number(q.bobot) || 0,
        catatanKoreksi: jenis === 'Esai' ? (det.catatanKoreksi || '') : '',
        pembahasan: q.pembahasan || ''
      });
    });
  }

  return {
    timestamp: formatDateTimeId(savedTs),
    ...visible,
    pelanggaranTab,
    statusPengumpulan,
    tampilkanPembahasan: visible.allowFullReview || visible.allowPgOnlyReview,
    reviewSoal
  };
}

async function buildResultSummaryFromRow(supabase, resRow, examInfo) {
  const detailJawaban = ensurePlainObject(parseJsonSafe(resRow.detail_jawaban, {}));
  const { data: soalRows } = await fetchMasterSoalRows(
    supabase,
    examInfo.idUjian,
    'id_soal, nomor_soal, jenis_soal, teks_soal, pilihan_a, pilihan_b, pilihan_c, pilihan_d, pilihan_e, kunci_jawaban, pembahasan, bobot',
    MASTER_SOAL_5C_OPTIONAL_COLS
  );

  const allSoal = soalRows || [];
  let assignedSoal = [];
  const rowSnap = parseJsonSafe(resRow.assigned_question_ids, null);

  if (Array.isArray(rowSnap) && rowSnap.length > 0) {
    assignedSoal = getAssignedQuestionsForSession(
      allSoal,
      { id_sesi: resRow.id_sesi, assigned_question_ids: rowSnap },
      examInfo
    );
  } else if (resRow.id_sesi) {
    let snapshotIds = null;
    const { data: sessRows, error: sessErr } = await supabase
      .from('log_sesi_ujian')
      .select('assigned_question_ids')
      .eq('id_sesi', resRow.id_sesi)
      .limit(1);

    if (!sessErr && sessRows && sessRows.length > 0) {
      const parsedSnap = parseJsonSafe(sessRows[0].assigned_question_ids, null);
      if (Array.isArray(parsedSnap) && parsedSnap.length > 0) {
        snapshotIds = parsedSnap;
      }
    }

    if (snapshotIds) {
      assignedSoal = getAssignedQuestionsForSession(
        allSoal,
        { id_sesi: resRow.id_sesi, assigned_question_ids: snapshotIds },
        examInfo
      );
    } else if (Object.keys(detailJawaban).length > 0) {
      assignedSoal = allSoal.filter(q => Object.prototype.hasOwnProperty.call(detailJawaban, q.id_soal));
    } else {
      assignedSoal = getAssignedQuestionsForSession(allSoal, { id_sesi: resRow.id_sesi }, examInfo);
    }
  } else {
    assignedSoal = allSoal.filter(q => Object.prototype.hasOwnProperty.call(detailJawaban, q.id_soal));
  }

  // Hitung ulang secara konsisten dari detail_jawaban (fallback akurat untuk data sebelum 5C)
  let metrics;
  if (assignedSoal.length > 0) {
    metrics = computeMixedScoresAndCpmk(assignedSoal, detailJawaban, examInfo);
  } else {
    const fbHasPg = (Number(resRow.jumlah_soal_pg) || 0) > 0 || (Number(resRow.skor_pg_maks) || 0) > 0;
    const fbHasEsai = (Number(resRow.jumlah_soal_esai) || 0) > 0 || (Number(resRow.skor_esai_maks) || 0) > 0;
    const fbNilaiAkhir = Number(resRow.nilai_akhir) || 0;
    const fbHasNilaiPg =
      resRow.nilai_pg !== undefined &&
      resRow.nilai_pg !== null &&
      String(resRow.nilai_pg).trim() !== '' &&
      Number.isFinite(Number(resRow.nilai_pg));
    const fbNilaiPg = fbHasPg
      ? (fbHasNilaiPg ? Number(resRow.nilai_pg) : 0)
      : (fbHasEsai ? 0 : fbNilaiAkhir);
    const fbHasNilaiEsai =
      resRow.nilai_esai !== undefined &&
      resRow.nilai_esai !== null &&
      String(resRow.nilai_esai).trim() !== '' &&
      Number.isFinite(Number(resRow.nilai_esai));
    const fbNilaiEsai = fbHasNilaiEsai ? Number(resRow.nilai_esai) : null;
    const fbStatusKoreksi = String(resRow.status_koreksi || 'SELESAI').trim().toUpperCase() || 'SELESAI';
    const fbGrad = evaluateGraduationStatus(
      fbNilaiAkhir,
      examInfo,
      fbNilaiPg,
      fbNilaiEsai,
      fbHasPg,
      fbHasEsai,
      fbStatusKoreksi
    );

    metrics = {
      totalBenarPg: Number(resRow.total_benar) || 0,
      totalSalahPg: Number(resRow.total_salah) || 0,
      skorPg: Number(resRow.skor_pg) || 0,
      skorPgMaks: Number(resRow.skor_pg_maks) || 0,
      nilaiPg: fbNilaiPg,
      skorEsai: Number(resRow.skor_esai) || 0,
      skorEsaiMaks: Number(resRow.skor_esai_maks) || 0,
      nilaiEsai: fbNilaiEsai,
      jumlahSoalPg: Number(resRow.jumlah_soal_pg) || 0,
      jumlahSoalEsai: Number(resRow.jumlah_soal_esai) || 0,
      esaiSudahDikoreksi: Number(resRow.esai_sudah_dikoreksi) || 0,
      statusKoreksi: fbStatusKoreksi,
      nilaiSementara: fbNilaiAkhir,
      nilaiAkhir: fbNilaiAkhir,
      statusKelulusan: fbGrad.statusKelulusan,
      alasanKelulusan: fbGrad.alasanKelulusan
    };
  }

  const visible = buildStudentVisibleResultFields(metrics, examInfo);
  const reviewSoal = [];

  if (visible.allowFullReview || visible.allowPgOnlyReview) {
    assignedSoal.forEach((q, idx) => {
      const jenis = normalizeJenisSoal(q.jenis_soal);
      if (jenis === 'Esai' && !visible.allowFullReview) return;
      const det = detailJawaban[q.id_soal] || {};
      reviewSoal.push({
        nomorSoal: idx + 1,
        jenisSoal: jenis,
        teksSoal: q.teks_soal || '',
        pilihan: {
          A: q.pilihan_a || '',
          B: q.pilihan_b || '',
          C: q.pilihan_c || '',
          D: q.pilihan_d || '',
          E: q.pilihan_e || ''
        },
        jawabanPeserta: det.jawaban && det.jawaban !== '-' ? det.jawaban : 'Tidak Dijawab',
        kunciJawaban: jenis === 'Esai' ? '' : normalizeAnswerKey(q.kunci_jawaban || ''),
        benar: jenis === 'Esai' ? null : Boolean(det.benar),
        skor: det.skor !== undefined ? det.skor : null,
        skorMaks: Number(q.bobot) || 0,
        catatanKoreksi: jenis === 'Esai' ? (det.catatanKoreksi || '') : '',
        pembahasan: q.pembahasan || ''
      });
    });
  }

  return {
    timestamp: formatDateTimeId(resRow.timestamp),
    ...visible,
    pelanggaranTab: Number(resRow.pelanggaran_tab) || 0,
    statusPengumpulan: resRow.status_pengumpulan || 'Selesai',
    tampilkanPembahasan: visible.allowFullReview || visible.allowPgOnlyReview,
    reviewSoal
  };
}

// =========================================================================
// 3. AUTENTIKASI MULTI-ROLE (SUPER ADMIN & DOSEN) SERTA ISOLASI DATA
// =========================================================================
async function getStoredAdminPassword(supabase) {
  const { data } = await supabase
    .from('konfigurasi_ujian')
    .select('kunci_pengaturan, nilai_pengaturan')
    .in('kunci_pengaturan', ['ADMIN_PASSWORD_HASH', 'ADMIN_PASSWORD_PLAIN']);

  if (Array.isArray(data) && data.length > 0) {
    const hashRow = data.find(r => r && r.kunci_pengaturan === 'ADMIN_PASSWORD_HASH' && r.nilai_pengaturan);
    if (hashRow && hashRow.nilai_pengaturan) {
      const val = String(hashRow.nilai_pengaturan).trim();
      return { value: val, isHashed: val.startsWith('scrypt$'), source: 'db_hash' };
    }
    const plainRow = data.find(r => r && r.kunci_pengaturan === 'ADMIN_PASSWORD_PLAIN' && r.nilai_pengaturan);
    if (plainRow && plainRow.nilai_pengaturan) {
      const val = String(plainRow.nilai_pengaturan);
      return { value: val, isHashed: val.startsWith('scrypt$'), source: 'db_plain' };
    }
  }

  const envPass = String(process.env.ADMIN_PASSWORD || '').trim();
  if (envPass) {
    return { value: envPass, isHashed: envPass.startsWith('scrypt$'), source: 'env' };
  }
  return { value: '', isHashed: false, source: 'none' };
}

function verifyStoredAdminPassword(plainPassword, storedMeta) {
  if (!storedMeta || !storedMeta.value) return false;
  const input = String(plainPassword || '');
  const stored = String(storedMeta.value);
  if (!input) return false;

  if (storedMeta.isHashed || /^[0-9a-f]{64}$/i.test(stored)) {
    return verifyPassword(input, stored);
  }

  // Izinkan plaintext hanya untuk env ADMIN_PASSWORD atau seed warisan DB ADMIN_PASSWORD_PLAIN
  if (storedMeta.source === 'env' || storedMeta.source === 'db_plain') {
    const inputDigest = crypto.createHash('sha256').update(input, 'utf8').digest();
    const storedDigest = crypto.createHash('sha256').update(stored, 'utf8').digest();
    return crypto.timingSafeEqual(inputDigest, storedDigest);
  }

  return false;
}

async function verifyStaffLogin(supabase, identifierInput, passwordInput, clientIp = 'unknown') {
  const idClean = String(identifierInput || '').trim();
  const passClean = String(passwordInput || '');
  const rawIp = String(clientIp || '').trim();
  const ipClean = rawIp && rawIp !== 'unknown' ? rawIp : '';

  if (!passClean) {
    return { success: false, message: 'Password wajib diisi.' };
  }

  const normalizedId = idClean.toLowerCase();
  const isSuperAdminAttempt = !idClean || normalizedId === 'admin' || normalizedId === 'superadmin';

  // 1. Jalur Login Super Administrator (rate limit per-IP agar tidak bisa di-DoS global)
  if (isSuperAdminAttempt) {
    const adminRateKey = ipClean ? `admin:${ipClean}` : 'admin:account';
    const rateCheck = await checkLoginRateLimit(supabase, adminRateKey);
    if (!rateCheck.allowed) {
      return { success: false, message: rateCheck.message };
    }

    const storedMeta = await getStoredAdminPassword(supabase);
    if (storedMeta.source === 'none' || !storedMeta.value) {
      return {
        success: false,
        message: 'Password Super Administrator belum dikonfigurasi. Atur ADMIN_PASSWORD di Environment Variables Vercel.'
      };
    }

    if (!verifyStoredAdminPassword(passClean, storedMeta)) {
      const failInfo = await recordFailedLoginAttempt(supabase, adminRateKey);
      const suffix = failInfo.locked
        ? ' Akses login admin dikunci selama 5 menit karena 5 kali percobaan gagal.'
        : ` (Sisa percobaan: ${failInfo.remaining} kali)`;
      return {
        success: false,
        message: `Password Super Administrator tidak sesuai.${suffix}`
      };
    }

    await clearLoginRateLimit(supabase, adminRateKey);

    // Migrasi otomatis kredensial plaintext/non-scrypt di DB ke ADMIN_PASSWORD_HASH
    if (storedMeta.source === 'db_plain' || (storedMeta.source === 'db_hash' && !storedMeta.isHashed)) {
      const { error: migErr } = await supabase
        .from('konfigurasi_ujian')
        .upsert([{
          kunci_pengaturan: 'ADMIN_PASSWORD_HASH',
          nilai_pengaturan: hashPassword(passClean),
          keterangan: 'Hash Kredensial Administrator CBT',
          updated_at: new Date().toISOString()
        }], { onConflict: 'kunci_pengaturan' });
      if (!migErr) {
        await supabase
          .from('konfigurasi_ujian')
          .delete()
          .eq('kunci_pengaturan', 'ADMIN_PASSWORD_PLAIN');
      }
    }

    const profile = {
      role: 'superadmin',
      isSuperAdmin: true,
      dosenId: null,
      nidn: 'ADMIN',
      nama: 'Super Administrator',
      assignedExamIds: null
    };

    const currentAdminTv = await getAdminTokenVersion(supabase);
    if (Math.random() < 0.05) {
      await cleanupExpiredSecurityLogs(supabase);
    }

    return {
      success: true,
      token: createStaffToken(Object.assign({}, profile, { tokenVersion: currentAdminTv })),
      staffProfile: profile
    };
  }

  // 2. Jalur Login Akun Dosen (berdasarkan NIDN / Username / Email)
  const dosenRateKey = `dosen:${normalizedId}`;
  const rateCheck = await checkLoginRateLimit(supabase, dosenRateKey);
  if (!rateCheck.allowed) {
    return { success: false, message: rateCheck.message };
  }

  const escapedId = escapeIlike(idClean);
  const dosenColsWithTv = 'id, nidn, nama_dosen, email, password, assigned_exam_ids, is_active, token_version';
  const dosenColsBase = 'id, nidn, nama_dosen, email, password, assigned_exam_ids, is_active';

  let [byNidnRes, byEmailRes] = await Promise.all([
    supabase
      .from('master_dosen')
      .select(dosenColsWithTv)
      .ilike('nidn', escapedId)
      .limit(5),
    supabase
      .from('master_dosen')
      .select(dosenColsWithTv)
      .ilike('email', escapedId)
      .limit(5)
  ]);

  let dosenErr = byNidnRes.error || byEmailRes.error;
  if (dosenErr && isMissingOptionalColumnError(dosenErr, ['token_version'])) {
    console.warn('[TOKEN_VERSION WARN]: Kolom master_dosen.token_version belum tersedia. Jalankan migrasi SQL Sub-Fase 5B.');
    [byNidnRes, byEmailRes] = await Promise.all([
      supabase
        .from('master_dosen')
        .select(dosenColsBase)
        .ilike('nidn', escapedId)
        .limit(5),
      supabase
        .from('master_dosen')
        .select(dosenColsBase)
        .ilike('email', escapedId)
        .limit(5)
    ]);
    dosenErr = byNidnRes.error || byEmailRes.error;
  }
  if (dosenErr) {
    return { success: false, message: 'Gagal memeriksa akun dosen: ' + dosenErr.message };
  }

  const dosenRows = [...(byNidnRes.data || []), ...(byEmailRes.data || [])];
  const dosenRow = dosenRows.find(r => {
    const rNidn = String(r.nidn || '').trim().toLowerCase();
    const rEmail = String(r.email || '').trim().toLowerCase();
    return (rNidn && rNidn === normalizedId) || (rEmail && rEmail === normalizedId);
  });

  if (!dosenRow || !verifyPassword(passClean, dosenRow.password)) {
    const failInfo = await recordFailedLoginAttempt(supabase, dosenRateKey);
    const suffix = failInfo.locked
      ? ' Akun dikunci selama 5 menit karena 5 kali percobaan gagal.'
      : ` (Sisa percobaan: ${failInfo.remaining} kali)`;
    return {
      success: false,
      message: `NIDN/Username atau password dosen tidak sesuai.${suffix}`
    };
  }

  if (dosenRow.is_active === false) {
    return {
      success: false,
      message: 'Akun dosen Anda sedang dinonaktifkan. Hubungi Super Administrator.'
    };
  }

  await clearLoginRateLimit(supabase, dosenRateKey);

  // Migrasi otomatis password non-scrypt ke scrypt
  if (!String(dosenRow.password || '').startsWith('scrypt$')) {
    await supabase
      .from('master_dosen')
      .update({ password: hashPassword(passClean) })
      .eq('id', dosenRow.id);
  }

  const rawAssigned = parseJsonSafe(dosenRow.assigned_exam_ids, []);
  const assignedExamIds = Array.isArray(rawAssigned)
    ? rawAssigned.map(id => String(id).trim()).filter(Boolean)
    : [];

  const profile = {
    role: 'dosen',
    isSuperAdmin: false,
    dosenId: String(dosenRow.id),
    nidn: String(dosenRow.nidn || ''),
    nama: String(dosenRow.nama_dosen || 'Dosen Pengampu'),
    assignedExamIds
  };

  const currentDosenTv = normalizeTokenVersion(dosenRow.token_version);
  if (Math.random() < 0.05) {
    await cleanupExpiredSecurityLogs(supabase);
  }

  return {
    success: true,
    token: createStaffToken(Object.assign({}, profile, { tokenVersion: currentDosenTv })),
    staffProfile: profile
  };
}

async function changeStaffPassword(supabase, token, oldPass, newPass) {
  const staffCtx = await requireStaffContext(supabase, token);

  if (!newPass || String(newPass).length < 6) {
    return { success: false, message: 'Password baru minimal 6 karakter.' };
  }

  // Ganti password Dosen
  if (!staffCtx.isSuperAdmin && staffCtx.dosenId) {
    let hasDosenTvCol = true;
    let dosenSelRes = await supabase
      .from('master_dosen')
      .select('id, password, token_version')
      .eq('id', staffCtx.dosenId)
      .limit(1);

    if (dosenSelRes.error && isMissingOptionalColumnError(dosenSelRes.error, ['token_version'])) {
      hasDosenTvCol = false;
      console.warn('[TOKEN_VERSION WARN]: Kolom master_dosen.token_version belum tersedia.');
      dosenSelRes = await supabase
        .from('master_dosen')
        .select('id, password')
        .eq('id', staffCtx.dosenId)
        .limit(1);
    }

    if (dosenSelRes.error) return { success: false, message: dosenSelRes.error.message };
    const rows = dosenSelRes.data;
    if (!rows || rows.length === 0 || !verifyPassword(oldPass, rows[0].password)) {
      return { success: false, message: 'Password lama dosen tidak cocok.' };
    }

    const nextTv = hasDosenTvCol ? normalizeTokenVersion(rows[0].token_version) + 1 : 1;
    const updPayload = {
      password: hashPassword(String(newPass)),
      updated_at: new Date().toISOString()
    };
    if (hasDosenTvCol) {
      updPayload.token_version = nextTv;
    }

    const { error } = await supabase
      .from('master_dosen')
      .update(updPayload)
      .eq('id', staffCtx.dosenId);

    if (error) return { success: false, message: error.message };
    await cleanupExpiredSecurityLogs(supabase);

    const freshToken = createStaffToken({
      role: 'dosen',
      isSuperAdmin: false,
      dosenId: staffCtx.dosenId,
      nidn: staffCtx.nidn,
      nama: staffCtx.nama,
      assignedExamIds: staffCtx.assignedExamIds,
      tokenVersion: nextTv
    });

    return {
      success: true,
      message: hasDosenTvCol
        ? 'Password akun dosen berhasil diperbarui. Seluruh sesi lama otomatis dicabut.'
        : 'Password akun dosen berhasil diperbarui. (Catatan: kolom token_version belum tersedia di DB.)',
      token: freshToken
    };
  }

  // Ganti password Super Admin
  const storedMeta = await getStoredAdminPassword(supabase);
  if (storedMeta.source === 'none' || !storedMeta.value) {
    return { success: false, message: 'Password Super Administrator belum dikonfigurasi di sistem.' };
  }
  if (!verifyStoredAdminPassword(String(oldPass || ''), storedMeta)) {
    return { success: false, message: 'Password lama Super Administrator tidak cocok.' };
  }

  const { error } = await supabase
    .from('konfigurasi_ujian')
    .upsert([{
      kunci_pengaturan: 'ADMIN_PASSWORD_HASH',
      nilai_pengaturan: hashPassword(String(newPass)),
      keterangan: 'Hash Kredensial Administrator CBT',
      updated_at: new Date().toISOString()
    }], { onConflict: 'kunci_pengaturan' });

  if (error) return { success: false, message: error.message };

  await supabase
    .from('konfigurasi_ujian')
    .delete()
    .eq('kunci_pengaturan', 'ADMIN_PASSWORD_PLAIN');

  const nextAdminTv = await bumpAdminTokenVersion(supabase);
  await cleanupExpiredSecurityLogs(supabase);

  const freshToken = createStaffToken({
    role: 'superadmin',
    isSuperAdmin: true,
    dosenId: null,
    nidn: 'ADMIN',
    nama: 'Super Administrator',
    assignedExamIds: null,
    tokenVersion: nextAdminTv
  });

  return {
    success: true,
    message: 'Password Super Administrator berhasil diperbarui. Seluruh sesi lama otomatis dicabut.',
    token: freshToken
  };
}

// =========================================================================
// 3C. FASE 4: CRUD AKUN DOSEN & PENUGASAN MATA KULIAH (SUPER ADMIN ONLY)
// =========================================================================
async function fetchDosenListArray(supabase) {
  const { data, error } = await supabase
    .from('master_dosen')
    .select('id, nidn, nama_dosen, email, assigned_exam_ids, is_active, created_at')
    .order('nama_dosen', { ascending: true });

  if (error) {
    throw new Error('Gagal memuat daftar dosen: ' + error.message);
  }

  return (data || []).map(row => {
    const rawAssigned = parseJsonSafe(row.assigned_exam_ids, []);
    const isActive = row.is_active !== false;
    return {
      id: String(row.id),
      nidn: row.nidn || '',
      namaDosen: row.nama_dosen || '',
      email: row.email || '',
      assignedExamIds: Array.isArray(rawAssigned) ? rawAssigned.map(String) : [],
      isActive,
      status: isActive ? 'AKTIF' : 'NONAKTIF'
    };
  });
}

async function getDosenList(supabase, token) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);

  try {
    const dosenList = await fetchDosenListArray(supabase);
    return { success: true, dosenList };
  } catch (err) {
    return { success: false, message: err.message, dosenList: [] };
  }
}

async function saveDosenAccount(supabase, token, payload) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);

  const p = payload || {};
  const targetId = String(p.id || '').trim();
  const nidn = String(p.nidn || '').trim();
  const namaDosen = String(p.namaDosen || '').trim();
  const hasEmailField = Object.prototype.hasOwnProperty.call(p, 'email');
  const email = hasEmailField ? String(p.email || '').trim() : '';
  const password = String(p.password || '').trim();
  const isActive = p.isActive !== false;
  const assignedExamIds = Array.isArray(p.assignedExamIds)
    ? Array.from(new Set(p.assignedExamIds.map(id => String(id).trim()).filter(Boolean)))
    : [];

  if (!nidn || !namaDosen) {
    return { success: false, message: 'NIDN/Username dan Nama Dosen wajib diisi.' };
  }

  if (['admin', 'superadmin'].includes(nidn.toLowerCase())) {
    return { success: false, message: 'Username "admin" atau "superadmin" dicadangkan untuk sistem.' };
  }

  // Cek duplikasi NIDN
  let dupQuery = supabase
    .from('master_dosen')
    .select('id, nama_dosen')
    .ilike('nidn', escapeIlike(nidn))
    .limit(1);

  if (targetId) {
    dupQuery = dupQuery.neq('id', targetId);
  }

  const { data: dupRows } = await dupQuery;
  if (dupRows && dupRows.length > 0) {
    return { success: false, message: `NIDN/Username "${nidn}" sudah digunakan oleh ${dupRows[0].nama_dosen}.` };
  }

  // Cek duplikasi email (jika diisi)
  if (email) {
    let dupEmailQuery = supabase
      .from('master_dosen')
      .select('id, nama_dosen')
      .ilike('email', escapeIlike(email))
      .limit(1);
    if (targetId) {
      dupEmailQuery = dupEmailQuery.neq('id', targetId);
    }
    const { data: dupEmailRows } = await dupEmailQuery;
    if (dupEmailRows && dupEmailRows.length > 0) {
      return { success: false, message: `Email "${email}" sudah digunakan oleh ${dupEmailRows[0].nama_dosen}.` };
    }
  }

  const nowIso = new Date().toISOString();

  if (targetId) {
    let hasTvCol = true;
    let prevRes = await supabase
      .from('master_dosen')
      .select('is_active, token_version')
      .eq('id', targetId)
      .limit(1);

    if (prevRes.error && isMissingOptionalColumnError(prevRes.error, ['token_version'])) {
      hasTvCol = false;
      console.warn('[TOKEN_VERSION WARN]: Kolom master_dosen.token_version belum tersedia.');
      prevRes = await supabase
        .from('master_dosen')
        .select('is_active')
        .eq('id', targetId)
        .limit(1);
    }
    if (prevRes.error) {
      return { success: false, message: 'Gagal memeriksa data akun dosen: ' + prevRes.error.message };
    }
    const prevRow = prevRes.data && prevRes.data[0] ? prevRes.data[0] : null;

    const updateObj = {
      nidn,
      nama_dosen: namaDosen,
      assigned_exam_ids: assignedExamIds,
      is_active: isActive,
      updated_at: nowIso
    };
    if (hasEmailField) {
      updateObj.email = email || null;
    }
    if (password) {
      if (password.length < 6) {
        return { success: false, message: 'Password baru minimal 6 karakter.' };
      }
      updateObj.password = hashPassword(password);
    }

    const shouldBumpTv = Boolean(password) || !isActive || Boolean(prevRow && prevRow.is_active === false && isActive);
    if (hasTvCol && shouldBumpTv) {
      updateObj.token_version = normalizeTokenVersion(prevRow ? prevRow.token_version : 1) + 1;
    }

    let { error } = await supabase
      .from('master_dosen')
      .update(updateObj)
      .eq('id', targetId);

    if (error && hasTvCol && isMissingOptionalColumnError(error, ['token_version'])) {
      delete updateObj.token_version;
      const retry = await supabase
        .from('master_dosen')
        .update(updateObj)
        .eq('id', targetId);
      error = retry.error;
    }

    if (error) return { success: false, message: 'Gagal memperbarui akun dosen: ' + error.message };
    const dosenList = await fetchDosenListArray(supabase).catch(() => null);
    return {
      success: true,
      message: `Akun dosen "${namaDosen}" berhasil diperbarui.`,
      ...(Array.isArray(dosenList) ? { dosenList } : {})
    };
  }

  if (!password || password.length < 6) {
    return { success: false, message: 'Password wajib diisi minimal 6 karakter untuk akun dosen baru.' };
  }

  const { error } = await supabase
    .from('master_dosen')
    .insert([{
      nidn,
      nama_dosen: namaDosen,
      email: email || null,
      password: hashPassword(password),
      assigned_exam_ids: assignedExamIds,
      is_active: isActive
    }]);

  if (error) return { success: false, message: 'Gagal menambahkan akun dosen: ' + error.message };
  const dosenList = await fetchDosenListArray(supabase).catch(() => null);
  return {
    success: true,
    message: `Akun dosen "${namaDosen}" berhasil ditambahkan.`,
    ...(Array.isArray(dosenList) ? { dosenList } : {})
  };
}

async function deleteDosenAccount(supabase, token, dosenId) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);

  const cleanId = String(dosenId || '').trim();
  if (!cleanId) return { success: false, message: 'ID dosen tidak valid.' };

  const { error } = await supabase
    .from('master_dosen')
    .delete()
    .eq('id', cleanId);

  if (error) return { success: false, message: 'Gagal menghapus akun dosen: ' + error.message };
  const dosenList = await fetchDosenListArray(supabase).catch(() => null);
  return {
    success: true,
    message: 'Akun dosen berhasil dihapus.',
    ...(Array.isArray(dosenList) ? { dosenList } : {})
  };
}

async function saveCbtGuide(supabase, token, htmlInput) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  const rawInput = htmlInput && typeof htmlInput === 'object'
    ? (htmlInput.cbtGuideHtml ?? htmlInput.html ?? '')
    : (htmlInput ?? '');

  const cleanHtml = sanitizeCbtGuideHtmlServer(rawInput);
  const nowIso = new Date().toISOString();

  const { error } = await supabase
    .from('konfigurasi_ujian')
    .upsert([{
      kunci_pengaturan: 'CBT_GUIDE_HTML',
      nilai_pengaturan: 'ACTIVE',
      keterangan: 'Panduan Peserta Halaman Login',
      cbt_guide_html: cleanHtml,
      updated_at: nowIso
    }], { onConflict: 'kunci_pengaturan' });

  if (error) {
    return {
      success: false,
      message: 'Gagal menyimpan petunjuk CBT: ' + error.message
    };
  }

  return {
    success: true,
    message: 'Petunjuk Penggunaan CBT global berhasil disimpan.',
    cbtGuideHtml: cleanHtml
  };
}

// =========================================================================
// HELPER FASE 3: METADATA SOAL (FALLBACK KOLOM OPSIONAL) & DTO PROCTORING
// =========================================================================
async function fetchAllMasterSoalMeta(supabase, filterExamId = null) {
  const buildQuery = (cols) => {
    let q = supabase.from('master_soal').select(cols);
    if (filterExamId) q = q.eq('id_ujian', filterExamId);
    return q.order('id_soal', { ascending: true });
  };

  const baseCols = ['id_soal', 'id_ujian', 'nomor_soal', 'jenis_soal'];
  let optionalCols = ['aktif', 'kelompok_soal', 'ambang_waktu_detik'];
  const maxAttempts = optionalCols.length + 1;
  let lastRes = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const colsStr = [...baseCols, ...optionalCols].join(', ');
    const res = await fetchAllRows(() => buildQuery(colsStr));
    lastRes = res;
    if (!res.error) return res;

    const msg = String(res.error.message || '').toLowerCase();
    const isColError = msg.includes('column') || msg.includes('does not exist');
    if (!isColError || optionalCols.length === 0) return res;

    const missingMatched = optionalCols.filter(c => msg.includes(c.toLowerCase()));
    if (missingMatched.length > 0) {
      optionalCols = optionalCols.filter(c => !missingMatched.includes(c));
    } else {
      optionalCols = optionalCols.slice(0, -1);
    }
  }
  return lastRes || { data: [], error: null };
}

async function fetchExamMapForProctoring(supabase, filterExamId = null) {
  const buildQuery = (cols) => {
    let q = supabase.from('daftar_ujian').select(cols);
    if (filterExamId) q = q.eq('id_ujian', filterExamId);
    return q.order('id_ujian', { ascending: true });
  };

  const fullCols = 'id_ujian, kode_ujian, nama_mapel, durasi_menit, jumlah_soal_tampil, gunakan_kelompok_soal';
  const fallbackCols = 'id_ujian, kode_ujian, nama_mapel, durasi_menit, jumlah_soal_tampil';

  let { data, error } = await buildQuery(fullCols);
  if (error && isMissingOptionalColumnError(error, ['gunakan_kelompok_soal'])) {
    const retry = await buildQuery(fallbackCols);
    data = retry.data;
    error = retry.error;
  }

  const examMap = {};
  (data || []).forEach(row => {
    examMap[row.id_ujian] = {
      idUjian: row.id_ujian,
      kodeUjian: row.kode_ujian || row.id_ujian,
      namaMapel: row.nama_mapel || 'Mata Kuliah',
      durasiMenit: Number(row.durasi_menit) || 60,
      jumlahSoalTampil: Math.max(0, Number(row.jumlah_soal_tampil) || 0),
      gunakanKelompokSoal: Boolean(row.gunakan_kelompok_soal)
    };
  });
  return { examMap, error };
}

function buildQuestionMetaAndCountMaps(soalMetaRows, examMap = {}) {
  const questionMetaMap = {};
  const rawActiveByExam = {};
  const groupSetsByExam = {};
  const standaloneByExam = {};

  (soalMetaRows || []).forEach(row => {
    const k = row.id_ujian || 'UJIAN-01';
    if (row.id_soal) {
      questionMetaMap[row.id_soal] = {
        nomorSoal: Number(row.nomor_soal) || 0,
        jenisSoal: row.jenis_soal || 'Pilihan Ganda',
        ambangWaktuDetik: Math.max(0, Number(row.ambang_waktu_detik) || 0)
      };
    }
    if (row.aktif !== false) {
      rawActiveByExam[k] = (rawActiveByExam[k] || 0) + 1;
      const grpKey = String(row.kelompok_soal || '').trim().toLowerCase();
      if (grpKey) {
        if (!groupSetsByExam[k]) groupSetsByExam[k] = new Set();
        groupSetsByExam[k].add(grpKey);
      } else {
        standaloneByExam[k] = (standaloneByExam[k] || 0) + 1;
      }
    }
  });

  const questionCountMap = {};
  Object.keys(rawActiveByExam).forEach(k => {
    const examObj = examMap[k];
    if (examObj && examObj.gunakanKelompokSoal) {
      const groupCount = groupSetsByExam[k] ? groupSetsByExam[k].size : 0;
      const standaloneCount = standaloneByExam[k] || 0;
      questionCountMap[k] = groupCount + standaloneCount;
    } else {
      questionCountMap[k] = rawActiveByExam[k];
    }
  });

  return { questionCountMap, questionMetaMap };
}

function buildWaitingSessionDto(sess, examMap, questionCountMap) {
  const examObj = examMap[sess.id_ujian] || {};
  const loginMs = sess.waktu_mulai ? new Date(sess.waktu_mulai).getTime() : NaN;
  const waitingSeconds = !Number.isNaN(loginMs)
    ? Math.max(0, Math.floor((Date.now() - loginMs) / 1000))
    : 0;
  const bankCount = Number(questionCountMap[sess.id_ujian] || 0);
  const poolLimit = Number(examObj.jumlahSoalTampil || 0);
  const totalQuestions = poolLimit > 0 && bankCount > 0 ? Math.min(poolLimit, bankCount) : bankCount;

  return {
    sessionId: String(sess.id_sesi || ''),
    studentName: sess.nama_mahasiswa || '-',
    studentNim: sess.nim || '',
    studentClass: sess.kelas || '-',
    examId: String(sess.id_ujian || ''),
    examCode: examObj.kodeUjian || sess.id_ujian || '-',
    examMapel: examObj.namaMapel || 'Mata Kuliah',
    status: 'MENUNGGU_MULAI',
    loginAt: sess.waktu_mulai || null,
    lastHeartbeatAt: sess.last_ping_at || sess.waktu_mulai || null,
    waitingSeconds,
    totalQuestions
  };
}

function buildProctoringSessionDto(sess, examMap, questionCountMap, questionMetaMap = {}) {
  const examObj = examMap[sess.id_ujian] || {};
  const startMs = new Date(sess.waktu_mulai).getTime();
  const baseDurMin = Number(examObj.durasiMenit) || 60;
  const durMin = Number(sess.durasi_menit) || baseDurMin;
  const endMs = !Number.isNaN(startMs) ? startMs + durMin * 60 * 1000 : Date.now();
  const remainingSeconds = Math.max(0, Math.floor((endMs - Date.now()) / 1000));

  const ansObj = parseJsonSafe(sess.jawaban_sementara, {});
  const cleanAnsObj = ansObj && typeof ansObj === 'object' && !Array.isArray(ansObj) ? ansObj : {};
  const answeredCount = Object.values(cleanAnsObj).filter(
    v => v !== null && v !== undefined && String(v).trim() !== ''
  ).length;

  const rawWaktu = parseJsonSafe(sess.waktu_per_soal, {});
  const waktuPerSoal = {};
  if (rawWaktu && typeof rawWaktu === 'object' && !Array.isArray(rawWaktu)) {
    Object.entries(rawWaktu).forEach(([idSoal, secVal]) => {
      const cleanKey = String(idSoal || '').trim();
      if (!cleanKey) return;
      waktuPerSoal[cleanKey] = Math.min(86400, Math.max(0, Math.round(Number(secVal) || 0)));
    });
  }

  // Susun rincian waktu per butir soal (gabungan ID dari waktu_per_soal & jawaban_sementara)
  const allItemIds = Array.from(new Set([...Object.keys(waktuPerSoal), ...Object.keys(cleanAnsObj)]));
  const itemTimings = allItemIds
    .map((idSoal, idx) => {
      const meta = questionMetaMap[idSoal] || {};
      const ansVal = cleanAnsObj[idSoal];
      const isAnswered = ansVal !== null && ansVal !== undefined && String(ansVal).trim() !== '';
      return {
        idSoal,
        nomorSoal: Number(meta.nomorSoal) || idx + 1,
        jenisSoal: meta.jenisSoal || 'Pilihan Ganda',
        ambangWaktuDetik: Math.max(0, Number(meta.ambangWaktuDetik) || 0),
        detik: Number(waktuPerSoal[idSoal]) || 0,
        dijawab: isAnswered,
        jawaban: isAnswered ? String(ansVal) : ''
      };
    })
    .sort((a, b) => a.nomorSoal - b.nomorSoal);

  const rawSnap = parseJsonSafe(sess.assigned_question_ids, null);
  const snapCount = Array.isArray(rawSnap) && rawSnap.length > 0 ? rawSnap.length : 0;
  const bankCount = Number(questionCountMap[sess.id_ujian] || 0);
  const poolLimit = Number(examObj.jumlahSoalTampil || 0);
  const totalQuestions = snapCount > 0
    ? snapCount
    : Math.max(
        1,
        poolLimit > 0 && bankCount > 0 ? Math.min(poolLimit, bankCount) : (bankCount || 1)
      );

  const explicitExtra = sess.extra_minutes !== undefined && sess.extra_minutes !== null
    ? Number(sess.extra_minutes)
    : Math.max(0, durMin - baseDurMin);

  const rawLogs = parseJsonSafe(sess.log_pelanggaran, []);

  return {
    sessionId: String(sess.id_sesi || ''),
    studentName: sess.nama_mahasiswa || '-',
    studentNim: sess.nim || '',
    studentClass: sess.kelas || '-',
    examId: String(sess.id_ujian || ''),
    examCode: examObj.kodeUjian || sess.id_ujian || '-',
    examMapel: examObj.namaMapel || 'Mata Kuliah',
    answeredCount,
    totalQuestions,
    expiresAt: !Number.isNaN(endMs) ? new Date(endMs).toISOString() : null,
    remainingSeconds,
    lastHeartbeatAt: sess.last_ping_at || sess.waktu_mulai || null,
    extraMinutes: Math.max(0, explicitExtra),
    extraTimeReason: sess.extra_time_reason || '',
    violationCount: Number(sess.pelanggaran_tab) || 0,
    violationLogs: Array.isArray(rawLogs) ? rawLogs : [],
    waktuPerSoal,
    itemTimings
  };
}

async function getAdminDashboardData(supabase, token, selectedIdUjian) {
  const staffCtx = await requireStaffContext(supabase, token);

  const { data: examRows, error: examErr } = await supabase
    .from('daftar_ujian')
    .select('*')
    .order('created_at', { ascending: true })
    .order('id_ujian', { ascending: true });

  if (examErr) {
    return { success: false, message: 'Gagal memuat daftar ujian: ' + examErr.message };
  }

  const allExams = (examRows || []).map(mapExamRow);
  const exams = staffCtx.isSuperAdmin
    ? allExams
    : allExams.filter(e => staffCtx.assignedExamIds.includes(e.idUjian));
  const targetExam = exams.find(e => e.idUjian === selectedIdUjian) || exams[0] || null;
  const activeExamId = targetExam ? targetExam.idUjian : '__NO_ASSIGNED_EXAM__';

  const [soalRes, allSoalMetaRes, mhsRes, runningRes, hasilRes, cbtGuideHtml, dosenList, waitingRes] = await Promise.all([
    fetchMasterSoalRows(
      supabase,
      activeExamId,
      'id_soal, id_ujian, nomor_soal, jenis_soal, teks_stimulus, gambar_stimulus_url, teks_soal, gambar_soal_url, pilihan_a, pilihan_b, pilihan_c, pilihan_d, pilihan_e, kunci_jawaban, pembahasan, bobot, ambang_waktu_detik',
      MASTER_SOAL_5C_OPTIONAL_COLS
    ),
    fetchAllMasterSoalMeta(supabase),
    fetchAllRows(() =>
      supabase
        .from('master_mahasiswa')
        .select('id, nama_mahasiswa, kelas, nim')
        .order('nama_mahasiswa', { ascending: true })
        .order('id', { ascending: true })
    ),
    fetchAllRows(() =>
      supabase
        .from('log_sesi_ujian')
        .select('*')
        .eq('status', 'BERLANGSUNG')
        .order('waktu_mulai', { ascending: false })
        .order('id_sesi', { ascending: true })
    ),
    fetchAdminHasilRowsWith5C(supabase, activeExamId),
    getGlobalCbtGuideHtml(supabase),
    staffCtx.isSuperAdmin ? fetchDosenListArray(supabase).catch(() => []) : Promise.resolve([]),

    fetchAllRows(() =>
      supabase
        .from('log_sesi_ujian')
        .select('id_sesi, id_ujian, mahasiswa_id, nim, nama_mahasiswa, kelas, waktu_mulai, last_ping_at, durasi_menit, status')
        .eq('status', 'MENUNGGU_MULAI')
        .order('waktu_mulai', { ascending: false })
        .order('id_sesi', { ascending: true })
    )
  ]);

  if (soalRes.error) {
    return { success: false, message: 'Gagal memuat bank soal: ' + soalRes.error.message };
  }
  if (mhsRes.error) {
    return { success: false, message: 'Gagal memuat data mahasiswa: ' + mhsRes.error.message };
  }
  if (hasilRes.error) {
    return { success: false, message: 'Gagal memuat rekap hasil ujian: ' + hasilRes.error.message };
  }
  if (allSoalMetaRes.error) {
    console.error('[ADMIN SOAL META ERROR]:', allSoalMetaRes.error.message);
  }
  if (runningRes.error) {
    console.error('[ADMIN RUNNING SESSIONS ERROR]:', runningRes.error.message);
  }

  const soalRows = soalRes.data || [];
  const allowedExamIdSet = new Set(exams.map(e => e.idUjian));
  const mhsRows = staffCtx.isSuperAdmin
    ? (mhsRes.data || [])
    : (mhsRes.data || []).filter(s => exams.some(ex => isStudentClassAllowed(s.kelas, ex.namaKelas)));
  const runningSessions = staffCtx.isSuperAdmin
    ? (runningRes.data || [])
    : (runningRes.data || []).filter(s => allowedExamIdSet.has(s.id_ujian));
  const resRows = hasilRes.data || [];

  const examMap = {};
  allExams.forEach(ex => {
    examMap[ex.idUjian] = ex;
  });
  const { questionCountMap, questionMetaMap } = buildQuestionMetaAndCountMaps(
    allSoalMetaRes.data || [],
    examMap
  );

  const questions = soalRows.map(q => ({
    idSoal: q.id_soal,
    idUjian: q.id_ujian,
    nomorSoal: Number(q.nomor_soal),
    jenisSoal: normalizeJenisSoal(q.jenis_soal),
    teksStimulus: q.teks_stimulus || '',
    gambarStimulusUrl: q.gambar_stimulus_url || '',
    teksSoal: q.teks_soal || '',
    gambarSoalUrl: q.gambar_soal_url || '',
    pilihanA: q.pilihan_a || '',
    pilihanB: q.pilihan_b || '',
    pilihanC: q.pilihan_c || '',
    pilihanD: q.pilihan_d || '',
    pilihanE: q.pilihan_e || '',
    kunciJawaban: normalizeAnswerKey(q.kunci_jawaban || ''),
    pembahasan: q.pembahasan || '',
    bobot: Number(q.bobot) || 0,
    ambangWaktuDetik: Math.max(0, Number(q.ambang_waktu_detik) || 0),
    aktif: q.aktif !== false,
    kelompokSoal: q.kelompok_soal || '',
    kodeCpmk: normalizeKodeCpmk(q.kode_cpmk || ''),
    indikatorCpmk: q.indikator_cpmk || '',
    rubrikPenilaian: normalizeRubrikPenilaian(q.rubrik_penilaian),
    panduanKoreksi: q.panduan_koreksi || ''
  }));

  const nowMs = Date.now();
  const ONLINE_HEARTBEAT_TTL_MS = 90 * 1000;
  const activeStudentSessionMap = {};

  runningSessions.forEach(sess => {
    const startMs = new Date(sess.waktu_mulai).getTime();
    const examObj = examMap[sess.id_ujian];
    const durMin = Number(sess.durasi_menit) || (examObj ? examObj.durasiMenit : 60);
    const deadlineMs = startMs + durMin * 60 * 1000;

    if (!Number.isNaN(startMs) && deadlineMs > nowMs) {
      const refPingMs = sess.last_ping_at ? new Date(sess.last_ping_at).getTime() : startMs;
      const isPingRecent = !Number.isNaN(refPingMs) && (nowMs - refPingMs) <= ONLINE_HEARTBEAT_TTL_MS;

      const sessionSummary = {
        idSesi: sess.id_sesi || '',
        idUjian: sess.id_ujian,
        kodeUjian: examObj ? examObj.kodeUjian : (sess.id_ujian || 'UJIAN'),
        namaMapel: examObj ? examObj.namaMapel : 'Ujian Aktif',
        isPingRecent,
        lastPingAt: sess.last_ping_at || sess.waktu_mulai || ''
      };

      const keys = [
        sess.mahasiswa_id ? `ID:${String(sess.mahasiswa_id).trim()}` : null,
        sess.nim ? `NIM:${String(sess.nim).trim().toLowerCase()}` : null,
        sess.nama_mahasiswa ? `NAMA:${String(sess.nama_mahasiswa).trim().toLowerCase()}` : null
      ].filter(Boolean);

      keys.forEach(k => {
        if (!activeStudentSessionMap[k]) {
          activeStudentSessionMap[k] = sessionSummary;
        }
      });
    }
  });

  const hasNimColumn = Array.isArray(mhsRows) && mhsRows.length > 0 &&
    Object.prototype.hasOwnProperty.call(mhsRows[0], 'nim');

  const students = mhsRows.map(s => {
    const candidateKeys = [
      s.id ? `ID:${String(s.id).trim()}` : null,
      s.nim ? `NIM:${String(s.nim).trim().toLowerCase()}` : null,
      s.nama_mahasiswa ? `NAMA:${String(s.nama_mahasiswa).trim().toLowerCase()}` : null
    ].filter(Boolean);

    let activeSess = null;
    for (const k of candidateKeys) {
      if (activeStudentSessionMap[k]) {
        activeSess = activeStudentSessionMap[k];
        break;
      }
    }

    return {
      id: s.id ? String(s.id) : '',
      namaMahasiswa: s.nama_mahasiswa,
      kelas: s.kelas || '-',
      nim: s.nim || '',
      isOnline: Boolean(activeSess && activeSess.isPingRecent),
      hasActiveSession: Boolean(activeSess),
      lastPingAt: activeSess ? activeSess.lastPingAt : '',
      activeIdSesi: activeSess ? activeSess.idSesi : '',
      activeKodeUjian: activeSess ? activeSess.kodeUjian : '',
      activeNamaMapel: activeSess ? activeSess.namaMapel : ''
    };
  });

  const sortedResRows = resRows.slice().sort((a, b) => {
    const tA = new Date(a.timestamp || 0).getTime();
    const tB = new Date(b.timestamp || 0).getTime();
    return tB - tA;
  });

  const results = sortedResRows.map(r => {
    const rawLogs = parseJsonSafe(r.log_pelanggaran, []);
    const detObj = ensurePlainObject(parseJsonSafe(r.detail_jawaban, {}));
    const rekapCpmkObj = ensurePlainObject(parseJsonSafe(r.rekap_cpmk, {}));
    const statusKoreksi = r.status_koreksi || 'SELESAI';
    const hasPg = (Number(r.jumlah_soal_pg) || 0) > 0 || (Number(r.skor_pg_maks) || 0) > 0;
    const hasEsai = (Number(r.jumlah_soal_esai) || 0) > 0 || (Number(r.skor_esai_maks) || 0) > 0;
    const nilaiAkhir = Number(r.nilai_akhir) || 0;
    const hasValidNilaiPg =
      r.nilai_pg !== undefined &&
      r.nilai_pg !== null &&
      String(r.nilai_pg).trim() !== '' &&
      Number.isFinite(Number(r.nilai_pg));
    const nilaiPg = hasPg
      ? (hasValidNilaiPg ? Number(r.nilai_pg) : 0)
      : (hasEsai ? 0 : nilaiAkhir);
    const hasValidNilaiEsai =
      r.nilai_esai !== undefined &&
      r.nilai_esai !== null &&
      String(r.nilai_esai).trim() !== '' &&
      Number.isFinite(Number(r.nilai_esai));
    const nilaiEsai = hasValidNilaiEsai ? Number(r.nilai_esai) : null;
    const grad = evaluateGraduationStatus(
      nilaiAkhir,
      targetExam || { kkm: 70 },
      nilaiPg,
      nilaiEsai,
      hasPg,
      hasEsai,
      statusKoreksi
    );
    return {
      id: r.id || '',
      idUjian: r.id_ujian || activeExamId,
      idSesi: r.id_sesi || '',
      kodeSesi: r.kode_sesi || (targetExam ? targetExam.kodeUjian : ''),
      timestampIso: r.timestamp || '',
      timestamp: formatDateTimeId(r.timestamp),
      mahasiswaId: r.mahasiswa_id || '',
      namaMahasiswa: r.nama_mahasiswa || '-',
      nim: r.nim || '',
      kelas: r.kelas || '-',
      nilaiAkhir,
      totalBenar: Number(r.total_benar) || 0,
      totalSalah: Number(r.total_salah) || 0,
      skorPg: Number(r.skor_pg) || 0,
      skorPgMaks: Number(r.skor_pg_maks) || 0,
      nilaiPg,
      skorEsai: Number(r.skor_esai) || 0,
      skorEsaiMaks: Number(r.skor_esai_maks) || 0,
      nilaiEsai,
      jumlahSoalPg: Number(r.jumlah_soal_pg) || 0,
      jumlahSoalEsai: Number(r.jumlah_soal_esai) || 0,
      esaiSudahDikoreksi: Number(r.esai_sudah_dikoreksi) || 0,
      statusKoreksi,
      dikoreksiOleh: r.dikoreksi_oleh || '',
      dikoreksiPada: r.dikoreksi_pada ? formatDateTimeId(r.dikoreksi_pada) : '',
      statusKelulusan: grad.statusKelulusan,
      alasanKelulusan: grad.alasanKelulusan,
      rekapCpmk: rekapCpmkObj,
      pelanggaranTab: Number(r.pelanggaran_tab) || 0,
      logPelanggaran: Array.isArray(rawLogs) ? rawLogs : [],
      statusPengumpulan: r.status_pengumpulan || 'Selesai',
      detailJawaban: detObj,
      waktuPerSoal: normalizeWaktuPerSoalMap(r.waktu_per_soal)
    };
  });

  const proctoringSessions = runningSessions.map(sess =>
    buildProctoringSessionDto(sess, examMap, questionCountMap, questionMetaMap)
  );

  if (waitingRes.error) {
    console.error('[ADMIN WAITING SESSIONS ERROR]:', waitingRes.error.message);
  }
  const waitingRawRows = waitingRes.error
    ? []
    : (staffCtx.isSuperAdmin
        ? (waitingRes.data || [])
        : (waitingRes.data || []).filter(s => allowedExamIdSet.has(s.id_ujian)));
  const waitingSessions = waitingRawRows.map(sess =>
    buildWaitingSessionDto(sess, examMap, questionCountMap)
  );

  const analysis = computeItemAnalysis(questions, sortedResRows);
  const cpmkAnalysis = computeCpmkAnalysis(questions, sortedResRows, targetExam || { kkm: 70 });

  return {
    success: true,
    staffProfile: {
      role: staffCtx.role,
      isSuperAdmin: staffCtx.isSuperAdmin,
      dosenId: staffCtx.dosenId,
      nidn: staffCtx.nidn,
      nama: staffCtx.nama,
      assignedExamIds: staffCtx.assignedExamIds
    },
    dosenList: Array.isArray(dosenList) ? dosenList : [],
    exams,
    activeExamId,
    config: targetExam || {},
    cbtGuideHtml,
    questions,
    students,
    hasNimColumn,
    results,
    proctoringSessions,
    waitingSessions,
    waitingCount: waitingSessions.length,
    analysis,
    cpmkAnalysis
  };
}

// =========================================================================
// 3B. FASE 3: ENDPOINT LIVE PROCTORING & TAMBAH WAKTU EKSTRA PER PESERTA
// =========================================================================
async function getLiveProctoringSessions(supabase, token, idUjianFilter) {
  const staffCtx = await requireStaffContext(supabase, token);
  const cleanExamFilter = String(idUjianFilter || '').trim();
  if (cleanExamFilter) {
    assertExamAccess(staffCtx, cleanExamFilter);
  }

  const [examsRes, soalMetaRes, sessionsRes, waitingRes] = await Promise.all([
    fetchExamMapForProctoring(supabase, cleanExamFilter || null),
    fetchAllMasterSoalMeta(supabase, cleanExamFilter || null),
    fetchAllRows(() => {
      let q = supabase
        .from('log_sesi_ujian')
        .select('*')
        .eq('status', 'BERLANGSUNG');
      if (cleanExamFilter) {
        q = q.eq('id_ujian', cleanExamFilter);
      }
      return q.order('waktu_mulai', { ascending: false }).order('id_sesi', { ascending: true });
    }),
    fetchAllRows(() => {
      let q = supabase
        .from('log_sesi_ujian')
        .select('id_sesi, id_ujian, mahasiswa_id, nim, nama_mahasiswa, kelas, waktu_mulai, last_ping_at, durasi_menit, status')
        .eq('status', 'MENUNGGU_MULAI');
      if (cleanExamFilter) {
        q = q.eq('id_ujian', cleanExamFilter);
      }
      return q.order('waktu_mulai', { ascending: false }).order('id_sesi', { ascending: true });
    })
  ]);

  if (sessionsRes.error) {
    return {
      success: false,
      message: 'Gagal memuat sesi aktif peserta: ' + sessionsRes.error.message,
      sessions: [],
      waitingSessions: [],
      waitingCount: 0
    };
  }

  if (waitingRes.error) {
    console.error('[PROCTORING WAITING ERROR]:', waitingRes.error.message);
  }

  if (examsRes.error) {
    console.error('[PROCTORING EXAMS ERROR]:', examsRes.error.message);
  }
  const examMap = examsRes.examMap || {};
  const { questionCountMap, questionMetaMap } = buildQuestionMetaAndCountMaps(
    soalMetaRes.data || [],
    examMap
  );

  const scopedSessions = staffCtx.isSuperAdmin
    ? (sessionsRes.data || [])
    : (sessionsRes.data || []).filter(s => staffCtx.assignedExamIds.includes(String(s.id_ujian || '')));

  const scopedWaiting = waitingRes.error
    ? []
    : (staffCtx.isSuperAdmin
        ? (waitingRes.data || [])
        : (waitingRes.data || []).filter(s => staffCtx.assignedExamIds.includes(String(s.id_ujian || ''))));

  const sessions = scopedSessions.map(sess =>
    buildProctoringSessionDto(sess, examMap, questionCountMap, questionMetaMap)
  );

  const waitingSessions = scopedWaiting.map(sess =>
    buildWaitingSessionDto(sess, examMap, questionCountMap)
  );

  return {
    success: true,
    sessions,
    waitingSessions,
    waitingCount: waitingSessions.length,
    serverTime: new Date().toISOString()
  };
}

async function addExtraTimeToSession(supabase, token, idSesi, extraMinutesInput, reasonInput) {
  const staffCtx = await requireStaffContext(supabase, token);

  const cleanId = String(idSesi || '').trim();
  const extraMinutes = parseInt(extraMinutesInput, 10);
  const reason = String(reasonInput || '').trim();

  if (!cleanId) {
    return { success: false, message: 'ID sesi peserta tidak valid.' };
  }
  if (!Number.isFinite(extraMinutes) || extraMinutes < 1 || extraMinutes > 180) {
    return { success: false, message: 'Durasi tambahan harus antara 1 hingga 180 menit.' };
  }

  const { data: sessions, error: fetchErr } = await supabase
    .from('log_sesi_ujian')
    .select('*')
    .eq('id_sesi', cleanId)
    .limit(1);

  if (fetchErr || !sessions || sessions.length === 0) {
    return { success: false, message: 'Sesi ujian peserta tidak ditemukan atau sudah dihapus.' };
  }

  const sess = sessions[0];
  assertExamAccess(staffCtx, sess.id_ujian);
  if (sess.status === 'SELESAI') {
    return { success: false, message: 'Sesi ujian ini sudah selesai dan dikumpulkan.' };
  }

  if (sess.status === 'MENUNGGU_MULAI') {
    return {
      success: false,
      message: 'Peserta belum memulai ujian. Waktu ekstra hanya dapat ditambahkan setelah ujian berlangsung.'
    };
  }

  const { examMap: singleExamMap, error: examFetchErr } = await fetchExamMapForProctoring(supabase, sess.id_ujian);
  if (examFetchErr) {
    console.error('[EXTRA TIME EXAM ERROR]:', examFetchErr.message);
  }
  const examObj = singleExamMap[sess.id_ujian] || {
    idUjian: sess.id_ujian,
    kodeUjian: sess.id_ujian,
    namaMapel: 'Mata Kuliah',
    durasiMenit: 60,
    jumlahSoalTampil: 0,
    gunakanKelompokSoal: false
  };
  const baseExamDur = Number(examObj.durasiMenit) || 60;
  const currentDur = Number(sess.durasi_menit) || baseExamDur;
  const startMs = new Date(sess.waktu_mulai).getTime();
  const nowMs = Date.now();

  let newDurasiMenit = currentDur + extraMinutes;
  if (!Number.isNaN(startMs)) {
    const currentEndMs = startMs + currentDur * 60 * 1000;
    const effectiveBaseMs = Math.max(nowMs, currentEndMs);
    const targetEndMs = effectiveBaseMs + extraMinutes * 60 * 1000;
    newDurasiMenit = Math.ceil((targetEndMs - startMs) / 60000);
  }

  const prevExtra = sess.extra_minutes !== undefined && sess.extra_minutes !== null
    ? Number(sess.extra_minutes)
    : Math.max(0, currentDur - baseExamDur);
  const totalExtraMinutes = prevExtra + extraMinutes;
  const finalReason = reason || sess.extra_time_reason || '';

  // Update dengan guard status='BERLANGSUNG' dan fallback kolom opsional
  let updateResult = await supabase
    .from('log_sesi_ujian')
    .update({
      durasi_menit: newDurasiMenit,
      extra_minutes: totalExtraMinutes,
      extra_time_reason: finalReason
    })
    .eq('id_sesi', cleanId)
    .eq('status', 'BERLANGSUNG')
    .select('*')
    .limit(1);

  if (updateResult.error) {
    const errMsg = String(updateResult.error.message || '').toLowerCase();
    if (errMsg.includes('extra_minutes') || errMsg.includes('extra_time_reason') || errMsg.includes('column')) {
      updateResult = await supabase
        .from('log_sesi_ujian')
        .update({ durasi_menit: newDurasiMenit })
        .eq('id_sesi', cleanId)
        .eq('status', 'BERLANGSUNG')
        .select('*')
        .limit(1);
    }
  }

  if (updateResult.error) {
    return {
      success: false,
      message: 'Gagal memperbarui waktu ujian peserta: ' + updateResult.error.message
    };
  }

  if (!Array.isArray(updateResult.data) || updateResult.data.length === 0) {
    return {
      success: false,
      message: 'Sesi ujian peserta baru saja berakhir atau telah dikumpulkan.'
    };
  }

  const updatedRow = updateResult.data[0];
  const { data: soalMetaRows } = await fetchAllMasterSoalMeta(supabase, sess.id_ujian);

  const examMap = { [sess.id_ujian]: examObj };
  const { questionCountMap, questionMetaMap } = buildQuestionMetaAndCountMaps(
    soalMetaRows || [],
    examMap
  );

  const sessionDto = buildProctoringSessionDto(
    {
      ...updatedRow,
      extra_minutes: totalExtraMinutes,
      extra_time_reason: finalReason
    },
    examMap,
    questionCountMap,
    questionMetaMap
  );

  return {
    success: true,
    message: `Berhasil menambahkan +${extraMinutes} menit untuk ${sess.nama_mahasiswa}.`,
    session: sessionDto
  };
}

// =========================================================================
// 4. MANAJEMEN DAFTAR UJIAN / MATA KULIAH
// =========================================================================
function extractOptionalExamFields(p) {
  const opt = {};
  if (Object.prototype.hasOwnProperty.call(p, 'gunakanKelompokSoal')) {
    const val = p.gunakanKelompokSoal;
    opt.gunakan_kelompok_soal =
      val === true ||
      String(val ?? '').trim().toUpperCase() === 'YA' ||
      String(val ?? '').trim().toLowerCase() === 'true';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'maxPelanggaranTab')) {
    opt.max_pelanggaran_tab = Math.max(0, Number(p.maxPelanggaranTab) || 0);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'aksiPelanggaranTab')) {
    opt.aksi_pelanggaran_tab = p.aksiPelanggaranTab === 'AUTO_SUBMIT' ? 'AUTO_SUBMIT' : 'PERINGATAN';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'wajibFullscreen')) {
    const val = p.wajibFullscreen;
    opt.wajib_fullscreen = val === true || String(val ?? '').trim().toUpperCase() === 'YA' || String(val ?? '').trim().toLowerCase() === 'true';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'modePenilaianPgk')) {
    opt.mode_penilaian_pgk = p.modePenilaianPgk === 'PARTIAL_CORRECT' ? 'PARTIAL_CORRECT' : 'ALL_OR_NOTHING';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'modePenilaianCampuran')) {
    opt.mode_penilaian_campuran = normalizeMixedGradingMode(p.modePenilaianCampuran);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'bobotPgPersen')) {
    opt.bobot_pg_persen = normalizePercentageValue(p.bobotPgPersen, 60);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'bobotEsaiPersen')) {
    opt.bobot_esai_persen = normalizePercentageValue(p.bobotEsaiPersen, 40);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'minNilaiPg')) {
    opt.min_nilai_pg = normalizePercentageValue(p.minNilaiPg, 0);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'minNilaiEsai')) {
    opt.min_nilai_esai = normalizePercentageValue(p.minNilaiEsai, 0);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'kebijakanRilisNilai')) {
    opt.kebijakan_rilis_nilai = normalizeReleasePolicy(p.kebijakanRilisNilai);
  }
  return opt;
}

function isMissingOptionalColumnError(error, colNames) {
  if (!error) return false;
  const msg = String(error.message || '').toLowerCase();
  if (!msg.includes('column') && !msg.includes('does not exist')) return false;
  return colNames.some(col => msg.includes(col.toLowerCase()));
}

async function createNewExam(supabase, token, payload) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  const p = payload || {};
  const namaMapel = String(p.namaMapel || '').trim();
  const kodeUjian = String(p.kodeUjian || '').trim().toUpperCase();

  if (!namaMapel || !kodeUjian) {
    return { success: false, message: 'Nama Mata Kuliah dan Kode Ujian wajib diisi.' };
  }

  const waktuBuka = normalizeTimestampOrNull(p.waktuBuka);
  const waktuTutup = normalizeTimestampOrNull(p.waktuTutup);
  if (waktuBuka && waktuTutup && new Date(waktuTutup) <= new Date(waktuBuka)) {
    return { success: false, message: 'Waktu tutup ujian harus lebih akhir daripada waktu buka.' };
  }

  const { data: dup } = await supabase
    .from('daftar_ujian')
    .select('id_ujian')
    .ilike('kode_ujian', escapeIlike(kodeUjian))
    .limit(1);

  if (dup && dup.length > 0) {
    return { success: false, message: `Kode Ujian "${kodeUjian}" sudah digunakan oleh mata kuliah lain.` };
  }

  const newIdUjian = generateRandomId('UJIAN');
  const baseRow = {
    id_ujian: newIdUjian,
    kode_ujian: kodeUjian,
    jenis_ujian: String(p.jenisUjian || 'Ujian Tengah Semester').trim(),
    nama_mapel: namaMapel,
    nama_universitas: String(p.namaUniversitas || 'Universitas').trim(),
    nama_kelas: String(p.namaKelas || 'Semua Kelas').trim(),
    durasi_menit: Math.max(1, Number(p.durasiMenit) || 60),
    status_ujian: p.statusUjian === 'DITUTUP' ? 'DITUTUP' : 'AKTIF',
    waktu_buka: waktuBuka,
    waktu_tutup: waktuTutup,
    tampilkan_pembahasan: p.tampilkanPembahasan === 'YA' ? 'YA' : 'TIDAK',
    acak_soal: Boolean(p.acakSoal),
    acak_opsi: Boolean(p.acakOpsi),
    jumlah_soal_tampil: Math.max(0, Number(p.jumlahSoalTampil) || 0),
    kkm: normalizeKkmValue(p.kkm, 70)
  };

  const optionalFields = extractOptionalExamFields(p);
  const gradingCheckCreate = validateMixedGradingFields(optionalFields, null);
  if (!gradingCheckCreate.valid) {
    return { success: false, message: gradingCheckCreate.message };
  }
  const hasOptional = Object.keys(optionalFields).length > 0;
  let usedRow = hasOptional ? Object.assign({}, baseRow, optionalFields) : baseRow;
  let { error } = await supabase.from('daftar_ujian').insert([usedRow]);
  let optionalSkipped = false;

  if (error && hasOptional && isMissingOptionalColumnError(error, Object.keys(optionalFields))) {
    usedRow = baseRow;
    const retry = await supabase.from('daftar_ujian').insert([baseRow]);
    error = retry.error;
    optionalSkipped = true;
  }

  if (error) {
    return { success: false, message: 'Gagal membuat mata kuliah baru: ' + error.message };
  }

  const note = optionalSkipped
    ? ' (Catatan: sebagian kolom pengaturan lanjutan belum tersedia di schema database.)'
    : '';
  return {
    success: true,
    message: `Mata kuliah "${namaMapel}" (${kodeUjian}) berhasil ditambahkan.${note}`,
    exam: mapExamRow(usedRow)
  };
}

async function deleteExam(supabase, token, idUjian) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  if (!idUjian) return { success: false, message: 'ID Ujian tidak valid.' };

  const { data: allExams } = await supabase.from('daftar_ujian').select('id_ujian').limit(2);
  if (!allExams || allExams.length <= 1) {
    return { success: false, message: 'Minimal harus tersisa 1 paket mata kuliah di dalam sistem.' };
  }

  const childDeletes = await Promise.all([
    supabase.from('master_soal').delete().eq('id_ujian', idUjian),
    supabase.from('hasil_ujian').delete().eq('id_ujian', idUjian),
    supabase.from('log_sesi_ujian').delete().eq('id_ujian', idUjian)
  ]);
  const childErr = childDeletes.find(r => r && r.error);
  if (childErr) {
    return { success: false, message: 'Gagal menghapus data terkait mata kuliah: ' + childErr.error.message };
  }

  const { error } = await supabase.from('daftar_ujian').delete().eq('id_ujian', idUjian);
  if (error) {
    return { success: false, message: 'Gagal menghapus mata kuliah: ' + error.message };
  }

  // Bersihkan ID mata kuliah yang dihapus dari daftar penugasan dosen (non-fatal)
  try {
    const { data: dosenRows } = await supabase
      .from('master_dosen')
      .select('id, assigned_exam_ids');
    const cleanTarget = String(idUjian).trim();
    const updates = (dosenRows || [])
      .map(d => {
        const assigned = parseJsonSafe(d.assigned_exam_ids, []);
        if (!Array.isArray(assigned) || !assigned.map(String).includes(cleanTarget)) return null;
        return supabase
          .from('master_dosen')
          .update({ assigned_exam_ids: assigned.map(String).filter(id => id !== cleanTarget) })
          .eq('id', d.id);
      })
      .filter(Boolean);
    if (updates.length > 0) await Promise.all(updates);
  } catch (e) {}

  return { success: true, message: 'Paket mata kuliah beserta soal dan rekap terkait berhasil dihapus.' };
}

async function saveExamConfig(supabase, token, payload, idUjianParam) {
  const staffCtx = await requireStaffContext(supabase, token);
  const p = payload || {};
  const targetId = p.idUjian || idUjianParam || 'UJIAN-01';
  assertExamAccess(staffCtx, targetId);
  const kodeUjian = String(p.kodeUjian || p.kodeSesi || '').trim().toUpperCase();

  if (!kodeUjian) {
    return { success: false, message: 'Kode Ujian wajib diisi.' };
  }

  const waktuBuka = normalizeTimestampOrNull(p.waktuBuka);
  const waktuTutup = normalizeTimestampOrNull(p.waktuTutup);
  if (waktuBuka && waktuTutup && new Date(waktuTutup) <= new Date(waktuBuka)) {
    return { success: false, message: 'Waktu tutup ujian harus lebih akhir daripada waktu buka.' };
  }

  const { data: dup } = await supabase
    .from('daftar_ujian')
    .select('id_ujian')
    .ilike('kode_ujian', escapeIlike(kodeUjian))
    .neq('id_ujian', targetId)
    .limit(1);

  if (dup && dup.length > 0) {
    return { success: false, message: `Kode Ujian "${kodeUjian}" sudah digunakan mata kuliah lain.` };
  }

  const baseFields = {
    kode_ujian: kodeUjian,
    jenis_ujian: String(p.jenisUjian || '').trim(),
    nama_mapel: String(p.namaMapel || '').trim(),
    nama_universitas: String(p.namaUniversitas || '').trim(),
    nama_kelas: String(p.namaKelas || '').trim(),
    durasi_menit: Math.max(1, Number(p.durasiMenit) || 60),
    status_ujian: p.statusUjian === 'DITUTUP' ? 'DITUTUP' : 'AKTIF',
    tampilkan_pembahasan: p.tampilkanPembahasan === 'YA' ? 'YA' : 'TIDAK',
    acak_soal: Boolean(p.acakSoal),
    acak_opsi: Boolean(p.acakOpsi),
    jumlah_soal_tampil: Math.max(0, Number(p.jumlahSoalTampil) || 0)
  };

  if (Object.prototype.hasOwnProperty.call(p, 'kkm')) {
    baseFields.kkm = normalizeKkmValue(p.kkm, 70);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'waktuBuka')) {
    baseFields.waktu_buka = waktuBuka;
  }
  if (Object.prototype.hasOwnProperty.call(p, 'waktuTutup')) {
    baseFields.waktu_tutup = waktuTutup;
  }

  const optionalFields = extractOptionalExamFields(p);
  const hasOptional = Object.keys(optionalFields).length > 0;
  if (
    optionalFields.mode_penilaian_campuran !== undefined ||
    optionalFields.bobot_pg_persen !== undefined ||
    optionalFields.bobot_esai_persen !== undefined
  ) {
    const { data: existingMixRows, error: mixErr } = await supabase
      .from('daftar_ujian')
      .select('mode_penilaian_campuran, bobot_pg_persen, bobot_esai_persen')
      .eq('id_ujian', targetId)
      .limit(1);
    const existingMix = (!mixErr && existingMixRows && existingMixRows[0]) ? existingMixRows[0] : null;
    const gradingCheckSave = validateMixedGradingFields(optionalFields, existingMix);
    if (!gradingCheckSave.valid) {
      return { success: false, message: gradingCheckSave.message };
    }
  }

  let { error } = await supabase
    .from('daftar_ujian')
    .update(hasOptional ? Object.assign({}, baseFields, optionalFields) : baseFields)
    .eq('id_ujian', targetId);
  let optionalSkipped = false;

  let skippedReason = '';
  if (error && hasOptional && isMissingOptionalColumnError(error, Object.keys(optionalFields))) {
    skippedReason = String(error.message || '').trim();
    const retry = await supabase
      .from('daftar_ujian')
      .update(baseFields)
      .eq('id_ujian', targetId);
    error = retry.error;
    optionalSkipped = true;
  }

  if (error) {
    return { success: false, message: 'Gagal memperbarui konfigurasi: ' + error.message };
  }

  const note = optionalSkipped
    ? ` (Catatan: sebagian kolom pengaturan lanjutan belum tersedia di schema database. Detail: ${skippedReason})`
    : '';
  return { success: true, message: `Konfigurasi mata kuliah berhasil disimpan.${note}` };
}

// =========================================================================
// 5. MANAJEMEN BANK SOAL (TERISOLASI PER id_ujian)
// =========================================================================
function parseBobotOrDefault(rawVal, fallback = 10) {
  if (rawVal === null || rawVal === undefined || String(rawVal).trim() === '') return fallback;
  const num = Number(rawVal);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function parseAktifFlag(rawVal) {
  if (rawVal === undefined || rawVal === null || rawVal === '') return true;
  if (typeof rawVal === 'boolean') return rawVal;
  const token = String(rawVal).trim().toLowerCase();
  return !['false', '0', 'tidak', 'nonaktif', 'non-aktif', 'non aktif', 'no', 'n', 'off', 'f', 'inactive'].includes(token);
}

function stripFormulaGuardApostrophe(val) {
  return String(val ?? '').replace(/^'([=+\-@])/, '$1');
}

async function saveSingleQuestion(supabase, token, payload, idUjianParam) {
  const staffCtx = await requireStaffContext(supabase, token);
  const p = payload || {};
  const targetIdUjian = p.idUjian || idUjianParam || 'UJIAN-01';
  assertExamAccess(staffCtx, targetIdUjian);
  const isEdit = Boolean(p.idSoal && String(p.idSoal).trim());
  const idSoal = isEdit ? String(p.idSoal).trim() : generateRandomId('SOAL');

  if (isEdit && !staffCtx.isSuperAdmin) {
    const { data: existingQRows, error: ownerErr } = await supabase
      .from('master_soal')
      .select('id_soal, id_ujian')
      .eq('id_soal', idSoal)
      .limit(1);
    if (ownerErr) {
      return { success: false, message: 'Gagal memverifikasi kepemilikan soal: ' + ownerErr.message };
    }
    if (existingQRows && existingQRows.length > 0) {
      const ownerExamId = String(existingQRows[0].id_ujian || '').trim();
      assertExamAccess(staffCtx, ownerExamId);
      if (ownerExamId && ownerExamId !== targetIdUjian) {
        return { success: false, message: 'Akses ditolak: ID soal tersebut terdaftar pada mata kuliah lain.' };
      }
    }
  }

  const normalizedJenis = normalizeJenisSoal(p.jenisSoal);
  const baseRow = {
    id_soal: idSoal,
    id_ujian: targetIdUjian,
    nomor_soal: Number(p.nomorSoal) || 1,
    jenis_soal: normalizedJenis,
    teks_stimulus: String(p.teksStimulus || ''),
    gambar_stimulus_url: String(p.gambarStimulusUrl || '').trim(),
    teks_soal: String(p.teksSoal || '').trim(),
    gambar_soal_url: String(p.gambarSoalUrl || '').trim(),
    pilihan_a: normalizedJenis === 'Esai' ? '' : String(p.pilihanA || '').trim(),
    pilihan_b: normalizedJenis === 'Esai' ? '' : String(p.pilihanB || '').trim(),
    pilihan_c: normalizedJenis === 'Esai' ? '' : String(p.pilihanC || '').trim(),
    pilihan_d: normalizedJenis === 'Esai' ? '' : String(p.pilihanD || '').trim(),
    pilihan_e: normalizedJenis === 'Esai' ? '' : String(p.pilihanE || '').trim(),
    kunci_jawaban: normalizedJenis === 'Esai' ? '' : normalizeAnswerKey(p.kunciJawaban || ''),
    pembahasan: String(p.pembahasan || '').trim(),
    bobot: parseBobotOrDefault(p.bobot, 10),
    ambang_waktu_detik: Math.max(0, parseInt(p.ambangWaktuDetik, 10) || 0)
  };

  const optionalMeta = {};
  if (Object.prototype.hasOwnProperty.call(p, 'aktif')) {
    optionalMeta.aktif = parseAktifFlag(p.aktif);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'kelompokSoal')) {
    optionalMeta.kelompok_soal = String(p.kelompokSoal || '').trim() || '';
  }
  if (Object.prototype.hasOwnProperty.call(p, 'kodeCpmk')) {
    optionalMeta.kode_cpmk = normalizeKodeCpmk(p.kodeCpmk);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'indikatorCpmk')) {
    optionalMeta.indikator_cpmk = String(p.indikatorCpmk || '').trim().slice(0, 500);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'rubrikPenilaian')) {
    optionalMeta.rubrik_penilaian = normalizedJenis === 'Esai'
      ? normalizeRubrikPenilaian(p.rubrikPenilaian)
      : [];
  }
  if (Object.prototype.hasOwnProperty.call(p, 'panduanKoreksi')) {
    optionalMeta.panduan_koreksi = normalizedJenis === 'Esai'
      ? String(p.panduanKoreksi || '').trim().slice(0, 5000)
      : '';
  }

  let upsertPayload = Object.assign({}, baseRow, optionalMeta);
  let remainingOptKeys = Object.keys(optionalMeta);
  const droppedCols = [];
  let error = null;

  for (let attempt = 0; attempt <= remainingOptKeys.length; attempt++) {
    const res = await supabase
      .from('master_soal')
      .upsert([upsertPayload], { onConflict: 'id_soal' });
    error = res.error;
    if (!error) break;

    const msg = String(error.message || '').toLowerCase();
    const isColErr = msg.includes('column') || msg.includes('does not exist');
    if (!isColErr || remainingOptKeys.length === 0) break;

    const matched = remainingOptKeys.filter(k => msg.includes(k.toLowerCase()));
    const toDrop = matched.length > 0 ? matched : [remainingOptKeys[remainingOptKeys.length - 1]];
    toDrop.forEach(k => {
      delete upsertPayload[k];
      droppedCols.push(k);
    });
    remainingOptKeys = remainingOptKeys.filter(k => !toDrop.includes(k));
  }

  if (error) {
    return { success: false, message: 'Gagal menyimpan soal: ' + error.message };
  }

  const note = droppedCols.length > 0
    ? ` (Catatan: kolom [${droppedCols.join(', ')}] belum tersedia di schema master_soal.)`
    : '';
  return {
    success: true,
    message: (isEdit
      ? `Soal Nomor ${baseRow.nomor_soal} berhasil diperbarui.`
      : `Soal Nomor ${baseRow.nomor_soal} berhasil ditambahkan.`) + note
  };
}

async function deleteSingleQuestion(supabase, token, idSoal, idUjianParam) {
  const staffCtx = await requireStaffContext(supabase, token);
  let targetExamId = String(idUjianParam || '').trim();
  if (!targetExamId && !staffCtx.isSuperAdmin) {
    const { data: qRows } = await supabase
      .from('master_soal')
      .select('id_ujian')
      .eq('id_soal', idSoal)
      .limit(1);
    targetExamId = qRows && qRows[0] ? String(qRows[0].id_ujian || '').trim() : '';
  }
  assertExamAccess(staffCtx, targetExamId);
  let query = supabase.from('master_soal').delete().eq('id_soal', idSoal);
  if (idUjianParam) {
    query = query.eq('id_ujian', idUjianParam);
  }
  const { error } = await query;
  if (error) return { success: false, message: error.message };
  return { success: true, message: 'Butir soal berhasil dihapus.' };
}

async function importQuestionsBatch(supabase, token, rows, idUjianParam) {
  const staffCtx = await requireStaffContext(supabase, token);
  const targetIdUjian = idUjianParam || 'UJIAN-01';
  assertExamAccess(staffCtx, targetIdUjian);
  if (!Array.isArray(rows) || rows.length === 0) {
    return { success: false, message: 'Data soal kosong.' };
  }

  const validRows = rows.filter(r => String(r.Teks_Soal || r.teks_soal || '').trim() !== '');
  const anyHasAktif = validRows.some(r => r.Aktif !== undefined || r.aktif !== undefined);
  const anyHasKelompok = validRows.some(r => r.Kelompok_Soal !== undefined || r.kelompok_soal !== undefined);
  const anyHasKodeCpmk = validRows.some(r => r.Kode_CPMK !== undefined || r.kode_cpmk !== undefined);
  const anyHasIndikatorCpmk = validRows.some(r => r.Indikator_CPMK !== undefined || r.indikator_cpmk !== undefined);
  const anyHasRubrik = validRows.some(r => r.Rubrik_Penilaian !== undefined || r.rubrik_penilaian !== undefined);
  const anyHasPanduan = validRows.some(r => r.Panduan_Koreksi !== undefined || r.panduan_koreksi !== undefined);
  const hasOptionalCols = anyHasAktif || anyHasKelompok || anyHasKodeCpmk || anyHasIndikatorCpmk || anyHasRubrik || anyHasPanduan;

  const formattedPairs = validRows.map((r, idx) => {
    const rawId = String(r.ID_Soal || r.id_soal || '').trim();
    const jenisNorm = normalizeJenisSoal(r.Jenis_Soal || r.jenis_soal || 'Pilihan Ganda');
    const base = {
      id_soal: rawId || generateRandomId('SOAL'),
      id_ujian: targetIdUjian,
      nomor_soal: Number(r.Nomor_Soal || r.nomor_soal) || (idx + 1),
      jenis_soal: jenisNorm,
      teks_stimulus: String(r.Teks_Stimulus || r.teks_stimulus || ''),
      gambar_stimulus_url: String(r.Gambar_Stimulus_URL || r.gambar_stimulus_url || '').trim(),
      teks_soal: String(r.Teks_Soal || r.teks_soal || '').trim(),
      gambar_soal_url: String(r.Gambar_Soal_URL || r.gambar_soal_url || '').trim(),
      pilihan_a: jenisNorm === 'Esai' ? '' : String(r.Pilihan_A || r.pilihan_a || '').trim(),
      pilihan_b: jenisNorm === 'Esai' ? '' : String(r.Pilihan_B || r.pilihan_b || '').trim(),
      pilihan_c: jenisNorm === 'Esai' ? '' : String(r.Pilihan_C || r.pilihan_c || '').trim(),
      pilihan_d: jenisNorm === 'Esai' ? '' : String(r.Pilihan_D || r.pilihan_d || '').trim(),
      pilihan_e: jenisNorm === 'Esai' ? '' : String(r.Pilihan_E || r.pilihan_e || '').trim(),
      kunci_jawaban: jenisNorm === 'Esai' ? '' : normalizeAnswerKey(r.Kunci_Jawaban || r.kunci_jawaban || 'A'),
      pembahasan: String(r.Pembahasan || r.pembahasan || '').trim(),
      bobot: parseBobotOrDefault(r.Bobot ?? r.bobot, 10),
      ambang_waktu_detik: Math.max(0, parseInt(r.Ambang_Waktu_Detik || r.ambang_waktu_detik, 10) || 0)
    };

    const withMeta = Object.assign({}, base);
    if (anyHasAktif) {
      withMeta.aktif = parseAktifFlag(r.Aktif !== undefined ? r.Aktif : r.aktif);
    }
    if (anyHasKelompok) {
      withMeta.kelompok_soal = stripFormulaGuardApostrophe(
        String(r.Kelompok_Soal ?? r.kelompok_soal ?? '').trim()
      ).trim() || '';
    }
    if (anyHasKodeCpmk) {
      withMeta.kode_cpmk = normalizeKodeCpmk(
        stripFormulaGuardApostrophe(r.Kode_CPMK !== undefined ? r.Kode_CPMK : r.kode_cpmk)
      );
    }
    if (anyHasIndikatorCpmk) {
      withMeta.indikator_cpmk = stripFormulaGuardApostrophe(
        String(r.Indikator_CPMK ?? r.indikator_cpmk ?? '').trim()
      ).slice(0, 500);
    }
    if (anyHasRubrik) {
      withMeta.rubrik_penilaian = jenisNorm === 'Esai'
        ? normalizeRubrikPenilaian(
            r.Rubrik_Penilaian !== undefined ? r.Rubrik_Penilaian : r.rubrik_penilaian
          )
        : [];
    }
    if (anyHasPanduan) {
      withMeta.panduan_koreksi = jenisNorm === 'Esai'
        ? stripFormulaGuardApostrophe(
            String(r.Panduan_Koreksi ?? r.panduan_koreksi ?? '').trim()
          ).slice(0, 5000)
        : '';
    }

    return { base, withMeta };
  });

  if (formattedPairs.length === 0) {
    return { success: false, message: 'Tidak ada baris soal valid (kolom Teks_Soal kosong).' };
  }

  if (!staffCtx.isSuperAdmin) {
    const explicitIds = Array.from(new Set(
      rows
        .map(r => String(r.ID_Soal || r.id_soal || '').trim())
        .filter(Boolean)
    ));
    const OWNER_CHUNK_SIZE = 200;
    for (let i = 0; i < explicitIds.length; i += OWNER_CHUNK_SIZE) {
      const idChunk = explicitIds.slice(i, i + OWNER_CHUNK_SIZE);
      const { data: existingOwners, error: ownerErr } = await supabase
        .from('master_soal')
        .select('id_soal, id_ujian')
        .in('id_soal', idChunk);
      if (ownerErr) {
        return { success: false, message: 'Gagal memverifikasi kepemilikan ID soal: ' + ownerErr.message };
      }
      const conflict = (existingOwners || []).find(o => {
        const ownerExamId = String(o.id_ujian || '').trim();
        return ownerExamId && ownerExamId !== targetIdUjian;
      });
      if (conflict) {
        return {
          success: false,
          message: `Akses ditolak: ID soal "${conflict.id_soal}" sudah terdaftar pada mata kuliah lain.`
        };
      }
    }
  }

  const droppedCols = new Set();
  const activeOptCols = [];
  if (anyHasAktif) activeOptCols.push('aktif');
  if (anyHasKelompok) activeOptCols.push('kelompok_soal');
  if (anyHasKodeCpmk) activeOptCols.push('kode_cpmk');
  if (anyHasIndikatorCpmk) activeOptCols.push('indikator_cpmk');
  if (anyHasRubrik) activeOptCols.push('rubrik_penilaian');
  if (anyHasPanduan) activeOptCols.push('panduan_koreksi');

  const UPSERT_CHUNK_SIZE = 200;
  for (let i = 0; i < formattedPairs.length; i += UPSERT_CHUNK_SIZE) {
    const slice = formattedPairs.slice(i, i + UPSERT_CHUNK_SIZE);
    let error = null;

    for (let attempt = 0; attempt <= activeOptCols.length; attempt++) {
      const chunk = slice.map(item => {
        const rowObj = Object.assign({}, hasOptionalCols ? item.withMeta : item.base);
        droppedCols.forEach(col => {
          delete rowObj[col];
        });
        return rowObj;
      });
      const res = await supabase
        .from('master_soal')
        .upsert(chunk, { onConflict: 'id_soal' });
      error = res.error;
      if (!error) break;

      const msg = String(error.message || '').toLowerCase();
      const isColErr = msg.includes('column') || msg.includes('does not exist');
      const remaining = activeOptCols.filter(c => !droppedCols.has(c));
      if (!isColErr || remaining.length === 0) break;

      const matched = remaining.filter(c => msg.includes(c.toLowerCase()));
      const toDrop = matched.length > 0 ? matched : [remaining[remaining.length - 1]];
      toDrop.forEach(c => droppedCols.add(c));
    }

    if (error) {
      return { success: false, message: 'Gagal mengimpor soal: ' + error.message };
    }
  }

  const note = droppedCols.size > 0
    ? ` (Catatan: kolom [${Array.from(droppedCols).join(', ')}] belum tersedia di schema master_soal sehingga dilewati.)`
    : '';
  return {
    success: true,
    message: `Berhasil mengimpor ${formattedPairs.length} butir soal ke mata kuliah aktif.${note}`
  };
}

async function deleteQuestionsBatch(supabase, token, selectedIds, deleteAll, idUjianParam) {
  const staffCtx = await requireStaffContext(supabase, token);
  const targetIdUjian = idUjianParam || 'UJIAN-01';
  assertExamAccess(staffCtx, targetIdUjian);

  if (deleteAll) {
    const { error } = await supabase
      .from('master_soal')
      .delete()
      .eq('id_ujian', targetIdUjian);
    if (error) return { success: false, message: error.message };
    return { success: true, message: 'Seluruh soal pada mata kuliah ini berhasil dihapus.' };
  }

  if (!Array.isArray(selectedIds) || selectedIds.length === 0) {
    return { success: false, message: 'Tidak ada soal yang dipilih.' };
  }

  const CHUNK_SIZE = 200;
  for (let i = 0; i < selectedIds.length; i += CHUNK_SIZE) {
    const chunk = selectedIds.slice(i, i + CHUNK_SIZE);
    const { error } = await supabase
      .from('master_soal')
      .delete()
      .eq('id_ujian', targetIdUjian)
      .in('id_soal', chunk);
    if (error) return { success: false, message: error.message };
  }

  return { success: true, message: `${selectedIds.length} butir soal terpilih berhasil dihapus.` };
}

// =========================================================================
// 6. MANAJEMEN AKUN MAHASISWA
// =========================================================================
async function saveStudentAccount(supabase, token, payload) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  const p = payload || {};
  const targetId = String(p.id || p.idMahasiswa || '').trim();
  const originalNama = String(p.originalNamaMahasiswa || '').trim();
  const originalNim = String(p.originalNim || '').trim();
  const nama = String(p.namaMahasiswa || p.nama || '').trim();
  const kelas = String(p.kelas || p.namaKelas || '').trim();
  const nim = String(p.nim || '').trim();
  const password = String(p.password || '');

  if (!nama || !kelas) {
    return { success: false, message: 'Nama lengkap dan kelas mahasiswa wajib diisi.' };
  }

  // Pencarian akun lama hanya untuk mode edit (menghindari penimpaan tak sengaja saat tambah baru)
  let existingRow = null;
  if (targetId) {
    const { data } = await supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, kelas, nim')
      .eq('id', targetId)
      .limit(1);
    if (data && data.length > 0) existingRow = data[0];
  }

  if (!existingRow && originalNim) {
    const { data } = await supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, kelas, nim')
      .ilike('nim', escapeIlike(originalNim))
      .limit(5);
    existingRow = (data || []).find(
      r => String(r.nim || '').trim().toLowerCase() === originalNim.toLowerCase()
    ) || null;
  }

  if (!existingRow && originalNama) {
    const { data } = await supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, kelas, nim')
      .ilike('nama_mahasiswa', escapeIlike(originalNama))
      .limit(5);
    existingRow = (data || []).find(
      r => String(r.nama_mahasiswa || '').trim().toLowerCase() === originalNama.toLowerCase()
    ) || null;
  }

  if (nim) {
    let dupQuery = supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, nim')
      .ilike('nim', escapeIlike(nim))
      .limit(5);

    if (existingRow && existingRow.id !== undefined && existingRow.id !== null) {
      dupQuery = dupQuery.neq('id', existingRow.id);
    }

    const { data: dupRows } = await dupQuery;
    const dupNim = (dupRows || []).find(
      r => String(r.nim || '').trim().toLowerCase() === nim.toLowerCase()
    );
    if (dupNim) {
      return { success: false, message: `NIM "${nim}" sudah terdaftar atas nama ${dupNim.nama_mahasiswa}.` };
    }
  }

  if (existingRow) {
    const updateObj = {
      nama_mahasiswa: nama,
      kelas,
      nim: nim || null
    };
    if (password.trim()) {
      if (password.trim().length < 6) {
        return { success: false, message: 'Password baru mahasiswa minimal 6 karakter.' };
      }
      updateObj.password = hashPassword(password.trim());
    }

    const query = supabase.from('master_mahasiswa').update(updateObj);
    const { error } = existingRow.id !== undefined && existingRow.id !== null
      ? await query.eq('id', existingRow.id)
      : await query.eq('nama_mahasiswa', existingRow.nama_mahasiswa);

    if (error) {
      if (String(error.code || '') === '23505') {
        const isNamaConflict = String(error.message || '').toLowerCase().includes('nama');
        return {
          success: false,
          message: isNamaConflict
            ? `Nama mahasiswa "${nama}" sudah terdaftar di sistem.`
            : `NIM "${nim}" sudah terdaftar di sistem.`
        };
      }
      return { success: false, message: error.message };
    }
    return { success: true, message: `Data akun "${nama}" berhasil diperbarui.` };
  }

  if (password.trim().length < 6) {
    return { success: false, message: 'Password mahasiswa minimal 6 karakter.' };
  }

  const insertObj = {
    nama_mahasiswa: nama,
    kelas,
    nim: nim || null,
    password: hashPassword(password.trim())
  };

  const { error } = await supabase
    .from('master_mahasiswa')
    .insert([insertObj]);

  if (error) {
    if (String(error.code || '') === '23505') {
      return { success: false, message: `NIM "${nim}" sudah terdaftar di sistem.` };
    }
    return { success: false, message: error.message };
  }
  return { success: true, message: `Akun mahasiswa "${nama}" berhasil ditambahkan.` };
}

async function deleteStudentAccount(supabase, token, identifier) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  const cleanId = String(identifier || '').trim();
  if (!cleanId) return { success: false, message: 'Identitas akun tidak valid.' };

  const escaped = escapeIlike(cleanId);
  const lowerClean = cleanId.toLowerCase();
  const isNumericId = /^\d+$/.test(cleanId);
  const isUuidId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanId);
  let match = null;

  if (isNumericId || isUuidId) {
    const { data: byIdRows, error: byIdErr } = await supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, nim')
      .eq('id', isNumericId ? Number(cleanId) : cleanId)
      .limit(1);
    if (byIdErr) return { success: false, message: byIdErr.message };
    if (byIdRows && byIdRows.length > 0) match = byIdRows[0];
  }

  if (!match) {
    const { data: byNimRows, error: byNimErr } = await supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, nim')
      .ilike('nim', escaped)
      .limit(5);
    if (byNimErr) return { success: false, message: byNimErr.message };
    match = (byNimRows || []).find(r =>
      r.nim && String(r.nim).trim().toLowerCase() === lowerClean
    ) || null;
  }

  if (!match) {
    const { data: byNamaRows, error: byNamaErr } = await supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, nim')
      .ilike('nama_mahasiswa', escaped)
      .limit(5);
    if (byNamaErr) return { success: false, message: byNamaErr.message };
    match = (byNamaRows || []).find(r =>
      String(r.nama_mahasiswa || '').trim().toLowerCase() === lowerClean
    ) || null;
  }

  if (!match) {
    return { success: false, message: `Akun mahasiswa "${cleanId}" tidak ditemukan atau sudah dihapus.` };
  }

  const query = supabase.from('master_mahasiswa').delete();
  const { error } = match.id !== undefined && match.id !== null
    ? await query.eq('id', match.id)
    : await query.eq('nama_mahasiswa', match.nama_mahasiswa);

  if (error) return { success: false, message: error.message };
  return { success: true, message: `Akun "${match.nama_mahasiswa}" berhasil dihapus.` };
}

async function importStudentsBatch(supabase, token, rows) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  if (!Array.isArray(rows) || rows.length === 0) {
    return { success: false, message: 'Data mahasiswa dari file Excel kosong.' };
  }

  const { data: existingRows, error: fetchErr } = await fetchAllRows(() =>
    supabase
      .from('master_mahasiswa')
      .select('id, nama_mahasiswa, kelas, nim')
      .order('id', { ascending: true })
  );

  if (fetchErr) {
    return { success: false, message: 'Gagal membaca data mahasiswa: ' + fetchErr.message };
  }

  // Pencocokan dikunci ketat ke NIM saja (tanpa fallback ke nama_mahasiswa)
  const existingByNim = new Map();
  (existingRows || []).forEach(row => {
    const nimKey = String(row.nim || '').trim().toLowerCase();
    if (nimKey && !existingByNim.has(nimKey)) {
      existingByNim.set(nimKey, row);
    }
  });

  const dedupedMap = new Map();
  let skippedNoNim = 0;
  let skippedNoName = 0;
  let duplicateInFile = 0;

  rows.forEach(r => {
    const nama = String(r.Nama_Mahasiswa || r.nama_mahasiswa || '').trim();
    const nim = String(r.NIM || r.nim || '').trim();
    if (!nama) {
      skippedNoName++;
      return;
    }
    if (!nim) {
      skippedNoNim++;
      return;
    }
    const nimKey = nim.toLowerCase();
    if (dedupedMap.has(nimKey)) {
      duplicateInFile++;
    }
    dedupedMap.set(nimKey, {
      nama_mahasiswa: nama,
      kelas: String(r.Kelas || r.kelas || 'Kelas A').trim(),
      nim,
      rawPassword: String(r.Password || r.password || '').trim()
    });
  });

  const dedupedRows = Array.from(dedupedMap.values());
  if (dedupedRows.length === 0) {
    return {
      success: false,
      message: skippedNoNim > 0
        ? `Tidak ada baris mahasiswa valid. ${skippedNoNim} baris dilewati karena kolom NIM wajib terisi.`
        : 'Tidak ada baris mahasiswa valid.'
    };
  }

  const toInsert = [];
  const toUpdate = [];

  dedupedRows.forEach(item => {
    const existingRow = existingByNim.get(item.nim.toLowerCase()) || null;

    if (existingRow) {
      // === [TITIK UBAH OPSI B: jika ingin melewati NIM lama, ganti blok ini dengan `return;`] ===
      const updatePayload = {
        nama_mahasiswa: item.nama_mahasiswa,
        kelas: item.kelas,
        nim: item.nim
      };
      if (item.rawPassword) {
        updatePayload.password = hashPassword(item.rawPassword);
      }
      toUpdate.push({ existingRow, payload: updatePayload });
    } else {
      toInsert.push({
        nama_mahasiswa: item.nama_mahasiswa,
        kelas: item.kelas,
        nim: item.nim,
        password: hashPassword(item.rawPassword || 'mhs123')
      });
    }
  });

  if (toInsert.length > 0) {
    const CHUNK_SIZE = 200;
    for (let i = 0; i < toInsert.length; i += CHUNK_SIZE) {
      const chunk = toInsert.slice(i, i + CHUNK_SIZE);
      const { error: insertErr } = await supabase
        .from('master_mahasiswa')
        .insert(chunk);
      if (insertErr) {
        const isNamaConflict = String(insertErr.message || '').toLowerCase().includes('nama');
        const msg = String(insertErr.code || '') === '23505'
          ? (isNamaConflict
              ? 'Gagal menambahkan akun baru karena terdapat Nama Mahasiswa kembar (terkunci indeks unik nama). Pastikan tidak ada nama ganda atau tinjau indeks idx_master_mahasiswa_nama_unique.'
              : 'Gagal menambahkan akun baru karena terdapat NIM duplikat di database. Silakan muat ulang dan coba lagi.')
          : ('Gagal menambahkan akun baru: ' + insertErr.message);
        return { success: false, message: msg };
      }
    }
  }

  if (toUpdate.length > 0) {
    const UPDATE_CHUNK_SIZE = 25;
    for (let i = 0; i < toUpdate.length; i += UPDATE_CHUNK_SIZE) {
      const chunk = toUpdate.slice(i, i + UPDATE_CHUNK_SIZE);
      const updateResults = await Promise.all(
        chunk.map(({ existingRow, payload }) => {
          const query = supabase.from('master_mahasiswa').update(payload);
          return existingRow.id !== undefined && existingRow.id !== null
            ? query.eq('id', existingRow.id)
            : query.eq('nim', existingRow.nim);
        })
      );
      const failedUpdate = updateResults.find(res => res && res.error);
      if (failedUpdate) {
        const errCode = String(failedUpdate.error.code || '');
        const isNamaConflict = String(failedUpdate.error.message || '').toLowerCase().includes('nama');
        const msg = errCode === '23505'
          ? (isNamaConflict
              ? 'Gagal memperbarui akun lama karena terdapat Nama Mahasiswa kembar (terkunci indeks unik nama). Pastikan tidak ada nama ganda atau tinjau indeks idx_master_mahasiswa_nama_unique.'
              : 'Gagal memperbarui akun lama karena terdapat NIM duplikat di database.')
          : ('Gagal memperbarui akun lama: ' + failedUpdate.error.message);
        return { success: false, message: msg };
      }
    }
  }

  const extraNotes = [];
  if (skippedNoNim > 0) extraNotes.push(`${skippedNoNim} tanpa NIM dilewati`);
  if (duplicateInFile > 0) extraNotes.push(`${duplicateInFile} duplikat NIM di file digabung`);
  const suffix = extraNotes.length > 0 ? ` [${extraNotes.join(', ')}]` : '';

  return {
    success: true,
    message: `Berhasil mengimpor ${dedupedRows.length} akun mahasiswa (${toInsert.length} baru, ${toUpdate.length} diperbarui).${suffix}`
  };
}

async function deleteStudentsBatch(supabase, token, selectedTargets, deleteAll) {
  const staffCtx = await requireStaffContext(supabase, token);
  requireSuperAdmin(staffCtx);
  if (deleteAll) {
    const { error } = await supabase
      .from('master_mahasiswa')
      .delete()
      .neq('nama_mahasiswa', '');
    if (error) return { success: false, message: error.message };
    return { success: true, message: 'Seluruh akun mahasiswa berhasil dihapus.' };
  }

  if (!Array.isArray(selectedTargets) || selectedTargets.length === 0) {
    return { success: false, message: 'Tidak ada akun mahasiswa yang dipilih.' };
  }

  const ids = [];
  const nims = [];
  const names = [];

  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  selectedTargets.forEach(item => {
    if (item && typeof item === 'object') {
      if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
        const sId = String(item.id).trim();
        ids.push(/^\d+$/.test(sId) ? Number(sId) : sId);
      } else if (item.nim && String(item.nim).trim() !== '') {
        nims.push(String(item.nim).trim());
      } else if (item.namaMahasiswa && String(item.namaMahasiswa).trim() !== '') {
        names.push(String(item.namaMahasiswa).trim());
      }
    } else if (typeof item === 'number') {
      ids.push(item);
    } else if (typeof item === 'string' && item.trim() !== '') {
      const str = item.trim();
      if (uuidRe.test(str)) {
        ids.push(str);
      } else {
        names.push(str);
      }
    }
  });

  if (ids.length === 0 && nims.length === 0 && names.length === 0) {
    return { success: false, message: 'Tidak ada identitas akun mahasiswa yang valid untuk dihapus.' };
  }

  const CHUNK_SIZE = 200;
  const tasks = [];
  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    tasks.push(supabase.from('master_mahasiswa').delete().in('id', ids.slice(i, i + CHUNK_SIZE)).select('id'));
  }
  for (let i = 0; i < nims.length; i += CHUNK_SIZE) {
    tasks.push(supabase.from('master_mahasiswa').delete().in('nim', nims.slice(i, i + CHUNK_SIZE)).select('id'));
  }
  for (let i = 0; i < names.length; i += CHUNK_SIZE) {
    tasks.push(supabase.from('master_mahasiswa').delete().in('nama_mahasiswa', names.slice(i, i + CHUNK_SIZE)).select('id'));
  }

  const results = await Promise.all(tasks);
  const failed = results.find(r => r && r.error);
  if (failed) return { success: false, message: failed.error.message };

  const deletedIdSet = new Set();
  results.forEach(r => {
    (Array.isArray(r?.data) ? r.data : []).forEach(row => {
      if (row && row.id !== undefined && row.id !== null) deletedIdSet.add(String(row.id));
    });
  });

  if (deletedIdSet.size === 0) {
    return {
      success: false,
      message: 'Tidak ada akun mahasiswa yang cocok untuk dihapus. Silakan muat ulang halaman.'
    };
  }

  return { success: true, message: `${deletedIdSet.size} akun mahasiswa terpilih berhasil dihapus.` };
}

async function resetStudentSession(supabase, token, idSesi) {
  const staffCtx = await requireStaffContext(supabase, token);
  const cleanId = String(idSesi || '').trim();
  if (!cleanId) {
    return { success: false, message: 'ID sesi ujian tidak valid.' };
  }

  const { data: sessions, error: fetchErr } = await supabase
    .from('log_sesi_ujian')
    .select('id_sesi, id_ujian, nama_mahasiswa, status')
    .eq('id_sesi', cleanId)
    .limit(1);

  if (fetchErr || !sessions || sessions.length === 0) {
    return { success: false, message: 'Sesi ujian aktif tidak ditemukan atau sudah berakhir.' };
  }

  const sess = sessions[0];
  assertExamAccess(staffCtx, sess.id_ujian);
  if (sess.status === 'SELESAI') {
    return { success: false, message: 'Sesi ini sudah selesai dan dikumpulkan.' };
  }

  const { data: deletedRows, error: delErr } = await supabase
    .from('log_sesi_ujian')
    .delete()
    .eq('id_sesi', cleanId)
    .in('status', ['BERLANGSUNG', 'MENUNGGU_MULAI'])
    .select('id_sesi');

  if (delErr) {
    return { success: false, message: 'Gagal mereset sesi: ' + delErr.message };
  }
  if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
    return { success: false, message: 'Sesi ini baru saja selesai atau telah direset sebelumnya.' };
  }

  return {
    success: true,
    message: `Sesi aktif milik "${sess.nama_mahasiswa}" berhasil direset. Peserta dapat login ulang untuk memulai sesi baru.`
  };
}

async function forceSubmitStudentSession(supabase, token, idSesi) {
  const staffCtx = await requireStaffContext(supabase, token);
  const cleanId = String(idSesi || '').trim();
  if (!cleanId) {
    return { success: false, message: 'ID sesi ujian tidak valid.' };
  }

  const { data: sessions, error: fetchErr } = await supabase
    .from('log_sesi_ujian')
    .select('*')
    .eq('id_sesi', cleanId)
    .limit(1);

  if (fetchErr || !sessions || sessions.length === 0) {
    return { success: false, message: 'Sesi ujian tidak ditemukan.' };
  }

  const sess = sessions[0];
  assertExamAccess(staffCtx, sess.id_ujian);
  if (sess.status === 'MENUNGGU_MULAI') {
    return {
      success: false,
      message: 'Peserta belum memulai ujian. Gunakan Reset Sesi jika ingin menghapus sesi menunggu ini.'
    };
  }
  if (sess.status === 'SELESAI') {
    return {
      success: false,
      message: 'Sesi ujian ini sudah selesai dan dikumpulkan.'
    };
  }
  const { data: exams } = await supabase
    .from('daftar_ujian')
    .select('*')
    .eq('id_ujian', sess.id_ujian)
    .limit(1);

  const examInfo = exams && exams.length > 0
    ? mapExamRow(exams[0])
    : {
        idUjian: sess.id_ujian,
        kodeUjian: sess.id_ujian || 'UJIAN',
        namaMapel: 'Mata Kuliah',
        durasiMenit: Number(sess.durasi_menit) || 60,
        tampilkanPembahasan: 'TIDAK',
        acakSoal: false,
        acakOpsi: false,
        jumlahSoalTampil: 0,
        gunakanKelompokSoal: false,
        modePenilaianCampuran: 'PROPORTIONAL_WEIGHT',
        bobotPgPersen: 60,
        bobotEsaiPersen: 40,
        minNilaiPg: 0,
        minNilaiEsai: 0,
        kebijakanRilisNilai: 'PENDING_LOCK',
        kkm: 70
      };

  const summary = await finalizeSessionSubmission(
    supabase,
    sess,
    examInfo,
    {},
    true,
    'Dihentikan Pengawas (Force Submit)'
  );

  const finishMsg = summary.statusKoreksi && summary.statusKoreksi !== 'SELESAI'
    ? `Ujian "${sess.nama_mahasiswa}" berhasil dihentikan paksa (menunggu koreksi manual esai).`
    : `Ujian "${sess.nama_mahasiswa}" berhasil dihentikan paksa dengan nilai akhir ${summary.nilaiAkhir}.`;

  return {
    success: true,
    message: finishMsg
  };
}

// =========================================================================
// 6B. SUB-FASE 5C: KOREKSI MANUAL ESAI BERBASIS RUBRIK & REKALKULASI CPMK
// =========================================================================
async function gradeEssaySubmission(supabase, token, payload) {
  const staffCtx = await requireStaffContext(supabase, token);
  const p = payload || {};
  const resultId = p.resultId !== undefined && p.resultId !== null ? String(p.resultId).trim() : '';
  const idSesi = String(p.idSesi || '').trim();
  const gradesMap = ensurePlainObject(p.grades);

  if (!resultId && !idSesi) {
    return { success: false, message: 'ID hasil atau ID sesi peserta wajib disertakan.' };
  }
  if (Object.keys(gradesMap).length === 0) {
    return { success: false, message: 'Belum ada nilai koreksi esai yang dikirim.' };
  }

  let fetchQ = supabase.from('hasil_ujian').select('*').limit(1);
  if (resultId) fetchQ = fetchQ.eq('id', /^\d+$/.test(resultId) ? Number(resultId) : resultId);
  else fetchQ = fetchQ.eq('id_sesi', idSesi);

  const { data: resRows, error: fetchErr } = await fetchQ;
  if (fetchErr || !resRows || resRows.length === 0) {
    return { success: false, message: 'Data hasil ujian peserta tidak ditemukan.' };
  }

  const resRow = resRows[0];
  assertExamAccess(staffCtx, resRow.id_ujian);

  const [{ data: examRows }, { data: soalRows, error: soalErr }] = await Promise.all([
    supabase.from('daftar_ujian').select('*').eq('id_ujian', resRow.id_ujian).limit(1),
    fetchMasterSoalRows(
      supabase,
      resRow.id_ujian,
      'id_soal, nomor_soal, jenis_soal, teks_soal, bobot, kunci_jawaban, pembahasan',
      MASTER_SOAL_5C_OPTIONAL_COLS
    )
  ]);

  if (soalErr) {
    return { success: false, message: 'Gagal memuat master soal: ' + soalErr.message };
  }

  const examInfo = examRows && examRows.length > 0
    ? mapExamRow(examRows[0])
    : {
        idUjian: resRow.id_ujian,
        kodeUjian: resRow.kode_sesi || resRow.id_ujian,
        kkm: 70,
        modePenilaianCampuran: 'PROPORTIONAL_WEIGHT',
        bobotPgPersen: 60,
        bobotEsaiPersen: 40,
        minNilaiPg: 0,
        minNilaiEsai: 0,
        kebijakanRilisNilai: 'PENDING_LOCK'
      };

  const detailJawaban = ensurePlainObject(parseJsonSafe(resRow.detail_jawaban, {}));
  const allSoal = soalRows || [];
  let assignedSoal = [];
  const snapIds = parseJsonSafe(resRow.assigned_question_ids, null);

  if (Array.isArray(snapIds) && snapIds.length > 0) {
    assignedSoal = getAssignedQuestionsForSession(
      allSoal,
      { id_sesi: resRow.id_sesi, assigned_question_ids: snapIds },
      examInfo
    );
  } else if (Object.keys(detailJawaban).length > 0) {
    assignedSoal = allSoal.filter(q => Object.prototype.hasOwnProperty.call(detailJawaban, q.id_soal));
  } else {
    assignedSoal = allSoal;
  }

  const essayById = new Map();
  assignedSoal.forEach(q => {
    if (normalizeJenisSoal(q.jenis_soal) === 'Esai') {
      essayById.set(String(q.id_soal), q);
    }
  });

  if (essayById.size === 0) {
    return { success: false, message: 'Paket ujian peserta ini tidak memiliki butir soal esai.' };
  }

  const nowIso = new Date().toISOString();
  const graderLabel = String(staffCtx.nama || staffCtx.nidn || staffCtx.role || 'Dosen').trim().slice(0, 120);
  let appliedCount = 0;

  for (const [idSoalRaw, inputObj] of Object.entries(gradesMap)) {
    const idSoal = String(idSoalRaw || '').trim();
    const q = essayById.get(idSoal);
    if (!q || !inputObj || typeof inputObj !== 'object') continue;

    const bobot = Number(q.bobot) || 0;
    const rubrikList = normalizeRubrikPenilaian(q.rubrik_penilaian);
    const inputRubrik = ensurePlainObject(inputObj.skorRubrik);
    const hasRubrikInput = rubrikList.length > 0 && Object.keys(inputRubrik).length > 0;

    let finalItemScore = 0;
    const cleanRubrikScores = {};

    if (hasRubrikInput) {
      let sumRubrik = 0;
      let maxRubrikSum = 0;
      for (const crit of rubrikList) {
        const critMax = Number(crit.skorMaksimal) || 0;
        maxRubrikSum += critMax;
        const rawCritScore = inputRubrik[crit.id];
        if (rawCritScore === undefined || rawCritScore === null || String(rawCritScore).trim() === '') {
          return {
            success: false,
            message: `Skor kriteria "${crit.kriteria}" pada soal nomor ${q.nomor_soal} belum diisi.`
          };
        }
        const parsedCrit = Number(rawCritScore);
        if (!Number.isFinite(parsedCrit) || parsedCrit < 0 || (critMax > 0 && parsedCrit > critMax)) {
          return {
            success: false,
            message: `Skor kriteria "${crit.kriteria}" pada soal nomor ${q.nomor_soal} harus berada di rentang 0 hingga ${critMax}.`
          };
        }
        cleanRubrikScores[crit.id] = Math.round(parsedCrit * 100) / 100;
        sumRubrik += parsedCrit;
      }

      if (maxRubrikSum > 0 && Math.abs(maxRubrikSum - bobot) > 0.01) {
        finalItemScore = Math.round((sumRubrik / maxRubrikSum) * bobot * 100) / 100;
      } else {
        finalItemScore = Math.round(Math.min(bobot, sumRubrik) * 100) / 100;
      }
    } else {
      const rawScore = inputObj.skor;
      if (rawScore === undefined || rawScore === null || String(rawScore).trim() === '') {
        return {
          success: false,
          message: `Skor manual untuk soal esai nomor ${q.nomor_soal} belum diisi.`
        };
      }
      const parsedScore = Number(rawScore);
      if (!Number.isFinite(parsedScore) || parsedScore < 0 || parsedScore > bobot) {
        return {
          success: false,
          message: `Skor manual soal esai nomor ${q.nomor_soal} harus antara 0 hingga ${bobot}.`
        };
      }
      finalItemScore = Math.round(parsedScore * 100) / 100;
    }

    const prevDet = ensurePlainObject(detailJawaban[idSoal]);
    detailJawaban[idSoal] = Object.assign({}, prevDet, {
      jenisSoal: 'Esai',
      jawaban: prevDet.jawaban || '-',
      benar: null,
      skor: finalItemScore,
      skorMaks: bobot,
      kodeCpmk: normalizeKodeCpmk(q.kode_cpmk || prevDet.kodeCpmk || ''),
      dikoreksi: true,
      skorRubrik: cleanRubrikScores,
      catatanKoreksi: String(inputObj.catatanKoreksi || '').trim().slice(0, 2000),
      dikoreksiOleh: graderLabel,
      dikoreksiPada: nowIso,
      durasiDetik: Number(prevDet.durasiDetik) || 0
    });
    appliedCount += 1;
  }

  if (appliedCount === 0) {
    return { success: false, message: 'Tidak ada ID soal esai yang cocok untuk dikoreksi pada sesi ini.' };
  }

  const metrics = computeMixedScoresAndCpmk(assignedSoal, detailJawaban, examInfo);
  const updatePayload = {
    detail_jawaban: detailJawaban,
    nilai_akhir: metrics.nilaiAkhir,
    total_benar: metrics.totalBenarPg,
    total_salah: metrics.totalSalahPg,
    skor_pg: metrics.skorPg,
    skor_pg_maks: metrics.skorPgMaks,
    nilai_pg: metrics.nilaiPg,
    skor_esai: metrics.skorEsai,
    skor_esai_maks: metrics.skorEsaiMaks,
    nilai_esai: metrics.nilaiEsai,
    jumlah_soal_pg: metrics.jumlahSoalPg,
    jumlah_soal_esai: metrics.jumlahSoalEsai,
    esai_sudah_dikoreksi: metrics.esaiSudahDikoreksi,
    status_koreksi: metrics.statusKoreksi,
    dikoreksi_oleh: graderLabel,
    dikoreksi_pada: nowIso,
    rekap_cpmk: metrics.rekapCpmk
  };

  let updQ = supabase.from('hasil_ujian').update(updatePayload).eq('id_ujian', resRow.id_ujian);
  if (resRow.id !== undefined && resRow.id !== null) updQ = updQ.eq('id', resRow.id);
  else updQ = updQ.eq('id_sesi', resRow.id_sesi);

  const { error: updErr } = await updQ;
  if (updErr) {
    const errMsg = String(updErr.message || '');
    const errMsgLower = errMsg.toLowerCase();
    const errCode = String(updErr.code || '');
    const isMissing5C = isMissingOptionalColumnError(updErr, HASIL_UJIAN_5C_OPTIONAL_COLS);
    const isSchemaCacheStale = errCode === 'PGRST204' || errMsgLower.includes('schema cache');

    if (isMissing5C || isSchemaCacheStale) {
      const matchedCols = HASIL_UJIAN_5C_OPTIONAL_COLS.filter(col =>
        errMsgLower.includes(col.toLowerCase())
      );
      const colDetail = matchedCols.length > 0 ? matchedCols.join(', ') : 'tidak teridentifikasi';
      const label = isMissing5C
        ? 'Kolom migrasi Sub-Fase 5C pada tabel hasil_ujian bermasalah'
        : 'Kolom tabel hasil_ujian belum terbaca di schema cache';
      const hint = isSchemaCacheStale
        ? " Jalankan NOTIFY pgrst, 'reload schema'; di SQL Editor Supabase (pastikan kolom sudah ada)."
        : ' Jalankan migrasi SQL Sub-Fase 5C pada tabel hasil_ujian di SQL Editor Supabase.';
      return {
        success: false,
        message: `${label} [${colDetail}] (${errCode || 'ERR'}: ${errMsg}).${hint}`
      };
    }

    return {
      success: false,
      message: 'Gagal menyimpan nilai koreksi esai: ' + errMsg
    };
  }

  // Hitung ulang analitik CPMK & butir soal terkini untuk mata kuliah ini
  const { data: allExamResults, error: allExamResultsErr } = await fetchAdminHasilRowsWith5C(supabase, resRow.id_ujian);
  let analysis = null;
  let cpmkAnalysis = null;
  if (allExamResultsErr) {
    console.error('[GRADE ESSAY REFRESH ANALYSIS ERROR]:', allExamResultsErr.message);
  } else {
    const sortedAllExamResults = (allExamResults || []).slice().sort((a, b) => {
      const tA = new Date(a.timestamp || 0).getTime();
      const tB = new Date(b.timestamp || 0).getTime();
      return tB - tA;
    });
    const allSoalFormatted = allSoal.map(q => ({
      idSoal: q.id_soal,
      nomorSoal: Number(q.nomor_soal),
      jenisSoal: normalizeJenisSoal(q.jenis_soal),
      kunciJawaban: normalizeAnswerKey(q.kunci_jawaban || ''),
      kodeCpmk: normalizeKodeCpmk(q.kode_cpmk || ''),
      indikatorCpmk: q.indikator_cpmk || '',
      bobot: Number(q.bobot) || 0,
      aktif: q.aktif !== false
    }));
    analysis = computeItemAnalysis(allSoalFormatted, sortedAllExamResults);
    cpmkAnalysis = computeCpmkAnalysis(allSoalFormatted, sortedAllExamResults, examInfo);
  }

  return {
    success: true,
    message: metrics.statusKoreksi === 'SELESAI'
      ? `Koreksi esai selesai. Nilai akhir ${resRow.nama_mahasiswa}: ${metrics.nilaiAkhir} (${metrics.statusKelulusan}).`
      : `Koreksi tersimpan (${metrics.esaiSudahDikoreksi}/${metrics.jumlahSoalEsai} esai selesai dikoreksi).`,
    updatedResult: {
      id: resRow.id || '',
      idSesi: resRow.id_sesi || '',
      nilaiAkhir: metrics.nilaiAkhir,
      totalBenar: metrics.totalBenarPg,
      totalSalah: metrics.totalSalahPg,
      skorPg: metrics.skorPg,
      skorPgMaks: metrics.skorPgMaks,
      nilaiPg: metrics.nilaiPg,
      skorEsai: metrics.skorEsai,
      skorEsaiMaks: metrics.skorEsaiMaks,
      nilaiEsai: metrics.nilaiEsai,
      jumlahSoalPg: metrics.jumlahSoalPg,
      jumlahSoalEsai: metrics.jumlahSoalEsai,
      esaiSudahDikoreksi: metrics.esaiSudahDikoreksi,
      statusKoreksi: metrics.statusKoreksi,
      statusKelulusan: metrics.statusKelulusan,
      alasanKelulusan: metrics.alasanKelulusan,
      dikoreksiOleh: graderLabel,
      dikoreksiPada: formatDateTimeId(nowIso),
      rekapCpmk: metrics.rekapCpmk,
      detailJawaban
    },
    analysis,
    cpmkAnalysis
  };
}

// =========================================================================
// 7. PENGHAPUSAN REKAP HASIL (BATCH DELETE TANPA LOOP)
// =========================================================================
async function deleteExamResultsBatch(supabase, token, targets, deleteAll, idUjianParam) {
  const staffCtx = await requireStaffContext(supabase, token);
  const targetIdUjian = idUjianParam || 'UJIAN-01';
  assertExamAccess(staffCtx, targetIdUjian);

  if (deleteAll) {
    const resDel = await Promise.all([
      supabase.from('hasil_ujian').delete().eq('id_ujian', targetIdUjian),
      supabase.from('log_sesi_ujian').delete().eq('id_ujian', targetIdUjian)
    ]);
    const failedAll = resDel.find(r => r && r.error);
    if (failedAll) {
      return { success: false, message: 'Gagal menghapus seluruh rekap hasil ujian: ' + failedAll.error.message };
    }
    return { success: true, message: 'Seluruh rekap hasil ujian pada mata kuliah ini berhasil dihapus.' };
  }

  if (!Array.isArray(targets) || targets.length === 0) {
    return { success: false, message: 'Tidak ada baris hasil ujian yang dipilih.' };
  }

  const sessionIds = [];
  const resultRowIds = [];
  const mahasiswaIds = [];
  const nims = [];
  const names = [];

  targets.forEach(t => {
    if (!t || typeof t !== 'object') return;
    if (t.idSesi) {
      sessionIds.push(String(t.idSesi).trim());
    } else if (t.id) {
      resultRowIds.push(t.id);
    } else if (t.mahasiswaId) {
      mahasiswaIds.push(String(t.mahasiswaId).trim());
    } else if (t.nim) {
      nims.push(String(t.nim).trim());
    } else if (t.namaMahasiswa) {
      names.push(String(t.namaMahasiswa).trim());
    }
  });

  const CHUNK_SIZE = 200;
  const deleteTasks = [];

  for (let i = 0; i < sessionIds.length; i += CHUNK_SIZE) {
    const chunk = sessionIds.slice(i, i + CHUNK_SIZE);
    deleteTasks.push(
      supabase.from('hasil_ujian').delete().eq('id_ujian', targetIdUjian).in('id_sesi', chunk),
      supabase.from('log_sesi_ujian').delete().eq('id_ujian', targetIdUjian).in('id_sesi', chunk)
    );
  }
  for (let i = 0; i < resultRowIds.length; i += CHUNK_SIZE) {
    deleteTasks.push(
      supabase.from('hasil_ujian').delete().eq('id_ujian', targetIdUjian).in('id', resultRowIds.slice(i, i + CHUNK_SIZE))
    );
  }
  for (let i = 0; i < mahasiswaIds.length; i += CHUNK_SIZE) {
    deleteTasks.push(
      supabase.from('hasil_ujian').delete().eq('id_ujian', targetIdUjian).in('mahasiswa_id', mahasiswaIds.slice(i, i + CHUNK_SIZE))
    );
  }
  for (let i = 0; i < nims.length; i += CHUNK_SIZE) {
    deleteTasks.push(
      supabase.from('hasil_ujian').delete().eq('id_ujian', targetIdUjian).in('nim', nims.slice(i, i + CHUNK_SIZE))
    );
  }
  for (let i = 0; i < names.length; i += CHUNK_SIZE) {
    deleteTasks.push(
      supabase.from('hasil_ujian').delete().eq('id_ujian', targetIdUjian).in('nama_mahasiswa', names.slice(i, i + CHUNK_SIZE))
    );
  }

  if (deleteTasks.length > 0) {
    const results = await Promise.all(deleteTasks);
    const failed = results.find(r => r && r.error);
    if (failed) {
      return { success: false, message: 'Gagal menghapus sebagian rekap hasil: ' + failed.error.message };
    }
  }

  return { success: true, message: `${targets.length} data rekap hasil terpilih berhasil dihapus.` };
}

// =========================================================================
// 8. ANALISIS KUALITAS BUTIR SOAL (PSIKOMETRI KLASIK PER MATA KULIAH)
// =========================================================================
function computeItemAnalysis(questions, resultRows) {
  const N = Array.isArray(resultRows) ? resultRows.length : 0;
  const allQuestions = Array.isArray(questions) ? questions : [];
  const objectiveQuestions = allQuestions.filter(q => normalizeJenisSoal(q.jenisSoal) !== 'Esai');
  const essayQuestions = allQuestions.filter(q => normalizeJenisSoal(q.jenisSoal) === 'Esai');
  const K = allQuestions.length;
  const KObj = objectiveQuestions.length;
  const metodeDayaPembeda = N >= 10 ? 'Kelompok Atas 27% vs Bawah 27%' : 'Kelompok Atas 50% vs Bawah 50%';

  if (K === 0) {
    return {
      jumlahPeserta: N,
      jumlahSoal: 0,
      jumlahSoalObjektif: 0,
      jumlahSoalEsai: 0,
      metodeDayaPembeda,
      reliabilitasAlpha: null,
      kategoriReliabilitas: '-',
      catatanStatistik: 'Belum ada butir soal pada mata kuliah ini.',
      items: []
    };
  }

  if (N === 0) {
    return {
      jumlahPeserta: 0,
      jumlahSoal: K,
      jumlahSoalObjektif: KObj,
      jumlahSoalEsai: essayQuestions.length,
      metodeDayaPembeda,
      reliabilitasAlpha: null,
      kategoriReliabilitas: 'Menunggu Peserta',
      catatanStatistik: 'Belum ada peserta yang menyelesaikan ujian pada mata kuliah ini.',
      items: allQuestions.map(q => ({
        nomorSoal: q.nomorSoal,
        idSoal: q.idSoal,
        tipeAnalisis: normalizeJenisSoal(q.jenisSoal) === 'Esai' ? 'ESAI' : 'OBJEKTIF',
        kodeCpmk: normalizeKodeCpmk(q.kodeCpmk || ''),
        analisisKualitatif: `${normalizeJenisSoal(q.jenisSoal)} (Bobot ${q.bobot})`,
        distribusiOpsi: normalizeJenisSoal(q.jenisSoal) === 'Esai' ? 'Skor Esai (Koreksi Manual)' : 'A: 0 | B: 0 | C: 0 | D: 0 | E: 0',
        tingkatKesukaran: null,
        kategoriKesukaran: 'Menunggu Data',
        dayaPembeda: null,
        kategoriDayaPembeda: 'Menunggu Data',
        validitasR: null,
        kategoriValiditas: 'Menunggu Data',
        statusButir: 'Menunggu Data',
        tindakLanjut: 'Lakukan pelaksanaan ujian terlebih dahulu untuk memperoleh data empiris.'
      }))
    };
  }

  // Hitung skor dikotomis HANYA pada butir PG/PGK agar KR-20, D, dan r valid secara psikometri
  const parsedParticipants = resultRows.map(r => {
    const det = ensurePlainObject(parseJsonSafe(r.detail_jawaban, {}));
    let assignedObjCount = 0;
    let totalRawCorrect = 0;
    const objItemScores = objectiveQuestions.map(q => {
      const hasItem = Object.prototype.hasOwnProperty.call(det, q.idSoal);
      if (!hasItem) return null;
      const dItem = det[q.idSoal];
      if (dItem && dItem.jenisSoal && normalizeJenisSoal(dItem.jenisSoal) === 'Esai') {
        return null;
      }
      assignedObjCount += 1;
      const isBenar = dItem && dItem.benar ? 1 : 0;
      totalRawCorrect += isBenar;
      return isBenar;
    });
    const hasStoredNilaiPg =
      r.nilai_pg !== undefined &&
      r.nilai_pg !== null &&
      String(r.nilai_pg).trim() !== '' &&
      Number.isFinite(Number(r.nilai_pg)) &&
      !(Number(r.nilai_pg) === 0 && totalRawCorrect > 0 && (Number(r.skor_pg) || 0) === 0);
    const pgScoreFallback = hasStoredNilaiPg
      ? Number(r.nilai_pg)
      : (assignedObjCount > 0 ? (totalRawCorrect / assignedObjCount) * 100 : 0);
    return {
      detail: det,
      objItemScores,
      assignedObjCount,
      totalRawCorrect,
      pgScoreFallback
    };
  });

  const isFixedObjForm = KObj > 0 && parsedParticipants.every(pt => pt.assignedObjCount === KObj);
  const sortScore = (pt) => (isFixedObjForm ? pt.totalRawCorrect : pt.pgScoreFallback);
  const sortedByScore = parsedParticipants.slice().sort((a, b) => sortScore(b) - sortScore(a));
  const groupSize = N >= 10 ? Math.max(1, Math.round(N * 0.27)) : Math.max(1, Math.floor(N / 2));
  const upperGroup = sortedByScore.slice(0, groupSize);
  const lowerGroup = sortedByScore.slice(N - groupSize);

  let reliabilitasAlpha = null;
  let kategoriReliabilitas = KObj === 0
    ? 'Tidak Berlaku (Ujian Esai Murni)'
    : (KObj === 1 ? 'Tidak Berlaku (Minimal 2 Butir Objektif)' : 'Belum Cukup Data');
  if (KObj > 0 && !isFixedObjForm) {
    kategoriReliabilitas = 'Tidak Berlaku (Paket Acak/Pool)';
  } else if (KObj >= 2 && N >= 2) {
    let sumItemVar = 0;
    for (let j = 0; j < KObj; j++) {
      const p = parsedParticipants.reduce((acc, pt) => acc + (pt.objItemScores[j] || 0), 0) / N;
      sumItemVar += p * (1 - p);
    }
    const meanTotal = parsedParticipants.reduce((acc, pt) => acc + pt.totalRawCorrect, 0) / N;
    const totalVar = parsedParticipants.reduce((acc, pt) => acc + Math.pow(pt.totalRawCorrect - meanTotal, 2), 0) / N;
    if (totalVar > 0) {
      reliabilitasAlpha = (KObj / (KObj - 1)) * (1 - sumItemVar / totalVar);
      if (reliabilitasAlpha >= 0.8) kategoriReliabilitas = 'Sangat Tinggi (Reliabel)';
      else if (reliabilitasAlpha >= 0.6) kategoriReliabilitas = 'Tinggi (Reliabel)';
      else if (reliabilitasAlpha >= 0.4) kategoriReliabilitas = 'Cukup';
      else kategoriReliabilitas = 'Rendah (Perlu Perbaikan Instrumen)';
    } else {
      kategoriReliabilitas = 'Tidak Dapat Dihitung (Variansi Skor = 0)';
    }
  }

  const notes = [];
  if (N < 5) {
    notes.push(`Perhatian: Jumlah responden pada mata kuliah ini baru ${N} orang. Indeks psikometri masih bersifat indikatif hingga minimal 10–30 peserta terkumpul.`);
  }
  if (essayQuestions.length > 0 && KObj > 0) {
    notes.push(`Terdapat ${essayQuestions.length} butir soal Esai; reliabilitas KR-20 dihitung khusus dari ${KObj} butir objektif (PG/PGK) berbasis skor dikotomis benar/salah (0/1).`);
  } else if (essayQuestions.length > 0 && KObj === 0) {
    notes.push(`Seluruh ${essayQuestions.length} butir adalah soal Esai; statistik dikotomis (KR-20, Daya Pembeda, dan Validitas r) tidak berlaku.`);
  }
  if (KObj > 0 && !isFixedObjForm) {
    notes.push('Sebagian peserta menerima paket butir berbeda (Question Pooling/Kelompok Soal), sehingga P, D, dan r dihitung hanya dari responden penerima butir tersebut menggunakan skor PG sebagai pemeringkat, dan KR-20 klasik dinonaktifkan.');
  }
  const catatanStatistik = notes.join(' ');

  const objIndexById = new Map();
  objectiveQuestions.forEach((q, idx) => objIndexById.set(q.idSoal, idx));

  const items = allQuestions.map(q => {
    const jenis = normalizeJenisSoal(q.jenisSoal);

    if (jenis === 'Esai') {
      const skorMaks = Number(q.bobot) || 0;
      let gradedCount = 0;
      let pendingCount = 0;
      let sumScore = 0;
      let sumMaxScore = 0;

      parsedParticipants.forEach(pt => {
        if (!Object.prototype.hasOwnProperty.call(pt.detail, q.idSoal)) return;
        const dItem = ensurePlainObject(pt.detail[q.idSoal]);
        if (dItem.jenisSoal && normalizeJenisSoal(dItem.jenisSoal) !== 'Esai') return;
        if (
          dItem.dikoreksi === true &&
          dItem.skor !== null &&
          dItem.skor !== undefined &&
          String(dItem.skor).trim() !== '' &&
          !Number.isNaN(Number(dItem.skor))
        ) {
          gradedCount += 1;
          sumScore += Number(dItem.skor);
          const itemMax = Number(dItem.skorMaks);
          sumMaxScore += Number.isFinite(itemMax) && itemMax > 0 ? itemMax : skorMaks;
        } else {
          pendingCount += 1;
        }
      });

      const meanScore = gradedCount > 0 ? Math.round((sumScore / gradedCount) * 100) / 100 : null;
      const avgMaxDisplay = gradedCount > 0 && sumMaxScore > 0
        ? Math.round((sumMaxScore / gradedCount) * 100) / 100
        : skorMaks;
      const pEssay = gradedCount > 0 && sumMaxScore > 0
        ? Math.min(1, Math.max(0, sumScore / sumMaxScore))
        : null;
      let kategoriKesukaran = pendingCount > 0 && gradedCount === 0 ? 'Menunggu Koreksi' : 'Belum Ada Data';
      if (pEssay !== null) {
        if (pEssay > 0.7) kategoriKesukaran = 'Mudah';
        else if (pEssay < 0.3) kategoriKesukaran = 'Sukar';
        else kategoriKesukaran = 'Sedang (Ideal)';
      }

      return {
        nomorSoal: q.nomorSoal,
        idSoal: q.idSoal,
        tipeAnalisis: 'ESAI',
        kodeCpmk: normalizeKodeCpmk(q.kodeCpmk || ''),
        analisisKualitatif: `Esai • Bobot ${skorMaks}` + (q.kodeCpmk ? ` • ${q.kodeCpmk}` : ''),
        distribusiOpsi: `Terkoreksi: ${gradedCount} | Pending: ${pendingCount}` + (meanScore !== null ? ` | Rerata: ${meanScore}/${avgMaxDisplay}` : ''),
        tingkatKesukaran: pEssay,
        kategoriKesukaran,
        dayaPembeda: null,
        kategoriDayaPembeda: 'Khusus Butir Objektif',
        validitasR: null,
        kategoriValiditas: 'Khusus Butir Objektif',
        jumlahTerkoreksi: gradedCount,
        jumlahPending: pendingCount,
        rataRataSkor: meanScore,
        skorMaksimal: skorMaks,
        statusButir: pendingCount > 0 ? 'Menunggu Koreksi' : (gradedCount < 5 ? 'Indikatif (Sampel Kecil)' : 'Terekam (Esai)'),
        tindakLanjut: pendingCount > 0
          ? `Selesaikan koreksi manual untuk ${pendingCount} jawaban esai yang masih menunggu.`
          : 'Gunakan rerata capaian skor dan distribusi CPMK untuk mengevaluasi kualitas rubrik esai.'
      };
    }

    const j = objIndexById.get(q.idSoal);
    const counts = { A: 0, B: 0, C: 0, D: 0, E: 0 };
    const itemRespondentsList = parsedParticipants.filter(pt => pt.objItemScores[j] !== null);
    const nResp = itemRespondentsList.length;
    let correctCount = 0;

    itemRespondentsList.forEach(pt => {
      if (pt.objItemScores[j] === 1) correctCount += 1;
      const ansStr = String((pt.detail[q.idSoal] && pt.detail[q.idSoal].jawaban) || '');
      ansStr.split(',').forEach(opt => {
        const k = opt.trim().toUpperCase();
        if (counts[k] !== undefined) counts[k] += 1;
      });
    });

    const P = nResp > 0 ? correctCount / nResp : null;
    let kategoriKesukaran = 'Belum Ada Responden';
    if (P !== null) {
      if (P > 0.7) kategoriKesukaran = 'Mudah';
      else if (P < 0.3) kategoriKesukaran = 'Sukar';
      else kategoriKesukaran = 'Sedang (Ideal)';
    }

    let D = null;
    let kategoriDayaPembeda = 'Belum Cukup Data';
    if (nResp >= 2) {
      const sortedJ = isFixedObjForm
        ? null
        : itemRespondentsList.slice().sort((a, b) => sortScore(b) - sortScore(a));
      const gSizeJ = isFixedObjForm
        ? groupSize
        : (nResp >= 10 ? Math.max(1, Math.round(nResp * 0.27)) : Math.max(1, Math.floor(nResp / 2)));
      const upperJ = isFixedObjForm ? upperGroup : sortedJ.slice(0, gSizeJ);
      const lowerJ = isFixedObjForm ? lowerGroup : sortedJ.slice(nResp - gSizeJ);
      const pUpper = upperJ.reduce((acc, pt) => acc + (pt.objItemScores[j] || 0), 0) / gSizeJ;
      const pLower = lowerJ.reduce((acc, pt) => acc + (pt.objItemScores[j] || 0), 0) / gSizeJ;
      D = pUpper - pLower;
      if (D >= 0.4) kategoriDayaPembeda = 'Sangat Baik';
      else if (D >= 0.3) kategoriDayaPembeda = 'Baik';
      else if (D >= 0.2) kategoriDayaPembeda = 'Cukup';
      else if (D >= 0) kategoriDayaPembeda = 'Jelek';
      else kategoriDayaPembeda = 'Negatif (Buang/Revisi)';
    }

    let r = null;
    let kategoriValiditas = 'Belum Cukup Data';
    if (nResp >= 3) {
      const meanXAll = correctCount / nResp;
      const meanY = itemRespondentsList.reduce((acc, pt) => acc + sortScore(pt), 0) / nResp;
      let num = 0;
      let denX = 0;
      let denY = 0;
      itemRespondentsList.forEach(pt => {
        const dx = (pt.objItemScores[j] || 0) - meanXAll;
        const dy = sortScore(pt) - meanY;
        num += dx * dy;
        denX += dx * dx;
        denY += dy * dy;
      });
      if (denX > 0 && denY > 0) {
        r = num / Math.sqrt(denX * denY);
        if (r >= 0.3) kategoriValiditas = 'Valid';
        else if (r >= 0.15) kategoriValiditas = 'Valid Rendah';
        else kategoriValiditas = 'Tidak Valid';
      } else if (denX === 0) {
        kategoriValiditas = 'Tidak Valid (Skor Butir Konstan)';
      } else {
        kategoriValiditas = 'Tidak Dapat Dihitung (Variansi Skor = 0)';
      }
    }

    let statusButir = 'Diterima';
    let tindakLanjut = 'Pertahankan butir soal dalam bank soal.';

    if (nResp < 5) {
      statusButir = nResp === 0 ? 'Belum Ada Responden' : 'Indikatif (Sampel Kecil)';
      tindakLanjut = nResp === 0
        ? 'Butir ini belum pernah diujikan kepada peserta.'
        : 'Tunggu lebih banyak peserta sebelum menarik keputusan revisi permanen.';
    } else if ((D !== null && D < 0.2) || (r !== null && r < 0.15)) {
      statusButir = D !== null && D < 0 ? 'Ditolak' : 'Revisi';
      tindakLanjut = 'Periksa kembali kunci jawaban, kejelasan redaksi pertanyaan, dan pengecoh (distractor).';
    } else if (P !== null && (P > 0.85 || P < 0.15)) {
      statusButir = 'Revisi';
      tindakLanjut = P > 0.85
        ? 'Soal terlalu mudah; tingkatkan level kognitif atau pertajam pilihan pengecoh.'
        : 'Soal terlalu sukar; periksa kesesuaian materi atau kejelasan stimulus.';
    }

    return {
      nomorSoal: q.nomorSoal,
      idSoal: q.idSoal,
      tipeAnalisis: 'OBJEKTIF',
      kodeCpmk: normalizeKodeCpmk(q.kodeCpmk || ''),
      analisisKualitatif: `${jenis} • Kunci: ${q.kunciJawaban}` + (q.kodeCpmk ? ` • ${q.kodeCpmk}` : ''),
      distribusiOpsi: `A: ${counts.A} | B: ${counts.B} | C: ${counts.C} | D: ${counts.D} | E: ${counts.E}`,
      tingkatKesukaran: P,
      kategoriKesukaran,
      dayaPembeda: D,
      kategoriDayaPembeda,
      validitasR: r,
      kategoriValiditas,
      statusButir,
      tindakLanjut
    };
  });

  return {
    jumlahPeserta: N,
    jumlahSoal: K,
    jumlahSoalObjektif: KObj,
    jumlahSoalEsai: essayQuestions.length,
    metodeDayaPembeda,
    reliabilitasAlpha,
    kategoriReliabilitas,
    catatanStatistik,
    items
  };
}

function computeCpmkAnalysis(questions, resultRows, examInfo) {
  const kkmValue = normalizeKkmValue(examInfo && examInfo.kkm, 70);
  const safeQuestions = Array.isArray(questions) ? questions : [];
  const safeResults = Array.isArray(resultRows) ? resultRows : [];
  const metaMap = {};

  safeQuestions.forEach(q => {
    if (q.aktif === false) return;
    const kode = normalizeKodeCpmk(q.kodeCpmk || q.kode_cpmk || '');
    if (!kode) return;
    if (!metaMap[kode]) {
      metaMap[kode] = {
        kodeCpmk: kode,
        indikator: String(q.indikatorCpmk || q.indikator_cpmk || '').trim(),
        jumlahSoal: 0,
        jumlahSoalEsai: 0,
        totalBobot: 0
      };
    } else if (!metaMap[kode].indikator && (q.indikatorCpmk || q.indikator_cpmk)) {
      metaMap[kode].indikator = String(q.indikatorCpmk || q.indikator_cpmk).trim();
    }
    metaMap[kode].jumlahSoal += 1;
    metaMap[kode].totalBobot += Number(q.bobot) || 0;
    if (normalizeJenisSoal(q.jenisSoal || q.jenis_soal) === 'Esai') {
      metaMap[kode].jumlahSoalEsai += 1;
    }
  });

  const accMap = {};
  const ensureAcc = (kode, indikator = '') => {
    const liveIndikator = metaMap[kode] ? metaMap[kode].indikator : '';
    if (!accMap[kode]) {
      accMap[kode] = {
        kodeCpmk: kode,
        indikator: liveIndikator || indikator,
        finalScores: [],
        pendingCount: 0,
        tuntasCount: 0
      };
    } else if (!accMap[kode].indikator && (liveIndikator || indikator)) {
      accMap[kode].indikator = liveIndikator || indikator;
    }
    return accMap[kode];
  };

  Object.values(metaMap).forEach(m => ensureAcc(m.kodeCpmk, m.indikator));

  let totalPesertaMenungguKoreksi = 0;

  safeResults.forEach(r => {
    const rawStatus = String(r.status_koreksi || '').trim().toUpperCase();
    let rekap = ensurePlainObject(parseJsonSafe(r.rekap_cpmk, {}));
    if (Object.keys(rekap).length === 0 && safeQuestions.length > 0) {
      const det = ensurePlainObject(parseJsonSafe(r.detail_jawaban, {}));
      const assigned = safeQuestions.filter(q => Object.prototype.hasOwnProperty.call(det, q.idSoal || q.id_soal));
      rekap = computeMixedScoresAndCpmk(assigned, det, examInfo).rekapCpmk;
    }

    let hasPendingCpmk = false;
    Object.entries(rekap).forEach(([kodeRaw, entry]) => {
      const kode = normalizeKodeCpmk(kodeRaw);
      if (!kode || !entry || typeof entry !== 'object') return;
      const acc = ensureAcc(kode, entry.indikator || '');
      const rawPct = entry.persentase;
      const isInvalidPct =
        rawPct === null ||
        rawPct === undefined ||
        String(rawPct).trim() === '' ||
        !Number.isFinite(Number(rawPct));

      if (String(entry.status || '').trim().toUpperCase() === 'MENUNGGU_KOREKSI' || isInvalidPct) {
        acc.pendingCount += 1;
        hasPendingCpmk = true;
      } else {
        const pct = Number(rawPct);
        acc.finalScores.push(pct);
        if (pct >= kkmValue) acc.tuntasCount += 1;
      }
    });

    if ((rawStatus && rawStatus !== 'SELESAI') || hasPendingCpmk) {
      totalPesertaMenungguKoreksi += 1;
    }
  });

  const items = Object.keys(accMap).sort().map(kode => {
    const acc = accMap[kode];
    const meta = metaMap[kode] || { jumlahSoal: 0, jumlahSoalEsai: 0, totalBobot: 0 };
    const nFinal = acc.finalScores.length;
    const rataRata = nFinal > 0
      ? Math.round((acc.finalScores.reduce((a, b) => a + b, 0) / nFinal) * 100) / 100
      : null;
    const minSkor = nFinal > 0 ? Math.min(...acc.finalScores) : null;
    const maxSkor = nFinal > 0 ? Math.max(...acc.finalScores) : null;
    const persenTuntas = nFinal > 0 ? Math.round((acc.tuntasCount / nFinal) * 10000) / 100 : null;

    return {
      kodeCpmk: acc.kodeCpmk,
      indikator: acc.indikator,
      jumlahSoal: meta.jumlahSoal,
      jumlahSoalEsai: meta.jumlahSoalEsai,
      totalBobot: Math.round(meta.totalBobot * 100) / 100,
      pesertaFinal: nFinal,
      pesertaPending: acc.pendingCount,
      rataRataCapaian: rataRata,
      minCapaian: minSkor,
      maxCapaian: maxSkor,
      jumlahTuntas: acc.tuntasCount,
      persenTuntas
    };
  });

  return {
    kkm: kkmValue,
    totalCpmk: items.length,
    totalPesertaMenungguKoreksi,
    items
  };
}
