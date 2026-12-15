const DPI = 300;
const CM_TO_PX = DPI / 2.54;
function cmToPx(cm) { return Math.round(cm * CM_TO_PX); }

/* Language Switcher (Lang = 'km' | 'en') */
let currentLang = localStorage.getItem('app_lang') || 'km';
const I18N = {
  km: {
    appTitle: 'ស្ទូឌីយោព្រីន និងកែរូបថតឆ្លាតវៃ',
    installBtn: '📲 ដំឡើងកម្មវិធី (Install)',
    tabScan: '១. ស្កេន Magic Pro',
    tabId: '២. កាត់តរូបកាត & អាវធំ Pro',
    tabPrint: '៣. ផ្ទាំងព្រីន 15×10 cm',
    tabIdCard: '៤. ព្រីនអត្តសញ្ញាណប័ណ្ណ A4',
    tabOcr: '៥. OCR អានអក្សរខ្មែរ',
    tabPdf: '៦. ផ្គុំ & បំបែក PDF',
    scanUpload: '+ បញ្ចូលរូបថតឯកសារ',
    scanFilterTitle: 'តម្រងស្កេន (ScanFilter)',
    aspectLockLabel: 'ខ្នាតក្រដាស (AspectLock)'
  },
  en: {
    appTitle: 'Smart AI Print & Photo Studio',
    installBtn: '📲 Install App',
    tabScan: '1. Magic Pro Scanner',
    tabId: '2. ID Photo & Suits Pro',
    tabPrint: '3. 15×10 cm Print Sheet',
    tabIdCard: '4. ID Card A4 Print',
    tabOcr: '5. Khmer/Eng OCR',
    tabPdf: '6. Merge & Split PDF',
    scanUpload: '+ Upload Document Photo',
    scanFilterTitle: 'Scan Filter Mode',
    aspectLockLabel: 'Aspect Ratio Lock'
  }
};

function applyLanguage(lang) {
  currentLang = lang;
  localStorage.setItem('app_lang', lang);
  const dict = I18N[lang] || I18N.km;
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.getAttribute('data-i18n');
    if (dict[key]) el.textContent = dict[key];
  });
}

document.getElementById('btnLangToggle').addEventListener('click', () => {
  applyLanguage(currentLang === 'km' ? 'en' : 'km');
});
applyLanguage(currentLang);

/* Shared DocumentItem Store */
window.DocumentStore = [];
function createDocumentItem({ name, dataUrl, width, height, source = 'scanner' }) {
  const item = {
    id: 'doc_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    name: name || `Scan_${window.DocumentStore.length + 1}`,
    dataUrl,
    width,
    height,
    source,
    createdAt: Date.now()
  };
  window.DocumentStore.push(item);
  return item;
}

/* PWA Service Worker & Install Prompt */
let deferredInstallPrompt = null;
const btnInstallApp = document.getElementById('btnInstallApp');

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredInstallPrompt = e;
  btnInstallApp.classList.add('pulse');
  btnInstallApp.textContent = currentLang === 'en' ? '📲 Install App Now!' : '📲 ដំឡើង App ឥឡូវនេះ!';
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  btnInstallApp.classList.remove('pulse');
  btnInstallApp.textContent = currentLang === 'en' ? '✅ Installed' : '✅ បានដំឡើងរួចហើយ';
});

btnInstallApp.addEventListener('click', async () => {
  if (deferredInstallPrompt) {
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    if (outcome === 'accepted') deferredInstallPrompt = null;
    return;
  }
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
  const body = document.getElementById('installModalBody');
  body.innerHTML = isIOS
    ? `<p>នៅលើ <strong>iPhone / iPad (Safari)</strong>៖</p>
       <ol><li>ចុច <strong>Share (⬆️)</strong> ខាងក្រោម</li><li>ចុច <strong>"Add to Home Screen"</strong></li><li>ចុច <strong>Add</strong></li></ol>`
    : `<p>របៀបដំឡើង App៖</p>
       <ul>
         <li><strong>លើកុំព្យូទ័រ (Chrome/Edge)៖</strong> ចុចរូប <strong>Install (🖥️⬇️)</strong> នៅខាងស្តាំរបារ Address URL ខាងលើ។</li>
         <li><strong>លើ Android (Chrome)៖</strong> ចុចម៉ឺនុយ <code>⋮</code> -> <strong>Install app / Add to Home screen</strong>។</li>
       </ul>`;
  document.getElementById('installModal').classList.add('show');
});

document.getElementById('btnCloseInstallModal').addEventListener('click', () => {
  document.getElementById('installModal').classList.remove('show');
});

/* Tabs */
document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

function switchToTab(tabId) {
  const btn = document.querySelector(`.tab-btn[data-tab="${tabId}"]`);
  if (btn) btn.click();
}

function downloadCanvas(canvas, filename, mime = 'image/png', quality = 0.96) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = canvas.toDataURL(mime, quality);
  link.click();
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function printDataUrl(dataUrl, pageSizeCss) {
  document.getElementById('dynamicPrintStyle').textContent =
    `@media print { @page { size: ${pageSizeCss}; margin: 0; } }`;
  const img = document.getElementById('printOnlyImg');
  img.onload = () => setTimeout(() => window.print(), 100);
  img.src = '';
  img.src = dataUrl;
}

function getCanvasPointerPos(canvas, e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (e.clientX - rect.left) * (canvas.width / rect.width),
    y: (e.clientY - rect.top) * (canvas.height / rect.height)
  };
}

function markCvReady() {
  window.cvReadyFlag = true;
  const pill = document.getElementById('cvStatusPill');
  pill.classList.add('ready');
  pill.innerHTML = '<span class="dot"></span> <span>OpenCV: រួចរាល់</span>';
}
window.onCvReadyCallback = markCvReady;
const cvPoll = setInterval(() => {
  if (window.cv && window.cv.Mat) { clearInterval(cvPoll); markCvReady(); }
  else if (window.cv && typeof window.cv.then === 'function') {
    clearInterval(cvPoll);
    window.cv.then(r => { window.cv = r; markCvReady(); });
  }
}, 300);
