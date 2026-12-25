// =========================================================================
// UTILITAS UI, SANITASI & KOMUNIKASI SERVER (VERCEL API -> SUPABASE)
// =========================================================================
export function showLoader(text) {
  const textEl = document.getElementById('global-loader-text');
  const loaderEl = document.getElementById('global-loader');
  if (textEl) textEl.textContent = text || 'Memproses...';
  if (loaderEl) loaderEl.classList.remove('hidden');
}

export function hideLoader() {
  const loaderEl = document.getElementById('global-loader');
  if (loaderEl) loaderEl.classList.add('hidden');
}

export function showToast(message, type) {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const dotColors = {
    success: 'bg-[#1aae39]',
    error: 'bg-[#ff64c8]',
    warning: 'bg-[#dd5b00]',
    info: 'bg-[#0075de]'
  };
  const dotColor = dotColors[type] || dotColors.info;

  const el = document.createElement('div');
  el.className = 'pointer-events-auto flex items-start gap-2.5 px-4 py-3 bg-white text-[#000000] rounded-[16px] border border-[#e6e6e6] shadow-[0_4px_18px_rgba(0,0,0,0.06)] text-[14px] transition-opacity duration-200';
  el.innerHTML = `<span class="w-2.5 h-2.5 rounded-full ${dotColor} mt-1.5 shrink-0"></span><span class="flex-1 text-[#31302e]">${escapeHtml(message)}</span>`;
  container.appendChild(el);

  setTimeout(() => {
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 220);
  }, 4000);
}

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafeMediaUrl(rawUrl) {
  const val = String(rawUrl || '').trim();
  if (!val) return false;
  if (/^https?:\/\//i.test(val)) return true;
  if (/^\//.test(val) && !/^\/\//.test(val)) return true;
  return false;
}

export function sanitizeStimulusHtml(rawHtml) {
  if (!rawHtml) return '';
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(rawHtml), 'text/html');
  const forbiddenTags = [
    'script', 'iframe', 'object', 'embed', 'style',
    'form', 'input', 'textarea', 'select', 'button',
    'link', 'meta', 'base', 'applet',
    'noscript', 'template', 'math', 'foreignobject', 'svg'
  ];

  forbiddenTags.forEach(tag => {
    doc.querySelectorAll(tag).forEach(el => el.remove());
  });

  doc.querySelectorAll('*').forEach(el => {
    Array.from(el.attributes).forEach(attr => {
      const name = attr.name.toLowerCase();
      const val = String(attr.value || '').replace(/[\u0000-\u001F\u007F\s]+/g, '').toLowerCase();

      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        return;
      }

      if (
        (name === 'href' || name === 'src' || name === 'srcset' || name === 'xlink:href' || name === 'poster' || name === 'action' || name === 'formaction' || name === 'background') &&
        (val.startsWith('javascript:') || val.startsWith('data:') || val.startsWith('vbscript:'))
      ) {
        el.removeAttribute(attr.name);
        return;
      }

      if (name === 'src' && el.tagName === 'IMG' && !isSafeMediaUrl(attr.value)) {
        el.removeAttribute(attr.name);
      }
    });
  });

  return doc.body.innerHTML;
}

const DEFAULT_SERVER_TIMEOUT_MS = 30000;

export async function runServer(funcName, ...args) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_SERVER_TIMEOUT_MS);

  let data;
  try {
    const response = await fetch('/api/cbt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: funcName, args: args }),
      signal: controller.signal
    });

    try {
      data = await response.json();
    } catch (e) {
      throw new Error(`Respons server tidak valid (HTTP ${response.status}). Pastikan endpoint /api/cbt telah terdeploy.`);
    }

    if (!response.ok) {
      throw new Error((data && data.message) || `HTTP Error ${response.status}`);
    }

    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Permintaan ke server melebihi batas waktu (timeout). Periksa koneksi internet Anda.');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function switchView(viewId) {
  ['view-login', 'view-exam', 'view-result', 'view-admin'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  const target = document.getElementById(viewId);
  if (target) target.classList.remove('hidden');
}

export function togglePasswordVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp || !btn) return;
  if (inp.type === 'password') {
    inp.type = 'text';
    btn.setAttribute('aria-pressed', 'true');
    btn.classList.add('text-[#0075de]');
    btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true"><path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49" /> <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" /> <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" /> <path d="m2 2 20 20" /></svg>';
  } else {
    inp.type = 'password';
    btn.setAttribute('aria-pressed', 'false');
    btn.classList.remove('text-[#0075de]');
    btn.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4 shrink-0" aria-hidden="true"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" /> <circle cx="12" cy="12" r="3" /></svg>';
  }
}

export function handleImageLoadError(imgEl, fallbackMsg) {
  const wrapper = imgEl && imgEl.parentElement;
  if (wrapper) {
    wrapper.innerHTML = `
      <div class="p-4 text-center text-[13px] text-[#793400] bg-[#f6f5f4] border border-[#e6e6e6] rounded-[8px]">
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-5 h-5 mb-1 mx-auto block text-[#dd5b00] shrink-0" aria-hidden="true"><line x1="2" x2="22" y1="2" y2="22" /> <path d="M10.41 10.41a2 2 0 1 1-2.83-2.83" /> <line x1="13.5" x2="6" y1="13.5" y2="21" /> <line x1="18" x2="21" y1="12" y2="15" /> <path d="M3.59 3.59A2 2 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59" /> <path d="M21 15V5a2 2 0 0 0-2-2H9" /></svg>
        <span>${escapeHtml(fallbackMsg)}</span>
      </div>
    `;
  }
}
export function normalizeStudentsPayload(payload) {
  const list = Array.isArray(payload) ? payload : [];
  return list.map(s => ({
    ...s,
    idMahasiswa: s?.idMahasiswa ?? s?.id_mahasiswa ?? s?.id ?? '',
    nama: String(s?.nama ?? s?.namaMahasiswa ?? s?.nama_mahasiswa ?? '').trim(),
    kelas: String(s?.kelas ?? s?.namaKelas ?? s?.nama_kelas ?? '').trim(),
    nim: String(s?.nim ?? s?.NIM ?? s?.nimMahasiswa ?? s?.nim_mahasiswa ?? '').trim()
  }));
}
