# 本地素材工作站 · Local Media Workstation

面向 Windows 的**全离线素材处理与水稻幼苗整株切割/抠图工作流**桌面工具。

将照片或视频放入选定目录，工作站会自动等待文件写入稳定、按内容哈希幂等去重、分流调用分层切割/抠图引擎，并导出**保留原画幅的透明整株 PNG（`*-整株.png`）与二值掩膜（`*-掩膜.png`）**，再配合桌面复核台完成人工核对与重试闭环。

- **运行时全离线、零云端 Token**：依赖与可选模型准备好后全程本机推理，无隐式联网回退。
- **原件只读保护**：拒绝网络路径（UNC）与嵌套目录，写入期间使用只读防写锁，绝不移动、删除或覆盖输入原件。
- **幂等去重与断点续跑**：基于 `SHA-256 + 规则版本` 归组重复素材，本地 SQLite 记录任务与复核历史，重启可恢复。
- **诚实诊断，不伪造准确率**：无真值时明确不显示准确率，前景占比不作为质量分；缺失模型、回退与分歧均如实提示。

<details>
<summary><b>English Overview</b></summary>

**Local Media Workstation** is an offline-first Windows desktop workflow for batch media ingestion and whole-seedling cutout/segmentation (built around rice seedling photography on blue, pink, gray, or complex backgrounds). It watches a read-only input folder, waits for file copies to stabilize, deduplicates inputs by `SHA-256 + profile_version`, runs a layered local cutout pipeline (chroma-difference + morphological filament extraction, optional external refinement weights, optional `U²-NetP` saliency for complex backgrounds, and an optional local `SAM 3` GPU worker), and exports original-resolution RGBA PNGs (`*-整株.png`) alongside binary masks (`*-掩膜.png`). A built-in WebView2 review workbench provides side-by-side synchronized zoom/pan, checkerboard/white/black backings, root-tip zoom, and honest diagnostic reporting with zero cloud tokens.

</details>

---

## 核心切割工作流

```mermaid
flowchart LR
    A["选定独立目录<br/>输入只读 · 输出隔离"] --> B["写入稳定等待<br/>默认 3 秒 + 只读防写锁"]
    B --> C["SHA-256 幂等去重<br/>复用有效产物 · 保留原件"]
    C --> D{"自动背景判断与分流"}
    D -->|"近单色底板<br/>蓝 / 粉 / 浅灰 / 暗灰"| E["局部色差 + 形态学提取<br/>rice_matte.py<br/>按需叠加外置精修权重"]
    D -->|"复杂背景"| F["U²-NetP + HSV/连通锚点<br/>cutout.py<br/>SHA-256 校验本地权重"]
    E --> G["可选 SAM 3 融合<br/>独立子进程管道 · 提示词融合<br/>分歧自动标记"]
    F --> G
    G --> H["导出原画幅产物<br/>*-整株.png · *-掩膜.png<br/>preview.jpg"]
    H --> I["桌面复核台<br/>双图同步缩放 · 多底色对照<br/>保留 / 需重拍 / 重试"]
```

### 分层引擎说明

1. **近单色底板（`backend/rice_matte.py`）**：自动估计底板颜色（蓝底 / 粉底 / 浅灰 / 暗灰），使用局部色差、顶帽/黑帽形态学响应与连通区域提取可见的叶片、茎秆、附着种子和细根；蓝底支持抑制边缘标签/吊牌区域。
2. **可选外置精修权重（缺失自动回退）**：在 `models/rice_edge.npz` 与 `models/crop/` 存在对应权重文件时，依次按需加载边缘模型（`rice_matte.py`）、作物边缘学习（`crop_learning.py`）、灰底外置权重（`gray_adapter.py`）及细根/分底色精修（`root_adapter.py`、`bg_refine.py`）。未放置权重时自动沿用基础流程，不影响开箱运行。
3. **复杂背景（`backend/cutout.py`）**：调用本地 `U²-NetP` ONNX 模型（运行前强制校验 SHA-256），结合 HSV 绿叶锚点、根系亮脊（Top-Hat）与种子色块进行连通过滤，避免把背景泥土块整体误填为前景。
4. **可选 SAM 3 本机 GPU 推理（`backend/sam3_worker.py`）**：通过私有标准流管道拉起独立子进程，串行推理 `"rice seedling"`、`"plant"`、`"roots"` 三个提示词并合并候选掩膜（输入长边上限 1536 px，置信度阈值 `0.35`）。与局部结果不一致或未检出时自动标记复核原因，停止监听后释放显存。

---

## 核心能力亮点

- **原画幅与形态保真**：导出前执行 EXIF 方向校正，保留原图尺寸（单图超过 8000 万像素自动拦截；分析长边上限 4096 px）；前景为空时报错且不导出空白假图。
- **双图对照复核工作台**：基于 WebView2 + Python 桥接（桌面端无需另启 Node 服务），支持原图 / 透明整株 / 黑白掩膜切换、**双图同步缩放与拖拽平移**、**棋盘格 / 白底 / 黑底**衬底切换、**根尖区域快捷放大**。
- **透明诊断与缺项告警**：侧边栏如实展示处理引擎、背景判断、分析尺寸、前景占比（显式标注为非质量分）、SAM 3 候选数与峰值显存、回退原因及缺失产物提醒。
- **可靠队列与通用素材支持**：`.workstation/workstation.sqlite3` 持久化任务与复核历史，`.worker.sqlite3` 文件锁防止多进程同时写入同一输出目录；内置通用图片（EXIF 校正与清晰度模糊提示）和视频（元数据、首帧抽取与静音低体积预览）能力。

---

## 内置处理模板与支持格式

| 模板 ID | 名称 | 适用素材 | 说明 |
| --- | --- | --- | --- |
| `cutout` | 水稻苗整株 · 轻量 CPU | 仅图片 | 本机 CPU 批量抠图，保留可见根、茎、叶与附着种子，生成透明 PNG 与黑白掩膜 |
| `rice_sam3` | 水稻苗整株 · SAM 3 | 仅图片 | 需自行配置本地 SAM 3 权重、GPU 环境与适配器；本机显卡串行推理，适合混合背景 |
| `basic` | 图片和视频 | 图片 + 视频 | 默认模板：图片预览与模糊提示，视频首帧与静音预览，按内容去重 |
| `photo` | 仅图片 | 仅图片 | 生成安全尺寸预览图，检测疑似模糊，按内容去重 |
| `video` | 仅视频 | 仅视频 | 读取时长/帧率/编码元数据，抽取首帧并生成静音低体积预览 |

- **支持图片格式**：`.jpg`、`.jpeg`、`.png`、`.bmp`、`.webp`、`.tif`、`.tiff`
- **支持视频格式**：`.mp4`、`.mov`、`.m4v`、`.mkv`、`.webm`、`.avi`

---

## 快速开始

### 环境要求

- 64 位 Windows
- Python 3.12
- Microsoft Edge WebView2 Runtime
- .NET Framework 4.x 编译器（用于首次自动编译本地桌面壳 [Panel.cs](backend/Panel.cs)）

### 1. 桌面工作站（推荐）

在项目根目录打开 PowerShell：

```powershell
py -3.12 -m venv .venv
.venv/Scripts/python.exe -m pip install -r backend/requirements.txt
.\启动工作站.cmd
```

启动后：
1. 选择两个独立、互不嵌套的本地目录作为输入和输出（建议先用少量照片试跑）。
2. 在「目录与规则」中选择工作流模板（例如 `水稻苗整株 · 轻量 CPU`），点击「应用目录与规则」，再点击「开始监听」。
3. 处理完成后在复核页对照原图、透明整株与黑白掩膜，执行「确认保留」「需重拍」或「单项重试」。关闭窗口后，重新选择同一组目录即可恢复历史记录。

### 2. 命令行模式（CLI）

适合无界面批处理或集成调用（请将示例路径替换为本机路径）：

```powershell
# 单次扫描并执行水稻苗轻量 CPU 切割
.venv/Scripts/python.exe -m backend once --input D:/Media/Inbox --output D:/Media/Results --profile cutout

# 持续监听目录变化（Ctrl+C 停止）
.venv/Scripts/python.exe -m backend watch --input D:/Media/Inbox --output D:/Media/Results --profile cutout

# 通用图片模式处理
.venv/Scripts/python.exe -m backend once --input D:/Media/Inbox --output D:/Media/Results --profile photo

# 查询当前输出目录的任务快照（JSON）
.venv/Scripts/python.exe -m backend status --output D:/Media/Results

# 命令行标记复核结果（keep / needs_retake）
.venv/Scripts/python.exe -m backend resolve --output D:/Media/Results --job <job_id> --kind keep
```

### 3. 浏览器合成样例预览（无需真实照片）

仅需体验复核工作台界面时，可启动本机回环预览服务（默认加载内置 SVG 合成样例，不触碰真实素材）：

```powershell
node frontend/server.mjs
```

启动后访问 `http://127.0.0.1:4173` 即可预览（可通过环境变量 `PORT` 调整端口）。

---

## 输出目录与产物结构

```text
<output_root>/
├─ 水稻苗-<task_uuid>/            # cutout / rice_sam3 模板产物
│  ├─ <原文件名>-整株.png         # 保留原画幅的 RGBA 透明整株图（文件名最长截断 64 字符）
│  ├─ <原文件名>-掩膜.png         # 同名二值掩膜（0 = 背景，255 = 前景）
│  └─ preview.jpg                 # 复核预览图（长边上限 1280 px）
├─ <task_uuid>/                   # basic / photo / video 模板产物
│  ├─ preview.jpg                 # 图片预览（photo / basic）
│  └─ frame.jpg / preview.mp4     # 视频首帧与低体积静音预览（video / basic）
└─ .workstation/                  # 工作站本地状态（保留此目录可恢复历史）
   ├─ workstation.sqlite3         # 任务队列、哈希索引与复核历史
   ├─ jobs.json                   # 最新导出的快照 JSON
   └─ .worker.sqlite3             # 进程互斥锁文件
```

> 重复文件（同一 `SHA-256` 与规则版本）只保留一份有效产物并建立归组引用，不重复推理。

---

## 仓库结构概览

```text
.
├─ 启动工作站.cmd              # Windows 桌面端启动入口
├─ backend/
│  ├─ __main__.py              # CLI 入口（once / watch / status / resolve）
│  ├─ desktop.py / Panel.cs    # Windows 桌面壳与 Python-WebView2 桥接
│  ├─ queue.py                 # 目录监听、稳定窗口、只读防写锁、去重与 SQLite 持久化
│  ├─ media.py                 # 图片预览/模糊度检查与视频首帧/静音预览
│  ├─ cutout.py                # 整株抠图主流程、U²-NetP 复杂背景分割与 SAM 3 会话管理
│  ├─ rice_matte.py            # 近单色底板（蓝/粉/浅底）色差与形态学提取
│  ├─ sam3_worker.py           # 可选 SAM 3 子进程管道协议
│  ├─ crop_learning.py         # 可选作物边缘学习加载与精修接口
│  ├─ gray_adapter.py          # 可选灰底外置权重适配接口
│  ├─ root_adapter.py          # 可选细根外置权重路由与桥接接口
│  ├─ bg_refine.py             # 可选多底色精修权重 manifest 加载与推理
│  ├─ blue_mesh.py             # 蓝底网格辅助精修模块
│  ├─ pink_refine.py           # 粉底辅助精修模块
│  ├─ dark_refine.py           # 暗灰底辅助精修模块
│  └─ edge_scale.py            # 边缘尺度校准模块
├─ frontend/                   # 原生 ES Modules 离线复核工作台与回环预览服务
└─ tests/                      # Python 单元测试、Node 前端/契约测试与合成夹具
```

---

## 能力分级与可选外部资源

依赖与模型准备好后全程本机离线运行，无需云端推理密钥。

| 场景 | 所需资源与代码约定 | 缺失时行为 |
| --- | --- | --- |
| 图片/视频预览、哈希去重、任务复核 | 仅基础 Python 依赖（桌面端无需 Node.js） | 开箱可用 |
| 近单色背景幼苗切割 | 轻量 CPU 模板（`rice_matte.py` 局部色差 + 连通区域） | 开箱可用 |
| 复杂背景分割 | 从 [rembg](https://github.com/danielgatis/rembg) 获取兼容的 `U²-NetP`，放置于 `models/u2netp.onnx`。程序按 [cutout.py](backend/cutout.py) 中的 SHA-256 校验 | 明确报错 `model_unavailable` |
| SAM 3 GPU 融合 | 自行准备有使用权限的 [SAM 3](https://github.com/facebookresearch/sam3) 权重（`sam3.pt`）、独立环境（`local/sam3/env`）与符合 [sam3_worker.py](backend/sam3_worker.py) 约定的本机适配器（`local/sam3/sam3-native-adapter`） | 明确报错 `sam3_unavailable`，可切回轻量 CPU |
| 外置边缘/细根精修（可选） | 按对应模块约定放置 `models/rice_edge.npz` 或 `models/crop/` 下的权重文件 | 自动回退基础切割流程 |

> **开源内容说明**：公开仓库仅包含桌面应用源码、抠图接口、合成夹具与自动化测试。任何真实科研样本、已训练的外置权重、研究批处理脚本与本机适配器均未随仓库分发。不同模型配置下的输出会有差异。

---

## 已知边界与复核提示

- **单图合并前景**：当前每张输入图合并所有可见前景为一份透明图与掩膜，不做多株实例级拆分。
- **典型难点**：蓝底网格布、交叉细根、白根与白纸重叠、泥土遮挡、反光、吊牌绳与多株交叠仍可能导致漏抠或背景残留。
- **候选标签定位**：自动生成的掩膜仅作候选标签，不可直接作为科研真值；用于模型训练前请人工复核，并按株/批次划分数据集，避免近重复照片跨训练集与测试集泄露。

工作台常见复核原因标识：

| 标识 | 含义 |
| --- | --- |
| `check_whole_plant` | 常规提醒：请核对根须、叶尖与附着种子是否完整 |
| `complex_background` | 背景复杂，注意泥土、托盘与其他植株残留 |
| `sam3_empty` | SAM 3 未检出候选，当前显示轻量结果 |
| `sam3_disagreement` | SAM 3 与局部结果分歧，需仔细核对 |
| `no_green_anchor` | 未发现明确绿叶锚点，请对照原图核查主体 |
| `uncertain_coverage` | 前景面积占比异常（`< 0.05%` 或 `> 65%`），请仔细检查掩膜 |
| `possible_blur` | 图片疑似模糊，建议人工复核清晰度 |

---

## 测试

使用 Python 3.12 与支持内置测试运行器的 Node.js，在仓库根目录运行：

```powershell
.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests
node --test frontend/tests/*.test.mjs tests/desktop_contract.mjs
```

所有自动化测试均使用合成文件（未安装 `U²-NetP` 时，复杂背景用例验证缺失模型的错误提示行为）。分享日志或截图前，请先检查并脱敏本机文件名与路径信息。
