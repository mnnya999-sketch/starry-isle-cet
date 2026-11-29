const paperInkDialog = document.querySelector('#paperInkDialog');
const inkSurface = paperInkDialog.querySelector('.paper-ink-surface');
const inkScroll = paperInkDialog.querySelector('.paper-ink-scroll');
const inkCanvas = inkSurface.querySelector('canvas');
const inkLayer = inkSurface.querySelector('svg');
const inkStatus = paperInkDialog.querySelector('.paper-ink-status');
const inkPage = paperInkDialog.querySelector('.paper-ink-page');
const inkImport = paperInkDialog.querySelector('[data-ink-action="import"]');
const inkFile = paperInkDialog.querySelector('.paper-ink-file');
const inkUndo = paperInkDialog.querySelector('[data-ink-action="undo"]');
let inkSession;

function inkStorageKey(session) {
  return 'starry-cet-ink-v1:' + session.id + ':' + session.page;
}

function renderInkStroke(stroke) {
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  const points = stroke.points.length === 1
    ? [stroke.points[0], [stroke.points[0][0] + 0.02, stroke.points[0][1]]]
    : stroke.points;
  line.setAttribute('points', points.map(point => point.join(',')).join(' '));
  line.setAttribute('stroke', stroke.color);
  line.setAttribute('stroke-width', stroke.width);
  line.setAttribute('opacity', stroke.opacity);
  return line;
}

function drawSavedInk(session) {
  inkLayer.replaceChildren(...session.strokes.map(renderInkStroke));
  inkUndo.disabled = !session.undo.length;
}

function savePaperInk(session) {
  try {
    const key = inkStorageKey(session);
    if (session.strokes.length) localStorage.setItem(key, JSON.stringify(session.strokes));
    else localStorage.removeItem(key);
    inkStatus.textContent = '笔迹已保存到当前浏览器';
  } catch {
    inkStatus.textContent = '浏览器无法保存笔迹，请保留此页面。';
  }
  drawSavedInk(session);
}

function rememberInkEdit(session) {
  session.undo.push(session.strokes.slice());
  if (session.undo.length > 30) session.undo.shift();
}

function finishPaperStroke(event) {
  const session = inkSession;
  const active = session?.active;
  if (!active || (event && active.id !== event.pointerId)) return;
  session.active = null;
  if (inkLayer.hasPointerCapture(active.id)) inkLayer.releasePointerCapture(active.id);
  if (active.stroke) {
    rememberInkEdit(session);
    session.strokes.push(active.stroke);
    savePaperInk(session);
  } else if (active.changed) {
    savePaperInk(session);
  }
}

async function renderInkPage(session, number) {
  session.loading = true;
  inkSurface.hidden = true;
  inkUndo.disabled = true;
  for (const button of paperInkDialog.querySelectorAll('[data-ink-page]')) button.disabled = true;
  inkStatus.textContent = '正在加载卷面…';
  try {
    const page = await session.pdf.getPage(number);
    if (inkSession !== session) return;
    const viewport = page.getViewport({ scale: 1 });
    const raster = page.getViewport({ scale: Math.min(2.6, 1800 / viewport.width) });
    inkCanvas.width = Math.ceil(raster.width);
    inkCanvas.height = Math.ceil(raster.height);
    session.render = page.render({ canvasContext: inkCanvas.getContext('2d'), viewport: raster });
    await session.render.promise;
    if (inkSession !== session) return;

    session.page = number;
    session.width = viewport.width;
    session.height = viewport.height;
    session.undo = [];
    session.strokes = [];
    try {
      session.strokes = JSON.parse(localStorage.getItem(inkStorageKey(session))) || [];
    } catch {}
    inkLayer.setAttribute('viewBox', `0 0 ${viewport.width} ${viewport.height}`);
    drawSavedInk(session);
    inkSurface.hidden = false;
    inkScroll.scrollTo(0, 0);
    inkStatus.textContent = session.strokes.length ? '已恢复本页笔迹' : '笔迹自动保存在当前浏览器';
  } catch {
    if (inkSession === session) inkStatus.textContent = '无法加载这一页。可重试翻页，或打开来源原卷。';
  } finally {
    if (inkSession === session) {
      session.loading = false;
      inkPage.textContent = `${number} / ${session.pdf.numPages}`;
      for (const button of paperInkDialog.querySelectorAll('[data-ink-page]')) {
        const next = number + Number(button.dataset.inkPage);
        button.disabled = next < 1 || next > session.pdf.numPages;
      }
      session.requestedPage = number;
    }
  }
}

async function openPaperInk(paper) {
  if (paperInkDialog.open || inkSession) return;
  const session = { id: paper.id, page: 1, tool: 'pen', undo: [], zoom: 1 };
  inkSession = session;
  paperInkDialog.querySelector('h2').textContent = paper.title;
  paperInkDialog.querySelector('.paper-ink-source').href = paper.files[0];
  paperInkDialog.querySelector('.paper-ink-finger').checked = false;
  inkSurface.hidden = true;
  inkSurface.style.setProperty('--paper-zoom', '100%');
  inkPage.textContent = '';
  inkUndo.disabled = true;
  for (const button of paperInkDialog.querySelectorAll('[data-ink-page]')) button.disabled = true;
  setInkTool('pen');
  inkStatus.textContent = '正在打开试卷…';
  inkImport.hidden = true;
  inkFile.value = '';
  paperInkDialog.showModal();

  if (!bundledInkPapers.has(paper.id)) {
    inkStatus.textContent = '这份来源原卷暂时无法加载。你可以导入手头的试卷 PDF 开始手写。';
    inkImport.hidden = false;
    return;
  }

  await loadInkDocument(session, { url: './exam-papers/' + encodeURIComponent(paper.id) + '.pdf' });
}

async function loadInkDocument(session, source) {
  try {
    const pdfjs = await import('./pdf-engine/pdf.min.mjs');
    if (inkSession !== session) return;
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf-engine/pdf.worker.min.mjs', document.baseURI).href;
    session.task = pdfjs.getDocument({
      ...source,
      cMapUrl: new URL('./pdf-engine/cmaps/', document.baseURI).href,
      cMapPacked: true,
      standardFontDataUrl: new URL('./pdf-engine/standard_fonts/', document.baseURI).href,
      wasmUrl: new URL('./pdf-engine/wasm/', document.baseURI).href
    });
    session.pdf = await session.task.promise;
    if (inkSession === session) await renderInkPage(session, 1);
  } catch {
    if (inkSession === session) {
      inkStatus.textContent = '手写卷面加载失败。可导入试卷 PDF，或打开来源原卷。';
      inkImport.hidden = false;
    }
  }
}

// Safari can interpret a Pencil stroke as a pan even when the SVG has
// touch-action set. Lock the entire scroll viewport while an ink tool is on.
inkScroll.addEventListener('touchmove', event => {
  if (inkSession && inkSession.tool !== 'scroll' && event.cancelable) event.preventDefault();
}, { passive: false });
inkScroll.addEventListener('dragstart', event => {
  if (inkSession && inkSession.tool !== 'scroll') event.preventDefault();
});

function setInkTool(tool) {
  finishPaperStroke();
  inkSession.tool = tool;
  const drawing = tool !== 'scroll';
  inkScroll.classList.toggle('is-ink-locked', drawing);
  inkLayer.classList.toggle('is-drawing', drawing);
  inkLayer.classList.toggle('is-erasing', tool === 'eraser');
  for (const button of paperInkDialog.querySelectorAll('[data-ink-tool]')) {
    button.setAttribute('aria-pressed', String(button.dataset.inkTool === tool));
  }
}

function inkPoint(event, session) {
  const box = inkLayer.getBoundingClientRect();
  const x = (event.clientX - box.left) / box.width * session.width;
  const y = (event.clientY - box.top) / box.height * session.height;
  return [Math.round(x * 4) / 4, Math.round(y * 4) / 4];
}

function eraseInkAt(event, session) {
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  if (hit?.parentNode !== inkLayer) return;
  const index = Array.prototype.indexOf.call(inkLayer.children, hit);
  if (!session.active.changed) rememberInkEdit(session);
  session.active.changed = true;
  session.strokes.splice(index, 1);
  hit.remove();
}

inkLayer.addEventListener('pointerdown', event => {
  const session = inkSession;
  if (!session || session.loading || session.active || session.tool === 'scroll' || event.button !== 0) return;
  const finger = event.pointerType === 'touch' && !paperInkDialog.querySelector('.paper-ink-finger').checked;
  // In pencil mode palms and fingers cannot leave ink. Drag to scroll in 阅读 mode.
  if (finger) return;
  event.preventDefault();
  const active = { id: event.pointerId };
  session.active = active;
  if (session.tool === 'eraser') {
    eraseInkAt(event, session);
  } else {
    const highlight = session.tool === 'highlight';
    const color = paperInkDialog.querySelector('.paper-ink-color').value;
    active.stroke = { color: highlight ? '#ffd443' : color, width: highlight ? 12 : 2.2, opacity: highlight ? 0.36 : 1, points: [inkPoint(event, session)] };
    active.line = renderInkStroke(active.stroke);
    inkLayer.append(active.line);
  }
  inkLayer.setPointerCapture(event.pointerId);
});

inkLayer.addEventListener('pointermove', event => {
  const session = inkSession;
  const active = session?.active;
  if (!active || active.id !== event.pointerId) return;
  if (!active.stroke) {
    eraseInkAt(event, session);
    return;
  }
  const samples = event.getCoalescedEvents?.();
  for (const sample of samples?.length ? samples : [event]) {
    const point = inkPoint(sample, session);
    const last = active.stroke.points.at(-1);
    if (last[0] !== point[0] || last[1] !== point[1]) active.stroke.points.push(point);
  }
  if (active.stroke.points.length > 1) {
    active.line.setAttribute('points', active.stroke.points.map(point => point.join(',')).join(' '));
  }
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  inkLayer.addEventListener(name, finishPaperStroke);
}

paperInkDialog.addEventListener('click', event => {
  const button = event.target.closest('button');
  const session = inkSession;
  if (!button || !session) return;
  if (button.dataset.inkTool) setInkTool(button.dataset.inkTool);
  if (button.dataset.inkPage && session.pdf && !session.loading) {
    finishPaperStroke();
    renderInkPage(session, session.requestedPage + Number(button.dataset.inkPage));
  }
  if (button.dataset.inkZoom) {
    finishPaperStroke();
    session.zoom = Math.max(1, Math.min(2.5, session.zoom + Number(button.dataset.inkZoom)));
    inkSurface.style.setProperty('--paper-zoom', Math.round(session.zoom * 100) + '%');
  }
  if (button === inkUndo && session.undo.length) {
    finishPaperStroke();
    session.strokes = session.undo.pop();
    savePaperInk(session);
  }
  if (button === inkImport) inkFile.click();
  if (button.dataset.inkAction === 'close') paperInkDialog.close();
});

inkFile.addEventListener('change', async () => {
  const session = inkSession;
  const file = inkFile.files[0];
  if (!session || !file) return;
  inkFile.value = '';
  inkImport.hidden = true;
  inkStatus.textContent = '正在打开导入的试卷…';
  try {
    const data = await file.arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', data);
    if (inkSession !== session) return;
    session.id = 'import:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    await session.task?.destroy();
    if (inkSession === session) await loadInkDocument(session, { data });
  } catch {
    if (inkSession === session) {
      inkStatus.textContent = '无法读取这个 PDF，请重新选择文件。';
      inkImport.hidden = false;
    }
  }
});

paperInkDialog.addEventListener('close', () => {
  finishPaperStroke();
  const session = inkSession;
  inkSession = null;
  session?.render?.cancel();
  session?.task?.destroy().catch(() => {});
  inkLayer.replaceChildren();
});
