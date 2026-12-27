import { mountConfigPanel } from './components/configPanel.js';
import { mountInspectorPanel } from './components/inspectorPanel.js';
import { mountQueueView } from './components/queueView.js';
import { SYNTHETIC_SCENARIOS } from './data/syntheticFixtures.js';
import { createWorkstationBridge } from './services/bridge.js';
import { createStore } from './state/store.js';

if (location.hash === '#desktop' && !window.workstationBridge && !window.pywebview?.api) {
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      window.removeEventListener('pywebviewready', onReady);
      resolve();
    }, 10000);
    function onReady() {
      clearTimeout(timer);
      resolve();
    }
    window.addEventListener('pywebviewready', onReady, { once: true });
  });
}

const bridge = createWorkstationBridge();
let initial;
let initialError = null;
try {
  initial = await bridge.getSnapshot();
} catch (err) {
  initialError = err;
  initial = {
    snapshot: { jobs: [] },
    label: bridge.getMode() === 'desktop' ? '桌面桥接未就绪' : bridge.getSnapshotLabel(),
    watcherRunning: null,
    watcherState: 'unknown',
    capabilities: bridge.getCapabilities()
  };
}

const store = createStore(initial.snapshot, {
  mode: bridge.getMode(),
  loopbackUrl: bridge.getLoopbackUrl(),
  label: initial.label,
  watcherRunning: initial.watcherRunning,
  watcherState: initial.watcherState,
  capabilities: initial.capabilities
});

// In desktop mode with no configured directory yet, open the config drawer so first-run setup is effortless.
if (bridge.getMode() === 'desktop' && !store.getState().config?.input_root) {
  store.setConfigDrawerOpen(true);
}

const topSourceLabel = document.getElementById('topbar-source-label');
const topDirSummary = document.getElementById('topbar-dir-summary');
const topBatchSummary = document.getElementById('topbar-batch-summary');
const btnJumpReview = document.getElementById('btn-jump-review');
const btnJumpFailed = document.getElementById('btn-jump-failed');
const watcherIndicator = document.getElementById('watcher-indicator');
const btnToggleWatcher = document.getElementById('btn-toggle-watcher');
const btnAdvanceSim = document.getElementById('btn-advance-sim');
const btnResetSynthetic = document.getElementById('btn-reset-synthetic');
const btnToggleConfig = document.getElementById('btn-toggle-config');
const configBackdrop = document.getElementById('config-backdrop');
const secondaryMenu = document.getElementById('secondary-menu');
const scenarioMenuList = document.getElementById('scenario-menu-list');
const fileInput = document.getElementById('snapshot-file-input');
const modeBanner = document.getElementById('mode-banner');
const toastBanner = document.getElementById('toast-banner');

let simulatedDisconnected = false;
let toastTimer = null;

function notify(text, tone = 'info') {
  store.showToast(text, tone);
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    store.clearToast();
  }, 4800);
}

function closeSecondaryMenu() {
  if (secondaryMenu && secondaryMenu.open) {
    secondaryMenu.open = false;
  }
}

// Populate synthetic acceptance scenario buttons in the secondary menu
if (scenarioMenuList) {
  for (const sc of SYNTHETIC_SCENARIOS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'menu-item';
    btn.setAttribute('role', 'menuitem');
    btn.textContent = sc.label;
    btn.dataset.scenario = sc.key;
    btn.addEventListener('click', () => {
      closeSecondaryMenu();
      const res = bridge.loadSyntheticScenario(sc.key);
      simulatedDisconnected = Boolean(res.disconnected);
      store.applySnapshotPayload({
        ...res,
        mode: res.disconnected ? 'desktop' : 'synthetic'
      });
      store.setActiveTab('all');
      store.setMediaFilter('all');
      store.setSearchQuery('');
      store.setModeInfo(
        res.disconnected ? 'desktop' : 'synthetic',
        bridge.getLoopbackUrl(),
        res.label,
        res.capabilities
      );
      store.appendBridgeLog({ kind: 'scenario', text: `切换场景 ${sc.label}` });
      notify(
        res.disconnected
          ? '已模拟桌面桥接断开：所有写入与预览操作已禁用，可在「更多」中重置样例恢复。'
          : `已载入合成场景：${sc.label}（${res.snapshot.jobs.length} 条任务）。`,
        res.disconnected ? 'error' : 'info'
      );
    });
    scenarioMenuList.appendChild(btn);
  }
}

const updateConfigPanel = mountConfigPanel(document.getElementById('config-rail'), {
  getProfiles: () => store.getState().profiles,
  onCloseDrawer() {
    store.setConfigDrawerOpen(false);
  },
  onDraftChange(patch) {
    store.setDraftConfig(patch);
  },
  async onSaveConfig() {
    if (store.isActionPending('config')) return;
    store.setActionPending('config', true);
    try {
      const draft = store.getState().draftConfig;
      const res = await bridge.updateConfig(draft);
      store.commitSavedConfig(res.config);
      if (bridge.getMode() === 'desktop' && !simulatedDisconnected) await syncDesktop(true);
      store.appendBridgeLog({ kind: 'config', text: `应用目录规则 (${res.config.profile_id}:${res.config.profile_version})` });
      notify(
        res.warnings.length > 0
          ? `配置已保存（注意：${res.warnings.join(' ')}）`
          : '目录与模板配置已校验并应用。',
        res.warnings.length > 0 ? 'warning' : 'success'
      );
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      store.setActionPending('config', false);
    }
  },
  async onChooseDirectory(field) {
    if (!store.getState().capabilities?.canChooseDirectory || typeof bridge.chooseDirectory !== 'function') {
      notify('当前模式未启用本机目录选择能力。', 'error');
      return;
    }
    try {
      const res = await bridge.chooseDirectory(field);
      if (!res?.path) {
        notify('已取消目录选择，原目录保持不变。', 'info');
        return;
      }
      store.setDraftConfig({ [field]: res.path });
    } catch (err) {
      if (bridge.getMode() === 'desktop') {
        store.setModeInfo('desktop', bridge.getLoopbackUrl(), store.getState().snapshotLabel, bridge.getCapabilities());
      }
      notify(err.message, 'error');
    }
  },
  async onModeSwitch(nextMode, nextUrl, forceFetch = false) {
    try {
      simulatedDisconnected = false;
      const switched = bridge.setMode(nextMode, nextUrl);
      store.resetForModeSwitch(switched);
      const data = await bridge.getSnapshot();
      store.applySnapshotPayload({
        ...data,
        mode: bridge.getMode()
      });
      store.setModeInfo(bridge.getMode(), bridge.getLoopbackUrl(), data.label, data.capabilities);
      store.appendBridgeLog({ kind: bridge.getMode(), text: forceFetch ? '手动刷新数据源' : '切换数据源模式' });
      notify(`已切换为：${data.label}`, 'success');
    } catch (err) {
      notify(err.message, 'error');
      renderAll();
    }
  }
});

async function handleRetryJob(jobId) {
  const actionKey = `retry:${jobId}`;
  if (store.isActionPending(actionKey)) return;
  store.setActionPending(actionKey, true);
  try {
    const res = await bridge.retryJob(jobId);
    store.applySnapshotPayload({
      snapshot: res.snapshot,
      watcherRunning: res.watcherRunning ?? store.getState().watcherRunning,
      watcherState: res.watcherState || store.getState().watcherState,
      capabilities: res.capabilities || store.getState().capabilities,
      label: bridge.getSnapshotLabel(),
      mode: bridge.getMode()
    });
    store.appendBridgeLog({ kind: 'retry', text: `重新入队任务 ${jobId}` });
    notify(`任务 ${jobId} 已重新入队。`, 'success');
  } catch (err) {
    notify(err.message, 'error');
  } finally {
    store.setActionPending(actionKey, false);
  }
}

const updateQueueView = mountQueueView(document.getElementById('queue-workspace'), {
  onTabChange(tab) {
    store.setActiveTab(tab);
  },
  onMediaFilterChange(filter) {
    store.setMediaFilter(filter);
  },
  onSearchChange(query) {
    store.setSearchQuery(query);
  },
  onSelectJob(jobId) {
    store.selectJob(jobId);
  },
  onNavigateRelative(delta) {
    store.selectRelativeJob(delta);
  },
  onRetryJob: handleRetryJob
});

const updateInspectorPanel = mountInspectorPanel(document.getElementById('inspector-pane'), {
  onSelectJob(jobId) {
    store.selectJob(jobId);
  },
  onNavigateRelative(delta) {
    store.selectRelativeJob(delta);
  },
  getPreview: (job, kind) => bridge.getPreview(job, kind),
  onSelectArtifact(index) {
    store.selectArtifactIndex(index);
  },
  async onResolveReview(jobId, decision) {
    const actionKey = `review:${jobId}`;
    if (store.isActionPending(actionKey)) return;
    store.setActionPending(actionKey, true);
    try {
      const res = await bridge.resolveReview(jobId, decision);
      store.applySnapshotPayload({
        snapshot: res.snapshot,
        watcherRunning: res.watcherRunning ?? store.getState().watcherRunning,
        watcherState: res.watcherState || store.getState().watcherState,
        capabilities: res.capabilities || store.getState().capabilities,
        label: bridge.getSnapshotLabel(),
        mode: bridge.getMode()
      });
      store.appendBridgeLog({ kind: 'review', text: `复核处置 ${jobId} -> ${decision}` });
      notify(`已完成任务 ${jobId} 的复核操作。`, 'success');
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      store.setActionPending(actionKey, false);
    }
  },
  onRetryJob: handleRetryJob,
  async onOpenSource(job) {
    try {
      const res = await bridge.openSource(job);
      store.appendBridgeLog({ kind: 'resolve:source', text: `${job.job_id} -> ${res.ref}` });
      notify(res.message, 'info');
    } catch (err) {
      if (bridge.getMode() === 'desktop') {
        store.setModeInfo('desktop', bridge.getLoopbackUrl(), store.getState().snapshotLabel, bridge.getCapabilities());
      }
      notify(err.message, 'error');
    }
  },
  async onOpenOutput(job, artifact) {
    try {
      const res = await bridge.openOutput(job, artifact);
      store.appendBridgeLog({ kind: `resolve:${res.kind}`, text: `${job.job_id} -> ${res.ref}` });
      notify(res.message, 'info');
    } catch (err) {
      if (bridge.getMode() === 'desktop') {
        store.setModeInfo('desktop', bridge.getLoopbackUrl(), store.getState().snapshotLabel, bridge.getCapabilities());
      }
      notify(err.message, 'error');
    }
  }
});

function shortenDirectory(dirPath) {
  if (!dirPath) return '未设置目录';
  const normalized = String(dirPath).replace(/[\\/]+$/, '');
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return normalized;
  return `${parts[0]}\\...\\${parts[parts.length - 1]}`;
}

function renderTopbar(state) {
  topSourceLabel.textContent = state.snapshotLabel;
  const inputRoot = state.config?.input_root || state.draftConfig?.input_root || '';
  topDirSummary.textContent = shortenDirectory(inputRoot);
  topDirSummary.title = inputRoot ? `当前输入目录：${inputRoot}` : '尚未配置输入目录';

  const summary = store.getBatchSummary();
  topBatchSummary.textContent = `进度 ${summary.finished}/${summary.total}`;
  btnJumpReview.textContent = `待复核 ${summary.needsReview}`;
  btnJumpFailed.textContent = `失败 ${summary.failed}`;
  btnJumpReview.classList.toggle('is-active-filter', state.activeTab === 'needs_review');
  btnJumpFailed.classList.toggle('is-active-filter', state.activeTab === 'failed');

  const caps = state.capabilities || {};
  const watcherPending = Boolean(state.pendingActions?.has('watcher'));
  const stopping = state.watcherState === 'stopping';

  watcherIndicator.classList.remove('is-paused', 'is-unknown', 'is-exited', 'is-stopping');
  if (state.mode === 'synthetic') {
    watcherIndicator.textContent = state.watcherRunning ? '模拟运行中' : '模拟已暂停';
    if (!state.watcherRunning) watcherIndicator.classList.add('is-paused');
  } else if (state.mode === 'snapshot' || state.mode === 'http') {
    watcherIndicator.textContent = '只读 / 状态未知';
    watcherIndicator.classList.add('is-unknown');
  } else if (state.watcherState === 'exited') {
    watcherIndicator.textContent = '监听进程已退出';
    watcherIndicator.classList.add('is-exited');
  } else if (stopping) {
    watcherIndicator.textContent = '监听停止中';
    watcherIndicator.classList.add('is-stopping');
  } else if (state.watcherState === 'running' || state.watcherRunning === true) {
    watcherIndicator.textContent = '监听运行中';
  } else if (state.watcherState === 'stopped' || state.watcherRunning === false) {
    watcherIndicator.textContent = '监听已暂停';
    watcherIndicator.classList.add('is-paused');
  } else {
    watcherIndicator.textContent = simulatedDisconnected ? '桥接已断开' : '监听状态未知';
    watcherIndicator.classList.add('is-unknown');
  }

  btnToggleWatcher.disabled = !caps.canControlWatcher || stopping || watcherPending;
  if (watcherPending) {
    btnToggleWatcher.textContent = '处理中...';
  } else if (stopping) {
    btnToggleWatcher.textContent = '停止中...';
  } else if (!caps.canControlWatcher) {
    btnToggleWatcher.textContent = state.mode === 'desktop' ? '未连接控制' : '只读不可控';
  } else {
    btnToggleWatcher.textContent = state.watcherRunning ? '暂停监听' : '开始监听';
  }

  const simSupported = state.mode === 'synthetic' && Boolean(caps.canSimulate);
  btnAdvanceSim.hidden = !simSupported;

  btnToggleConfig.setAttribute('aria-expanded', String(state.mobileConfigOpen));
  if (configBackdrop) {
    configBackdrop.hidden = !state.mobileConfigOpen;
  }

  // Distinct banner so real tasks vs synthetic / disconnected states can never be confused
  if (modeBanner) {
    if (simulatedDisconnected || (state.mode === 'desktop' && state.snapshotLabel.includes('断开'))) {
      modeBanner.hidden = false;
      modeBanner.className = 'mode-banner is-disconnected';
      modeBanner.textContent = '桌面桥接已断开：当前画面仅保留断连前的只读状态，写入、复核与预览读取已停用。';
    } else if (state.mode === 'synthetic') {
      modeBanner.hidden = false;
      modeBanner.className = 'mode-banner is-synthetic';
      modeBanner.textContent = '当前为内置合成演示数据，不会读取、修改或上传任何真实科研素材。';
    } else if (state.mode === 'snapshot' || state.mode === 'http') {
      modeBanner.hidden = false;
      modeBanner.className = 'mode-banner is-readonly';
      modeBanner.textContent = '当前为只读快照视图，所有写操作与模拟推进已禁用。';
    } else {
      modeBanner.hidden = true;
      modeBanner.textContent = '';
    }
  }

  if (state.toast) {
    toastBanner.hidden = false;
    toastBanner.textContent = state.toast.text;
    toastBanner.className = `toast-banner is-${state.toast.tone}`;
  } else {
    toastBanner.hidden = true;
    toastBanner.textContent = '';
  }
}

function renderAll() {
  const state = store.getState();
  renderTopbar(state);
  updateConfigPanel(state);
  updateQueueView(store);
  updateInspectorPanel(store);
}

store.subscribe(renderAll);

let syncing = false;
async function syncDesktop(force = false) {
  if (syncing || simulatedDisconnected || bridge.getMode() !== 'desktop') return;
  syncing = true;
  try {
    const data = await bridge.getSnapshot();
    const state = store.getState();
    if (bridge.getMode() !== 'desktop' || simulatedDisconnected) return;
    if (
      force ||
      data.watcherState !== state.watcherState ||
      JSON.stringify(data.snapshot.jobs) !== JSON.stringify(state.jobs)
    ) {
      store.applySnapshotPayload({ ...data, mode: 'desktop' });
    }
  } catch (err) {
    if (bridge.getMode() === 'desktop') {
      store.setModeInfo('desktop', bridge.getLoopbackUrl(), '桌面桥接已断开', bridge.getCapabilities());
      store.setWatcherStatus(null, 'unknown');
      notify(`桌面桥接连接异常：${err.message}`, 'error');
    }
  } finally {
    syncing = false;
  }
}

setInterval(() => {
  const state = store.getState();
  if (
    !simulatedDisconnected &&
    state.mode === 'desktop' &&
    (state.watcherRunning || state.watcherState === 'stopping') &&
    !state.pendingActions.size
  ) {
    syncDesktop();
  }
}, 1000);

btnJumpReview.addEventListener('click', () => {
  store.setActiveTab('needs_review');
  const first = store.getFilteredJobs()[0];
  if (first) store.selectJob(first.job_id);
});

btnJumpFailed.addEventListener('click', () => {
  store.setActiveTab('failed');
  const first = store.getFilteredJobs()[0];
  if (first) store.selectJob(first.job_id);
});

btnToggleWatcher.addEventListener('click', async () => {
  if (store.isActionPending('watcher')) return;
  store.setActionPending('watcher', true);
  try {
    const next = !store.getState().watcherRunning;
    if (next && bridge.getMode() === 'desktop') {
      const { config, draftConfig } = store.getState();
      if (!config.input_root || JSON.stringify(config) !== JSON.stringify(draftConfig)) {
        throw new Error('请先应用目录与规则。');
      }
    } else if (!next && bridge.getMode() === 'desktop') {
      store.setWatcherStatus(true, 'stopping');
    }
    const res = await bridge.toggleWatcher(next);
    store.setWatcherStatus(res.watcherRunning, res.watcherState);
    if (bridge.getMode() === 'desktop' && !simulatedDisconnected) await syncDesktop(true);
    store.appendBridgeLog({ kind: 'watcher', text: res.watcherRunning ? '启动监听' : '暂停监听' });
    notify(res.message, 'info');
  } catch (err) {
    const info = bridge.getWatcherInfo();
    store.setWatcherStatus(info.watcherRunning, info.watcherState);
    notify(err.message, 'error');
  } finally {
    store.setActionPending('watcher', false);
  }
});

btnAdvanceSim.addEventListener('click', () => {
  closeSecondaryMenu();
  const res = bridge.advanceSimulation();
  if (res.supported === false) {
    notify(res.message || '当前模式已禁止模拟推进。', 'error');
    return;
  }
  store.applySnapshotPayload({
    snapshot: res.snapshot,
    watcherRunning: store.getState().watcherRunning,
    watcherState: store.getState().watcherState,
    capabilities: bridge.getCapabilities(),
    label: bridge.getSnapshotLabel(),
    mode: bridge.getMode()
  });
  store.appendBridgeLog({ kind: 'simulate', text: `推进状态 ${res.changed} 项` });
  notify(
    res.changed > 0
      ? `已推进 ${res.changed} 个队列中任务的状态。`
      : '没有待推进的写入中/排队中/处理中任务。',
    res.changed > 0 ? 'success' : 'info'
  );
});

btnResetSynthetic.addEventListener('click', () => {
  closeSecondaryMenu();
  simulatedDisconnected = false;
  const res = bridge.resetSynthetic();
  store.applySnapshotPayload({
    ...res,
    mode: 'synthetic'
  });
  store.setActiveTab('all');
  store.setMediaFilter('all');
  store.setSearchQuery('');
  store.setModeInfo('synthetic', bridge.getLoopbackUrl(), res.label, res.capabilities);
  store.appendBridgeLog({ kind: 'reset', text: '重置为内置合成样例' });
  notify('已恢复为默认合成数据样例。', 'info');
});

btnToggleConfig.addEventListener('click', () => {
  store.setConfigDrawerOpen(!store.getState().mobileConfigOpen);
});

if (configBackdrop) {
  configBackdrop.addEventListener('click', () => {
    store.setConfigDrawerOpen(false);
  });
}

fileInput.addEventListener('change', async (e) => {
  closeSecondaryMenu();
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    simulatedDisconnected = false;
    const text = await file.text();
    const parsed = JSON.parse(text);
    const res = bridge.loadSnapshotObject(parsed, file.name);
    store.applySnapshotPayload({
      ...res,
      mode: 'snapshot'
    });
    store.setModeInfo('snapshot', bridge.getLoopbackUrl(), res.label, res.capabilities);
    store.appendBridgeLog({ kind: 'snapshot', text: `导入 ${file.name} (${res.snapshot.jobs.length} 条)` });
    notify(`已导入快照 ${file.name}，共 ${res.snapshot.jobs.length} 条任务。`, 'success');
  } catch (err) {
    notify(`快照文件读取失败：${err.message}`, 'error');
  } finally {
    fileInput.value = '';
  }
});

// Close secondary menu on outside click
document.addEventListener('click', (e) => {
  if (secondaryMenu && secondaryMenu.open && !secondaryMenu.contains(e.target)) {
    secondaryMenu.open = false;
  }
});

// Global keyboard shortcuts for fast cutout review (ignored inside text inputs/selects)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (secondaryMenu && secondaryMenu.open) {
      secondaryMenu.open = false;
      return;
    }
    if (store.getState().mobileConfigOpen) {
      store.setConfigDrawerOpen(false);
      return;
    }
  }
  const tag = e.target?.tagName?.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) {
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;

  if (e.key === 'ArrowDown' || e.key === 'j' || e.key === ']') {
    e.preventDefault();
    store.selectRelativeJob(1);
    return;
  }
  if (e.key === 'ArrowUp' || e.key === 'k' || e.key === '[') {
    e.preventDefault();
    store.selectRelativeJob(-1);
    return;
  }
  if (e.key === '1' || e.key === '2' || e.key === '3') {
    const job = store.getSelectedJob();
    const idx = Number(e.key) - 1;
    if (job && job.artifacts[idx]) {
      e.preventDefault();
      store.selectArtifactIndex(idx);
    }
    return;
  }
  if (e.key === 'c' || e.key === 'C') {
    e.preventDefault();
    updateInspectorPanel.handleShortcut?.('compare');
    return;
  }
  if (e.key === 'b' || e.key === 'B') {
    e.preventDefault();
    updateInspectorPanel.handleShortcut?.('background');
    return;
  }
  if (e.key === '0') {
    e.preventDefault();
    updateInspectorPanel.handleShortcut?.('fit');
    return;
  }
  if (e.key === 'z' || e.key === 'Z') {
    e.preventDefault();
    updateInspectorPanel.handleShortcut?.('root_zoom');
  }
});

renderAll();
if (initialError) {
  notify(`桌面桥接初始化失败：${initialError.message}`, 'error');
}
