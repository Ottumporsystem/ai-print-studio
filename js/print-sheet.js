const printSheetCanvas = document.getElementById('printSheetCanvas');
const printState = { tray: [], selectedTrayId: null, orientation: 'landscape', preset: '3x4', gapMm: 2, cutLines: true, slots: [] };

function addPhotoToPrintTray(dataUrl, tag = 'Photo') {
  const img = new Image();
  img.onload = () => {
    const id = 'p_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    printState.tray.push({ id, img, dataUrl, tag });
    printState.selectedTrayId = id;
    renderTrayUI();
    if (printState.slots.every(s => !s.trayId)) fillAllSlotsWithSelected();
    else renderPrintSheet();
  };
  img.src = dataUrl;
}

document.getElementById('printUploadInput').addEventListener('change', (e) => {
  Array.from(e.target.files).forEach(file => {
    const reader = new FileReader();
    reader.onload = () => addPhotoToPrintTray(reader.result, 'Upload');
    reader.readAsDataURL(file);
  });
  e.target.value = '';
});

function renderTrayUI() {
  const trayEl = document.getElementById('printTray');
  if (printState.tray.length === 0) {
    trayEl.innerHTML = '<span class="sub-text">មិនទាន់មានរូបទេ</span>'; return;
  }
  trayEl.innerHTML = '';
  printState.tray.forEach(item => {
    const div = document.createElement('div');
    div.className = 'tray-item' + (item.id === printState.selectedTrayId ? ' active' : '');
    const im = document.createElement('img'); im.src = item.dataUrl; div.appendChild(im);
    div.addEventListener('click', () => { printState.selectedTrayId = item.id; renderTrayUI(); });
    trayEl.appendChild(div);
  });
}

function applyPrintPreset(preset) {
  printState.preset = preset;
  const isLand = printState.orientation === 'landscape';
  const sheetWcm = isLand ? 15 : 10, sheetHcm = isLand ? 10 : 15, gapCm = printState.gapMm / 10;

  let cols = 1, rows = 1, photoWcm = 3, photoHcm = 4, rotate90 = false;
  if (preset === 'full') { cols = 1; rows = 1; photoWcm = sheetWcm - gapCm * 2; photoHcm = sheetHcm - gapCm * 2; }
  else if (preset === '3x4') { cols = isLand ? 4 : 2; rows = isLand ? 2 : 3; photoWcm = 3; photoHcm = 4; }
  else if (preset === '4x6') { cols = 2; rows = 2; photoWcm = isLand ? 6 : 4; photoHcm = isLand ? 4 : 6; rotate90 = isLand; }
  else if (preset === '3.5x4.5') { cols = isLand ? 4 : 2; rows = isLand ? 2 : 3; photoWcm = 3.5; photoHcm = 4.5; }
  else if (preset === '5x5') { cols = isLand ? 2 : 1; rows = isLand ? 1 : 2; photoWcm = 5; photoHcm = 5; }

  const safetyScale = Math.min(1, (sheetWcm - 0.1) / (cols * photoWcm + (cols - 1) * gapCm), (sheetHcm - 0.1) / (rows * photoHcm + (rows - 1) * gapCm));
  photoWcm *= safetyScale; photoHcm *= safetyScale;

  const startXcm = (sheetWcm - (cols * photoWcm + (cols - 1) * gapCm)) / 2;
  const startYcm = (sheetHcm - (rows * photoHcm + (rows - 1) * gapCm)) / 2;
  const prev = printState.slots.map(s => s.trayId);
  printState.slots = [];

  let idx = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      printState.slots.push({
        x: cmToPx(startXcm + c * (photoWcm + gapCm)), y: cmToPx(startYcm + r * (photoHcm + gapCm)),
        w: cmToPx(photoWcm), h: cmToPx(photoHcm), rotate90,
        trayId: prev[idx++] || printState.selectedTrayId || null
      });
    }
  }
  renderPrintSheet();
}

function fillAllSlotsWithSelected() {
  if (!printState.selectedTrayId) return;
  printState.slots.forEach(s => { s.trayId = printState.selectedTrayId; });
  renderPrintSheet();
}

function drawImageCover(ctx, img, x, y, w, h, rotate90) {
  ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
  if (rotate90) {
    ctx.translate(x + w / 2, y + h / 2); ctx.rotate(Math.PI / 2);
    const s = Math.max(h / img.naturalWidth, w / img.naturalHeight);
    ctx.drawImage(img, -(img.naturalWidth * s) / 2, -(img.naturalHeight * s) / 2, img.naturalWidth * s, img.naturalHeight * s);
  } else {
    const s = Math.max(w / img.naturalWidth, h / img.naturalHeight);
    const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }
  ctx.restore();
}

function renderPrintSheet(forExport = false) {
  const isLand = printState.orientation === 'landscape';
  const sheetW = cmToPx(isLand ? 15 : 10), sheetH = cmToPx(isLand ? 10 : 15);
  const canvas = forExport ? document.createElement('canvas') : printSheetCanvas;
  canvas.width = sheetW; canvas.height = sheetH;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, sheetW, sheetH);

  printState.slots.forEach((slot, i) => {
    const item = printState.tray.find(t => t.id === slot.trayId);
    if (item) drawImageCover(ctx, item.img, slot.x, slot.y, slot.w, slot.h, slot.rotate90);
    else if (!forExport) {
      ctx.fillStyle = '#f1f5f9'; ctx.fillRect(slot.x, slot.y, slot.w, slot.h);
      ctx.fillStyle = '#94a3b8'; ctx.font = 'bold 28px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(`+${i + 1}`, slot.x + slot.w / 2, slot.y + slot.h / 2);
    }
    if (printState.cutLines) {
      ctx.save(); ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 2; ctx.setLineDash([10, 8]);
      ctx.strokeRect(slot.x, slot.y, slot.w, slot.h); ctx.restore();
    }
  });

  if (!forExport) {
    document.getElementById('printSheetMeta').textContent = `ទំហំក្រដាស: ${isLand ? '15 × 10 cm' : '10 × 15 cm'} | ${sheetW} × ${sheetH} px @ 300 DPI`;
  }
  return canvas;
}

printSheetCanvas.addEventListener('click', (e) => {
  if (!printState.selectedTrayId) return;
  const pos = getCanvasPointerPos(printSheetCanvas, e);
  const hit = printState.slots.find(s => pos.x >= s.x && pos.x <= s.x + s.w && pos.y >= s.y && pos.y <= s.y + s.h);
  if (hit) { hit.trayId = printState.selectedTrayId; renderPrintSheet(); }
});

document.querySelectorAll('[data-preset]').forEach(btn => btn.addEventListener('click', () => applyPrintPreset(btn.dataset.preset)));
document.getElementById('printOrientation').addEventListener('change', (e) => { printState.orientation = e.target.value; applyPrintPreset(printState.preset); });
document.getElementById('printGap').addEventListener('input', (e) => {
  printState.gapMm = parseFloat(e.target.value);
  document.getElementById('printGapVal').textContent = printState.gapMm + ' mm';
  applyPrintPreset(printState.preset);
});
document.getElementById('printCutLines').addEventListener('change', (e) => { printState.cutLines = e.target.checked; renderPrintSheet(); });
document.getElementById('btnFillAllSlots').addEventListener('click', fillAllSlotsWithSelected);
document.getElementById('btnClearSlots').addEventListener('click', () => { printState.slots.forEach(s => { s.trayId = null; }); renderPrintSheet(); });
document.getElementById('btnDownloadSheetJpg').addEventListener('click', () => downloadCanvas(renderPrintSheet(true), 'photo-sheet-15x10cm-300dpi.jpg', 'image/jpeg', 0.96));
document.getElementById('btnDownloadSheetPdf').addEventListener('click', () => {
  const { jsPDF } = window.jspdf, isLand = printState.orientation === 'landscape';
  const doc = new jsPDF({ orientation: isLand ? 'landscape' : 'portrait', unit: 'mm', format: [150, 100] });
  doc.addImage(renderPrintSheet(true).toDataURL('image/jpeg', 0.96), 'JPEG', 0, 0, isLand ? 150 : 100, isLand ? 100 : 150);
  doc.save('photo-sheet-15x10cm.pdf');
});
document.getElementById('btnPrintSheet').addEventListener('click', () => {
  printDataUrl(renderPrintSheet(true).toDataURL('image/png'), printState.orientation === 'landscape' ? '150mm 100mm' : '100mm 150mm');
});

applyPrintPreset('3x4');
