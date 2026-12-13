// 封面页面的自适应脚本：把标题缩到放得下为止，并把检测结果写回 <body data-fit>。
// 由 cover.mjs 注入每个封面的 HTML，最后由无头浏览器执行并回传。
(function () {
  function inside(inner, outer, tolerance) {
    var tol = tolerance || 1;
    return (
      inner.left >= outer.left - tol &&
      inner.right <= outer.right + tol &&
      inner.top >= outer.top - tol &&
      inner.bottom <= outer.bottom + tol
    );
  }

  function lines(el) {
    var lh = parseFloat(getComputedStyle(el).lineHeight);
    return lh ? Math.round(el.getBoundingClientRect().height / lh) : 0;
  }

  /** 内容盒：扣掉内边距。文字要落在内容盒里，才不会压到顶部留白和底部的账号名。 */
  function contentBox(el) {
    var rect = el.getBoundingClientRect();
    var cs = getComputedStyle(el);
    return {
      left: rect.left + parseFloat(cs.paddingLeft),
      top: rect.top + parseFloat(cs.paddingTop),
      right: rect.right - parseFloat(cs.paddingRight),
      bottom: rect.bottom - parseFloat(cs.paddingBottom),
    };
  }

  function childrenInside(col) {
    var rect = contentBox(col);
    var kids = col.children;
    for (var i = 0; i < kids.length; i += 1) {
      if (!inside(kids[i].getBoundingClientRect(), rect)) return false;
    }
    return true;
  }

  function fitText(shot, fit) {
    var targets = Array.prototype.slice.call(shot.querySelectorAll("[data-fit]"));
    targets.forEach(function (el) {
      var base = parseFloat(el.getAttribute("data-size"));
      var maxLines = parseInt(el.getAttribute("data-max-lines") || "3", 10);
      var minK = parseFloat(el.getAttribute("data-min") || "0.6");
      // 带手动换行的文字（data-lines）每一行都不许再折行，所以上限取两者中较小的。
      var explicit = parseInt(el.getAttribute("data-lines") || "0", 10);
      var limit = explicit > 1 ? Math.min(maxLines, explicit) : maxLines;
      var col = el.parentNode;
      function ok() {
        return el.scrollWidth <= el.clientWidth + 1 && lines(el) <= limit && childrenInside(col);
      }
      var lo = Math.round(base * minK);
      var hi = base;
      var best = lo;
      el.style.fontSize = hi + "px";
      if (ok()) {
        best = hi;
      } else {
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          el.style.fontSize = mid + "px";
          if (ok()) {
            best = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
      }
      el.style.fontSize = best + "px";
      fit.k = Math.min(fit.k, Math.round((best / base) * 100) / 100);
      fit.lines = Math.max(fit.lines, lines(el));
    });
  }

  function checkLayout(shot, fit) {
    var box = shot.getBoundingClientRect();
    var safeSize = Math.min(box.width, box.height);
    var safeRect = {
      left: box.left + (box.width - safeSize) / 2,
      top: box.top,
      right: box.left + (box.width + safeSize) / 2,
      bottom: box.bottom,
    };
    var all = Array.prototype.slice.call(
      shot.querySelectorAll("[data-check], [data-fit], .brand, .kicker, .sub, .by, .bubble"),
    );
    all.forEach(function (el) {
      var rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      if (!inside(rect, box)) {
        fit.overflow = true;
        var name = el.className || el.tagName.toLowerCase();
        if (fit.outside.indexOf(name) < 0) fit.outside.push(name);
      }
      if (el.hasAttribute("data-safe") && !inside(rect, safeRect, 2)) fit.safe = false;
    });
    Array.prototype.slice.call(shot.querySelectorAll("img")).forEach(function (img) {
      if (!img.complete || img.naturalWidth === 0) {
        fit.broken.push(String(img.getAttribute("src")).slice(-40));
      }
    });
  }

  function run() {
    var shot = document.getElementById("shot");
    if (!shot) return;
    var fit = { k: 1, lines: 0, overflow: false, safe: true, outside: [], broken: [] };
    fitText(shot, fit);
    checkLayout(shot, fit);
    document.body.setAttribute("data-fit", JSON.stringify(fit));
    document.body.setAttribute("data-ready", "1");
  }

  if (document.readyState === "complete") run();
  else window.addEventListener("load", run);
})();
