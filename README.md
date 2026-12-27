# 本地素材工作站 · Local Media Workstation

Windows 桌面工具。把照片或视频放入指定目录，工作站自动排队、检查重复、生成预览并记录待复核项。水稻苗模板可导出保留原画幅的透明 PNG 和二值掩膜，便于后续分割数据整理。

## 快速开始

准备 64 位 Windows、Python 3.12、WebView2 Runtime 和 .NET Framework 4.x 编译器。解压源码后在项目根目录打开 PowerShell。

```powershell
py -3.12 -m venv .venv
.venv/Scripts/python.exe -m pip install -r backend/requirements.txt
.\启动工作站.cmd
```

1. 选择两个独立、互不嵌套的目录作为输入和输出。建议用几张照片开始。
2. 选择图片、视频或水稻苗轻量 CPU 模板，应用目录与规则，开始监听。
3. 在复核页对照原图和结果。输出目录中的 .workstation 保存本地状态，保留该目录可恢复任务记录。

也可在命令行处理已写完的文件。请将示例路径改成本机路径。

```powershell
.venv/Scripts/python.exe -m backend once --input D:/Media/Inbox --output D:/Media/Results --profile photo
.venv/Scripts/python.exe -m backend status --output D:/Media/Results
```

## 能力与边界

| 场景 | 所需资源 |
| --- | --- |
| 图片、视频预览，内容哈希去重，任务复核 | 基础依赖。桌面模式无需启动 Node 服务 |
| 单色背景的幼苗抠图 | 轻量 CPU 模板，使用局部色差和连通区域 |
| 复杂背景 | 自行从 [rembg](https://github.com/danielgatis/rembg) 项目提供的资源获取兼容的 U²-NetP，放在 `models/u2netp.onnx`。程序按 [cutout.py](backend/cutout.py) 中的 SHA-256 校验，缺失或不匹配时会提示模型不可用 |
| SAM 3 | 仅提供可选接口。需要自行准备有使用权限的 [SAM 3](https://github.com/facebookresearch/sam3) 权重、GPU 环境与符合 [工作进程约定](backend/sam3_worker.py) 的本地适配器。基础安装不包含这些资源 |

依赖和模型准备好后可在本机处理，无需云端推理密钥。公开版仅包含桌面应用源码、合成夹具和测试。科研样本、已训练的外置权重、研究批处理脚本及本机适配器未随仓库分发。不同模型配置下结果会有差异。

一张输入对应一张合并前景。网格背景、交叉细根、吊牌绳和反光容易引起漏抠或残留。自动生成的掩膜只能用作候选标签，进入训练前应按用途检查，避免近重复图片跨训练集和测试集。

## 测试

使用 Python 3.12 与支持内置测试运行器的 Node.js，在仓库根目录运行以下命令。

```powershell
.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests
node --test frontend/tests/*.test.mjs tests/desktop_contract.mjs
```

测试使用合成文件。未安装 U²-NetP 时，复杂背景用例检查缺少模型的错误提示。请在分享日志前检查文件名和路径信息。
