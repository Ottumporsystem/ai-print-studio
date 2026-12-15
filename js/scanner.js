window.scannerLoadedFlag = true;
const scanSourceCanvas = document.getElementById('scanSourceCanvas');
const scanResultCanvas = document.getElementById('scanResultCanvas');
const scanSrcCtx = scanSourceCanvas.getContext('2d');
const scanStatusMsg = document.getElementById('scanStatusMsg');

function setScanStatus(msg, isError = false) {
  if (!scanStatusMsg) return;
  scanStatusMsg.style.color = isError ? '#dc2626' : '#15803d';
  scanStatusMsg.textContent = msg;
}
setScanStatus('✅ ប្រព័ន្ធស្កេនរួចរាល់ — សូមជ្រើសរើសរូបភាព');

const ASPECT_RATIOS = { auto: null, a4: 297 / 210, letter: 11 / 8.5, idcard: 85.6 / 53.98 };
window.scanState = {
  origCanvas: document.createElement('canvas'),
  mesh: {
    corners: [{ x: 0.06, y: 0.06 }, { x: 0.94, y: 0.06 }, { x: 0.94, y: 0.94 }, { x: 0.06, y: 0.94 }],
    mids: [{ x: 0.5, y: 0.06 }, { x: 0.94, y: 0.5 }, { x: 0.5, y: 0.94 }, { x: 0.06, y: 0.5 }]
  },
  draggingType: null, draggingIdx: -1,
  mode: 'magic', aspectLock: 'auto', whiten: 1.45, brightness: 0, sharpness: 1.35, showGrid: true, hasScanned: false
};

function computeHomography(c) {
  const [p0, p1, p2, p3] = c;
  const dx1 = p1.x - p2.x, dx2 = p3.x - p2.x, sx = p0.x - p1.x + p2.x - p3.x;
  const dy1 = p1.y - p2.y, dy2 = p3.y - p2.y, sy = p0.y - p1.y + p2.y - p3.y;
  const det = dx1 * dy2 - dx2 * dy1;
  if (Math.abs(det) < 1e-5) {
    return (u, v) => ({
      x: (1 - u) * (1 - v) * p0.x + u * (1 - v) * p1.x + u * v * p2.x + (1 - u) * v * p3.x,
      y: (1 - u) * (1 - v) * p0.y + u * (1 - v) * p1.y + u * v * p2.y + (1 - u) * v * p3.y
    });
  }
  const g = (sx * dy2 - sy * dx2) / det, h = (dx1 * sy - dy1 * sx) / det;
  const a = p1.x - p0.x + g * p1.x, b = p3.x - p0.x + h * p3.x;
  const d = p1.y - p0.y + g * p1.y, e = p3.y - p0.y + h * p3.y;
  return (u, v) => { const w = 1 + g * u + h * v; return { x: (a * u + b * v + p0.x) / w, y: (d * u + e * v + p0.y) / w }; };
}

function getStraightMidpoints(corners) {
  const p = computeHomography(corners);
  return [p(0.5, 0), p(1, 0.5), p(0.5, 1), p(0, 0.5)];
}
function resetMidsToStraight() { scanState.mesh.mids = getStraightMidpoints(scanState.mesh.corners); }

function buildDewarpGrid(meshPx, cols = 41, rows = 41) {
  const proj = computeHomography(meshPx.corners), sm = getStraightMidpoints(meshPx.corners);
  const dt = { x: meshPx.mids[0].x - sm[0].x, y: meshPx.mids[0].y - sm[0].y };
  const dr = { x: meshPx.mids[1].x - sm[1].x, y: meshPx.mids[1].y - sm[1].y };
  const db = { x: meshPx.mids[2].x - sm[2].x, y: meshPx.mids[2].y - sm[2].y };
  const dl = { x: meshPx.mids[3].x - sm[3].x, y: meshPx.mids[3].y - sm[3].y };
  const dx = new Float32Array(cols * rows), dy = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const v = r / (rows - 1), bv = 4 * v * (1 - v);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1), bu = 4 * u * (1 - u), base = proj(u, v), i = r * cols + c;
      dx[i] = base.x + bu * (1 - v) * dt.x + bu * v * db.x + bv * (1 - u) * dl.x + bv * u * dr.x;
      dy[i] = base.y + bu * (1 - v) * dt.y + bu * v * db.y + bv * (1 - u) * dl.y + bv * u * dr.y;
    }
  }
  return { cols, rows, dx, dy };
}

function sampleDewarpGrid(grid, outW, outH) {
  const mapX = new Float32Array(outW * outH), mapY = new Float32Array(outW * outH);
  const { cols, rows, dx, dy } = grid, mC = cols - 1, mR = rows - 1;
  const dX = Math.max(1, outW - 1), dY = Math.max(1, outH - 1);
  for (let y = 0; y < outH; y++) {
    const gy = (y / dY) * mR, r0 = Math.min(mR - 1, gy | 0), ty = gy - r0, row0 = r0 * cols, row1 = row0 + cols;
    for (let x = 0; x < outW; x++) {
      const gx = (x / dX) * mC, c0 = Math.min(mC - 1, gx | 0), tx = gx - c0;
      const i00 = row0 + c0, i10 = i00 + 1, i01 = row1 + c0, i11 = i01 + 1;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty, out = y * outW + x;
      mapX[out] = w00 * dx[i00] + w10 * dx[i10] + w01 * dx[i01] + w11 * dx[i11];
      mapY[out] = w00 * dy[i00] + w10 * dy[i10] + w01 * dy[i01] + w11 * dy[i11];
    }
  }
  return { mapX, mapY };
}

document.getElementById('scanInput').addEventListener('change', (e) => {
  const input = e.target, file = input.files && input.files[0];
  if (!file) return;
  setScanStatus(`⏳ កំពុងផ្ទុករូបភាព: ${file.name}...`);

  const handleImage = (img) => {
    try {
      const maxDim = 2000;
      let w = img.naturalWidth, h = img.naturalHeight;
      if (Math.max(w, h) > maxDim) { const s = maxDim / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
      scanState.origCanvas.width = w; scanState.origCanvas.height = h;
      scanState.origCanvas.getContext('2d').drawImage(img, 0, 0, w, h);

      scanState.mesh.corners = [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
      resetMidsToStraight();
      drawSourceWithMesh();
      scanResultCanvas.width = w; scanResultCanvas.height = h;
      scanResultCanvas.getContext('2d').drawImage(scanState.origCanvas, 0, 0);

      ['btnRunScan', 'btnAutoDetect', 'btnResetCurve', 'btnRotateScan', 'btnAddScanPage',
       'btnDownloadScanPng', 'btnDownloadScanPdf', 'btnPrintScan', 'btnSendScanToPrint', 'btnSendScanToOcr'].forEach(id => {
        const el = document.getElementById(id); if (el) el.disabled = false;
      });
      setScanStatus(`✅ បានផ្ទុក (${w}×${h} px) កំពុងចាប់គែម...`);
      scanSourceCanvas.scrollIntoView({ behavior: 'smooth', block: 'center' });

      setTimeout(() => {
        try { scanState.mesh.corners = detectPaperCorners(scanState.origCanvas); resetMidsToStraight(); drawSourceWithMesh(); } catch {}
        runDocumentScan();
      }, 50);
    } catch (err) { setScanStatus('❌ Error: ' + err.message, true); }
    finally { input.value = ''; }
  };

  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { URL.revokeObjectURL(url); handleImage(img); };
  img.onerror = () => {
    URL.revokeObjectURL(url);
    const fr = new FileReader();
    fr.onload = () => {
      const im2 = new Image();
      im2.onload = () => handleImage(im2);
      im2.onerror = () => { input.value = ''; setScanStatus('❌ មិនអាចបើករូបនេះបានទេ (សូមប្រើ JPG/PNG)', true); };
      im2.src = fr.result;
    };
    fr.readAsDataURL(file);
  };
  img.src = url;
});

function orderCorners(pts) {
  const sum = [...pts].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const rem = [sum[1], sum[2]].sort((a, b) => (a.y - a.x) - (b.y - b.x));
  return [sum[0], rem[0], sum[3], rem[1]];
}
function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; a += q[i].x * q[j].y - q[j].x * q[i].y; }
  return Math.abs(a) * 0.5;
}
function isValidQuad(q, w, h) {
  const area = quadArea(q);
  if (area < w * h * 0.14 || area > w * h * 0.985) return false;
  for (let i = 0; i < 4; i++) {
    const a = q[(i + 3) % 4], b = q[i], c = q[(i + 1) % 4];
    const l1 = Math.hypot(a.x - b.x, a.y - b.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
    if (l1 < Math.min(w, h) * 0.14 || l2 < Math.min(w, h) * 0.14) return false;
    const deg = Math.acos(Math.max(-1, Math.min(1, ((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / (l1 * l2)))) * 57.2958;
    if (deg < 42 || deg > 138) return false;
  }
  return true;
}

function extractHullCorners(pts) {
  if (pts.length < 4) return null;
  let bestAng = 0, bestArea = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const p1 = pts[i], p2 = pts[(i + 1) % pts.length], ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    let minU = 1e9, maxU = -1e9, minV = 1e9, maxV = -1e9;
    for (const p of pts) {
      const u = p.x * ca + p.y * sa, v = -p.x * sa + p.y * ca;
      if (u < minU) minU = u; if (u > maxU) maxU = u; if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    if ((maxU - minU) * (maxV - minV) < bestArea) { bestArea = (maxU - minU) * (maxV - minV); bestAng = ang; }
  }
  const ux = Math.cos(bestAng), uy = Math.sin(bestAng), vx = -uy, vy = ux;
  return orderCorners([[ -ux - vx, -uy - vy ], [ ux - vx, uy - vy ], [ ux + vx, uy + vy ], [ -ux + vx, -uy + vy ]].map(([dx, dy]) => {
    let bp = pts[0], bd = -1e9;
    for (const p of pts) { const d = p.x * dx + p.y * dy; if (d > bd) { bd = d; bp = p; } }
    return bp;
  }));
}

function bestQuadFromBin(binMat, w, h, pad, weight) {
  const contours = new cv.MatVector(), hierarchy = new cv.Mat();
  let best = null;
  try {
    cv.findContours(binMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      let cnt = null, hull = null;
      try {
        cnt = contours.get(i);
        const area = cv.contourArea(cnt);
        if (area < w * h * 0.14) continue;
        hull = new cv.Mat(); cv.convexHull(cnt, hull, false, true);
        const hullArea = cv.contourArea(hull), peri = cv.arcLength(hull, true);
        let quad = null;
        for (const eps of [0.02, 0.03, 0.05]) {
          const ap = new cv.Mat();
          try {
            cv.approxPolyDP(hull, ap, eps * peri, true);
            if (ap.rows === 4) {
              quad = orderCorners([0, 1, 2, 3].map(j => ({ x: Math.max(0, Math.min(w, ap.data32S[j * 2] - pad)), y: Math.max(0, Math.min(h, ap.data32S[j * 2 + 1] - pad)) })));
              break;
            }
          } finally { ap.delete(); }
        }
        if (!quad && hull.rows >= 4) {
          const hp = [];
          for (let j = 0; j < hull.rows; j++) hp.push({ x: Math.max(0, Math.min(w, hull.data32S[j * 2] - pad)), y: Math.max(0, Math.min(h, hull.data32S[j * 2 + 1] - pad)) });
          quad = extractHullCorners(hp);
        }
        if (quad && isValidQuad(quad, w, h)) {
          const ar = quadArea(quad) / (w * h), sol = Math.min(1, area / Math.max(1, hullArea));
          const score = ar * sol * (ar > 0.96 ? 0.45 : 1) * weight;
          if (!best || score > best.score) best = { score, quad: quad.map(p => ({ x: p.x / w, y: p.y / h })) };
        }
      } finally { if (hull) hull.delete(); if (cnt) cnt.delete(); }
    }
    return best;
  } finally { contours.delete(); hierarchy.delete(); }
}

function detectPaperCorners(srcCanvas) {
  const fb = [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
  if (!window.cvReadyFlag || !window.cv || !window.cv.Mat) return fb;
  const s = Math.min(1, 400 / Math.max(srcCanvas.width, srcCanvas.height));
  const w = Math.round(srcCanvas.width * s), h = Math.round(srcCanvas.height * s), pad = 4, pw = w + 8, ph = h + 8;
  const tmp = document.createElement('canvas'); tmp.width = pw; tmp.height = ph;
  const tCtx = tmp.getContext('2d'); tCtx.fillStyle = '#000'; tCtx.fillRect(0, 0, pw, ph); tCtx.drawImage(srcCanvas, pad, pad, w, h);

  const imgD = tCtx.getImageData(0, 0, pw, ph).data, ps = new Uint8Array(pw * ph);
  for (let i = 0, p = 0; i < imgD.length; i += 4, p++) {
    const r = imgD[i], g = imgD[i + 1], b = imgD[i + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b), mn = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const v = (0.299 * r + 0.587 * g + 0.114 * b) - (mx - mn) * 0.85;
    ps[p] = v < 0 ? 0 : (v > 255 ? 255 : v);
  }

  let src = null, gray = null, sm = null, smooth = null, o1 = null, o2 = null, ed = null, morph = null, k9 = null, k5 = null;
  const cands = [];
  try {
    k9 = cv.Mat.ones(9, 9, cv.CV_8U); k5 = cv.Mat.ones(5, 5, cv.CV_8U); smooth = new cv.Mat(); morph = new cv.Mat();
    sm = cv.matFromArray(ph, pw, cv.CV_8UC1, ps);
    cv.GaussianBlur(sm, smooth, new cv.Size(7, 7), 0);
    o1 = new cv.Mat(); cv.threshold(smooth, o1, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.dilate(o1, morph, k9); cv.erode(morph, o1, k9);
    const c1 = bestQuadFromBin(o1, w, h, pad, 1.15); if (c1) cands.push(c1);

    src = cv.imread(tmp); gray = new cv.Mat(); cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, smooth, new cv.Size(7, 7), 0);
    o2 = new cv.Mat(); cv.threshold(smooth, o2, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.dilate(o2, morph, k9); cv.erode(morph, o2, k9);
    const c2 = bestQuadFromBin(o2, w, h, pad, 1.05); if (c2) cands.push(c2);

    ed = new cv.Mat();
    for (const [t1, t2] of [[30, 95], [55, 160]]) {
      cv.Canny(smooth, ed, t1, t2); cv.dilate(ed, morph, k9); cv.erode(morph, ed, k5);
      const c3 = bestQuadFromBin(ed, w, h, pad, 0.95); if (c3) cands.push(c3);
    }
    if (!cands.length) return fb;
    cands.sort((a, b) => b.score - a.score); return cands[0].quad;
  } catch { return fb; }
  finally { [src, gray, sm, smooth, o1, o2, ed, morph, k9, k5].forEach(m => m && m.delete()); }
}

function drawSourceWithMesh() {
  const orig = scanState.origCanvas; if (!orig.width) return;
  const scale = Math.min(1, 740 / Math.max(orig.width, orig.height));
  const pw = Math.round(orig.width * scale), ph = Math.round(orig.height * scale);
  scanSourceCanvas.width = pw; scanSourceCanvas.height = ph;
  scanSrcCtx.drawImage(orig, 0, 0, pw, ph);

  const meshPx = { corners: scanState.mesh.corners.map(p => ({ x: p.x * pw, y: p.y * ph })), mids: scanState.mesh.mids.map(p => ({ x: p.x * pw, y: p.y * ph })) };
  const { cols, rows, dx, dy } = buildDewarpGrid(meshPx, 17, 17);

  const traceBoundary = (ctx) => {
    for (let c = 0; c < cols; c++) { const i = c; c === 0 ? ctx.moveTo(dx[i], dy[i]) : ctx.lineTo(dx[i], dy[i]); }
    for (let r = 1; r < rows; r++) { const i = r * cols + cols - 1; ctx.lineTo(dx[i], dy[i]); }
    for (let c = cols - 2; c >= 0; c--) { const i = (rows - 1) * cols + c; ctx.lineTo(dx[i], dy[i]); }
    for (let r = rows - 2; r >= 0; r--) { const i = r * cols; ctx.lineTo(dx[i], dy[i]); }
  };

  scanSrcCtx.save();
  scanSrcCtx.beginPath(); scanSrcCtx.rect(0, 0, pw, ph); traceBoundary(scanSrcCtx); scanSrcCtx.closePath();
  scanSrcCtx.fillStyle = 'rgba(15, 23, 42, 0.35)'; scanSrcCtx.fill('evenodd');

  if (scanState.showGrid) {
    scanSrcCtx.strokeStyle = 'rgba(56, 189, 248, 0.45)'; scanSrcCtx.lineWidth = 1;
    for (let r = 4; r < rows - 1; r += 4) { scanSrcCtx.beginPath(); for (let c = 0; c < cols; c++) { const i = r * cols + c; c === 0 ? scanSrcCtx.moveTo(dx[i], dy[i]) : scanSrcCtx.lineTo(dx[i], dy[i]); } scanSrcCtx.stroke(); }
    for (let c = 4; c < cols - 1; c += 4) { scanSrcCtx.beginPath(); for (let r = 0; r < rows; r++) { const i = r * cols + c; r === 0 ? scanSrcCtx.moveTo(dx[i], dy[i]) : scanSrcCtx.lineTo(dx[i], dy[i]); } scanSrcCtx.stroke(); }
  }

  scanSrcCtx.strokeStyle = '#38bdf8'; scanSrcCtx.lineWidth = 2.8; scanSrcCtx.beginPath(); traceBoundary(scanSrcCtx); scanSrcCtx.stroke();

  meshPx.mids.forEach((p, idx) => {
    scanSrcCtx.save(); scanSrcCtx.translate(p.x, p.y); scanSrcCtx.rotate(Math.PI / 4);
    scanSrcCtx.fillStyle = scanState.draggingType === 'mid' && scanState.draggingIdx === idx ? '#f59e0b' : '#0f766e';
    scanSrcCtx.strokeStyle = '#fff'; scanSrcCtx.lineWidth = 2.5; scanSrcCtx.fillRect(-7, -7, 14, 14); scanSrcCtx.strokeRect(-7, -7, 14, 14);
    scanSrcCtx.restore();
  });
  meshPx.corners.forEach((p, idx) => {
    scanSrcCtx.beginPath(); scanSrcCtx.arc(p.x, p.y, 11, 0, Math.PI * 2);
    scanSrcCtx.fillStyle = scanState.draggingType === 'corner' && scanState.draggingIdx === idx ? '#f59e0b' : '#2563eb';
    scanSrcCtx.fill(); scanSrcCtx.lineWidth = 3; scanSrcCtx.strokeStyle = '#fff'; scanSrcCtx.stroke();
  });

  if (scanState.draggingType !== null && scanState.draggingIdx !== -1) {
    const cn = scanState.draggingType === 'corner' ? scanState.mesh.corners[scanState.draggingIdx] : scanState.mesh.mids[scanState.draggingIdx];
    const p = { x: cn.x * pw, y: cn.y * ph }, r = 68, zoom = 3.5;
    let lx = Math.max(r + 8, Math.min(pw - r - 8, p.x)), ly = p.y - r - 34;
    if (ly - r < 8) ly = Math.min(ph - r - 8, p.y + r + 34);
    const ch = (r / scale) / zoom;
    scanSrcCtx.save(); scanSrcCtx.beginPath(); scanSrcCtx.arc(lx, ly, r, 0, Math.PI * 2); scanSrcCtx.fillStyle = '#0f172a'; scanSrcCtx.fill(); scanSrcCtx.clip();
    scanSrcCtx.drawImage(orig, cn.x * orig.width - ch, cn.y * orig.height - ch, ch * 2, ch * 2, lx - r, ly - r, r * 2, r * 2);
    scanSrcCtx.strokeStyle = '#38bdf8'; scanSrcCtx.lineWidth = 2; scanSrcCtx.beginPath();
    scanSrcCtx.moveTo(lx - 18, ly); scanSrcCtx.lineTo(lx + 18, ly); scanSrcCtx.moveTo(lx, ly - 18); scanSrcCtx.lineTo(lx, ly + 18); scanSrcCtx.stroke();
    scanSrcCtx.restore();
    scanSrcCtx.beginPath(); scanSrcCtx.arc(lx, ly, r, 0, Math.PI * 2); scanSrcCtx.lineWidth = 4; scanSrcCtx.strokeStyle = '#f59e0b'; scanSrcCtx.stroke();
  }
  scanSrcCtx.restore();
}

scanSourceCanvas.addEventListener('pointerdown', (e) => {
  if (!scanState.origCanvas.width) return;
  const pos = getCanvasPointerPos(scanSourceCanvas, e);
  let md = 32, ht = null, hi = -1;
  scanState.mesh.corners.forEach((c, i) => { const d = Math.hypot(pos.x - c.x * scanSourceCanvas.width, pos.y - c.y * scanSourceCanvas.height); if (d < md) { md = d; ht = 'corner'; hi = i; } });
  scanState.mesh.mids.forEach((m, i) => { const d = Math.hypot(pos.x - m.x * scanSourceCanvas.width, pos.y - m.y * scanSourceCanvas.height); if (d < md) { md = d; ht = 'mid'; hi = i; } });
  if (ht) { scanState.draggingType = ht; scanState.draggingIdx = hi; scanSourceCanvas.setPointerCapture(e.pointerId); drawSourceWithMesh(); }
});
scanSourceCanvas.addEventListener('pointermove', (e) => {
  if (!scanState.draggingType) return;
  const pos = getCanvasPointerPos(scanSourceCanvas, e);
  const nx = Math.max(0, Math.min(1, pos.x / scanSourceCanvas.width)), ny = Math.max(0, Math.min(1, pos.y / scanSourceCanvas.height));
  if (scanState.draggingType === 'corner') {
    const om = getStraightMidpoints(scanState.mesh.corners), off = scanState.mesh.mids.map((m, i) => ({ x: m.x - om[i].x, y: m.y - om[i].y }));
    scanState.mesh.corners[scanState.draggingIdx] = { x: nx, y: ny };
    scanState.mesh.mids = getStraightMidpoints(scanState.mesh.corners).map((m, i) => ({ x: Math.max(0, Math.min(1, m.x + off[i].x)), y: Math.max(0, Math.min(1, m.y + off[i].y)) }));
  } else scanState.mesh.mids[scanState.draggingIdx] = { x: nx, y: ny };
  drawSourceWithMesh();
});
scanSourceCanvas.addEventListener('pointerup', () => { if (scanState.draggingType) { scanState.draggingType = null; scanState.draggingIdx = -1; drawSourceWithMesh(); } });

document.querySelectorAll('#scanModeGroup .seg-btn').forEach(btn => btn.addEventListener('click', () => {
  document.querySelectorAll('#scanModeGroup .seg-btn').forEach(b => b.classList.remove('active')); btn.classList.add('active');
  scanState.mode = btn.dataset.mode; if (scanState.origCanvas.width) runDocumentScan();
}));
document.getElementById('scanAspectLock').addEventListener('change', (e) => { scanState.aspectLock = e.target.value; if (scanState.origCanvas.width) runDocumentScan(); });
document.getElementById('scanWhiten').addEventListener('input', (e) => { scanState.whiten = +e.target.value; document.getElementById('scanWhitenVal').textContent = scanState.whiten.toFixed(2); });
document.getElementById('scanBright').addEventListener('input', (e) => { scanState.brightness = +e.target.value; document.getElementById('scanBrightVal').textContent = scanState.brightness; });
document.getElementById('scanSharp').addEventListener('input', (e) => { scanState.sharpness = +e.target.value; document.getElementById('scanSharpVal').textContent = scanState.sharpness.toFixed(2); });
['scanWhiten', 'scanBright', 'scanSharp'].forEach(id => document.getElementById(id).addEventListener('change', () => { if (scanState.origCanvas.width) runDocumentScan(); }));
document.getElementById('scanShowGrid').addEventListener('change', (e) => { scanState.showGrid = e.target.checked; drawSourceWithMesh(); });
document.getElementById('btnResetCurve').addEventListener('click', () => { resetMidsToStraight(); drawSourceWithMesh(); runDocumentScan(); });
document.getElementById('btnAutoDetect').addEventListener('click', () => { scanState.mesh.corners = detectPaperCorners(scanState.origCanvas); resetMidsToStraight(); drawSourceWithMesh(); runDocumentScan(); });
document.getElementById('btnRunScan').addEventListener('click', runDocumentScan);

function processScanPureJS(origCanvas, mPx, outW, outH) {
  const s = Math.min(1, 1300 / Math.max(outW, outH));
  const w = Math.round(outW * s), h = Math.round(outH * s);
  const { mapX, mapY } = sampleDewarpGrid(buildDewarpGrid(mPx, 41, 41), w, h);
  const ow = origCanvas.width, oh = origCanvas.height;
  const srcD = origCanvas.getContext('2d').getImageData(0, 0, ow, oh).data;
  scanResultCanvas.width = w; scanResultCanvas.height = h;
  const ctx = scanResultCanvas.getContext('2d'), dstImg = ctx.createImageData(w, h), dstD = dstImg.data;
  for (let i = 0; i < w * h; i++) {
    const sx = Math.max(0, Math.min(ow - 1, Math.round(mapX[i])));
    const sy = Math.max(0, Math.min(oh - 1, Math.round(mapY[i])));
    const si = (sy * ow + sx) * 4, di = i * 4;
    dstD[di] = srcD[si]; dstD[di + 1] = srcD[si + 1]; dstD[di + 2] = srcD[si + 2]; dstD[di + 3] = 255;
  }
  ctx.putImageData(dstImg, 0, 0);
  if (scanState.mode !== 'original') {
    applyCamScannerEnhance(scanResultCanvas, scanState.mode, scanState.whiten, scanState.brightness, scanState.sharpness);
  }
}

function runDocumentScan() {
  const orig = scanState.origCanvas; if (!orig.width) return;
  const loader = document.getElementById('scanLoader'); loader.classList.add('show');
  setTimeout(() => {
    try {
      const mPx = { corners: scanState.mesh.corners.map(c => ({ x: c.x * orig.width, y: c.y * orig.height })), mids: scanState.mesh.mids.map(m => ({ x: m.x * orig.width, y: m.y * orig.height })) };
      const [tl, tr, br, bl] = mPx.corners;
      let outW = Math.max(240, Math.round(Math.max(Math.hypot(tr.x - tl.x, tr.y - tl.y), Math.hypot(br.x - bl.x, br.y - bl.y))));
      let outH = Math.max(240, Math.round(Math.max(Math.hypot(bl.x - tl.x, bl.y - tl.y), Math.hypot(br.x - tr.x, br.y - tr.y))));
      const ratio = ASPECT_RATIOS[scanState.aspectLock];
      if (ratio) {
        const land = outW > outH;
        if (scanState.aspectLock === 'idcard') { if (land) outH = Math.round(outW / ratio); else outW = Math.round(outH / ratio); }
        else { if (land) outW = Math.round(outH * ratio); else outH = Math.round(outW * ratio); }
      }
      if (Math.max(outW, outH) > 2000) { const s = 2000 / Math.max(outW, outH); outW = Math.round(outW * s); outH = Math.round(outH * s); }

      if (window.cvReadyFlag && window.cv && window.cv.Mat) {
        processScanWithOpenCV(orig, mPx, outW, outH);
        setScanStatus(`✅ ស្កេន Pro រួចរាល់ (${outW}×${outH} px)`);
      } else {
        processScanPureJS(orig, mPx, outW, outH);
        setScanStatus(`✅ ស្កេនរួចរាល់ (Fast Mode)`);
      }
      scanState.hasScanned = true;
    } catch (err) { setScanStatus('❌ Scan Error: ' + err.message, true); }
    finally { loader.classList.remove('show'); }
  }, 30);
}

function normChannel(ch, w, h) {
  const sw = Math.max(40, Math.round(w / 4)), sh = Math.max(40, Math.round(h / 4));
  const sm = new cv.Mat(), dl = new cv.Mat(), bl = new cv.Mat(), bg = new cv.Mat(), nm = new cv.Mat(), k = cv.Mat.ones(7, 7, cv.CV_8U);
  try {
    cv.resize(ch, sm, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA); cv.dilate(sm, dl, k);
    cv.GaussianBlur(dl, bl, new cv.Size(17, 17), 0); cv.resize(bl, bg, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);
    cv.divide(ch, bg, nm, 255); return nm;
  } finally { [sm, dl, bl, bg, k].forEach(m => m.delete()); }
}

function applyCamScannerEnhance(canvas, mode, whiten, brightness, vibrancy) {
  const ctx = canvas.getContext('2d'), imgData = ctx.getImageData(0, 0, canvas.width, canvas.height), d = imgData.data;
  const baseCut = Math.max(165, Math.min(244, 244 - (whiten - 1.0) * 72 + (mode === 'magic' ? -6 : 0)));
  const blackFloor = Math.max(0, Math.min(70, 24 - brightness * 0.45)), gamma = mode === 'magic' ? 2.15 : 1.78, sat = Math.max(1.0, vibrancy);
  for (let i = 0; i < d.length; i += 4) {
    let r = d[i], g = d[i + 1], b = d[i + 2];
    const mx = r > g ? (r > b ? r : b) : (g > b ? g : b), mn = r < g ? (r < b ? r : b) : (g < b ? g : b), ch = mx - mn;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b, cut = Math.min(246, baseCut + Math.min(30, ch * 1.2));
    if (lum >= cut) { d[i] = d[i + 1] = d[i + 2] = 255; continue; }
    let t = Math.max(0, Math.min(1, (lum - blackFloor) / Math.max(30, cut - blackFloor)));
    const tl = Math.pow(t, gamma) * 255, gain = lum > 1 ? tl / lum : 0;
    r *= gain; g *= gain; b *= gain;
    if (sat > 1.0 && ch > 8) { r = tl + (r - tl) * sat; g = tl + (g - tl) * sat; b = tl + (b - tl) * sat; }
    d[i] = r < 0 ? 0 : (r > 255 ? 255 : r); d[i + 1] = g < 0 ? 0 : (g > 255 ? 255 : g); d[i + 2] = b < 0 ? 0 : (b > 255 ? 255 : b);
  }
  ctx.putImageData(imgData, 0, 0);
}

function processScanWithOpenCV(origCanvas, mPx, outW, outH) {
  const { mode, whiten, brightness, sharpness } = scanState;
  const { mapX, mapY } = sampleDewarpGrid(buildDewarpGrid(mPx, 41, 41), outW, outH);
  let src = null, mx = null, my = null, warped = null, rgb = null, pl = null, oc = null, mg = null, fm = null;
  try {
    src = cv.imread(origCanvas); mx = cv.matFromArray(outH, outW, cv.CV_32FC1, mapX); my = cv.matFromArray(outH, outW, cv.CV_32FC1, mapY);
    warped = new cv.Mat();
    try { cv.remap(src, warped, mx, my, cv.INTER_LINEAR, cv.BORDER_REPLICATE); }
    catch {
      const [tl, tr, br, bl] = mPx.corners;
      const sT = cv.matFromArray(4, 1, cv.CV_32FC2, [tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y]);
      const dT = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, outW, 0, outW, outH, 0, outH]), M = cv.getPerspectiveTransform(sT, dT);
      cv.warpPerspective(src, warped, M, new cv.Size(outW, outH), cv.INTER_LINEAR, cv.BORDER_REPLICATE);
      sT.delete(); dT.delete(); M.delete();
    }
    if (mode === 'original') { cv.imshow(scanResultCanvas, warped); return; }
    if (mode === 'auto_pro' || mode === 'magic' || mode === 'lighten') {
      rgb = new cv.Mat(); cv.cvtColor(warped, rgb, cv.COLOR_RGBA2RGB);
      pl = new cv.MatVector(); cv.split(rgb, pl); oc = new cv.MatVector();
      const n0 = normChannel(pl.get(0), outW, outH), n1 = normChannel(pl.get(1), outW, outH), n2 = normChannel(pl.get(2), outW, outH);
      oc.push_back(n0); oc.push_back(n1); oc.push_back(n2); mg = new cv.Mat(); cv.merge(oc, mg);
      if (mode === 'lighten') {
        const sf = new cv.Mat(); cv.addWeighted(rgb, 0.3, mg, 0.7, 0, sf); fm = new cv.Mat();
        sf.convertTo(fm, -1, 1.05, 8 + brightness); cv.imshow(scanResultCanvas, fm); sf.delete();
      } else {
        const gs = new cv.Mat(); cv.GaussianBlur(mg, gs, new cv.Size(0, 0), 1.0); fm = new cv.Mat();
        const sw = Math.min(1.6, Math.max(1.2, sharpness));
        cv.addWeighted(mg, sw, gs, -(sw - 1), 0, fm); cv.imshow(scanResultCanvas, fm);
        applyCamScannerEnhance(scanResultCanvas, mode, whiten, brightness, sharpness); gs.delete();
      }
      n0.delete(); n1.delete(); n2.delete();
    } else if (mode === 'grayscale') {
      const gr = new cv.Mat(); cv.cvtColor(warped, gr, cv.COLOR_RGBA2GRAY);
      const nm = normChannel(gr, outW, outH); cv.imshow(scanResultCanvas, nm);
      applyCamScannerEnhance(scanResultCanvas, 'auto_pro', whiten, brightness, 1.0); gr.delete(); nm.delete();
    } else if (mode === 'bw') {
      const gr = new cv.Mat(); cv.cvtColor(warped, gr, cv.COLOR_RGBA2GRAY);
      const nm = normChannel(gr, outW, outH), sm = new cv.Mat(); cv.GaussianBlur(nm, sm, new cv.Size(3, 3), 0);
      fm = new cv.Mat(); cv.adaptiveThreshold(sm, fm, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, Math.max(17, Math.round(Math.min(outW, outH) / 42) | 1), 16);
      cv.imshow(scanResultCanvas, fm); gr.delete(); nm.delete(); sm.delete();
    }
  } finally { [src, mx, my, warped, rgb, pl, oc, mg, fm].forEach(m => m && m.delete()); }
}

let activeScanDocId = null;
function renderScanDocTray() {
  const tray = document.getElementById('scanDocTray'), docs = window.DocumentStore.filter(d => d.source === 'scanner');
  document.getElementById('btnExportAllScanPdf').disabled = docs.length === 0;
  if (!docs.length) { tray.innerHTML = '<span class="sub-text">ចុច "➕ រក្សាទុកទំព័រ" ដើម្បីប្រមូលឯកសារច្រើនទំព័រជា PDF តែមួយ</span>'; return; }
  tray.innerHTML = '';
  docs.forEach((doc, idx) => {
    const card = document.createElement('div'); card.className = 'doc-item-card' + (doc.id === activeScanDocId ? ' active' : '');
    const im = document.createElement('img'); im.src = doc.dataUrl;
    const num = document.createElement('span'); num.className = 'doc-item-num'; num.textContent = `P${idx + 1}`;
    const del = document.createElement('button'); del.className = 'doc-item-del'; del.textContent = '×';
    del.onclick = (e) => { e.stopPropagation(); const i = window.DocumentStore.findIndex(d => d.id === doc.id); if (i !== -1) window.DocumentStore.splice(i, 1); renderScanDocTray(); };
    card.onclick = () => { activeScanDocId = doc.id; const im2 = new Image(); im2.onload = () => { scanResultCanvas.width = im2.naturalWidth; scanResultCanvas.height = im2.naturalHeight; scanResultCanvas.getContext('2d').drawImage(im2, 0, 0); }; im2.src = doc.dataUrl; renderScanDocTray(); };
    card.append(im, num, del); tray.appendChild(card);
  });
}

document.getElementById('btnAddScanPage').addEventListener('click', () => {
  if (!scanState.hasScanned) return;
  activeScanDocId = createDocumentItem({ name: `Page_${window.DocumentStore.length + 1}`, dataUrl: scanResultCanvas.toDataURL('image/jpeg', 0.94), width: scanResultCanvas.width, height: scanResultCanvas.height, source: 'scanner' }).id;
  renderScanDocTray();
});
document.getElementById('btnExportAllScanPdf').addEventListener('click', () => {
  const docs = window.DocumentStore.filter(d => d.source === 'scanner'); if (!docs.length) return;
  const { jsPDF } = window.jspdf; let pdf = null;
  docs.forEach((d, idx) => {
    const land = d.width > d.height;
    if (idx === 0) pdf = new jsPDF({ orientation: land ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' }); else pdf.addPage('a4', land ? 'landscape' : 'portrait');
    const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight(), r = Math.min(pw / d.width, ph / d.height);
    pdf.addImage(d.dataUrl, 'JPEG', (pw - d.width * r) / 2, (ph - d.height * r) / 2, d.width * r, d.height * r);
  });
  pdf.save(`scanned-${docs.length}-pages-a4.pdf`);
});
document.getElementById('btnRotateScan').addEventListener('click', () => {
  if (!scanState.hasScanned) return;
  const tmp = document.createElement('canvas'); tmp.width = scanResultCanvas.height; tmp.height = scanResultCanvas.width;
  const ctx = tmp.getContext('2d'); ctx.translate(tmp.width / 2, tmp.height / 2); ctx.rotate(Math.PI / 2);
  ctx.drawImage(scanResultCanvas, -scanResultCanvas.width / 2, -scanResultCanvas.height / 2);
  scanResultCanvas.width = tmp.width; scanResultCanvas.height = tmp.height; scanResultCanvas.getContext('2d').drawImage(tmp, 0, 0);
});
document.getElementById('btnDownloadScanPng').addEventListener('click', () => downloadCanvas(scanResultCanvas, 'scanned-pro.png'));
document.getElementById('btnDownloadScanPdf').addEventListener('click', () => {
  const { jsPDF } = window.jspdf, land = scanResultCanvas.width > scanResultCanvas.height;
  const doc = new jsPDF({ orientation: land ? 'landscape' : 'portrait', unit: 'mm', format: 'a4' });
  const pw = doc.internal.pageSize.getWidth(), ph = doc.internal.pageSize.getHeight(), r = Math.min(pw / scanResultCanvas.width, ph / scanResultCanvas.height);
  doc.addImage(scanResultCanvas.toDataURL('image/jpeg', 0.94), 'JPEG', (pw - scanResultCanvas.width * r) / 2, (ph - scanResultCanvas.height * r) / 2, scanResultCanvas.width * r, scanResultCanvas.height * r);
  doc.save('scanned-document-a4.pdf');
});
document.getElementById('btnPrintScan').addEventListener('click', () => printDataUrl(scanResultCanvas.toDataURL('image/png'), scanResultCanvas.width > scanResultCanvas.height ? 'A4 landscape' : 'A4 portrait'));
document.getElementById('btnSendScanToPrint').addEventListener('click', () => { addPhotoToPrintTray(scanResultCanvas.toDataURL('image/png'), 'Scanned'); switchToTab('tab-print'); });
document.getElementById('btnSendScanToOcr').addEventListener('click', () => { setOcrSourceDataUrl(scanResultCanvas.toDataURL('image/png')); switchToTab('tab-ocr'); });
// END OF SCANNER.JS
