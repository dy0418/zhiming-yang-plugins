# 端侧部署指南

把训练好的检测模型放到目标设备上运行。流程：

1. `evaluate_detector` 确认原始权重的精度，作为基准。
2. 按目标设备选格式（见下表）。
3. `export_model` 导出。量化导出必须给 `data`（校准集）；给了 `data` 会自动复测精度。
4. 看返回的**一致性验证**和**精度复测**结果。
5. 把部署包拷到目标设备，用 `yolo_infer.py` 跑真实图片，核对结果并实测延迟。

## 按目标设备选格式

| 目标设备 | 格式 | 在哪里导出 | 设备上的运行时 |
| --- | --- | --- | --- |
| 通用 / 先导一份备用 / 其它工具链的输入 | `onnx` | 本机 | onnxruntime；也是下面多数平台转换工具的输入 |
| Intel CPU、核显、NPU（工控机、迷你主机） | `openvino` | 本机 | OpenVINO Runtime |
| NVIDIA 显卡、Jetson | `engine`（TensorRT） | 有 NVIDIA 显卡的环境；Jetson 上导出最稳妥 | TensorRT |
| 瑞芯微 RK3588 / RK3576 / RV1106 | `rknn` | Linux x86-64，Python 3.12 及以下 | RKNPU 运行时 |
| 华为昇腾 310 / 310B / 310P | `ascend` | 装了 CANN 工具包的环境（通常是 Linux） | AscendCL |
| 安卓、ARM CPU | `ncnn`，或 `litert`（TensorFlow Lite） | 需要相应的工具包；`litert` 只支持 Linux x86-64 和 macOS | NCNN；LiteRT |
| iPhone、iPad、Mac | `coreml` | macOS 或 Linux x86-64，不支持 Windows | Core ML |
| 索尼 IMX500（树莓派 AI Camera） | `imx` | Linux；只支持 YOLOv8n 和 YOLO11n | IMX500 固件 |
| 意法半导体 STM32N6 | `stedgeai` | 本机（导出 ONNX，再用 ST 的工具编译） | ST Edge AI |
| Google Coral Edge TPU | `edgetpu` | Linux x86-64 | LiteRT |
| PyTorch / LibTorch（C++） | `torchscript` | 本机 | TorchScript |

本机（Windows）**实测**能导出的：`onnx`、`openvino`（fp32 / fp16 / int8）、`torchscript`、`stedgeai`。其它格式本机缺少对应的工具链，`export_model` 会直接说明需要什么环境，不会去尝试：

| 格式 | 本机的实际情况 |
| --- | --- |
| `engine` | 需要 CUDA 版 PyTorch（`vision_setup(gpu=true)`）和 tensorrt；没有显卡时报「只能在有 NVIDIA 显卡的环境里导出」 |
| `rknn`、`coreml`、`litert`、`edgetpu`、`imx`、`hailo`、`axelera` 等 | 库要求 Linux 或 macOS |
| `ascend` | 需要 CANN 工具包的 `atc` 命令 |
| `ncnn`、`mnn`、`executorch`、`saved_model` 等 | 需要额外安装对应的包 |
| `qnn` | 在 Windows 上会卡住，不要强行尝试；在 Linux 上做 |

这些格式的做法：在本机先 `export_model(format="onnx")`，再到满足条件的环境里按官方文档转换。各格式的要求和命令见官方文档 <https://docs.ultralytics.com/modes/export/>（这是 Ultralytics 的文档，内容和命令以它为准，本插件没有逐一验证）。`force=true` 可以强行让本机尝试，仅在你确认环境已经装好时使用。

## 常用导出写法

```text
export_model(model=权重, format="onnx")                                        通用：先导一份，也是其它工具链的输入
export_model(model=权重, format="onnx", nms="false")                           YOLO26 的端到端输出，设备端免 NMS
export_model(model=权重, format="openvino", quantize="fp16")                   Intel 设备
export_model(model=权重, format="openvino", quantize="int8", data=data.yaml)   Intel 设备，INT8 量化
export_model(model=权重, format="torchscript")                                 PyTorch / LibTorch
export_model(model=权重, format="stedgeai")                                    STM32N6
export_model(model=权重, format="engine", quantize="fp16")                     NVIDIA / Jetson（在 GPU 环境里导）
export_model(model=权重, format="rknn", name="rk3588", quantize="int8", data=data.yaml)   瑞芯微（Linux 上）
export_model(model=权重, format="ascend", name="Ascend310B4")                  昇腾（装了 CANN 的环境）
export_model(model=权重, format="coreml")                                      iOS（macOS / Linux 上）
export_model(model=权重, format="litert")                                      安卓 / 树莓派（Linux / macOS 上）
```

## 部署包

导出目录里有：

| 文件 | 用途 |
| --- | --- |
| 导出的模型（如 `best.onnx`，或 OpenVINO 的 `best.xml` + `best.bin`） | 模型本体 |
| `yolo_infer.py` | 独立的推理示例，**不依赖 Ultralytics**，只需要 `numpy`、`opencv-python`、`onnxruntime`（OpenVINO 模型另需 `openvino`） |
| `labels.txt` | 类别名，每行一个，行号就是类别序号 |
| `requirements.txt` | 部署包的依赖 |
| `README.md` | 这次导出的说明：模型输入输出、精度、验证结果、上线前要做的事 |
| `result.json` | 完整的导出记录 |

在设备上：

```bash
pip install -r requirements.txt
python yolo_infer.py best.onnx 图片.jpg --out 结果.jpg --conf 0.25
python yolo_infer.py best.onnx 图片.jpg --runs 50          # 测纯推理延迟
python yolo_infer.py best_int8_openvino_model 图片.jpg       # OpenVINO 传目录或其中的 .xml
```

`--threads 4` 可以调计算线程数。在一台 8 核笔记本上实测，线程数从默认调到 4–8 能让 nano 模型的前向从约 35 ms 降到 26–33 ms，开满 16 个逻辑核反而退到 71 ms；每台设备的最优值不同，逐个试。

`yolo_infer.py` 可以直接当项目的推理模块用：`Model(path)`、`detect(model, image)` 返回原图坐标下的框、置信度、类别序号。把它接到摄像头或视频流上就是完整的检测服务。

## ONNX 的三种输出布局

导出时 `nms` 参数决定模型输出什么，`yolo_infer.py` 会按形状自动识别，自己写后处理时要分清：

| `nms` | 输出形状 | 每一行的含义 | 设备端还要做什么 |
| --- | --- | --- | --- |
| 不传（默认） | `[1, 4+类别数, N]`，如 `[1, 84, 8400]` | 每列一个候选：中心 x、中心 y、宽、高（像素），再是每个类别的分数 | 转置、按最大类别分数筛阈值、把中心点宽高换成左上右下、**做 NMS** |
| `false` | `[1, M, 6]`，如 `[1, 1000, 6]` | 左上 x、左上 y、右下 x、右下 y、置信度、类别序号 | 只按置信度筛选，**不需要 NMS** |
| `true` | `[1, M, 6]` | 同上，多余的位置全是 0 | 只按置信度筛选（阈值已经固化在模型里） |

- `nms=false` 是 YOLO26 的端到端输出，部署最简单，但精度略低于默认输出；训练不充分时差距更明显，导出后一定要看精度复测。
- `nms=true` 把置信度阈值和 NMS 固化进了模型，事后改不了阈值，要改就重新导出。这种模型不适合用来量 mAP。
- 输入统一是 RGB、0–1、`[batch, 3, 高, 宽]`。预处理是等比缩放加补边（补 114 灰），`yolo_infer.py` 里的 `letterbox` 和结果坐标还原要与训练一致。

两种细节：

- **固定尺寸和动态尺寸**：默认导出固定输入（如 640×640），推理时图片补成正方形；`dynamic=true` 允许输入尺寸变化。PyTorch 的 `.pt` 默认按矩形推理（按图片长宽比补最少的边），所以识别 `.pt` 和识别固定尺寸导出模型的结果会有差别，输入尺寸很小时差别更大。实测：让 `.pt` 也用方形输入后，它与固定尺寸 ONNX 的输出逐个数字相同，说明导出本身没有损失，差别只来自输入方式。`export_model` 的一致性验证就是按同样的输入方式比的。多数端侧平台要求固定尺寸。
- **ST Edge AI** 导出的坐标是 0–1 的比例而不是像素，`yolo_infer.py` 已处理。

## 量化

| `quantize` | 体积 | 精度 | 要求 |
| --- | --- | --- | --- |
| `fp32` | 基准 | 基准 | 无 |
| `fp16` | 约一半 | 实测变化在 0.001 以内 | 多数 NVIDIA、Intel 设备支持 |
| `int8` | 约四分之一 | 取决于校准集，可能有明显下降 | **必须给 `data`**，并在验证集上复测 |

- INT8 用 `data` 指向的数据集的验证集图片做校准。训练库建议不少于 300 张，而且要是真实场景的图片。校准集太小或与实际画面分布不同，精度会掉得很厉害。
- 不给 `data` 时导出工具会直接拦下：否则训练库会自己联网下载一个通用数据集来校准，与你的场景无关。
- 导出后看 `accuracy` 里导出前后的 mAP 变化。下降超过 0.02 就要逐类看是哪个类变差了，再换校准集或退回 `fp16`。
- 量化后一定用 `detect_objects` 跑几张真实图片看看，mAP 看不出所有问题。

## 各平台要点

标「实测」的是在这台 Windows 机器上验证过的；标「文档」的来自官方文档，本插件没有验证，动手前请对照原文。

**OpenVINO（Intel）**：实测可导出 fp32、fp16、int8，导出的是一个目录（`.xml` + `.bin` + `metadata.yaml`）。部署包脚本直接支持。文档：`pip install "ultralytics[export-openvino]"`；NPU 上只支持 batch 1 和固定尺寸。

**TensorRT（NVIDIA / Jetson）**：文档：在目标设备上导出（`.engine` 与生成它的 GPU 型号绑定，换设备要重新生成）；FP16 用 `quantize="fp16"`，INT8 用 `quantize="int8"` 并给 `data`；JetPack 6.1 需要先装与 JetPack 配套的 torch、tensorrt 轮子，详见 <https://docs.ultralytics.com/guides/nvidia-jetson/>。

**瑞芯微 RKNN**：文档：`export_model(format="rknn", name="rk3588")`（`name` 选芯片：rk3588、rk3576、rk3566、rk3568、rv1106 等）；导出环境是 Linux x86-64、Python 3.12 及以下；INT8 要给 `data`；设备上用 RKNPU 运行时。瑞芯微官方示例库 <https://github.com/airockchip/rknn_model_zoo> 用的是针对 NPU 优化过的模型（输出按尺度拆开，检测头的解码放在 CPU 上做），转换参数是 `mean_values=[[0,0,0]]`、`std_values=[[255,255,255]]`，预处理补边的颜色是黑色而不是灰色。RV1103、RV1106 只支持 INT8。每个 `.rknn` 只对应一种芯片。

**昇腾**：文档：`export_model(format="ascend", name="Ascend310B4")`，只支持 FP16，需要 CANN 的 `atc`；ATC 可以在 CPU 上编译，不需要 NPU。

**安卓**：文档：NCNN 适合 ARM CPU，`export_model(format="ncnn")` 需要 `ncnn` 和 `pnnx`，只支持 FP16；或用 `litert`（在 Linux x86-64 / macOS 上导出）。NCNN 的官方安卓示例：<https://github.com/nihui/ncnn-android-yolov8>。

**iOS / macOS**：文档：`export_model(format="coreml")`，在 macOS 或 Linux 上导出；INT8 是只量化权重的方式，不需要校准数据。Ultralytics 官方示例应用：<https://github.com/ultralytics/yolo-ios-app>。

## 上线前检查清单

- 一致性验证通过（部署包脚本与训练库对同一导出模型的结果逐框一致）。
- 精度复测的变化可以接受，逐类看过。
- 部署包脚本在**真实图片**上的结果与训练库一致（样例图上的目标太少时，工具会提示比对不充分）。
- 在目标设备上实测了延迟、内存和发热，而不只是本机数字。
- 确认过授权：AGPL-3.0 的模型闭源商用需要 Ultralytics 企业授权，或开源整个项目。
