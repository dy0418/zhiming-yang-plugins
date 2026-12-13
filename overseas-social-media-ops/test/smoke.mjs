// 自测：用示例文件把四个脚本各跑一遍，检查产物和关键输出。不需要联网，不装任何依赖。
// 运行：node test/smoke.mjs
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

const here = resolve(fileURLToPath(import.meta.url), "..");
const skill = join(here, "..", "skills", "overseas-social-media-ops");
const scripts = join(skill, "scripts");
const examples = join(skill, "references", "examples");
const work = mkdtempSync(join(tmpdir(), "overseas-social-ops-smoke-"));
const { readTable, readXmlParts } = await import(pathToFileURL(join(scripts, "lib", "tabular.mjs")).href);
const { colName } = await import(pathToFileURL(join(scripts, "lib", "xlsx.mjs")).href);

/** 最基础的 XML 闭合检查：标签必须正确嵌套闭合。声明、注释、自闭合的标签不算。返回空串表示没问题。 */
function wellFormed(xml) {
  const stack = [];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/([^\s>]+)|<([^\s/>]+)([^>]*)>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[1] !== undefined) {
      const top = stack.pop();
      if (top !== m[1]) return `</${m[1]}> 对不上还没闭合的 <${top ?? "（没有开标签）"}>`;
    } else if (m[2] !== undefined && !/\/\s*$/.test(m[3])) stack.push(m[2]);
  }
  return stack.length ? `<${stack[stack.length - 1]}> 没有闭合` : "";
}
// 工作簿里只要有一个部件不闭合，Excel 会报文件损坏，LibreOffice 会丢掉数字格式
const xmlErrors = (file) =>
  [...readXmlParts(readFileSync(file))].map(([name, xml]) => (wellFormed(xml) ? `${name}：${wellFormed(xml)}` : "")).filter(Boolean);

let passed = 0;
const failures = [];
const check = (label, ok, detail = "") => {
  if (ok) passed += 1;
  else failures.push(`${label}${detail ? `：${detail}` : ""}`);
};
const run = (script, args, options = {}) => {
  const result = spawnSync(process.execPath, [join(scripts, script), ...args], { encoding: "utf8", ...options });
  return { code: result.status, out: `${result.stdout ?? ""}${result.stderr ?? ""}` };
};

// ---------- analyze ----------
const en = run("analyze.mjs", [join(examples, "performance-example.csv"), "--platform", "youtube", "--out", join(work, "en"), "--xlsx", "--json"]);
check("analyze 示例：正常退出", en.code === 0, en.out);
const enMd = existsSync(join(work, "en.md")) ? readFileSync(join(work, "en.md"), "utf8") : "";
check("analyze 示例：24 条内容", enMd.includes("内容条数：24"), en.out.slice(0, 300));
check("analyze 示例：识别出 YouTube Studio 的列", enMd.includes("views ← Views") && enMd.includes("ctr ← Impression click-through rate"));
check("analyze 示例：分组对比按形式", enMd.includes("### 按形式") && enMd.includes("短视频") && enMd.includes("长视频"));
check("analyze 示例：点赞评论缺失时不编互动率", !enMd.includes("互动率 = (点赞"));
const enBook = existsSync(join(work, "en.xlsx")) ? readTable(join(work, "en.xlsx"), { sheet: "内容明细" }) : null;
check("analyze 示例：xlsx 能被读回且有 24 行数据", enBook && enBook.rows.length === 24 && enBook.headers[0] === "序号");
check("analyze 示例：JSON 可解析", (() => {
  try {
    const data = JSON.parse(readFileSync(join(work, "en.json"), "utf8"));
    return data.count === 24 && data.posts[0].views === 18711;
  } catch {
    return false;
  }
})());
check("analyze 示例：工作簿里每个 XML 部件都闭合", enBook && !xmlErrors(join(work, "en.xlsx")).length, enBook ? xmlErrors(join(work, "en.xlsx")).join("；") : "没有生成 xlsx");
const enParts = enBook ? readXmlParts(readFileSync(join(work, "en.xlsx"))) : new Map();
const enStyles = enParts.get("xl/styles.xml") ?? "";
const pctId = enStyles.match(/<numFmt numFmtId="(\d+)" formatCode="0\.0%"\/>/)?.[1];
const xfTags = enStyles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1].match(/<xf\b[^>]*>/g) ?? [];
const ctrCol = enBook ? enBook.headers.indexOf("曝光点击率") : -1;
const pctCell = (enParts.get("xl/worksheets/sheet1.xml") ?? "").match(new RegExp(`<c r="${colName(ctrCol)}2" s="(\\d+)"`));
check("analyze 示例：百分比单元格指向百分比数字格式", !!pctId && !!pctCell && xfTags[+pctCell[1]]?.includes(`numFmtId="${pctId}"`), `格式号 ${pctId}，单元格 ${pctCell?.[0] ?? "没找到"}`);
check("analyze 示例：整列为空的列不输出，有数据的列保留", !!enBook && !enBook.headers.includes("链接") && !enBook.headers.includes("点赞") && enBook.headers.includes("分享") && enBook.headers.includes("标记"), enBook ? enBook.headers.join("、") : "");

// 以自己生成的 xlsx 为输入：验证读取真实工作簿（内联字符串、稀疏列）
const roundTrip = run("analyze.mjs", [join(work, "en.xlsx"), "--sheet", "内容明细", "--platform", "youtube", "--out", join(work, "rt")]);
check("analyze 读回 xlsx：正常退出", roundTrip.code === 0, roundTrip.out);
const rtMd = existsSync(join(work, "rt.md")) ? readFileSync(join(work, "rt.md"), "utf8") : "";
check("analyze 读回 xlsx：日期从序列号或文本还原", rtMd.includes("2026-09-09"), rtMd.slice(0, 400));

// 中文表头 + 时长列：留存率和互动率都应该算出来
const zhRows = [
  "视频标题,发布日期,观看次数,点赞数,评论数,分享数,时长,平均观看时长,涨粉,形式,主题,平台",
  '"夜景怎么拍不糊","2026-10-05",12000,860,74,210,620,180,150,长视频,基础,YouTube',
  '"手机拍月亮","2026-10-12",31000,2900,310,980,540,150,420,长视频,基础,YouTube',
  '"三步构图","2026-10-14",45000,5200,260,1400,52,31,210,短视频,构图,TikTok',
  '"逆光人像","2026-10-16",8800,610,38,120,48,25,44,短视频,用光,TikTok',
  '"修图一分钟","2026-10-19",27000,4100,190,880,45,30,260,短视频,修图,TikTok',
  '"美食俯拍","2026-10-21",6100,380,22,70,600,190,70,长视频,构图,YouTube',
  '"器材别乱买","2026-10-23",2400,95,18,26,580,120,11,长视频,器材,YouTube',
  '"参数只调三个","2026-10-26",9800,700,66,190,640,205,96,长视频,基础,YouTube',
  '"拍照前问自己三个问题","2026-10-28",1500,40,9,12,560,95,5,长视频,流程,YouTube',
  '"窗口光人像","2026-10-30",19000,2500,120,540,40,27,170,短视频,用光,TikTok',
  '"车站修图三招","2026-11-02",16000,2100,98,410,44,29,140,短视频,修图,TikTok',
  '"对齐线歪了怎么办","2026-11-04",14000,1700,88,360,38,26,120,短视频,修图,TikTok',
];
writeFileSync(join(work, "zh.csv"), `\uFEFF${zhRows.join("\r\n")}\r\n`);
const zh = run("analyze.mjs", [join(work, "zh.csv"), "--out", join(work, "zh"), "--xlsx"]);
const zhMd = existsSync(join(work, "zh.md")) ? readFileSync(join(work, "zh.md"), "utf8") : "";
check("analyze 中文表头：正常退出", zh.code === 0, zh.out);
check("analyze 中文表头：12 条且字段全部自动识别", zhMd.includes("内容条数：12") && ["views ← 观看次数", "likes ← 点赞数", "subs_gained ← 涨粉", "avg_view_s ← 平均观看时长"].every((s) => zhMd.includes(s)), zh.out);
check("analyze 中文表头：算出留存率和互动率", zhMd.includes("留存率 = 平均观看时长 ÷ 视频时长") && zhMd.includes("互动率 = (点赞 + 评论 + 分享) ÷ 观看"));
check("analyze 中文表头：长视频中位留存 28.4%，触发「留存偏低」", zhMd.includes("留存偏低") && zhMd.includes("28.4%"), zh.out);
check("analyze 中文表头：按平台分组", zhMd.includes("### 按平台") && zhMd.includes("TikTok") && zhMd.includes("YouTube"));

const bad = run("analyze.mjs", [join(work, "zh.csv"), "--map", "views=不存在的列"]);
check("analyze：列名对不上时报错并退出 1", bad.code === 1 && bad.out.includes("表里找不到列"), bad.out.slice(0, 200));

// ---------- calendar ----------
const cal = run("calendar.mjs", [join(examples, "calendar-example.json"), "--dir", join(work, "cal")]);
const calMd = existsSync(join(work, "cal", "calendar.md")) ? readFileSync(join(work, "cal", "calendar.md"), "utf8") : "";
check("calendar 示例：正常退出", cal.code === 0, cal.out);
check("calendar 示例：30 条、4 周", calMd.includes("共 4 周，30 条内容"), cal.out);
check("calendar 示例：时差换算方向正确", calMd.includes("当地时间 + 13 小时") && calMd.includes("17:00（12-15 06:00）"), calMd.split("\n").slice(0, 8).join(" / "));
check("calendar 示例：查 out 第 3 周少排", calMd.includes("第 3 周 YouTube 短视频：计划 2 条，排了 1 条"));
const calBook = existsSync(join(work, "cal", "calendar.xlsx")) ? readTable(join(work, "cal", "calendar.xlsx"), { sheet: "日历" }) : null;
check("calendar 示例：xlsx 能读回且表头正确", calBook && calBook.rows.length === 30 && calBook.headers.join(",").includes("周次,日期,星期,时间"), calBook ? "" : cal.out);
const calPlan = existsSync(join(work, "cal", "calendar.xlsx")) ? readTable(join(work, "cal", "calendar.xlsx"), { sheet: "周排期" }) : null;
check("calendar 示例：周排期表有 4 行频率", calPlan && calPlan.rows.length === 4, "");
check("calendar 示例：工作簿里每个 XML 部件都闭合", calBook && !xmlErrors(join(work, "cal", "calendar.xlsx")).length, calBook ? xmlErrors(join(work, "cal", "calendar.xlsx")).join("；") : "没有生成 xlsx");

const badCal = { start: "2026-12-14", weeks: 2, cadence: { tiktok: 2 }, items: [
  { week: 1, day: "Mon", time: "19:00", platform: "tiktok", format: "short", title: "A" },
  { date: "2026-12-14", time: "19:00", platform: "tiktok", format: "short", title: "B" },
  { week: 9, day: "Mon", platform: "tiktok", format: "short", title: "C" },
  { week: 1, day: "Someday", platform: "youtube", format: "short", title: "D" },
  { week: 1, day: "Tue", platform: "youtube", title: "E" },
] };
writeFileSync(join(work, "bad.json"), JSON.stringify(badCal));
const badOut = run("calendar.mjs", [join(work, "bad.json"), "--dir", join(work, "badcal")]);
check("calendar：冲突、越界、缺字段一次报全并退出 1", badOut.code === 1 && ["时间冲突", "超出 1 到 2", "认不出来", "缺 format"].every((s) => badOut.out.includes(s)), badOut.out);
check("calendar：出错时不写文件", !existsSync(join(work, "badcal", "calendar.md")));

// ---------- revenue ----------
const rev = run("revenue.mjs", [join(examples, "revenue-example.json"), "--out", join(work, "rev")]);
const revMd = existsSync(join(work, "rev.md")) ? readFileSync(join(work, "rev.md"), "utf8") : "";
check("revenue 示例：正常退出", rev.code === 0, rev.out);
check("revenue 示例：合计 775.50 – 895.50", revMd.includes("USD775.50 – USD895.50"), rev.out);
check("revenue 示例：联盟带货 30 单 360 美元", revMd.includes("30 单") && revMd.includes("USD360.00"));
check("revenue 示例：算出门槛达成月份", /约 20\d\d-\d\d-\d\d（1\.4 个月）/.test(revMd), rev.out);

// ---------- ops ----------
const root = join(work, "overseas-social-ops");
const project = join(root, "mia-photo-tips");
const empty = run("ops.mjs", ["status", "--root", root]);
check("ops：没有项目时给出新建提示", empty.code === 0 && empty.out.includes("还没有项目"), empty.out);
check("ops：init 建出十个阶段目录", run("ops.mjs", ["init", project, "--name", "Mia Photo Tips", "--stage", "cold-start"]).code === 0);
check("ops：status 指出第一步", run("ops.mjs", ["status", project]).out.includes("下一步：建档与体检（brief）"));
check("ops：产物没齐时拒绝标记完成", run("ops.mjs", ["done", project, "brief"]).code === 1);
mkdirSync(join(project, "01-brief"), { recursive: true });
writeFileSync(join(project, "01-brief", "brief.md"), "# 档案\n");
check("ops：产物齐了可以标记完成", run("ops.mjs", ["done", project, "brief"]).out.includes("下一步：定位与人设"));
check("ops：done 后面的阶段受 reopen 影响", (() => {
  run("ops.mjs", ["done", project, "positioning", "--allow-missing", "--note", "待补"]);
  const reopened = run("ops.mjs", ["reopen", project, "brief"]).out;
  return reopened.includes("定位与人设 受影响");
})());
const status = run("ops.mjs", ["status", project]).out;
check("ops：status 把受影响的阶段标成需重做", status.includes("! 定位与人设"), status);
check("ops：记录决策和假设后 status 显示出来", (() => {
  run("ops.mjs", ["assume", project, "--note", "先做英语市场"]);
  run("ops.mjs", ["decide", project, "--note", "主平台 YouTube"]);
  const text = run("ops.mjs", ["status", project]).out;
  return text.includes("待确认假设：先做英语市场") && text.includes("决策：主平台 YouTube");
})());
const list = run("ops.mjs", ["status", "--root", root]).out;
check("ops：项目列表显示进度（重开后已完成 0/9，可选阶段不计入）", list.includes("Mia Photo Tips") && list.includes("已完成 0/9"), list);
check("ops：不认识的阶段名报错", run("ops.mjs", ["done", project, "nope"]).code === 1);
check("ops：目录名不合规时报错", run("ops.mjs", ["init", join(root, "Bad Name"), "--name", "x"]).code === 1);

rmSync(work, { recursive: true, force: true });
console.log(`自测：${passed} 项通过，${failures.length} 项失败`);
for (const failure of failures) console.log(`  - ${failure}`);
process.exit(failures.length ? 1 : 0);
