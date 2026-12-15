const scanSourceCanvas = document.getElementById('scanSourceCanvas');
const scanResultCanvas = document.getElementById('scanResultCanvas');
const scanSrcCtx = scanSourceCanvas.getContext('2d');

const ASPECT_RATIOS = {
  auto: null,
  a4: 297 / 210,
  letter: 11 / 8.5,
  idcard: 85.6 / 53.98
};

window.scanState = {
  origCanvas: document.createElement('canvas'),
  mesh: {
    corners: [
      { x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 },
      { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 }
    ],
    mids: [
      { x: 0.50, y: 0.06 }, { x: 0.94, y: 0.50 },
      { x: 0.50, y: 0.94 }, { x: 0.06, y: 0.50 }
    ]
  },
  draggingType: null,
  draggingIdx: -1,
  mode: 'magic',       // Default to Magic Pro (CamScanner look)
  aspectLock: 'auto',
  whiten: 1.45,
  brightness: 0,
  sharpness: 1.35,
  showGrid: true,
  hasScanned: false
};

// Sync UI defaults for optimal CamScanner Pro output
(function initScannerDefaults() {
  const whitenEl = document.getElementById('scanWhiten');
  const sharpEl = document.getElementById('scanSharp');
  if (whitenEl) {
    whitenEl.value = '1.45';
    document.getElementById('scanWhitenVal').textContent = '1.45';
  }
  if (sharpEl) {
    sharpEl.value = '1.35';
    document.getElementById('scanSharpVal').textContent = '1.35';
  }
  document.querySelectorAll('#scanModeGroup .seg-btn').forEach(b => {
    b.classList.toggle('active', b.dataset.mode === 'magic');
  });
})();

/* ============================================================================
   UNIT-SQUARE TO QUAD HOMOGRAPHY + COONS DEWARP GRID (Float32Array)
   ============================================================================ */
function computeUnitToQuadHomography(cornersPx) {
  const [p0, p1, p2, p3] = cornersPx;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;

  if (Math.abs(det) < 1e-5) {
    return (u, v) => ({
      x: (1 - u) * (1 - v) * p0.x + u * (1 - v) * p1.x + u * v * p2.x + (1 - u) * v * p3.x,
      y: (1 - u) * (1 - v) * p0.y + u * (1 - v) * p1.y + u * v * p2.y + (1 - u) * v * p3.y
    });
  }

  const g = (sx * dy2 - sy * dx2) / det;
  const h = (dx1 * sy - dy1 * sx) / det;
  const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + h * p3.x, c = p0.x;
  const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + h * p3.y, f = p0.y;

  return (u, v) => {
    const denom = 1 + g * u + h * v;
    return { x: (a * u + b * v + c) / denom, y: (d * u + e * v + f) / denom };
  };
}

function getStraightMidpoints(corners) {
  const proj = computeUnitToQuadHomography(corners);
  return [proj(0.5, 0.0), proj(1.0, 0.5), proj(0.5, 1.0), proj(0.0, 0.5)];
}

function resetMidsToStraight() {
  scanState.mesh.mids = getStraightMidpoints(scanState.mesh.corners);
}

function buildDewarpGrid(meshPx, cols = 41, rows = 41) {
  const proj = computeUnitToQuadHomography(meshPx.corners);
  const straightMids = getStraightMidpoints(meshPx.corners);
  const dTop = { x: meshPx.mids[0].x - straightMids[0].x, y: meshPx.mids[0].y - straightMids[0].y };
  const dRight = { x: meshPx.mids[1].x - straightMids[1].x, y: meshPx.mids[1].y - straightMids[1].y };
  const dBot = { x: meshPx.mids[2].x - straightMids[2].x, y: meshPx.mids[2].y - straightMids[2].y };
  const dLeft = { x: meshPx.mids[3].x - straightMids[3].x, y: meshPx.mids[3].y - straightMids[3].y };

  const dx = new Float32Array(cols * rows);
  const dy = new Float32Array(cols * rows);

  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1), bv = 4 * v * (1 - v);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1), bu = 4 * u * (1 - u);
      const base = proj(u, v), idx = r * cols + c;
      dx[idx] = base.x + bu * (1 - v) * dTop.x + bu * v * dBot.x + bv * (1 - u) * dLeft.x + bv * u * dRight.x;
      dy[idx] = base.y + bu * (1 - v) * dTop.y + bu * v * dBot.y + bv * (1 - u) * dLeft.y + bv * u * dRight.y;
    }
  }
  return { cols, rows, dx, dy };
}

function sampleDewarpGrid(grid, outW, outH) {
  const mapX = new Float32Array(outW * outH);
  const mapY = new Float32Array(outW * outH);
  const { cols, rows, dx, dy } = grid;
  const maxC = cols - 1, maxR = rows - 1;
  const denomX = Math.max(1, outW - 1), denomY = Math.max(1, outH - 1);

  for (let y = 0; y < outH; y++) {
    const gy = (y / denomY) * maxR, r0 = Math.min(maxR - 1, Math.floor(gy)), ty = gy - r0;
    const row0 = r0 * cols, row1 = (r0 + 1) * cols;
    for (let x = 0; x < outW; x++) {
      const gx = (x / denomX) * maxC, c0 = Math.min(maxC - 1, Math.floor(gx)), tx = gx - c0;
      const i00 = row0 + c0, i10 = i00 + 1, i01 = row1 + c0, i11 = i01 + 1;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      const outIdx = y * outW + x;
      mapX[outIdx] = w00 * dx[i00] + w10 * dx[i10] + w01 * dx[i01] + w11 * dx[i11];
      mapY[outIdx] = w00 * dy[i00] + w10 * dy[i10] + w01 * dy[i01] + w11 * dy[i11];
    }
  }
  return { mapX, mapY };
}

/* ============================================================================
   UPLOAD & SMART PAPER DETECTION (OTSU + CANNY)
   ============================================================================ */
document.getElementById('scanInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    const maxDim = 2200;
    let w = img.naturalWidth, h = img.naturalHeight;
    if (Math.max(w, h) > maxDim) {
      const s = maxDim / Math.max(w, h);
      w = Math.round(w * s); h = Math.round(h * s);
    }
    scanState.origCanvas.width = w;
    scanState.origCanvas.height = h;
    scanState.origCanvas.getContext('2d').drawImage(img, 0, 0, w, h);

    scanState.mesh.corners = detectPaperCorners(scanState.origCanvas);
    resetMidsToStraight();
    drawSourceWithMesh();

    ['btnRunScan', 'btnAutoDetect', 'btnResetCurve'].forEach(id => {
      document.getElementById(id).disabled = false;
    });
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

function findLargestQuadFromBinary(binMat, w, h) {
  const contours = new cv.MatVector(), hierarchy = new cv.Mat();
  let bestArea = (w * h) * 0.16, maxArea = (w * h) * 0.96, bestQuad = null;
  try {
    cv.findContours(binMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i), area = cv.contourArea(cnt);
      if (area > bestArea && area < maxArea) {
        const approx = new cv.Mat();
        cv.approxPolyDP(cnt, approx, 0.025 * cv.arcLength(cnt, true), true);
        if (approx.rows === 4 && cv.isContourConvex(approx)) {
          bestArea = area;
          bestQuad = [];
          for (let j = 0; j < 4; j++) {
            bestQuad.push({ x: approx.data32S[j * 2] / w, y: approx.data32S[j * 2 + 1] / h });
          }
        }
        approx.delete();
      }
      cnt.delete();
    }
    return bestQuad ? { quad: orderCorners(bestQuad), area: bestArea } : null;
  } finally {
    contours.delete(); hierarchy.delete();
  }
}

function detectPaperCorners(srcCanvas) {
  const fallback = [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
  if (!window.cvReadyFlag || !window.cv || !window.cv.Mat) return fallback;

  const scale = Math.min(1, 500 / srcCanvas.width);
  const w = Math.round(srcCanvas.width * scale), h = Math.round(srcCanvas.height * scale);
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  tmp.getContext('2d').drawImage(srcCanvas, 0, 0, w, h);

  let src = null, gray = null, smooth = null, otsu = null, edges = null, kernel = null;
  try {
    src = cv.imread(tmp);
    gray = new cv.Mat(); smooth = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    // Strong smooth erases wooden desk grain while preserving bright paper rectangle
    cv.GaussianBlur(gray, smooth, new cv.Size(9, 9), 0);

    // Strategy 1: Otsu Bright-Paper Segmentation (best for white document on dark/wood desk)
    otsu = new cv.Mat();
    cv.threshold(smooth, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    kernel = cv.Mat.ones(7, 7, cv.CV_8U);
    cv.morphologyEx(otsu, otsu, cv.MORPH_CLOSE, kernel);
    const resOtsu = findLargestQuadFromBinary(otsu, w, h);
    if (resOtsu) return resOtsu.quad;

    // Strategy 2: Canny Edge Fallback
    edges = new cv.Mat();
    cv.Canny(smooth, edges, 40, 120);
    cv.dilate(edges, edges, kernel);
    const resCanny = findLargestQuadFromBinary(edges, w, h);
    return resCanny ? resCanny.quad : fallback;
  } catch { return fallback; }
  finally {
    if (src) src.delete(); if (gray) gray.delete(); if (smooth) smooth.delete();
    if (otsu) otsu.delete(); if (edges) edges.delete(); if (kernel) kernel.delete();
  }
}

/* ============================================================================
   INTERACTIVE 8-POINT DOCUMENT MESH + 3.5x ZOOM LOUPE
   ============================================================================ */
function drawSourceWithMesh() {
  const orig = scanState.origCanvas;
  if (!orig.width) return;

  const scale = Math.min(1, 740 / Math.max(orig.width, orig.height));
  const pw = Math.round(orig.width * scale), ph = Math.round(orig.height * scale);
  scanSourceCanvas.width = pw; scanSourceCanvas.height = ph;
  scanSrcCtx.drawImage(orig, 0, 0, pw, ph);

  const meshPx = {
    corners: scanState.mesh.corners.map(p => ({ x: p.x * pw, y: p.y * ph })),
    mids: scanState.mesh.mids.map(p => ({ x: p.x * pw, y: p.y * ph }))
  };
  const grid = buildDewarpGrid(meshPx, 17, 17);
  const { cols, rows, dx, dy } = grid;

  scanSrcCtx.save();
  scanSrcCtx.save();
  scanSrcCtx.beginPath();
  scanSrcCtx.rect(0, 0, pw, ph);
  for (let c = 0; c < cols; c++) { const i = c; if (c === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = 1; r < rows; r++) { const i = r * cols + (cols - 1); scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let c = cols - 2; c >= 0; c--) { const i = (rows - 1) * cols + c; scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = rows - 2; r >= 0; r--) { const i = r * cols; scanSrcCtx.lineTo(dx[i], dy[i]); }
  scanSrcCtx.closePath();
  scanSrcCtx.fillStyle = 'rgba(15, 23, 42, 0.35)';
  scanSrcCtx.fill('evenodd');
  scanSrcCtx.restore();

  if (scanState.showGrid) {
    scanSrcCtx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    scanSrcCtx.lineWidth = 1;
    for (let r = 4; r < rows - 1; r += 4) {
      scanSrcCtx.beginPath();
      for (let c = 0; c < cols; c++) { const i = r * cols + c; if (c === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]); }
      scanSrcCtx.stroke();
    }
    for (let c = 4; c < cols - 1; c += 4) {
      scanSrcCtx.beginPath();
      for (let r = 0; r < rows; r++) { const i = r * cols + c; if (r === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]); }
      scanSrcCtx.stroke();
    }
  }

  scanSrcCtx.strokeStyle = '#38bdf8';
  scanSrcCtx.lineWidth = 2.8;
  scanSrcCtx.beginPath();
  for (let c = 0; c < cols; c++) { const i = c; if (c === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = 1; r < rows; r++) { const i = r * cols + (cols - 1); scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let c = cols - 2; c >= 0; c--) { const i = (rows - 1) * cols + c; scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = rows - 2; r >= 0; r--) { const i = r * cols; scanSrcCtx.lineTo(dx[i], dy[i]); }
  scanSrcCtx.stroke();

  meshPx.mids.forEach((p, idx) => {
    const active = scanState.draggingType === 'mid' && scanState.draggingIdx === idx;
    scanSrcCtx.save();
    scanSrcCtx.translate(p.x, p.y); scanSrcCtx.rotate(Math.PI / 4);
    scanSrcCtx.fillStyle = active ? '#f59e0b' : '#0f766e';
    scanSrcCtx.strokeStyle = '#ffffff'; scanSrcCtx.lineWidth = 2.5;
    scanSrcCtx.fillRect(-7, -7, 14, 14); scanSrcCtx.strokeRect(-7, -7, 14, 14);
    scanSrcCtx.restore();
  });

  meshPx.corners.forEach((p, idx) => {
    const active = scanState.draggingType === 'corner' && scanState.draggingIdx === idx;
    scanSrcCtx.beginPath();
    scanSrcCtx.arc(p.x, p.y, 11, 0, Math.PI * 2);
    scanSrcCtx.fillStyle = active ? '#f59e0b' : '#2563eb';
    scanSrcCtx.fill();
    scanSrcCtx.lineWidth = 3; scanSrcCtx.strokeStyle = '#ffffff'; scanSrcCtx.stroke();
  });

  if (scanState.draggingType !== null && scanState.draggingIdx !== -1) {
    const cNorm = scanState.draggingType === 'corner' ? scanState.mesh.corners[scanState.draggingIdx] : scanState.mesh.mids[scanState.draggingIdx];
    const p = { x: cNorm.x * pw, y: cNorm.y * ph };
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
  if (!scanState.origCanvas.width) return;
  const pos = getCanvasPointerPos(scanSourceCanvas, e);
  let minDist = 30, hitType = null, hitIdx = -1;
  scanState.mesh.corners.forEach((c, idx) => {
    const d = Math.hypot(pos.x - c.x * scanSourceCanvas.width, pos.y - c.y * scanSourceCanvas.height);
    if (d < minDist) { minDist = d; hitType = 'corner'; hitIdx = idx; }
  });
  scanState.mesh.mids.forEach((m, idx) => {
    const d = Math.hypot(pos.x - m.x * scanSourceCanvas.width, pos.y - m.y * scanSourceCanvas.height);
    if (d < minDist) { minDist = d; hitType = 'mid'; hitIdx = idx; }
  });
  if (hitType) {
    scanState.draggingType = hitType; scanState.draggingIdx = hitIdx;
    scanSourceCanvas.setPointerCapture(e.pointerId); drawSourceWithMesh();
  }
});

scanSourceCanvas.addEventListener('pointermove', (e) => {
  if (!scanState.draggingType) return;
  const pos = getCanvasPointerPos(scanSourceCanvas, e);
  const nx = Math.max(0, Math.min(1, pos.x / scanSourceCanvas.width));
  const ny = Math.max(0, Math.min(1, pos.y / scanSourceCanvas.height));
  if (scanState.draggingType === 'corner') {
    const oldMids = getStraightMidpoints(scanState.mesh.corners);
    const offsets = scanState.mesh.mids.map((m, i) => ({ x: m.x - oldMids[i].x, y: m.y - oldMids[i].y }));
    scanState.mesh.corners[scanState.draggingIdx] = { x: nx, y: ny };
    const newMids = getStraightMidpoints(scanState.mesh.corners);
    scanState.mesh.mids = newMids.map((m, i) => ({
      x: Math.max(0, Math.min(1, m.x + offsets[i].x)),
      y: Math.max(0, Math.min(1, m.y + offsets[i].y))
    }));
  } else {
    scanState.mesh.mids[scanState.draggingIdx] = { x: nx, y: ny };
  }
  drawSourceWithMesh();
});

scanSourceCanvas.addEventListener('pointerup', () => {
  if (scanState.draggingType) { scanState.draggingType = null; scanState.draggingIdx = -1; drawSourceWithMesh(); }
});

/* ============================================================================
   CONTROLS, CAMSCANNER PRO ENHANCEMENT & BLEED-THROUGH REMOVAL
   ============================================================================ */
document.querySelectorAll('#scanModeGroup .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#scanModeGroup .seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    scanState.mode = btn.dataset.mode;
    if (scanState.origCanvas.width) runDocumentScan();
  });
});

document.getElementById('scanAspectLock').addEventListener('change', (e) => {
  scanState.aspectLock = e.target.value; if (scanState.origCanvas.width) runDocumentScan();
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
['scanWhiten', 'scanBright', 'scanSharp'].forEach(id => {
  document.getElementById(id).addEventListener('change', () => { if (scanState.origCanvas.width) runDocumentScan(); });
});
document.getElementById('scanShowGrid').addEventListener('change', (e) => {
  scanState.showGrid = e.target.checked; drawSourceWithMesh();
});
document.getElementById('btnResetCurve').addEventListener('click', () => {
  resetMidsToStraight(); drawSourceWithMesh(); runDocumentScan();
});
document.getElementById('btnAutoDetect').addEventListener('click', () => {
  scanState.mesh.corners = detectPaperCorners(scanState.origCanvas);
  resetMidsToStraight(); drawSourceWithMesh(); runDocumentScan();
});
document.getElementById('btnRunScan').addEventListener('click', runDocumentScan);

function runDocumentScan() {
  const orig = scanState.origCanvas;
  if (!orig.width) return;
  const loader = document.getElementById('scanLoader');
  loader.classList.add('show');

  setTimeout(() => {
    try {
      const meshPx = {
        corners: scanState.mesh.corners.map(c => ({ x: c.x * orig.width, y: c.y * orig.height })),
        mids: scanState.mesh.mids.map(m => ({ x: m.x * orig.width, y: m.y * orig.height }))
      };
      const [tl, tr, br, bl] = meshPx.corners;
      let outW = Math.max(240, Math.round(Math.max(Math.hypot(tr.x - tl.x, tr.y - tl.y), Math.hypot(br.x - bl.x, br.y - bl.y))));
      let outH = Math.max(240, Math.round(Math.max(Math.hypot(bl.x - tl.x, bl.y - tl.y), Math.hypot(br.x - tr.x, br.y - tr.y))));

      const ratio = ASPECT_RATIOS[scanState.aspectLock];
      if (ratio) {
        const isLandscape = outW > outH;
        if (scanState.aspectLock === 'idcard') {
          if (isLandscape) outH = Math.round(outW / ratio); else outW = Math.round(outH / ratio);
        } else {
          if (isLandscape) outW = Math.round(outH * ratio); else outH = Math.round(outW * ratio);
        }
      }

      const maxOut = 2100;
      if (Math.max(outW, outH) > maxOut) {
        const s = maxOut / Math.max(outW, outH);
        outW = Math.round(outW * s); outH = Math.round(outH * s);
      }

      if (window.cvReadyFlag && window.cv && window.cv.Mat) {
        processScanWithOpenCV(orig, meshPx, outW, outH);
      } else {
        scanResultCanvas.width = outW; scanResultCanvas.height = outH;
        scanResultCanvas.getContext('2d').drawImage(orig, 0, 0, outW, outH);
      }

      scanState.hasScanned = true;
      ['btnRotateScan', 'btnAddScanPage', 'btnDownloadScanPng', 'btnDownloadScanPdf', 'btnPrintScan', 'btnSendScanToPrint', 'btnSendScanToOcr'].forEach(id => {
        document.getElementById(id).disabled = false;
      });
    } finally { loader.classLi
