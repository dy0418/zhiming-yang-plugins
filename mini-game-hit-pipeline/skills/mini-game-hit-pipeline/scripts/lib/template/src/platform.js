// 平台适配层：把微信（wx）、抖音（tt）、支付宝（my）和浏览器预览的差异收在这一个文件里。
// 业务代码只用这里导出的 api，不要在别的文件里直接写 wx.、tt.、my.。
// 接口名以三家的官方文档为准，核对日期和出处见插件的 references/api-matrix.md。
// 凡是先看接口在不在、不在就降级的地方，是因为没在官方文档里核到确切写法：宁可功能少一个，也不能让游戏崩。

function detect() {
  // 在浏览器和另两端的运行时里，这些全局变量没有声明，typeof 不会报错
  if (typeof wx !== "undefined") return { kind: "wechat", host: wx };
  if (typeof tt !== "undefined") return { kind: "douyin", host: tt };
  if (typeof my !== "undefined") return { kind: "alipay", host: my };
  return { kind: "web", host: typeof globalThis !== "undefined" ? globalThis.__MG_WEB_HOST__ : null };
}

function failure(code, detail) {
  return { code, message: detail || code };
}

function createApi(env) {
  const kind = env.kind;
  const host = env.host || {};
  const pick = (...names) => {
    for (const name of names) if (typeof host[name] === "function") return host[name];
    return null;
  };

  // ---------- 画布、尺寸、帧 ----------
  function createCanvas() {
    if (typeof host.createCanvas === "function") return host.createCanvas(); // 小游戏里第一次调用得到的就是上屏画布
    if (typeof document !== "undefined") return document.getElementById("game");
    return null;
  }
  function windowSize(canvas) {
    const info = pick("getWindowInfo", "getSystemInfoSync");
    let data = {};
    if (info) {
      try {
        data = info.call(host) || {};
      } catch (error) {
        data = {};
      }
    }
    return {
      width: data.windowWidth || data.screenWidth || (canvas && canvas.width) || 375,
      height: data.windowHeight || data.screenHeight || (canvas && canvas.height) || 667,
      pixelRatio: data.pixelRatio || 1,
    };
  }
  function raf(listener) {
    if (typeof requestAnimationFrame === "function") return requestAnimationFrame(listener);
    const frame = pick("requestAnimationFrame");
    return frame ? frame.call(host, listener) : null;
  }

  // ---------- 触摸 ----------
  function listen(name, listener) {
    const on = pick(name);
    if (!on) return () => {};
    on.call(host, listener);
    return () => {
      const off = pick("off" + name.slice(2));
      if (off) off.call(host, listener);
    };
  }

  // ---------- 前后台 ----------
  function onShow(listener) {
    const on = pick("onShow");
    if (on) on.call(host, listener);
  }
  function onHide(listener) {
    const on = pick("onHide");
    if (on) on.call(host, listener);
  }
  function launchQuery() {
    return launchOptions().query;
  }
  // 启动参数：query 是分享卡片带过来的参数，scene 是场景值（从哪里打开的）
  function launchOptions() {
    const get = pick("getLaunchOptionsSync");
    if (!get) return { query: {}, scene: null };
    try {
      const options = get.call(host);
      return { query: (options && options.query) || {}, scene: options && options.scene !== undefined ? options.scene : null };
    } catch (error) {
      return { query: {}, scene: null };
    }
  }

  // ---------- 本地存储 ----------
  // 微信、抖音是 (key, data)；支付宝的对象式写法没有在官方文档里核到，所以按端排顺序，两种都试。
  const memory = {};
  const storageOrders = {
    alipay: [
      (key, data) => host.setStorageSync({ key, data }),
      (key, data) => host.setStorageSync(key, data),
    ],
    other: [
      (key, data) => host.setStorageSync(key, data),
      (key, data) => host.setStorageSync({ key, data }),
    ],
  };
  function storageSet(key, data) {
    if (typeof host.setStorageSync !== "function") {
      memory[key] = data;
      return false;
    }
    for (const write of storageOrders[kind === "alipay" ? "alipay" : "other"]) {
      try {
        write(key, data);
        return true;
      } catch (error) {
        // 换下一种写法再试
      }
    }
    memory[key] = data;
    return false;
  }
  function storageGet(key, fallback) {
    const read = (value) => {
      if (value && typeof value === "object" && !Array.isArray(value) && "data" in value) value = value.data;
      return value === undefined || value === null || value === "" ? fallback : value;
    };
    const objectStyle = () => host.getStorageSync({ key });
    const positional = () => host.getStorageSync(key);
    const tries = kind === "alipay" ? [objectStyle, positional] : [positional, objectStyle];
    for (const attempt of tries) {
      try {
        return read(attempt());
      } catch (error) {
        // 换下一种写法再试
      }
    }
    return key in memory ? memory[key] : fallback;
  }

  // ---------- 网络 ----------
  function request(options) {
    return new Promise((resolve, reject) => {
      const send = pick("request");
      if (!send) {
        reject(failure("unsupported", "当前环境没有网络请求接口"));
        return;
      }
      send.call(host, {
        url: options.url,
        method: options.method || "GET",
        data: options.data,
        header: options.header || { "content-type": "application/json" },
        timeout: options.timeout || 10000,
        success: (res) => (res && res.statusCode >= 200 && res.statusCode < 300 ? resolve(res.data) : reject(failure("http_error", `HTTP ${res && res.statusCode}`))),
        fail: (err) => reject(failure("network", (err && (err.errMsg || err.errorMessage)) || "网络请求失败")),
      });
    });
  }

  // ---------- 登录 ----------
  // 微信、抖音返回 code，由服务端换取登录态；支付宝返回 authCode（授权码），走法不同，不要混用。
  function login() {
    return new Promise((resolve, reject) => {
      if (kind === "alipay") {
        const get = pick("getAuthCode");
        if (!get) {
          reject(failure("unsupported", "当前环境没有 getAuthCode"));
          return;
        }
        get.call(host, {
          scopes: "auth_base",
          success: (res) => resolve({ platform: kind, code: res && res.authCode }),
          fail: (err) => reject(failure("login_failed", (err && (err.errorMessage || err.error)) || "获取授权码失败")),
        });
        return;
      }
      const doLogin = pick("login");
      if (!doLogin) {
        reject(failure("unsupported", "当前环境没有登录接口"));
        return;
      }
      doLogin.call(host, {
        success: (res) => resolve({ platform: kind, code: res && res.code }),
        fail: (err) => reject(failure("login_failed", (err && err.errMsg) || "登录失败")),
      });
    });
  }

  // ---------- 广告 ----------
  // 激励视频：微信、抖音叫 createRewardedVideoAd，支付宝叫 createRewardedAd。
  // 微信基础库 3.7.7 起拉取失败时会生成兜底分享页（用户分享后获得奖励）。奖励和分享挂钩有被判诱导分享的风险，
  // options.disableFallbackSharePage 为真时关掉它；这个参数只在微信传，另两端的文档里没有核到。
  function showRewardedVideo(adUnitId, options) {
    return new Promise((resolve, reject) => {
      if (!adUnitId) {
        reject(failure("no_ad_unit", "没有配置激励视频广告位"));
        return;
      }
      const create = pick("createRewardedVideoAd", "createRewardedAd");
      if (!create) {
        reject(failure("unsupported", "当前环境没有激励视频广告接口"));
        return;
      }
      const params = { adUnitId };
      if (kind === "wechat" && options && options.disableFallbackSharePage) params.disableFallbackSharePage = true;
      let ad;
      try {
        ad = create.call(host, params);
      } catch (error) {
        reject(failure("create_failed", (error && error.errMsg) || "创建激励视频广告失败"));
        return;
      }
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        fn(value);
      };
      // 组件是复用的单例，监听只挂一次
      if (!ad.__mgBound) {
        ad.__mgBound = true;
        ad.__mgHandlers = {};
        if (typeof ad.onError === "function") {
          ad.onError((err) => {
            if (ad.__mgHandlers.error) ad.__mgHandlers.error(err);
          });
        }
        if (typeof ad.onClose === "function") {
          ad.onClose((res) => {
            if (ad.__mgHandlers.close) ad.__mgHandlers.close(res);
          });
        }
      }
      ad.__mgHandlers.error = (err) => finish(reject, failure("load_failed", (err && (err.errMsg || err.errCode)) || "广告拉取失败"));
      ad.__mgHandlers.close = (res) => finish(resolve, { ended: !res || res.isEnded !== false });
      let shown;
      try {
        shown = ad.show();
      } catch (error) {
        finish(reject, failure("show_failed", "调用激励视频展示接口时报错"));
        return;
      }
      if (shown && typeof shown.catch === "function") {
        shown.catch(() => {
          // 拉取失败时先重新拉取再展示一次，还不行就按失败处理
          const retry = typeof ad.load === "function" ? ad.load().then(() => ad.show()) : Promise.reject(failure("load_failed", "广告拉取失败"));
          retry.catch((err) => finish(reject, failure("show_failed", (err && (err.errMsg || err.errCode)) || "广告展示失败")));
        });
      }
    });
  }
  function showInterstitial(adUnitId) {
    return new Promise((resolve, reject) => {
      if (!adUnitId) {
        reject(failure("no_ad_unit", "没有配置插屏广告位"));
        return;
      }
      const create = pick("createInterstitialAd");
      if (!create) {
        reject(failure("unsupported", "当前环境没有插屏广告接口"));
        return;
      }
      let ad;
      try {
        ad = create.call(host, { adUnitId }); // 插屏每次创建都是新实例
      } catch (error) {
        reject(failure("create_failed", "创建插屏广告失败"));
        return;
      }
      const done = () => resolve();
      if (typeof ad.onClose === "function") ad.onClose(done);
      if (typeof ad.onError === "function") ad.onError((err) => reject(failure("load_failed", (err && (err.errMsg || err.errCode)) || "插屏拉取失败")));
      let shown;
      try {
        shown = ad.show();
      } catch (error) {
        reject(failure("show_failed", "调用插屏展示接口时报错"));
        return;
      }
      if (shown && typeof shown.catch === "function") shown.catch((err) => reject(failure("show_failed", (err && (err.errMsg || err.errCode)) || "插屏展示失败")));
      // 没有关闭事件的环境里，展示成功即视为结束
      if (!ad.onClose) Promise.resolve(shown).then(done, () => {});
    });
  }

  // ---------- 分享 ----------
  // 主动分享只能在用户点击时调用；微信、抖音是 shareAppMessage，支付宝是 showSharePanel。
  function share(info) {
    return new Promise((resolve, reject) => {
      const send = pick("shareAppMessage", "showSharePanel");
      if (!send) {
        reject(failure("unsupported", "当前环境没有分享接口"));
        return;
      }
      send.call(host, {
        title: info.title,
        query: info.query,
        imageUrl: info.imageUrl,
        success: () => resolve(),
        fail: (err) => reject(failure("share_failed", (err && (err.errMsg || err.errorMessage)) || "分享失败")),
      });
    });
  }
  // 右上角菜单里的「转发」默认不可点，要主动打开，并给出卡片内容
  function enableShareMenu(getInfo) {
    const show = pick("showShareMenu");
    if (show) {
      try {
        show.call(host, kind === "wechat" ? { menus: ["shareAppMessage"] } : {});
      } catch (error) {
        // 低版本没有这个接口时不处理
      }
    }
    const listen = pick("onShareAppMessage");
    if (listen) {
      try {
        listen.call(host, () => getInfo());
      } catch (error) {
        // 不支持自定义卡片时用默认内容
      }
    }
  }

  // ---------- 埋点、支付、杂项 ----------
  // 微信是 reportEvent（事件要先在管理后台建好），抖音是 reportAnalytics；没有接口时只返回 false。
  function report(event, data) {
    const send = pick("reportEvent", "reportAnalytics");
    if (!send) return false;
    try {
      send.call(host, event, data || {});
      return true;
    } catch (error) {
      return false;
    }
  }
  // 支付的参数各端差别很大，这里只负责找到接口并转发，参数按各端文档在自己项目里填
  function pay(params) {
    return new Promise((resolve, reject) => {
      const send = pick("requestMidasPayment", "requestGamePayment");
      if (!send) {
        reject(failure("unsupported", "当前环境没有支付接口，或还没有接入"));
        return;
      }
      try {
        send.call(host, { ...params, success: (res) => resolve(res), fail: (err) => reject(failure("pay_failed", (err && (err.errMsg || err.errCode)) || "支付未完成")) });
      } catch (error) {
        reject(failure("pay_failed", (error && error.message) || "支付调用失败"));
      }
    });
  }
  function vibrate() {
    const buzz = pick("vibrateShort", "vibrate");
    if (buzz) {
      try {
        buzz.call(host, {});
      } catch (error) {
        // 不支持震动就算了
      }
    }
  }
  function keepScreenOn(enabled) {
    const set = pick("setKeepScreenOn");
    if (set) {
      try {
        set.call(host, { keepScreenOn: Boolean(enabled) });
      } catch (error) {
        // 不支持就不处理
      }
    }
  }

  return {
    kind,
    host,
    createCanvas,
    windowSize,
    raf,
    now: () => Date.now(),
    onTouchStart: (listener) => listen("onTouchStart", listener),
    onTouchMove: (listener) => listen("onTouchMove", listener),
    onTouchEnd: (listener) => listen("onTouchEnd", listener),
    onShow,
    onHide,
    launchQuery,
    launchOptions,
    storage: { get: storageGet, set: storageSet },
    request,
    login,
    showRewardedVideo,
    showInterstitial,
    share,
    enableShareMenu,
    report,
    pay,
    vibrate,
    keepScreenOn,
  };
}

module.exports = { detect, createApi };
