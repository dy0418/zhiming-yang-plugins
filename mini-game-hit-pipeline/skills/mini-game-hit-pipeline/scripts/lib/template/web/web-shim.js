// 浏览器预览用的假宿主：把网页里的画布、指针、本地存储包装成和微信接口同名的方法，让同一套代码能在浏览器里先玩起来。
// 它只在本地预览时加载，不会被打进任何一端的包。广告和分享都是弹一个面板来代替。
(function () {
  const canvas = document.getElementById("game");
  const params = new URLSearchParams(location.search);
  const listeners = {};
  const on = (name, listener) => {
    (listeners[name] = listeners[name] || []).push(listener);
  };
  const fire = (name, touches) => (listeners[name] || []).forEach((listener) => listener({ touches, changedTouches: touches, timeStamp: Date.now() }));
  const call = (list, value) => (list || []).forEach((listener) => listener(value));

  // 画布的像素尺寸跟着窗口走。页面刚打开时窗口尺寸可能还没定下来（读到 0），所以用文档宽度兜底，并在开头几帧反复校正。
  function fit() {
    const ratio = window.devicePixelRatio || 1;
    const width = window.innerWidth || document.documentElement.clientWidth;
    const height = window.innerHeight || document.documentElement.clientHeight;
    const nextWidth = Math.round(width * ratio);
    const nextHeight = Math.round(height * ratio);
    if (nextWidth > 0 && canvas.width !== nextWidth) canvas.width = nextWidth;
    if (nextHeight > 0 && canvas.height !== nextHeight) canvas.height = nextHeight;
  }
  fit();
  window.addEventListener("resize", fit);
  // 页面刚打开的头几秒里窗口尺寸和像素比还可能变，这段时间每隔一会儿校正一次
  let settleTicks = 0;
  const watch = setInterval(() => {
    fit();
    if ((settleTicks += 1) >= 60) clearInterval(watch);
  }, 50);

  function spot(event) {
    const rect = canvas.getBoundingClientRect();
    return [{ identifier: 1, clientX: event.clientX - rect.left, clientY: event.clientY - rect.top }];
  }
  canvas.addEventListener("pointerdown", (event) => {
    if (canvas.setPointerCapture) canvas.setPointerCapture(event.pointerId);
    fire("onTouchStart", spot(event));
  });
  canvas.addEventListener("pointermove", (event) => {
    if (event.buttons) fire("onTouchMove", spot(event));
  });
  const up = (event) => fire("onTouchEnd", spot(event));
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", up);

  // 弹一个带按钮的面板，点按钮就关掉
  function overlay(title, buttons) {
    const mask = document.createElement("div");
    mask.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;z-index:9;font-family:sans-serif";
    const panel = document.createElement("div");
    panel.style.cssText = "background:#1b2040;color:#fff;border-radius:16px;padding:24px;width:280px;text-align:center";
    const heading = document.createElement("p");
    heading.textContent = title;
    panel.appendChild(heading);
    mask.appendChild(panel);
    document.body.appendChild(mask);
    for (const [label, action] of buttons) {
      const button = document.createElement("button");
      button.textContent = label;
      button.style.cssText = "display:block;width:100%;margin:8px 0;padding:12px;border:0;border-radius:10px;background:#5b8cff;color:#fff;font-size:16px";
      button.addEventListener("click", () => {
        mask.remove();
        action();
      });
      panel.appendChild(button);
    }
  }

  let rewarded = null;
  const host = {
    createCanvas() {
      return canvas;
    },
    getWindowInfo() {
      return { windowWidth: window.innerWidth, windowHeight: window.innerHeight, pixelRatio: window.devicePixelRatio || 1 };
    },
    onTouchStart: (listener) => on("onTouchStart", listener),
    onTouchMove: (listener) => on("onTouchMove", listener),
    onTouchEnd: (listener) => on("onTouchEnd", listener),
    onShow(listener) {
      window.addEventListener("focus", listener);
    },
    onHide(listener) {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) listener();
      });
    },
    getLaunchOptionsSync() {
      return { query: Object.fromEntries(params), scene: 1001 };
    },
    setStorageSync(key, data) {
      localStorage.setItem(String(key), JSON.stringify(data));
    },
    getStorageSync(key) {
      const raw = localStorage.getItem(String(key));
      try {
        return raw === null ? "" : JSON.parse(raw);
      } catch (error) {
        return raw;
      }
    },
    request(options) {
      fetch(options.url, { method: options.method || "GET", headers: options.header, body: options.data === undefined ? undefined : JSON.stringify(options.data) })
        .then((response) => response.json().then((data) => ({ statusCode: response.status, data })))
        .then((result) => (result.statusCode >= 200 && result.statusCode < 300 ? options.success(result) : options.fail({ errMsg: `HTTP ${result.statusCode}` })))
        .catch((error) => options.fail({ errMsg: error.message }));
    },
    login(options) {
      setTimeout(() => options.success({ code: "preview-code" }), 30);
    },
    reportEvent(name, data) {
      console.debug("[预览埋点]", name, data);
    },
    createRewardedVideoAd() {
      // 和微信一样是单例：第二次调用拿到同一个对象
      if (rewarded) return rewarded;
      const handlers = { close: [], error: [] };
      rewarded = {
        onLoad() {},
        onError(listener) {
          handlers.error.push(listener);
        },
        onClose(listener) {
          handlers.close.push(listener);
        },
        load() {
          return Promise.resolve();
        },
        show() {
          return new Promise((resolve) => {
            overlay("预览：这里会播放激励视频", [
              ["关闭并领取奖励", () => resolve(call(handlers.close, { isEnded: true }))],
              ["提前关闭（不给奖励）", () => resolve(call(handlers.close, { isEnded: false }))],
            ]);
          });
        },
      };
      return rewarded;
    },
    createInterstitialAd() {
      const handlers = { close: [], error: [] };
      return {
        onLoad() {},
        onError(listener) {
          handlers.error.push(listener);
        },
        onClose(listener) {
          handlers.close.push(listener);
        },
        show() {
          return new Promise((resolve) => {
            overlay("预览：这里会展示插屏广告", [["关闭广告", () => resolve(call(handlers.close))]]);
          });
        },
      };
    },
    shareAppMessage(options) {
      const done = () => options.success && options.success();
      overlay("预览：这里会拉起转发面板", [["假装已经转发", done]]);
    },
    showSharePanel(options) {
      host.shareAppMessage(options);
    },
    showShareMenu() {},
    onShareAppMessage() {},
    vibrateShort() {},
    setKeepScreenOn() {},
  };

  globalThis.__MG_WEB_HOST__ = host;
})();
