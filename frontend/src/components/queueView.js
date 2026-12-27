import {
  computeIdempotencyKey,
  extractCutoutDiagnostics,
  formatReviewResolution,
  isDuplicateJob,
  STATUS_META
} from '../data/contract.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const TAB_ITEMS = [
  { key: 'all', label: '全部' },
  { key: 'needs_review', label: '待复核' },
  { key: 'failed', label: '失败' },
  { key: 'active', label: '进行中' },
  { key: 'completed', label: '已完成' },
  { key: 'duplicate', label: '重复' }
];

export function mountQueueView(container, handlers) {
  container.innerHTML = '';

  // Compact batch progress header
  const progressWrap = el('div', 'queue-progress');
  const progressRow = el('div', 'queue-progress-row');
  const progressTitle = el('span', 'field-label', '批次进度');
  const progressText = el('span', 'job-sub', '0 / 0');
  progressRow.append(progressTitle, progressText);
  const progressTrack = el('div', 'progress-track');
  const progressFill = el('div', 'progress-fill');
  progressTrack.appendChild(progressFill);
  const progressMeta = el('div', 'queue-progress-meta');
  const metaReview = el('span', 'job-sub', '待复核 0');
  const metaFailed = el('span', 'job-sub', '失败 0');
  const metaActive = el('span', 'job-sub', '进行中 0');
  progressMeta.append(metaReview, metaFailed, metaActive);
  progressWrap.append(progressRow, progressTrack, progressMeta);

  // Segmented tabs + search/filter + prev/next navigation
  const toolbar = el('div', 'queue-toolbar');
  const tabGroup = el('div', 'segmented-tabs');
  tabGroup.setAttribute('role', 'tablist');
  const tabButtons = new Map();

  for (const t of TAB_ITEMS) {
    const btn = el('button', 'segmented-tab', t.label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.dataset.tab = t.key;
    btn.addEventListener('click', () => handlers.onTabChange(t.key));
    tabGroup.appendChild(btn);
    tabButtons.set(t.key, btn);
  }

  const filterControls = el('div', 'filter-controls');
  const mediaSelect = el('select', 'select-input');
  mediaSelect.setAttribute('aria-label', '按媒体类型筛选');
  for (const opt of [
    { value: 'all', label: '全部类型' },
    { value: 'image', label: '仅图片' },
    { value: 'video', label: '仅视频' }
  ]) {
    const o = el('option', '', opt.label);
    o.value = opt.value;
    mediaSelect.appendChild(o);
  }
  mediaSelect.addEventListener('change', () => handlers.onMediaFilterChange(mediaSelect.value));

  const searchInput = el('input', 'text-input');
  searchInput.type = 'search';
  searchInput.placeholder = '筛选文件名、任务号或哈希';
  searchInput.setAttribute('aria-label', '筛选任务');
  searchInput.addEventListener('input', () => handlers.onSearchChange(searchInput.value));
  filterControls.append(mediaSelect, searchInput);

  const navBar = el('div', 'queue-nav-bar');
  const btnPrev = el('button', 'btn-secondary btn-compact', '上一张');
  btnPrev.type = 'button';
  btnPrev.addEventListener('click', () => handlers.onNavigateRelative?.(-1));
  const navIndicator = el('span', 'job-sub', '0 / 0');
  const btnNext = el('button', 'btn-secondary btn-compact', '下一张');
  btnNext.type = 'button';
  btnNext.addEventListener('click', () => handlers.onNavigateRelative?.(1));
  navBar.append(btnPrev, navIndicator, btnNext);

  toolbar.append(tabGroup, filterControls, navBar);

  const bodyWrap = el('div', 'table-scroll');
  container.append(progressWrap, toolbar, bodyWrap);

  function renderJobTable(jobs, selectedJobId, capabilities, pendingActions) {
    if (jobs.length === 0) {
      const empty = el('div', 'empty-state', '当前队列或筛选条件下没有匹配的任务。');
      bodyWrap.appendChild(empty);
      return;
    }

    const table = el('table', 'job-table');
    const thead = el('thead');
    const headRow = el('tr');
    for (const col of ['任务与来源', '状态']) {
      headRow.appendChild(el('th', '', col));
    }
    thead.appendChild(headRow);

    const tbody = el('tbody');
    for (const job of jobs) {
      const tr = el('tr', 'job-row');
      tr.tabIndex = 0;
      if (job.job_id === selectedJobId) {
        tr.classList.add('is-selected');
        tr.setAttribute('aria-selected', 'true');
      } else {
        tr.setAttribute('aria-selected', 'false');
      }
      tr.addEventListener('click', () => handlers.onSelectJob(job.job_id));
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handlers.onSelectJob(job.job_id);
        }
      });

      // Column 1: name (exact input_ref for smoke contract) + compact subtitle
      const tdName = el('td', 'job-cell-main');
      const nameDiv = el('div', 'job-name', job.input_ref || job.job_id);
      nameDiv.title = job.input_ref || job.job_id;
      tdName.appendChild(nameDiv);

      const diag = extractCutoutDiagnostics(job);
      const subParts = [job.job_id];
      if (diag.background) subParts.push(diag.background);
      if (diag.isCutoutJob && diag.missingArtifacts.length > 0) {
        subParts.push(`缺${diag.missingArtifacts.map((m) => m.label).join('/')}`);
      }
      if (diag.fallbackReasons.length > 0) {
        subParts.push('含回退');
      }
      if (job.artifact_state === 'unavailable') {
        subParts.push('产物已失效');
      }
      if (job.duplicate_of) {
        subParts.push(`指向 ${job.duplicate_of}`);
      } else if (job.review_resolution) {
        subParts.push(formatReviewResolution(job.review_resolution));
      }
      tdName.appendChild(el('div', 'job-sub job-sub-ellipsis', subParts.join(' / ')));

      // Column 2: semantic status + inline retry button for retryable failures
      const tdStatus = el('td', 'job-cell-status');
      const meta = STATUS_META[job.status] || STATUS_META.queued;
      tdStatus.appendChild(el('span', `status-cell tone-${meta.tone}`, meta.shortLabel));

      if (job.status === 'failed' && job.error?.retryable && capabilities?.canRetry) {
        const retryPending = Boolean(pendingActions?.has(`retry:${job.job_id}`));
        const btnRetry = el('button', 'btn-secondary btn-compact row-action-btn', retryPending ? '提交中...' : '重试');
        btnRetry.type = 'button';
        btnRetry.disabled = retryPending;
        btnRetry.addEventListener('click', (e) => {
          e.stopPropagation();
          handlers.onRetryJob(job.job_id);
        });
        tdStatus.appendChild(btnRetry);
      }

      tr.append(tdName, tdStatus);
      tbody.appendChild(tr);
    }

    table.append(thead, tbody);
    bodyWrap.appendChild(table);
  }

  function renderDuplicateGroups(groups, selectedJobId) {
    if (groups.length === 0) {
      bodyWrap.appendChild(el('div', 'empty-state', '当前快照中未检测到完全重复的内容分组。'));
      return;
    }

    const list = el('div', 'dup-group-list');
    for (const grp of groups) {
      const box = el('div', 'dup-group-item');
      const head = el('div', 'dup-group-head');
      const left = el('div');
      left.appendChild(el('div', 'job-name', `主任务 ${grp.canonical_job.job_id}`));
      left.appendChild(el('div', 'job-sub mono job-sub-ellipsis', computeIdempotencyKey(grp.canonical_job)));
      head.append(left, el('div', 'job-sub', `${grp.sources.length} 份来源`));
      box.appendChild(head);

      for (const src of grp.sources) {
        const row = el('div', 'dup-source-row');
        if (src.job_id === selectedJobId) {
          row.classList.add('is-selected');
        }
        const info = el('div', 'dup-source-info');
        const refEl = el('div', 'job-name mono job-sub-ellipsis', src.source_ref);
        refEl.title = src.source_ref;
        info.appendChild(refEl);
        info.appendChild(
          el(
            'div',
            'job-sub',
            src.is_canonical ? `主结果 (${src.job_id})` : `重复归组 (${src.job_id})`
          )
        );
        const btn = el('button', 'btn-secondary btn-compact', '查看');
        btn.type = 'button';
        btn.addEventListener('click', () => handlers.onSelectJob(src.job_id));
        row.append(info, btn);
        box.appendChild(row);
      }

      list.appendChild(box);
    }

    bodyWrap.appendChild(list);
  }

  return function updateQueueView(store) {
    const state = store.getState();
    const counts = store.getCounts();
    const summary = store.getBatchSummary();
    const nav = store.getNavigationInfo();

    progressText.textContent =
      summary.total > 0 ? `${summary.finished} / ${summary.total} (${summary.progressPct}%)` : '0 / 0';
    progressFill.style.width = `${summary.progressPct}%`;
    metaReview.textContent = `待复核 ${summary.needsReview}`;
    metaFailed.textContent = `失败 ${summary.failed}`;
    metaActive.textContent = `进行中 ${summary.active}`;

    for (const tab of TAB_ITEMS) {
      const btn = tabButtons.get(tab.key);
      const isActive = state.activeTab === tab.key;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      const countVal = tab.key === 'duplicate' ? counts.duplicate_groups : counts[tab.key];
      btn.textContent = `${tab.label} ${countVal}`;
    }

    mediaSelect.value = state.mediaFilter;
    if (document.activeElement !== searchInput) {
      searchInput.value = state.searchQuery;
    }

    navIndicator.textContent = nav.total > 0 ? `${nav.position} / ${nav.total}` : '0 / 0';
    btnPrev.disabled = !nav.hasPrev;
    btnNext.disabled = !nav.hasNext;

    bodyWrap.innerHTML = '';

    if (state.snapshotMeta?.error) {
      const errBox = el('div', 'validation-box is-error');
      errBox.style.margin = '12px 14px';
      errBox.textContent = `快照错误 [${state.snapshotMeta.error.error_code}]：${state.snapshotMeta.error.message}`;
      bodyWrap.appendChild(errBox);
    }

    if (state.activeTab === 'duplicate' && !state.searchQuery.trim() && state.mediaFilter === 'all') {
      renderDuplicateGroups(store.getDuplicateGroups(), state.selectedJobId);
    } else {
      renderJobTable(store.getFilteredJobs(), state.selectedJobId, state.capabilities, state.pendingActions);
    }
  };
}
