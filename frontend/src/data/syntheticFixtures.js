function createSeedlingLayerSvg(mode, tone = 'pink', subtitle = '') {
  const safeSub = String(subtitle || '').replace(/[<>&"']/g, '');
  const bgColor =
    tone === 'blue' ? '#1f4f88' : tone === 'gray' ? '#cfd4da' : '#f2c9d4';
  const gridColor =
    tone === 'blue'
      ? 'rgba(255,255,255,0.12)'
      : tone === 'gray'
        ? 'rgba(30,41,59,0.12)'
        : 'rgba(130,60,80,0.1)';

  const isMask = mode === 'mask';
  const isSource = mode === 'source';

  const background = isSource
    ? `<rect width="640" height="480" fill="${bgColor}"/>
       <g stroke="${gridColor}" stroke-width="1">
         <line x1="0" y1="120" x2="640" y2="120"/><line x1="0" y1="240" x2="640" y2="240"/>
         <line x1="0" y1="360" x2="640" y2="360"/><line x1="160" y1="0" x2="160" y2="480"/>
         <line x1="320" y1="0" x2="320" y2="480"/><line x1="480" y1="0" x2="480" y2="480"/>
       </g>
       <ellipse cx="322" cy="398" rx="92" ry="18" fill="#000000" fill-opacity="0.14"/>`
    : isMask
      ? `<rect width="640" height="480" fill="#000000"/>`
      : '';

  const leafMain = isMask ? '#ffffff' : '#2f7a3e';
  const leafLight = isMask ? '#ffffff' : '#4a9e52';
  const leafTip = isMask ? '#ffffff' : '#65b864';
  const stem = isMask ? '#ffffff' : '#3d8b44';
  const seed = isMask ? '#ffffff' : '#c9973b';
  const seedEdge = isMask ? '#ffffff' : '#9c7124';
  const rootColor = isMask ? '#ffffff' : '#e7dcc2';
  const rootFine = isMask ? '#ffffff' : '#f0e8d4';

  const plant = `
    <g stroke-linecap="round" stroke-linejoin="round">
      <path d="M316 254 C308 214, 286 154, 238 88 C258 140, 286 196, 304 256 Z" fill="${leafMain}"/>
      <path d="M318 256 C322 192, 336 122, 354 50 C348 118, 340 184, 330 256 Z" fill="${leafLight}"/>
      <path d="M328 258 C354 202, 392 146, 448 98 C410 156, 368 208, 336 260 Z" fill="${leafTip}"/>
      <path d="M312 252 C294 214, 272 178, 250 152 C276 184, 294 218, 308 254 Z" fill="${leafLight}"/>
      <rect x="308" y="250" width="22" height="58" rx="9" fill="${stem}"/>
      <ellipse cx="305" cy="312" rx="18" ry="12" transform="rotate(-18 305 312)" fill="${seed}" stroke="${seedEdge}" stroke-width="${isMask ? 0 : 1.5}"/>
      <path d="M320 306 C318 346, 302 384, 274 426" fill="none" stroke="${rootColor}" stroke-width="5.5"/>
      <path d="M321 306 C324 352, 338 394, 358 438" fill="none" stroke="${rootColor}" stroke-width="4.5"/>
      <path d="M318 310 C306 336, 280 356, 242 382" fill="none" stroke="${rootFine}" stroke-width="3"/>
      <path d="M322 314 C334 342, 364 362, 404 388" fill="none" stroke="${rootFine}" stroke-width="2.8"/>
      <path d="M294 374 C272 390, 254 410, 238 436" fill="none" stroke="${rootFine}" stroke-width="1.8"/>
      <path d="M336 376 C362 394, 384 414, 412 436" fill="none" stroke="${rootFine}" stroke-width="1.6"/>
      <path d="M286 350 C264 356, 244 356, 224 366" fill="none" stroke="${rootFine}" stroke-width="1.4"/>
      <path d="M342 348 C366 350, 388 352, 414 360" fill="none" stroke="${rootFine}" stroke-width="1.4"/>
      <path d="M314 340 C310 384, 314 418, 308 450" fill="none" stroke="${rootFine}" stroke-width="1.8"/>
      <path d="M308 450 C304 456, 298 460, 292 464" fill="none" stroke="${rootFine}" stroke-width="1.2"/>
    </g>
  `;

  const labelStrip = safeSub
    ? `<rect x="0" y="446" width="640" height="34" fill="#0B111A" fill-opacity="0.72"/>
       <text x="16" y="468" fill="#E2E8F0" font-family="Segoe UI, sans-serif" font-size="14">${safeSub}</text>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 480" width="640" height="480">${background}${plant}${labelStrip}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Deterministic inline SVG data-URI generator for 100% offline synthetic previews.
 */
export function createSyntheticPreviewSvg(variant, subtitle = '') {
  if (variant === 'seedling_source') return createSeedlingLayerSvg('source', 'pink', subtitle);
  if (variant === 'seedling_cutout') return createSeedlingLayerSvg('cutout', 'pink', subtitle);
  if (variant === 'seedling_mask') return createSeedlingLayerSvg('mask', 'pink', subtitle);
  if (variant === 'seedling_blue_source') return createSeedlingLayerSvg('source', 'blue', subtitle);
  if (variant === 'seedling_blue_cutout') return createSeedlingLayerSvg('cutout', 'blue', subtitle);
  if (variant === 'seedling_blue_mask') return createSeedlingLayerSvg('mask', 'blue', subtitle);
  if (variant === 'seedling_gray_source') return createSeedlingLayerSvg('source', 'gray', subtitle);
  if (variant === 'seedling_gray_cutout') return createSeedlingLayerSvg('cutout', 'gray', subtitle);
  if (variant === 'seedling_gray_mask') return createSeedlingLayerSvg('mask', 'gray', subtitle);
  const safeSub = String(subtitle || '').replace(/[<>&"']/g, '');
  let body = '';

  if (variant === 'sharp_grid') {
    body = `
      <rect width="640" height="400" fill="#182230"/>
      <g stroke="#2B3B52" stroke-width="1">
        <line x1="80" y1="0" x2="80" y2="400"/><line x1="160" y1="0" x2="160" y2="400"/>
        <line x1="240" y1="0" x2="240" y2="400"/><line x1="320" y1="0" x2="320" y2="400"/>
        <line x1="400" y1="0" x2="400" y2="400"/><line x1="480" y1="0" x2="480" y2="400"/>
        <line x1="560" y1="0" x2="560" y2="400"/>
        <line x1="0" y1="80" x2="640" y2="80"/><line x1="0" y1="160" x2="640" y2="160"/>
        <line x1="0" y1="240" x2="640" y2="240"/><line x1="0" y1="320" x2="640" y2="320"/>
      </g>
      <rect x="64" y="56" width="210" height="148" rx="6" fill="#2563EB" fill-opacity="0.88"/>
      <rect x="298" y="56" width="278" height="72" rx="6" fill="#10B981" fill-opacity="0.84"/>
      <rect x="298" y="146" width="132" height="198" rx="6" fill="#F59E0B" fill-opacity="0.86"/>
      <circle cx="512" cy="245" r="64" fill="#E2E8F0" fill-opacity="0.92"/>
      <circle cx="512" cy="245" r="28" fill="#182230"/>
      <rect x="64" y="226" width="210" height="118" rx="6" fill="#334155" stroke="#94A3B8" stroke-width="2"/>
      <path d="M90 314 L144 258 L194 298 L244 248" fill="none" stroke="#38BDF8" stroke-width="5" stroke-linecap="round"/>
    `;
  } else if (variant === 'blur_chart') {
    body = `
      <defs>
        <filter id="syntheticBlur"><feGaussianBlur stdDeviation="8"/></filter>
      </defs>
      <rect width="640" height="400" fill="#1E242D"/>
      <g filter="url(#syntheticBlur)">
        <rect x="76" y="64" width="220" height="160" rx="8" fill="#64748B"/>
        <circle cx="428" cy="176" r="88" fill="#CBD5E1"/>
        <rect x="120" y="256" width="380" height="72" rx="8" fill="#D97706"/>
        <line x1="90" y1="110" x2="270" y2="110" stroke="#F8FAFC" stroke-width="10"/>
        <line x1="90" y1="145" x2="240" y2="145" stroke="#F8FAFC" stroke-width="10"/>
      </g>
      <rect x="44" y="34" width="552" height="332" fill="none" stroke="#F59E0B" stroke-width="2" stroke-dasharray="8 6"/>
    `;
  } else if (variant === 'frame_01') {
    body = `
      <rect width="640" height="400" fill="#0F172A"/>
      <rect x="24" y="24" width="592" height="352" rx="8" fill="#1E293B" stroke="#334155" stroke-width="2"/>
      <rect x="24" y="24" width="592" height="36" rx="8" fill="#0F172A"/>
      <circle cx="48" cy="42" r="6" fill="#EF4444"/><circle cx="68" cy="42" r="6" fill="#F59E0B"/><circle cx="88" cy="42" r="6" fill="#10B981"/>
      <rect x="44" y="82" width="160" height="270" rx="4" fill="#273449"/>
      <rect x="224" y="82" width="372" height="156" rx="4" fill="#0EA5E9" fill-opacity="0.24" stroke="#38BDF8" stroke-width="2"/>
      <rect x="224" y="254" width="180" height="98" rx="4" fill="#334155"/>
      <rect x="416" y="254" width="180" height="98" rx="4" fill="#334155"/>
      <text x="244" y="132" fill="#E2E8F0" font-family="Segoe UI, sans-serif" font-size="22" font-weight="600">00:00:02 合成录屏起始帧</text>
    `;
  } else if (variant === 'frame_02') {
    body = `
      <rect width="640" height="400" fill="#0F172A"/>
      <rect x="24" y="24" width="592" height="352" rx="8" fill="#1E293B" stroke="#334155" stroke-width="2"/>
      <rect x="24" y="24" width="592" height="36" rx="8" fill="#0F172A"/>
      <rect x="44" y="82" width="552" height="62" rx="4" fill="#2563EB" fill-opacity="0.35" stroke="#60A5FA" stroke-width="2"/>
      <rect x="44" y="164" width="266" height="188" rx="4" fill="#273449"/>
      <rect x="330" y="164" width="266" height="188" rx="4" fill="#273449"/>
      <polyline points="68,312 128,250 186,278 268,200" fill="none" stroke="#34D399" stroke-width="5" stroke-linecap="round"/>
      <text x="64" y="121" fill="#F8FAFC" font-family="Segoe UI, sans-serif" font-size="22" font-weight="600">00:00:18 合成录屏参数调整帧</text>
    `;
  } else {
    body = `
      <rect width="640" height="400" fill="#0F172A"/>
      <rect x="24" y="24" width="592" height="352" rx="8" fill="#1E293B" stroke="#334155" stroke-width="2"/>
      <rect x="44" y="82" width="552" height="270" rx="6" fill="#064E3B" fill-opacity="0.35" stroke="#10B981" stroke-width="2"/>
      <circle cx="320" cy="204" r="46" fill="#10B981"/>
      <path d="M298 204 L314 220 L344 188" fill="none" stroke="#ECFDF5" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
      <text x="206" y="290" fill="#ECFDF5" font-family="Segoe UI, sans-serif" font-size="22" font-weight="600">00:00:41 合成录屏完成帧</text>
    `;
  }

  const labelStrip = safeSub
    ? `<rect x="0" y="366" width="640" height="34" fill="#0B111A" fill-opacity="0.82"/>
       <text x="16" y="388" fill="#CBD5E1" font-family="Segoe UI, sans-serif" font-size="14">${safeSub}</text>`
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" width="640" height="400">${body}${labelStrip}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const DEFAULT_PROFILES = [
  {
    profile_id: 'cutout',
    profile_version: '1',
    name: '水稻苗整株 · 轻量 CPU (cutout)',
    description: '仅图片，本机 CPU 批量抠图，保留可见根、茎、叶和附着种子，生成透明 PNG 和黑白掩膜并逐图复核。'
  },
  {
    profile_id: 'rice_sam3',
    profile_version: '1',
    name: '水稻苗整株 · SAM 3 (rice_sam3)',
    description: '本机显卡串行推理，适合混合背景，导出透明整株和掩膜，请复核根须和种子。'
  },
  {
    profile_id: 'photo',
    profile_version: '1',
    name: '照片与截图基础归档 (photo)',
    description: '读取图片尺寸与 EXIF、生成缩略预览、执行 SHA-256 去重与疑似模糊检测。'
  },
  {
    profile_id: 'video',
    profile_version: '1',
    name: '录屏与短片摘要 (video)',
    description: '提取分辨率/帧率/时长元数据、按关键点抽取代表帧并生成低体积预览。'
  },
  {
    profile_id: 'basic',
    profile_version: '1',
    name: '通用只读校验 (basic)',
    description: '写入稳定检测、SHA-256 哈希归组与基础元数据登记，不做重型转码。'
  }
];

export const DEFAULT_CONFIG = {
  input_root: 'D:\\WorkstationSample\\inbox',
  output_root: 'D:\\WorkstationSample\\output',
  profile_id: 'cutout',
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

export const SYNTHETIC_SCENARIOS = [
  { key: 'default', label: '综合复核批次' },
  { key: 'empty', label: '空队列' },
  { key: 'running', label: '运行中' },
  { key: 'failed', label: '失败待处理' },
  { key: 'review', label: '多背景复核' },
  { key: 'missing_images', label: '缺图与失效' },
  { key: 'bridge_disconnected', label: '桥接断开' }
];

function createSyntheticCutoutJobs() {
  const pinkSrc = createSyntheticPreviewSvg('seedling_source', 'SYNTHETIC PINK / SOURCE / 640x480');
  const pinkCut = createSyntheticPreviewSvg('seedling_cutout', 'SYNTHETIC PINK / TRANSPARENT CUTOUT');
  const pinkMask = createSyntheticPreviewSvg('seedling_mask', 'SYNTHETIC PINK / BINARY MASK');
  const blueSrc = createSyntheticPreviewSvg('seedling_blue_source', 'SYNTHETIC BLUE / SOURCE / 640x480');
  const blueCut = createSyntheticPreviewSvg('seedling_blue_cutout', 'SYNTHETIC BLUE / FALLBACK CUTOUT');
  const graySrc = createSyntheticPreviewSvg('seedling_gray_source', 'SYNTHETIC GRAY / SOURCE / 640x480');
  const grayCut = createSyntheticPreviewSvg('seedling_gray_cutout', 'SYNTHETIC GRAY / CUTOUT');
  const grayMask = createSyntheticPreviewSvg('seedling_gray_mask', 'SYNTHETIC GRAY / MASK');

  return [
    {
      job_id: 'job-201',
      input_ref: 'seedlings/pink_batch/synth_seedling_pink_01.png',
      source_ref: 'seedlings/pink_batch/synth_seedling_pink_01.png',
      media_type: 'image',
      sha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff01',
      profile_id: 'cutout',
      profile_version: '1',
      rule_version: 'cutout:1',
      status: 'needs_review',
      steps: ['hash', 'cutout', 'preview'],
      created_at: '2026-12-27T01:10:00Z',
      updated_at: '2026-12-27T01:10:04Z',
      artifacts: [
        {
          type: 'cutout',
          path: 'cutouts/job-201/synth_seedling_pink_01-整株.png',
          label: '透明整株',
          size_bytes: 284120,
          sha256: '11aabbccdd00112233445566778899aabbccddeeff0011223344556677889901',
          preview_url: pinkCut
        },
        {
          type: 'mask',
          path: 'cutouts/job-201/synth_seedling_pink_01-掩膜.png',
          label: '黑白掩膜',
          size_bytes: 24680,
          sha256: '22aabbccdd00112233445566778899aabbccddeeff0011223344556677889902',
          preview_url: pinkMask
        },
        {
          type: 'image_preview',
          path: 'cutouts/job-201/preview.jpg',
          label: '原图预览',
          size_bytes: 98400,
          sha256: '33aabbccdd00112233445566778899aabbccddeeff0011223344556677889903',
          preview_url: pinkSrc
        }
      ],
      review_reasons: ['check_whole_plant'],
      duplicate_of: null,
      error: null,
      metadata: {
        width: 640,
        height: 480,
        background: '近单色',
        engine: '粉底 · 局部色差 · 作物边缘学习 + 粉底细根外置 v4',
        foreground_pct: 14.82,
        analysis_size: '640 × 480'
      }
    },
    {
      job_id: 'job-202',
      input_ref: 'seedlings/blue_batch/extremely_long_batch_identifier_20261227_camera_A_tray_09_position_14_blue_backdrop_seedling_sample.png',
      source_ref: 'seedlings/blue_batch/extremely_long_batch_identifier_20261227_camera_A_tray_09_position_14_blue_backdrop_seedling_sample.png',
      media_type: 'image',
      sha256: 'b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff0202',
      profile_id: 'rice_sam3',
      profile_version: '1',
      rule_version: 'rice_sam3:1',
      status: 'needs_review',
      steps: ['hash', 'cutout', 'preview'],
      created_at: '2026-12-27T01:12:00Z',
      updated_at: '2026-12-27T01:12:09Z',
      artifacts: [
        {
          type: 'cutout',
          path: 'cutouts/job-202/synth_blue-整株.png',
          label: '透明整株',
          size_bytes: 256400,
          preview_url: blueCut
        },
        {
          type: 'image_preview',
          path: 'cutouts/job-202/preview.jpg',
          label: '原图预览',
          size_bytes: 94100,
          preview_url: blueSrc
        }
      ],
      review_reasons: ['check_whole_plant', 'sam3_empty'],
      duplicate_of: null,
      error: null,
      metadata: {
        width: 640,
        height: 480,
        background: '近单色',
        engine: '蓝底 · 局部色差 + 蓝底细根外置 v3',
        foreground_pct: 12.45,
        analysis_size: '640 × 480',
        sam3_counts: 0,
        peak_mib: 2140,
        checkpoint: 'sam3.pt (synthetic)'
      }
    },
    {
      job_id: 'job-203',
      input_ref: 'seedlings/gray_batch/synth_seedling_gray_03.png',
      source_ref: 'seedlings/gray_batch/synth_seedling_gray_03.png',
      media_type: 'image',
      sha256: 'c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccddeeff030303',
      profile_id: 'cutout',
      profile_version: '1',
      rule_version: 'cutout:1',
      status: 'completed',
      steps: ['hash', 'cutout', 'preview'],
      created_at: '2026-12-27T01:05:00Z',
      updated_at: '2026-12-27T01:08:20Z',
      artifacts: [
        {
          type: 'cutout',
          path: 'cutouts/job-203/synth_gray-整株.png',
          label: '透明整株',
          size_bytes: 268100,
          preview_url: grayCut
        },
        {
          type: 'mask',
          path: 'cutouts/job-203/synth_gray-掩膜.png',
          label: '黑白掩膜',
          size_bytes: 23100,
          preview_url: grayMask
        },
        {
          type: 'image_preview',
          path: 'cutouts/job-203/preview.jpg',
          label: '原图预览',
          size_bytes: 89200,
          preview_url: graySrc
        }
      ],
      review_reasons: ['check_whole_plant'],
      review_resolution: 'keep',
      duplicate_of: null,
      error: null,
      history: [
        {
          at: '2026-12-27T01:08:20Z',
          status: 'needs_review',
          action: 'keep',
          error: null
        }
      ],
      metadata: {
        width: 640,
        height: 480,
        background: '近单色',
        engine: '浅灰底 · 局部色差 + 浅灰底细根外置 v3',
        foreground_pct: 13.18,
        analysis_size: '640 × 480'
      }
    }
  ];
}

export function createSyntheticSnapshot() {
  const sharpPreview = createSyntheticPreviewSvg('sharp_grid', 'SYNTHETIC SAMPLE / 1920x1080 / SHARP');
  const blurPreview = createSyntheticPreviewSvg('blur_chart', 'SYNTHETIC SAMPLE / BLUR CHECK / NEEDS REVIEW');
  const frame01 = createSyntheticPreviewSvg('frame_01', 'SYNTHETIC KEYFRAME #1 / 00:00:02');
  const frame02 = createSyntheticPreviewSvg('frame_02', 'SYNTHETIC KEYFRAME #2 / 00:00:18');
  const frame03 = createSyntheticPreviewSvg('frame_03', 'SYNTHETIC KEYFRAME #3 / 00:00:41');

  const sharedPhotoArtifacts = [
    {
      type: 'image_preview',
      path: 'previews/job-101/photo_ok_preview.png',
      label: '图片缩略预览',
      size_bytes: 184320,
      preview_url: sharpPreview
    }
  ];

  const sharedPhotoMetadata = {
    width: 1920,
    height: 1080,
    format: 'PNG',
    file_size_bytes: 2457600,
    blur_score: 0.91,
    color_space: 'sRGB'
  };

  const sharedVideoArtifacts = [
    {
      type: 'video_preview',
      path: 'previews/job-104/clip_short_lowres.mp4',
      label: '低体积预览片段',
      size_bytes: 942080,
      preview_url: frame02
    },
    {
      type: 'frame',
      path: 'frames/job-104/frame_0002s.png',
      label: '关键帧 00:00:02',
      timestamp_label: '00:00:02',
      size_bytes: 96400,
      preview_url: frame01
    },
    {
      type: 'frame',
      path: 'frames/job-104/frame_0018s.png',
      label: '关键帧 00:00:18',
      timestamp_label: '00:00:18',
      size_bytes: 102400,
      preview_url: frame02
    },
    {
      type: 'frame',
      path: 'frames/job-104/frame_0041s.png',
      label: '关键帧 00:00:41',
      timestamp_label: '00:00:41',
      size_bytes: 91200,
      preview_url: frame03
    }
  ];

  const sharedVideoMetadata = {
    width: 1920,
    height: 1080,
    format: 'MP4 (H.264)',
    duration_sec: 44.2,
    fps: 30,
    file_size_bytes: 18450944,
    keyframe_count: 3
  };

  return {
    schema_version: '1.0',
    generated_at: '2026-12-27T01:15:00Z',
    config: structuredClone(DEFAULT_CONFIG),
    profiles: structuredClone(DEFAULT_PROFILES),
    jobs: [
      ...createSyntheticCutoutJobs(),
      {
        job_id: 'job-101',
        input_ref: 'batch_01/photo_ok.png',
        source_ref: 'batch_01/photo_ok.png',
        media_type: 'image',
        sha256: '8f4b2c19d7e03a51b8c4e2910a77c5f4d8e9a1b2c3d4e5f60718293a4b5c6d7e',
        profile_id: 'photo',
        profile_version: '1',
        rule_version: 'photo:1',
        status: 'completed',
        steps: ['stable_check', 'sha256', 'metadata', 'image_preview', 'blur_check'],
        created_at: '2026-12-18T08:30:12Z',
        updated_at: '2026-12-18T08:30:14Z',
        artifacts: sharedPhotoArtifacts,
        review_reasons: [],
        duplicate_of: null,
        error: null,
        metadata: sharedPhotoMetadata
      },
      {
        job_id: 'job-102',
        input_ref: 'batch_01/copy_from_camera/photo_ok_dup.png',
        source_ref: 'batch_01/copy_from_camera/photo_ok_dup.png',
        media_type: 'image',
        sha256: '8f4b2c19d7e03a51b8c4e2910a77c5f4d8e9a1b2c3d4e5f60718293a4b5c6d7e',
        profile_id: 'photo',
        profile_version: '1',
        rule_version: 'photo:1',
        status: 'duplicate',
        steps: ['stable_check', 'sha256', 'dedup_match'],
        created_at: '2026-12-18T08:31:05Z',
        updated_at: '2026-12-18T08:31:06Z',
        artifacts: sharedPhotoArtifacts,
        review_reasons: [],
        duplicate_of: 'job-101',
        error: null,
        metadata: sharedPhotoMetadata
      },
      {
        job_id: 'job-103',
        input_ref: 'batch_01/photo_blur.png',
        source_ref: 'batch_01/photo_blur.png',
        media_type: 'image',
        sha256: '3c91a04f7b2e88d155c92a00fe1234567890abcdef11223344556677889900aa',
        profile_id: 'photo',
        profile_version: '1',
        rule_version: 'photo:1',
        status: 'needs_review',
        steps: ['stable_check', 'sha256', 'metadata', 'image_preview', 'blur_check'],
        created_at: '2026-12-18T08:32:10Z',
        updated_at: '2026-12-18T08:32:13Z',
        artifacts: [
          {
            type: 'image_preview',
            path: 'previews/job-103/photo_blur_preview.png',
            label: '待复核缩略图',
            size_bytes: 162100,
            preview_url: blurPreview
          }
        ],
        review_reasons: ['possible_blur'],
        duplicate_of: null,
        error: null,
        metadata: {
          width: 1600,
          height: 1200,
          format: 'PNG',
          file_size_bytes: 1984000,
          blur_score: 0.19,
          blur_threshold: 0.35
        }
      },
      {
        job_id: 'job-104',
        input_ref: 'screen_captures/clip_short.mp4',
        source_ref: 'screen_captures/clip_short.mp4',
        media_type: 'video',
        sha256: '5a7d9e12b4c68f0123456789abcdef9876543210fedcba1029384756aabbccdd',
        profile_id: 'video',
        profile_version: '1',
        rule_version: 'video:1',
        status: 'completed',
        steps: ['stable_check', 'sha256', 'metadata', 'extract_frames', 'video_preview'],
        created_at: '2026-12-18T08:33:01Z',
        updated_at: '2026-12-18T08:33:09Z',
        artifacts: sharedVideoArtifacts,
        review_reasons: [],
        duplicate_of: null,
        error: null,
        metadata: sharedVideoMetadata
      },
      {
        job_id: 'job-105',
        input_ref: 'screen_captures/backup/clip_short_copy.mp4',
        source_ref: 'screen_captures/backup/clip_short_copy.mp4',
        media_type: 'video',
        sha256: '5a7d9e12b4c68f0123456789abcdef9876543210fedcba1029384756aabbccdd',
        profile_id: 'video',
        profile_version: '1',
        rule_version: 'video:1',
        status: 'duplicate',
        steps: ['stable_check', 'sha256', 'dedup_match'],
        created_at: '2026-12-18T08:34:20Z',
        updated_at: '2026-12-18T08:34:21Z',
        artifacts: sharedVideoArtifacts,
        review_reasons: [],
        duplicate_of: 'job-104',
        error: null,
        metadata: sharedVideoMetadata
      },
      {
        job_id: 'job-106',
        input_ref: 'screen_captures/clip_live_run.mp4',
        source_ref: 'screen_captures/clip_live_run.mp4',
        media_type: 'video',
        sha256: '91e8d7c6b5a4938271605f4e3d2c1b0a9f8e7d6c5b4a39281706f5e4d3c2b1a0',
        profile_id: 'video',
        profile_version: '1',
        rule_version: 'video:1',
        status: 'running',
        steps: ['stable_check', 'sha256', 'metadata'],
        created_at: '2026-12-18T08:36:40Z',
        updated_at: '2026-12-18T08:37:52Z',
        artifacts: [
          {
            type: 'frame',
            path: 'frames/job-106/frame_0002s.png',
            label: '已抽取首帧 00:00:02',
            timestamp_label: '00:00:02',
            size_bytes: 88200,
            preview_url: frame01
          }
        ],
        review_reasons: [],
        duplicate_of: null,
        error: null,
        metadata: {
          width: 2560,
          height: 1440,
          format: 'MP4 (H.264)',
          duration_sec: 118.5,
          fps: 60,
          file_size_bytes: 54210048
        }
      },
      {
        job_id: 'job-107',
        input_ref: 'batch_02/calib_plate_04.png',
        source_ref: 'batch_02/calib_plate_04.png',
        media_type: 'image',
        sha256: 'c4d5e6f7a8b90123456789abcdef0123456789abcdef9876543210fedcba5566',
        profile_id: 'photo',
        profile_version: '1',
        rule_version: 'photo:1',
        status: 'queued',
        steps: ['stable_check', 'sha256'],
        created_at: '2026-12-18T08:37:44Z',
        updated_at: '2026-12-18T08:37:46Z',
        artifacts: [],
        review_reasons: [],
        duplicate_of: null,
        error: null,
        metadata: {
          format: 'PNG',
          file_size_bytes: 3120400
        }
      },
      {
        job_id: 'job-108',
        input_ref: 'batch_02/copy_in_progress.png',
        source_ref: 'batch_02/copy_in_progress.png',
        media_type: 'image',
        sha256: null,
        profile_id: 'photo',
        profile_version: '1',
        rule_version: 'photo:1',
        status: 'waiting_for_copy',
        steps: [],
        created_at: '2026-12-18T08:37:56Z',
        updated_at: '2026-12-18T08:37:58Z',
        artifacts: [],
        review_reasons: [],
        duplicate_of: null,
        error: null,
        metadata: {
          observed_size_bytes: 1048576,
          stable_window_sec: 2
        }
      },
      {
        job_id: 'job-109',
        input_ref: 'screen_captures/broken.mp4',
        source_ref: 'screen_captures/broken.mp4',
        media_type: 'video',
        sha256: 'e01928374655647382910abcdef01928374655647382910fedcba9876543210',
        profile_id: 'video',
        profile_version: '1',
        rule_version: 'video:1',
        status: 'failed',
        steps: ['stable_check', 'sha256'],
        created_at: '2026-12-18T08:35:00Z',
        updated_at: '2026-12-18T08:35:04Z',
        artifacts: [],
        review_reasons: [],
        duplicate_of: null,
        error: {
          error_code: 'CORRUPT_CONTAINER',
          message: '无法解析 MP4 moov 原子结构，文件可能被截断（可更换文件或重试读取）。',
          retryable: true
        },
        metadata: {
          format: 'MP4',
          file_size_bytes: 4096
        }
      },
      {
        job_id: 'job-110',
        input_ref: 'batch_02/unsupported_raw.bin',
        source_ref: 'batch_02/unsupported_raw.bin',
        media_type: 'image',
        sha256: '11223344556677889900aabbccddeeff00112233445566778899aabbccddeeff',
        profile_id: 'photo',
        profile_version: '1',
        rule_version: 'photo:1',
        status: 'failed',
        steps: ['stable_check', 'sha256'],
        created_at: '2026-12-18T08:35:40Z',
        updated_at: '2026-12-18T08:35:41Z',
        artifacts: [],
        review_reasons: [],
        duplicate_of: null,
        error: {
          error_code: 'UNSUPPORTED_FORMAT',
          message: '不支持的二进制格式，一期模板仅接受标准图片与录屏视频。',
          retryable: false
        },
        metadata: {
          format: 'BIN',
          file_size_bytes: 65536
        }
      }
    ]
  };
}

export function createSyntheticScenario(scenarioKey = 'default') {
  const base = createSyntheticSnapshot();
  if (scenarioKey === 'empty') {
    return {
      ...base,
      jobs: []
    };
  }
  if (scenarioKey === 'running') {
    return {
      ...base,
      jobs: base.jobs.filter((j) => ['waiting_for_copy', 'queued', 'running'].includes(j.status))
    };
  }
  if (scenarioKey === 'failed') {
    return {
      ...base,
      jobs: base.jobs.filter((j) => j.status === 'failed')
    };
  }
  if (scenarioKey === 'review') {
    return {
      ...base,
      jobs: base.jobs.filter((j) => j.status === 'needs_review')
    };
  }
  if (scenarioKey === 'missing_images') {
    const pinkCut = createSyntheticPreviewSvg('seedling_cutout', 'MISSING SOURCE & MASK SAMPLE');
    const blueSrc = createSyntheticPreviewSvg('seedling_blue_source', 'EXPIRED HISTORY SAMPLE');
    return {
      ...base,
      jobs: [
        {
          job_id: 'miss-01',
          input_ref: 'seedlings/missing/only_cutout_no_source_no_mask.png',
          source_ref: 'seedlings/missing/only_cutout_no_source_no_mask.png',
          media_type: 'image',
          sha256: '44556677889900aabbccddeeff00112233445566778899aabbccddeeff001122',
          profile_id: 'cutout',
          profile_version: '1',
          rule_version: 'cutout:1',
          status: 'needs_review',
          steps: ['hash', 'cutout'],
          created_at: '2026-12-27T01:20:00Z',
          updated_at: '2026-12-27T01:20:03Z',
          artifacts: [
            {
              type: 'cutout',
              path: 'cutouts/miss-01/only-整株.png',
              label: '透明整株',
              size_bytes: 198400,
              preview_url: pinkCut
            }
          ],
          review_reasons: ['check_whole_plant', 'no_green_anchor'],
          duplicate_of: null,
          error: null,
          metadata: {
            width: 640,
            height: 480,
            background: '复杂',
            engine: 'U²-NetP · CPU + 颜色与连通区域',
            foreground_pct: 6.41
          }
        },
        {
          job_id: 'miss-02',
          input_ref: 'seedlings/missing/expired_history_cutout.png',
          source_ref: 'seedlings/missing/expired_history_cutout.png',
          media_type: 'image',
          sha256: '556677889900aabbccddeeff00112233445566778899aabbccddeeff00112233',
          profile_id: 'cutout',
          profile_version: '1',
          rule_version: 'cutout:1',
          status: 'completed',
          artifact_state: 'unavailable',
          steps: ['hash', 'cutout', 'preview'],
          created_at: '2026-12-26T22:00:00Z',
          updated_at: '2026-12-26T22:05:00Z',
          artifacts: [
            {
              type: 'image_preview',
              path: 'cutouts/miss-02/preview.jpg',
              label: '原图预览',
              size_bytes: 92000,
              preview_url: blueSrc
            }
          ],
          review_reasons: [],
          duplicate_of: null,
          error: null,
          metadata: {
            width: 640,
            height: 480,
            background: '近单色',
            engine: '蓝底 · 局部色差'
          }
        }
      ]
    };
  }
  return base;
}
