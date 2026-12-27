import { validateDirectoryPair } from '../data/contract.js';

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const PHASE1_SWITCHES = [
  { key: 'image_preview', label: '图片缩略预览', sub: '生成安全尺寸本地预览图' },
  { key: 'dedup_sha256', label: 'SHA-256 去重归组', sub: '按内容哈希与规则版本保留全部来源' },
  { key: 'blur_check', label: '疑似模糊提示', sub: '低清晰度图片转入待复核队列' },
  { key: 'video_digest', label: '视频元数据与抽帧', sub: '读取时长帧率并生成低体积预览' }
];

const PHASE2_SWITCHES = [
  { key: 'sam3_mask', label: 'SAM 3 候选掩码', sub: '二期可选本地模型，默认关闭' },
  { key: 'screen_markers', label: '录屏片段标记', sub: '二期按需标记关键操作节点' },
  { key: 'audio_extract', label: '本地音轨提取', sub: '二期按需提取独立音频' }
];

export function mountConfigPanel(container, handlers) {
  container.innerHTML = '';

  // 1. Directory section
  const dirSection = el('section', 'section-block');
  const headRow = el('div', 'drawer-head');
  headRow.appendChild(el('h2', 'section-title', '目录与规则'));
  const btnCloseDrawer = el('button', 'btn-secondary btn-compact', '收起');
  btnCloseDrawer.type = 'button';
  btnCloseDrawer.addEventListener('click', () => handlers.onCloseDrawer?.());
  headRow.appendChild(btnCloseDrawer);
  dirSection.appendChild(headRow);

  const inputGroup = el('div', 'field-group');
  const inputLabel = el('label', 'field-label', '输入监听目录 (input_root)');
  inputLabel.htmlFor = 'cfg-input-root';
  const inputRow = el('div', 'field-row');
  const inputField = el('input', 'text-input mono');
  inputField.id = 'cfg-input-root';
  inputField.type = 'text';
  inputField.placeholder = '例如 D:\\WorkstationSample\\inbox';
  const btnChooseInput = el('button', 'btn-secondary btn-compact', '选择目录');
  btnChooseInput.type = 'button';
  btnChooseInput.hidden = true;
  btnChooseInput.addEventListener('click', () => handlers.onChooseDirectory?.('input_root'));
  inputRow.append(inputField, btnChooseInput);
  inputGroup.append(inputLabel, inputRow);

  const outputGroup = el('div', 'field-group');
  const outputLabel = el('label', 'field-label', '独立输出目录 (output_root)');
  outputLabel.htmlFor = 'cfg-output-root';
  const outputRow = el('div', 'field-row');
  const outputField = el('input', 'text-input mono');
  outputField.id = 'cfg-output-root';
  outputField.type = 'text';
  outputField.placeholder = '例如 D:\\WorkstationSample\\output';
  const btnChooseOutput = el('button', 'btn-secondary btn-compact', '选择目录');
  btnChooseOutput.type = 'button';
  btnChooseOutput.hidden = true;
  btnChooseOutput.addEventListener('click', () => handlers.onChooseDirectory?.('output_root'));
  outputRow.append(outputField, btnChooseOutput);
  outputGroup.append(outputLabel, outputRow);

  const validationBox = el('div', 'validation-box');

  const dirButtons = el('div', 'action-bar');
  const btnSaveConfig = el('button', 'btn-primary btn-compact', '应用目录与规则');
  btnSaveConfig.type = 'button';
  const btnSampleConflict = el('button', 'btn-secondary btn-compact', '测试冲突拦截');
  btnSampleConflict.type = 'button';
  const btnRestoreSample = el('button', 'btn-secondary btn-compact', '恢复示例目录');
  btnRestoreSample.type = 'button';
  dirButtons.append(btnSaveConfig, btnSampleConflict, btnRestoreSample);

  dirSection.append(inputGroup, outputGroup, validationBox, dirButtons);

  // 2. Template & switches section
  const tplSection = el('section', 'section-block');
  tplSection.appendChild(el('h3', 'subsection-title', '处理模板与一期开关'));

  const profileGroup = el('div', 'field-group');
  const profileLabel = el('label', 'field-label', '工作流模板 (profile_id)');
  profileLabel.htmlFor = 'cfg-profile-select';
  const profileSelect = el('select', 'select-input');
  profileSelect.id = 'cfg-profile-select';
  profileGroup.append(profileLabel, profileSelect);

  const versionGroup = el('div', 'field-group');
  const versionLabel = el('label', 'field-label', '规则版本 (profile_version)');
  versionLabel.htmlFor = 'cfg-profile-version';
  const versionInput = el('input', 'text-input mono');
  versionInput.id = 'cfg-profile-version';
  versionInput.type = 'text';
  versionGroup.append(versionLabel, versionInput);

  const profileDesc = el('p', 'muted-note');

  const phase1Title = el('h3', 'subsection-title', '一期基础处理');
  phase1Title.style.marginTop = '14px';
  const phase1List = el('div', 'switch-list');
  const toggleInputs = new Map();

  for (const item of PHASE1_SWITCHES) {
    const row = el('label', 'switch-row');
    const textCol = el('div', 'switch-text');
    textCol.append(el('span', '', item.label), el('span', 'switch-sub', item.sub));
    const checkbox = el('input', 'toggle-switch');
    checkbox.type = 'checkbox';
    checkbox.dataset.toggleKey = item.key;
    checkbox.addEventListener('change', () => {
      handlers.onDraftChange({ toggles: { [item.key]: checkbox.checked } });
    });
    toggleInputs.set(item.key, checkbox);
    row.append(textCol, checkbox);
    phase1List.appendChild(row);
  }

  const phase2Title = el('h3', 'subsection-title', '二期按需本地模型');
  phase2Title.style.marginTop = '16px';
  const phase2List = el('div', 'switch-list');

  for (const item of PHASE2_SWITCHES) {
    const row = el('label', 'switch-row');
    const textCol = el('div', 'switch-text');
    textCol.append(el('span', '', item.label), el('span', 'switch-sub', item.sub));
    const checkbox = el('input', 'toggle-switch');
    checkbox.type = 'checkbox';
    checkbox.dataset.toggleKey = item.key;
    checkbox.addEventListener('change', () => {
      handlers.onDraftChange({ toggles: { [item.key]: checkbox.checked } });
    });
    toggleInputs.set(item.key, checkbox);
    row.append(textCol, checkbox);
    phase2List.appendChild(row);
  }

  tplSection.append(profileGroup, versionGroup, profileDesc, phase1Title, phase1List, phase2Title, phase2List);

  // 3. Connection mode section
  const modeSection = el('section', 'section-block');
  modeSection.appendChild(el('h3', 'subsection-title', '运行与数据桥接'));

  const modeGroup = el('div', 'field-group');
  const modeLabel = el('label', 'field-label', '数据源模式');
  modeLabel.htmlFor = 'cfg-mode-select';
  const modeSelect = el('select', 'select-input');
  modeSelect.id = 'cfg-mode-select';
  for (const opt of [
    { value: 'synthetic', label: '内置合成数据 (离线演示)' },
    { value: 'snapshot', label: '本地 CLI JSON 快照' },
    { value: 'http', label: '本机回环接口 (127.0.0.1)' },
    { value: 'desktop', label: '桌面进程内桥接 (pywebview)' }
  ]) {
    const o = el('option', '', opt.label);
    o.value = opt.value;
    modeSelect.appendChild(o);
  }
  modeGroup.append(modeLabel, modeSelect);

  const urlGroup = el('div', 'field-group');
  const urlLabel = el('label', 'field-label', '本机回环地址');
  urlLabel.htmlFor = 'cfg-loopback-url';
  const urlInput = el('input', 'text-input mono');
  urlInput.id = 'cfg-loopback-url';
  urlInput.type = 'text';
  urlGroup.append(urlLabel, urlInput);

  const modeActions = el('div', 'action-bar');
  const btnConnectMode = el('button', 'btn-secondary btn-compact', '刷新 / 拉取快照');
  btnConnectMode.type = 'button';
  modeActions.appendChild(btnConnectMode);

  const bridgeLogWrap = el('div', '');
  bridgeLogWrap.style.marginTop = '12px';

  modeSection.append(modeGroup, urlGroup, modeActions, bridgeLogWrap);

  container.append(dirSection, tplSection, modeSection);

  // Bind input events without replacing inputs
  inputField.addEventListener('input', () => {
    handlers.onDraftChange({ input_root: inputField.value });
  });
  outputField.addEventListener('input', () => {
    handlers.onDraftChange({ output_root: outputField.value });
  });
  versionInput.addEventListener('input', () => {
    handlers.onDraftChange({ profile_version: versionInput.value });
  });
  profileSelect.addEventListener('change', () => {
    const selected = handlers.getProfiles().find((p) => p.profile_id === profileSelect.value);
    handlers.onDraftChange({
      profile_id: profileSelect.value,
      profile_version: selected?.profile_version || versionInput.value || '1'
    });
  });

  btnSaveConfig.addEventListener('click', () => handlers.onSaveConfig());
  btnSampleConflict.addEventListener('click', () => {
    const baseIn = inputField.value.trim() || 'D:\\WorkstationSample\\inbox';
    handlers.onDraftChange({
      input_root: baseIn,
      output_root: `${baseIn.replace(/\\+$/, '')}\\nested_output`
    });
  });
  btnRestoreSample.addEventListener('click', () => {
    handlers.onDraftChange({
      input_root: 'D:\\WorkstationSample\\inbox',
      output_root: 'D:\\WorkstationSample\\output'
    });
  });

  modeSelect.addEventListener('change', () => {
    handlers.onModeSwitch(modeSelect.value, urlInput.value);
  });
  btnConnectMode.addEventListener('click', () => {
    handlers.onModeSwitch(modeSelect.value, urlInput.value, true);
  });

  return function updateConfigPanel(state) {
    container.classList.toggle('is-open', state.mobileConfigOpen);

    if (document.activeElement !== inputField) {
      inputField.value = state.draftConfig.input_root || '';
    }
    if (document.activeElement !== outputField) {
      outputField.value = state.draftConfig.output_root || '';
    }
    if (document.activeElement !== versionInput) {
      versionInput.value = state.draftConfig.profile_version || '1';
    }
    if (document.activeElement !== urlInput) {
      urlInput.value = state.loopbackUrl || 'http://127.0.0.1:4173';
    }

    // Update profile options
    const currentSignature = state.profiles.map((p) => p.profile_id).join('|');
    if (profileSelect.dataset.sig !== currentSignature) {
      profileSelect.innerHTML = '';
      for (const p of state.profiles) {
        const opt = el('option', '', p.name || p.profile_id);
        opt.value = p.profile_id;
        profileSelect.appendChild(opt);
      }
      profileSelect.dataset.sig = currentSignature;
    }
    profileSelect.value = state.draftConfig.profile_id || 'photo';

    const activeProfile = state.profiles.find((p) => p.profile_id === profileSelect.value);
    profileDesc.textContent = activeProfile
      ? activeProfile.description
      : '使用自定义模板参数执行本地处理。';

    const toggles = state.draftConfig.toggles || {};
    const busyWatching =
      state.mode === 'desktop' &&
      (state.watcherState === 'running' || state.watcherState === 'stopping');
    const canChooseDir = Boolean(state.capabilities?.canChooseDirectory);
    const editable = Boolean(state.capabilities?.canEditConfig) && !busyWatching;
    const configPending = Boolean(state.pendingActions?.has('config'));

    inputField.disabled = !editable;
    outputField.disabled = !editable;
    btnChooseInput.hidden = !canChooseDir;
    btnChooseOutput.hidden = !canChooseDir;
    btnChooseInput.disabled = !editable || configPending;
    btnChooseOutput.disabled = !editable || configPending;
    profileSelect.disabled = !editable;
    versionInput.disabled = !editable;
    btnSampleConflict.hidden = btnRestoreSample.hidden = state.mode === 'desktop';
    btnSampleConflict.disabled = !editable;
    btnRestoreSample.disabled = !editable;
    for (const [key, checkbox] of toggleInputs.entries()) {
      const profile = state.draftConfig.profile_id;
      checkbox.checked = state.mode === 'desktop'
        ? key === 'dedup_sha256' || (key === 'video_digest' && ['basic','video'].includes(profile)) ||
          (key === 'image_preview' && profile !== 'video') || (key === 'blur_check' && ['basic','photo'].includes(profile))
        : Boolean(toggles[key]);
      checkbox.disabled = !editable || state.mode === 'desktop';
    }

    modeSelect.value = state.mode;
    urlGroup.hidden = state.mode !== 'http';

    const validation = validateDirectoryPair(
      state.draftConfig.input_root,
      state.draftConfig.output_root
    );
    validationBox.className = 'validation-box';
    validationBox.innerHTML = '';

    if (busyWatching) {
      validationBox.classList.add('is-warning');
      validationBox.textContent = '监听运行或停止中，暂不允许切换输入与输出目录。';
      btnSaveConfig.disabled = true;
    } else if (!Boolean(state.capabilities?.canEditConfig)) {
      validationBox.textContent =
        '当前为只读模式或桌面桥接未提供配置写入接口，目录与规则编辑已禁用；请通过本地 CLI 控制处理器。';
      btnSaveConfig.disabled = true;
    } else if (!validation.valid) {
      validationBox.classList.add('is-error');
      validationBox.textContent = validation.errors.join(' ');
      btnSaveConfig.disabled = true;
    } else if (validation.warnings.length > 0) {
      validationBox.classList.add('is-warning');
      validationBox.textContent = validation.warnings.join(' ');
      btnSaveConfig.disabled = configPending;
    } else {
      validationBox.classList.add('is-ok');
      validationBox.textContent = '目录校验通过：输入与输出目录互相独立，避免反复入队。';
      btnSaveConfig.disabled = configPending;
    }

    bridgeLogWrap.innerHTML = '';
    if (state.bridgeLog.length > 0) {
      bridgeLogWrap.appendChild(el('div', 'field-label', '最近本地操作记录'));
      const list = el('ul', 'step-list');
      for (const item of state.bridgeLog.slice(0, 3)) {
        const li = el('li', 'step-item');
        li.append(
          el('span', 'job-sub', `[${item.time}] ${item.text}`),
          el('span', 'mono', item.kind || '')
        );
        list.appendChild(li);
      }
      bridgeLogWrap.appendChild(list);
    }
  };
}
