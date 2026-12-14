const scanSourceCanvas = document.getElementById('scanSourceCanvas');
const scanResultCanvas = document.getElementById('scanResultCanvas');
const scanSrcCtx = scanSourceCanvas.getContext('2d');

window.scanState = {
  origCanvas: document.createElement('canvas'),
  corners: [],
  draggingIdx: -1,
  mode: 'magic',
  whiten: 1.35,
  brightness: 0,
  sharpness: 1.30,
  hasScanned: false
};

document.getElementById('scanInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const maxDim = 2400;
    let w = img.naturalWidth, h = img.naturalHeight;
    if (Math.max(w, h) > maxDim) {
      const s = maxDim / Math.max(w, h);
      w = Math.round(w * s); h = Math.round(h * s);
    }
    scanState.origCanvas.width = w;
    scanState.origCanvas.height = h;
    scanState.origCanvas.getContext('2d').drawImage(img, 0, 0, w, h);

    scanState.corners = detectPaperCorners(scanState.origCanvas);
    drawSourceWithCorners();
    document.getElementById('btnRunScan').disabled = false;
    runDocumentScan();
    URL.revokeObjectURL(url);
  };
  img.src = url;
  e.target.value = '';
});

function orderCorners(pts) {
  const sum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const rem = [sum[1], sum[2]].sort((a, b) => (a.y - a.x) - (b.y - b.x));
  return [sum[0], rem[0], sum[3], rem[1]];
}

function detectPaperCorners(srcCanvas) {
  const fallback = [{ x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 }, { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 }];
  if (!window.cvReadyFlag || !window.cv || !window.cv.Mat) return fallback;

  const scale = Math.min(1, 600 / srcCanvas.width);
  const w = Math.round(srcCanvas.width * scale), h = Math.round(srcCanvas.height * scale);
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  tmp.getContext('2d').drawImage(srcCanvas, 0, 0, w, h);

  let src = null, gray = null, blur = null, edges = null, kernel = null, contours = null, hierarchy = null;
  try {
    src = cv.imread(tmp);
    gray = new cv.Mat(); blur = new cv.Mat(); edges = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);
    cv.Canny(blur, edges, 45, 140);
    kernel = cv.Mat.ones(5, 5, cv.CV_8U);
    cv.dilate(edges, edges, kernel);
    cv.erode(edges, edges, kernel);

    contours = new cv.MatVector(); hierarchy = new cv.Mat();
    cv.findContours(edges, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    let bestArea = (w * h) * 0.14, bestQuad = null;
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area > bestArea) {
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.025 * cv.arcLength(cnt, true), true);
        if (approx.rows === 4 && cv.isContourConvex(approx)) {
          bestArea = area;
          bestQuad = [];
          for (let j = 0; j < 4; j++) bestQuad.push({ x: approx.data32S[j * 2] / w, y: approx.data32S[j * 2 + 1] / h });
        }
        approx.delete();
      }
      cnt.delete();
    }
    return bestQuad ? orderCorners(bestQuad) : fallback;
  } catch { return fallback; }
  finally {
    if (src) src.delete(); if (gray) gray.delete(); if (blur) blur.delete();
    if (edges) edges.delete(); if (kernel) kernel.delete();
    if (contours) contours.delete(); if (hierarchy) hierarchy.delete();
  }
}

function drawSourceWithCorners() {
  const orig = scanState.origCanvas;
  if (!orig.width) return;

  const scale = Math.min(1, 740 / Math.max(orig.width, orig.height));
  const pw = Math.round(orig.width * scale), ph = Math.round(orig.height * scale);
  scanSourceCanvas.width = pw; scanSourceCanvas.height = ph;
  scanSrcCtx.drawImage(orig, 0, 0, pw, ph);

  const pts = scanState.corners.map(c => ({ x: c.x * pw, y: c.y * ph }));
  if (pts.length !== 4) return;

  scanSrcCtx.save();
  scanSrcCtx.fillStyle = 'rgba(15, 23, 42, 0.35)';
  scanSrcCtx.beginPath();
  scanSrcCtx.rect(0, 0, pw, ph);
  scanSrcCtx.moveTo(pts[0].x, pts[0].y);
  scanSrcCtx.lineTo(pts[3].x, pts[3].y);
  scanSrcCtx.lineTo(pts[2].x, pts[2].y);
  scanSrcCtx.lineTo(pts[1].x, pts[1].y);
  scanSrcCtx.closePath();
  scanSrcCtx.fill('evenodd');

  scanSrcCtx.strokeStyle = '#38bdf8';
  scanSrcCtx.lineWidth = 3;
  scanSrcCtx.beginPath();
  scanSrcCtx.moveTo(pts[0].x, pts[0].y);
  pts.slice(1).forEach(p => scanSrcCtx.lineTo(p.x, p.y));
  scanSrcCtx.closePath();
  scanSrcCtx.stroke();

  pts.forEach((p, idx) => {
    scanSrcCtx.beginPath();
    scanSrcCtx.arc(p.x, p.y, 12, 0, Math.PI * 2);
    scanSrcCtx.fillStyle = idx === scanState.draggingIdx ? '#f59e0b' : '#2563eb';
    scanSrcCtx.fill();
    scanSrcCtx.lineWidth = 3; scanSrcCtx.strokeStyle = '#ffffff'; scanSrcCtx.stroke();
  });

  // 3.5x Zoom Magnifier Loupe
  if (scanState.draggingIdx !== -1) {
    const cNorm = scanState.corners[scanState.draggingIdx];
    const p = pts[scanState.draggingIdx];
    const r = 68, zoom = 3.5;
    let lx = p.x, ly = p.y - r - 34;
    if (ly - r < 8) ly = p.y + r + 34;
    lx = Math.max(r + 8, Math.min(pw - r - 8, lx));
    ly = Math.max(r + 8, Math.min(ph - r - 8, ly));

    const cropHalf = (r / scale) / zoom;
    scanSrcCtx.save();
    scanSrcCtx.beginPath(); scanSrcCtx.arc(lx, ly, r, 0, Math.PI * 2);
    scanSrcCtx.fillStyle = '#0f172a'; scanSrcCtx.fill(); scanSrcCtx.clip();
    scanSrcCtx.drawImage(orig, cNorm.x * orig.width - cropHalf, cNorm.y * orig.height - cropHalf, cropHalf * 2, cropHalf * 2, lx - r, ly - r, r * 2, r * 2);
    scanSrcCtx.strokeStyle = '#38bdf8'; scanSrcCtx.lineWidth = 2;
    scanSrcCtx.beginPath(); scanSrcCtx.moveTo(lx - 18, ly); scanSrcCtx.lineTo(lx + 18, ly);
    scanSrcCtx.moveTo(lx, ly - 18); scanSrcCtx.lineTo(lx, ly + 18); scanSrcCtx.stroke();
    scanSrcCtx.restore();

    scanSrcCtx.beginPath(); scanSrcCtx.arc(lx, ly, r, 0, Math.PI * 2);
    scanSrcCtx.lineWidth = 4; scanSrcCtx.strokeStyle = '#f59e0b'; scanSrcCtx.stroke();
  }
  scanSrcCtx.restore();
}

scanSourceCanvas.addEventListener('pointerdown', (e) => {
  if (scanState.corners.length !== 4) return;
  const pos = getCanvasPointerPos(scanSourceCanvas, e);
  let minDist = 34, hit = -1;
  scanState.corners.forEach((c, idx) => {
    const d = Math.hypot(pos.x - c.x * scanSourceCanvas.width, pos.y - c.y * scanSourceCanvas.height);
    if (d < minDist) { minDist = d; hit = idx; }
  });
  if (hit !== -1) {
    scanState.draggingIdx = hit;
    scanSourceCanvas.setPointerCapture(e.pointerId);
    drawSourceWithCorners();
  }
});

scanSourceCanvas.addEventListener('pointermove', (e) => {
  if (scanState.draggingIdx === -1) return;
  const pos = getCanvasPointerPos(scanSourceCanvas, e);
  scanState.corners[scanState.draggingIdx] = {
    x: Math.max(0, Math.min(1, pos.x / scanSourceCanvas.width)),
    y: Math.max(0, Math.min(1, pos.y / scanSourceCanvas.height))
  };
  drawSourceWithCorners();
});

scanSourceCanvas.addEventListener('pointerup', () => {
  if (scanState.draggingIdx !== -1) { scanState.draggingIdx = -1; drawSourceWithCorners(); }
});

document.querySelectorAll('#scanModeGroup .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#scanModeGroup .seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    scanState.mode = btn.dataset.mode;
    if (scanState.origCanvas.width) runDocumentScan();
  });
});

document.getElementById('scanWhiten').addEventListener('input', (e) => {
  scanState.whiten = parseFloat(e.target.value);
  document.getElementById('scanWhitenVal').textContent = scanState.whiten.toFixed(2);
});
document.getElementById('scanBright').addEventListener('input', (e) => {
  scanState.brightness = parseInt(e.target.value, 10);
  document.getElementById('scanBrightVal').textContent = scanState.brightness;
});
document.getElementById('scanSharp').addEventListener('input', (e) => {
  scanState.sharpness = parseFloat(e.target.value);
  document.getElementById('scanSharpVal').textContent = scanState.sharpness.toFixed(2);
});
['scanWhiten', 'scanBright', 'scanSharp', 'scanLockA4'].forEach(id => {
  document.getElementById(id).addEventListener('change', () => { if (scanState.origCanvas.width) runDocumentScan(); });
});
document.getElementById('btnRunScan').addEventListener('click', runDocumentScan);

function runDocumentScan() {
  const orig = scanState.origCanvas;
  if (!orig.width) return;
  const loader = document.getElementById('scanLoader');
  loader.classList.add('show');

  setTimeout(() => {
    try {
      const pts = scanState.corners.map(c => ({ x: c.x * orig.width, y: c.y * orig.height }));
      let outW = Math.max(200, Math.round(Math.max(Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y), Math.hypot(pts[2].x - pts[3].x, pts[2].y - pts[3].y))));
      let outH = Math.max(200, Math.round(Math.max(Math.hypot(pts[3].x - pts[0].x, pts[3].y - pts[0].y), Math.hypot(pts[2].x - pts[1].x, pts[2].y - pts[1].y))));

      if (document.getElementById('scanLockA4').checked) {
        if (outH >= outW) outH = Math.round(outW * 1.4142);
        else outW = Math.round(outH * 1.4142);
      }

      if (window.cvReadyFlag && window.cv && window.cv.Mat) {
        processScanWithOpenCV(orig, pts, outW, outH);
      } else {
        scanResultCanvas.width = outW; scanResultCanvas.height = outH;
        scanResultCanvas.getContext('2d').drawImage(orig, 0, 0, outW, outH);
      }

      scanState.hasScanned = true;
      ['btnRotateScan', 'btnDownloadScanPng', 'btnDownloadScanPdf', 'btnPrintScan', 'btnSendScanToPrint', 'btnSendScanToOcr'].forEach(id => {
        document.getElementById(id).disabled = false;
      });
    } finally { loader.classList.remove('show'); }
  }, 30);
}

function normalizeIlluminationChannel(chMat, outW, outH) {
  const sw = Math.max(32, Math.round(outW / 5)), sh = Math.max(32, Math.round(outH / 5));
  const small = new cv.Mat(), dilated = new cv.Mat(), blurred = new cv.Mat(), bg = new cv.Mat(), norm = new cv.Mat();
  const kernel = cv.Mat.ones(9, 9, cv.CV_8U);
  try {
    cv.resize(chMat, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
    cv.dilate(small, dilated, kernel);
    cv.GaussianBlur(dilated, blurred, new cv.Size(19, 19), 0);
    cv.resize(blurred, bg, new cv.Size(outW, outH), 0, 0, cv.INTER_LINEAR);
    cv.divide(chMat, bg, norm, 255);
    return norm;
  } finally { small.delete(); dilated.delete(); blurred.delete(); bg.delete(); kernel.delete(); }
}

function applyColorVibrancyAndPaperSnap(canvas, vibrancy, whiteSnap) {
  const ctx = canvas.getContext('2d');
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data, sat = Math.max(1.0, vibrancy);
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    r = lum + (r - lum) * sat; g = lum + (g - lum) * sat; b = lum + (b - lum) * sat;
    const minCh = Math.min(r, g, b);
    if (minCh > whiteSnap && Math.max(r, g, b) - minCh < 28) r = g = b = 255;
    d[i] = Math.max(0, Math.min(255, r));
    d[i + 1] = Math.max(0, Math.min(255, g));
    d[i + 2] = Math.max(0, Math.min(255, b));
  }
  ctx.putImageData(imgData, 0, 0);
}

function processScanWithOpenCV(origCanvas, pts, outW, outH) {
  const { mode, whiten, brightness, sharpness } = scanState;
  let src = null, srcTri = null, dstTri = null, M = null, warped = null;
  let rgb = null, planes = null, outChannels = null, merged = null, finalMat = null;
  try {
    src = cv.imread(origCanvas);
    srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [pts[0].x, pts[0].y, pts[1].x, pts[1].y, pts[2].x, pts[2].y, pts[3].x, pts[3].y]);
    dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]);
    M = cv.getPerspectiveTransform(srcTri, dstTri);
    warped = new cv.Mat();
    cv.warpPerspective(src, warped, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);

    if (mode === 'orig') { cv.imshow(scanResultCanvas, warped); return; }

    if (mode === 'magic' || mode === 'ultra') {
      rgb = new cv.Mat(); cv.cvtColor(warped, rgb, cv.COLOR_RGBA2RGB);
      planes = new cv.MatVector(); cv.split(rgb, planes);
      outChannels = new cv.MatVector();
      const n0 = normalizeIlluminationChannel(planes.get(0), outW, outH);
      const n1 = normalizeIlluminationChannel(planes.get(1), outW, outH);
      const n2 = normalizeIlluminationChannel(planes.get(2), outW, outH);
      outChannels.push_back(n0); outChannels.push_back(n1); outChannels.push_back(n2);
      merged = new cv.Mat(); cv.merge(outChannels, merged);

      const alpha = mode === 'ultra' ? whiten * 1.18 : whiten;
      const boosted = new cv.Mat(), gauss = new cv.Mat();
      merged.convertTo(boosted, -1, alpha, -(alpha - 1) * 95 + brightness);
      const sw = mode === 'ultra' ? Math.max(1.4, sharpness * 1.1) : sharpness;
      cv.GaussianBlur(boosted, gauss, new cv.Size(0, 0), 1.1);
      finalMat = new cv.Mat();
      cv.addWeighted(boosted, sw, gauss, -(sw - 1), 0, finalMat);

      cv.imshow(scanResultCanvas, finalMat);
      applyColorVibrancyAndPaperSnap(scanResultCanvas, sharpness, mode === 'ultra' ? 205 : 224);
      n0.delete(); n1.delete(); n2.delete(); boosted.delete(); gauss.delete();
    } else if (mode === 'gray') {
      const gray = new cv.Mat(); cv.cvtColor(warped, gray, cv.COLOR_RGBA2GRAY);
      const norm = normalizeIlluminationChannel(gray, outW, outH);
      finalMat = new cv.Mat();
      norm.convertTo(finalMat, -1, whiten, -(whiten - 1) * 85 + brightness);
      cv.imshow(scanResultCanvas, finalMat);
      gray.delete(); norm.delete();
    } else if (mode === 'bw') {
      const gray = new cv.Mat(); cv.cvtColor(warped, gray, cv.COLOR_RGBA2GRAY);
      const norm = normalizeIlluminationChannel(gray, outW, outH);
      finalMat = new cv.Mat();
      const blockSize = Math.max(15, Math.round(Math.min(outW, outH) / 45) | 1);
      cv.adaptiveThreshold(norm, finalMat, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, blockSize, 13);
      cv.imshow(scanResultCanvas, finalMat);
      gray.delete(); norm.delete();
    }
  } finally {
    if (src) src.delete(); if (srcTri) srcTri.delete(); if (dstTri) dstTri.delete();
    if (M) M.delete(); if (warped) warped.delete(); if (rgb) rgb.delete();
    if (planes) planes.delete(); if (outChannels) outChannels.delete();
    if (merged) merged.delete(); if (finalMat) finalMat.delete();
  }
}

document.getElementById('btnRotateScan').addEventListener('click', () => {
  if (!scanState.hasScanned) return;
  const tmp = document.createElement('canvas');
  tmp.width = scanResultCanvas.height; tmp.height = scanResultCanvas.width;
  const ctx = tmp.getContext('2d');
  ctx.translate(tmp.width / 2, tmp.height / 2); ctx.rotate(Math.PI / 2);
  ctx.drawImage(scanResultCanvas, -scanResultCanvas.width / 2, -scanResultCanvas.height / 2);
  scanResultCanvas.width = tmp.width; scanResultCanvas.height = tmp.height;
  scanResultCanvas.getContext('2d').drawImage(tmp, 0, 0);
});

document.getElementById('btnDownloadScanPng').addEventListener('click', () => downloadCanvas(scanResultCanvas, 'scanned-camscanner-pro.png'));
document.getElementById('btnDownloadScanPdf').addEventListener('click', () => {
  const { jsPDF } = window.jspdf;
  const isLand = scanResultCanvas.width > scanResultCanvas.height;
  const doc = new jsPDF({ orientation: isLand ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight();
  const r = Math.min(pw / scanResultCanvas.width, ph / scanResultCanvas.height);
  doc.addImage(scanResultCanvas.toDataURL('image/jpeg', 0.94), 'JPEG', (pw - scanResultCanvas.width * r) / 2, (ph - scanResultCanvas.height * r) / 2, scanResultCanvas.width * r, scanResultCanvas.height * r);
  doc.save('scanned-document-a4.pdf');
});
document.getElementById('btnPrintScan').addEventListener('click', () => {
  printDataUrl(scanResultCanvas.toDataURL('image/png'), scanResultCanvas.width > scanResultCanvas.height ? 'A4 landscape' : 'A4 portrait');
});
document.getElementById('btnSendScanToPrint').addEventListener('click', () => {
  addPhotoToPrintTray(scanResultCanvas.toDataURL('image/png'), 'Scanned');
  switchToTab('tab-print');
});
document.getElementById('btnSendScanToOcr').addEventListener('click', () => {
  setOcrSourceDataUrl(scanResultCanvas.toDataURL('image/png'));
  switchToTab('tab-ocr');
});
