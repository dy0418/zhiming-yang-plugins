# 视觉识别工作台（vision-studio）

ZCode 插件：在本机做目标物识别、文字识别（OCR）和人脸识别，用自己标注的数据训练自定义目标检测模型，并导出到端侧设备。全程本地运行，不需要 API Key，图片不上传。

## 能做什么

- 目标物识别：YOLO26 / YOLO11 / YOLOv8 预训练模型（认识 COCO 80 类），或自己训练的模型；图片、文件夹、视频，视频可跟踪计数
- 文字识别：图片、PDF、文件夹；中英日及拉丁语系混排，另可选韩文、阿拉伯文、俄文等
- 人脸：检测、两张照片 1:1 比对、本地人脸库 1:N 辨识
- 训练自定义检测模型：整理和检查标注数据集 → 后台训练（按轮次汇报进度，可取消和续训）→ 在验证集上评估 mAP 并给出诊断
- 端侧部署：导出 ONNX / OpenVINO / TorchScript 等，生成不依赖 Ultralytics 的推理脚本，自动做一致性验证和精度复测，附各平台步骤

## 第一次使用

安装后对话里说「识别一下这张图里有什么」之类的请求即可。插件第一次运行时需要装环境（约 1 GB 依赖，装在插件自己的数据目录里，不动系统 Python），Agent 会先说明再安装。有 NVIDIA 显卡并且要训练模型时，让它用 GPU 版（约 3 GB）。

需要 Python 3.11 或更新版本。没有的话插件会自动用 ZCode 自带的 Python。

## 配置

「设置 → 插件 → 视觉识别工作台」里可以调整，全部有默认值：

| 配置项 | 说明 |
| --- | --- |
| Python 路径 | 留空自动查找。填一个已有环境的 `python.exe` 可以直接复用它 |
| 插件自管环境 | 默认开：插件建独立环境。关掉后直接用上面填的环境，缺依赖时只提示 |
| 默认用 GPU | 开了以后安装环境时默认装 CUDA 版 PyTorch |
| pip 软件源 | 留空自动选择（中文界面默认清华镜像） |
| CPU 版 PyTorch 的下载源 | 留空用 pip 软件源；CPU 版 torch 下载很慢时填 PyTorch 官方的 CPU 源 |
| 模型下载镜像 | 预训练权重托管在 GitHub，连不上时用这些镜像前缀重试；下载后一律校验 SHA-256 |

## 工具

| 工具 | 作用 |
| --- | --- |
| `vision_status` | 查看环境、显卡、已缓存的模型、进行中的任务 |
| `vision_setup` | 安装或修复环境 |
| `vision_job` | 查看、等待、取消后台任务 |
| `detect_objects` | 目标物识别 |
| `read_text` | 文字识别（OCR） |
| `detect_faces` | 人脸检测 |
| `verify_face` | 人脸 1:1 比对 |
| `enroll_face` | 登记人脸（需要确认已获本人同意） |
| `recognize_faces` | 用本地人脸库辨识 |
| `forget_face` | 删除人脸登记 |
| `prepare_dataset` | 整理、检查、划分数据集 |
| `train_detector` | 训练检测模型 |
| `evaluate_detector` | 评估 mAP，逐类给出 AP、漏检和误检 |
| `export_model` | 导出部署格式并生成部署包 |
| `benchmark_model` | 本机测速 |

## 结构

```text
vision-studio/
├── .zcode-plugin/plugin.json     清单与配置项
├── .mcp.json                     MCP 服务声明（配置经环境变量注入）
├── requirements.txt              运行时依赖（Python）
├── mcp/
│   ├── server.mjs                stdio MCP 服务，零依赖，Node 20 及以上
│   └── lib/
│       ├── tools.mjs             十五个工具：参数校验、组装结果
│       ├── jobs.mjs              后台任务（落盘，服务重启后可接管）
│       ├── pyenv.mjs             查找 Python、建独立环境、装依赖
│       ├── assets.mjs            模型下载与 SHA-256 校验
│       ├── format.mjs            结果整理成给 Agent 看的文字
│       ├── fsx.mjs / text.mjs    路径规则与文本处理
│       └── pyrun.mjs             启动 Python 运行时
├── runtime/
│   ├── cli.py                    运行时入口：一次调用执行一条命令
│   ├── vision/                   识别、OCR、人脸、数据集、训练、评估、导出、测速
│   └── kit/yolo_infer.py         部署包里的独立推理脚本
├── skills/vision-studio/         技能说明与六份参考
└── test/                         自测
```

产物都在工作区：`vision-output/`（识别结果）、`vision-datasets/`（整理好的数据集）、`vision-runs/`（训练产物）、`vision-exports/`（导出的模型和部署包）。不会覆盖已有文件，重名时自动加序号。

## 自测

```bash
npm test
```

不依赖 Python 和网络：模型下载与校验、后台任务、参数校验、每个工具的成功路径、结果格式化（用真实运行结果做夹具）、文档与代码是否一致。

设置 `VISION_TEST_PYTHON=<装好依赖的 python.exe>` 后，`npm test` 还会跑 Python 运行时的单元测试（标注解析与划分、EXIF 方向、部署脚本的解码与 NMS、人脸库等）。

装好依赖的环境可以跑两个冒烟，都走真实的 stdio MCP 协议：

```bash
node test/smoke-real.mjs <装好依赖的 python.exe> <素材目录>   # 15 个工具端到端，27 项
node test/smoke-setup.mjs <素材目录>                         # 首次安装的真实路径（联网装约 1 GB）
node test/mutation.mjs [<python.exe>]                        # 逐个弄坏代码，确认测试抓得到
```

素材目录需要 `images/bus.jpg`、`images/发票.png`、`faces/`（A.jpg、A2.jpg、B/B.jpg）、`ds-flat/`（扁平的 YOLO 标注）等，冒烟文件开头有完整清单。两个冒烟跑完会删掉自己的临时目录，失败时保留现场并打印路径，加 `--keep` 可以一直保留。

## 说明

**联网**：只在安装环境（pip）和下载模型权重（GitHub 或其镜像）时联网。识别、训练、导出本身不联网。

**依赖**：运行时使用 Ultralytics（YOLO）、PyTorch、onnxruntime、OpenVINO、RapidOCR、pypdfium2 等，版本固定在 `requirements.txt`，2026-12-13 在 Windows + Python 3.12 上整体验证过。

**文件与命令**：会下载模型权重和 pip 包，创建独立的 Python 环境，并在工作区里写识别结果、数据集、训练产物和导出文件。人脸库存在插件数据目录，只含 128 维特征，不含照片。没有钩子（hooks）。

**授权**：Ultralytics 的代码、预训练权重和用它训练出的模型默认是 AGPL-3.0。闭源商用（含随设备出货）需要向 Ultralytics 购买企业授权，或开源整个项目。人脸模型（YuNet 为 MIT，SFace 为 Apache-2.0）和 RapidOCR 可商用。

**人脸**：人脸信息是敏感个人信息。登记和辨识真实的人之前要取得本人单独同意，不要用于当事人不知情的辨识；比对结果不含活体检测，不能单独用于放行或拒绝。法规要点见 `skills/vision-studio/references/face-guide.md`。

**平台**：本机（Windows）能直接导出 ONNX、OpenVINO、TorchScript；RKNN、CoreML、TensorRT、昇腾等格式需要相应的系统或工具链，插件会说明去哪里导。各平台步骤来自官方文档，除了标注「实测」的部分外没有逐一验证。

**还没验证的部分**：真实设备（Jetson、瑞芯微、手机等）上的部署；GPU 训练的实际耗时和显存占用（只验证了 CUDA 版 PyTorch 能在 GTX 1650 上运行）；手写体和非常规排版的识别效果。
