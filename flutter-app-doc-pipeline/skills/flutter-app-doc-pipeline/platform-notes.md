# 三端约束

默认三端：iOS（`ios`）、Android（`android`）、HarmonyOS（`ohos`）。`ohos` 表示鸿蒙 / OpenHarmony 应用，不是 Android 兼容层的别名。

## 代码

- 业务规则写在 Dart 共享层。平台差异收口在适配层。
- HarmonyOS 使用项目选定的 Flutter OHOS 嵌入。不要假设它与官方 Flutter stable 的引擎、渲染后端、插件实现相同。版本以环境检查的实测为准。
- 每个 pub 插件登记三端实现：有、没有、用什么替代。没有 OHOS 实现的插件不能在架构里写成三端可用。
- 平台通道要写清 Dart 侧和宿主侧。宿主侧分别是 Swift/ObjC、Kotlin/Java、ArkTS。

## 交互

- iOS：边缘滑动返回，导航栏在上。
- Android：系统返回和预测性返回。
- HarmonyOS：按项目目标系统的手势返回，并写明应用内返回是否与系统手势一致。
- 三端行为一致时写「三端一致」。不一致就分端写预期，不要只写其中一端。

## 权限、隐私、标识

- 权限按端记录系统权限名、用途文案、拒绝后的降级。上架检查引用需求里的同一张表。
- 第三方 SDK 清单只在需求文档维护一份，上架文档引用，不另起一份。
- 应用标识锁定三个值：iOS Bundle ID、Android applicationId、HarmonyOS bundleName。确定后全局沿用。

## 构建与分发

- iOS 产物走 App Store Connect。Android 先确认渠道：国内商店（应用宝、华为、小米、OPPO、vivo）还是 Google Play，或两者都要。只在文档规范里声明一次。
- HarmonyOS 产物名称和构建命令以环境检查实测为准。未跑通前写【待确认】，不要发明一条构建命令。
- 签名材料不进文档。

## 规则会变的内容

截图像素、隐私问答、目标系统版本、备案和软著是否必交，写核对日期和官方链接。过期规格不要写进成品。
