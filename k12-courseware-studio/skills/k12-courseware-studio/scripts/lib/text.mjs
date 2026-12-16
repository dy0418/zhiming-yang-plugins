// 行内标记与文字度量。design.json、slides.json 里的所有文字都先经过这里，课件和文档共用一套写法：
//   **粗体**   ==强调==   ^{上标}   _{下标}（单字符可省花括号：x^2、H_2O）   $LaTeX 行内公式$   \n 换行
// 连续三个以上的下划线按填空线原样保留，不当作下标。行内公式转成 Unicode 近似写法；
// 需要分式、根号的展示公式用 formula 块，由 formula.py 渲染成图片。

const CJK = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/;

const SYM = {
  times: "×", div: "÷", cdot: "·", pm: "±", mp: "∓",
  le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", equiv: "≡", sim: "∼", propto: "∝",
  rightarrow: "→", to: "→", leftarrow: "←", leftrightarrow: "↔", Rightarrow: "⇒", Leftrightarrow: "⇔",
  longrightarrow: "⟶", rightleftharpoons: "⇌", uparrow: "↑", downarrow: "↓", rightuparrow: "⇗",
  circ: "°", degree: "°", infty: "∞", angle: "∠", triangle: "△", perp: "⊥", parallel: "∥",
  because: "∵", therefore: "∴", in: "∈", notin: "∉", subset: "⊂", subseteq: "⊆", cup: "∪", cap: "∩",
  emptyset: "∅", varnothing: "∅", forall: "∀", exists: "∃", sum: "∑", int: "∫", prod: "∏",
  ldots: "…", cdots: "⋯", dots: "…", prime: "′", dprime: "″", ldotp: "⋅", cdotp: "⋅",
  pi: "π", alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", zeta: "ζ", eta: "η",
  theta: "θ", iota: "ι", kappa: "κ", lambda: "λ", mu: "μ", nu: "ν", xi: "ξ", rho: "ρ", sigma: "σ", tau: "τ",
  upsilon: "υ", phi: "ϕ", varphi: "φ", chi: "χ", psi: "ψ", omega: "ω",
  Gamma: "Γ", Delta: "Δ", Theta: "Θ", Lambda: "Λ", Xi: "Ξ", Pi: "Π", Sigma: "Σ", Phi: "Φ", Psi: "Ψ", Omega: "Ω",
  sin: "sin", cos: "cos", tan: "tan", cot: "cot", sec: "sec", csc: "csc", log: "log", ln: "ln", lg: "lg",
  lim: "lim", max: "max", min: "min", exp: "exp", arccos: "arccos", arcsin: "arcsin", arctan: "arctan",
  quad: "　", qquad: "　　", lvert: "|", rvert: "|", langle: "⟨", rangle: "⟩", ast: "∗", star: "⋆",
  nabla: "∇", partial: "∂", hookrightarrow: "↪", longleftarrow: "⟵",Longrightarrow: "⟹", hbar: "ℏ",
  lceil: "⌈", rceil: "⌉", lfloor: "⌊", rfloor: "⌋", backslash: "\\", surd: "√", S: "§",
};
const MATHBB = { R: "ℝ", N: "ℕ", Z: "ℤ", Q: "ℚ", C: "ℂ", P: "ℙ" };
const ACCENTS = { vec: "\u20d7", bar: "\u0304", overline: "\u0305", hat: "\u0302", widehat: "\u0302", dot: "\u0307", ddot: "\u0308", tilde: "\u0303", widetilde: "\u0303" };
const SPACES = { ",": " ", ";": " ", ":": " ", "!": "", " ": " ", "\\": " " };
const SKIP = new Set(["left", "right", "big", "Big", "bigg", "Bigg", "bigl", "bigr", "Bigl", "Bigr", "biggl", "biggr", "displaystyle", "limits", "nolimits", "mathstrut"]);

// 片段压成一行纯文字：压进分式、根号里的上下标用 ^ 和 _ 标出，免得 x 的平方被读成 x 乘 2
const flat = (pieces) => pieces.map((p) => (p.sup ? `^${p.text}` : p.sub ? `_${p.text}` : p.text)).join("");
const REL = new Set(["≤", "≥", "≠", "≈", "≡", "∼", "∝", "→", "←", "↔", "⇒", "⇔", "⟶", "⇌", "∵", "∴", "∈", "∉", "⊂", "⊆", "∪", "∩", "×", "÷", "∓"]);
const wrapTerm = (t) => (/[-+]/.test(t) ? `(${t})` : t);

// 把 LaTeX 子集解析成片段：[{ text, sup?, sub? }]。认不出的命令记进 warns，并按原名保留，方便在渲染图里发现。
export function texToUnicode(src, warns = []) {
  const s = String(src ?? "");
  const out = [];
  let i = 0;
  const emit = (text, extra = {}) => { if (text) out.push({ text, ...extra }); };
  const readCmd = () => {
    i += 1;
    const m = /^[a-zA-Z]+/.exec(s.slice(i));
    if (m) { i += m[0].length; return m[0]; }
    const c = s[i] || "";
    i += 1;
    return c;
  };
  // 读 {…} 里的原文，不解析，用于 \text{…} 这类原样输出的命令
  const readRaw = () => {
    while (s[i] === " ") i += 1;
    if (s[i] !== "{") { const c = s[i] || ""; i += 1; return c; }
    const start = ++i;
    let depth = 1;
    while (i < s.length && depth) {
      if (s[i] === "{") depth += 1;
      else if (s[i] === "}") depth -= 1;
      if (depth) i += 1;
    }
    const raw = s.slice(start, i);
    i += 1;
    return raw;
  };
  const unit = () => {
    while (s[i] === " ") i += 1;
    if (s[i] === "{") { i += 1; return parse(true); }
    if (s[i] === "\\") return atom(readCmd());
    const c = s[i] || "";
    i += 1;
    return c ? [{ text: c }] : [];
  };
  const paren = (pieces) => (/[-+]/.test(flat(pieces)) ? [{ text: "(" }, ...pieces, { text: ")" }] : pieces);
  const symbol = (t) => (REL.has(t) ? [{ text: ` ${t} ` }] : [{ text: t }]); // 关系符和运算符两侧留空
  function atom(cmd) {
    if (cmd === "frac" || cmd === "dfrac" || cmd === "tfrac") {
      const a = unit(), b = unit();
      return [...paren(a), { text: "/" }, ...paren(b)];
    }
    if (cmd === "sqrt") {
      let n = "";
      if (s[i] === "[") { const end = s.indexOf("]", i); n = s.slice(i + 1, end); i = end + 1; }
      const x = unit();
      const mark = n === "3" ? "∛" : n === "4" ? "∜" : `${n}√`;
      return [{ text: mark }, ...(flat(x).length > 1 && !/^∛|^∜/.test(mark) ? [{ text: "(" }] : []), ...x, ...(flat(x).length > 1 && !/^∛|^∜/.test(mark) ? [{ text: ")" }] : [])];
    }
    if (["text", "mathrm", "operatorname", "mathbf", "textbf", "mathit", "textrm", "mathsf", "boldsymbol"].includes(cmd)) return [{ text: readRaw() }];
    if (cmd === "mathbb") { const x = readRaw(); return [{ text: [...x].map((c) => MATHBB[c] || c).join("") }]; }
    if (ACCENTS[cmd]) return unit().map((p) => ({ ...p, text: [...p.text].map((c) => `${c}${ACCENTS[cmd]}`).join("") }));
    if (["stackrel", "overset", "underset"].includes(cmd)) {
      const first = unit(), second = unit();
      return cmd === "underset" ? [...first.map((p) => ({ ...p, sub: true })), ...second] : [...second, ...first.map((p) => ({ ...p, sup: true }))];
    }
    if (cmd === "xrightarrow" || cmd === "xleftarrow") {
      let below = "";
      if (s[i] === "[") { const end = s.indexOf("]", i); below = s.slice(i + 1, end); i = end + 1; }
      const above = readRaw();
      return [{ text: `${cmd === "xrightarrow" ? "→" : "←"}${above ? `(${above})` : ""}${below ? `[${below}]` : ""}` }];
    }
    if (cmd in SPACES) return [{ text: SPACES[cmd] }];
    if (SKIP.has(cmd)) return [];
    if (cmd === "%" || cmd === "{" || cmd === "}" || cmd === "_" || cmd === "^" || cmd === "$" || cmd === "&" || cmd === "#" || cmd === "~") return [{ text: cmd === "&" || cmd === "~" ? " " : cmd }];
    if (cmd === "ce") { warns.push(`行内公式里有 \\ce{…}（化学式），请改写成文字加下标，如 2H_{2} + O_{2}`); return [{ text: readRaw() }]; }
    if (SYM[cmd] !== undefined) return symbol(SYM[cmd]);
    if (/^[a-zA-Z]$/.test(cmd)) return [{ text: cmd }];
    warns.push(`公式里有不认识的命令 \\${cmd}，已按原名保留`);
    return [{ text: cmd }];
  }
  function parse(inBrace) {
    const pieces = [];
    while (i < s.length) {
      if (inBrace && s[i] === "}") { i += 1; return pieces; }
      if (s[i] === " " || s[i] === "~" || s[i] === "&") { i += 1; continue; }
      if (s[i] === "{") { pieces.push(...unit()); continue; }
      if (s[i] === "^" || s[i] === "_") {
        const mark = s[i];
        i += 1;
        const target = unit();
        if (!target.length) { pieces.push({ text: mark }); continue; }
        if (mark === "^" && flat(target) === "°") { pieces.push(...target); continue; }
        pieces.push(...target.map((p) => ({ ...p, [mark === "^" ? "sup" : "sub"]: true })));
        continue;
      }
      if (s[i] === "\\") { pieces.push(...atom(readCmd())); continue; }
      const c = s[i];
      i += 1;
      pieces.push({ text: c });
    }
    return pieces;
  }
  return parse(false);
}

// 对错符号：✓ ✗ 这类符号多数中文字体里没有，显示时会被换成别的字体（✗ 常被画成斜体 x）。统一成课堂常用的 √ 和 ×。
const MARKS = { "\u2717": "\u00d7", "\u2718": "\u00d7", "\u274c": "\u00d7", "\u2612": "\u00d7", "\u2713": "\u221a", "\u2714": "\u221a", "\u2611": "\u221a" };
const normalize = (text) => text.replace(/[\u2717\u2718\u274c\u2612\u2713\u2714\u2611]/g, (c) => MARKS[c]);

// 把一段带标记的文字解析成 runs：[{ text, bold?, mark?, sup?, sub? } | { br: true }]
export function parseInline(input, warns = []) {
  const s = normalize(String(input ?? ""));
  const runs = [];
  let buf = "";
  let i = 0;
  const flush = () => { if (buf) runs.push({ text: buf }); buf = ""; };
  const script = (at) => {
    // 读取 ^ 或 _ 后面的花括号组或单个记号，返回 { content, len }；花括号不闭合时 content 为空串
    if (s[at] === "{") {
      let depth = 0;
      for (let j = at + 1; j < s.length; j += 1) {
        if (s[j] === "{") depth += 1;
        else if (s[j] === "}") {
          if (depth === 0) return { content: s.slice(at + 1, j), len: j - at + 1 };
          depth -= 1;
        }
      }
      return { content: "", len: 1 };
    }
    const m = /^\\[a-zA-Z]+|\\.|[^]/.exec(s.slice(at));
    return { content: m ? m[0] : "", len: m ? m[0].length : 0 };
  };
  while (i < s.length) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "n") { flush(); runs.push({ br: true }); i += 2; continue; }
    if (ch === "\n") { flush(); runs.push({ br: true }); i += 1; continue; }
    const mark = s.startsWith("**", i) ? "**" : s.startsWith("==", i) ? "==" : "";
    if (mark) {
      const end = s.indexOf(mark, i + 2);
      if (end > i + 2) {
        flush();
        runs.push(...parseInline(s.slice(i + 2, end), warns).map((r) => ({ ...r, [mark === "**" ? "bold" : "mark"]: true })));
        i = end + 2;
      } else { buf += mark; i += 2; }
      continue;
    }
    if (ch === "$") {
      const end = s.indexOf("$", i + 1);
      if (end > i + 1) { flush(); runs.push(...texToUnicode(s.slice(i + 1, end), warns)); i = end + 1; continue; }
    }
    if (ch === "_" && s[i + 1] === "_") {
      while (s[i] === "_") { buf += "_"; i += 1; }
      continue;
    }
    if ((ch === "^" || ch === "_") && i + 1 < s.length && !/[\s_^$]/.test(s[i + 1])) {
      const { content, len } = script(i + 1);
      flush();
      const pieces = texToUnicode(content, warns);
      if (ch === "^" && pieces.length && flat(pieces) === "°") runs.push(...pieces);
      else runs.push(...pieces.map((p) => ({ ...p, [ch === "^" ? "sup" : "sub"]: true })));
      i += 1 + len;
      continue;
    }
    buf += ch;
    i += 1;
  }
  flush();
  return merge(runs);
}

// 合并相邻且格式相同的片段，免得一个字一个 run
function merge(runs) {
  const out = [];
  for (const r of runs) {
    const last = out[out.length - 1];
    if (last && !r.br && !last.br && ["bold", "mark", "sup", "sub"].every((k) => !!r[k] === !!last[k])) last.text += r.text;
    else out.push({ ...r });
  }
  return out;
}

export const textOf = (runs) => runs.map((r) => (r.br ? "\n" : r.text)).join("");
export const plain = (input, warns) => textOf(parseInline(input, warns));

// ---------- 度量：估算一段文字在给定宽度里排几行 ----------
// 微软雅黑的行高约为字号的 1.32 倍；排版时把行距设成同样的精确值，估算和实际才能对得上。
export const LINE = 1.34;
const NARROW = /[\s.,;:'"!|il[\]()\/`]/;
export function charEm(ch) {
  const c = ch.codePointAt(0);
  if (CJK.test(ch)) return 1;
  if (c >= 0x2070 && c <= 0x209f) return 0.45; // 上标、下标数字
  if (c === 0xb2 || c === 0xb3 || c === 0xb9 || c === 0xb0) return 0.45;
  if (c >= 0x2190 && c <= 0x22ff) return 1; // 箭头和数学运算符在雅黑里是全角
  if (c >= 0x2460 && c <= 0x24ff) return 1; // 带圈数字
  if (c >= 0x2000 && c <= 0x206f) return 0.9; // 引号、破折号、省略号
  if (c >= 0x370 && c <= 0x3ff) return 0.62; // 希腊字母
  if (c >= 0x80 && c < 0x2000) return 0.6;
  if (c === " ") return 0.3;
  if (/[A-Z0-9]/.test(ch)) return 0.62;
  if (/[a-z]/.test(ch)) return 0.55;
  if (NARROW.test(ch)) return 0.32;
  return 0.6;
}
export function emWidth(runs) {
  let w = 0;
  for (const r of runs) {
    if (r.br) continue;
    let line = 0;
    for (const ch of String(r.text)) line += charEm(ch);
    w += line * (r.sup || r.sub ? 0.7 : 1);
  }
  return w;
}
// 一行能放几个字宽；余量系数 1.04 用来吸收西文不能断词带来的误差
export const lineCapacity = (boxW, fontSize) => (boxW * 72) / fontSize;
export function countLines(runs, boxW, fontSize) {
  const cap = lineCapacity(boxW, fontSize);
  const linesOf = (em) => Math.max(1, Math.ceil((em * 1.04) / cap));
  let lines = 0;
  let em = 0;
  for (const r of runs) {
    if (r.br) { lines += linesOf(em); em = 0; continue; }
    let w = 0;
    for (const ch of String(r.text)) w += charEm(ch);
    em += w * (r.sup || r.sub ? 0.7 : 1);
  }
  return Math.max(1, lines + (em > 0 ? linesOf(em) : 0)); // 结尾的换行不单独占一行
}
export const linesHeight = (lines, fontSize) => (lines * fontSize * LINE) / 72;
export const textHeight = (runs, boxW, fontSize) => linesHeight(countLines(runs, boxW, fontSize), fontSize);

// 从大到小挑第一个放得下的字号；都放不下就用最小字号，并记一条提示
export function fitSize(runs, boxW, boxH, sizes, where, warn, note = "文字放不下") {
  for (const size of sizes) if (textHeight(runs, boxW, size) <= boxH) return size;
  warn(`${where}：${note}，已用最小字号 ${sizes[sizes.length - 1]}pt，请精简文字`);
  return sizes[sizes.length - 1];
}
export const sizeLadder = (from, to, step = 2) => {
  const out = [];
  for (let s = from; s > to; s -= step) out.push(s);
  out.push(to);
  return out;
};
