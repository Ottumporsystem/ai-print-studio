const scanSourceCanvas = document.getElementById('scanSourceCanvas');
const scanResultCanvas = document.getElementById('scanResultCanvas');
const scanSrcCtx = scanSourceCanvas.getContext('2d');

// Aspect ratios (height / width for portrait base)
const ASPECT_RATIOS = {
  auto: null,
  a4: 297 / 210,       // 1.41428
  letter: 11 / 8.5,    // 1.29411
  idcard: 85.6 / 53.98 // 1.58577
};

window.scanState = {
  origCanvas: document.createElement('canvas'),
  // DocumentMesh normalized (0..1) relative to origCanvas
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
  draggingType: null, // 'corner' | 'mid' | null
  draggingIdx: -1,
  mode: 'auto_pro',   // ScanFilter: auto_pro | original | magic | bw | grayscale | lighten
  aspectLock: 'auto', // AspectLock: auto | a4 | letter | idcard
  whiten: 1.30,
  brightness: 0,
  sharpness: 1.30,
  showGrid: true,
  hasScanned: false
};

/* ============================================================================
   UNIT-SQUARE TO QUAD HOMOGRAPHY + COONS DEWARP GRID (Float32Array)
   ============================================================================ */
function computeUnitToQuadHomography(cornersPx) {
  const [p0, p1, p2, p3] = cornersPx; // TL, TR, BR, BL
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
    return {
      x: (a * u + b * v + c) / denom,
      y: (d * u + e * v + f) / denom
    };
  };
}

function getStraightMidpoints(corners) {
  const proj = computeUnitToQuadHomography(corners);
  return [
    proj(0.5, 0.0), // Top
    proj(1.0, 0.5), // Right
    proj(0.5, 1.0), // Bottom
    proj(0.0, 0.5)  // Left
  ];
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
    const v = r / (rows - 1);
    const bv = 4 * v * (1 - v);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const bu = 4 * u * (1 - u);
      const base = proj(u, v);
      const idx = r * cols + c;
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
    const gy = (y / denomY) * maxR;
    const r0 = Math.min(maxR - 1, Math.floor(gy));
    const ty = gy - r0;
    const rowOff0 = r0 * cols, rowOff1 = (r0 + 1) * cols;

    for (let x = 0; x < outW; x++) {
      const gx = (x / denomX) * maxC;
      const c0 = Math.min(maxC - 1, Math.floor(gx));
      const tx = gx - c0;

      const i00 = rowOff0 + c0, i10 = i00 + 1;
      const i01 = rowOff1 + c0, i11 = i01 + 1;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty);
      const w01 = (1 - tx) * ty, w11 = tx * ty;

      const outIdx = y * outW + x;
      mapX[outIdx] = w00 * dx[i00] + w10 * dx[i10] + w01 * dx[i01] + w11 * dx[i11];
      mapY[outIdx] = w00 * dy[i00] + w10 * dy[i10] + w01 * dy[i01] + w11 * dy[i11];
    }
  }
  return { mapX, mapY };
}

/* ============================================================================
   UPLOAD & AUTO EDGE DETECTION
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
          for (let j = 0; j < 4; j++) {
            bestQuad.push({ x: approx.data32S[j * 2] / w, y: approx.data32S[j * 2 + 1] / h });
          }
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

  // Outer curved boundary polygon
  scanSrcCtx.beginPath();
  for (let c = 0; c < cols; c++) {
    const i = c;
    if (c === 0) scanSrcCtx.moveTo(dx[i], dy[i]);
    else scanSrcCtx.lineTo(dx[i], dy[i]);
  }
  for (let r = 1; r < rows; r++) { const i = r * cols + (cols - 1); scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let c = cols - 2; c >= 0; c--) { const i = (rows - 1) * cols + c; scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = rows - 2; r >= 0; r--) { const i = r * cols; scanSrcCtx.lineTo(dx[i], dy[i]); }
  scanSrcCtx.closePath();

  // Dim outside mesh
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

  // Draw inner DewarpGrid lines
  if (scanState.showGrid) {
    scanSrcCtx.strokeStyle = 'rgba(56, 189, 248, 0.45)';
    scanSrcCtx.lineWidth = 1;
    for (let r = 4; r < rows - 1; r += 4) {
      scanSrcCtx.beginPath();
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (c === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]);
      }
      scanSrcCtx.stroke();
    }
    for (let c = 4; c < cols - 1; c += 4) {
      scanSrcCtx.beginPath();
      for (let r = 0; r < rows; r++) {
        const i = r * cols + c;
        if (r === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]);
      }
      scanSrcCtx.stroke();
    }
  }

  // Draw curved border
  scanSrcCtx.strokeStyle = '#38bdf8';
  scanSrcCtx.lineWidth = 2.8;
  scanSrcCtx.beginPath();
  for (let c = 0; c < cols; c++) { const i = c; if (c === 0) scanSrcCtx.moveTo(dx[i], dy[i]); else scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = 1; r < rows; r++) { const i = r * cols + (cols - 1); scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let c = cols - 2; c >= 0; c--) { const i = (rows - 1) * cols + c; scanSrcCtx.lineTo(dx[i], dy[i]); }
  for (let r = rows - 2; r >= 0; r--) { const i = r * cols; scanSrcCtx.lineTo(dx[i], dy[i]); }
  scanSrcCtx.stroke();

  // Draw 4 Midpoint Curve Handles (Teal Diamonds)
  meshPx.mids.forEach((p, idx) => {
    const active = scanState.draggingType === 'mid' && scanState.draggingIdx === idx;
    scanSrcCtx.save();
    scanSrcCtx.translate(p.x, p.y);
    scanSrcCtx.rotate(Math.PI / 4);
    scanSrcCtx.fillStyle = active ? '#f59e0b' : '#0f766e';
    scanSrcCtx.strokeStyle = '#ffffff';
    scanSrcCtx.lineWidth = 2.5;
    scanSrcCtx.fillRect(-7, -7, 14, 14);
    scanSrcCtx.strokeRect(-7, -7, 14, 14);
    scanSrcCtx.restore();
  });

  // Draw 4 Corner Handles (Blue Circles)
  meshPx.corners.forEach((p, idx) => {
    const active = scanState.draggingType === 'corner' && scanState.draggingIdx === idx;
    scanSrcCtx.beginPath();
    scanSrcCtx.arc(p.x, p.y, 11, 0, Math.PI * 2);
    scanSrcCtx.fillStyle = active ? '#f59e0b' : '#2563eb';
    scanSrcCtx.fill();
    scanSrcCtx.lineWidth = 3;
    scanSrcCtx.strokeStyle = '#ffffff';
    scanSrcCtx.stroke();
  });

  // Draw 3.5x Zoom Loupe while dragging any handle
  if (scanState.draggingType !== null && scanState.draggingIdx !== -1) {
    const cNorm = scanState.draggingType === 'corner'
      ? scanState.mesh.corners[scanState.draggingIdx]
      : scanState.mesh.mids[scanState.draggingIdx];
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
    scanState.draggingType = hitType;
    scanState.draggingIdx = hitIdx;
    scanSourceCanvas.setPointerCapture(e.pointerId);
    drawSourceWithMesh();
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
  if (scanState.draggingType) {
    scanState.draggingType = null;
    scanState.draggingIdx = -1;
    drawSourceWithMesh();
  }
});

/* ============================================================================
   CONTROLS, SCANNING & 6 SCANFILTER MODES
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
  scanState.aspectLock = e.target.value;
  if (scanState.origCanvas.width) runDocumentScan();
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
  scanState.showGrid = e.target.checked;
  drawSourceWithMesh();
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

      // Apply AspectLock
      const ratio = ASPECT_RATIOS[scanState.aspectLock];
      if (ratio) {
        const isLandscape = outW > outH;
        if (scanState.aspectLock === 'idcard') {
          if (isLandscape) outH = Math.round(outW / ratio);
          else outW = Math.round(outH / ratio);
        } else {
          if (isLandscape) outW = Math.round(outH * ratio);
          else outH = Math.round(outW * ratio);
        }
      }

      // Cap output to keep processing instantaneous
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

function processScanWithOpenCV(origCanvas, meshPx, outW, outH) {
  const { mode, whiten, brightness, sharpness } = scanState;
  const grid = buildDewarpGrid(meshPx, 41, 41);
  const { mapX, mapY } = sampleDewarpGrid(grid, outW, outH);

  let src = null, matMapX = null, matMapY = null, warped = null;
  let rgb = null, planes = null, outChannels = null, merged = null, finalMat = null;
  try {
    src = cv.imread(origCanvas);
    matMapX = cv.matFromArray(outH, outW, cv.CV_32FC1, mapX);
    matMapY = cv.matFromArray(outH, outW, cv.CV_32FC1, mapY);
    warped = new cv.Mat();
    cv.remap(src, warped, matMapX, matMapY, cv.INTER_LINEAR, cv.BORDER_REPLICATE);

    if (mode === 'original') { cv.imshow(scanResultCanvas, warped); return; }

    if (mode === 'auto_pro' || mode === 'magic' || mode === 'lighten') {
      rgb = new cv.Mat(); cv.cvtColor(warped, rgb, cv.COLOR_RGBA2RGB);
      planes = new cv.MatVector(); cv.split(rgb, planes);
      outChannels = new cv.MatVector();
      const n0 = normalizeIlluminationChannel(planes.get(0), outW, outH);
      const n1 = normalizeIlluminationChannel(planes.get(1), outW, outH);
      const n2 = normalizeIlluminationChannel(planes.get(2), outW, outH);
      outChannels.push_back(n0); outChannels.push_back(n1); outChannels.push_back(n2);
      merged = new cv.Mat(); cv.merge(outChannels, merged);

      if (mode === 'lighten') {
        // Gentle illumination clean + brighten while preserving photo gradients
        const soft = new cv.Mat();
        cv.addWeighted(rgb, 0.35, merged, 0.65, 0, soft);
        finalMat = new cv.Mat();
        soft.convertTo(finalMat, -1, 1.06, 8 + brightness);
        cv.imshow(scanResultCanvas, finalMat);
        soft.delete();
      } else {
        const alpha = mode === 'magic' ? whiten * 1.15 : whiten;
        const boosted = new cv.Mat(), gauss = new cv.Mat();
        merged.convertTo(boosted, -1, alpha, -(alpha - 1) * 92 + brightness);
        const sw = mode === 'magic' ? Math.max(1.35, sharpness * 1.08) : sharpness;
        cv.GaussianBlur(boosted, gauss, new cv.Size(0, 0), 1.1);
        finalMat = new cv.Mat();
        cv.addWeighted(boosted, sw, gauss, -(sw - 1), 0, finalMat);
        cv.imshow(scanResultCanvas, finalMat);
        applyColorVibrancyAndPaperSnap(scanResultCanvas, sharpness, mode === 'magic' ? 208 : 225);
        boosted.delete(); gauss.delete();
      }
      n0.delete(); n1.delete(); n2.delete();
    } else if (mode === 'grayscale') {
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
    if (src) src.delete(); if (matMapX) matMapX.delete(); if (matMapY) matMapY.delete();
    if (warped) warped.delete(); if (rgb) rgb.delete(); if (planes) planes.delete();
    if (outChannels) outChannels.delete(); if (merged) merged.delete(); if (finalMat) finalMat.delete();
  }
}

/* ============================================================================
   MULTI-PAGE DOCUMENTITEM TRAY & EXPORTS
   ============================================================================ */
let activeScanDocId = null;

function renderScanDocTray() {
  const tray = document.getElementById('scanDocTray');
  const docs = window.DocumentStore.filter(d => d.source === 'scanner');
  document.getElementById('btnExportAllScanPdf').disabled = docs.length === 0;
  if (docs.length === 0) {
    tray.innerHTML = '<span class="sub-text">ចុច "➕ រក្សាទុកទំព័រ" ដើម្បីប្រមូលឯកសារច្រើនទំព័រជា PDF តែមួយ</span>';
    return;
  }
  tray.innerHTML = '';
  docs.forEach((doc, idx) => {
    const card = document.createElement('div');
    card.className = 'doc-item-card' + (doc.id === activeScanDocId ? ' active' : '');
    const im = document.createElement('img'); im.src = doc.dataUrl;
    const num = document.createElement('span'); num.className = 'doc-item-num'; num.textContent = `P${idx + 1}`;
    const del = document.createElement('button'); del.className = 'doc-item-del'; del.textContent = '×';
    del.onclick = (e) => {
      e.stopPropagation();
      const i = window.DocumentStore.findIndex(d => d.id === doc.id);
      if (i !== -1) window.DocumentStore.splice(i, 1);
      renderScanDocTray();
    };
    card.onclick = () => {
      activeScanDocId = doc.id;
      const previewImg = new Image();
      previewImg.onload = () => {
        scanResultCanvas.width = previewImg.naturalWidth;
        scanResultCanvas.height = previewImg.naturalHeight;
        scanResultCanvas.getContext('2d').drawImage(previewImg, 0, 0);
      };
      previewImg.src = doc.dataUrl;
      renderScanDocTray();
    };
    card.append(im, num, del);
    tray.appendChild(card);
  });
}

document.getElementById('btnAddScanPage').addEventListener('click', () => {
  if (!scanState.hasScanned) return;
  const item = createDocumentItem({
    name: `Page_${window.DocumentStore.length + 1}`,
    dataUrl: scanResultCanvas.toDataURL('image/jpeg', 0.94),
    width: scanResultCanvas.width,
    height: scanResultCanvas.height,
    source: 'scanner'
  });
  activeScanDocId = item.id;
  renderScanDocTray();
});

document.getElementById('btnExportAllScanPdf').addEventListener('click', () => {
  const docs = window.DocumentStore.filter(d => d.source === 'scanner');
  if (docs.length === 0) return;
  const { jsPDF } = window.jspdf;
  let pdf = null;
  docs.forEach((d, idx) => {
    const isLand = d.width > d.height;
    if (idx === 0) pdf = new jsPDF({ orientation: isLand ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
    else pdf.addPage('a4', isLand ? 'landscape' : 'portrait');
    const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight();
    const r = Math.min(pw / d.width, ph / d.height);
    pdf.addImage(d.dataUrl, 'JPEG', (pw - d.width * r) / 2, (ph - d.height * r) / 2, d.width * r, d.height * r);
  });
  pdf.save(`scanned-${docs.length}-pages-a4.pdf`);
});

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

document.getElementById('btnDownloadScanPng').addEventListener('click', () => downloadCanvas(scanResultCanvas, 'scanned-pro.png'));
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
