// 入口：把画布、玩法和能力封装接起来，画开始页、对局和结算页，并把点击分给按钮。
// 逻辑画面固定为 375 × 667，再按屏幕等比放到中间，所以布局只按这一套坐标来算。
const { createApi, detect } = require("./platform.js");
const { createServices } = require("./services.js");
const { createGame } = require("./game.js");

// 《健康游戏忠告》全文。各平台的审核要求都规定要在游戏开始画面登载，不要删改。
const HEALTH_NOTICE = "抵制不良游戏，拒绝盗版游戏。注意自我保护，谨防受骗上当。适度游戏益脑，沉迷游戏伤身。合理安排时间，享受健康生活。";
const VIEW = { width: 375, height: 667 };
const BUTTON = { width: 250, height: 58 };
const COLORS = { bg: "#0f1226", text: "#ffffff", sub: "#9aa3c7", warn: "#ffd166", main: "#5b8cff", player: "#5b8cff", block: "#ff6b6b" };

// 画面先铺满窗口，再把逻辑画面等比放到中间（上下或左右留边）。
// 画布的像素宽度可能是窗口逻辑宽度的若干倍（高分屏），unit 就是这个倍数。
function fitToScreen(canvas, size) {
  const scale = Math.min(size.width / VIEW.width, size.height / VIEW.height);
  return {
    scale,
    offsetX: (size.width - VIEW.width * scale) / 2,
    offsetY: (size.height - VIEW.height * scale) / 2,
    unit: size.width > 0 && canvas.width ? canvas.width / size.width : 1,
    width: size.width,
    height: size.height,
  };
}

function boot(options) {
  options = options || {};
  const api = options.api || createApi(detect());
  const services = options.services || createServices({ api, config: options.config });
  const canvas = options.canvas || api.createCanvas();
  const ctx = canvas.getContext("2d");
  const fit = fitToScreen(canvas, api.windowSize(canvas));
  fit.canvasWidth = canvas.width;
  fit.canvasHeight = canvas.height;
  // 画布尺寸一变（转屏、拖动窗口、像素比变化）就重新算缩放
  function refit() {
    if (canvas.width === fit.canvasWidth && canvas.height === fit.canvasHeight) return;
    Object.assign(fit, fitToScreen(canvas, api.windowSize(canvas)));
    fit.canvasWidth = canvas.width;
    fit.canvasHeight = canvas.height;
  }

  const ui = { screen: "ready", message: "", lastScore: 0, reviveUsed: false, challenger: null, best: services.save.best(), round: 0 };
  const events = [];

  const game = createGame({
    width: VIEW.width,
    height: VIEW.height,
    random: options.random,
    onEvent: (event, data) => {
      events.push({ event, data });
      if (event === "life_lost") api.vibrate();
        if (event === "game_start") services.track("game_start", { round: ui.round });
        if (event === "revive") services.track("revive", { round: ui.round, score: game.state.score });
      if (event === "game_over") endRun(data);
    },
  });

  function endRun(data) {
    ui.lastScore = data.score;
    ui.screen = "over";
    if (data.score > ui.best) {
      ui.best = data.score;
      services.save.setBest(data.score);
    }
    services.track("game_over", { round: ui.round, score: data.score, duration_s: Math.round(game.state.time) });
    services.flush();
  }

  // 「再来一局」先走一次插屏（内部按局数节流），广告结束或跳过后才开局
  function beginRound(withAd) {
    const go = () => {
      ui.reviveUsed = false;
      ui.message = "";
      ui.screen = "playing";
      ui.round += 1;
      game.start(ui.best);
    };
    if (withAd) services.ads.interstitial().then(go, go);
    else go();
  }

  function press(id) {
    if (id === "start") beginRound(false);
    else if (id === "retry") beginRound(true);
    else if (id === "resume") ui.screen = "playing";
    else if (id === "revive") {
      // 只有看完了才给复活；中途关掉、没有广告、加载失败都不给
      services.ads.rewarded().then((result) => {
        if (result === "rewarded") {
          ui.reviveUsed = true;
          ui.message = "";
          ui.screen = "playing";
          game.revive();
          return;
        }
        ui.message = result === "skipped" ? "没看完广告，不能复活" : result === "unavailable" ? "当前没有可用的广告" : "广告加载失败，稍后再试";
      });
    } else if (id === "share") {
      services.share.challenge(ui.lastScore).then((result) => {
        ui.message = result === "shared" ? "" : result === "unavailable" ? "当前环境不支持分享" : "分享没有完成";
      });
    }
  }

  function buttons() {
    const base = { x: (VIEW.width - BUTTON.width) / 2, width: BUTTON.width, height: BUTTON.height };
    if (ui.screen === "ready") return { start: { ...base, y: 420, label: "点击开始" } };
    if (ui.screen === "paused") return { resume: { ...base, y: 330, label: "点击继续" } };
    if (ui.screen === "over") {
      const list = [];
      let y = 410;
      if (!ui.reviveUsed && services.ads.rewardedUnit) {
        list.push(["revive", "看视频复活", y]);
        y += 70;
      }
      list.push(["retry", "再来一局", y], ["share", "分享挑战", y + 70]);
      return Object.fromEntries(list.map(([id, label, top]) => [id, { ...base, y: top, label }]));
    }
    return {};
  }

  function tap(x, y) {
    for (const [id, rect] of Object.entries(buttons())) {
      if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) {
        press(id);
        return id;
      }
    }
    return "";
  }

  // ---------- 触摸：对局中跟手移动；按住没怎么移动就松开，算点击 ----------
  function point(event) {
    const touch = (event.touches && event.touches[0]) || (event.changedTouches && event.changedTouches[0]);
    if (!touch) return null;
    return { x: (touch.clientX - fit.offsetX) / fit.scale, y: (touch.clientY - fit.offsetY) / fit.scale, rawX: touch.clientX, rawY: touch.clientY };
  }
  let held = null;
  api.onTouchStart((event) => {
    const spot = point(event);
    if (!spot) return;
    held = spot;
    if (ui.screen === "playing") game.moveTo(spot.x);
  });
  api.onTouchMove((event) => {
    const spot = point(event);
    if (!spot) return;
    if (held && (Math.abs(spot.rawX - held.rawX) > 12 || Math.abs(spot.rawY - held.rawY) > 12)) held.moved = true;
    if (ui.screen === "playing") game.moveTo(spot.x);
  });
  api.onTouchEnd(() => {
    const spot = held;
    held = null;
    if (spot && !spot.moved) tap(spot.x, spot.y);
  });

  // 切到后台就暂停，回来后要点一下才继续；分享面板关闭时同样会触发
  api.onHide(() => {
    if (ui.screen === "playing") ui.screen = "paused";
    services.flush();
  });
  services.share.enablePassive();

  const launch = api.launchOptions();
  const query = launch.query;
  if (query.challenger) ui.challenger = Number(query.challenger) || null;
  services.track("app_launch", { scene: launch.scene, share: query.challenger ? 1 : 0 });

  // ---------- 绘制 ----------
  function beginFrame() {
    refit();
    ctx.setTransform(fit.unit, 0, 0, fit.unit, 0, 0);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, fit.width, fit.height);
    ctx.setTransform(fit.unit * fit.scale, 0, 0, fit.unit * fit.scale, fit.unit * fit.offsetX, fit.unit * fit.offsetY);
  }
  function text(str, x, y, size, color, align) {
    ctx.fillStyle = color || COLORS.text;
    ctx.font = `${size}px sans-serif`;
    ctx.textAlign = align || "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(str), x, y);
  }
  function button(rect) {
    ctx.fillStyle = COLORS.main;
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    text(rect.label, rect.x + rect.width / 2, rect.y + rect.height / 2 + 1, 22);
  }
  function drawPlaying() {
    text(game.state.score, VIEW.width / 2, 64, 44);
    text(`生命 ${"●".repeat(Math.max(0, game.state.lives))}`, VIEW.width / 2, 108, 15, COLORS.sub);
    game.render(ctx, COLORS);
  }
  function drawPanel() {
    for (const rect of Object.values(buttons())) button(rect);
    if (ui.screen === "ready") {
      text(services.config.name, VIEW.width / 2, 170, 40);
      text("左右移动，躲开掉下来的方块", VIEW.width / 2, 222, 16, COLORS.sub);
      if (ui.challenger) text(`好友拿到了 ${ui.challenger} 分，来超过`, VIEW.width / 2, 258, 16, COLORS.warn);
      // 从最底下往上排：健康游戏忠告全文四行，上面是版号和软著登记号（有就填进配置，开始画面要显著标明）
      let y = 655;
      for (const line of HEALTH_NOTICE.split("。").filter(Boolean).reverse()) {
        text(`${line}。`, VIEW.width / 2, y, 12, COLORS.sub);
        y -= 17;
      }
      text("《健康游戏忠告》", VIEW.width / 2, y, 12, COLORS.sub);
      y -= 22;
      // 版号、软著登记号、适龄提示：支付宝要求在开始画面的显著位置标明适龄提示，微信由平台在启动页统一展示
      const legalLines = ["isbn", "softwareCopyright", "ageRating"].map((key) => {
        const value = services.config.legal && services.config.legal[key];
        return key === "ageRating" && value ? `适龄提示：${value}` : value;
      }).filter(Boolean);
      for (const line of legalLines.slice().reverse()) {
        text(line, VIEW.width / 2, y, 11, COLORS.sub);
        y -= 17;
      }
    } else if (ui.screen === "over") {
      text("本局得分", VIEW.width / 2, 170, 18, COLORS.sub);
      text(ui.lastScore, VIEW.width / 2, 222, 56);
      text(`最高 ${ui.best} 分`, VIEW.width / 2, 272, 16, COLORS.sub);
      if (ui.message) text(ui.message, VIEW.width / 2, 316, 15, COLORS.warn);
    } else if (ui.screen === "paused") {
      text("已暂停", VIEW.width / 2, 250, 32);
    }
  }
  function draw() {
    beginFrame();
    if (ui.screen === "playing") drawPlaying();
    else drawPanel();
  }

  function step(dt) {
    if (ui.screen === "playing") game.update(dt);
    draw();
  }

  // ---------- 主循环 ----------
  // 优先用动画帧。个别内嵌网页会把它限流（一帧不来，或者来一帧就停），所以有看门狗：
  // 动画帧超过一秒没来就改用定时器驱动，动画帧恢复后自动停掉定时器。
  let running = false;
  let last = 0;
  let lastTickAt = 0;
  let timer = null;
  let watchdog = null;
  let pending = false;
  // 不用动画帧回调带的时间戳（它相对页面加载，和定时器驱动时用的当前时间不是一个口径），一律取自己的时钟
  function frame() {
    const now = api.now();
    step(last ? (now - last) / 1000 : 0);
    last = now;
    lastTickAt = now;
  }
  // 安排下一帧；返回是否真的挂上了一个动画帧回调
  function schedule() {
    if (!running || pending) return false;
    pending = true;
    const id = api.raf(() => {
      pending = false;
      if (!running) return;
      if (timer) {
        clearInterval(timer); // 动画帧恢复了，停掉定时器
        timer = null;
      }
      frame();
      schedule();
    });
    if (id === null) pending = false;
    return pending;
  }
  function startLoop() {
    if (running) return;
    running = true;
    step(0);
    lastTickAt = api.now();
    if (schedule() && typeof setInterval === "function") {
      watchdog = setInterval(() => {
        if (running && !timer && api.now() - lastTickAt > 1000) timer = setInterval(() => frame(), 16);
      }, 500);
    }
  }
  function stopLoop() {
    running = false;
    if (timer) clearInterval(timer);
    if (watchdog) clearInterval(watchdog);
    timer = null;
    watchdog = null;
  }
  // 按固定步长推进若干秒，测试和调试时用
  function advance(seconds) {
    const frames = Math.round(seconds * 60);
    for (let index = 0; index < frames; index += 1) step(1 / 60);
  }

  startLoop();
  const app = { api, services, game, ui, fit, buttons, tap, press, step, advance, startLoop, stopLoop, events };
  // 预览和调试时可以从开发者工具的控制台拿到应用对象
  if (typeof globalThis !== "undefined") globalThis.__MG_APP__ = app;
  return app;
}

module.exports = { boot, HEALTH_NOTICE, VIEW };

// 作为入口被加载时（小游戏运行时、浏览器预览）自动启动；被测试 require 时不启动
if (typeof require === "undefined" || !require.main || require.main === module) boot();
