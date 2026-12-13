/* xhs-note 卡片模板运行时。
 * 读取 window.__PAGE__（渲染脚本注入：{deck, style, page, index, total, order}），
 * 生成一页并挂到 #card，再把字号整体缩放到内容不溢出，最后把检测结果写进 <html data-fit>。 */
(function () {
  'use strict';

  var P = window.__PAGE__ || {};
  var deck = P.deck || {};
  var meta = deck.meta || {};
  var style = P.style || {};
  var page = P.page || {};
  var idx = P.index || 0;   // 页序，0 起，含封面
  var total = P.total || 1;
  var order = P.order || 0;  // 内页序，1 起
  var root = document.documentElement;
  var card = document.getElementById('card');
  var broken = [];          // 加载失败的图片地址
  var titlePx = 0;

  /* ---------- 小工具 ---------- */
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function arr(v) { return v == null || v === '' ? [] : Array.isArray(v) ? v : [v]; }
  function str(v) { return v == null ? '' : String(v); }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function itemOf(it) { return it && typeof it === 'object' ? it : { t: str(it) }; }
  function hyphen(k) { return k.replace(/[A-Z]/g, function (c) { return '-' + c.toLowerCase(); }); }

  /* 文本里的 **加粗** 生效，换行符换成 <br>；文字只走 textContent，不会被当成 HTML。 */
  function rich(node, text) {
    str(text).split('\n').forEach(function (line, i) {
      if (i) node.appendChild(el('br'));
      line.split('**').forEach(function (seg, j) {
        if (!seg) return;
        node.appendChild(j % 2 ? el('b', '', seg) : document.createTextNode(seg));
      });
    });
    return node;
  }

  function focusVal(f) {
    if (f == null || str(f) === '') return null;
    f = str(f).trim();
    return /^\d+(\.\d+)?$/.test(f) ? '50% ' + f + '%' : f;   // 纯数字当作纵向百分比
  }
  function imgEl(spec) {
    var s = (spec && typeof spec === 'object') ? spec : { src: str(spec) };
    var img = el('img');
    var pos = focusVal(s.focus);
    if (pos) img.style.setProperty('--pos', pos);
    img.addEventListener('error', function () { img.classList.add('broken'); broken.push(s.src || '(空)'); });
    img.src = s.src || '';
    return img;
  }
  function media(spec, opt) {
    var m = el('div', 'media' + (opt.inFlow ? '' : ' abs'));
    m.dataset.frame = opt.frame || 'square';
    m.appendChild(imgEl(spec));
    if (opt.caption) m.appendChild(el('div', 'media-caption', opt.caption));
    return m;
  }

  /* ---------- 风格令牌 ---------- */
  function applyStyle(s) {
    var rs = root.style, pal = s.palette || {}, k;
    for (k in pal) if (pal[k]) rs.setProperty('--' + hyphen(k), String(pal[k]));
    if (s.cardLine) rs.setProperty('--card-line', s.cardLine);
    var f = s.font || {};
    card.dataset.ft = f.title || 'sans';
    card.dataset.fb = f.body || 'sans';
    card.dataset.fl = f.latin || 'sans';
    rs.setProperty('--title-w', f.titleWeight || 800);
    rs.setProperty('--body-w', f.bodyWeight || 400);
    rs.setProperty('--track', (f.tracking == null ? 0.02 : f.tracking) + 'em');
    card.dataset.bg = s.bg || 'solid';
    card.dataset.card = s.card || 'soft';
    card.dataset.head = s.head || 'plain';
    card.dataset.badge = s.badge || 'circle';
    card.dataset.kicker = s.kicker || 'pill';
    card.dataset.frame = s.frame || 'none';
    rs.setProperty('--radius', (s.radius == null ? 24 : s.radius) + 'px');
    if (s.css) document.head.appendChild(el('style', '', String(s.css)));
  }

  function buildDeco(list) {
    var d = el('div', 'deco abs');
    list.forEach(function (name) {
      if (name === 'blob') { d.appendChild(el('i', 'd-blob b1')); d.appendChild(el('i', 'd-blob b2')); }
      else if (name === 'ring') d.appendChild(el('i', 'd-ring'));
      else if (name === 'sparkle') { d.appendChild(el('i', 'd-sparkle s1')); d.appendChild(el('i', 'd-sparkle s2')); d.appendChild(el('i', 'd-sparkle s3')); }
      else if (name === 'star') { d.appendChild(el('i', 'd-star t1')); d.appendChild(el('i', 'd-star t2')); d.appendChild(el('i', 'd-star t3')); }
      else if (name === 'tape') d.appendChild(el('i', 'd-tape'));
      else if (name === 'dots') d.appendChild(el('i', 'd-dots'));
      else if (name === 'cross') ['c1', 'c2', 'c3', 'c4'].forEach(function (c) { d.appendChild(el('i', 'd-cross ' + c)); });
    });
    return d;
  }
  function buildStickers(list) {
    var box = el('div', 'stickers abs');
    list.forEach(function (s, i) { box.appendChild(el('span', 'stk k' + (i % 3 + 1), str(s))); });
    return box;
  }

  /* ---------- 通用文字部件 ---------- */
  function kicker(text) { return el('div', 'kicker', str(text)); }

  function titleSpecs(v) {
    var out = [];
    arr(v).forEach(function (item) {
      if (item && typeof item === 'object') {
        var t = str(item.t != null ? item.t : item.text).trim();
        if (t) out.push({ t: t, mark: item.mark });
      } else {
        str(item).split('\n').forEach(function (s) { s = s.trim(); if (s) out.push({ t: s }); });
      }
    });
    return out;
  }
  function titleBlock(specs, effect) {
    var t = el('div', 'title');
    specs.forEach(function (spec) {
      var line = el('span', 'tl');
      var m = spec.mark === true ? effect : (spec.mark || 'none');
      if (m && m !== 'none' && m !== 'plain') {
        line.classList.add('has-mk');
        line.appendChild(el('span', 'mk mk-' + m, spec.t));
      } else {
        line.textContent = spec.t;
      }
      t.appendChild(line);
    });
    return t;
  }
  /* 标题按最长一行的实测宽度放大，刚好占满内容区，再夹在上下限之间。
   * 缩到下限仍放不下的行改为自动换行，而不是溢出画面。 */
  function sizeTitle(t, minPx, maxPx) {
    var lines = t.children, avail = t.clientWidth, w = 0, i;
    t.style.fontSize = '100px';
    for (i = 0; i < lines.length; i++) w = Math.max(w, lines[i].getBoundingClientRect().width);
    t.style.fontSize = '';
    if (!w || !avail) return 0;
    var size = Math.max(minPx, Math.min(maxPx, Math.floor(avail * 100 / w)));
    t.style.setProperty('--ts', size / 10 + 'rem');
    if (size === minPx) {
      for (i = 0; i < lines.length; i++) {
        if (lines[i].getBoundingClientRect().width > avail) lines[i].classList.add('wrap');
      }
    }
    return size;
  }
  /* 金句字号：先按字数估一个起点，再按实测的各行宽度微调，
   * 避免末行只剩一两个字。返回最终字号（px）。 */
  function sizeQuote(q, len) {
    var avail = (q.parentElement.clientWidth || 1050) * 0.94;  // 用父容器的宽度：金句盒本身是收缩宽度
    var cpl = Math.max(6, Math.min(14, 6 + len / 6));         // 每行目标字数，随长度增加
    var size = Math.max(50, Math.min(108, Math.floor(avail / cpl)));
    function lines() {                                        // 实测行宽：按行顶归组
      var rg = document.createRange(), rows = {}, i;
      rg.selectNodeContents(q);
      var rects = rg.getClientRects();
      for (i = 0; i < rects.length; i++) {
        var r = rects[i];
        if (!r.width) continue;
        var key = Math.round(r.top / 8);
        rows[key] = { bottom: Math.max(rows[key] ? rows[key].bottom : 0, r.bottom), left: Math.min(rows[key] ? rows[key].left : 1e9, r.left), right: Math.max(rows[key] ? rows[key].right : 0, r.right) };
      }
      return Object.keys(rows).sort(function (a, b) { return rows[a].bottom - rows[b].bottom; })
        .map(function (key) { return rows[key].right - rows[key].left; });
    }
    var widths = [1], guard = 0;
    while (guard++ < 16) {
      q.style.setProperty('--qs', size / 10 + 'rem');
      widths = lines();
      var last = widths[widths.length - 1], widest = Math.max.apply(null, widths);
      if (widths.length <= 5 && (widths.length === 1 || last >= widest * 0.42)) break;
      if (size <= 50) break;
      size = Math.max(50, Math.round(size * 0.962));
    }
    return size;
  }

  function tags(list) {
    var w = el('div', 'tags');
    list.forEach(function (t) { if (str(t).trim()) w.appendChild(el('span', 'tag', str(t).trim())); });
    return w;
  }

  /* ---------- 封面 ---------- */
  function buildCover(layout) {
    var c = el('div', 'content cover');
    var pre = [];
    var minT = 92, maxT = 192;
    var pf = page.frame || style.photoFrame || 'rounded';
    var inset = page.inset != null ? !!page.inset : !!style.photoInset;

    if (layout === 'photo') {
      var pos = page.pos || 'bottom', sc = page.scrim || style.scrim || 'dark';
      var s1 = el('div', 'scrim abs');
      card.dataset.pos = pos;
      card.dataset.scrimOn = sc;
      s1.dataset.scrim = sc;
      s1.dataset.pos = pos;
      pre.push(media(page.image, { frame: 'square' }), s1);
      minT = 84; maxT = 150;
    } else if (layout === 'split') {
      var w = el('div', 'media-wrap abs');
      var polar = pf === 'polaroid';
      card.dataset.inset = inset ? '1' : '0';
      if (polar) w.classList.add('polaroid');
      w.appendChild(media(page.image, { frame: pf, inFlow: true, caption: polar ? str(page.caption) : '' }));
      pre.push(w);
      minT = 84; maxT = 150;
    } else if (layout === 'grid') {
      var imgs = arr(page.images).length ? arr(page.images) : arr(page.image);
      card.dataset.inset = inset ? '1' : '0';
      var w2 = el('div', 'media-wrap abs');
      var cg = el('div', 'collage');
      cg.dataset.n = Math.min(4, Math.max(2, imgs.length));
      imgs.slice(0, 4).forEach(function (s) {
        var cell = el('div', 'cg-cell');
        cell.appendChild(imgEl(s));
        cg.appendChild(cell);
      });
      w2.appendChild(cg);
      pre.push(w2);
      minT = 84; maxT = 150;
    }
    if (arr(page.items).length) { minT = 84; maxT = 160; }     // 带预览清单的封面，标题让出位置

    if (str(page.kicker).trim()) c.appendChild(kicker(page.kicker));
    c.appendChild(titleBlock(titleSpecs(page.title), page.mark || style.titleEffect || 'marker'));
    if (str(page.subtitle).trim()) c.appendChild(rich(el('p', 'subtitle'), page.subtitle));
    if (arr(page.items).length) {
      var cl = el('div', 'cover-list');
      arr(page.items).forEach(function (it, i) {
        var row = el('div', 'cl-item');
        row.appendChild(el('span', 'cl-num', pad2(i + 1)));
        row.appendChild(rich(el('span', 'cl-t'), itemOf(it).t));
        cl.appendChild(row);
      });
      c.appendChild(cl);
    }
    if (arr(page.tags).length) c.appendChild(tags(page.tags));
    return { pre: pre, content: c, minT: minT, maxT: maxT };
  }

  /* ---------- 内页 ---------- */
  function head() {
    var h = el('div', 'p-head');
    h.appendChild(el('div', 'p-index', str(page.index || pad2(order))));
    h.appendChild(rich(el('h2', 'p-title'), page.heading));
    return h;
  }
  function point(it, i) {
    var o = itemOf(it);
    var n = el('div', 'pt');
    n.appendChild(el('div', 'n', pad2(i + 1)));
    var b = el('div', 'pt-b');
    if (str(o.t).trim()) b.appendChild(rich(el('div', 'pt-t'), o.t));
    if (str(o.d).trim()) b.appendChild(rich(el('div', 'pt-d'), o.d));
    n.appendChild(b);
    return n;
  }
  function paragraphs(b, lead) {
    b.classList.add('text');
    if (str(lead).trim()) b.appendChild(rich(el('div', 'text-lead'), lead));
    var ps = arr(page.paragraphs).length ? arr(page.paragraphs) : str(page.text).split(/\n\s*\n/);
    ps.forEach(function (p) { if (str(p).trim()) b.appendChild(rich(el('p'), p)); });
  }
  function cmpCell(v, kind) {
    var d = el('div', 'cmp-c ' + kind);
    d.appendChild(el('i', 'ico ico-' + (kind === 'bad' ? 'x' : 'ok')));
    d.appendChild(rich(el('span', 'cmp-t'), v));
    return d;
  }
  function body(layout) {
    var b = el('div', 'p-body');
    var items = arr(page.items).map(itemOf);
    if (layout === 'points') {
      b.classList.add('pts');
      items.forEach(function (it, i) { b.appendChild(point(it, i)); });
    } else if (layout === 'cards') {
      var g = el('div', 'cards');
      g.dataset.n = items.length;
      items.forEach(function (it) {
        var x = el('div', 'cx');
        if (str(it.emoji).trim()) x.appendChild(el('div', 'cx-emoji', str(it.emoji).trim()));
        if (str(it.t).trim()) x.appendChild(rich(el('div', 'cx-t'), it.t));
        if (str(it.d).trim()) x.appendChild(rich(el('div', 'cx-d'), it.d));
        g.appendChild(x);
      });
      b.appendChild(g);
    } else if (layout === 'steps') {
      var s = el('div', 'steps');
      items.forEach(function (it, i) {
        var st = el('div', 'st');
        st.appendChild(el('div', 'n', pad2(i + 1)));
        var sb = el('div', 'st-b');
        if (str(it.t).trim()) sb.appendChild(rich(el('div', 'st-t'), it.t));
        if (str(it.d).trim()) sb.appendChild(rich(el('div', 'st-d'), it.d));
        st.appendChild(sb);
        s.appendChild(st);
      });
      b.appendChild(s);
    } else if (layout === 'compare') {
      var cmp = page.compare || page;
      var L = cmp.left || {}, R = cmp.right || {};
      var li = arr(L.items), ri = arr(R.items);
      var wrap = el('div', 'cmp');
      var hd = el('div', 'cmp-head');
      hd.appendChild(el('div', 'cmp-h bad', str(L.title || '以前')));
      hd.appendChild(el('div', 'cmp-h good', str(R.title || '现在')));
      wrap.appendChild(hd);
      for (var i = 0, n = Math.max(li.length, ri.length); i < n; i++) {
        var row = el('div', 'cmp-row');
        row.appendChild(cmpCell(li[i], 'bad'));
        row.appendChild(cmpCell(ri[i], 'good'));
        wrap.appendChild(row);
      }
      b.appendChild(wrap);
    } else if (layout === 'quote') {
      b.classList.add('quote');
      b.appendChild(el('div', 'q-mark', '\u201C'));
      b.appendChild(rich(el('div', 'q-text'), page.text || page.quote));
      if (str(page.by).trim()) b.appendChild(el('div', 'q-by', str(page.by)));
      if (str(page.note).trim()) b.appendChild(rich(el('div', 'q-note'), page.note));
    } else if (layout === 'photo-text') {
      if (items.length) {
        b.classList.add('pts', 'compact');
        items.forEach(function (it, i) { b.appendChild(point(it, i)); });
      } else {
        paragraphs(b);
      }
    } else {
      paragraphs(b, page.lead);
    }
    return b;
  }
  function foot() {
    var f = el('div', 'p-foot');
    var brand = page.brand !== undefined ? page.brand : meta.brand;
    if (str(brand).trim()) f.appendChild(el('span', 'pf-brand', str(brand).trim()));
    if (meta.pageNumbers !== false) f.appendChild(el('span', 'pf-num', pad2(idx + 1) + ' / ' + pad2(total)));
    return f;
  }
  function buildContent(layout) {
    var c = el('div', 'content page');
    var pre = [];
    if (layout === 'photo-text') {
      var inset = page.inset != null ? !!page.inset : !!style.photoInset;
      var pf = page.frame || style.photoFrame || 'rounded';
      if (pf === 'polaroid' || !inset) pf = 'square';
      card.dataset.inset = inset ? '1' : '0';
      var w = el('div', 'media-wrap abs');
      w.appendChild(media(page.image, { frame: pf, inFlow: true }));
      pre.push(w);
    }
    if (str(page.heading).trim()) c.appendChild(head());
    c.appendChild(body(layout));
    c.appendChild(foot());
    return { pre: pre, content: c };
  }

  /* ---------- 结尾页 ---------- */
  function buildEnd() {
    var c = el('div', 'content cover end');
    if (str(page.kicker).trim()) c.appendChild(kicker(page.kicker));
    c.appendChild(titleBlock(titleSpecs(page.title || '先点赞收藏'), page.mark || style.titleEffect || 'marker'));
    if (str(page.text).trim()) c.appendChild(rich(el('p', 'subtitle'), page.text));
    if (page.cta !== false) c.appendChild(el('div', 'cta', str(page.cta || '点赞 · 收藏 · 关注')));
    var brand = page.brand !== undefined ? page.brand : meta.brand;
    if (str(brand).trim()) c.appendChild(el('div', 'brand', str(brand).trim()));
    if (arr(page.tags).length) c.appendChild(tags(page.tags));
    return { pre: [], content: c, minT: 72, maxT: 132 };
  }

  /* ---------- 适配检测 ---------- */
  function inFlow(content) {
    var list = [];
    (function walk(n) {
      for (var i = 0; i < n.children.length; i++) {
        var ch = n.children[i];
        if (ch.classList.contains('abs')) continue;
        list.push(ch);
        walk(ch);
      }
    })(content);
    return list;
  }
  function fit() {
    var content = card.querySelector('.content');
    var wrap = card.querySelector('.media-wrap');
    var layout = card.dataset.layout;
    var cs = getComputedStyle(content);
    var nodes = inFlow(content);
    var main = nodes.filter(function (n) { return !n.closest('.p-foot'); });

    function bounds(list) {
      var lo = Infinity, hi = -Infinity, hx = [];
      list.forEach(function (n) {
        if (n.tagName === 'BR') return;
        var r = n.getBoundingClientRect();
        if (r.width || r.height) { if (r.top < lo) lo = r.top; if (r.bottom > hi) hi = r.bottom; }
        if (n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 2) hx.push((n.className || n.tagName).split(' ')[0]);
      });
      return { lo: lo, hi: hi, hx: hx };
    }
    function limits() {
      var box = content.getBoundingClientRect();
      return { top: box.top + parseFloat(cs.paddingTop), limit: box.bottom - parseFloat(cs.paddingBottom) };
    }
    /* 图片区的下沿；拍立得的相纸比外框矮，只看相纸 */
    function mediaBottom() {
      var inner = wrap.querySelector('.media, .collage');
      var b = inner ? inner.getBoundingClientRect().bottom : 0;
      return polaroid ? b : Math.max(b, wrap.getBoundingClientRect().bottom);
    }
    function clash(top) { return !!wrap && top < mediaBottom() + (layout === 'photo-text' ? 8 : 28); }

    var k = 1, guard = 0;
    root.style.setProperty('--k', k);
    /* 1) 文字压到图片上，或者底部放不下：先收缩图片区，文字大小不动 */
    var polaroid = !!(wrap && wrap.querySelector('.media') && wrap.querySelector('.media').dataset.frame === 'polaroid');
    var range = { split: [963, 560], grid: [896, 560], 'photo-text': [card.dataset.inset === '1' ? 800 : 762, 460] }[layout];
    var size, min;
    if (wrap) {
      size = polaroid ? 88 : range[0];
      min = polaroid ? 48 : range[1];
      card.style.setProperty(polaroid ? '--pw' : '--media-h', size + (polaroid ? '%' : 'px'));
      while (guard++ < 80) {
        var over = bounds(nodes).hi > limits().limit + 1.5;
        if (!(clash(bounds(main).lo) || over) || size <= min) break;
        size -= polaroid ? 2 : 16;
        card.style.setProperty(polaroid ? '--pw' : '--media-h', size + (polaroid ? '%' : 'px'));
      }
    }
    /* 2) 仍然放不下：整体缩小字号 */
    while ((bounds(nodes).hi > limits().limit + 1.5 || clash(bounds(main).lo)) && k > 0.6 && guard++ < 140) {
      k = Math.round((k - 0.025) * 1000) / 1000;
      root.style.setProperty('--k', k);
    }
    var all = bounds(nodes), m = bounds(main), l = limits();
    pruneStickers(content, wrap, layout);
    return {
      k: k,
      overflow: all.hi > l.limit + 1.5 || clash(m.lo),
      fill: isFinite(m.hi) ? Math.round(((m.hi - m.lo) / (l.limit - l.top)) * 100) / 100 : 0,
      hx: all.hx.concat(bounds([content]).hx),
      broken: broken.slice(),
      title: Math.round(titlePx * k)
    };
  }
  /* 贴纸和小件装饰不压文字；上图下文的版式里，贴纸也不压图片。压到了就把它藏起来。 */
  function pruneStickers(content, wrap, layout) {
    var lines = [];
    (function walk(n) {
      for (var i = 0; i < n.childNodes.length; i++) {
        var c = n.childNodes[i];
        if (c.nodeType === 3) {
          if (c.nodeValue.trim()) {
            var rg = document.createRange();
            rg.selectNodeContents(c);
            lines = lines.concat([].slice.call(rg.getClientRects()));
          }
        } else if (c.nodeType === 1 && c.tagName !== 'BR') walk(c);
      }
    })(content);
    var zones = wrap && layout !== 'photo' ? [wrap.getBoundingClientRect()] : [];
    [].slice.call(card.querySelectorAll('.stk, .deco .d-star, .deco .d-sparkle, .deco .d-dots')).forEach(function (s) {
      var r = s.getBoundingClientRect();
      if (!(r.width || r.height)) return;
      var hit = lines.concat(zones).some(function (t) {
        return t.left < r.right - 8 && t.right > r.left + 8 && t.top < r.bottom - 8 && t.bottom > r.top + 8;
      });
      if (hit) s.style.display = 'none';
    });
  }
  /* 等图片加载完再截图。不用 img.decode()：无头浏览器的虚拟时钟下它可能不返回。 */
  function imagesReady() {
    var imgs = [].slice.call(card.querySelectorAll('img'));
    return Promise.all(imgs.map(function (img) {
      return new Promise(function (resolve) {
        if (img.complete) return resolve();          // 已加载，或已失败
        img.addEventListener('load', resolve, { once: true });
        img.addEventListener('error', resolve, { once: true });
        setTimeout(resolve, 3000);                   // 兜底：远程图片卡住时不拖住整页
      });
    })).then(function () {
      return new Promise(function (resolve) {        // 再等两帧，确保图片已经画进画面
        var done = false;
        function fin() { if (!done) { done = true; resolve(); } }
        if (window.requestAnimationFrame) requestAnimationFrame(function () { requestAnimationFrame(fin); });
        setTimeout(fin, 400);
      });
    });
  }

  /* ---------- 主流程 ---------- */
  function assemble(part, deco, stickers) {
    card.appendChild(el('div', 'bg'));
    if (deco.length) card.appendChild(buildDeco(deco));
    (part.pre || []).forEach(function (n) { card.appendChild(n); });
    card.appendChild(el('div', 'frame'));
    card.appendChild(part.content);
    if (stickers.length) card.appendChild(buildStickers(stickers));
  }

  async function main() {
    applyStyle(style);
    var type = page.type || 'content';
    var layout = page.layout || (type === 'cover' ? 'big-title' : type === 'end' ? 'end' : 'points');
    var part;
    card.dataset.type = type;
    card.dataset.layout = layout;
    if (type === 'cover') part = buildCover(layout);
    else if (type === 'end') part = buildEnd();
    else part = buildContent(layout);

    var deco = page.deco !== undefined ? arr(page.deco) : (type === 'content' || layout === 'photo') ? [] : arr(style.deco);
    if (layout === 'split' || layout === 'grid') deco = deco.filter(function (d) { return d !== 'tape'; });   // 顶部被图片占着
    var stickers = page.stickers !== undefined ? arr(page.stickers) : type === 'content' ? [] : arr(style.stickers);
    part.content.dataset.align = page.align || (type === 'content' ? 'left' : style.align || 'center');
    assemble(part, deco, stickers.slice(0, 3));

    var t = part.content.querySelector('.title');
    if (t) titlePx = sizeTitle(t, part.minT, part.maxT);
    var q = part.content.querySelector('.q-text');          // 必须挂到页面后再量，量的是真实行宽
    if (q) titlePx = sizeQuote(q, str(page.text || page.quote).length);

    await imagesReady();
    var rep = fit();

    var msgs = [];
    if (rep.overflow) msgs.push('内容超出画面：请删减本页文字');
    else if (rep.k < 0.85) msgs.push('字号已缩到 ' + Math.round(rep.k * 100) + '%：建议删减本页文字');
    if (rep.hx.length) msgs.push('有文字超出宽度：请缩短标题或增加换行');
    if (rep.broken.length) msgs.push('有 ' + rep.broken.length + ' 张图片加载失败：检查路径');
    if (msgs.length) {
      var w = el('div', 'xhs-warn');
      msgs.forEach(function (m) { w.appendChild(el('span', '', '⚠ ' + m)); });
      card.appendChild(w);
    }
    root.dataset.fit = JSON.stringify(rep);
    root.dataset.ready = '1';
  }

  main().catch(function (err) {
    root.dataset.fit = JSON.stringify({ k: 1, overflow: false, fill: 0, hx: [], broken: [], title: 0, error: String(err && err.message || err) });
    root.dataset.ready = '1';
    var w = el('div', 'xhs-warn');
    w.appendChild(el('span', '', '⚠ 模板出错：' + String(err && err.message || err)));
    card.appendChild(w);
  });
})();
