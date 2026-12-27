export const JOB_STATUSES = [
  'waiting_for_copy',
  'queued',
  'running',
  'completed',
  'needs_review',
  'failed',
  'duplicate'
];

export const STATUS_META = {
  waiting_for_copy: {
    label: '等待写入完成',
    shortLabel: '等待写入',
    description: '文件仍在复制或写入，稳定前不计算哈希也不入队。',
    tone: 'neutral'
  },
  queued: {
    label: '已排队',
    shortLabel: '排队中',
    description: '文件写入稳定并已登记，等待工作线程消费。',
    tone: 'info'
  },
  running: {
    label: '处理中',
    shortLabel: '处理中',
    description: '正在执行哈希校验、元数据读取或预览生成。',
    tone: 'accent'
  },
  completed: {
    label: '已完成',
    shortLabel: '已完成',
    description: '基础处理与产物登记全部完成，原件保持只读不变。',
    tone: 'success'
  },
  needs_review: {
    label: '待复核',
    shortLabel: '待复核',
    description: '检测到疑似模糊等异常提示，等待人工复核确认。',
    tone: 'warning'
  },
  failed: {
    label: '处理失败',
    shortLabel: '失败',
    description: '处理步骤异常退出，保留错误码与重试标记。',
    tone: 'danger'
  },
  duplicate: {
    label: '完全重复',
    shortLabel: '重复归组',
    description: '内容哈希与规则版本命中既有任务，已保留来源引用并跳过重复输出。',
    tone: 'duplicate'
  }
};

const REVIEW_RESOLUTION_LABELS = {
  keep: '确认保留',
  needs_retake: '需重拍'
};

export function formatReviewResolution(value) {
  if (!value) return '';
  return REVIEW_RESOLUTION_LABELS[value] || String(value);
}

const REVIEW_REASON_LABELS = {
  sam3_empty: 'SAM 3 未检出候选，当前显示轻量结果',
  sam3_disagreement: '两种分割方式不一致，需仔细核对',
  check_whole_plant: '请核对根须、叶尖与附着种子是否完整',
  complex_background: '背景复杂，注意泥土、托盘和其他植株残留',
  no_green_anchor: '未发现明确绿叶，请对照原图核查主体',
  uncertain_coverage: '前景面积异常，请仔细检查掩膜',
  possible_blur: '疑似模糊，建议人工复核清晰度',
  low_contrast: '画面反差偏低，建议核对曝光',
  short_clip: '录屏时长较短，请确认是否完整'
};

const FALLBACK_REASON_CODES = new Set([
  'sam3_empty',
  'sam3_disagreement',
  'complex_background',
  'no_green_anchor',
  'uncertain_coverage'
]);

const BACKGROUND_NAMES = new Map([
  ['blue', '蓝底'], ['pink', '粉底'],
  ['light_gray', '浅灰底'], ['dark_gray', '暗灰底']
]);

const EXPECTED_CUTOUT_KINDS = [
  { type: 'image_preview', label: '原图预览' },
  { type: 'cutout', label: '透明整株' },
  { type: 'mask', label: '黑白掩膜' }
];

/**
 * Extract honest cutout review diagnostics strictly from actual job fields.
 * Never fabricates accuracy scores or treats foreground_pct as quality.
 */
export function extractCutoutDiagnostics(job) {
  if (!job || typeof job !== 'object') {
    return {
      isCutoutJob: false,
      background: null,
      engine: null,
      foregroundPct: null,
      fallbackReasons: [],
      reviewNotes: [],
      missingArtifacts: [],
      hasGroundTruth: false,
      accuracyText: '无真值，不显示准确率'
    };
  }

  const artifacts = Array.isArray(job.artifacts) ? job.artifacts : [];
  const meta = job.metadata && typeof job.metadata === 'object' ? job.metadata : {};
  const reasons = Array.isArray(job.review_reasons) ? job.review_reasons : [];
  const isCutoutJob =
    job.profile_id === 'cutout' ||
    job.profile_id === 'rice_sam3' ||
    artifacts.some((a) => a.type === 'cutout' || a.type === 'mask');

  const presentTypes = new Set(artifacts.map((a) => a.type));
  const missingArtifacts = isCutoutJob
    ? EXPECTED_CUTOUT_KINDS.filter((item) => !presentTypes.has(item.type))
    : [];

  const fallbackReasons = [];
  const reviewNotes = [];
  if (typeof meta.fallback_reason === 'string' && meta.fallback_reason.trim()) {
    fallbackReasons.push({
      code: 'fallback_reason',
      message: meta.fallback_reason.trim()
    });
  }
  for (const r of reasons) {
    const code = typeof r === 'string' ? r : String(r?.code || 'review_required');
    const message =
      typeof r === 'string'
        ? REVIEW_REASON_LABELS[code] || code
        : String(r?.message || REVIEW_REASON_LABELS[code] || code);
    if (FALLBACK_REASON_CODES.has(code)) {
      fallbackReasons.push({ code, message });
    } else {
      reviewNotes.push({ code, message });
    }
  }

  if (FALLBACK_REASON_CODES.has(meta.fallback_code) &&
      !fallbackReasons.some((item) => item.code === meta.fallback_code)) {
    fallbackReasons.push({
      code: meta.fallback_code,
      message: REVIEW_REASON_LABELS[meta.fallback_code]
    });
  }

  const hasGroundTruth =
    meta.ground_truth === true ||
    meta.has_ground_truth === true ||
    typeof meta.gt_iou === 'number';

  return {
    isCutoutJob,
    background: BACKGROUND_NAMES.get(meta.background_code) ||
      (meta.background ? String(meta.background) : null),
    engine: meta.engine ? String(meta.engine) : null,
    foregroundPct:
      typeof meta.foreground_pct === 'number' && !Number.isNaN(meta.foreground_pct)
        ? meta.foreground_pct
        : null,
    fallbackReasons,
    reviewNotes,
    missingArtifacts,
    hasGroundTruth,
    accuracyText: hasGroundTruth ? null : '无真值，不显示准确率'
  };
}

/**
 * Normalize a Windows path string for safe structural comparison.
 */
export function normalizeWindowsPath(rawPath) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return '';
  const isUnc = trimmed.startsWith('\\\\') || trimmed.startsWith('//');
  const slashFixed = trimmed.replace(/\//g, '\\').replace(/\\{2,}/g, '\\');
  const restored = isUnc ? '\\' + slashFixed : slashFixed;

  const value = restored.toLowerCase();
  const root = value.match(/^(?:[a-z]:\\|\\\\[^\\]+\\[^\\]+|\\)/)?.[0] || '';
  const parts = [];
  for (const segment of value.slice(root.length).split('\\')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (parts.length && parts.at(-1) !== '..') parts.pop();
      else if (!root) parts.push(segment);
    } else {
      parts.push(segment);
    }
  }
  return root + (isUnc && parts.length ? '\\' : '') + parts.join('\\');
}

function isChildPath(parentNorm, childNorm) {
  if (!parentNorm || !childNorm) return false;
  if (parentNorm === childNorm) return false;
  const prefix = parentNorm.endsWith('\\') ? parentNorm : `${parentNorm}\\`;
  return childNorm.startsWith(prefix);
}

/**
 * Validate input_root and output_root separation rules.
 */
export function validateDirectoryPair(inputRoot, outputRoot) {
  const errors = [];
  const warnings = [];
  const inNorm = normalizeWindowsPath(inputRoot);
  const outNorm = normalizeWindowsPath(outputRoot);

  if (!inNorm) {
    errors.push('请选择或填写输入素材目录 (input_root)。');
  }
  if (!outNorm) {
    errors.push('请选择或填写输出目录 (output_root)。');
  }

  if (inNorm && outNorm) {
    if (inNorm === outNorm) {
      errors.push('输出目录不得与输入监听目录相同，否则会引发反复入队。');
    } else if (isChildPath(inNorm, outNorm)) {
      errors.push('输出目录不得位于输入监听目录内部，请放到独立同级或外部目录。');
    } else if (isChildPath(outNorm, inNorm)) {
      errors.push('输入目录不得位于输出目录内部，请确保输入与输出目录互相独立且互不嵌套。');
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    normalized: {
      input_root: inNorm,
      output_root: outNorm
    }
  };
}

export function isDuplicateJob(job) {
  return Boolean(job && (job.status === 'duplicate' || job.duplicate_of));
}

export function computeIdempotencyKey(job) {
  const sha = job?.sha256 ? String(job.sha256) : 'pending_sha256';
  const rule = job?.rule_version || `${job?.profile_id || 'default'}:${job?.profile_version || '1'}`;
  return `${sha}:${rule}`;
}

function normalizeStep(step) {
  if (typeof step === 'string') {
    return {
      name: step,
      status: 'completed',
      progress: 100,
      message: '',
      duration_ms: null
    };
  }
  if (step && typeof step === 'object') {
    return {
      name: String(step.name || step.step || 'unnamed_step'),
      status: String(step.status || 'completed'),
      progress: typeof step.progress === 'number' ? step.progress : null,
      message: step.message ? String(step.message) : '',
      duration_ms: typeof step.duration_ms === 'number' ? step.duration_ms : null
    };
  }
  return {
    name: 'unknown_step',
    status: 'unknown',
    progress: null,
    message: '',
    duration_ms: null
  };
}

function isSafeInlineOrLoopbackPreview(urlStr) {
  if (typeof urlStr !== 'string' || !urlStr) return false;
  if (urlStr.startsWith('data:image/svg+xml') || urlStr.startsWith('data:image/png') || urlStr.startsWith('data:image/jpeg')) {
    return true;
  }
  try {
    const parsed = new URL(urlStr, 'http://127.0.0.1');
    return (
      parsed.protocol === 'http:' &&
      ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

function normalizeArtifact(item) {
  if (!item || typeof item !== 'object') return null;
  const relPath = item.path || item.rel_path;
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  return {
    type: String(item.type || 'artifact'),
    path: relPath.trim(),
    label: item.label ? String(item.label) : ({cutout:'透明整株', mask:'黑白掩膜', image_preview:'原图预览'})[item.type] || '',
    size_bytes: typeof item.size_bytes === 'number' ? item.size_bytes : null,
    sha256: item.sha256 ? String(item.sha256) : null,
    timestamp_label: item.timestamp_label ? String(item.timestamp_label) : '',
    preview_url: isSafeInlineOrLoopbackPreview(item.preview_url) ? item.preview_url : ''
  };
}

function normalizeHistoryEntry(entry) {
  if (typeof entry === 'string') {
    return { at: '', status: '', action: entry, error: null };
  }
  if (!entry || typeof entry !== 'object') {
    return { at: '', status: '', action: 'record', error: null };
  }
  return {
    at: String(entry.at || entry.time || ''),
    status: String(entry.status || ''),
    action: String(entry.action || entry.decision || 'record'),
    error: normalizeError(entry)
  };
}

function normalizeReviewReason(reason) {
  if (typeof reason === 'string') {
    return {
      code: reason,
      message: REVIEW_REASON_LABELS[reason] || reason,
      detail: ''
    };
  }
  if (reason && typeof reason === 'object') {
    const code = String(reason.code || 'review_required');
    return {
      code,
      message: String(reason.message || REVIEW_REASON_LABELS[code] || code),
      detail: reason.detail ? String(reason.detail) : ''
    };
  }
  return {
    code: 'review_required',
    message: '需要人工复核',
    detail: ''
  };
}

function normalizeError(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.error && typeof raw.error === 'object') {
    return {
      error_code: String(raw.error.error_code || 'UNKNOWN_ERROR'),
      message: String(raw.error.message || '未知处理错误'),
      retryable: Boolean(raw.error.retryable)
    };
  }
  if (raw.error_code) {
    return {
      error_code: String(raw.error_code),
      message: String(raw.error_message || raw.message || '未知处理错误'),
      retryable: Boolean(raw.retryable)
    };
  }
  return null;
}

/**
 * Normalize a single job payload matching docs/接口草案.md v1 + Codex extensions.
 */
export function normalizeJob(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawStatus = String(obj.status || 'queued');
  const duplicateOf = obj.duplicate_of ? String(obj.duplicate_of) : null;
  const status = JOB_STATUSES.includes(rawStatus)
    ? rawStatus
    : duplicateOf
      ? 'duplicate'
      : 'queued';

  const profileId = String(obj.profile_id || 'photo');
  const profileVersion = String(obj.profile_version || '1');
  const ruleVersion = String(obj.rule_version || `${profileId}:${profileVersion}`);

  const rawArtifacts = Array.isArray(obj.artifacts) ? obj.artifacts : [];
  const artifacts = rawArtifacts.map(normalizeArtifact).filter(Boolean);

  const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
  const steps = rawSteps.map(normalizeStep);

  const rawReasons = Array.isArray(obj.review_reasons) ? obj.review_reasons : [];
  const reviewReasons = rawReasons.map(normalizeReviewReason);
  const rawHistory = Array.isArray(obj.history) ? obj.history : [];
  const history = rawHistory.map(normalizeHistoryEntry);

  return {
    job_id: String(obj.job_id || ''),
    input_ref: String(obj.input_ref || ''),
    source_ref: String(obj.source_ref || obj.input_ref || ''),
    media_type: obj.media_type === 'video' ? 'video' : 'image',
    sha256: obj.sha256 ? String(obj.sha256) : null,
    profile_id: profileId,
    profile_version: profileVersion,
    rule_version: ruleVersion,
    status,
    steps,
    created_at: String(obj.created_at || ''),
    updated_at: String(obj.updated_at || obj.created_at || ''),
    artifacts,
    review_reasons: reviewReasons,
    artifact_state: obj.artifact_state === "unavailable" ? "unavailable" : null,
    duplicate_of: duplicateOf,
    error: normalizeError(obj),
    metadata: obj.metadata && typeof obj.metadata === 'object' ? { ...obj.metadata } : {},
    review_resolution: obj.review_resolution ? String(obj.review_resolution) : null,
    history
  };
}

/**
 * Normalize either a snapshot wrapper object or a bare job array.
 */
export function normalizeSnapshot(payload) {
  if (Array.isArray(payload)) {
    return {
      schema_version: '1.0',
      generated_at: '',
      config: null,
      profiles: null,
      error: null,
      jobs: payload.map(normalizeJob)
    };
  }

  if (!payload || typeof payload !== 'object') {
    return {
      schema_version: '1.0',
      generated_at: '',
      config: null,
      profiles: null,
      error: {
        error_code: 'INVALID_SNAPSHOT',
        message: '快照格式无效，预期为包含 jobs 数组的对象或任务数组。',
        retryable: false
      },
      jobs: []
    };
  }

  const jobs = Array.isArray(payload.jobs) ? payload.jobs.map(normalizeJob) : [];
  return {
    schema_version: String(payload.schema_version || '1.0'),
    generated_at: String(payload.generated_at || ''),
    config: payload.config && typeof payload.config === 'object' ? { ...payload.config } : null,
    profiles: Array.isArray(payload.profiles) ? payload.profiles : null,
    error: payload.error && typeof payload.error === 'object' ? normalizeError(payload) : null,
    jobs
  };
}

/**
 * Group jobs sharing the same (sha256, rule_version) idempotency key.
 */
export function groupDuplicates(jobs) {
  const buckets = new Map();
  for (const job of jobs) {
    if (!job.sha256) continue;
    const key = computeIdempotencyKey(job);
    if (!buckets.has(key)) {
      buckets.set(key, []);
    }
    buckets.get(key).push(job);
  }

  const groups = [];
  for (const [key, members] of buckets.entries()) {
    const hasDuplicate = members.length > 1 || members.some(isDuplicateJob);
    if (!hasDuplicate) continue;

    const explicitTargetId = members.find((m) => m.duplicate_of)?.duplicate_of || null;
    const canonical =
      (explicitTargetId && members.find((m) => m.job_id === explicitTargetId)) ||
      members.find((m) => !m.duplicate_of && (m.status === 'completed' || m.status === 'needs_review')) ||
      members.find((m) => !m.duplicate_of) ||
      members[0];

    groups.push({
      idempotency_key: key,
      sha256: canonical.sha256,
      rule_version: canonical.rule_version,
      canonical_job: canonical,
      members,
      sources: members.map((m) => ({
        job_id: m.job_id,
        source_ref: m.source_ref || m.input_ref,
        status: m.status,
        is_canonical: m.job_id === canonical.job_id
      }))
    });
  }

  return groups;
}

export function formatBytes(bytes) {
  if (typeof bytes !== 'number' || Number.isNaN(bytes) || bytes < 0) return '未知';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatTimestamp(iso) {
  if (!iso) return '未记录';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    hour12: false,
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  });
}
