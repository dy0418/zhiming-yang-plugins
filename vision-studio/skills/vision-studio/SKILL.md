---
name: vision-studio
description: 视觉识别工作台。用户想识别图片、文件夹或视频里有什么东西（人、车、动物、手机等），提取图片或 PDF 里的文字（OCR、票据、截图、扫描件、招牌），检测人脸、比对两张照片是不是同一个人、用本地人脸库认人，或者要训练一个能检测自定义目标的模型（安全帽、缺陷、车型、工件等）、整理和检查标注数据集、评估检测模型精度、把模型导出到端侧设备（ONNX、OpenVINO、Jetson、瑞芯微 RKNN、昇腾、安卓、iOS 等）时使用。全程在本机运行，不需要 API Key。
---

# 视觉识别工作台

本机完成识别、训练和部署导出，图片不离开这台电脑。15 个工具按四组排列：

| 要做的事 | 工具 |
| --- | --- |
| 环境与任务 | `vision_status`、`vision_setup`、`vision_job` |
| 目标物识别 | `detect_objects` |
| 文字识别（OCR） | `read_text` |
| 人脸 | `detect_faces`、`verify_face`、`enroll_face`、`recognize_faces`、`forget_face` |
| 自定义检测模型 | `prepare_dataset` → `train_detector` → `evaluate_detector` |
| 端侧部署 | `export_model`、`benchmark_model` |

## 先做的事

1. **调用 `vision_status`**。环境没就绪时，先向用户说明「要下载约 1 GB 依赖、装进插件自己的独立环境，不动系统 Python」，再调用 `vision_setup`（有 NVIDIA 显卡且要训练时传 `gpu=true`，约 3 GB）。装环境是后台任务，用 `vision_job` 等结果。
2. **确认输入在工作区里**。路径相对工作区解析；工作区外的文件可以读，但结果只能写进工作区。输入不在工作区时，请用户把它放进来或告知完整路径。
3. **看图，不要只看数字**。标注预览图、识别结果图都可以用读图工具打开：框的位置对不对、类别名对不对，只有看了才知道。

## 各类请求怎么走

**识别图里有什么** → `detect_objects`。预训练模型认识 COCO 80 类（人、车、动物、电子产品、家具等，完整列表见 `references/models.md`）。只找某几类用 `classes`。视频默认整段逐帧，先用 `max_seconds` 或 `sample_fps` 控制量；要数「一共出现了几个目标」用 `track=true`。目标很小、漏检多时调大 `imgsz`、调低 `conf`。

**提取文字** → `read_text`。中文、英文、日文和拉丁语系不需要指定语言；其它文字用 `lang`。识别不准时按 `references/ocr-guide.md` 调整（放大、裁剪、调 `det_side_len`）。用户要「把票据整理成表格」这类结构化任务：先 `read_text` 拿到文字，再自己整理，并标出置信度低的字段让用户核对。

**人脸**：
- 只找画面里的人脸 → `detect_faces`。
- 两张照片是不是同一人 → `verify_face`。
- 认出画面里的人是谁 → 先 `enroll_face` 登记（每人 3–10 张清晰正面照），再 `recognize_faces`。
- **登记前必须向用户确认已获得本人单独同意**（未成年还需监护人同意）并说明用途，确认后才传 `authorized=true`。不要在当事人不知情的情况下登记或辨识，不要用于人群监控。调用前读 `references/face-guide.md`。

**训练自己的检测模型**：
1. `prepare_dataset` 整理数据集，然后**打开预览图检查标注**。有错误先让用户修标注，不要带着错标注训练。
2. 向用户确认起点模型、轮数和预计耗时后再 `train_detector`。训练是后台任务，会立即返回 `job_id`。
3. `vision_job(job_id, wait=300)` 查进度；结束后阅读诊断意见，必要时按 `references/training-guide.md` 调整后重训。
4. `evaluate_detector` 在验证集上评估，逐类看 AP、漏检和误检。
5. 用返回的 `best.pt` 路径调用 `detect_objects` 做识别。

**部署到设备**：先读 `references/deployment-guide.md`，按目标平台选格式。`export_model` 会生成部署包（推理脚本、类别表、说明）并自动做一致性验证；给了 `data` 还会复测精度。量化（int8）后必须复测。其它芯片平台本机导不了时，工具会说明去哪里导。

## 后台任务

识别文件夹、训练、导出、装环境都可能超过等待时间，这时工具返回 `job_id` 而不是结果。用 `vision_job(job_id=…, wait=120)` 继续等；`action=logs` 看日志；`action=cancel` 取消。任务落盘保存，对话中断后在新任务里不带参数调用 `vision_job` 就能找回。**不要因为没拿到结果就重复发起同样的任务。**

训练中断后用 `train_detector(resume=true, name=<训练目录名>)` 接着训；已经训练完成的目录不能续训（工具会拒绝），想继续提升就在 `best.pt` 基础上开一轮新的训练。

## 输出位置

| 目录 | 内容 |
| --- | --- |
| `vision-output/` | 每次识别的结果：`result.json`、标注图、裁剪的目标小图、OCR 文本、评估的混淆矩阵 |
| `vision-datasets/<名字>/` | 整理好的数据集、`data.yaml`、体检报告、标注预览图 |
| `vision-runs/<名字>/` | 训练产物：`weights/best.pt`、训练曲线、混淆矩阵、`result.json` |
| `vision-exports/<模型-格式>/` | 导出的模型、`yolo_infer.py`、`labels.txt`、`README.md` |

回复用户时给出这些文件的链接，并用一两句话说明结论。只列前面的明细，完整内容指向 `result.json`。

## 多步任务结束时

训练加部署这类多步任务，除了各步的产物，还要在工作区写一份简短的 Markdown 总结（建议 `vision-runs/<训练名>/报告.md`）：数据概况、训练设置、指标表（含每个类别的 AP）、导出格式与精度变化、产物位置、部署步骤和还没验证的部分。数字一律取自工具返回的结果，不要凭印象填写。

## 必须说明的限制

- 预训练模型只认识 COCO 80 类；别的目标（安全帽、缺陷、特定零件）需要自己训练。
- 人脸比对没有活体检测，相似度低不等于「确定不是某人」；不要单独用它做自动放行或拒绝。
- 用 Ultralytics 训练出的模型默认是 AGPL-3.0 授权：闭源商用（含随设备出货）需要向 Ultralytics 购买企业授权，或开源整个项目。涉及商业部署时主动提醒用户。
- 本机的测速数字不代表目标设备，上线前要在设备上实测。

## 参考资料

- `references/models.md`：预训练模型对照表、COCO 80 类、类别筛选写法
- `references/ocr-guide.md`：识别不准时的处理办法
- `references/face-guide.md`：阈值与图片要求、适用边界、法规要求
- `references/data-and-annotation.md`：怎么准备和标注数据、标注工具、数据集体检
- `references/training-guide.md`：模型选择、训练参数、读懂指标、诊断与调参
- `references/deployment-guide.md`：各平台导出格式、转换步骤、量化、部署包用法
