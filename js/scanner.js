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

// Upload Image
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
document.getElementById('btnAutoDetect').addEventListener('click', () => { scanState.mesh.corners = detectPaperCorners(scanState.origCanvas); resetMidsToStraight(); drawSourceWithMesh(); runDocumentScan(); }
