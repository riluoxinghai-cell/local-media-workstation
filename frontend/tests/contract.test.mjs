import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeIdempotencyKey,
  groupDuplicates,
  normalizeJob,
  normalizeSnapshot,
  normalizeWindowsPath,
  validateDirectoryPair
} from '../src/data/contract.js';
import { createSyntheticSnapshot } from '../src/data/syntheticFixtures.js';
import { createWorkstationBridge, isLoopbackUrl } from '../src/services/bridge.js';
import { createStore } from '../src/state/store.js';
import { isAllowedLoopbackHost, isAllowedOrigin } from '../server.mjs';

test('normalizeWindowsPath normalizes slashes, casing, and trailing separators', () => {
  assert.equal(normalizeWindowsPath('D:/Media/Inbox///'), 'd:\\media\\inbox');
  assert.equal(normalizeWindowsPath('D:\\'), 'd:\\');
  assert.equal(normalizeWindowsPath('\\\\Server\\Share\\Dir\\'), '\\\\server\\share\\dir');
});

test('validateDirectoryPair rejects empty, equal, and bidirectional nested paths (A3)', () => {
  assert.equal(validateDirectoryPair('', 'D:\\out').valid, false);
  assert.equal(validateDirectoryPair('D:\\in', '').valid, false);
  assert.equal(validateDirectoryPair('D:\\in', 'D:/IN/').valid, false);
  assert.equal(validateDirectoryPair('D:\\in', 'D:\\in\\output').valid, false);
  assert.equal(validateDirectoryPair('D:\\', 'D:\\output').valid, false);

  // Bidirectional nesting: input inside output must also be rejected as hard error
  const reverseSlash = validateDirectoryPair('C:/out/in', 'C:/out');
  assert.equal(reverseSlash.valid, false);
  assert.ok(reverseSlash.errors.length > 0);

  const reverseWin = validateDirectoryPair('D:\\out\\in', 'D:\\out');
  assert.equal(reverseWin.valid, false);
  assert.ok(reverseWin.errors.length > 0);

  const reverseDrive = validateDirectoryPair('D:\\in', 'D:\\');
  assert.equal(reverseDrive.valid, false);
  assert.ok(reverseDrive.errors.length > 0);

  // Sibling prefixes must be allowed
  const siblingOut = validateDirectoryPair('D:\\in', 'D:\\in_out');
  assert.equal(siblingOut.valid, true);
  assert.equal(siblingOut.errors.length, 0);

  const siblingIn = validateDirectoryPair('D:\\out_in', 'D:\\out');
  assert.equal(siblingIn.valid, true);
  assert.equal(siblingIn.errors.length, 0);
});

test('normalizeSnapshot handles wrapper object, bare array, and CLI error payload', () => {
  const synth = createSyntheticSnapshot();
  const wrapped = normalizeSnapshot(synth);
  assert.equal(wrapped.jobs.length, 13);

  const bare = normalizeSnapshot(synth.jobs);
  assert.equal(bare.jobs.length, 13);

  const cliErr = normalizeSnapshot({
    error: { error_code: 'LOCK_HELD', message: '另一个监听进程正在运行', retryable: false }
  });
  assert.equal(cliErr.jobs.length, 0);
  assert.equal(cliErr.error.error_code, 'LOCK_HELD');
  assert.equal(cliErr.error.retryable, false);
});

test('normalizeJob supports Codex v1 contract fields and fallback shapes', () => {
  const job = normalizeJob({
    job_id: 'j-1',
    input_ref: 'sub/a.png',
    media_type: 'image',
    sha256: 'abc123',
    profile_id: 'photo',
    profile_version: '2',
    status: 'failed',
    steps: ['stable_check', 'sha256'],
    artifacts: [
      { type: 'image_preview', path: 'previews/j-1.png' },
      { type: 'bad', path: '' }
    ],
    review_reasons: ['possible_blur'],
    error_code: 'DECODE_ERR',
    message: '图片解码失败',
    retryable: true,
    metadata: { width: 800, height: 600 }
  });

  assert.equal(job.source_ref, 'sub/a.png');
  assert.equal(job.rule_version, 'photo:2');
  assert.equal(job.steps.length, 2);
  assert.equal(job.steps[0].name, 'stable_check');
  assert.equal(job.artifacts.length, 1);
  assert.equal(job.review_reasons[0].code, 'possible_blur');
  assert.equal(job.error.error_code, 'DECODE_ERR');
  assert.equal(job.error.retryable, true);
  assert.equal(computeIdempotencyKey(job), 'abc123:photo:2');
});

test('groupDuplicates groups canonical and duplicate jobs by sha256 + rule_version', () => {
  const synth = createSyntheticSnapshot();
  const normalized = normalizeSnapshot(synth);
  const groups = groupDuplicates(normalized.jobs);
  assert.equal(groups.length, 2);

  const imgGroup = groups.find((g) => g.canonical_job.job_id === 'job-101');
  assert.ok(imgGroup);
  assert.equal(imgGroup.sources.length, 2);
  assert.ok(imgGroup.sources.some((s) => s.job_id === 'job-102' && !s.is_canonical));
});

test('isLoopbackUrl and server loopback guards reject external hosts and origins', () => {
  assert.equal(isLoopbackUrl('http://127.0.0.1:4173'), true);
  assert.equal(isLoopbackUrl('http://localhost:8080/api'), true);
  assert.equal(isLoopbackUrl('http://[::1]:4173'), true);
  assert.equal(isLoopbackUrl('https://127.0.0.1:4173'), false);
  assert.equal(isLoopbackUrl('http://192.168.1.50:4173'), false);
  assert.equal(isLoopbackUrl('https://example.com'), false);
  assert.equal(isLoopbackUrl('file:///C:/test.json'), false);

  assert.equal(isAllowedLoopbackHost('127.0.0.1:4173'), true);
  assert.equal(isAllowedLoopbackHost('localhost:4173'), true);
  assert.equal(isAllowedLoopbackHost('[::1]:4173'), true);
  assert.equal(isAllowedLoopbackHost('evil.example:4173'), false);
  assert.equal(isAllowedLoopbackHost('10.0.0.5:4173'), false);

  assert.equal(isAllowedOrigin(undefined), true);
  assert.equal(isAllowedOrigin('http://127.0.0.1:4173'), true);
  assert.equal(isAllowedOrigin('http://evil.example'), false);
});

test('synthetic bridge advances queue and blocks unregistered output resolution', async () => {
  const bridge = createWorkstationBridge({ mode: 'synthetic' });
  const initial = await bridge.getSnapshot();
  const waitingBefore = initial.snapshot.jobs.filter((j) => j.status === 'waiting_for_copy').length;
  assert.equal(waitingBefore, 1);

  const sim = bridge.advanceSimulation();
  assert.ok(sim.changed >= 3);
  const waitingAfter = sim.snapshot.jobs.filter((j) => j.status === 'waiting_for_copy').length;
  assert.equal(waitingAfter, 0);

  const job101 = sim.snapshot.jobs.find((j) => j.job_id === 'job-101');
  await assert.rejects(
    () => bridge.openOutput(job101, { type: 'image_preview', path: 'unregistered/evil.png' }),
    /拒绝打开未在任务 artifacts 中登记的输出路径/
  );
  await assert.rejects(() => bridge.retryJob('job-110'), /不可重试/);
});

test('imported snapshot mode is strictly read-only and blocks writes and simulation (A1)', async () => {
  const bridge = createWorkstationBridge({ mode: 'synthetic' });
  const imported = bridge.loadSnapshotObject(
    {
      jobs: [
        {
          job_id: 'snap-wait',
          input_ref: 'copy.png',
          media_type: 'image',
          status: 'waiting_for_copy',
          steps: [],
          artifacts: []
        },
        {
          job_id: 'snap-fail',
          input_ref: 'broken.mp4',
          media_type: 'video',
          status: 'failed',
          error: { error_code: 'processing_failed', message: 'fail', retryable: true }
        },
        {
          job_id: 'snap-review',
          input_ref: 'blur.png',
          media_type: 'image',
          status: 'needs_review',
          review_reasons: ['possible_blur']
        }
      ]
    },
    'jobs.json'
  );

  assert.equal(bridge.getMode(), 'snapshot');
  assert.equal(imported.watcherRunning, null);
  assert.equal(imported.watcherState, 'unknown');
  assert.equal(imported.capabilities.readOnly, true);
  assert.equal(imported.capabilities.canSimulate, false);
  assert.equal(imported.capabilities.canControlWatcher, false);
  assert.equal(imported.capabilities.canEditConfig, false);
  assert.equal(imported.capabilities.canRetry, false);
  assert.equal(imported.capabilities.canReview, false);
  assert.equal(imported.snapshot.config.input_root, '');
  assert.equal(imported.snapshot.config.output_root, '');

  const sim = bridge.advanceSimulation();
  assert.equal(sim.changed, 0);
  assert.equal(sim.supported, false);
  assert.equal(sim.snapshot.jobs[0].status, 'waiting_for_copy');

  await assert.rejects(() => bridge.toggleWatcher(true), /只读/);
  await assert.rejects(
    () => bridge.updateConfig({ input_root: 'D:\\in', output_root: 'D:\\out' }),
    /只读/
  );
  await assert.rejects(() => bridge.retryJob('snap-fail'), /只读/);
  await assert.rejects(() => bridge.resolveReview('snap-review', 'keep'), /只读/);

  const current = await bridge.getSnapshot();
  assert.equal(current.watcherRunning, null);
  assert.equal(current.snapshot.jobs[1].status, 'failed');
  assert.equal(current.snapshot.jobs[2].status, 'needs_review');
});

test('loopback http mode clears synthetic state and blocks writes and simulation (A1)', async () => {
  const bridge = createWorkstationBridge({ mode: 'synthetic' });
  const switched = bridge.setMode('http', 'http://127.0.0.1:4173');

  assert.equal(bridge.getMode(), 'http');
  assert.equal(switched.watcherRunning, null);
  assert.equal(switched.watcherState, 'unknown');
  assert.equal(switched.capabilities.readOnly, true);
  assert.equal(switched.snapshot.jobs.length, 0);
  assert.equal(switched.snapshot.config.input_root, '');

  const sim = bridge.advanceSimulation();
  assert.equal(sim.changed, 0);
  assert.equal(sim.supported, false);

  await assert.rejects(() => bridge.toggleWatcher(true), /只读/);
  await assert.rejects(
    () => bridge.updateConfig({ input_root: 'D:\\in', output_root: 'D:\\out' }),
    /只读/
  );
  await assert.rejects(() => bridge.retryJob('job-109'), /只读/);
  await assert.rejects(() => bridge.resolveReview('job-103', 'keep'), /只读/);
});

test('desktop bridge reports honest capabilities and never fakes missing or failed actions (A1)', async () => {
  const prevWindow = globalThis.window;
  try {
    // 1. Minimal desktop bridge exposing only getSnapshot
    globalThis.window = {
      workstationBridge: {
        getSnapshot: async () => ({ jobs: [{ job_id: 'd-1', input_ref: 'a.png', status: 'completed' }] })
      }
    };

    const minimal = createWorkstationBridge();
    assert.equal(minimal.getMode(), 'desktop');
    const snap = await minimal.getSnapshot();
    assert.equal(snap.watcherRunning, null);
    assert.equal(snap.watcherState, 'unknown');
    assert.equal(snap.capabilities.canControlWatcher, false);
    assert.equal(snap.capabilities.canEditConfig, false);
    assert.equal(snap.capabilities.canRetry, false);
    assert.equal(snap.capabilities.canReview, false);
    assert.equal(snap.capabilities.canOpenSource, false);
    assert.equal(snap.capabilities.canOpenOutput, false);

    await assert.rejects(() => minimal.toggleWatcher(true), /toggleWatcher/);
    await assert.rejects(
      () => minimal.updateConfig({ input_root: 'D:\\in', output_root: 'D:\\out' }),
      /updateConfig/
    );
    await assert.rejects(() => minimal.retryJob('d-1'), /retryJob/);
    await assert.rejects(() => minimal.resolveReview('d-1', 'keep'), /resolveReview/);
    await assert.rejects(() => minimal.openSource(snap.snapshot.jobs[0]), /resolve/);
    assert.equal(minimal.getWatcherInfo().watcherRunning, null);

    // 2. Desktop bridge rejecting / reporting exited worker / confirming start
    let nextToggleReply = { ok: false, message: 'worker_busy' };
    globalThis.window = {
      workstationBridge: {
        getSnapshot: async () => ({ jobs: [], capabilities: ['toggleWatcher'] }),
        toggleWatcher: async () => nextToggleReply
      }
    };

    const fullBridge = createWorkstationBridge({ mode: 'desktop' });
    await assert.rejects(() => fullBridge.toggleWatcher(true), /toggleWatcher/);
    await fullBridge.getSnapshot();
    await assert.rejects(() => fullBridge.toggleWatcher(true), /worker_busy/);
    assert.notEqual(fullBridge.getWatcherInfo().watcherRunning, true);

    nextToggleReply = { running: false, exited: true, message: 'worker exited with code 1' };
    await assert.rejects(() => fullBridge.toggleWatcher(true), /exited/);
    assert.equal(fullBridge.getWatcherInfo().watcherRunning, false);
    assert.equal(fullBridge.getWatcherInfo().watcherState, 'exited');

    nextToggleReply = { ok: true, running: true };
    const started = await fullBridge.toggleWatcher(true);
    assert.equal(started.watcherRunning, true);
    assert.equal(started.watcherState, 'running');
    assert.equal(fullBridge.getWatcherInfo().watcherRunning, true);
  } finally {
    if (prevWindow === undefined) {
      delete globalThis.window;
    } else {
      globalThis.window = prevWindow;
    }
  }
});

test('store resetForModeSwitch clears stale jobs, selection, and watcher state (A1)', () => {
  const synth = normalizeSnapshot(createSyntheticSnapshot());
  const store = createStore(synth);
  assert.ok(store.getState().jobs.length > 0);
  assert.ok(store.getState().selectedJobId);

  store.resetForModeSwitch({
    mode: 'http',
    loopbackUrl: 'http://127.0.0.1:4173',
    label: '本机回环接口 (http://127.0.0.1:4173)',
    watcherRunning: null,
    watcherState: 'unknown',
    capabilities: {
      readOnly: true,
      canSimulate: false,
      canControlWatcher: false,
      canEditConfig: false,
      canRetry: false,
      canReview: false,
      canOpenSource: true,
      canOpenOutput: true
    }
  });

  const next = store.getState();
  assert.equal(next.mode, 'http');
  assert.equal(next.jobs.length, 0);
  assert.equal(next.selectedJobId, null);
  assert.equal(next.watcherRunning, null);
  assert.equal(next.watcherState, 'unknown');
  assert.equal(next.config.input_root, '');
  assert.equal(next.capabilities.readOnly, true);
});
