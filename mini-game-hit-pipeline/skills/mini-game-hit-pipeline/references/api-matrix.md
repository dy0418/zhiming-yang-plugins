# 三端接口对照与适配层写法

核对日期：2026-12-13。接口名以三家官方文档为准；标〔未核〕的，是这次没有在官方文档里读到确切写法的，适配层里一律按「运行时探测，没有就降级」处理。要补核时看文末的入口。

## 一、接口对照

| 能力 | 微信 `wx.` | 抖音 `tt.` | 支付宝 `my.` |
|---|---|---|---|
| 运行环境 | 没有 `window`、`document`；全局对象 `GameGlobal` | 同左，「只有 tt系列 API」 | 同左 |
| 上屏画布 | `createCanvas()`，首次调用得到上屏画布〔核〕 | 同左〔核〕 | 〔未核〕 |
| 窗口信息 | `getWindowInfo()`（2.20.1 起）或 `getSystemInfoSync()`〔核〕 | `getSystemInfo`〔核·API 概览〕 | 〔未核〕 |
| 触摸 | `onTouchStart` / `onTouchMove` / `onTouchEnd`〔核〕 | 另有 `onTouchCancel`〔核〕 | 〔未核〕 |
| 前后台 | `onShow` / `onHide`〔核〕 | 生命周期 `OnShow` / `OnHide`〔核〕 | `onShow`〔核〕；`onHide`〔未核〕 |
| 启动参数 | `getLaunchOptionsSync().query`〔核〕 | `GetLaunchOptionsSync`〔核〕 | `getLaunchOptionsSync`〔核〕 |
| 本地存储 | `setStorageSync(key, data)`、`getStorageSync(key)`〔核〕 | 〔未核〕API 概览里没有核到 | `setStorageSync` 存在〔核〕，参数写法〔未核〕 |
| 网络 | `request`〔核〕 | `request`〔核〕 | 〔未核〕 |
| 登录 | `login` → `res.code`，有效期五分钟、只能用一次，由服务端换登录态〔核〕 | `login`、`checkSession`〔核·API 概览〕 | `getAuthCode({ scopes: "auth_base" })` → `res.authCode`，走法不同〔核〕 |
| 激励视频 | `createRewardedVideoAd({ adUnitId })`，全局单例；`show()` 返回 Promise；`onClose` 看 `res.isEnded`；失败时 `load()` 后重试〔核〕 | `createRewardedVideoAd`〔核·API 概览〕 | `createRewardedAd`，视频填充不足时返回信息流广告〔核〕 |
| 插屏 | `createInterstitialAd({ adUnitId })`，每次都是新实例〔核〕 | `createInterstitialAd`〔核·API 概览〕 | 有插屏广告类型〔核〕，接口名〔未核〕 |
| Banner | `createBannerAd` | `createBannerAd`〔核·API 概览〕 | `createBannerAd`，要传 `style`〔核〕 |
| 主动分享 | `shareAppMessage({ title, query, imageUrl })`，卡片图 5:4〔核〕 | `shareAppMessage`〔核·API 概览〕 | `showSharePanel`〔核·接口存在〕，参数〔未核〕 |
| 右上角转发 | `showShareMenu({ menus: ["shareAppMessage"] })` + `onShareAppMessage`〔核〕 | `showShareMenu` + `onShareAppMessage`〔核·API 概览〕 | `onShareAppMessage`〔核·接口存在〕；`showShareMenu`〔未核〕 |
| 埋点 | `reportEvent(eventId, data)`，事件要先在管理后台建好，2.14.4 起〔核〕 | `reportAnalytics`〔核·API 概览〕 | 〔未核〕；另有直玩相关的 `gameBiz.report*` 系列〔核〕 |
| 支付 | `requestMidasPayment`，2.19.2 起〔核〕 | 安卓 `requestGamePayment`，iOS `openAwemeCustomerService`〔核〕 | 安卓小游戏内购和 iOS 平台虚拟币是两套接口〔核〕，接口名〔未核〕 |
| 震动 | `vibrateShort` | `vibrate`〔核·API 概览〕 | 〔未核〕 |
| 保持亮屏 | `setKeepScreenOn`〔核〕 | `setKeepScreenOn`〔核·API 概览〕 | 〔未核〕 |
| 好友关系链 | `getFriendCloudStorage` 等只能在开放数据域里调；`setUserCloudStorage` 主域可调〔核〕 | 有开放数据域〔核〕 | 〔未核〕 |
| 游戏圈、侧边栏 | `createPageManager` 打开游戏圈〔核〕 | `navigateToScene`（侧边栏）〔核·API 概览〕；减免版内购分成要求「首页侧边栏复访能力平均DAU渗透率≥15%」〔核〕 | `createGameClubButton`、`getGameClubData`〔核·链接存在〕 |

抖音的接口名在文档里写成 `TT.Login` 这样的形式，实际调用是小写开头的 `tt.login`。

## 二、适配层怎么写

脚手架生成的 `src/platform.js` 就是按下面这几条写的，换项目时照着来：

1. **业务代码不直接写 `wx.`、`tt.`、`my.`。** 三端接口名不一样（激励视频在支付宝叫 `createRewardedAd`，分享叫 `showSharePanel`，登录叫 `getAuthCode`），差异全部收在适配层一个文件里。
2. **没核到的接口按运行时探测。** 先看 `typeof host.xxx === "function"`，没有就降级：没有广告接口就让「看视频」按钮不出现，没有分享接口就提示不支持，不能让游戏崩。
3. **广告组件是单例的，监听只挂一次。** 微信的激励视频「是一个单例」，每调用一次 `show` 都去 `onClose` 注册一遍，回调会越积越多。
4. **奖励只看 `isEnded`。** 基础库 2.1.0 起关闭按钮常驻，用户可能没看完就关，`res.isEnded` 为 false 时不发奖励。
5. **分享只在用户点击时调用，而且不发奖励。** 用利益换分享会被判诱导分享（见 `compliance.md`）。
6. **帧循环用自己的时钟。** 动画帧回调带的时间戳相对页面加载，和 `Date.now()` 不是一个口径，混用会算出负的时间差。
7. **用 CommonJS。** `module.exports` 暴露接口，`require("./x.js")` 引用；不要直接 `require` npm 包（「小程序目前不支持直接引入 node_modules」，要把代码拷进项目）。
8. **不碰浏览器的东西。** 没有 `window`、`document`、`localStorage`；不用 `eval` 和 `new Function`。真要复用网页代码，在适配层里自己模拟。
9. **首包只放首屏要用的东西。** 主包上限 4 M；官方的说法是 4 秒内加载完能少流失约三成玩家，首屏资源不要从远程取。微信可以再分包到合计 30 M，抖音和支付宝合计 20 M。

## 三、真机上要逐项验收的

静态检查和无头自测都覆盖不到这些，上传前每一端都要在真机上过一遍：

- 冷启动和热启动的耗时；切到后台再回来，对局是否正确暂停和恢复。
- 激励视频：能拉到、看完发奖励、中途关不发、拉不到时按钮的状态、当天的观看次数上限。
- 插屏：节流规则、关闭后回到游戏。
- 分享：右上角菜单的转发、游戏内按钮转发、从分享卡片进入时读到的启动参数。
- 登录：拿到 code 或授权码，服务端能换到登录态；未授权时的表现。
- 支付：安卓和 iOS 走的不是同一条路，分别验；支付被中断和退款的处理。
- 弱网和断网：第一次请求失败时游戏还能不能玩。

## 去哪里补核

- 微信：`developers.weixin.qq.com/minigame/dev/api/`，页面网址后加 `.md` 可读原文。
- 抖音：`developer.open-douyin.com/docs/resource/zh-CN/mini-game/develop/api/`（API 概览，要用浏览器打开）。
- 支付宝：`opendocs.alipay.com/mini-game` 文档指引里的「API」「广告」「虚拟支付」。
