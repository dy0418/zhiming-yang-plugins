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

  /* 伪随机数：同一份 deck 每次渲染的结果一样，不同 deck 之间不一样。
   * 贴纸、胶带、便签的小偏移都从它取数，免得每套笔记像同一个模子倒出来的。 */
  function makeRng(text) {
    var h = 2166136261;
    String(text).split('').forEach(function (ch) { var c = ch.charCodeAt(0); h ^= c + (c << 8); h = (h * 16777619) >>> 0; });
    return function () {
      h = (h + 0x6D2B79F5) >>> 0;
      var t = h;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  var rand = makeRng(String(meta.seed != null ? meta.seed : (meta.title || '')) + '#' + idx);
  function jitter(range) { return Math.round((rand() * 2 - 1) * range); }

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
    rs.setProperty('--tilt', ((rand() * 2 - 1) * 1.3).toFixed(2) + 'deg');   // 纸片、便签的微小倾斜
    if (s.css) document.head.appendChild(el('style', '', String(s.css)));
  }

  /* 手绘批注：一段像用笔划出来的圈或箭头，颜色跟随强调色。 */
  function scribble(cls) {
    var NS = 'http://www.w3.org/2000/svg';
    var s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 260 90');
    s.setAttribute('class', 'd-scribble ' + cls);
    var p = document.createElementNS(NS, 'path');
    p.setAttribute('d', cls === 'c2'
      ? 'M18 44 C 40 10, 150 6, 208 24 C 244 38, 226 70, 150 76 C 84 82, 30 70, 38 44 C 46 26, 120 20, 176 28'
      : 'M8 52 C 50 22, 150 14, 244 20 M228 10 C 238 16, 244 20, 250 28 C 238 30, 230 34, 222 42');
    s.appendChild(p);
    return s;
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
      else if (name === 'scribble') { d.appendChild(scribble('c1')); d.appendChild(scribble('c2')); }
    });
    if (list.indexOf('tape') >= 0) d.style.setProperty('--tr', (rand() * 9 - 6).toFixed(1) + 'deg');
    return d;
  }
  function buildStickers(list) {
    var box = el('div', 'stickers abs');
    var base = [-10, 9, -6];
    list.forEach(function (s, i) {
      var n = el('span', 'stk k' + (i % 3 + 1), str(s));
      n.style.setProperty('--jx', jitter(18) + 'px');
      n.style.setProperty('--jy', jitter(18) + 'px');
      n.style.setProperty('--jr', (base[i % 3] + jitter(60) / 10).toFixed(1) + 'deg');
      box.appendChild(n);
    });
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
  /* 量一个文字块每一行的宽度：按行顶归组。 */
  function lineWidths(node) {
    var rg = document.createRange(), rows = {}, i;
    rg.selectNodeContents(node);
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
  /* 金句字号：先按字数估一个起点，再按实测的各行宽度微调，
   * 避免末行只剩一两个字。返回最终字号（px）。 */
  function sizeQuote(q, len, maxPx) {
    var avail = (q.parentElement.clientWidth || 1050) * 0.94;  // 用父容器的宽度：金句盒本身是收缩宽度
    var cpl = Math.max(6, Math.min(14, 6 + len / 6));         // 每行目标字数，随长度增加
    var size = Math.max(50, Math.min(maxPx || 108, Math.floor(avail / cpl)));
    var widths = [1], guard = 0;
    while (guard++ < 16) {
      q.style.setProperty('--qs', size / 10 + 'rem');
      widths = lineWidths(q);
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

  /* 对话封面里那条大气泡：从最大字号往下试，给每个字号打分——字大、末行不短、行数少的得分高。 */
  function sizeBubble(bub, maxPx, minPx, maxLines) {
    var best = null, size;
    for (size = maxPx; size >= minPx && size >= maxPx * 0.66; size -= 2) {
      bub.style.setProperty('--bs', size / 10 + 'rem');
      var w = lineWidths(bub), n = w.length;
      if (!n || n > maxLines) continue;
      var last = w[n - 1], widest = Math.max.apply(null, w);
      // 中间某一行只剩一两个字（孤字行）最难看，罚得比末行短更重
      var orphan = w.some(function (width, i) { return i < n - 1 && width < widest * 0.22; });
      var score = size - (n === 1 || last >= widest * 0.55 ? 0 : size * 0.35) - (orphan ? size * 0.6 : 0) - n * size * 0.04;
      if (!best || score > best.score) best = { size: size, score: score };
    }
    size = best ? best.size : minPx;
    bub.style.setProperty('--bs', size / 10 + 'rem');
    return size;
  }
  /* 大数字：按实测宽度放大到刚好占满它那一栏。 */
  function fitValue(v, maxPx, minPx, frac) {
    v.style.setProperty('--sv', '10rem');
    var w = v.getBoundingClientRect().width, avail = (v.parentElement.clientWidth || 0) * frac;
    v.style.setProperty('--sv', '');
    if (!w || !avail) return 0;
    var size = Math.max(minPx, Math.min(maxPx, Math.floor(avail * 100 / w)));
    v.style.setProperty('--sv', size / 10 + 'rem');
    return size;
  }
  /* 没写 mark 时默认强调第 at 行（从 0 数）。 */
  function autoMark(specs, at) {
    if (specs.length && !specs.some(function (s) { return s.mark; }) && specs[at]) specs[at].mark = true;
    return specs;
  }
  /* 把文字里的箭头单独包起来排小一号：大数字里它不该和数字一样大。 */
  function arrowize(node) {
    (function walk(n) {
      [].slice.call(n.childNodes).forEach(function (c) {
        if (c.nodeType === 3) {
          if (c.nodeValue.indexOf('\u2192') < 0) return;
          var frag = document.createDocumentFragment();
          c.nodeValue.split('\u2192').forEach(function (seg, j) {
            if (j) frag.appendChild(el('i', 'arr', '\u2192'));
            if (seg) frag.appendChild(document.createTextNode(seg));
          });
          n.replaceChild(frag, c);
        } else if (c.nodeType === 1 && c.tagName !== 'BR') walk(c);
      });
    })(node);
    return node;
  }

  /* ---------- 封面 ---------- */
  function buildCover(layout) {
    if (layout === 'poster') return buildPoster();
    if (layout === 'number') return buildNumber();
    if (layout === 'headline') return buildHeadline();
    if (layout === 'split-title') return buildSplitTitle();
    if (layout === 'sticky') return buildSticky();
    if (layout === 'note') return buildNote(true);
    if (layout === 'chat') return buildChat(true);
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

  /* ---------- 新封面：换的是骨架，不只是配色 ---------- */
  function buildPoster() {
    var c = el('div', 'content cover');
    if (str(page.badge).trim()) c.appendChild(el('div', 'po-badge', str(page.badge)));
    var main = el('div', 'po-main');
    if (str(page.top).trim()) main.appendChild(rich(el('div', 'po-top'), page.top));
    main.appendChild(titleBlock(autoMark(titleSpecs(page.title), 1), page.mark || style.titleEffect || 'brush'));
    if (str(page.subtitle).trim()) main.appendChild(rich(el('p', 'subtitle'), page.subtitle));
    if (str(page.note).trim()) main.appendChild(rich(el('div', 'po-note'), page.note));
    c.appendChild(main);
    return { pre: [], content: c, minT: 118, maxT: 250 };
  }
  function buildNumber() {
    var c = el('div', 'content cover');
    c.appendChild(rich(el('div', 'nu-label'), page.label || page.kicker || ''));
    c.appendChild(arrowize(titleBlock(titleSpecs(page.figure || page.title), page.mark || style.titleEffect || 'brush')));
    if (str(page.subtitle).trim()) c.appendChild(rich(el('p', 'subtitle'), page.subtitle));
    arr(page.items).forEach(function (ln) { c.appendChild(rich(el('div', 'nu-line'), itemOf(ln).t)); });
    return { pre: [], content: c, minT: 150, maxT: 320 };
  }
  function buildHeadline() {
    var c = el('div', 'content cover');
    var mast = el('div', 'hd-mast');
    mast.appendChild(el('span', 'hd-name', str(page.kicker || meta.title || '')));
    if (str(page.date).trim()) mast.appendChild(el('span', 'hd-date', str(page.date)));
    if (str(page.stamp).trim()) mast.appendChild(el('span', 'hd-stamp', str(page.stamp)));
    c.appendChild(mast);
    c.appendChild(titleBlock(autoMark(titleSpecs(page.title), 0), page.mark || style.titleEffect || 'none'));
    if (str(page.subtitle).trim()) c.appendChild(rich(el('p', 'subtitle'), page.subtitle));
    if (str(page.by).trim()) c.appendChild(rich(el('div', 'hd-by'), page.by));
    return { pre: [], content: c, minT: 104, maxT: 220 };
  }
  function buildSplitTitle() {
    var c = el('div', 'content cover');
    var top = page.top || {}, bot = page.bottom || {};
    var a = el('div', 'sp-half a'), b = el('div', 'sp-half b');
    a.appendChild(el('div', 'sp-label', str(top.label || '')));
    a.appendChild(titleBlock(titleSpecs(top.text || top.t), 'none'));
    b.appendChild(el('div', 'sp-label', str(bot.label || '')));
    b.appendChild(titleBlock(titleSpecs(bot.text || bot.t), 'none'));
    c.appendChild(a);
    c.appendChild(b);
    card.dataset.split = page.dir || 'col';
    var pre = [];
    if (page.vs !== false) pre.push(el('div', 'sp-vs abs', str(page.vs || 'VS')));
    return { pre: pre, content: c, minT: 84, maxT: 170 };
  }
  function buildSticky() {
    var c = el('div', 'content cover');
    var main = el('div', 'sk-main');
    if (str(page.top).trim()) main.appendChild(rich(el('div', 'sk-top'), page.top));
    main.appendChild(titleBlock(autoMark(titleSpecs(page.title), 1), page.mark || style.titleEffect || 'marker'));
    if (arr(page.items).length) {
      var l = el('div', 'sk-list');
      arr(page.items).forEach(function (it) {
        var o = itemOf(it);
        var row = el('div', 'sk-item' + (o.done ? ' done' : ''));
        row.appendChild(el('i', 'sk-box'));
        row.appendChild(rich(el('span', 'sk-t'), o.t));
        l.appendChild(row);
      });
      main.appendChild(l);
    }
    c.appendChild(main);
    card.dataset.sticky = page.color || 'yellow';
    var pre = [];
    if (str(page.note).trim()) { card.dataset.side = '1'; pre.push(rich(el('div', 'sk-side abs'), page.note)); }
    return { pre: pre, content: c, minT: 100, maxT: 200 };
  }
  /* 备忘录：顶栏和底栏是界面的样子，标题和条目是内容。 */
  function noteChrome() {
    var bar = el('div', 'nt-bar abs');
    bar.appendChild(el('span', 'nt-back', '\u2039 ' + str(page.folder || '备忘录')));
    bar.appendChild(el('span', 'nt-more', '\u2022\u2022\u2022'));
    var tools = el('div', 'nt-tools abs');
    for (var i = 1; i <= 4; i++) tools.appendChild(el('i', 'nt-ico i' + i));
    return [bar, tools];
  }
  function noteLines(box) {
    if (!arr(page.lines).length) return;
    var l = el('div', 'nt-lines');
    arr(page.lines).forEach(function (ln) {
      var o = itemOf(ln);
      if (!str(o.t).trim() && o.bullet == null) { l.appendChild(el('div', 'nt-line blank')); return; }
      var row = el('div', 'nt-line');
      if (o.bullet !== false) row.appendChild(el('span', 'nt-b', str(o.bullet || '\u2022')));
      row.appendChild(rich(el('span', 'nt-t'), o.t));
      l.appendChild(row);
    });
    box.appendChild(l);
  }
  function buildNote(isCover) {
    var c = el('div', 'content ' + (isCover ? 'cover' : 'page'));
    if (isCover && str(page.date).trim()) c.appendChild(el('div', 'nt-date', str(page.date)));
    c.appendChild(titleBlock(titleSpecs(isCover ? page.title : page.heading), page.mark || 'none'));
    noteLines(c);
    return { pre: noteChrome(), content: c, minT: isCover ? 58 : 50, maxT: isCover ? 104 : 82 };
  }
  /* 对话：me 是右边绿泡泡，其余是左边白泡泡。 */
  function chatChrome() {
    var chat = page.chat || {};
    var bar = el('div', 'ch-bar abs');
    bar.appendChild(el('span', 'ch-back', '\u2039'));
    var name = el('div', 'ch-name');
    name.appendChild(el('div', '', str(chat.with || meta.title || '')));
    if (str(chat.status).trim()) name.appendChild(el('div', 'ch-status', str(chat.status)));
    bar.appendChild(name);
    bar.appendChild(el('span', 'ch-more', '\u2022\u2022\u2022'));
    var input = el('div', 'ch-input abs');
    input.appendChild(el('i', 'ch-field'));
    input.appendChild(el('i', 'ch-send'));
    return [bar, input];
  }
  function chatBody() {
    var chat = page.chat || {};
    var body = el('div', 'ch-body');
    arr(chat.lines).forEach(function (ln) {
      var m = itemOf(ln);
      var me = m.from === 'me' || m.who === 'me';
      var row = el('div', 'msg ' + (me ? 'me' : 'them') + (m.big ? ' big' : ''));
      row.appendChild(el('div', 'ava', str(m.avatar || (me ? '我' : (chat.avatar || '答')))));
      row.appendChild(rich(el('div', 'bubble'), m.text || m.t));
      body.appendChild(row);
    });
    return body;
  }
  function buildChat(isCover) {
    var c = el('div', 'content ' + (isCover ? 'cover' : 'page'));
    c.appendChild(chatBody());
    return { pre: chatChrome(), content: c, minT: isCover ? 56 : 52, maxT: isCover ? 108 : 84, maxLines: isCover ? 3 : 4 };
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
    } else if (layout === 'table') {
      var t = page.table || {};
      var cols = arr(t.columns), rows = arr(t.rows).map(function (r) { return arr(r); });
      var widths = arr(t.widths);
      var g = el('div', 'tb');
      g.style.gridTemplateColumns = widths.length === cols.length ? widths.join(' ')
        : (cols.length === 3 ? '1.45fr 1fr 1fr' : 'repeat(' + cols.length + ', 1fr)');
      cols.forEach(function (name) { g.appendChild(rich(el('div', 'tb-h'), name)); });
      rows.forEach(function (r) {
        for (var ci = 0; ci < cols.length; ci++) g.appendChild(rich(el('div', 'tb-c' + (ci === 0 ? ' first' : '')), r[ci]));
      });
      b.appendChild(g);
    } else if (layout === 'stats') {
      var sg = el('div', 'stats');
      items.forEach(function (it) {
        var s = el('div', 'stat');
        s.appendChild(arrowize(rich(el('div', 'stat-val'), it.value || it.v || it.t)));
        var lab = el('div', 'stat-lab');
        if (str(it.label).trim()) lab.appendChild(rich(el('div', 'stat-name'), it.label));
        if (str(it.d).trim()) lab.appendChild(rich(el('div', 'stat-note'), it.d));
        s.appendChild(lab);
        sg.appendChild(s);
      });
      b.appendChild(sg);
    } else if (layout === 'checklist') {
      var cl = el('div', 'ckl');
      items.forEach(function (it) {
        var row = el('div', 'ck' + (it.done ? ' done' : ''));
        row.appendChild(el('i', 'ck-box'));
        var cb = el('div', 'ck-b');
        if (str(it.t).trim()) cb.appendChild(rich(el('div', 'ck-t'), it.t));
        if (str(it.d).trim()) cb.appendChild(rich(el('div', 'ck-d'), it.d));
        row.appendChild(cb);
        cl.appendChild(row);
      });
      b.appendChild(cl);
    } else if (layout === 'clip') {
      var k = page.clip || {};
      var box = el('div', 'clip');
      var bar = el('div', 'cl-bar');
      for (var d = 0; d < 3; d++) bar.appendChild(el('i', 'cl-dot'));
      bar.appendChild(el('div', 'cl-url', str(k.url || k.site || '')));
      box.appendChild(bar);
      var pg = el('div', 'cl-page');
      if (str(k.site).trim()) pg.appendChild(el('div', 'cl-site', str(k.site)));
      if (str(k.title).trim()) pg.appendChild(rich(el('div', 'cl-title'), k.title));
      var on = arr(k.mark).map(Number);
      arr(k.lines).forEach(function (ln, i) { pg.appendChild(rich(el('div', 'cl-line' + (on.indexOf(i) >= 0 ? ' on' : '')), ln)); });
      if (k.tag !== false) pg.appendChild(el('div', 'cl-tag', str(k.tag || '\u539f\u8BDD')));
      box.appendChild(pg);
      b.appendChild(box);
    } else if (layout === 'timeline') {
      var tl = el('div', 'tl');
      items.forEach(function (it) {
        var node = el('div', 'tl-item');
        if (str(it.t).trim()) node.appendChild(el('div', 'tl-t', str(it.t)));
        if (str(it.d).trim()) node.appendChild(rich(el('div', 'tl-d'), it.d));
        tl.appendChild(node);
      });
      b.appendChild(tl);
    } else if (layout === 'callout') {
      b.appendChild(rich(el('div', 'q-text co-text'), page.text || page.quote));
      if (arr(page.lines).length) {
        var co = el('div', 'co-lines');
        arr(page.lines).forEach(function (ln) { co.appendChild(rich(el('div', 'co-line'), ln)); });
        b.appendChild(co);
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
    if (layout === 'note') { var nt = buildNote(false); nt.content.appendChild(foot()); return nt; }
    if (layout === 'chat') { var ch = buildChat(false); ch.content.appendChild(foot()); return ch; }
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

  /* 手写字条式的结尾：一张贴着胶带的纸片，没有按钮。 */
  function buildEndNote() {
    var c = el('div', 'content cover end');
    var box = el('div', 'en-card');
    if (str(page.kicker).trim()) box.appendChild(kicker(page.kicker));
    box.appendChild(titleBlock(titleSpecs(page.title || '先点赞收藏'), page.mark || style.titleEffect || 'none'));
    if (str(page.text).trim()) box.appendChild(rich(el('div', 'en-text'), page.text));
    var brand = page.brand !== undefined ? page.brand : meta.brand;
    if (str(brand).trim()) box.appendChild(el('div', 'en-by', str(brand).trim()));
    if (arr(page.tags).length) box.appendChild(tags(page.tags));
    c.appendChild(box);
    return { pre: [], content: c, minT: 76, maxT: 150 };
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

    /* 纵向位置用布局值（offsetTop / offsetHeight），不受旋转、笔触这类装饰影响；
     * 元素相对于版心 content 的顶边。 */
    function relTop(n) {
      var t = 0;
      while (n && n !== content) { t += n.offsetTop; n = n.offsetParent; }
      return t;
    }
    function bounds(list) {
      var lo = Infinity, hi = -Infinity;
      list.forEach(function (n) {
        if (n.tagName === 'BR' || !(n.offsetWidth || n.offsetHeight)) return;
        var t = relTop(n);
        if (t < lo) lo = t;
        if (t + n.offsetHeight > hi) hi = t + n.offsetHeight;
      });
      return { lo: lo, hi: hi };
    }
    /* 文字是否超出宽度：按文字本身的矩形算。气泡尾巴、斜印章、笔触这些装饰件的伪元素伸出一点不算。 */
    function wideText(list) {
      var box = content.getBoundingClientRect();
      var left = box.left + parseFloat(cs.paddingLeft) - 16, right = box.right - parseFloat(cs.paddingRight) + 16, hx = [];
      function walk(x, owner) {
        for (var i = 0; i < x.childNodes.length; i++) {
          var c = x.childNodes[i];
          if (c.nodeType === 3) {
            if (!c.nodeValue.trim()) continue;
            var rg = document.createRange();
            rg.selectNodeContents(c);
            [].slice.call(rg.getClientRects()).forEach(function (r) {
              if (r.width && (r.right > right || r.left < left)) {
                var name = (owner.className || owner.tagName).split(' ')[0];
                if (hx.indexOf(name) < 0) hx.push(name);
              }
            });
          } else if (c.nodeType === 1 && c.tagName !== 'BR') walk(c, c);   // 只记直接装着这段文字的元素，不把祖先都报一遍
        }
      }
    list.forEach(function (n) { walk(n, n); });
    return hx;
  }
  /* 孤字行：自动换行只认字不认词，常把一个词的最后两个字挤到单独一行（「付款」断成「付 / 款」）。
   * 这里找的是多行文字块里最后一行只剩一两个字的，报给写稿的人去手动断行。只看里面只有行内元素的文字块。 */
  function orphanLines(list) {
    var out = [];
    list.forEach(function (n) {
      var inline = [].every.call(n.children, function (c) { return /^(B|I|BR|SPAN|A|EM|STRONG|SMALL|U)$/.test(c.tagName); });
      if (!inline) return;
      var w = lineWidths(n);
      if (w.length < 2) return;
      var fs = parseFloat(getComputedStyle(n).fontSize) || 10;
      var last = w[w.length - 1], widest = Math.max.apply(null, w);
      if (last > 0 && last < fs * 2.2 && last < widest * 0.25) {
        var name = (n.className || n.tagName).split(' ')[0];
        if (out.indexOf(name) < 0) out.push(name);
      }
    });
    return out;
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
      hx: wideText(nodes),
      orphans: orphanLines(nodes),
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
    [].slice.call(card.querySelectorAll('.stk, .deco .d-star, .deco .d-sparkle, .deco .d-dots, .deco svg, .sk-side')).forEach(function (s) {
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

  /* 装了可选字体时先等它加载完再量字宽，否则标题会按回退字体的宽度定字号。最多等 2.5 秒。 */
  function fontsReady() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    var loads = ['"XHS Hand"', '"XHS WenKai"', '"XHS Display"'].map(function (f) {
      return document.fonts.load('400 40px ' + f).catch(function () { return []; });
    });
    return Promise.race([Promise.all(loads), new Promise(function (done) { setTimeout(done, 2500); })]).then(function () { return undefined; });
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
    await fontsReady();
    applyStyle(style);
    var type = page.type || 'content';
    var layout = page.layout || (type === 'cover' ? 'big-title' : type === 'end' ? 'end' : 'points');
    var part;
    card.dataset.type = type;
    card.dataset.layout = layout;
    if (type === 'cover') part = buildCover(layout);
    else if (type === 'end') part = layout === 'end-note' ? buildEndNote() : buildEnd();
    else part = buildContent(layout);

    var deco = page.deco !== undefined ? arr(page.deco) : (type === 'content' || layout === 'photo') ? [] : arr(style.deco);
    if (layout === 'split' || layout === 'grid') deco = deco.filter(function (d) { return d !== 'tape'; });   // 顶部被图片占着
    var stickers = page.stickers !== undefined ? arr(page.stickers) : type === 'content' ? [] : arr(style.stickers);
    /* 备忘录和对话是「界面截图」的样子：风格自带的装饰和贴纸默认不要，页面上明确写了才放 */
    if (layout === 'note' || layout === 'chat') {
      if (page.deco === undefined) deco = [];
      if (page.stickers === undefined) stickers = [];
    }
    part.content.dataset.align = page.align || (type === 'content' ? 'left' : style.align || 'center');
    assemble(part, deco, stickers.slice(0, 3));

    /* 一页里有几个标题块（比如上下对比）时取最小的那个字号，几块一样大 */
    var ts = part.content.querySelectorAll('.title');
    if (ts.length) {
      var size = Math.min.apply(null, [].map.call(ts, function (t) { return sizeTitle(t, part.minT, part.maxT); }));
      [].forEach.call(ts, function (t) { t.style.setProperty('--ts', size / 10 + 'rem'); });
      titlePx = size;
    }
    var q = part.content.querySelector('.q-text');          // 必须挂到页面后再量，量的是真实行宽
    if (q) titlePx = sizeQuote(q, str(page.text || page.quote).length, layout === 'callout' ? 150 : 108);
    var bub = part.content.querySelector('.msg.big .bubble');
    if (bub) titlePx = sizeBubble(bub, part.maxT, part.minT, part.maxLines || 3);
    [].forEach.call(part.content.querySelectorAll('.stat-val'), function (v) { fitValue(v, 118, 60, 0.4); });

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
