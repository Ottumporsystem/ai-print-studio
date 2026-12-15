const idPreviewCanvas = document.getElementById('idPreviewCanvas');

const ID_SIZES = {
  '3x4': { wCm: 3, hCm: 4, label: '3 × 4 cm' },
  '4x6': { wCm: 4, hCm: 6, label: '4 × 6 cm' },
  '3.5x4.5': { wCm: 3.5, hCm: 4.5, label: '3.5 × 4.5 cm' },
  '5x5': { wCm: 5, hCm: 5, label: '5 × 5 cm (2×2")' }
};

const SUIT_SVGS = {
  male_suit: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 320">
    <path d="M20,320 C22,220 55,155 132,125 L162,115 L200,205 L238,115 L268,125 C345,155 378,220 380,320 Z" fill="#18181b"/>
    <path d="M162,115 L200,210 L238,115 L220,98 L180,98 Z" fill="#f8fafc"/>
    <path d="M160,112 L138,175 L168,195 L200,215 Z" fill="#27272a"/><path d="M240,112 L262,175 L232,195 L200,215 Z" fill="#27272a"/>
    <polygon points="191,115 209,115 205,134 195,134" fill="#1e3a8a"/><polygon points="195,134 205,134 214,225 200,245 186,225" fill="#1e40af"/>
    <path d="M162,112 L196,125 L182,148 Z" fill="#ffffff" stroke="#cbd5e1"/><path d="M238,112 L204,125 L218,148 Z" fill="#ffffff" stroke="#cbd5e1"/>
  </svg>`,
  female_suit: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 320">
    <path d="M30,320 C34,222 65,160 138,128 L164,118 L200,218 L236,118 L262,128 C335,160 366,222 370,320 Z" fill="#1e293b"/>
    <path d="M166,120 L200,215 L234,120 L220,112 L200,148 L180,112 Z" fill="#ffffff"/>
    <path d="M162,118 L144,185 L176,205 L200,222 Z" fill="#334155"/><path d="M238,118 L256,185 L224,205 L200,222 Z" fill="#334155"/>
  </svg>`,
  white_shirt: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 320">
    <path d="M25,320 C28,225 60,160 135,126 L172,110 L200,132 L228,110 L265,126 C340,160 372,225 375,320 Z" fill="#ffffff" stroke="#e2e8f0" stroke-width="2"/>
    <polygon points="191,122 209,122 205,140 195,140" fill="#991b1b"/><polygon points="195,140 205,140 214,240 200,260 186,240" fill="#b91c1c"/>
    <path d="M166,112 L198,130 L178,154 Z" fill="#f8fafc" stroke="#cbd5e1"/><path d="M234,112 L202,130 L222,154 Z" fill="#f8fafc" stroke="#cbd5e1"/>
  </svg>`
};

const idState = {
  origImg: null, rawMaskCanvas: null, refinedMaskCanvas: null, useAiCutout: false,
  engine: 'imgly', tool: 'move', brushSize: 22, bgColor: '#0066CC', sizeKey: '3x4',
  zoom: 1, panX: 0, panY: 0, brightness: 100, contrast: 100, edgeClean: 20, feather: 0.5,
  showGuide: true, suitType: 'none', suitImg: null, suitScale: 0.95, suitY: 0.14, suitX: 0,
  dragging: false, lastX: 0, lastY: 0
};

document.getElementById('photoroomApiKey').value = localStorage.getItem('photoroom_api_key') || '';
document.getElementById('btnSavePhotoroomKey').addEventListener('click', () => {
  const k = document.getElementById('photoroomApiKey').value.trim();
  localStorage.setItem('photoroom_api_key', k);
  alert(k ? 'បានរក្សាទុក Photoroom API Key រួចរាល់!' : 'បានលុប API Key!');
});

const engineCache = { imglyMod: null, tfLib: null, modnetPipe: null, rmbgModel: null, rmbgProc: null, mpSeg: null, mpResolver: null };

function setAiLoader(show, text = '', pct = null) {
  const loader = document.getElementById('idLoader');
  if (text) document.getElementById('idLoaderText').textContent = text;
  const wrap = document.getElementById('idProgressWrap');
  if (pct !== null) {
    wrap.style.display = 'block';
    document.getElementById('idProgressFill').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  } else wrap.style.display = 'none';
  loader.classList.toggle('show', show);
}

function getBoundedImageBlob(imgEl, maxSide = 1280) {
  return new Promise(res => {
    const s = Math.min(1, maxSide / Math.max(imgEl.naturalWidth, imgEl.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(imgEl.naturalWidth * s); c.height = Math.round(imgEl.naturalHeight * s);
    c.getContext('2d').drawImage(imgEl, 0, 0, c.width, c.height);
    c.toBlob(res, 'image/png');
  });
}

async function extractAlphaCanvasFromBlob(blob) {
  const url = URL.createObjectURL(blob);
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      const ctx = c.getContext('2d'); ctx.drawImage(im, 0, 0);
      const id = ctx.getImageData(0, 0, c.width, c.height);
      for (let i = 0; i < id.data.length; i += 4) { id.data[i] = 255; id.data[i + 1] = 255; id.data[i + 2] = 255; }
      ctx.putImageData(id, 0, 0);
      URL.revokeObjectURL(url); resolve(c);
    };
    im.onerror = reject; im.src = url;
  });
}

async function runImglyISNet(imgEl) {
  if (!engineCache.imglyMod) {
    setAiLoader(true, 'កំពុងភ្ជាប់ម៉ាស៊ីន ISNet Pro...', 8);
    engineCache.imglyMod = await import('https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm');
  }
  const removeBackground = engineCache.imglyMod.removeBackground || engineCache.imglyMod.default;
  const outBlob = await removeBackground(await getBoundedImageBlob(imgEl, 1280), {
    model: 'isnet_quint8',
    progress: (k, cur, tot) => {
      if (tot > 0) setAiLoader(true, `កំពុងវិភាគ ISNet Pro (${Math.round(cur / tot * 100)}%)...`, Math.round(cur / tot * 100));
    }
  });
  return extractAlphaCanvasFromBlob(outBlob);
}

async function runRmbg14(imgEl) {
  if (!engineCache.tfLib) {
    setAiLoader(true, 'កំពុងភ្ជាប់ Transformers.js...', 5);
    engineCache.tfLib = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/+esm');
    engineCache.tfLib.env.allowLocalModels = false;
  }
  const { AutoModel, AutoProcessor, RawImage } = engineCache.tfLib;
  if (!engineCache.rmbgModel) {
    engineCache.rmbgModel = await AutoModel.from_pretrained('briaai/RMBG-1.4', {
      config: { model_type: 'custom' },
      progress_callback: (info) => {
        if (info && info.status === 'progress') setAiLoader(true, `ទាញយក RMBG-1.4 (${Math.round(info.progress)}%)...`, info.progress);
      }
    });
    engineCache.rmbgProc = await AutoProcessor.from_pretrained('briaai/RMBG-1.4', {
      config: {
        do_normalize: true, do_pad: false, do_rescale: true, do_resize: true,
        image_mean: [0.5, 0.5, 0.5], feature_extractor_type: 'ImageFeatureExtractor',
        image_std: [1, 1, 1], resample: 2, rescale_factor: 0.00392156862745098, size: { width: 1024, height: 1024 }
      }
    });
  }
  setAiLoader(true, 'កំពុងវិភាគ 1024px (BRIA RMBG-1.4)...', 95);
  const url = URL.createObjectURL(await getBoundedImageBlob(imgEl, 1280));
  const image = await RawImage.fromURL(url); URL.revokeObjectURL(url);
  const { pixel_values } = await engineCache.rmbgProc(image);
  const { output } = await engineCache.rmbgModel({ input: pixel_values });
  const mask = await RawImage.fromTensor(output[0].mul(255).to('uint8')).resize(image.width, image.height);

  const mCanvas = document.createElement('canvas');
  mCanvas.width = mask.width; mCanvas.height = mask.height;
  const mCtx = mCanvas.getContext('2d'), imgData = mCtx.createImageData(mask.width, mask.height);
  for (let i = 0; i < mask.data.length; i++) {
    imgData.data[i * 4] = 255; imgData.data[i * 4 + 1] = 255; imgData.data[i * 4 + 2] = 255; imgData.data[i * 4 + 3] = mask.data[i];
  }
  mCtx.putImageData(imgData, 0, 0);
  return mCanvas;
}

async function runModnet(imgEl) {
  if (!engineCache.tfLib) {
    setAiLoader(true, 'កំពុងភ្ជាប់ Transformers.js...', 5);
    engineCache.tfLib = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3/+esm');
    engineCache.tfLib.env.allowLocalModels = false;
  }
  if (!engineCache.modnetPipe) {
    engineCache.modnetPipe = await engineCache.tfLib.pipeline('background-removal', 'Xenova/modnet', {
      dtype: 'fp32',
      progress_callback: (info) => {
        if (info && info.status === 'progress') setAiLoader(true, `ទាញយក MODNet (${Math.round(info.progress)}%)...`, info.progress);
      }
    });
  }
  setAiLoader(true, 'កំពុងកាត់រូបភាពមនុស្ស (MODNet)...', 95);
  const url = URL.createObjectURL(await getBoundedImageBlob(imgEl, 1024));
  const out = await engineCache.modnetPipe(url); URL.revokeObjectURL(url);
  const first = Array.isArray(out) ? out[0] : out;
  const raw = first && first.mask ? first.mask : first;

  const mCanvas = document.createElement('canvas');
  mCanvas.width = raw.width; mCanvas.height = raw.height;
  const mCtx = mCanvas.getContext('2d'), imgData = mCtx.createImageData(raw.width, raw.height);
  for (let i = 0; i < raw.width * raw.height; i++) {
    const a = raw.channels === 4 ? raw.data[i * 4 + 3] : (raw.channels === 3 ? raw.data[i * 3] : raw.data[i]);
    imgData.data[i * 4] = 255; imgData.data[i * 4 + 1] = 255; imgData.data[i * 4 + 2] = 255; imgData.data[i * 4 + 3] = a;
  }
  mCtx.putImageData(imgData, 0, 0);
  return mCanvas;
}

async function runMediaPipe(imgEl) {
  if (!window.SelfieSegmentation) throw new Error('MediaPipe not loaded');
  if (!engineCache.mpSeg) {
    engineCache.mpSeg = new SelfieSegmentation({ locateFile: f => `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${f}` });
    engineCache.mpSeg.setOptions({ modelSelection: 0 });
    engineCache.mpSeg.onResults((res) => {
      const c = document.createElement('canvas');
      c.width = idState.origImg ? idState.origImg.naturalWidth : res.image.width;
      c.height = idState.origImg ? idState.origImg.naturalHeight : res.image.height;
      c.getContext('2d').drawImage(res.segmentationMask, 0, 0, c.width, c.height);
      if (engineCache.mpResolver) { engineCache.mpResolver(c); engineCache.mpResolver = null; }
    });
  }
  return new Promise((res, rej) => { engineCache.mpResolver = res; engineCache.mpSeg.send({ image: imgEl }).catch(rej); });
}

async function runPhotoroomOfficialApi(imgEl) {
  const key = localStorage.getItem('photoroom_api_key') || '';
  if (!key) throw new Error('សូមបញ្ចូល Photoroom API Key ជាមុនសិន ឬជ្រើសម៉ាស៊ីន AI ឥតគិតថ្លៃ។');
  setAiLoader(true, 'កំពុងបញ្ជូនទៅ Photoroom Official API...', 60);
  const form = new FormData();
  form.append('image_file', await getBoundedImageBlob(imgEl, 1600), 'photo.png');
  const res = await fetch('https://sdk.photoroom.com/v1/segment', { method: 'POST', headers: { 'x-api-key': key }, body: form });
  if (!res.ok) throw new Error(`Photoroom API Error: ${res.status}`);
  return extractAlphaCanvasFromBlob(await res.blob());
}

function rebuildRefinedMask() {
  if (!idState.rawMaskCanvas) { idState.refinedMaskCanvas = null; return; }
  const raw = idState.rawMaskCanvas;
  const out = document.createElement('canvas');
  out.width = raw.width; out.height = raw.height;
  const ctx = out.getContext('2d'); ctx.drawImage(raw, 0, 0);

  if (idState.edgeClean > 0) {
    const imgData = ctx.getImageData(0, 0, out.width, out.height), d = imgData.data;
    const low = idState.edgeClean * 1.7, high = 255 - idState.edgeClean * 0.55, span = Math.max(20, high - low);
    for (let i = 3; i < d.length; i += 4) {
      let a = d[i];
      d[i] = a <= low ? 0 : (a >= high ? 255 : Math.round(((a - low) / span) * 255));
    }
    ctx.putImageData(imgData, 0, 0);
  }
  idState.refinedMaskCanvas = out;
}

document.getElementById('idInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = async () => {
    idState.origImg = img; idState.rawMaskCanvas = null; idState.refinedMaskCanvas = null;
    idState.useAiCutout = false; idState.panX = 0; idState.panY = 0;

    const spec = ID_SIZES[idState.sizeKey];
    idState.zoom = Math.max(cmToPx(spec.wCm) / img.naturalWidth, cmToPx(spec.hCm) / img.naturalHeight);
    const zEl = document.getElementById('idZoom');
    zEl.min = (idState.zoom * 0.4).toFixed(2); zEl.max = (idState.zoom * 3).toFixed(2);
    zEl.step = (idState.zoom * 0.02).toFixed(3); zEl.value = idState.zoom;
    document.getElementById('idZoomVal').textContent = '100%';

    ['btnAiCutout', 'btnToggleBgMode', 'btnSendIdToPrint', 'btnDownloadIdPng', 'btnDownloadIdTransparent'].forEach(id => {
      document.getElementById(id).disabled = false;
    });
    renderIdCanvas(false);
    await runAiBackgroundRemoval();
    URL.revokeObjectURL(url);
  };
  img.src = url; e.target.value = '';
});

async function runAiBackgroundRemoval() {
  if (!idState.origImg) return;
  idState.engine = document.getElementById('idAiEngine').value;
  const pill = document.getElementById('aiStatusPill');
  try {
    if (idState.engine === 'imgly') idState.rawMaskCanvas = await runImglyISNet(idState.origImg);
    else if (idState.engine === 'rmbg14') idState.rawMaskCanvas = await runRmbg14(idState.origImg);
    else if (idState.engine === 'modnet') idState.rawMaskCanvas = await runModnet(idState.origImg);
    else if (idState.engine === 'mediapipe') { setAiLoader(true, 'កំពុងកាត់រហ័ស (MediaPipe)...'); idState.rawMaskCanvas = await runMediaPipe(idState.origImg); }
    else if (idState.engine === 'photoroom_api') idState.rawMaskCanvas = await runPhotoroomOfficialApi(idState.origImg);

    rebuildRefinedMask();
    idState.useAiCutout = true;
    pill.classList.add('ready'); pill.innerHTML = `<span class="dot"></span> <span>AI (${idState.engine.toUpperCase()}): រួចរាល់</span>`;
    renderIdCanvas(false);
  } catch (err) {
    alert(err.message || 'មានបញ្ហាក្នុងការដំណើរការ AI។ សូមសាកប្តូរម៉ាស៊ីន AI ផ្សេង។');
  } finally { setAiLoader(false); }
}

document.getElementById('btnAiCutout').addEventListener('click', runAiBackgroundRemoval);
document.getElementById('idAiEngine').addEventListener('change', () => { if (idState.origImg) runAiBackgroundRemoval(); });
document.getElementById('btnToggleBgMode').addEventListener('click', () => {
  if (!idState.refinedMaskCanvas) return;
  idState.useAiCutout = !idState.useAiCutout; renderIdCanvas(false);
});

document.getElementById('idSuitSelect').addEventListener('change', (e) => {
  idState.suitType = e.target.value;
  if (e.target.value === 'none') { idState.suitImg = null; renderIdCanvas(false); return; }
  if (SUIT_SVGS[e.target.value]) {
    const url = URL.createObjectURL(new Blob([SUIT_SVGS[e.target.value]], { type: 'image/svg+xml' }));
    const im = new Image(); im.onload = () => { idState.suitImg = im; URL.revokeObjectURL(url); renderIdCanvas(false); }; im.src = url;
  }
});
document.getElementById('idSuitInput').addEventListener('change', (e) => {
  const file = e.target.files[0]; if (!file) return;
  const url = URL.createObjectURL(file);
  const im = new Image(); im.onload = () => {
    idState.suitType = 'custom'; document.getElementById('idSuitSelect').value = 'custom';
    idState.suitImg = im; URL.revokeObjectURL(url); renderIdCanvas(false);
  };
  im.src = url; e.target.value = '';
});
['idSuitScale', 'idSuitY', 'idSuitX'].forEach(id => {
  document.getElementById(id).addEventListener('input', (e) => {
    if (id === 'idSuitScale') idState.suitScale = parseFloat(e.target.value);
    if (id === 'idSuitY') idState.suitY = parseFloat(e.target.value);
    if (id === 'idSuitX') idState.suitX = parseFloat(e.target.value);
    renderIdCanvas(false);
  });
});

function buildForegroundCutoutCanvas() {
  const img = idState.origImg, c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  const ctx = c.getContext('2d');
  if (idState.useAiCutout && idState.refinedMaskCanvas) {
    if (idState.feather > 0) ctx.filter = `blur(${idState.feather}px)`;
    ctx.drawImage(idState.refinedMaskCanvas, 0, 0, c.width, c.height);
    ctx.filter = 'none'; ctx.globalCompositeOperation = 'source-in';
    ctx.drawImage(img, 0, 0); ctx.globalCompositeOperation = 'source-over';
  } else ctx.drawImage(img, 0, 0);
  return c;
}

function renderIdCanvas(forExport = false, forceTransparent = false) {
  const spec = ID_SIZES[idState.sizeKey], w = cmToPx(spec.wCm), h = cmToPx(spec.hCm);
  const canvas = forExport ? document.createElement('canvas') : idPreviewCanvas;
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  if (!forceTransparent && idState.bgColor !== 'transparent') { ctx.fillStyle = idState.bgColor; ctx.fillRect(0, 0, w, h); }

  if (idState.origImg) {
    const fg = buildForegroundCutoutCanvas();
    const dw = fg.width * idState.zoom, dh = fg.height * idState.zoom;
    ctx.save(); ctx.filter = `brightness(${idState.brightness}%) contrast(${idState.contrast}%)`;
    ctx.drawImage(fg, (w - dw) / 2 + idState.panX, (h - dh) / 2 + idState.panY, dw, dh);
    ctx.restore();
  }

  if (idState.suitImg && idState.suitType !== 'none') {
    const sw = w * idState.suitScale, sh = sw * (idState.suitImg.naturalHeight / Math.max(1, idState.suitImg.naturalWidth));
    ctx.drawImage(idState.suitImg, (w - sw) / 2 + w * idState.suitX, h - sh + h * idState.suitY, sw, sh);
  }

  if (!forExport) {
    if (idState.showGuide) {
      ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.78)'; ctx.setLineDash([8, 6]); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, h * 0.42); ctx.lineTo(w, h * 0.42); ctx.stroke();
      ctx.beginPath(); ctx.ellipse(w / 2, h * 0.40, w * 0.27, h * 0.26, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
    document.getElementById('idMetaInfo').textContent = `ខ្នាត: ${spec.label} | ${w} × ${h} px (300 DPI)`;
  }
  return canvas;
}

document.querySelectorAll('#idToolGroup .seg-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#idToolGroup .seg-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active'); idState.tool = btn.dataset.tool;
    idPreviewCanvas.style.cursor = idState.tool === 'move' ? 'grab' : 'crosshair';
  });
});
document.getElementById('idBrushSize').addEventListener('input', (e) => {
  idState.brushSize = parseInt(e.target.value, 10);
  document.getElementById('idBrushSizeVal').textContent = idState.brushSize + 'px';
});

function paintBrushOnMask(cx, cy) {
  if (!idState.origImg) return;
  if (!idState.rawMaskCanvas) {
    const m = document.createElement('canvas');
    m.width = idState.origImg.naturalWidth; m.height = idState.origImg.naturalHeight;
    const mc = m.getContext('2d'); mc.fillStyle = '#fff'; mc.fillRect(0, 0, m.width, m.height);
    idState.rawMaskCanvas = m; idState.useAiCutout = true;
  }
  const spec = ID_SIZES[idState.sizeKey], w = cmToPx(spec.wCm), h = cmToPx(spec.hCm);
  const dw = idState.origImg.naturalWidth * idState.zoom, dh = idState.origImg.naturalHeight * idState.zoom;
  const mask = idState.rawMaskCanvas;
  const mx = ((cx - ((w - dw) / 2 + idState.panX)) / dw) * mask.width;
  const my = ((cy - ((h - dh) / 2 + idState.panY)) / dh) * mask.height;
  const mr = (idState.brushSize / dw) * mask.width;

  const mCtx = mask.getContext('2d');
  mCtx.save(); mCtx.beginPath(); mCtx.arc(mx, my, mr, 0, Math.PI * 2);
  mCtx.globalCompositeOperation = idState.tool === 'erase' ? 'destination-out' : 'source-over';
  mCtx.fillStyle = idState.tool === 'erase' ? '#000' : '#fff';
  mCtx.fill(); mCtx.restore();
  rebuildRefinedMask(); renderIdCanvas(false);
}

idPreviewCanvas.addEventListener('pointerdown', (e) => {
  if (!idState.origImg) return;
  idState.dragging = true; idState.lastX = e.clientX; idState.lastY = e.clientY;
  idPreviewCanvas.setPointerCapture(e.pointerId);
  if (idState.tool !== 'move') { const p = getCanvasPointerPos(idPreviewCanvas, e); paintBrushOnMask(p.x, p.y); }
});
idPreviewCanvas.addEventListener('pointermove', (e) => {
  if (!idState.dragging) return;
  if (idState.tool === 'move') {
    const s = idPreviewCanvas.width / idPreviewCanvas.getBoundingClientRect().width;
    idState.panX += (e.clientX - idState.lastX) * s; idState.panY += (e.clientY - idState.lastY) * s;
    idState.lastX = e.clientX; idState.lastY = e.clientY; renderIdCanvas(false);
  } else { const p = getCanvasPointerPos(idPreviewCanvas, e); paintBrushOnMask(p.x, p.y); }
});
idPreviewCanvas.addEventListener('pointerup', () => { idState.dragging = false; });

document.querySelectorAll('#bgSwatches .swatch').forEach(sw => {
  sw.addEventListener('click', () => {
    document.querySelectorAll('#bgSwatches .swatch').forEach(s => s.classList.remove('active'));
    sw.classList.add('active'); idState.bgColor = sw.dataset.color;
    if (idState.bgColor !== 'transparent') document.getElementById('idCustomColor').value = idState.bgColor;
    renderIdCanvas(false);
  });
});
document.getElementById('idCustomColor').addEventListener('input', (e) => {
  document.querySelectorAll('#bgSwatches .swatch').forEach(s => s.classList.remove('active'));
  idState.bgColor = e.target.value; renderIdCanvas(false);
});
document.getElementById('idSizeSelect').addEventListener('change', (e) => { idState.sizeKey = e.target.value; renderIdCanvas(false); });
document.getElementById('idEdgeClean').addEventListener('input', (e) => {
  idState.edgeClean = parseInt(e.target.value, 10);
  document.getElementById('idEdgeCleanVal').textContent = idState.edgeClean + '%';
  rebuildRefinedMask(); renderIdCanvas(false);
});
document.getElementById('idFeather').addEventListener('input', (e) => { idState.feather = parseFloat(e.target.value); renderIdCanvas(false); });
document.getElementById('idZoom').addEventListener('input', (e) => {
  const base = parseFloat(e.target.min) / 0.4;
  idState.zoom = parseFloat(e.target.value);
  document.getElementById('idZoomVal').textContent = Math.round((idState.zoom / base) * 100) + '%';
  renderIdCanvas(false);
});
document.getElementById('idBright').addEventListener('input', (e) => {
  idState.brightness = parseInt(e.target.value, 10);
  document.getElementById('idBrightVal').textContent = `${idState.brightness}% / ${idState.contrast}%`;
  renderIdCanvas(false);
});
document.getElementById('idContrast').addEventListener('input', (e) => {
  idState.contrast = parseInt(e.target.value, 10);
  document.getElementById('idBrightVal').textContent = `${idState.brightness}% / ${idState.contrast}%`;
  renderIdCanvas(false);
});
document.getElementById('idShowGuide').addEventListener('change', (e) => { idState.showGuide = e.target.checked; renderIdCanvas(false); });

document.getElementById('btnDownloadIdPng').addEventListener('click', () => {
  downloadCanvas(renderIdCanvas(true, false), `id-photo-${idState.sizeKey}.png`);
});
document.getElementById('btnDownloadIdTransparent').addEventListener('click', () => {
  downloadCanvas(renderIdCanvas(true, true), `cutout-transparent-${idState.sizeKey}.png`);
});
document.getElementById('btnSendIdToPrint').addEventListener('click', () => {
  addPhotoToPrintTray(renderIdCanvas(true, false).toDataURL('image/png'), idState.sizeKey);
  applyPrintPreset(idState.sizeKey);
  switchToTab('tab-print');
});

renderIdCanvas(false);
// END OF ID-PHOTO.JS
