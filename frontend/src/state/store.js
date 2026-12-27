import {
  groupDuplicates,
  isDuplicateJob,
  validateDirectoryPair
} from '../data/contract.js';
import { DEFAULT_CONFIG, DEFAULT_PROFILES } from '../data/syntheticFixtures.js';

const DEFAULT_CAPABILITIES = {
  readOnly: false,
  canSimulate: true,
  canControlWatcher: true,
  canEditConfig: true,
  canRetry: true,
  canReview: true,
  canOpenSource: true,
  canOpenOutput: true
};

function createBlankConfig() {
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

export function createStore(initialSnapshot, initialMeta = {}) {
  const initialMode = initialMeta.mode || 'synthetic';
  const defaultCfg = initialMode === 'synthetic' ? structuredClone(DEFAULT_CONFIG) : createBlankConfig();

  const state = {
    mode: initialMode,
    loopbackUrl: initialMeta.loopbackUrl || 'http://127.0.0.1:4173',
    snapshotLabel: initialMeta.label || '内置合成数据 (Synthetic)',
    watcherRunning:
      initialMeta.watcherRunning !== undefined
        ? initialMeta.watcherRunning
        : initialMode === 'synthetic'
          ? true
          : null,
    watcherState:
      initialMeta.watcherState ||
      (initialMode === 'synthetic' ? 'simulated_running' : 'unknown'),
    capabilities: initialMeta.capabilities
      ? { ...initialMeta.capabilities }
      : { ...DEFAULT_CAPABILITIES },
    config: initialSnapshot?.config ? structuredClone(initialSnapshot.config) : structuredClone(defaultCfg),
    draftConfig: initialSnapshot?.config ? structuredClone(initialSnapshot.config) : structuredClone(defaultCfg),
    profiles: initialSnapshot?.profiles ? structuredClone(initialSnapshot.profiles) : structuredClone(DEFAULT_PROFILES),
    jobs: Array.isArray(initialSnapshot?.jobs) ? structuredClone(initialSnapshot.jobs) : [],
    snapshotMeta: {
      schema_version: initialSnapshot?.schema_version || '1.0',
      generated_at: initialSnapshot?.generated_at || '',
      error: initialSnapshot?.error || null
    },
    selectedJobId: initialSnapshot?.jobs?.[0]?.job_id || null,
    selectedArtifactIndex: 0,
    activeTab: 'all',
    mediaFilter: 'all',
    searchQuery: '',
    mobileConfigOpen: false,
    toast: null,
    bridgeLog: [],
    pendingActions: new Set()
  };

  const listeners = new Set();

  function emit() {
    for (const listener of listeners) {
      listener(state);
    }
  }

  function ensureSelectionStillValid() {
    if (state.jobs.length === 0) {
      state.selectedJobId = null;
      state.selectedArtifactIndex = 0;
      return;
    }
    const exists = state.jobs.some((j) => j.job_id === state.selectedJobId);
    if (!exists) {
      state.selectedJobId = state.jobs[0].job_id;
      state.selectedArtifactIndex = 0;
    }
  }

  return {
    getState() {
      return state;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    applySnapshotPayload({
      snapshot,
      watcherRunning,
      watcherState,
      capabilities,
      label,
      mode
    }) {
      if (mode) state.mode = mode;
      if (label) state.snapshotLabel = label;
      if (watcherRunning !== undefined) state.watcherRunning = watcherRunning;
      if (watcherState) state.watcherState = watcherState;
      if (capabilities) state.capabilities = { ...capabilities };

      if (snapshot.config) {
        state.config = structuredClone(snapshot.config);
        state.draftConfig = structuredClone(snapshot.config);
      }
      if (snapshot.profiles && snapshot.profiles.length > 0) {
        state.profiles = structuredClone(snapshot.profiles);
      }
      state.jobs = Array.isArray(snapshot.jobs) ? structuredClone(snapshot.jobs) : [];
      state.snapshotMeta = {
        schema_version: snapshot.schema_version || '1.0',
        generated_at: snapshot.generated_at || '',
        error: snapshot.error || null
      };
      ensureSelectionStillValid();
      emit();
    },

    resetForModeSwitch({
      mode,
      loopbackUrl,
      label,
      capabilities,
      watcherRunning = null,
      watcherState = 'unknown',
      config,
      profiles
    }) {
      const nextCfg = config ? structuredClone(config) : createBlankConfig();
      state.mode = mode;
      if (loopbackUrl !== undefined) state.loopbackUrl = loopbackUrl;
      if (label) state.snapshotLabel = label;
      state.watcherRunning = watcherRunning;
      state.watcherState = watcherState;
      if (capabilities) state.capabilities = { ...capabilities };
      state.config = structuredClone(nextCfg);
      state.draftConfig = structuredClone(nextCfg);
      if (profiles && profiles.length > 0) {
        state.profiles = structuredClone(profiles);
      }
      state.jobs = [];
      state.selectedJobId = null;
      state.selectedArtifactIndex = 0;
      state.snapshotMeta = {
        schema_version: '1.0',
        generated_at: '',
        error: null
      };
      state.pendingActions = new Set();
      emit();
    },

    setActionPending(actionKey, active) {
      const next = new Set(state.pendingActions);
      if (active) {
        next.add(actionKey);
      } else {
        next.delete(actionKey);
      }
      state.pendingActions = next;
      emit();
    },

    isActionPending(actionKey) {
      return state.pendingActions.has(actionKey);
    },

    setDraftConfig(patch) {
      state.draftConfig = {
        ...state.draftConfig,
        ...patch,
        toggles: patch.toggles
          ? { ...state.draftConfig.toggles, ...patch.toggles }
          : state.draftConfig.toggles
      };
      emit();
    },

    commitSavedConfig(savedConfig) {
      state.config = structuredClone(savedConfig);
      state.draftConfig = structuredClone(savedConfig);
      emit();
    },

    setWatcherStatus(running, watcherState = null) {
      state.watcherRunning = running;
      if (watcherState) {
        state.watcherState = watcherState;
      } else if (running === true) {
        state.watcherState = state.mode === 'synthetic' ? 'simulated_running' : 'running';
      } else if (running === false) {
        state.watcherState = state.mode === 'synthetic' ? 'simulated_paused' : 'stopped';
      } else {
        state.watcherState = 'unknown';
      }
      emit();
    },

    setWatcherRunning(running) {
      this.setWatcherStatus(running);
    },

    setModeInfo(mode, loopbackUrl, label, capabilities) {
      state.mode = mode;
      if (loopbackUrl !== undefined) state.loopbackUrl = loopbackUrl;
      if (label) state.snapshotLabel = label;
      if (capabilities) state.capabilities = { ...capabilities };
      emit();
    },

    selectJob(jobId) {
      if (state.selectedJobId !== jobId) {
        state.selectedJobId = jobId;
        state.selectedArtifactIndex = 0;
        emit();
      }
    },

    selectArtifactIndex(index) {
      state.selectedArtifactIndex = index;
      emit();
    },

    setActiveTab(tab) {
      state.activeTab = tab;
      emit();
    },

    setMediaFilter(filter) {
      state.mediaFilter = filter;
      emit();
    },

    setSearchQuery(query) {
      state.searchQuery = query;
      emit();
    },

    setMobileConfigOpen(open) {
      state.mobileConfigOpen = Boolean(open);
      emit();
    },

    setConfigDrawerOpen(open) {
      state.mobileConfigOpen = Boolean(open);
      emit();
    },

    selectRelativeJob(delta) {
      const list = this.getFilteredJobs();
      if (list.length === 0) return null;
      const curIdx = list.findIndex((j) => j.job_id === state.selectedJobId);
      let nextIdx;
      if (curIdx === -1) {
        nextIdx = delta >= 0 ? 0 : list.length - 1;
      } else {
        nextIdx = Math.max(0, Math.min(list.length - 1, curIdx + delta));
      }
      const nextJob = list[nextIdx];
      if (nextJob && nextJob.job_id !== state.selectedJobId) {
        state.selectedJobId = nextJob.job_id;
        state.selectedArtifactIndex = 0;
        emit();
      }
      return nextJob || null;
    },

    getNavigationInfo() {
      const list = this.getFilteredJobs();
      const total = list.length;
      if (total === 0) {
        return { index: -1, position: 0, total: 0, hasPrev: false, hasNext: false };
      }
      const idx = list.findIndex((j) => j.job_id === state.selectedJobId);
      return {
        index: idx,
        position: idx >= 0 ? idx + 1 : 0,
        total,
        hasPrev: idx > 0,
        hasNext: idx >= 0 ? idx < total - 1 : total > 0
      };
    },

    getBatchSummary() {
      const counts = this.getCounts();
      const total = counts.all;
      const finished = counts.completed + counts.duplicate;
      const progressPct = total > 0 ? Math.round((finished / total) * 100) : 0;
      return {
        total,
        finished,
        active: counts.active,
        needsReview: counts.needs_review,
        failed: counts.failed,
        progressPct
      };
    },

    showToast(text, tone = 'info') {
      state.toast = { text, tone, id: Date.now() };
      emit();
    },

    clearToast() {
      state.toast = null;
      emit();
    },

    appendBridgeLog(entry) {
      state.bridgeLog = [
        {
          time: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
          ...entry
        },
        ...state.bridgeLog.slice(0, 5)
      ];
      emit();
    },

    getCounts() {
      const counts = {
        all: state.jobs.length,
        active: 0,
        needs_review: 0,
        failed: 0,
        duplicate: 0,
        completed: 0
      };
      for (const job of state.jobs) {
        if (job.status === 'waiting_for_copy' || job.status === 'queued' || job.status === 'running') {
          counts.active += 1;
        }
        if (job.status === 'needs_review') {
          counts.needs_review += 1;
        }
        if (job.status === 'failed') {
          counts.failed += 1;
        }
        if (isDuplicateJob(job)) {
          counts.duplicate += 1;
        }
        if (job.status === 'completed' && !job.duplicate_of) {
          counts.completed += 1;
        }
      }
      counts.duplicate_groups = groupDuplicates(state.jobs).length;
      return counts;
    },

    getFilteredJobs() {
      const q = state.searchQuery.trim().toLowerCase();
      return state.jobs.filter((job) => {
        if (state.mediaFilter !== 'all' && job.media_type !== state.mediaFilter) {
          return false;
        }
        if (state.activeTab === 'active') {
          if (!['waiting_for_copy', 'queued', 'running'].includes(job.status)) return false;
        } else if (state.activeTab === 'needs_review') {
          if (job.status !== 'needs_review') return false;
        } else if (state.activeTab === 'failed') {
          if (job.status !== 'failed') return false;
        } else if (state.activeTab === 'duplicate') {
          if (!isDuplicateJob(job)) return false;
        } else if (state.activeTab === 'completed') {
          if (job.status !== 'completed' || job.duplicate_of) return false;
        }
        if (q) {
          const hay = [
            job.job_id,
            job.input_ref,
            job.source_ref,
            job.sha256 || '',
            job.rule_version,
            job.error?.error_code || ''
          ]
            .join(' ')
            .toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });
    },

    getSelectedJob() {
      return state.jobs.find((j) => j.job_id === state.selectedJobId) || null;
    },

    getDuplicateGroups() {
      return groupDuplicates(state.jobs);
    },

    getDirectoryValidation() {
      return validateDirectoryPair(
        state.draftConfig.input_root,
        state.draftConfig.output_root
      );
    }
  };
}
