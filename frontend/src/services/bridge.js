import {
  isDuplicateJob,
  normalizeJob,
  normalizeSnapshot,
  validateDirectoryPair
} from '../data/contract.js';
import {
  createSyntheticPreviewSvg,
  createSyntheticScenario,
  createSyntheticSnapshot,
  DEFAULT_CONFIG,
  DEFAULT_PROFILES,
  SYNTHETIC_SCENARIOS
} from '../data/syntheticFixtures.js';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Enforce strict loopback-only HTTP URL policy (zero external network fallback).
 */
export function isLoopbackUrl(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr.trim()) return false;
  try {
    const parsed = new URL(urlStr.trim());
    if (parsed.protocol !== 'http:') return false;
    return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function detectDesktopBridge() {
  const win = typeof window !== 'undefined' ? window : null;
  if (!win) return null;
  if (win.workstationBridge && typeof win.workstationBridge === 'object') {
    return { kind: 'workstationBridge', api: win.workstationBridge };
  }
  if (win.pywebview?.api && typeof win.pywebview.api === 'object') {
    return { kind: 'pywebview', api: win.pywebview.api };
  }
  return null;
}

function createEmptyConfig() {
  return {
    input_root: '',
    output_root: '',
    profile_id: 'basic',
    profile_version: '1',
    toggles: {
      image_preview: true,
      dedup_sha256: true,
      blur_check: true,
      video_digest: true,
      sam3_mask: false,
      screen_markers: false,
      audio_extract: false
    }
  };
}

function createEmptySnapshot() {
  return {
    schema_version: '1.0',
    generated_at: '',
    config: createEmptyConfig(),
    profiles: structuredClone(DEFAULT_PROFILES),
    error: null,
    jobs: []
  };
}

function computeCapabilities(currentMode, api) {
  if (currentMode === 'synthetic') {
    return {
      readOnly: false,
      canSimulate: true,
      canControlWatcher: true,
      canEditConfig: true,
      canRetry: true,
      canReview: true,
      canOpenSource: true,
      canOpenOutput: true
    };
  }
  if (currentMode === 'snapshot' || currentMode === 'http') {
    return {
      readOnly: true,
      canSimulate: false,
      canControlWatcher: false,
      canEditConfig: false,
      canRetry: false,
      canReview: false,
      canOpenSource: true,
      canOpenOutput: true
    };
  }
  const canControlWatcher = typeof api?.toggleWatcher === 'function';
  const canEditConfig = typeof api?.updateConfig === 'function';
  const canRetry = typeof api?.retryJob === 'function';
  const canReview = typeof api?.resolveReview === 'function';
  const canOpenSource = typeof (api?.openSource || api?.resolve) === 'function';
  const canOpenOutput = typeof (api?.openOutput || api?.resolve) === 'function';
  return {
    readOnly: !canControlWatcher && !canEditConfig && !canRetry && !canReview,
    canSimulate: false,
    canChooseDirectory: typeof api?.chooseDirectory === 'function',
    canPreview: typeof api?.getPreview === 'function',
    canControlWatcher,
    canEditConfig,
    canRetry,
    canReview,
    canOpenSource,
    canOpenOutput
  };
}

export function createWorkstationBridge(initialOptions = {}) {
  let mode = initialOptions.mode || (detectDesktopBridge() ? 'desktop' : 'synthetic');
  let loopbackUrl = initialOptions.loopbackUrl || 'http://127.0.0.1:4173';

  let session = 0;
  let activeApi = null;
  let declared = new Set();

  function revoke() {
    session++;
    activeApi = null;
    declared.clear();
  }

  function permittedApi() {
    const api = detectDesktopBridge()?.api;
    if (!api || api !== activeApi) return null;
    return Object.fromEntries([...declared].filter(k => typeof api[k] === 'function')
      .map(k => [k, api[k].bind(api)]));
  }

  function authorizedBridge() {
    const api = permittedApi();
    return api ? {api} : null;
  }

  let memoryState =
    mode === 'synthetic' ? normalizeSnapshot(createSyntheticSnapshot()) : createEmptySnapshot();
  if (mode === 'synthetic' && !memoryState.config) {
    memoryState.config = structuredClone(DEFAULT_CONFIG);
  }
  if (!memoryState.profiles) {
    memoryState.profiles = structuredClone(DEFAULT_PROFILES);
  }

  let watcherRunning = mode === 'synthetic' ? true : null;
  let watcherState = mode === 'synthetic' ? 'simulated_running' : 'unknown';
  let snapshotLabel =
    mode === 'synthetic'
      ? '内置合成数据 (Synthetic)'
      : mode === 'http'
        ? `本机回环接口 (${loopbackUrl})`
        : mode === 'desktop'
          ? '桌面进程内桥接'
          : '只读快照';

  async function requestLoopback(pathSuffix, options = {}) {
    if (!isLoopbackUrl(loopbackUrl)) {
      throw new Error('仅允许连接本机回环地址 (127.0.0.1 / localhost)，已拦截外部地址。');
    }
    const base = loopbackUrl.replace(/\/+$/, '');
    const target = `${base}${pathSuffix}`;
    const res = await fetch(target, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
      throw new Error(msg);
    }
    return data;
  }

  function nowIso() {
    return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  }

  function syncWatcherFromPayload(raw) {
    if (!raw || typeof raw !== 'object') return;
    if (raw.watcher && typeof raw.watcher === 'object') {
      const w = raw.watcher;
      if (w.exited === true || w.state === 'exited') {
        watcherRunning = false;
        watcherState = 'exited';
        return;
      }
      if (typeof w.running === 'boolean') {
        watcherRunning = w.running;
        watcherState = w.state ? String(w.state) : w.running ? 'running' : 'stopped';
        return;
      }
      if (w.state === 'running' || w.state === 'stopped' || w.state === 'unknown') {
        watcherState = w.state;
        watcherRunning = w.state === 'running' ? true : w.state === 'stopped' ? false : null;
        return;
      }
    }
    if (typeof raw.watcherRunning === 'boolean') {
      watcherRunning = raw.watcherRunning;
      watcherState = raw.watcherRunning ? 'running' : 'stopped';
    } else if (typeof raw.watcher_running === 'boolean') {
      watcherRunning = raw.watcher_running;
      watcherState = raw.watcher_running ? 'running' : 'stopped';
    }
  }

  return {
    getMode() {
      return mode;
    },

    getLoopbackUrl() {
      return loopbackUrl;
    },

    getSnapshotLabel() {
      return snapshotLabel;
    },

    getCapabilities() {
      return computeCapabilities(mode, permittedApi());
    },

    getWatcherInfo() {
      return { watcherRunning, watcherState };
    },

    setMode(nextMode, nextLoopbackUrl) {
      if (nextLoopbackUrl !== undefined) {
        if (nextLoopbackUrl && !isLoopbackUrl(nextLoopbackUrl)) {
          throw new Error('回环接口地址只允许 http://127.0.0.1 或 http://localhost。');
        }
        loopbackUrl = nextLoopbackUrl || 'http://127.0.0.1:4173';
      }
      if (nextMode === 'desktop' && !detectDesktopBridge()) {
        throw new Error('当前浏览器环境未挂载桌面进程内桥接对象 (window.workstationBridge / pywebview)。');
      }

      revoke();
      mode = nextMode;
      if (mode === 'synthetic') {
        memoryState = normalizeSnapshot(createSyntheticSnapshot());
        if (!memoryState.config) memoryState.config = structuredClone(DEFAULT_CONFIG);
        if (!memoryState.profiles) memoryState.profiles = structuredClone(DEFAULT_PROFILES);
        watcherRunning = true;
        watcherState = 'simulated_running';
        snapshotLabel = '内置合成数据 (Synthetic)';
      } else {
        memoryState = createEmptySnapshot();
        watcherRunning = null;
        watcherState = 'unknown';
        if (mode === 'http') {
          snapshotLabel = `本机回环接口 (${loopbackUrl})`;
        } else if (mode === 'desktop') {
          snapshotLabel = '桌面进程内桥接';
        } else {
          snapshotLabel = '本地只读 JSON 快照';
        }
      }

      return {
        mode,
        loopbackUrl,
        label: snapshotLabel,
        watcherRunning,
        watcherState,
        capabilities: computeCapabilities(mode, permittedApi()),
        snapshot: structuredClone(memoryState)
      };
    },

    resetSynthetic() {
      revoke();
      mode = 'synthetic';
      memoryState = normalizeSnapshot(createSyntheticSnapshot());
      if (!memoryState.config) memoryState.config = structuredClone(DEFAULT_CONFIG);
      if (!memoryState.profiles) memoryState.profiles = structuredClone(DEFAULT_PROFILES);
      watcherRunning = true;
      watcherState = 'simulated_running';
      snapshotLabel = '内置合成数据 (Synthetic)';
      return {
        snapshot: structuredClone(memoryState),
        watcherRunning,
        watcherState,
        capabilities: computeCapabilities('synthetic'),
        label: snapshotLabel
      };
    },

    loadSyntheticScenario(scenarioKey = 'default') {
      revoke();
      const meta = SYNTHETIC_SCENARIOS.find((s) => s.key === scenarioKey);
      const labelSuffix = meta ? meta.label : scenarioKey;
      if (scenarioKey === 'bridge_disconnected') {
        mode = 'desktop';
        memoryState = normalizeSnapshot(createSyntheticScenario('default'));
        watcherRunning = null;
        watcherState = 'unknown';
        snapshotLabel = '桌面桥接已断开 (模拟)';
        return {
          snapshot: structuredClone(memoryState),
          watcherRunning,
          watcherState,
          capabilities: {
            readOnly: true,
            canSimulate: false,
            canChooseDirectory: false,
            canPreview: false,
            canControlWatcher: false,
            canEditConfig: false,
            canRetry: false,
            canReview: false,
            canOpenSource: false,
            canOpenOutput: false
          },
          label: snapshotLabel,
          disconnected: true
        };
      }
      mode = 'synthetic';
      memoryState = normalizeSnapshot(createSyntheticScenario(scenarioKey));
      if (!memoryState.config) memoryState.config = structuredClone(DEFAULT_CONFIG);
      if (!memoryState.profiles) memoryState.profiles = structuredClone(DEFAULT_PROFILES);
      watcherRunning = true;
      watcherState = 'simulated_running';
      snapshotLabel =
        scenarioKey === 'default'
          ? '内置合成数据 (Synthetic)'
          : `模拟场景 · ${labelSuffix}`;
      return {
        snapshot: structuredClone(memoryState),
        watcherRunning,
        watcherState,
        capabilities: computeCapabilities('synthetic'),
        label: snapshotLabel,
        disconnected: false
      };
    },

    loadSnapshotObject(rawPayload, fileName = 'jobs.json') {
      const parsed = normalizeSnapshot(rawPayload);
      if (parsed.error && parsed.jobs.length === 0) {
        throw new Error(parsed.error.message || '快照解析失败');
      }
      revoke();
      mode = 'snapshot';
      watcherRunning = null;
      watcherState = 'unknown';
      memoryState = {
        ...parsed,
        config: parsed.config || createEmptyConfig(),
        profiles: parsed.profiles || structuredClone(DEFAULT_PROFILES)
      };
      snapshotLabel = `本地只读快照 (${fileName})`;
      return {
        snapshot: structuredClone(memoryState),
        watcherRunning,
        watcherState,
        capabilities: computeCapabilities('snapshot'),
        label: snapshotLabel
      };
    },

    async getSnapshot() {
      if (mode === 'desktop') {
        revoke();
        const request = session;
        watcherRunning = null;
        watcherState = 'unknown';
        const bridge = detectDesktopBridge();
        const fn = bridge?.api.getSnapshot || bridge?.api.status;
        if (typeof fn !== 'function') throw new Error('桌面桥接未实现 getSnapshot 方法。');
        const raw = await fn.call(bridge.api);
        if (request !== session || bridge.api !== detectDesktopBridge()?.api)
          throw new Error('连接已切换，忽略旧快照。');
        const normalized = normalizeSnapshot(raw);
        if (normalized.error) throw new Error(normalized.error.message);
        if (!Array.isArray(raw?.jobs)) throw new Error('桌面快照缺少任务数组。');
        activeApi = bridge.api;
        const known = ['toggleWatcher', 'updateConfig', 'retryJob', 'resolveReview',
          'openSource', 'openOutput', 'getPreview', 'chooseDirectory'];
        if (Array.isArray(raw.capabilities) && raw.capabilities.every(k => typeof k === 'string'))
          declared = new Set(raw.capabilities.filter(k => known.includes(k)));
        syncWatcherFromPayload(raw);
        memoryState = {
          ...normalized,
          config: normalized.config || createEmptyConfig(),
          profiles: normalized.profiles || structuredClone(DEFAULT_PROFILES)
        };
        return {
          snapshot: structuredClone(memoryState),
          watcherRunning,
          watcherState,
          capabilities: computeCapabilities('desktop', permittedApi()),
          label: snapshotLabel
        };
      }

      if (mode === 'http') {
        const request = session;
        const raw = await requestLoopback('/api/snapshot');
        if (request !== session) throw new Error('连接已切换，忽略旧快照。');
        const normalized = normalizeSnapshot(raw);
        watcherRunning = null;
        watcherState = 'unknown';
        memoryState = {
          ...normalized,
          config: normalized.config || createEmptyConfig(),
          profiles: normalized.profiles || structuredClone(DEFAULT_PROFILES)
        };
        return {
          snapshot: structuredClone(memoryState),
          watcherRunning,
          watcherState,
          capabilities: computeCapabilities('http'),
          label: snapshotLabel
        };
      }

      return {
        snapshot: structuredClone(memoryState),
        watcherRunning,
        watcherState,
        capabilities: computeCapabilities(mode, permittedApi()),
        label: snapshotLabel
      };
    },

    async chooseDirectory(field) {
      const api = authorizedBridge()?.api;
      if (!api?.chooseDirectory) throw new Error('目录选择不可用');
      const res = await api.chooseDirectory(field);
      if (res?.error) throw new Error(res.error.message);
      return res;
    },

    async getPreview(job, kind) {
      const api = authorizedBridge()?.api;
      if (!api?.getPreview || job.artifact_state === 'unavailable' ||
          !job.artifacts.some(a => a.type === kind)) throw new Error('预览不可用');
      const res = await api.getPreview({job_id:job.job_id, kind});
      if (res?.error) throw new Error(res.error.message);
      if (!['image/jpeg','image/png','video/mp4'].includes(res?.mime)) throw new Error('未知预览类型');
      const bytes = Uint8Array.from(atob(res.base64), c => c.charCodeAt(0));
      return new Blob([bytes], {type:res.mime});
    },

    async updateConfig(nextConfig) {
      if (mode === 'snapshot' || mode === 'http') {
        throw new Error('当前为只读模式，禁止修改目录与模板配置。');
      }

      const check = validateDirectoryPair(nextConfig.input_root, nextConfig.output_root);
      if (!check.valid) {
        throw new Error(check.errors.join(' '));
      }

      if (mode === 'desktop') {
        const bridge = authorizedBridge();
        if (!bridge || typeof bridge.api.updateConfig !== 'function') {
          throw new Error('桌面桥接未实现 updateConfig 方法，无法写入目录与规则配置。');
        }
        const res = await bridge.api.updateConfig(nextConfig);
        if (res && typeof res === 'object' && (res.ok === false || res.rejected === true || res.error)) {
          throw new Error(res.error?.message || res.message || '桌面桥接拒绝了目录与规则配置。');
        }
        if (!res?.config) throw new Error('未收到配置确认');
        nextConfig = res.config;
      }

      memoryState.config = structuredClone(nextConfig);
      return {
        config: structuredClone(memoryState.config),
        warnings: check.warnings
      };
    },

    async toggleWatcher(nextRunning) {
      if (mode === 'snapshot' || mode === 'http') {
        throw new Error('当前为只读模式，禁止启动或暂停监听；请使用本地 CLI 控制处理进程。');
      }

      if (mode === 'desktop') {
        const bridge = authorizedBridge();
        if (!bridge || typeof bridge.api.toggleWatcher !== 'function') {
          watcherRunning = null;
          watcherState = 'unknown';
          throw new Error('桌面桥接未实现 toggleWatcher 方法，无法控制监听进程。');
        }

        let res;
        try {
          res = await bridge.api.toggleWatcher(nextRunning, memoryState.config);
        } catch (err) {
          watcherRunning = null;
          watcherState = 'unknown';
          throw err;
        }

        if (res === null || res === undefined || (typeof res !== 'object' && typeof res !== 'boolean')) {
          watcherRunning = null;
          watcherState = 'unknown';
          throw new Error('桌面桥接未返回有效的监听状态确认。');
        }

        if (typeof res === 'object' && (res.exited === true || res.state === 'exited')) {
          watcherRunning = false;
          watcherState = 'exited';
          throw new Error(res.error?.message || res.message || '本地监听进程已退出，操作未成功。');
        }

        if (typeof res === 'object' && (res.ok === false || res.rejected === true || res.error)) {
          const reported =
            typeof res.watcherRunning === 'boolean'
              ? res.watcherRunning
              : typeof res.running === 'boolean'
                ? res.running
                : false;
          watcherRunning = reported;
          watcherState = reported ? 'running' : 'stopped';
          throw new Error(res.error?.message || res.message || '桌面桥接拒绝了监听操作。');
        }

        const confirmed =
          typeof res === 'boolean'
            ? res
            : typeof res.watcherRunning === 'boolean'
              ? res.watcherRunning
              : typeof res.running === 'boolean'
                ? res.running
                : res.state === 'running'
                  ? true
                  : res.state === 'stopped'
                    ? false
                    : null;

        if (confirmed === null || confirmed !== Boolean(nextRunning)) {
          watcherRunning = confirmed;
          watcherState = confirmed === true ? 'running' : confirmed === false ? 'stopped' : 'unknown';
          throw new Error((typeof res === 'object' && res.message) || '桌面桥接未确认目标监听状态，禁止显示成功。');
        }

        watcherRunning = confirmed;
        watcherState = confirmed ? 'running' : 'stopped';
        return {
          watcherRunning,
          watcherState,
          message:
            (typeof res === 'object' && res.message) ||
            (confirmed ? '桌面桥接已确认启动监听。' : '桌面桥接已确认暂停监听。')
        };
      }

      watcherRunning = Boolean(nextRunning);
      watcherState = watcherRunning ? 'simulated_running' : 'simulated_paused';
      return {
        watcherRunning,
        watcherState,
        message: watcherRunning
          ? `已启动内置合成模拟监听 (${memoryState.config?.input_root || ''})`
          : '已暂停内置合成模拟监听。'
      };
    },

    advanceSimulation() {
      if (mode !== 'synthetic') {
        return {
          changed: 0,
          supported: false,
          snapshot: structuredClone(memoryState),
          message: '仅内置合成样例支持模拟推进，当前模式已禁止模拟写入。'
        };
      }
      let changed = 0;
      const stamp = nowIso();
      const synthImg = createSyntheticPreviewSvg('sharp_grid', 'SIMULATED COMPLETE / 1920x1080');
      const synthFrame = createSyntheticPreviewSvg('frame_03', 'SIMULATED VIDEO COMPLETE');

      memoryState.jobs = memoryState.jobs.map((job) => {
        if (job.status === 'waiting_for_copy') {
          changed += 1;
          return normalizeJob({
            ...job,
            status: 'queued',
            sha256: job.sha256 || 'f9e8d7c6b5a432109876543210abcdef1234567890abcdef1234567890abcdef',
            steps: ['stable_check', 'sha256'],
            updated_at: stamp
          });
        }
        if (job.status === 'queued') {
          changed += 1;
          return normalizeJob({
            ...job,
            status: 'running',
            steps: ['stable_check', 'sha256', 'metadata'],
            updated_at: stamp
          });
        }
        if (job.status === 'running') {
          changed += 1;
          const nextArtifacts =
            job.artifacts.length > 0
              ? [
                  ...job.artifacts,
                  {
                    type: job.media_type === 'video' ? 'video_preview' : 'image_preview',
                    path: `previews/${job.job_id}/preview_done.${job.media_type === 'video' ? 'mp4' : 'png'}`,
                    label: job.media_type === 'video' ? '低体积预览片段' : '图片缩略预览',
                    size_bytes: job.media_type === 'video' ? 812000 : 176400,
                    preview_url: job.media_type === 'video' ? synthFrame : synthImg
                  }
                ]
              : [
                  {
                    type: job.media_type === 'video' ? 'video_preview' : 'image_preview',
                    path: `previews/${job.job_id}/preview_done.${job.media_type === 'video' ? 'mp4' : 'png'}`,
                    label: job.media_type === 'video' ? '低体积预览片段' : '图片缩略预览',
                    size_bytes: job.media_type === 'video' ? 812000 : 176400,
                    preview_url: job.media_type === 'video' ? synthFrame : synthImg
                  }
                ];
          return normalizeJob({
            ...job,
            status: 'completed',
            steps:
              job.media_type === 'video'
                ? ['stable_check', 'sha256', 'metadata', 'extract_frames', 'video_preview']
                : ['stable_check', 'sha256', 'metadata', 'image_preview', 'blur_check'],
            artifacts: nextArtifacts,
            updated_at: stamp
          });
        }
        return job;
      });

      memoryState.generated_at = stamp;
      return { changed, supported: true, snapshot: structuredClone(memoryState) };
    },

    async retryJob(jobId) {
      if (mode === 'snapshot' || mode === 'http') {
        throw new Error('当前为只读模式，禁止前端直接修改或重排任务队列。');
      }

      const target = memoryState.jobs.find((j) => j.job_id === jobId);
      if (!target) throw new Error(`未找到任务 ${jobId}`);
      if (target.error && !target.error.retryable) {
        throw new Error(`错误码 ${target.error.error_code} 标记为不可重试，请更换文件或升级模板版本。`);
      }

      if (mode === 'desktop') {
        const bridge = authorizedBridge();
        if (!bridge || typeof bridge.api.retryJob !== 'function') {
          throw new Error('桌面桥接未实现 retryJob 方法，禁止伪造重排成功。');
        }
        const res = await bridge.api.retryJob(jobId);
        if (res && typeof res === 'object' && (res.ok === false || res.rejected === true || res.error)) {
          throw new Error(res.error?.message || res.message || '桌面桥接拒绝了任务重试。');
        }
        if (res && typeof res === 'object' && (res.snapshot || Array.isArray(res.jobs))) {
          const normalized = normalizeSnapshot(res.snapshot || res);
          memoryState = {
            ...normalized,
            config: normalized.config || memoryState.config,
            profiles: normalized.profiles || memoryState.profiles
          };
          return { snapshot: structuredClone(memoryState) };
        }
        return this.getSnapshot();
      }

      const stamp = nowIso();
      memoryState.jobs = memoryState.jobs.map((j) =>
        j.job_id === jobId
          ? normalizeJob({
              ...j,
              status: 'queued',
              error: null,
              updated_at: stamp
            })
          : j
      );
      return { snapshot: structuredClone(memoryState) };
    },

    async resolveReview(jobId, decision) {
      if (mode === 'snapshot' || mode === 'http') {
        throw new Error('当前为只读模式，禁止前端持久化复核处置。');
      }

      const target = memoryState.jobs.find((j) => j.job_id === jobId);
      if (!target) throw new Error(`未找到任务 ${jobId}`);

      if (mode === 'desktop') {
        const bridge = authorizedBridge();
        if (!bridge || typeof bridge.api.resolveReview !== 'function') {
          throw new Error('桌面桥接未实现 resolveReview 方法，禁止伪造复核提交。');
        }
        const res = await bridge.api.resolveReview(jobId, decision);
        if (res && typeof res === 'object' && (res.ok === false || res.rejected === true || res.error)) {
          throw new Error(res.error?.message || res.message || '桌面桥接拒绝了复核操作。');
        }
        if (res && typeof res === 'object' && (res.snapshot || Array.isArray(res.jobs))) {
          const normalized = normalizeSnapshot(res.snapshot || res);
          memoryState = {
            ...normalized,
            config: normalized.config || memoryState.config,
            profiles: normalized.profiles || memoryState.profiles
          };
          return { snapshot: structuredClone(memoryState) };
        }
        return this.getSnapshot();
      }

      const stamp = nowIso();
      memoryState.jobs = memoryState.jobs.map((j) => {
        if (j.job_id !== jobId) return j;
        if (decision === 'requeue') {
          return normalizeJob({
            ...j,
            status: 'queued',
            review_reasons: [],
            review_resolution: null,
            updated_at: stamp
          });
        }
        return normalizeJob({
          ...j,
          status: 'completed',
          review_resolution: decision === 'needs_retake' ? '标记需重拍' : '人工确认保留',
          updated_at: stamp
        });
      });

      return { snapshot: structuredClone(memoryState) };
    },

    async openSource(job) {
      if (!job) throw new Error('未选择任务。');
      const ref = job.source_ref || job.input_ref;
      if (!ref) throw new Error('该任务缺少有效的 source_ref 登记。');

      if (mode === 'desktop') {
        const bridge = authorizedBridge();
        const resolver = bridge?.api?.openSource || bridge?.api?.resolve;
        if (typeof resolver !== 'function') {
          throw new Error('桌面桥接未实现路径解析方法 (resolve / openSource)。');
        }
        const res = await resolver.call(bridge.api, {
          job_id: job.job_id,
          kind: 'source'
        });
        if (!res || res.ok === false || res.error || res.opened !== true) {
          throw new Error(res?.error?.message || res?.message || '原件路径解析不可用 (unavailable)。');
        }
        return {
          kind: 'source',
          job_id: job.job_id,
          ref,
          resolved_path: res.path || null,
          message: '已打开原件。'
        };
      }

      const outArg = memoryState.config?.output_root || '<输出目录>';
      const cliHint = `python -m backend resolve --output "${outArg}" --job ${job.job_id} --kind source`;
      return {
        kind: 'source',
        job_id: job.job_id,
        ref,
        resolved_path: null,
        cli_hint: cliHint,
        message: `只读溯源登记 [${job.job_id}] 原件 ${ref}${isDuplicateJob(job) ? `（重复任务指向 ${job.duplicate_of}）` : ''}；请用命令解析：${cliHint}`
      };
    },

    async openOutput(job, artifact) {
      if (!job) throw new Error('未选择任务。');
      if (job.artifact_state === 'unavailable') throw new Error('历史预览已失效。');
      const targetArtifact = artifact || job.artifacts[0];
      if (!targetArtifact) {
        throw new Error('当前任务尚未登记任何输出产物，前端禁止自行拼接路径。');
      }
      const isRegistered = job.artifacts.some((a) => a.path === targetArtifact.path && a.type === targetArtifact.type);
      if (!isRegistered) {
        throw new Error('拒绝打开未在任务 artifacts 中登记的输出路径。');
      }

      if (mode === 'desktop') {
        const bridge = authorizedBridge();
        const resolver = bridge?.api?.openOutput || bridge?.api?.resolve;
        if (typeof resolver !== 'function') {
          throw new Error('桌面桥接未实现路径解析方法 (resolve / openOutput)。');
        }
        const res = await resolver.call(bridge.api, {
          job_id: job.job_id,
          kind: targetArtifact.type
        });
        if (!res || res.ok === false || res.error || res.opened !== true) {
          throw new Error(res?.error?.message || res?.message || '输出产物路径解析不可用 (unavailable)。');
        }
        return {
          kind: targetArtifact.type,
          job_id: job.job_id,
          ref: targetArtifact.path,
          resolved_path: res.path || null,
          message: '已打开登记产物。'
        };
      }

      const outArg = memoryState.config?.output_root || '<输出目录>';
      const cliHint = `python -m backend resolve --output "${outArg}" --job ${job.job_id} --kind ${targetArtifact.type}`;
      return {
        kind: targetArtifact.type,
        job_id: job.job_id,
        ref: targetArtifact.path,
        resolved_path: null,
        cli_hint: cliHint,
        message: `已核验登记产物 [${targetArtifact.type}] ${targetArtifact.path}；请用命令解析：${cliHint}`
      };
    }
  };
}
