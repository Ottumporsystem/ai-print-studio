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
  mode: 'magic',
  aspectLock: 'auto',
  whiten: 1.45,
  brightness: 0,
  sharpness: 1.35,
  showGrid: true,
  hasScanned: false
};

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
   UPLOAD & PRO AUTO CORNER DETECTION (PAPER-SCORE + OTSU + MULTI-CANNY)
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

function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    a += q[i].x * q[j].y - q[j].x * q[i].y;
  }
  return Math.abs(a) * 0.5;
}

function isValidQuad(q, w, h) {
  const area = quadArea(q);
  const imgArea = w * h;
  if (area < imgArea * 0.14 || area > imgArea * 0.985) return false;

  // Check interior angles & minimum edge lengths
  for (let i = 0; i < 4; i++) {
    const pPrev = q[(i + 3) % 4], pCur = q[i], pNext = q[(i + 1) % 4];
    const v1x = pPrev.x - pCur.x, v1y = pPrev.y - pCur.y;
    const v2x = pNext.x - pCur.x, v2y = pNext.y - pCur.y;
    const len1 = Math.hypot(v1x, v1y), len2 = Math.hypot(v2x, v2y);
    if (len1 < Math.min(w, h) * 0.14 || len2 < Math.min(w, h) * 0.14) return false;
    const cosA = (v1x * v2x + v1y * v2y) / (len1 * len2);
    const deg = Math.acos(Math.max(-1, Math.min(1, cosA))) * (180 / Math.PI);
    if (deg < 42 || deg > 138) return false;
  }
  return true;
}

// Extract 4 true corners from any convex hull (works even with curved paper or rotated angle)
function extractFourCornersFromHull(hullPts) {
  if (hullPts.length < 4) return null;
  let bestAng = 0, bestBoxArea = Infinity;
  for (let i = 0; i < hullPts.length; i++) {
    const p1 = hullPts[i], p2 = hullPts[(i + 1) % hullPts.length];
    const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
    const ca = Math.cos(ang), sa = Math.sin(ang);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const p of hullPts) {
      const u = p.x * ca + p.y * sa;
      const v = -p.x * sa + p.y * ca;
      if (u < minU) minU = u; if (u > maxU) maxU = u;
      if (v < minV) minV = v; if (v > maxV) maxV = v;
    }
    const boxArea = (maxU - minU) * (maxV - minV);
    if (boxArea < bestBoxArea) { bestBoxArea = boxArea; bestAng = ang; }
  }

  const ux = Math.cos(bestAng), uy = Math.sin(bestAng);
  const vx = -uy, vy = ux;
  const dirs = [
    { dx: -ux - vx, dy: -uy - vy },
    { dx: ux - vx, dy: uy - vy },
    { dx: ux + vx, dy: uy + vy },
    { dx: -ux + vx, dy: -uy + vy }
  ];

  const corners = dirs.map(d => {
    let bestP = hullPts[0], bestDot = -Infinity;
    for (const p of hullPts) {
      const dot = p.x * d.dx + p.y * d.dy;
      if (dot > bestDot) { bestDot = dot; bestP = p; }
    }
    return bestP;
  });
  return orderCorners(corners);
}

function collectBestQuadFromBinary(binMat, w, h, pad, weight = 1.0) {
  const contours = new cv.MatVector(), hierarchy = new cv.Mat();
  let bestCandidate = null;
  try {
    cv.findContours(binMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    for (let i = 0; i < contours.size(); i++) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      if (area < w * h * 0.14) { cnt.delete(); continue; }

      const hull = new cv.Mat();
      cv.convexHull(cnt, hull);
      const hullArea = cv.contourArea(hull);
      const peri = cv.arcLength(hull, true);

      let quad = null;
      // 1. Try approxPolyDP sweep first
      for (const eps of [0.02, 0.03, 0.045, 0.065]) {
        const approx = new cv.Mat();
        cv.approxPolyDP(hull, approx, eps * peri, true);
        if (approx.rows === 4) {
          const pts = [];
          for (let j = 0; j < 4; j++) {
            pts.push({
              x: Math.max(0, Math.min(w, approx.data32S[j * 2] - pad)),
              y: Math.max(0, Math.min(h, approx.data32S[j * 2 + 1] - pad))
            });
          }
          approx.delete();
          quad = orderCorners(pts);
          break;
        }
        approx.delete();
      }

      // 2. Fallback to rotated-frame extreme corners of convex hull (handles curved edges!)
      if (!quad && hull.rows >= 4) {
        const hullPts = [];
        for (let j = 0; j < hull.rows; j++) {
          hullPts.push({
            x: Math.max(0, Math.min(w, hull.data32S[j * 2] - pad)),
            y: Math.max(0, Math.min(h, hull.data32S[j * 2 + 1] - pad))
          });
        }
        quad = extractFourCornersFromHull(hullPts);
      }

      if (quad && isValidQuad(quad, w, h)) {
        const qA = quadArea(quad);
        const areaRatio = qA / (w * h);
        const solidity = Math.min(1, area / Math.max(1, hullArea));
        // Slight penalty if quad hugs >96% of frame (avoids selecting entire image border)
        const borderPenalty = areaRatio > 0.96 ? 0.45 : 1.0;
        const score = areaRatio * solidity * borderPenalty * weight;
        if (!bestCandidate || score > bestCandidate.score) {
          bestCandidate = {
            score,
            quad: quad.map(p => ({ x: p.x / w, y: p.y / h }))
          };
        }
      }
      hull.delete();
      cnt.delete();
    }
    return bestCandidate;
  } finally {
    contours.delete(); hierarchy.delete();
  }
}

function detectPaperCorners(srcCanvas) {
  const fallback = [{ x: 0.05, y: 0.05 }, { x: 0.95, y: 0.05 }, { x: 0.95, y: 0.95 }, { x: 0.05, y: 0.95 }];
  if (!window.cvReadyFlag || !window.cv || !window.cv.Mat) return fallback;

  const scale = Math.min(1, 440 / Math.max(srcCanvas.width, srcCanvas.height));
  const w = Math.round(srcCanvas.width * scale), h = Math.round(srcCanvas.height * scale);
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  const tCtx = tmp.getContext('2d');
  tCtx.drawImage(srcCanvas, 0, 0, w, h);

  // Build Paper-Score grayscale array: bright AND low-saturation (separates white paper from brown wood desks!)
  const imgData = tCtx.getImageData(0, 0, w, h).data;
  const paperScore = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < imgData.length; i += 4, p++) {
    const r = imgData[i], g = imgData[i + 1], b = imgData[i + 2];
    const maxC = r > g ? (r > b ? r : b) : (g > b ? g : b);
    const minC = r < g ? (r < b ? r : b) : (g < b ? g : b);
    const chroma = maxC - minC;
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    const val = gray - chroma * 0.85;
    paperScore[p] = val < 0 ? 0 : (val > 255 ? 255 : val);
  }

  const pad = 4;
  let src = null, gray = null, scoreMat = null, smooth = null, padded = null;
  let otsuScore = null, otsuGray = null, edges = null, kClose = null, kOpen = null;
  const candidates = [];

  try {
    scoreMat = cv.matFromArray(h, w, cv.CV_8UC1, paperScore);
    smooth = new cv.Mat();
    cv.GaussianBlur(scoreMat, smooth, new cv.Size(7, 7), 0);

    kClose = cv.Mat.ones(9, 9, cv.CV_8U);
    kOpen = cv.Mat.ones(5, 5, cv.CV_8U);

    // Strategy 1: Paper-Score Otsu (Best for white sheets on wooden/colored desks)
    otsuScore = new cv.Mat();
    cv.threshold(smooth, otsuScore, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.morphologyEx(otsuScore, otsuScore, cv.MORPH_CLOSE, kClose);
    cv.morphologyEx(otsuScore, otsuScore, cv.MORPH_OPEN, kOpen);
    padded = new cv.Mat();
    cv.copyMakeBorder(otsuScore, padded, pad, pad, pad, pad, cv.BORDER_CONSTANT, new cv.Scalar(0));
    const c1 = collectBestQuadFromBinary(padded, w, h, pad, 1.15);
    if (c1) candidates.push(c1);

    // Strategy 2: Standard Grayscale Otsu (Best for bright sheets on dark surfaces)
    src = cv.imread(tmp);
    gray = new cv.Mat();
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, smooth, new cv.Size(7, 7), 0);
    otsuGray = new cv.Mat();
    cv.threshold(smooth, otsuGray, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    cv.morphologyEx(otsuGray, otsuGray, cv.MORPH_CLOSE, kClose);
    cv.copyMakeBorder(otsuGray, padded, pad, pad, pad, pad, cv.BORDER_CONSTANT, new cv.Scalar(0));
    const c2 = collectBestQuadFromBinary(padded, w, h, pad, 1.05);
    if (c2) candidates.push(c2);

    // Strategy 3: Multi-Threshold Canny (Best when desk is also light-colored)
    edges = new cv.Mat();
    for (const [t1, t2] of [[30, 95], [55, 160]]) {
      cv.Canny(smooth, edges, t1, t2);
      cv.dilate(edges, edges, kOpen);
      cv.morphologyEx(edges, edges, cv.MORPH_CLOSE, kClose);
      cv.copyMakeBorder(edges, padded, pad, pad, pad, pad, cv.BORDER_CONSTANT, new cv.Scalar(0));
      const c3 = collectBestQuadFromBinary(padded, w, h, pad, 0.95);
      if (c3) candidates.push(c3);
    }

    if (candidates.length === 0) return fallback;
    candidates.sort((a, b) => b.score - a.score);
    return candidates[0].quad;
  } catch (err) {
    console.warn('Edge detect error:', err);
    return fallback;
  } finally {
    if (src) src.delete(); if (gray) gray.delete(); if (scoreMat) scoreMat.delete();
    if (smooth) smooth.delete(); if (padded) padded.delete();
    if (otsuScore) otsuScore.delete(); if (otsuGray) otsuGray.delete();
    if (edges) edges.delete(); if (kClose) kClose.delete(); if (kOpen) kOpen.delete();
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
