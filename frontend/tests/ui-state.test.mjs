import test from 'node:test';
import assert from 'node:assert/strict';

import { formatReviewResolution, normalizeJob } from '../src/data/contract.js';
import { mountConfigPanel } from '../src/components/configPanel.js';
import { mountInspectorPanel } from '../src/components/inspectorPanel.js';
import { createWorkstationBridge } from '../src/services/bridge.js';
import { createStore } from '../src/state/store.js';

function createFakeDom() {
  class FakeElement {
    constructor(tagName) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.className = '';
      this.classList = { add: () => {}, remove: () => {}, toggle: () => {} };
      this.dataset = {};
      this._textContent = '';
      this.children = [];
      this.style = {};
      this.listeners = new Map();
      this.disabled = false;
      this.hidden = false;
      this.controls = false;
      this.muted = false;
      this.playsInline = false;
      this.src = '';
      this.paused = false;
      this.loadedCount = 0;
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
    removeAttribute(attr) {
      if (attr === 'src') this.src = '';
    }
    pause() {
      this.paused = true;
    }
    load() {
      this.loadedCount += 1;
    }
  }

  return {
    createElement: (tag) => new FakeElement(tag),
    FakeElement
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

test('store action pending guard prevents duplicate submit and resets on completion', () => {
  const store = createStore({ jobs: [] });
  assert.equal(store.isActionPending('retry:job-1'), false);

  store.setActionPending('retry:job-1', true);
  assert.equal(store.isActionPending('retry:job-1'), true);
  assert.equal(store.isActionPending('retry:job-2'), false);

  store.setActionPending('retry:job-1', false);
  assert.equal(store.isActionPending('retry:job-1'), false);
});

test('store resetForModeSwitch clears pendingActions, jobs, selection, and watcher state', () => {
  const store = createStore({
    jobs: [
      {
        job_id: 'j-1',
        input_ref: 'a.png',
        media_type: 'image',
        status: 'completed'
      }
    ]
  });
  store.setActionPending('watcher', true);
  assert.equal(store.getState().jobs.length, 1);
  assert.equal(store.isActionPending('watcher'), true);

  store.resetForModeSwitch({
    mode: 'desktop',
    label: '桌面进程内桥接',
    watcherRunning: null,
    watcherState: 'unknown',
    capabilities: { readOnly: true }
  });

  const next = store.getState();
  assert.equal(next.jobs.length, 0);
  assert.equal(next.selectedJobId, null);
  assert.equal(next.watcherRunning, null);
  assert.equal(next.watcherState, 'unknown');
  assert.equal(next.pendingActions.size, 0);
});

test('store setWatcherStatus preserves stopping state', () => {
  const store = createStore({ jobs: [] }, { mode: 'desktop' });
  store.setWatcherStatus(false, 'stopping');
  assert.equal(store.getState().watcherRunning, false);
  assert.equal(store.getState().watcherState, 'stopping');
});

test('store applySnapshotPayload preserves artifact_state unavailable metadata', () => {
  const store = createStore({ jobs: [] }, { mode: 'desktop' });
  store.applySnapshotPayload({
    mode: 'desktop',
    watcherRunning: false,
    watcherState: 'stopped',
    snapshot: {
      jobs: [
        {
          job_id: 'j-old',
          input_ref: 'old.png',
          source_ref: 'old.png',
          media_type: 'image',
          status: 'completed',
          artifact_state: 'unavailable',
          artifacts: [{ type: 'image_preview', path: 'old/preview.jpg', size_bytes: 0 }]
        }
      ]
    }
  });

  const job = store.getSelectedJob();
  assert.ok(job);
  assert.equal(job.artifact_state, 'unavailable');
});

test('normalizeJob preserves history and artifact sha256, and formatReviewResolution localizes labels', () => {
  const job = normalizeJob({
    job_id: 'j-hist',
    input_ref: 'sample.png',
    media_type: 'image',
    status: 'completed',
    review_resolution: 'needs_retake',
    artifacts: [{ type: 'image_preview', path: 'p.jpg', size_bytes: 120, sha256: 'deadbeef0123' }],
    history: [
      {
        at: '2026-12-18T03:40:00+00:00',
        status: 'needs_review',
        action: 'needs_retake',
        error: null
      }
    ]
  });

  assert.equal(job.artifacts[0].sha256, 'deadbeef0123');
  assert.equal(job.history.length, 1);
  assert.equal(job.history[0].action, 'needs_retake');
  assert.equal(job.history[0].status, 'needs_review');
  assert.equal(formatReviewResolution('keep'), '确认保留');
  assert.equal(formatReviewResolution('needs_retake'), '需重拍');
});

test('inspectorPanel mutes video, revokes blobs on switch, blocks infinite retry loop, and discards stale resolve', async () => {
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
      const url = `blob:test-${++seq}`;
      created.push(url);
      return url;
    };
    globalThis.URL.revokeObjectURL = (url) => {
      revoked.push(url);
    };
    globalThis.window = { addEventListener: () => {} };

    const container = dom.createElement('div');
    let previewCalls = 0;
    let resolveSlow;
    let mode = 'video';

    const update = mountInspectorPanel(container, {
      getPreview: () => {
        previewCalls += 1;
        if (mode === 'video') return Promise.resolve({ ok: true });
        if (mode === 'fail') return Promise.reject(new Error('预览暂时不可用'));
        return new Promise((r) => {
          resolveSlow = r;
        });
      },
      onSelectJob: () => {},
      onSelectArtifact: () => {},
      onResolveReview: () => {},
      onRetryJob: () => {},
      onOpenSource: () => {},
      onOpenOutput: () => {}
    });

    const store = createStore(
      {
        jobs: [
          normalizeJob({
            job_id: 'vid-1',
            input_ref: 'clip.mp4',
            media_type: 'video',
            status: 'completed',
            artifacts: [{ type: 'video_preview', path: 'v/preview.mp4', size_bytes: 512 }],
            history: [{ at: '2026-12-18T03:40:00Z', status: 'failed', action: 'retry' }]
          }),
          normalizeJob({
            job_id: 'img-fail',
            input_ref: 'fail.png',
            media_type: 'image',
            status: 'completed',
            artifacts: [{ type: 'image_preview', path: 'i/fail.jpg', size_bytes: 200 }]
          }),
          normalizeJob({
            job_id: 'img-slow',
            input_ref: 'slow.png',
            media_type: 'image',
            status: 'completed',
            artifacts: [{ type: 'image_preview', path: 'i/slow.jpg', size_bytes: 200 }]
          })
        ]
      },
      {
        mode: 'desktop',
        watcherRunning: true,
        watcherState: 'running',
        capabilities: {
          canPreview: true,
          canOpenSource: true,
          canOpenOutput: true
        }
      }
    );

    // 1. Video preview sets muted/controls/playsInline and renders history
    update(store);
    await new Promise((r) => setTimeout(r, 10));
    const videos = collectByTag(container, 'VIDEO');
    assert.equal(videos.length, 1);
    assert.equal(videos[0].muted, true);
    assert.equal(videos[0].controls, true);
    assert.equal(videos[0].playsInline, true);
    assert.equal(videos[0].src, 'blob:test-1');
    assert.ok(container.textContent.includes('操作与复核历史'));
    assert.ok(container.textContent.includes('单项重试'));

    // 2. Switching to another job pauses video, revokes old blob, and failed preview does NOT re-loop
    mode = 'fail';
    store.selectJob('img-fail');
    update(store);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(videos[0].paused, true);
    assert.deepEqual(revoked, ['blob:test-1']);
    assert.ok(container.textContent.includes('预览暂时不可用'));

    const callsAfterFirstFail = previewCalls;
    update(store); // simulate 1s polling re-render
    update(store);
    assert.equal(previewCalls, callsAfterFirstFail);

    // 3. Rapid switch discards slow promise without creating orphan blob URL
    mode = 'slow';
    store.selectJob('img-slow');
    update(store);
    store.selectJob('vid-1');
    mode = 'video';
    update(store);
    resolveSlow({ ok: true });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(created.length, 2);
  } finally {
    globalThis.document = prevDoc;
    globalThis.URL.createObjectURL = prevCreate;
    globalThis.URL.revokeObjectURL = prevRevoke;
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test('desktop chooseDirectory supports cancel without overwriting config and disconnect revokes capabilities', async () => {
  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  try {
    let disconnected = false;
    let pickerReply = { path: 'D:\\Picked\\in' };
    globalThis.window = {
      workstationBridge: {
        getSnapshot: async () => {
          if (disconnected) throw new Error('桥接进程已关闭');
          return {
            jobs: [],
            capabilities: ['chooseDirectory', 'updateConfig', 'toggleWatcher'],
            watcher: { state: 'stopped', running: false },
            config: {
              input_root: 'D:\\Initial\\in',
              output_root: 'D:\\Initial\\out',
              profile_id: 'basic',
              profile_version: '1'
            }
          };
        },
        chooseDirectory: async () => pickerReply,
        updateConfig: async (cfg) => ({ config: cfg }),
        toggleWatcher: async (running) => ({ running, state: running ? 'running' : 'stopped' })
      }
    };

    const bridge = createWorkstationBridge();
    const first = await bridge.getSnapshot();
    assert.equal(first.capabilities.canChooseDirectory, true);
    assert.equal(first.capabilities.canEditConfig, true);

    // 1. Valid selection and cancel ({ path: null })
    const picked = await bridge.chooseDirectory('input_root');
    assert.equal(picked.path, 'D:\\Picked\\in');
    pickerReply = { path: null };
    const cancelled = await bridge.chooseDirectory('output_root');
    assert.equal(cancelled.path, null);

    // 2. Simulate disconnect during polling getSnapshot()
    disconnected = true;
    await assert.rejects(() => bridge.getSnapshot(), /桥接进程已关闭/);
    const revokedCaps = bridge.getCapabilities();
    assert.equal(revokedCaps.canChooseDirectory, false);
    assert.equal(revokedCaps.canEditConfig, false);
    assert.equal(revokedCaps.canControlWatcher, false);
    assert.equal(bridge.getWatcherInfo().watcherRunning, null);
    assert.equal(bridge.getWatcherInfo().watcherState, 'unknown');
    await assert.rejects(() => bridge.chooseDirectory('input_root'), /目录选择不可用/);

    // 3. Verify configPanel disables editing when disconnected capabilities are applied
    const dom = createFakeDom();
    globalThis.document = { createElement: dom.createElement, activeElement: null };
    const panelEl = dom.createElement('aside');
    const store = createStore(first.snapshot, {
      mode: 'desktop',
      watcherRunning: null,
      watcherState: 'unknown',
      capabilities: revokedCaps
    });
    const updateConfig = mountConfigPanel(panelEl, {
      getProfiles: () => store.getState().profiles,
      onDraftChange: (patch) => store.setDraftConfig(patch),
      onSaveConfig: () => {},
      onChooseDirectory: () => {},
      onModeSwitch: () => {}
    });
    updateConfig(store.getState());
    const dirAndVerInputs = collectByTag(panelEl, 'INPUT').filter(
      (el) => el.type === 'text' && el.id !== 'cfg-loopback-url'
    );
    assert.equal(dirAndVerInputs.length, 3);
    assert.ok(dirAndVerInputs.every((el) => el.disabled === true));
    assert.ok(panelEl.textContent.includes('目录与规则编辑已禁用'));
  } finally {
    if (prevDoc === undefined) {
      delete globalThis.document;
    } else {
      globalThis.document = prevDoc;
    }
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});
