// 浏览器里的极简模块加载器。dev.js 把 src/ 下每个 CommonJS 文件包成 __mg.define(名字, 工厂函数)，这里按需执行并解析 require("./x.js")。
(function () {
  const definitions = {};
  const cache = {};

  function normalize(from, id) {
    const out = [];
    for (const part of `${from}/${id}`.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") out.pop();
      else out.push(part);
    }
    return out.join("/");
  }

  function load(name) {
    if (cache[name]) return cache[name].exports;
    if (!definitions[name]) throw new Error(`找不到模块 ${name}`);
    const module = { exports: {} };
    cache[name] = module;
    const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
    const require = (id) => {
      if (id.charAt(0) !== ".") throw new Error(`只支持相对路径的 require：${id}`);
      return load(normalize(dir, id));
    };
    try {
      definitions[name](module, module.exports, require, name, dir);
    } catch (error) {
      // 记下错误并在控制台抛出，同时把这次失败的模块从缓存里拿掉，改完代码刷新就能重试
      window.__mg.lastError = error;
      delete cache[name];
      throw error;
    }
    return module.exports;
  }

  window.__mg = {
    define(name, factory) {
      definitions[name] = factory;
    },
    require: load,
    lastError: null,
  };
})();
