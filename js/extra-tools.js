/* === TAB 4: ID CARD FRONT & BACK A4 === */
const idCardA4Canvas = document.getElementById('idCardA4Canvas');
const idCardState = { frontImg: null, backImg: null, copies: 1, scalePct: 100, magicClean: true };

function loadImgFile(file, cb) {
  if (!file) return;
  const url = URL.createObjectURL(file), im = new Image();
  im.onload = () => { cb(im); URL.revokeObjectURL(url); };
  im.src = url;
}

document.getElementById('idCardFrontInput').addEventListener('change', (e) => { loadImgFile(e.target.files[0], im => { idCardState.frontImg = im; renderIdCardA4(); }); e.target.value = ''; });
document.getElementById('idCardBackInput').addEventListener('change', (e) => { loadImgFile(e.target.files[0], im => { idCardState.backImg = im; renderIdCardA4(); }); e.target.value = ''; });
document.getElementById('idCardCopies').addEventListener('change', (e) => { idCardState.copies = parseInt(e.target.value, 10); renderIdCardA4(); });
document.getElementById('idCardScale').addEventListener('input', (e) => {
  idCardState.scalePct = parseInt(e.target.value, 10);
  document.getElementById('idCardScaleVal').textContent = idCardState.scalePct + '%';
  renderIdCardA4();
});
document.getElementById('idCardMagicClean').addEventListener('change', (e) => { idCardState.magicClean = e.target.checked; renderIdCardA4(); });
document.getElementById('btnRenderIdCardA4').addEventListener('click', renderIdCardA4);

function drawIdCardImage(ctx, img, x, y, w, h) {
  ctx.save();
  if (idCardState.magicClean) ctx.filter = 'contrast(1.18) brightness(1.06) saturate(1.12)';
  ctx.drawImage(img, x, y, w, h); ctx.restore();
  ctx.save(); ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h); ctx.restore();
}

function renderIdCardA4() {
  const a4W = cmToPx(21.0), a4H = cmToPx(29.7);
  idCardA4Canvas.width = a4W; idCardA4Canvas.height = a4H;
  const ctx = idCardA4Canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, a4W, a4H);

  const scale = idCardState.scalePct / 100;
  const cardW = cmToPx(8.56 * scale), cardH = cmToPx(5.398 * scale);
  const gapX = cmToPx(1.0);
  const startX = (a4W - (cardW * 2 + gapX)) / 2;

  // គម្លាតពីគែមខាងលើ A4 មក 6 cm
  const startY = cmToPx(6.0);
  let gapY = cmToPx(1.2);
  if (idCardState.copies > 1) {
    const availH = a4H - startY - cmToPx(0.5);
    const maxGap = Math.floor((availH - idCardState.copies * cardH) / (idCardState.copies - 1));
    gapY = Math.max(cmToPx(0.3), Math.min(gapY, maxGap));
  }

  for (let i = 0; i < idCardState.copies; i++) {
    const y = startY + i * (cardH + gapY), x1 = startX, x2 = startX + cardW + gapX;
    if (idCardState.frontImg) drawIdCardImage(ctx, idCardState.frontImg, x1, y, cardW, cardH);
    else {
      ctx.fillStyle = '#f1f5f9'; ctx.fillRect(x1, y, cardW, cardH);
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 2; ctx.strokeRect(x1, y, cardW, cardH);
      ctx.fillStyle = '#64748b'; ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('ផ្នែកខាងមុខ (Front)', x1 + cardW / 2, y + cardH / 2);
    }
    if (idCardState.backImg) drawIdCardImage(ctx, idCardState.backImg, x2, y, cardW, cardH);
    else {
      ctx.fillStyle = '#f1f5f9'; ctx.fillRect(x2, y, cardW, cardH);
      ctx.strokeStyle = '#cbd5e1'; ctx.lineWidth = 2; ctx.strokeRect(x2, y, cardW, cardH);
      ctx.fillStyle = '#64748b'; ctx.font = 'bold 34px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('ផ្នែកខាងក្រោយ (Back)', x2 + cardW / 2, y + cardH / 2);
    }
  }
}

document.getElementById('btnDownloadIdCardPng').addEventListener('click', () => downloadCanvas(idCardA4Canvas, 'id-card-a4-300dpi.png'));
document.getElementById('btnDownloadIdCardPdf').addEventListener('click', () => {
  const { jsPDF } = window.jspdf, doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.addImage(idCardA4Canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, 210, 297);
  doc.save('id-card-front-back-a4.pdf');
});
document.getElementById('btnPrintIdCardA4').addEventListener('click', () => printDataUrl(idCardA4Canvas.toDataURL('image/png'), 'A4 portrait'));


/* === TAB 5: KHMER OCR === */
let ocrSourceDataUrl = null;
function setOcrSourceDataUrl(dataUrl) {
  ocrSourceDataUrl = dataUrl;
  const im = document.getElementById('ocrPreviewImg'); im.src = dataUrl; im.style.display = 'block';
  document.getElementById('btnRunOcr').disabled = false;
}

document.getElementById('ocrInput').addEventListener('change', (e) => {
  const f = e.target.files[0]; if (!f) return;
  const r = new FileReader(); r.onload = () => setOcrSourceDataUrl(r.result); r.readAsDataURL(f); e.target.value = '';
});
document.getElementById('btnOcrFromScan').addEventListener('click', () => {
  if (!window.scanState || !window.scanState.hasScanned) { alert('សូមស្កេនឯកសារនៅក្នុង Tab ១ ជាមុនសិន!'); return; }
  setOcrSourceDataUrl(document.getElementById('scanResultCanvas').toDataURL('image/png'));
});

document.getElementById('btnRunOcr').addEventListener('click', async () => {
  if (!ocrSourceDataUrl || !window.Tesseract) return;
  const lang = document.getElementById('ocrLangSelect').value;
  const wrap = document.getElementById('ocrProgressWrap'), fill = document.getElementById('ocrProgressFill');
  const status = document.getElementById('ocrStatusText'), btn = document.getElementById('btnRunOcr');
  btn.disabled = true; wrap.style.display = 'block'; fill.style.width = '5%';
  status.textContent = 'កំពុងទាញយកទិន្នន័យភាសាខ្មែរ/អង់គ្លេស...';

  let worker = null;
  try {
    worker = await Tesseract.createWorker(lang, 1, {
      logger: (m) => {
        if (m.status === 'recognizing text' && typeof m.progress === 'number') {
          const pct = Math.round(m.progress * 100); fill.style.width = pct + '%'; status.textContent = `កំពុងអានអក្សរ... ${pct}%`;
        } else if (m.status) status.textContent = `ស្ថានភាព: ${m.status}`;
      }
    });
    const { data: { text } } = await worker.recognize(ocrSourceDataUrl);
    document.getElementById('ocrOutputText').value = text.trim();
    status.textContent = '✅ អានអក្សររួចរាល់!';
    ['btnCopyOcr', 'btnDownloadOcrDoc', 'btnDownloadOcrTxt'].forEach(id => document.getElementById(id).disabled = false);
  } catch { status.textContent = '❌ មានបញ្ហាក្នុងការអានអក្សរ (សូមពិនិត្យអ៊ីនធឺណិត)។'; }
  finally { if (worker) await worker.terminate(); btn.disabled = false; }
});

document.getElementById('btnCopyOcr').addEventListener('click', async () => {
  await navigator.clipboard.writeText(document.getElementById('ocrOutputText').value); alert('បានចម្លងអក្សររួចរាល់!');
});
document.getElementById('btnDownloadOcrTxt').addEventListener('click', () => {
  downloadBlob(new Blob(['\ufeff' + document.getElementById('ocrOutputText').value], { type: 'text/plain;charset=utf-8' }), 'ocr-text.txt');
});
document.getElementById('btnDownloadOcrDoc').addEventListener('click', () => {
  const txt = document.getElementById('ocrOutputText').value.replace(/\n/g, '<br/>');
  const html = `<html xmlns:o='urn:schemas-microsoft-com:office:office' xmlns:w='urn:schemas-microsoft-com:office:word' xmlns='http://www.w3.org/TR/REC-html40'><head><meta charset='utf-8'></head><body style="font-family:'Khmer OS Siemreap',sans-serif;font-size:12pt;">${txt}</body></html>`;
  downloadBlob(new Blob(['\ufeff', html], { type: 'application/msword' }), 'ocr-document.doc');
});


/* === TAB 6: PDF MERGE & SPLIT === */
const pdfMergeFiles = [];
let pdfSplitFileData = null, pdfSplitTotalPages = 0;

document.getElementById('pdfMergeInput').addEventListener('change', (e) => {
  Array.from(e.target.files).forEach(f => pdfMergeFiles.push(f)); renderPdfMergeList(); e.target.value = '';
});

function renderPdfMergeList() {
  const list = document.getElementById('pdfMergeList');
  document.getElementById('btnMergePdf').disabled = pdfMergeFiles.length === 0;
  if (pdfMergeFiles.length === 0) { list.innerHTML = '<div class="sub-text center-pad">មិនទាន់មានឯកសារទេ</div>'; return; }
  list.innerHTML = '';
  pdfMergeFiles.forEach((f, idx) => {
    const row = document.createElement('div'); row.className = 'pdf-item';
    row.innerHTML = `<span class="pdf-item-name">${idx + 1}. ${f.name}</span>`;
    const up = document.createElement('button'); up.className = 'btn btn-sm'; up.textContent = '↑'; up.disabled = idx === 0;
    up.onclick = () => { [pdfMergeFiles[idx - 1], pdfMergeFiles[idx]] = [pdfMergeFiles[idx], pdfMergeFiles[idx - 1]]; renderPdfMergeList(); };
    const down = document.createElement('button'); down.className = 'btn btn-sm'; down.textContent = '↓'; down.disabled = idx === pdfMergeFiles.length - 1;
    down.onclick = () => { [pdfMergeFiles[idx + 1], pdfMergeFiles[idx]] = [pdfMergeFiles[idx], pdfMergeFiles[idx + 1]]; renderPdfMergeList(); };
    const del = document.createElement('button'); del.className = 'btn btn-sm btn-danger'; del.textContent = '✕';
    del.onclick = () => { pdfMergeFiles.splice(idx, 1); renderPdfMergeList(); };
    row.append(up, down, del); list.appendChild(row);
  });
}

async function imageFileToJpgBytes(file) {
  return new Promise(res => {
    const url = URL.createObjectURL(file), im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
      c.getContext('2d').drawImage(im, 0, 0);
      c.toBlob(async b => { URL.revokeObjectURL(url); res(await b.arrayBuffer()); }, 'image/jpeg', 0.94);
    };
    im.src = url;
  });
}

document.getElementById('btnMergePdf').addEventListener('click', async () => {
  if (!window.PDFLib || pdfMergeFiles.length === 0) return;
  const merged = await PDFLib.PDFDocument.create();
  for (const file of pdfMergeFiles) {
    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      const src = await PDFLib.PDFDocument.load(await file.arrayBuffer());
      (await merged.copyPages(src, src.getPageIndices())).forEach(p => merged.addPage(p));
    } else {
      const img = await merged.embedJpg(await imageFileToJpgBytes(file));
      const page = merged.addPage([img.width, img.height]);
      page.drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    }
  }
  downloadBlob(new Blob([await merged.save()], { type: 'application/pdf' }), 'merged-document.pdf');
});

document.getElementById('pdfSplitInput').addEventListener('change', async (e) => {
  const file = e.target.files[0]; if (!file || !window.PDFLib) return;
  pdfSplitFileData = await file.arrayBuffer();
  pdfSplitTotalPages = (await PDFLib.PDFDocument.load(pdfSplitFileData)).getPageCount();
  document.getElementById('pdfSplitInfo').textContent = `ឯកសារ: ${file.name} | ចំនួនទំព័រសរុប៖ ${pdfSplitTotalPages} ទំព័រ`;
  document.getElementById('btnSplitSinglePdf').disabled = false;
  document.getElementById('btnSplitSeparatePdfs').disabled = false;
  e.target.value = '';
});

function parsePageIndices(rangeStr, total) {
  if (!rangeStr.trim()) return Array.from({ length: total }, (_, i) => i);
  const set = new Set();
  rangeStr.split(',').forEach(part => {
    const m = part.trim().match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return;
    for (let p = Math.max(1, +m[1]); p <= Math.min(total, m[2] ? +m[2] : +m[1]); p++) set.add(p - 1);
  });
  return Array.from(set).sort((a, b) => a - b);
}

document.getElementById('btnSplitSinglePdf').addEventListener('click', async () => {
  if (!pdfSplitFileData) return;
  const indices = parsePageIndices(document.getElementById('pdfSplitRange').value, pdfSplitTotalPages);
  if (indices.length === 0) { alert('សូមបញ្ចូលលេខទំព័រឱ្យត្រឹមត្រូវ!'); return; }
  const src = await PDFLib.PDFDocument.load(pdfSplitFileData), out = await PDFLib.PDFDocument.create();
  (await out.copyPages(src, indices)).forEach(p => out.addPage(p));
  downloadBlob(new Blob([await out.save()], { type: 'application/pdf' }), 'extracted-pages.pdf');
});

document.getElementById('btnSplitSeparatePdfs').addEventListener('click', async () => {
  if (!pdfSplitFileData) return;
  const indices = parsePageIndices(document.getElementById('pdfSplitRange').value, pdfSplitTotalPages);
  if (indices.length === 0) { alert('សូមបញ្ចូលលេខទំព័រឱ្យត្រឹមត្រូវ!'); return; }
  const src = await PDFLib.PDFDocument.load(pdfSplitFileData);
  for (const idx of indices) {
    const single = await PDFLib.PDFDocument.create();
    single.addPage((await single.copyPages(src, [idx]))[0]);
    downloadBlob(new Blob([await single.save()], { type: 'application/pdf' }), `page-${idx + 1}.pdf`);
  }
});

renderIdCardA4();
// END OF EXTRA-TOOLS.JS
