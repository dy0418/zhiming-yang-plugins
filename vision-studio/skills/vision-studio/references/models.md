# 预训练模型对照表

`detect_objects`、`train_detector` 的 `model`、`evaluate_detector`、`export_model`、`benchmark_model` 都可以用下面的名字引用预训练权重。第一次用到时自动下载（官方地址连不上会走镜像），下载后核对 SHA-256 才会使用。

## 三个模型族

都只认识 COCO 80 类。精度为 COCO 验证集上的 mAP50-95，延迟是官方公布的数字（640 输入），只能用来横向比较，本机实际速度以 `benchmark_model` 为准。

| 模型 | 精度 mAP50-95 | 参数量 | 权重大小 | CPU ONNX 延迟 | T4 TensorRT 延迟 |
| --- | --- | --- | --- | --- | --- |
| yolo26n | 40.9 | 2.4M | 5.3 MB | 38.9 ms | 1.7 ms |
| yolo26s | 48.6 | 9.5M | 19.5 MB | 87.2 ms | 2.5 ms |
| yolo26m | 53.1 | 20.4M | 42.2 MB | 220.0 ms | 4.7 ms |
| yolo26l | 55.0 | 24.8M | 50.7 MB | 286.2 ms | 6.2 ms |
| yolo26x | 57.5 | 55.7M | 113.2 MB | 525.8 ms | 11.8 ms |
| yolo11n | 39.5 | 2.6M | 5.4 MB | 56.1 ms | 1.5 ms |
| yolo11s | 47.0 | 9.4M | 18.4 MB | 90.0 ms | 2.5 ms |
| yolo11m | 51.5 | 20.1M | 38.8 MB | 183.2 ms | 4.7 ms |
| yolo11l | 53.4 | 25.3M | 49.0 MB | 238.6 ms | 6.2 ms |
| yolo11x | 54.7 | 56.9M | 109.3 MB | 462.8 ms | 11.3 ms |
| yolov8n | 37.3 | 3.2M | 6.3 MB | 80.4 ms | 0.99 ms |
| yolov8s | 44.9 | 11.2M | 21.5 MB | 128.4 ms | 1.20 ms |
| yolov8m | 50.2 | 25.9M | 49.7 MB | 234.7 ms | 1.83 ms |
| yolov8l | 52.9 | 43.7M | 83.7 MB | 375.2 ms | 2.39 ms |
| yolov8x | 53.9 | 68.2M | 130.6 MB | 479.1 ms | 3.53 ms |

后缀 n / s / m / l / x 从小到大。**默认用 `yolo26n`**：同样精度下比上一代更快，而且可以导出成免 NMS 的端到端模型，端侧部署最省事。

## 怎么选

| 场景 | 建议 |
| --- | --- |
| 一般图片识别、先看效果 | `yolo26n`，几毫秒到几十毫秒一张 |
| 小目标多、漏检明显、机器还不错 | `yolo26s`，同时把 `imgsz` 调到 960 或 1280 |
| 追求最高精度、不在意速度 | `yolo26m` / `l` / `x` |
| 目标芯片的工具链只认 YOLOv8 或 YOLO11 | 用对应族的最小型号起步（见 `deployment-guide.md`） |
| 训练自定义目标 | `yolo26n` 或 `yolo26s`。数据少（每类几百张）时大模型提升有限，先 `yolo26n` 跑通再比较 |

## 类别筛选

COCO 80 类的序号和名称如下。`detect_objects` 的 `classes` 可以写名称（`["person", "car"]`）也可以写序号（`[0, 2]`）。用户说「只找人」「有没有猫和狗」时先筛类别，结果更干净。

| 序号 | 名称 | 序号 | 名称 | 序号 | 名称 | 序号 | 名称 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | person 人 | 20 | elephant 象 | 40 | wine glass 酒杯 | 60 | dining table 餐桌 |
| 1 | bicycle 自行车 | 21 | bear 熊 | 41 | cup 杯子 | 61 | toilet 马桶 |
| 2 | car 汽车 | 22 | zebra 斑马 | 42 | fork 叉子 | 62 | tv 电视 |
| 3 | motorcycle 摩托车 | 23 | giraffe 长颈鹿 | 43 | knife 刀 | 63 | laptop 笔记本电脑 |
| 4 | airplane 飞机 | 24 | backpack 背包 | 44 | spoon 勺子 | 64 | mouse 鼠标 |
| 5 | bus 公交车 | 25 | umbrella 雨伞 | 45 | bowl 碗 | 65 | remote 遥控器 |
| 6 | train 列车 | 26 | handbag 手提包 | 46 | banana 香蕉 | 66 | keyboard 键盘 |
| 7 | truck 卡车 | 27 | tie 领带 | 47 | apple 苹果 | 67 | cell phone 手机 |
| 8 | boat 船 | 28 | suitcase 行李箱 | 48 | sandwich 三明治 | 68 | microwave 微波炉 |
| 9 | traffic light 红绿灯 | 29 | frisbee 飞盘 | 49 | orange 橙子 | 69 | oven 烤箱 |
| 10 | fire hydrant 消防栓 | 30 | skis 滑雪板（双板） | 50 | broccoli 西兰花 | 70 | toaster 烤面包机 |
| 11 | stop sign 停车标志 | 31 | snowboard 滑雪板（单板） | 51 | carrot 胡萝卜 | 71 | sink 水槽 |
| 12 | parking meter 停车计时器 | 32 | sports ball 球类 | 52 | hot dog 热狗 | 72 | refrigerator 冰箱 |
| 13 | bench 长椅 | 33 | kite 风筝 | 53 | pizza 披萨 | 73 | book 书 |
| 14 | dog 狗 | 34 | baseball bat 棒球棒 | 54 | donut 甜甜圈 | 74 | clock 时钟 |
| 15 | horse 马 | 35 | baseball glove 棒球手套 | 55 | cake 蛋糕 | 75 | vase 花瓶 |
| 16 | bird 鸟 | 36 | skateboard 滑板 | 56 | chair 椅子 | 76 | scissors 剪刀 |
| 17 | cat 猫 | 37 | surfboard 冲浪板 | 57 | couch 沙发 | 77 | teddy bear 玩偶熊 |
| 18 | sheep 羊 | 38 | tennis racket 网球拍 | 58 | potted plant 盆栽 | 78 | hair drier 吹风机 |
| 19 | cow 牛 | 39 | bottle 瓶子 | 59 | bed 床 | 79 | toothbrush 牙刷 |

容易混淆的几点：

- 「车」通常指 `car`；公交车、卡车、列车是单独的类别，用户说「车辆」时四类都要。
- `person` 只框整个人，不区分大人小孩、性别。
- 手机、笔记本电脑、键盘、鼠标各有独立类别，没有「电子产品」这种大类。
- 画面里存在但不在 80 类里的东西（比如安全帽、二维码、招牌上的字）不会被检出；文字用 `read_text`，其它目标需要自己训练。

## 授权

预训练权重和训练它们的 Ultralytics 代码都是 AGPL-3.0 授权。自己训练出的模型默认同样受 AGPL 约束：闭源商用（包括随设备出货）需要向 Ultralytics 购买企业授权，或者把整个项目开源并公开模型权重。个人学习、内部研究、开源项目不受影响。涉及商业部署时主动向用户说明。
