import test from 'node:test';
import assert from 'node:assert/strict';

import { extractCutoutDiagnostics, normalizeJob } from '../src/data/contract.js';
import {
  createSyntheticScenario,
  SYNTHETIC_SCENARIOS
} from '../src/data/syntheticFixtures.js';
import { mountInspectorPanel } from '../src/components/inspectorPanel.js';
import { createWorkstationBridge } from '../src/services/bridge.js';
import { createStore } from '../src/state/store.js';

test('structured background and fallback fields preserve old snapshots without duplicate notes', () => {
  const metadata = { background: '近单色', background_code: 'dark_gray', fallback_code: 'sam3_empty' };
  for (const review_reasons of [[], ['sam3_empty']]) {
    const diag = extractCutoutDiagnostics({ profile_id: 'cutout', metadata, review_reasons });
    assert.equal(diag.background, '暗灰底');
    assert.equal(diag.fallbackReasons.length, 1);
    assert.equal(diag.fallbackReasons[0].code, 'sam3_empty');
    assert.equal(diag.hasGroundTruth, false);
  }
  assert.equal(extractCutoutDiagnostics({ metadata: { background: '复杂' } }).background, '复杂');
});

function createFakeDom() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.className = '';
      this.classes = new Set();
      this.classList = {
        add: (...names) => names.forEach((n) => this.classes.add(n)),
        remove: (...names) => names.forEach((n) => this.classes.delete(n)),
        toggle: (n, force) => {
          if (force === true) this.classes.add(n);
          else if (force === false) this.classes.delete(n);
          else if (this.classes.has(n)) this.classes.delete(n);
          else this.classes.add(n);
        }
      };
      this.dataset = {};
      this.attrs = {};
      this._textContent = '';
      this.children = [];
      this.style = {};
      this.listeners = new Map();
      this.disabled = false;
      this.hidden = false;
      this.src = '';
    }
    set innerHTML(val) {
      if (val === '') this.children = [];
    }
    get innerHTML() {
      return '';
    }
    set textContent(val) {
      this._textContent = String(val ?? '');
    }
    get textContent() {
      return this._textContent + this.children.map((c) => c.textContent).join(' ');
    }
    setAttribute(k, v) {
      this.attrs[k] = String(v);
    }
    removeAttribute(k) {
      delete this.attrs[k];
      if (k === 'src') this.src = '';
    }
    appendChild(child) {
      this.children.push(child);
      return child;
    }
    append(...nodes) {
      for (const n of nodes) this.children.push(n);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    click() {
      const fns = this.listeners.get('click') || [];
      for (const fn of fns) fn({ stopPropagation() {}, preventDefault() {} });
    }
    pause() {}
    load() {}
  }

  return {
    createElement: (tag) => new FakeElement(tag)
  };
}

function collectByTag(root, tagUpper, out = []) {
  if (!root || !Array.isArray(root.children)) return out;
  for (const child of root.children) {
    if (child.tagName === tagUpper) out.push(child);
    collectByTag(child, tagUpper, out);
  }
  return out;
}

function findButton(root, exactText) {
  return collectByTag(root, 'BUTTON').find((b) => b.textContent.trim() === exactText) || null;
}

test('all required synthetic scenarios exist and cover empty, running, failed, review, missing_images, and bridge_disconnected', () => {
  const keys = SYNTHETIC_SCENARIOS.map((s) => s.key);
  for (const required of ['default', 'empty', 'running', 'failed', 'review', 'missing_images', 'bridge_disconnected']) {
    assert.ok(keys.includes(required), `missing scenario ${required}`);
  }

  assert.equal(createSyntheticScenario('empty').jobs.length, 0);
  assert.ok(createSyntheticScenario('running').jobs.every((j) => ['waiting_for_copy', 'queued', 'running'].includes(j.status)));
  assert.ok(createSyntheticScenario('failed').jobs.every((j) => j.status === 'failed'));
  assert.ok(createSyntheticScenario('review').jobs.every((j) => j.status === 'needs_review'));

  const missing = createSyntheticScenario('missing_images').jobs;
  assert.ok(missing.some((j) => j.artifact_state === 'unavailable'));
  assert.ok(missing.some((j) => {
    const diag = extractCutoutDiagnostics(normalizeJob(j));
    return diag.missingArtifacts.length === 2;
  }));

  const bridge = createWorkstationBridge({ mode: 'synthetic' });
  const disconnected = bridge.loadSyntheticScenario('bridge_disconnected');
  assert.equal(disconnected.disconnected, true);
  assert.equal(disconnected.watcherRunning, null);
  assert.equal(disconnected.capabilities.canEditConfig, false);
  assert.equal(disconnected.capabilities.canReview, false);
  assert.equal(disconnected.capabilities.canRetry, false);
  assert.equal(disconnected.capabilities.canPreview, false);
});

test('extractCutoutDiagnostics reports honest fields and never treats foreground_pct as accuracy', () => {
  const samFallback = normalizeJob({
    job_id: 's-1',
    input_ref: 'seedlings/test.png',
    profile_id: 'rice_sam3',
    status: 'needs_review',
    review_reasons: ['check_whole_plant', 'sam3_empty'],
    artifacts: [
      { type: 'cutout', path: 'c.png' },
      { type: 'image_preview', path: 'p.jpg' }
    ],
    metadata: {
      background: '近单色',
      engine: '蓝底 · 局部色差',
      foreground_pct: 12.4
    }
  });

  const diag = extractCutoutDiagnostics(samFallback);
  assert.equal(diag.isCutoutJob, true);
  assert.equal(diag.background, '近单色');
  assert.equal(diag.engine, '蓝底 · 局部色差');
  assert.equal(diag.foregroundPct, 12.4);
  assert.equal(diag.hasGroundTruth, false);
  assert.equal(diag.accuracyText, '无真值，不显示准确率');
  assert.equal(diag.fallbackReasons.length, 1);
  assert.equal(diag.fallbackReasons[0].code, 'sam3_empty');
  assert.deepEqual(diag.missingArtifacts.map((m) => m.type), ['mask']);
});

test('store navigation and batch summary track filtered queue accurately', () => {
  const store = createStore(createSyntheticScenario('default'));
  const summary = store.getBatchSummary();
  assert.equal(summary.total, 13);
  assert.ok(summary.needsReview >= 3);
  assert.ok(summary.failed >= 2);
  assert.ok(summary.progressPct >= 0 && summary.progressPct <= 100);

  store.setActiveTab('needs_review');
  const reviewJobs = store.getFilteredJobs();
  assert.ok(reviewJobs.length >= 3);
  store.selectJob(reviewJobs[0].job_id);
  assert.equal(store.getNavigationInfo().position, 1);
  assert.equal(store.getNavigationInfo().hasPrev, false);
  assert.equal(store.getNavigationInfo().hasNext, true);

  store.selectRelativeJob(1);
  assert.equal(store.getSelectedJob().job_id, reviewJobs[1].job_id);
  assert.equal(store.getNavigationInfo().position, 2);

  store.selectRelativeJob(-1);
  assert.equal(store.getSelectedJob().job_id, reviewJobs[0].job_id);
});

test('inspectorPanel compare mode synchronizes zoom, resets on image switch, and revokes all slot blobs', async () => {
  const prevDoc = globalThis.document;
  const prevCreate = globalThis.URL.createObjectURL;
  const prevRevoke = globalThis.URL.revokeObjectURL;
  const prevWindow = globalThis.window;

  const dom = createFakeDom();
  const created = [];
  const revoked = [];
  let seq = 0;

  try {
    globalThis.document = { createElement: dom.createElement };
    globalThis.URL.createObjectURL = () => {
      const url = `blob:cmp-${++seq}`;
      created.push(url);
      return url;
    };
    globalThis.URL.revokeObjectURL = (url) => {
      revoked.push(url);
    };
    globalThis.window = { addEventListener: () => {} };

    const container = dom.createElement('section');
    const update = mountInspectorPanel(container, {
      getPreview: () => Promise.resolve({ ok: true }),
      onSelectJob: () => {},
      onNavigateRelative: () => {},
      onSelectArtifact: () => {},
      onResolveReview: () => {},
      onRetryJob: () => {},
      onOpenSource: () => {},
      onOpenOutput: () => {}
    });

    const jobA = normalizeJob({
      job_id: 'cut-a',
      input_ref: 'seedlings/a.png',
      profile_id: 'cutout',
      status: 'needs_review',
      review_reasons: ['check_whole_plant'],
      artifacts: [
        { type: 'cutout', path: 'a/cutout.png' },
        { type: 'mask', path: 'a/mask.png' },
        { type: 'image_preview', path: 'a/preview.jpg' }
      ],
      metadata: {
        background: '近单色',
        engine: '粉底细根外置 v4',
        foreground_pct: 14.2
      }
    });
    const jobB = normalizeJob({
      job_id: 'cut-b',
      input_ref: 'seedlings/b.png',
      profile_id: 'cutout',
      status: 'needs_review',
      artifacts: [{ type: 'cutout', path: 'b/cutout.png' }],
      metadata: { background: '复杂', engine: 'U²-NetP' }
    });

    const store = createStore(
      { jobs: [jobA, jobB] },
      {
        mode: 'desktop',
        watcherRunning: false,
        watcherState: 'stopped',
        capabilities: { canPreview: true, canReview: true, canOpenSource: true, canOpenOutput: true }
      }
    );

    // Single view -> verify artifact tab labels exact match for cutout_panel.js contract
    update(store);
    await new Promise((r) => setTimeout(r, 10));
    const keyframeLabels = collectByTag(container, 'BUTTON')
      .filter((b) => b.className.split(/\s+/).includes('keyframe-btn'))
      .map((b) => b.textContent);
    assert.deepEqual(keyframeLabels, ['透明整株', '黑白掩膜', '原图预览']);
    assert.ok(container.textContent.includes('无人工真值，不显示准确率'));
    assert.ok(!container.textContent.includes('准确率 14.2%'));
    assert.equal(created.length, 1);

    // Switch to side-by-side compare mode -> revokes single blob and creates 2 compare blobs
    findButton(container, '双图对照').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(revoked.includes('blob:cmp-1'));
    assert.equal(created.length, 3);

    // Zoom to root tip -> both compare images receive identical transform
    findButton(container, '放大看根尖').click();
    const imgsZoomed = collectByTag(container, 'IMG');
    assert.equal(imgsZoomed.length, 2);
    assert.ok(imgsZoomed[0].style.transform.includes('scale('));
    assert.equal(imgsZoomed[0].style.transform, imgsZoomed[1].style.transform);

    // Switch to job B (missing source & mask) -> revokes both compare blobs & resets zoom
    store.selectJob('cut-b');
    update(store);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(revoked.includes('blob:cmp-2'));
    assert.ok(revoked.includes('blob:cmp-3'));
    assert.ok(container.textContent.includes('缺项提示'));
    assert.ok(container.textContent.includes('原图预览'));
    assert.ok(container.textContent.includes('黑白掩膜'));
    const imgB = collectByTag(container, 'IMG')[0];
    assert.equal(imgB.style.transform, '');
  } finally {
    globalThis.document = prevDoc;
    globalThis.URL.createObjectURL = prevCreate;
    globalThis.URL.revokeObjectURL = prevRevoke;
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
  }
});
