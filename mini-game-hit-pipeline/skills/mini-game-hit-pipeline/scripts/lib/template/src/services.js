// 能力封装：把适配层的接口包成游戏里直接调用的几件事——看广告、分享、存档、埋点、登录、支付。
// 这里也是合规的关口：奖励只跟「看完激励视频」挂钩，不跟分享挂钩；分享只在用户点击时发起。
const { createApi, detect } = require("./platform.js");

function createServices(options) {
  const api = (options && options.api) || createApi(detect());
  const config = (options && options.config) || require("./config.js");
  const kind = api.kind;
  const adUnits = (config.adUnits && config.adUnits[kind]) || {};
  const pending = [];
  let roundsSinceInterstitial = 0;
  let session = null;

  // ---------- 埋点 ----------
  // 先交给平台的埋点接口（事件要在管理后台先建好），同时攒在自己的队列里，有服务端地址时批量上报。
  function track(event, data) {
    const payload = { event, data: data || {}, at: Date.now() };
    api.report(event, payload.data);
    pending.push(payload);
    if (pending.length >= 20) flush();
  }
  function flush() {
    if (!config.apiBase || !pending.length) return Promise.resolve(false);
    const batch = pending.splice(0, pending.length);
    return api.request({ url: `${config.apiBase}/events`, method: "POST", data: { platform: kind, events: batch } }).then(
      () => true,
      () => {
        pending.unshift(...batch); // 发不出去就留到下次
        return false;
      },
    );
  }

  // ---------- 广告 ----------
  // 返回 rewarded（看完了）、skipped（中途关了）、unavailable（没配广告位或没接口）、failed（拉取失败）
  function rewarded() {
    return api.showRewardedVideo(adUnits.rewarded, { disableFallbackSharePage: !config.rewardedFallbackShare }).then(
      (res) => {
        track("ad_rewarded_close", { ended: res.ended ? 1 : 0 });
        return res.ended ? "rewarded" : "skipped";
      },
      (err) => {
        track("ad_rewarded_fail", { code: err.code });
        return err.code === "no_ad_unit" || err.code === "unsupported" ? "unavailable" : "failed";
      },
    );
  }
  // 插屏按局数节流：每 N 局结算时才尝试一次，失败的次数不计入
  function interstitial() {
    roundsSinceInterstitial += 1;
    if (roundsSinceInterstitial < config.interstitialEveryRounds) return Promise.resolve("skipped");
    roundsSinceInterstitial = 0;
    return api.showInterstitial(adUnits.interstitial).then(
      () => "shown",
      (err) => {
        roundsSinceInterstitial = config.interstitialEveryRounds - 1; // 这次没展示成，下一局再试
        return err.code === "no_ad_unit" || err.code === "unsupported" ? "unavailable" : "failed";
      },
    );
  }

  // ---------- 分享 ----------
  // 只能在用户点了「分享挑战」时调用。分享不发任何奖励：用利益换分享会被平台判成诱导分享。
  function shareChallenge(score) {
    const query = [`challenger=${score}`, config.share.query].filter(Boolean).join("&");
    track("share_tap", { score });
    return api.share({ title: `${config.share.title} 我拿了 ${score} 分，来挑战我`, query }).then(
      () => "shared",
      (err) => (err.code === "unsupported" ? "unavailable" : "failed"),
    );
  }
  function enablePassiveShare() {
    api.enableShareMenu(() => ({ title: config.share.title, query: config.share.query }));
  }

  // ---------- 存档 ----------
  const save = {
    best() {
      return Number(api.storage.get("best", 0)) || 0;
    },
    setBest(score) {
      if (score > save.best()) api.storage.set("best", score);
    },
  };

  // ---------- 登录 ----------
  // 没有服务端地址时拿到登录凭证也没有用处，直接返回 null；有地址时用 code 换自己的登录态。
  function login() {
    if (!config.apiBase) return Promise.resolve(null);
    if (session) return Promise.resolve(session);
    return api.login().then((result) => api.request({ url: `${config.apiBase}/login`, method: "POST", data: { platform: kind, code: result.code } })).then((data) => {
      session = data;
      return session;
    });
  }

  return {
    api,
    kind,
    config,
    track,
    flush,
    ads: { rewarded, interstitial, rewardedUnit: adUnits.rewarded || "", interstitialUnit: adUnits.interstitial || "" },
    share: { challenge: shareChallenge, enablePassive: enablePassiveShare },
    save,
    login,
    pay: (params) => api.pay(params),
    pendingEvents: () => pending.length,
  };
}

module.exports = { createServices };
