// 生成一个多端小游戏工程：一套 CommonJS 源码，构建出微信、抖音、支付宝三个目录，并能在浏览器里先玩起来。
// 用法：node scaffold.mjs <目标目录> --name "<游戏名>" [--orientation portrait|landscape]
//      [--appid-wx <appid>] [--appid-tt <appid>] [--appid-my <appid>] [--ad-wx-rewarded <广告位>] ...
// 目标目录已存在配置文件时拒绝覆盖。
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fail, flags, today } from "./lib/cli.mjs";

const USAGE = "用法：node scaffold.mjs <目标目录> --name \"<游戏名>\" [--orientation portrait|landscape] [--appid-wx ..] [--appid-tt ..] [--appid-my ..] [--ad-<端>-<类型> <广告位>]";
const template = join(dirname(fileURLToPath(import.meta.url)), "lib", "template");
const ORIENTATIONS = ["portrait", "landscape"];

const args = flags(process.argv.slice(2), {
  usage: USAGE,
  value: ["name", "orientation", "appid-wx", "appid-tt", "appid-my", "ad-wx-rewarded", "ad-wx-interstitial", "ad-tt-rewarded", "ad-tt-interstitial", "ad-my-rewarded", "ad-my-interstitial"],
});
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
const [target] = args.positionals;
if (!target) fail(["scaffold 后面要跟目标目录。", USAGE]);
if (!args.value.name) fail(["用 --name \"<游戏名>\" 写上游戏名称。", USAGE]);
const orientation = args.value.orientation || "portrait";
if (!ORIENTATIONS.includes(orientation)) fail([`屏幕方向只能是 ${ORIENTATIONS.join(" 或 ")}。`]);

const project = resolve(process.env.CLAUDE_PROJECT_DIR ?? process.cwd(), target);
if (existsSync(join(project, "src", "config.js"))) fail([`${project} 里已经有一个小游戏工程（src/config.js 已存在），没有覆盖。要重新生成请换一个目录。`]);

// 复制模板：src、web、test 和两个脚本
for (const name of ["src", "web", "test"]) cpSync(join(template, name), join(project, name), { recursive: true });
for (const name of ["build.js", "dev.js"]) cpSync(join(template, name), join(project, name));
mkdirSync(join(project, "dist"), { recursive: true });

const config = {
  name: args.value.name,
  orientation,
  appids: { wechat: args.value["appid-wx"] || "", douyin: args.value["appid-tt"] || "", alipay: args.value["appid-my"] || "" },
  adUnits: {
    wechat: { rewarded: args.value["ad-wx-rewarded"] || "", interstitial: args.value["ad-wx-interstitial"] || "" },
    douyin: { rewarded: args.value["ad-tt-rewarded"] || "", interstitial: args.value["ad-tt-interstitial"] || "" },
    alipay: { rewarded: args.value["ad-my-rewarded"] || "", interstitial: args.value["ad-my-interstitial"] || "" },
  },
  interstitialEveryRounds: 3,
  // 微信在激励视频拉取失败时的兜底分享页（用户分享后获得奖励）。默认关掉：奖励不和分享挂钩。要开改成 true。
  rewardedFallbackShare: false,
  apiBase: "",
  share: { title: `来玩${args.value.name}！`, query: "" },
  legal: { isbn: "", softwareCopyright: "", ageRating: "" },
};
const configSource = [
  "// 全部配置都在这一个文件里。构建时每一端只带自己那一段，其它端的账号和广告位不会进包。",
  `// 生成日期：${today()}。appids 和广告位在各平台的开发者后台申请，先留空也能跑，只是没有广告和上传能力。`,
  "// legal 里填版号（ISBN）和软著登记号，开始画面会显示出来；没有版号的至少填软著登记号。ageRating 填 8+、12+ 或 16+，上支付宝时开始画面要标适龄提示。",
  `module.exports = ${JSON.stringify(config, null, 2)};`,
  "",
].join("\n");
writeFileSync(join(project, "src", "config.js"), configSource, "utf8");

const readme = `# ${config.name}

由「千万日活小游戏全链路」插件生成的多端小游戏工程（${today()}）。默认玩法是「方块闪避」，可以直接换成你自己的游戏。

## 怎么跑

\`\`\`shell
node test/run.js        # 无头自测：三端的假宿主各跑一遍主流程，不需要开发者工具和手机
node dev.js             # 本地预览：在浏览器里玩，广告和分享用面板代替
node build.js           # 三端构建：产出 dist/wechat、dist/douyin、dist/alipay
\`\`\`

构建后把各自的目录导入开发者工具：

| 端 | 目录 | 工具 |
| --- | --- | --- |
| 微信 | dist/wechat | 微信开发者工具，「导入」选这个目录 |
| 抖音 | dist/douyin | 抖音开发者工具，「导入」选这个目录 |
| 支付宝 | dist/alipay | 支付宝小程序开发者工具，或命令行 minidev（工程路径是 game.js 所在目录） |

## 目录

\`\`\`text
src/config.js        全部配置：名称、屏幕方向、三端的 appid 和广告位、服务端地址
src/platform.js      平台适配层：wx / tt / my 和浏览器的差异都在这里
src/services.js      能力封装：广告、分享、存档、埋点、登录、支付
src/game.js          玩法：可以直接整个换掉
src/main.js          入口：开始页、对局、结算页、按钮和前后台
web/                 浏览器预览用的页面和假宿主，不会进包
test/run.js          无头自测
build.js dev.js      构建和预览
\`\`\`

## 接下来

1. 在 src/config.js 里填三端的 appid 和广告位。广告位要等各平台的流量主开通后才有。
2. 把 src/game.js 换成自己的玩法，保持 createGame 返回的对象和抛出的事件不变。
3. 真机上逐项验收广告、分享、登录、支付——无头自测和浏览器预览验证不了这些。
4. 提审前用插件的自检脚本过一遍（见技能里的提审上架环节）。
`;
writeFileSync(join(project, "README.md"), readme, "utf8");

const filled = Object.values(config.appids).filter(Boolean).length;
console.log(`已生成《${config.name}》：${project}`);
console.log(`方向：${orientation === "portrait" ? "竖屏" : "横屏"}；已填 appid：${filled} / 3；已填广告位：${Object.values(config.adUnits).flat().filter(Boolean).length} / 6`);
console.log("下一步：node test/run.js 跑无头自测；node dev.js 在浏览器里预览；node build.js 构建三端。");
