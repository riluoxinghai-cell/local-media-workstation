import {
  computeIdempotencyKey,
  extractCutoutDiagnostics,
  formatBytes,
  formatReviewResolution,
  formatTimestamp,
  isDuplicateJob,
  STATUS_META
} from '../data/contract.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const METADATA_LABELS = {
  engine: '处理引擎',
  background: '背景判断',
  analysis_size: '分析尺寸',
  foreground_pct: '前景占比 (%，非质量分)',
  fallback_reason: '回退原因',
  sam3_counts: 'SAM 3 候选数',
  peak_mib: '峰值显存 (MiB)',
  checkpoint: '模型权重',
  width: '宽度 (px)',
  height: '高度 (px)',
  format: '容器或编码格式',
  codec: '视频编码',
  file_size_bytes: '文件大小',
  observed_size_bytes: '当前已观测大小',
  duration_sec: '时长 (秒)',
  duration_s: '时长 (秒)',
  preview_seconds: '预览时长 (秒)',
  fps: '帧率 (fps)',
  blur_score: '清晰度得分',
  blur_threshold: '模糊阈值',
  color_space: '色彩空间',
  keyframe_count: '抽取关键帧数',
  stable_window_sec: '写入稳定窗口 (秒)'
};

const HISTORY_ACTION_LABELS = {
  retry: '单项重试',
  keep: '确认保留',
  needs_retake: '需重拍'
};

const BG_MODES = [
  { key: 'checker', label: '棋盘格' },
  { key: 'white', label: '白底' },
  { key: 'black', label: '黑底' }
];

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 6;
const ROOT_ZOOM_SCALE = 2.6;
// Shift focus downward toward seedling roots (in % of half-stage)
const ROOT_ZOOM_PAN_Y_RATIO = -0.3;

function formatMetaValue(key, value) {
  if (value === null || value === undefined) return '无';
  if (key.endsWith('_bytes') && typeof value === 'number') {
    return formatBytes(value);
  }
  return String(value);
}

function clamp(num, min, max) {
  return Math.max(min, Math.min(max, num));
}

function revokeElementBlob(mediaEl) {
  if (!mediaEl) return;
  const oldSrc = mediaEl.src;
  if (mediaEl.tagName === 'VIDEO') {
    mediaEl.pause?.();
    mediaEl.removeAttribute?.('src');
    mediaEl.load?.();
  }
  if (typeof oldSrc === 'string' && oldSrc.startsWith('blob:')) {
    URL.revokeObjectURL(oldSrc);
  }
}

export function mountInspectorPanel(container, handlers) {
  // Multi-slot preview cache so both single view and side-by-side compare release every Blob URL cleanly
  const slotCache = new Map();
  let lastStore = null;
  let lastJobId = null;
  let lastArtifactPath = null;

  // View state preserved across 1s polling & toast updates; reset on job/image change
  let bgMode = 'checker';
  let compareMode = false;
  let compareLeftIdx = 0;
  let compareRightIdx = 1;
  let zoomMode = 'fit'; // 'fit' | 'actual' | 'root' | 'custom'
  let scale = 1;
  let panX = 0;
  let panY = 0;

  let activeDrag = null;
  const trackedTransformTargets = [];
  const trackedZoomReadouts = [];

  function clearSlot(slotName) {
    const entry = slotCache.get(slotName);
    if (!entry) return;
    revokeElementBlob(entry.media);
    slotCache.delete(slotName);
  }

  function clearAllSlots() {
    for (const key of [...slotCache.keys()]) {
      clearSlot(key);
    }
  }

  function resetView() {
    zoomMode = 'fit';
    scale = 1;
    panX = 0;
    panY = 0;
  }

  function applyTransformDom() {
    const tx = `${panX.toFixed(1)}px`;
    const ty = `${panY.toFixed(1)}px`;
    const transform = scale === 1 && panX === 0 && panY === 0 ? '' : `translate(${tx}, ${ty}) scale(${scale.toFixed(3)})`;
    for (const imgEl of trackedTransformTargets) {
      if (imgEl && imgEl.style) {
        imgEl.style.transform = transform;
        imgEl.style.transformOrigin = 'center center';
      }
    }
    const pctText = zoomMode === 'fit' && scale === 1 ? '适应' : `${Math.round(scale * 100)}%`;
    for (const node of trackedZoomReadouts) {
      if (node) node.textContent = pctText;
    }
  }

  function setZoomPreset(preset, stageHeightPx = 420) {
    if (preset === 'fit') {
      resetView();
    } else if (preset === 'actual') {
      zoomMode = 'actual';
      scale = 1;
      panX = 0;
      panY = 0;
    } else if (preset === 'root') {
      zoomMode = 'root';
      scale = ROOT_ZOOM_SCALE;
      panX = 0;
      // Pull bottom root region up into the viewport center
      panY = Math.round(stageHeightPx * ROOT_ZOOM_PAN_Y_RATIO * (scale / 2));
    }
    applyTransformDom();
    if (lastStore) updateInspectorPanel(lastStore);
  }

  function adjustZoomBy(factor) {
    zoomMode = 'custom';
    scale = clamp(Number((scale * factor).toFixed(3)), ZOOM_MIN, ZOOM_MAX);
    if (scale <= 1 && Math.abs(factor - 1) > 0 && zoomMode === 'custom' && Math.abs(scale - 1) < 0.05) {
      scale = 1;
    }
    applyTransformDom();
  }

  function cycleBackground() {
    const idx = BG_MODES.findIndex((m) => m.key === bgMode);
    bgMode = BG_MODES[(idx + 1) % BG_MODES.length].key;
    if (lastStore) updateInspectorPanel(lastStore);
  }

  function toggleCompareIfPossible() {
    if (!lastStore) return;
    const job = lastStore.getSelectedJob();
    if (!job || job.artifact_state === 'unavailable') return;
    const imageArtifacts = getComparableImages(job);
    if (imageArtifacts.length < 2) return;
    compareMode = !compareMode;
    resetView();
    if (!compareMode) {
      clearSlot('left');
      clearSlot('right');
    } else {
      clearSlot('single');
    }
    updateInspectorPanel(lastStore);
  }

  function getComparableImages(job) {
    if (!job || !Array.isArray(job.artifacts)) return [];
    return job.artifacts
      .map((art, index) => ({ art, index }))
      .filter((entry) => entry.art.type !== 'video_preview');
  }

  function pickDefaultCompareIndices(job) {
    const images = getComparableImages(job);
    if (images.length < 2) return [0, 0];
    const src = images.find((i) => i.art.type === 'image_preview');
    const cut = images.find((i) => i.art.type === 'cutout');
    const mask = images.find((i) => i.art.type === 'mask');
    if (src && cut) return [src.index, cut.index];
    if (cut && mask) return [cut.index, mask.index];
    return [images[0].index, images[1].index];
  }

  function resolveStageMediaNode(slotName, job, artifact, canUseBridgePreview) {
    if (!artifact) {
      clearSlot(slotName);
      return { node: el('div', 'preview-empty', '未选择产物。'), isVideo: false };
    }

    if (canUseBridgePreview) {
      const key = `${job.job_id}/${artifact.path}`;
      const existing = slotCache.get(slotName);
      if (existing && existing.key !== key) {
        clearSlot(slotName);
      }

      let entry = slotCache.get(slotName);
      if (!entry) {
        const isVideo = artifact.type === 'video_preview';
        const target = el(isVideo ? 'video' : 'img');
        if (isVideo) {
          target.controls = true;
          target.muted = true;
          target.playsInline = true;
        } else {
          target.alt = artifact.label || artifact.path;
          target.draggable = false;
        }
        entry = { key, media: target, loading: true, error: null };
        slotCache.set(slotName, entry);

        handlers.getPreview(job, artifact.type).then((blob) => {
          const cur = slotCache.get(slotName);
          if (!cur || cur.media !== target || cur.key !== key) return;
          cur.loading = false;
          target.src = URL.createObjectURL(blob);
        }).catch((err) => {
          const cur = slotCache.get(slotName);
          if (!cur || cur.media !== target || cur.key !== key) return;
          cur.loading = false;
          cur.error = err?.message || '预览加载失败';
          cur.media = null;
          if (lastStore) updateInspectorPanel(lastStore);
        });
      }

      if (entry.error) {
        const errWrap = el('div', 'preview-empty');
        errWrap.appendChild(el('div', '', entry.error));
        const btnRetryPreview = el('button', 'btn-secondary btn-compact', '重试预览');
        btnRetryPreview.type = 'button';
        btnRetryPreview.style.marginTop = '10px';
        btnRetryPreview.addEventListener('click', () => {
          clearSlot(slotName);
          if (lastStore) updateInspectorPanel(lastStore);
        });
        errWrap.appendChild(btnRetryPreview);
        return { node: errWrap, isVideo: false };
      }

      return { node: entry.media, isVideo: artifact.type === 'video_preview' };
    }

    // Inline / synthetic preview URL path (no bridge preview call needed)
    clearSlot(slotName);
    if (artifact.preview_url) {
      const img = el('img');
      img.src = artifact.preview_url;
      img.alt = artifact.label || artifact.path;
      img.draggable = false;
      return { node: img, isVideo: false };
    }

    return {
      node: el('div', 'preview-empty', '已登记产物暂无内联预览图，可点击「打开已登记输出」由本地后端解析。'),
      isVideo: false
    };
  }

  function attachStagePointerInteractions(viewportEl, isVideo) {
    if (isVideo || !viewportEl?.addEventListener) return;
    viewportEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      adjustZoomBy(factor);
    }, { passive: false });

    viewportEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      activeDrag = {
        startX: e.clientX,
        startY: e.clientY,
        originPanX: panX,
        originPanY: panY
      };
      viewportEl.setPointerCapture?.(e.pointerId);
      viewportEl.classList?.add('is-dragging');
    });

    viewportEl.addEventListener('pointermove', (e) => {
      if (!activeDrag) return;
      panX = activeDrag.originPanX + (e.clientX - activeDrag.startX);
      panY = activeDrag.originPanY + (e.clientY - activeDrag.startY);
      if (zoomMode === 'fit') zoomMode = 'custom';
      applyTransformDom();
    });

    const endDrag = () => {
      if (!activeDrag) return;
      activeDrag = null;
      viewportEl.classList?.remove?.('is-dragging');
    };
    viewportEl.addEventListener('pointerup', endDrag);
    viewportEl.addEventListener('pointercancel', endDrag);

    viewportEl.addEventListener('dblclick', () => {
      if (zoomMode === 'root' || scale > 1.8) {
        setZoomPreset('fit');
      } else {
        setZoomPreset('root', viewportEl.clientHeight || 420);
      }
    });
  }

  function applyBackgroundClass(surfaceEl) {
    if (!surfaceEl) return;
    surfaceEl.classList?.add(`bg-${bgMode}`);
  }

  function applyActualZoomClass(imgEl, isActual) {
    if (!imgEl || !imgEl.style) return;
    if (isActual) {
      imgEl.style.width = 'auto';
      imgEl.style.height = 'auto';
      imgEl.style.maxWidth = 'none';
      imgEl.style.maxHeight = 'none';
    } else {
      imgEl.style.width = '100%';
      imgEl.style.height = '100%';
      imgEl.style.maxWidth = '100%';
      imgEl.style.maxHeight = '100%';
    }
  }

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', clearAllSlots);
  }

  function updateInspectorPanel(store) {
    lastStore = store;
    const state = store.getState();
    const caps = state.capabilities || {};
    const job = store.getSelectedJob();
    const nav = typeof store.getNavigationInfo === 'function'
      ? store.getNavigationInfo()
      : { hasPrev: false, hasNext: false, position: 0, total: 0 };

    container.innerHTML = '';
    trackedTransformTargets.length = 0;
    trackedZoomReadouts.length = 0;

    if (!job) {
      clearAllSlots();
      lastJobId = null;
      lastArtifactPath = null;
      container.appendChild(el('div', 'empty-state', '当前队列为空或未选择任务。可在左上角「更多」切换合成场景或导入快照。'));
      return;
    }

    const expired = job.artifact_state === 'unavailable';
    const artifacts = Array.isArray(job.artifacts) ? job.artifacts : [];
    const activeIdx = Math.min(state.selectedArtifactIndex || 0, Math.max(0, artifacts.length - 1));
    const activeArtifact = artifacts[activeIdx] || null;

    // Reset zoom/pan and compare pair when switching jobs or primary image
    if (job.job_id !== lastJobId) {
      clearAllSlots();
      resetView();
      const [defL, defR] = pickDefaultCompareIndices(job);
      compareLeftIdx = defL;
      compareRightIdx = defR;
      const canCompareNew = !expired && getComparableImages(job).length >= 2;
      if (!canCompareNew) compareMode = false;
      lastJobId = job.job_id;
      lastArtifactPath = activeArtifact?.path || null;
    } else if ((activeArtifact?.path || null) !== lastArtifactPath && !compareMode) {
      resetView();
      lastArtifactPath = activeArtifact?.path || null;
    }

    const comparableImages = expired ? [] : getComparableImages(job);
    const canCompare = comparableImages.length >= 2;
    if (!canCompare && compareMode) {
      compareMode = false;
      clearSlot('left');
      clearSlot('right');
    }

    const meta = STATUS_META[job.status] || STATUS_META.queued;
    const diag = extractCutoutDiagnostics(job);

    // 1. Compact review header bar with primary actions always visible above the fold
    const headSec = el('section', 'section-block review-header');
    const titleWrap = el('div', 'review-title-wrap');
    const title = el('h2', 'section-title review-filename', job.input_ref || job.job_id);
    title.title = job.input_ref || job.job_id;
    titleWrap.appendChild(title);

    const statusLine = el('div', 'field-row review-status-line');
    statusLine.appendChild(el('span', `status-cell tone-${meta.tone}`, meta.label));
    statusLine.appendChild(el('span', 'job-sub mono', job.job_id));
    if (job.review_resolution) {
      statusLine.appendChild(el('span', 'field-label review-resolution-text', '复核结果 · ' + formatReviewResolution(job.review_resolution)));
    }
    titleWrap.appendChild(statusLine);

    const headerActions = el('div', 'action-bar review-header-actions');

    const btnPrevJob = el('button', 'btn-secondary btn-compact', '上一张');
    btnPrevJob.type = 'button';
    btnPrevJob.disabled = !nav.hasPrev;
    btnPrevJob.addEventListener('click', () => handlers.onNavigateRelative?.(-1));

    const btnNextJob = el('button', 'btn-secondary btn-compact', '下一张');
    btnNextJob.type = 'button';
    btnNextJob.disabled = !nav.hasNext;
    btnNextJob.addEventListener('click', () => handlers.onNavigateRelative?.(1));

    const btnOpenSource = el('button', 'btn-secondary btn-compact', '打开只读原件');
    btnOpenSource.type = 'button';
    btnOpenSource.disabled = !caps.canOpenSource;
    btnOpenSource.addEventListener('click', () => handlers.onOpenSource(job));

    const btnOpenOutput = el('button', 'btn-secondary btn-compact', '打开已登记输出');
    btnOpenOutput.type = 'button';
    btnOpenOutput.disabled = expired || artifacts.length === 0 || !caps.canOpenOutput;
    btnOpenOutput.addEventListener('click', () => {
      handlers.onOpenOutput(job, artifacts[activeIdx]);
    });

    headerActions.append(btnPrevJob, btnNextJob, btnOpenSource, btnOpenOutput);

    if (job.status === 'needs_review') {
      const reviewPending = Boolean(store.isActionPending?.(`review:${job.job_id}`));
      const btnKeep = el('button', 'btn-primary btn-compact', reviewPending ? '提交中...' : '确认保留');
      btnKeep.type = 'button';
      btnKeep.disabled = !caps.canReview || reviewPending;
      btnKeep.addEventListener('click', () => handlers.onResolveReview(job.job_id, 'keep'));

      const btnRetake = el('button', 'btn-secondary btn-compact', reviewPending ? '提交中...' : '标记需重拍');
      btnRetake.type = 'button';
      btnRetake.disabled = !caps.canReview || reviewPending;
      btnRetake.addEventListener('click', () => handlers.onResolveReview(job.job_id, 'needs_retake'));

      headerActions.append(btnKeep, btnRetake);
    }

    headSec.append(titleWrap, headerActions);
    container.appendChild(headSec);

    // 2. Primary Review Stage (dominates workspace area)
    const previewSec = el('section', 'section-block review-stage-section');

    const toolbarTop = el('div', 'stage-toolbar');
    // Artifact buttons ONLY use .keyframe-btn to preserve cutout_panel.js & desktop_smoke.js contracts
    const strip = el('div', 'keyframe-strip');
    if (!expired && artifacts.length > 0) {
      artifacts.forEach((art, index) => {
        const isActive = !compareMode && index === activeIdx;
        const btn = el(
          'button',
          `keyframe-btn${isActive ? ' is-active' : ''}`,
          art.timestamp_label || art.label || art.type
        );
        btn.type = 'button';
        btn.addEventListener('click', () => {
          if (compareMode) {
            compareMode = false;
            clearSlot('left');
            clearSlot('right');
          }
          handlers.onSelectArtifact(index);
        });
        strip.appendChild(btn);
      });
    }
    toolbarTop.appendChild(strip);

    // Right side of toolbar: view mode (single / side-by-side compare)
    const viewTools = el('div', 'stage-tool-group');
    if (canCompare) {
      const modeSeg = el('div', 'mini-segmented');
      modeSeg.setAttribute?.('role', 'group');
      modeSeg.setAttribute?.('aria-label', '预览模式');
      const btnSingle = el('button', `mini-seg-btn${!compareMode ? ' is-active' : ''}`, '单图');
      btnSingle.type = 'button';
      btnSingle.addEventListener('click', () => {
        if (!compareMode) return;
        compareMode = false;
        clearSlot('left');
        clearSlot('right');
        resetView();
        updateInspectorPanel(store);
      });
      const btnCompare = el('button', `mini-seg-btn${compareMode ? ' is-active' : ''}`, '双图对照');
      btnCompare.type = 'button';
      btnCompare.addEventListener('click', () => {
        if (compareMode) return;
        compareMode = true;
        clearSlot('single');
        const safeL = comparableImages.some((i) => i.index === compareLeftIdx);
        const safeR = comparableImages.some((i) => i.index === compareRightIdx);
        if (!safeL || !safeR || compareLeftIdx === compareRightIdx) {
          const [defL, defR] = pickDefaultCompareIndices(job);
          compareLeftIdx = defL;
          compareRightIdx = defR;
        }
        resetView();
        updateInspectorPanel(store);
      });
      modeSeg.append(btnSingle, btnCompare);
      viewTools.appendChild(modeSeg);
    }

    // Background switcher (checker / white / black)
    const bgSeg = el('div', 'mini-segmented');
    bgSeg.setAttribute?.('role', 'group');
    bgSeg.setAttribute?.('aria-label', '背景底色');
    for (const bg of BG_MODES) {
      const b = el('button', `mini-seg-btn${bgMode === bg.key ? ' is-active' : ''}`, bg.label);
      b.type = 'button';
      b.addEventListener('click', () => {
        bgMode = bg.key;
        updateInspectorPanel(store);
      });
      bgSeg.appendChild(b);
    }
    viewTools.appendChild(bgSeg);

    // Zoom controls (fit / 100% / root zoom / - / +)
    const zoomSeg = el('div', 'mini-segmented');
    zoomSeg.setAttribute?.('role', 'group');
    zoomSeg.setAttribute?.('aria-label', '缩放控制');
    const btnZoomOut = el('button', 'mini-seg-btn', '-');
    btnZoomOut.type = 'button';
    btnZoomOut.setAttribute?.('aria-label', '缩小');
    btnZoomOut.addEventListener('click', () => adjustZoomBy(1 / 1.25));

    const zoomReadout = el('span', 'zoom-readout', zoomMode === 'fit' && scale === 1 ? '适应' : `${Math.round(scale * 100)}%`);
    trackedZoomReadouts.push(zoomReadout);

    const btnZoomIn = el('button', 'mini-seg-btn', '+');
    btnZoomIn.type = 'button';
    btnZoomIn.setAttribute?.('aria-label', '放大');
    btnZoomIn.addEventListener('click', () => adjustZoomBy(1.25));

    const btnFit = el('button', `mini-seg-btn${zoomMode === 'fit' ? ' is-active' : ''}`, '适应窗口');
    btnFit.type = 'button';
    btnFit.addEventListener('click', () => setZoomPreset('fit'));

    const btnActual = el('button', `mini-seg-btn${zoomMode === 'actual' ? ' is-active' : ''}`, '100%');
    btnActual.type = 'button';
    btnActual.addEventListener('click', () => setZoomPreset('actual'));

    const btnRoot = el('button', `mini-seg-btn${zoomMode === 'root' ? ' is-active' : ''}`, '放大看根尖');
    btnRoot.type = 'button';
    btnRoot.addEventListener('click', () => setZoomPreset('root', 440));

    zoomSeg.append(btnZoomOut, zoomReadout, btnZoomIn, btnFit, btnActual, btnRoot);
    viewTools.appendChild(zoomSeg);

    toolbarTop.appendChild(viewTools);
    previewSec.appendChild(toolbarTop);

    // Compare selectors row when in side-by-side mode
    if (compareMode && canCompare) {
      const cmpRow = el('div', 'compare-selectors');
      const mkSelect = (labelText, currentIndex, onPick) => {
        const wrap = el('label', 'compare-pick');
        wrap.appendChild(el('span', 'job-sub', labelText));
        const sel = el('select', 'select-input select-compact');
        for (const item of comparableImages) {
          const opt = el('option', '', item.art.label || item.art.type);
          opt.value = String(item.index);
          sel.appendChild(opt);
        }
        sel.value = String(currentIndex);
        sel.addEventListener('change', () => {
          onPick(Number(sel.value));
          resetView();
          updateInspectorPanel(store);
        });
        wrap.appendChild(sel);
        return wrap;
      };
      cmpRow.append(
        mkSelect('左图', compareLeftIdx, (v) => { compareLeftIdx = v; }),
        mkSelect('右图', compareRightIdx, (v) => { compareRightIdx = v; }),
        el('span', 'job-sub', '滚轮缩放与拖拽平移在左右两图同步生效')
      );
      previewSec.appendChild(cmpRow);
    }

    // Missing artifact warning (never tries to read arbitrary paths)
    if (!expired && diag.isCutoutJob && diag.missingArtifacts.length > 0) {
      const missBox = el('div', 'validation-box is-warning stage-alert');
      const labels = diag.missingArtifacts.map((m) => m.label).join('、');
      missBox.textContent = `缺项提示：当前任务未登记 ${labels}，界面仅展示已登记产物，不会自行读取任意路径。`;
      previewSec.appendChild(missBox);
    }

    // Main canvas viewport
    const canUseBridgePreview = !expired && Boolean(caps.canPreview);
    if (expired) {
      clearAllSlots();
      const stage = el('div', 'preview-stage preview-stage-main');
      stage.appendChild(el('p', 'preview-empty', '此历史任务的预览已失效。请查看重新生成的任务，或核对原件。'));
      previewSec.appendChild(stage);
    } else if (compareMode && canCompare) {
      clearSlot('single');
      const grid = el('div', 'compare-grid');
      const leftArt = artifacts[compareLeftIdx] || artifacts[comparableImages[0].index];
      const rightArt = artifacts[compareRightIdx] || artifacts[comparableImages[1].index];

      for (const [slotName, titleText, art] of [
        ['left', leftArt?.label || leftArt?.type || '左图', leftArt],
        ['right', rightArt?.label || rightArt?.type || '右图', rightArt]
      ]) {
        const pane = el('div', 'compare-pane');
        const cap = el('div', 'compare-caption', titleText);
        const surface = el('div', 'preview-stage compare-stage');
        applyBackgroundClass(surface);
        const resolved = resolveStageMediaNode(slotName, job, art, canUseBridgePreview);
        if (resolved.node.tagName === 'IMG') {
          applyActualZoomClass(resolved.node, zoomMode === 'actual');
          trackedTransformTargets.push(resolved.node);
        }
        surface.appendChild(resolved.node);
        attachStagePointerInteractions(surface, resolved.isVideo);
        pane.append(cap, surface);
        grid.appendChild(pane);
      }
      previewSec.appendChild(grid);
    } else if (activeArtifact) {
      clearSlot('left');
      clearSlot('right');
      const stage = el('div', 'preview-stage preview-stage-main');
      applyBackgroundClass(stage);
      const resolved = resolveStageMediaNode('single', job, activeArtifact, canUseBridgePreview);
      if (resolved.node.tagName === 'IMG') {
        applyActualZoomClass(resolved.node, zoomMode === 'actual');
        trackedTransformTargets.push(resolved.node);
      }
      stage.appendChild(resolved.node);
      attachStagePointerInteractions(stage, resolved.isVideo);
      previewSec.appendChild(stage);
    } else {
      clearAllSlots();
      const stage = el('div', 'preview-stage preview-stage-main');
      stage.appendChild(
        el(
          'div',
          'preview-empty',
          job.status === 'waiting_for_copy'
            ? '文件仍在复制，写入稳定前不消费原件，暂无预览。'
            : '当前任务尚未登记可展示的输出预览，请核对处理状态或原件。'
        )
      );
      previewSec.appendChild(stage);
    }

    if (!expired && artifacts.length > 0) {
      applyTransformDom();
      const hint = el('p', 'muted-note stage-hint', '快捷键：↑/↓ 或 J/K 切任务，1/2/3 切图，C 双图对照，B 切底色，0 适应窗口，Z 放大看根尖。');
      previewSec.appendChild(hint);
    }
    container.appendChild(previewSec);

    // 3. Honest diagnostics strip (background, engine, fallback reason, no accuracy without GT)
    if (diag.isCutoutJob || job.status === 'needs_review' || job.status === 'failed' || isDuplicateJob(job)) {
      const diagSec = el('section', 'section-block');
      diagSec.appendChild(el('h3', 'subsection-title', '复核诊断与状态说明'));

      if (diag.isCutoutJob) {
        const dGrid = el('div', 'diag-grid');
        const addDiag = (k, v, extraClass = '') => {
          const cell = el('div', 'diag-cell');
          cell.appendChild(el('div', 'diag-label', k));
          cell.appendChild(el('div', `diag-value ${extraClass}`.trim(), v));
          dGrid.appendChild(cell);
        };
        addDiag('背景判断', diag.background || '未记录');
        addDiag('处理引擎', diag.engine || '未记录');
        addDiag(
          '回退原因',
          diag.fallbackReasons.length > 0
            ? diag.fallbackReasons.map((r) => `${r.message} (${r.code})`).join('；')
            : '无回退记录'
        );
        addDiag(
          '前景占比',
          diag.foregroundPct !== null ? `${diag.foregroundPct}%（仅面积参考，非质量分）` : '未记录'
        );
        if (!diag.hasGroundTruth) {
          addDiag('准确率评估', '无人工真值，不显示准确率');
        }
        diagSec.appendChild(dGrid);
      }

      if (job.status === 'needs_review') {
        const box = el('div', 'validation-box is-warning');
        if (job.review_reasons.length === 0) {
          box.textContent = '已标记为待复核，请核对预览画面质量。';
        } else {
          const ul = el('ul', 'reason-list');
          for (const r of job.review_reasons) {
            ul.appendChild(el('li', '', `${r.message} (${r.code})`));
          }
          box.appendChild(ul);
        }
        diagSec.appendChild(box);

        if (state.mode !== 'desktop') {
          const act = el('div', 'action-bar');
          const reviewPending = Boolean(store.isActionPending?.(`review:${job.job_id}`));
          const btnRequeue = el('button', 'btn-secondary btn-compact', '重新入队');
          btnRequeue.type = 'button';
          btnRequeue.disabled = !caps.canReview || reviewPending;
          btnRequeue.addEventListener('click', () => handlers.onResolveReview(job.job_id, 'requeue'));
          act.appendChild(btnRequeue);
          diagSec.appendChild(act);
        }
        if (!caps.canReview) {
          diagSec.appendChild(el('p', 'muted-note', '当前为只读模式或未接复核接口，暂不支持持久化复核操作。'));
        }
      }

      if (isDuplicateJob(job)) {
        const note = el(
          'p',
          'muted-note',
          `本文件与任务 ${job.duplicate_of || '主记录'} 具有相同 SHA-256 与规则版本，已共享输出产物并完整保留当前来源路径，原件未移动或删除。`
        );
        diagSec.appendChild(note);
        if (job.duplicate_of) {
          const act = el('div', 'action-bar');
          const btnJump = el('button', 'btn-secondary btn-compact', `跳转到主任务 (${job.duplicate_of})`);
          btnJump.type = 'button';
          btnJump.addEventListener('click', () => handlers.onSelectJob(job.duplicate_of));
          act.appendChild(btnJump);
          diagSec.appendChild(act);
        }
      }

      if (job.status === 'failed' || job.error) {
        const box = el('div', 'validation-box is-error');
        const code = job.error?.error_code || 'UNKNOWN_ERROR';
        const msg = job.error?.message || '处理过程中发生未知异常。';
        const retryable = Boolean(job.error?.retryable);
        box.appendChild(el('div', 'mono', `错误码: ${code} / retryable=${String(retryable)}`));
        box.appendChild(el('div', '', msg));
        diagSec.appendChild(box);

        const act = el('div', 'action-bar');
        const retryPending = Boolean(store.isActionPending?.(`retry:${job.job_id}`));
        const retryLabel = !retryable
          ? '不可自动重试'
          : retryPending
            ? '重试提交中...'
            : caps.canRetry
              ? '重新入队重试'
              : '只读模式不可重试';
        const btnRetry = el('button', 'btn-primary btn-compact', retryLabel);
        btnRetry.type = 'button';
        btnRetry.disabled = !retryable || !caps.canRetry || retryPending;
        btnRetry.addEventListener('click', () => handlers.onRetryJob(job.job_id));
        act.appendChild(btnRetry);
        diagSec.appendChild(act);
      }

      container.appendChild(diagSec);
    }

    // 4. Traceability & metadata + steps + history + registered artifacts
    const detailsGrid = el('div', 'inspector-details-grid');

    const metaSec = el('section', 'section-block');
    metaSec.appendChild(el('h3', 'subsection-title', '溯源与媒体元数据'));
    const grid = el('div', 'kv-grid');

    const basePairs = [
      ['来源引用', job.source_ref || job.input_ref],
      ['规则版本', job.rule_version],
      ['幂等键', computeIdempotencyKey(job)],
      ['SHA-256', job.sha256 || '文件写入中，尚未计算'],
      ['创建时间', formatTimestamp(job.created_at)],
      ['更新时间', formatTimestamp(job.updated_at)]
    ];

    for (const [k, v] of Object.entries(job.metadata || {})) {
      basePairs.push([METADATA_LABELS[k] || k, formatMetaValue(k, v)]);
    }

    for (const [key, val] of basePairs) {
      grid.appendChild(el('div', 'kv-key', key));
      const vNode = el('div', 'kv-val', val);
      if (key === 'SHA-256' || key === '幂等键' || key === '来源引用' || key === '规则版本') {
        vNode.classList.add('mono');
      }
      grid.appendChild(vNode);
    }
    metaSec.appendChild(grid);
    detailsGrid.appendChild(metaSec);

    const sideCol = el('div', 'inspector-side-col');

    const stepSec = el('section', 'section-block');
    stepSec.appendChild(el('h3', 'subsection-title', '处理步骤记录'));
    if (job.steps.length === 0) {
      stepSec.appendChild(el('p', 'muted-note', '暂无已完成的步骤记录。'));
    } else {
      const list = el('ul', 'step-list');
      for (const st of job.steps) {
        const li = el('li', 'step-item');
        li.appendChild(el('span', 'mono', st.name));
        li.appendChild(el('span', 'job-sub', st.status === 'completed' ? '已完成' : st.status));
        list.appendChild(li);
      }
      stepSec.appendChild(list);
    }
    sideCol.appendChild(stepSec);

    if (Array.isArray(job.history) && job.history.length > 0) {
      const histSec = el('section', 'section-block');
      histSec.appendChild(el('h3', 'subsection-title', '操作与复核历史'));
      const list = el('ul', 'step-list');
      for (const item of job.history) {
        const li = el('li', 'step-item');
        const actionText = HISTORY_ACTION_LABELS[item.action] || item.action;
        const leftText = item.error?.error_code
          ? `${actionText} (${item.error.error_code})`
          : actionText;
        const rightParts = [];
        if (item.status) rightParts.push(STATUS_META[item.status]?.shortLabel || item.status);
        if (item.at) rightParts.push(formatTimestamp(item.at));
        li.append(el('span', '', leftText), el('span', 'job-sub', rightParts.join(' / ')));
        list.appendChild(li);
      }
      histSec.appendChild(list);
      sideCol.appendChild(histSec);
    }

    const artSec = el('section', 'section-block');
    artSec.appendChild(el('h3', 'subsection-title', '已登记输出产物'));
    if (artifacts.length === 0) {
      artSec.appendChild(el('p', 'muted-note', '暂无已登记的输出文件，前端不会自行猜测或拼接输出路径。'));
    } else {
      const list = el('ul', 'artifact-list');
      for (const art of artifacts) {
        const li = el('li', 'artifact-item');
        const left = el('div', 'artifact-meta');
        left.appendChild(el('div', '', `${art.label || art.type} (${art.type})`));
        const sizePart = art.size_bytes !== null ? ` / ${formatBytes(art.size_bytes)}` : '';
        const hashPart = art.sha256 ? ` / sha256:${art.sha256.slice(0, 8)}` : '';
        left.appendChild(el('div', 'job-sub mono', `${art.path}${sizePart}${hashPart}`));
        const btn = el('button', 'btn-secondary btn-compact', '打开产物');
        btn.type = 'button';
        btn.disabled = expired || !caps.canOpenOutput;
        btn.addEventListener('click', () => handlers.onOpenOutput(job, art));
        li.append(left, btn);
        list.appendChild(li);
      }
      artSec.appendChild(list);
    }
    sideCol.appendChild(artSec);

    detailsGrid.appendChild(sideCol);
    container.appendChild(detailsGrid);
  }

  updateInspectorPanel.handleShortcut = function handleShortcut(action) {
    if (action === 'compare') toggleCompareIfPossible();
    else if (action === 'background') cycleBackground();
    else if (action === 'fit') setZoomPreset('fit');
    else if (action === 'root_zoom') setZoomPreset('root', 440);
  };

  return updateInspectorPanel;
}
