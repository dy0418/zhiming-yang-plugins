// 无头自测：用三端的假宿主把主流程各跑一遍——开始、对局、结算、看广告复活、再来一局的插屏节流、分享、存档、切后台暂停、登录和埋点。
// 不需要开发者工具、手机和网络。运行：node test/run.js
const { boot, HEALTH_NOTICE } = require("../src/main.js");

const tick = (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));
const passed = [];
const failures = [];
const check = (label, ok, detail) => (ok ? passed.push(label) : failures.push(`${label}${detail ? `：${detail}` : ""}`));

// 什么都不画、只记下调用顺序的画布
function fakeCanvas() {
  const calls = [];
  const ctx = new Proxy(
    {},
    {
      get(target, key) {
        if (key === "measureText") return (text) => ({ width: String(text).length * 12 });
        if (key in target) return target[key];
        return (...args) => {
          calls.push([key, args]);
        };
      },
      set(target, key, value) {
        target[key] = value;
        return true;
      },
    },
  );
  return { width: 375, height: 667, getContext: () => ctx, calls };
}

// 三端的假宿主：接口名按各家的官方文档来，支付宝特意只支持对象式的存储写法
function makeHost(kind) {
  const store = {};
  const canvases = [];
  const calls = { report: [], share: [], rewardedCreate: 0, rewardedShow: 0, interstitialCreate: 0, interstitialShow: 0, login: 0, getAuthCode: 0, showShareMenu: 0 };
  const listeners = { touch: {}, hide: [] };
  const rewardedHandlers = { close: [], error: [] };
  const rewarded = {
    onLoad() {},
    onError(listener) {
      rewardedHandlers.error.push(listener);
    },
    onClose(listener) {
      rewardedHandlers.close.push(listener);
    },
    show() {
      calls.rewardedShow += 1;
      return Promise.resolve().then(() => rewardedHandlers.close.forEach((listener) => listener({ isEnded: calls.rewardedEnded !== false })));
    },
  };
  const host = {
    createCanvas() {
      const canvas = fakeCanvas();
      canvases.push(canvas);
      return canvas;
    },
    getWindowInfo: () => ({ windowWidth: 375, windowHeight: 667, pixelRatio: 2 }),
    onTouchStart: (listener) => (listeners.touch.start = listener),
    onTouchMove: (listener) => (listeners.touch.move = listener),
    onTouchEnd: (listener) => (listeners.touch.end = listener),
    onShow: () => {},
    onHide: (listener) => listeners.hide.push(listener),
    getLaunchOptionsSync: () => ({ query: { challenger: "88" }, scene: 1007 }),
    request: (options) => setTimeout(() => options.success({ statusCode: 200, data: { ok: true } }), 5),
    vibrateShort: () => {},
  };
  const interstitial = () => {
    const close = [];
    return {
      onClose(listener) {
        close.push(listener);
      },
      onError() {},
      show() {
        calls.interstitialShow += 1;
        return Promise.resolve().then(() => close.forEach((listener) => listener()));
      },
    };
  };
  if (kind === "alipay") {
    host.setStorageSync = (arg) => {
      if (typeof arg === "string") throw new Error("只支持对象式写法");
      store[arg.key] = arg.data;
    };
    host.getStorageSync = (arg) => {
      if (typeof arg === "string") throw new Error("只支持对象式写法");
      return store[arg.key] === undefined ? "" : store[arg.key];
    };
    host.getAuthCode = (options) => {
      calls.getAuthCode += 1;
      setTimeout(() => options.success({ authCode: "auth-alipay" }), 5);
    };
    host.createRewardedAd = (options) => {
      calls.rewardedCreate += 1;
      calls.rewardedUnit = options.adUnitId;
      calls.rewardedParams = options;
      return rewarded;
    };
    host.showSharePanel = (options) => {
      calls.share.push(options);
      setTimeout(() => options.success && options.success(), 5);
    };
    host.onShareAppMessage = () => {};
  } else {
    host.setStorageSync = (key, data) => {
      store[key] = data;
    };
    host.getStorageSync = (key) => (key in store ? store[key] : "");
    host.login = (options) => {
      calls.login += 1;
      setTimeout(() => options.success({ code: `code-${kind}` }), 5);
    };
    host.reportEvent = (name, data) => calls.report.push([name, data]);
    host.reportAnalytics = (name, data) => calls.report.push([name, data]);
    host.createRewardedVideoAd = (options) => {
      calls.rewardedCreate += 1;
      calls.rewardedUnit = options.adUnitId;
      calls.rewardedParams = options;
      return rewarded;
    };
    host.createInterstitialAd = () => {
      calls.interstitialCreate += 1;
      return interstitial();
    };
    host.shareAppMessage = (options) => {
      calls.share.push(options);
      setTimeout(() => options.success && options.success(), 5);
    };
    host.showShareMenu = () => {
      calls.showShareMenu += 1;
    };
    host.onShareAppMessage = () => {};
  }
  return { host, calls, store, listeners, canvases };
}

const touch = (listeners, type, x, y) => listeners.touch[type]({ touches: type === "end" ? [] : [{ clientX: x, clientY: y }], changedTouches: [{ clientX: x, clientY: y }] });
const center = (rect) => [rect.x + rect.width / 2, rect.y + rect.height / 2];
const ui_reviveUsed = (app) => app.ui.reviveUsed;
const tapButton = (listeners, rect) => {
  const [x, y] = center(rect);
  touch(listeners, "start", x, y);
  touch(listeners, "end", x, y);
};
const knockOut = (app, lives) => {
  for (let index = 0; index < lives; index += 1) {
    app.game.state.shield = 0;
    app.game.hit();
  }
};

const config = {
  name: "测试游戏",
  appids: {},
  adUnits: {
    wechat: { rewarded: "wx-rewarded", interstitial: "wx-interstitial" },
    douyin: { rewarded: "tt-rewarded", interstitial: "tt-interstitial" },
    alipay: { rewarded: "my-rewarded", interstitial: "my-interstitial" },
  },
  interstitialEveryRounds: 3,
  apiBase: "",
  share: { title: "来玩", query: "" },
  legal: { isbn: "ISBN 978-7-0000-0000-0", softwareCopyright: "软著登字第 0000000 号", ageRating: "8+" },
  rewardedFallbackShare: false,
};

async function run(kind, globalName) {
  const mock = makeHost(kind);
  globalThis[globalName] = mock.host;
  const app = boot({ config });
  const label = (text) => `${kind}：${text}`;

  check(label("启动后停在开始页"), app.ui.screen === "ready" && !!app.buttons().start, app.ui.screen);
  check(label("读到启动参数里的挑战分数"), app.ui.challenger === 88, String(app.ui.challenger));
  const drawn = mock.canvases[0].calls.filter(([name]) => name === "fillText").map(([, args]) => String(args[0]));
  check(label("开始页登载了健康游戏忠告全文"), HEALTH_NOTICE.split("。").filter(Boolean).every((line) => drawn.includes(`${line}。`)), drawn.join(" / ").slice(0, 160));
  check(label("开始页标明了版号、软著登记号和适龄提示"), ["ISBN 978-7-0000-0000-0", "软著登字第 0000000 号", "适龄提示：8+"].every((line) => drawn.includes(line)), drawn.join(" / ").slice(0, 200));
  check(label("打开了右上角转发菜单（支付宝没有这一项）"), kind === "alipay" ? mock.calls.showShareMenu === 0 : mock.calls.showShareMenu === 1);

  // 对局：点开始、跟手移动、方块生成、计分
  tapButton(mock.listeners, app.buttons().start);
  check(label("点开始进入对局"), app.ui.screen === "playing", app.ui.screen);
  // 支付宝这一端的假宿主没有埋点接口（模板对没核到的接口按降级处理），所以只查另两端
  const reportChecks = kind === "alipay" ? [] : [
    [label("启动时上报了 app_launch，带场景值和是否从分享进入"), ([name, data]) => name === "app_launch" && data.scene === 1007 && data.share === 1],
    [label("开局上报了 game_start，带局数"), ([name, data]) => name === "game_start" && data.round === 1],
  ];
  for (const [text, test] of reportChecks) check(text, mock.calls.report.some(test), JSON.stringify(mock.calls.report.slice(0, 4)));
  touch(mock.listeners, "start", 40, 500);
  app.advance(0.3);
  check(label("手指按到哪里，角色就跟到哪里"), app.game.player.targetX === 40 && app.game.player.x < 187, `${app.game.player.targetX} / ${app.game.player.x.toFixed(1)}`);
  touch(mock.listeners, "move", 330, 500);
  touch(mock.listeners, "end", 330, 500);
  app.advance(1.2);
  check(label("拖动后松手不会被当成点击，仍在对局中"), app.ui.screen === "playing" && app.game.getBlocks().length > 0, `${app.ui.screen} / ${app.game.getBlocks().length}`);

  // 切后台再回来时一次会补一大段时间，不能让方块穿过角色
  app.game.state.time = 0;
  app.game.update(10);
  check(label("一次补进来的时间每帧最多按 50 毫秒算"), app.game.state.time <= 0.05 + 1e-9, String(app.game.state.time));
  app.game.state.time = 1.5;

  // 结算：三条命用完，最高分存盘
  app.game.state.score = 7;
  const duration = Math.round(app.game.state.time); // 这一局前面已经推进了约 1.5 秒
  knockOut(app, 3);
  check(label("命用完进入结算页"), app.ui.screen === "over" && app.ui.lastScore === 7, app.ui.screen);
  check(label("最高分写进了本地存储"), app.ui.best === 7 && mock.store.best === 7, `${app.ui.best} / ${mock.store.best}`);
  check(label("结算页有复活、再来一局、分享三个按钮"), ["revive", "retry", "share"].every((id) => app.buttons()[id]));
  if (kind !== "alipay") check(label("结算时上报了 game_over，带局数、得分和时长"), mock.calls.report.some(([name, data]) => name === "game_over" && data.round === 1 && data.score === 7 && data.duration_s === duration), JSON.stringify(mock.calls.report.filter(([name]) => name === "game_over")));

  // 激励视频中途关掉：不给复活，分数不变，按钮还在
  mock.calls.rewardedEnded = false;
  tapButton(mock.listeners, app.buttons().revive);
  await tick();
  check(label("广告没看完不给复活，并说明原因"), app.ui.screen === "over" && app.ui.lastScore === 7 && !ui_reviveUsed(app) && app.ui.message.includes("没看完") && !!app.buttons().revive, `${app.ui.screen} / ${app.ui.message}`);
  mock.calls.rewardedEnded = true;

  // 看广告复活
  tapButton(mock.listeners, app.buttons().revive);
  await tick();
  check(label("看完激励视频后复活，分数保留"), app.ui.screen === "playing" && app.game.state.lives === 2 && app.game.state.score === 7, `${app.ui.screen} / ${app.game.state.lives}`);
  // 适配层每次展示都调一次创建接口（平台返回的是同一个单例），监听只在第一次挂上，所以两次关闭回调各只触发一次
  check(label("激励视频用的是这一端的接口和广告位"), mock.calls.rewardedCreate === 2 && mock.calls.rewardedShow === 2 && (kind === "alipay" || mock.calls.rewardedUnit === `${kind === "wechat" ? "wx" : "tt"}-rewarded`), `${mock.calls.rewardedCreate} / ${mock.calls.rewardedShow}`);
  // 兜底分享页（分享后得奖励）默认关掉；这个参数只在微信传
  check(
    label("奖励不和分享挂钩：兜底分享页的处理"),
    kind === "wechat" ? mock.calls.rewardedParams.disableFallbackSharePage === true : mock.calls.rewardedParams.disableFallbackSharePage === undefined,
    JSON.stringify(mock.calls.rewardedParams),
  );

  // 再倒下：复活每局只能用一次
  knockOut(app, 2);
  check(label("用过复活后结算页不再给复活"), app.ui.screen === "over" && !app.buttons().revive && !!app.buttons().retry);

  // 分享：只在点击时发起，带上成绩
  tapButton(mock.listeners, app.buttons().share);
  await tick();
  check(label("点分享才调用分享接口，标题带成绩"), mock.calls.share.length === 1 && String(mock.calls.share[0].title).includes("7") && String(mock.calls.share[0].query).includes("challenger=7"), JSON.stringify(mock.calls.share[0] || null));

  // 再来一局：插屏每三局一次
  tapButton(mock.listeners, app.buttons().retry);
  await tick();
  check(label("第一局结算后点再来一局，不弹插屏"), app.ui.screen === "playing" && mock.calls.interstitialShow === 0, `${app.ui.screen} / ${mock.calls.interstitialShow}`);
  knockOut(app, 3);
  tapButton(mock.listeners, app.buttons().retry);
  await tick();
  check(label("第二局结算后点再来一局，仍不弹插屏"), app.ui.screen === "playing" && mock.calls.interstitialShow === 0, `${app.ui.screen} / ${mock.calls.interstitialShow}`);
  knockOut(app, 3);
  tapButton(mock.listeners, app.buttons().retry);
  await tick();
  check(
    label("第三局结算时按节流规则弹插屏"),
    app.ui.screen === "playing" && (kind === "alipay" ? mock.calls.interstitialShow === 0 : mock.calls.interstitialShow === 1),
    `${app.ui.screen} / ${mock.calls.interstitialShow}`,
  );

  // 切后台暂停
  mock.listeners.hide.forEach((listener) => listener());
  check(label("切到后台自动暂停"), app.ui.screen === "paused" && !!app.buttons().resume, app.ui.screen);
  tapButton(mock.listeners, app.buttons().resume);
  check(label("点一下继续"), app.ui.screen === "playing");

  // 登录
  const login = await app.api.login();
  check(kind === "alipay" ? label("支付宝用授权码登录") : label("微信、抖音用 code 登录"), login.code === (kind === "alipay" ? "auth-alipay" : `code-${kind}`) && (kind === "alipay" ? mock.calls.getAuthCode === 1 : mock.calls.login === 1), JSON.stringify(login));

  delete globalThis[globalName];
}

// 主循环：有动画帧的环境里，启动后自己往前走；动画帧回调带的时间戳和当前时间不是一个口径，不能混用
async function runLoop() {
  const mock = makeHost("wechat");
  globalThis.wx = mock.host;
  // 模拟浏览器的动画帧：回调收到的是相对页面加载的时间戳
  globalThis.requestAnimationFrame = (callback) => setTimeout(() => callback(16.7), 16);
  const app = boot({ config });
  tapButton(mock.listeners, app.buttons().start);
  await tick(260);
  const time = app.game.state.time;
  app.stopLoop();
  delete globalThis.requestAnimationFrame;
  delete globalThis.wx;
  check("主循环：有动画帧时按真实时间推进，游戏时间是正的小数", time > 0.05 && time < 1, String(time));
}

async function main() {
  await run("wechat", "wx");
  await run("douyin", "tt");
  await run("alipay", "my");
  await runLoop();
  console.log(`无头自测：${passed.length} 项通过，${failures.length} 项失败`);
  for (const failure of failures) console.log(`  - ${failure}`);
  process.exit(failures.length ? 1 : 0);
}
main().catch((error) => {
  console.error(`自测没有跑完：${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
