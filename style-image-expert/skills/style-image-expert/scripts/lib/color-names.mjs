// 常见服装颜色的中文名和参考 hex。[hex, 中文名, 英文或别名, 色族]
// 用来把用户说的颜色名换成 hex，以及给一个 hex 找最接近的叫法。
// 同一个名字在不同品牌、不同面料上差别很大，这里的 hex 只是代表值。

export const COLOR_NAMES = [
  // 无彩色与冷调中性
  ["#000000", "黑", "black", "中性"],
  ["#363636", "炭灰", "charcoal", "中性"],
  ["#555555", "深灰", "dark gray", "中性"],
  ["#808080", "中灰", "gray", "中性"],
  ["#C0C0C0", "浅灰", "light gray", "中性"],
  ["#F4F4F4", "灰白", "off white", "中性"],
  ["#FFFFFF", "纯白", "white", "中性"],
  ["#1F3050", "藏青", "navy", "冷调中性"],
  ["#4E6E8E", "牛仔蓝", "denim blue", "冷调中性"],
  ["#708090", "灰蓝", "slate gray", "冷调中性"],
  ["#AEBFD0", "浅灰蓝", "light blue gray", "冷调中性"],
  // 暖调中性
  ["#FFFFF0", "象牙白", "ivory", "暖调中性"],
  ["#F5EFE0", "米白", "ecru", "暖调中性"],
  ["#F5E6C8", "奶油色", "cream", "暖调中性"],
  ["#DCD0BC", "燕麦色", "oatmeal", "暖调中性"],
  ["#C3B091", "卡其", "khaki", "暖调中性"],
  ["#C19A5B", "驼色", "camel", "暖调中性"],
  ["#9B8A78", "灰褐色", "taupe", "暖调中性"],
  ["#B5651D", "焦糖色", "caramel", "暖调中性"],
  ["#8B6B4A", "浅棕色", "light brown", "暖调中性"],
  ["#6B4A2F", "棕色", "brown", "暖调中性"],
  ["#4B3220", "深棕色", "dark brown", "暖调中性"],
  ["#3B2416", "巧克力色", "chocolate", "暖调中性"],
  // 金属色（用代表色表示）
  ["#D4AF37", "金色", "gold", "金属"],
  ["#C9CCD1", "银色", "silver", "金属"],
  ["#B76E79", "玫瑰金", "rose gold", "金属"],
  ["#8C6A3F", "古铜色", "bronze", "金属"],
  // 红与粉
  ["#C8102E", "正红", "true red", "红"],
  ["#E60012", "大红", "China red", "红"],
  ["#722F37", "酒红", "burgundy", "红"],
  ["#5E2028", "枣红", "dark red", "红"],
  ["#A6422F", "砖红", "brick red", "红"],
  ["#B7410E", "铁锈红", "rust", "红"],
  ["#E03C2F", "番茄红", "tomato red", "红"],
  ["#F58F7C", "珊瑚色", "coral", "红"],
  ["#EE9B8A", "三文鱼粉", "salmon", "红"],
  ["#A66E7B", "豆沙色", "mauve", "红"],
  ["#B23A64", "覆盆子色", "raspberry", "红"],
  ["#D81B8C", "玫红", "fuchsia", "红"],
  ["#E59AAE", "玫瑰粉", "rose pink", "粉"],
  ["#D8A7B1", "藕粉色", "dusty pink", "粉"],
  ["#F5B4A8", "桃粉色", "peach pink", "粉"],
  ["#F2A7C3", "粉色", "pink", "粉"],
  ["#F7CAD0", "樱花粉", "sakura pink", "粉"],
  ["#E3BC9A", "裸色", "nude", "粉"],
  // 橙
  ["#F7941D", "橘色", "orange", "橙"],
  ["#C45A21", "焦橙色", "burnt orange", "橙"],
  ["#C97B63", "陶土色", "terracotta", "橙"],
  ["#F6C8A0", "杏色", "apricot", "橙"],
  // 黄
  ["#FFF44F", "柠檬黄", "lemon", "黄"],
  ["#FFD100", "明黄", "bright yellow", "黄"],
  ["#C9A227", "芥末黄", "mustard", "黄"],
  ["#F9E9A0", "奶油黄", "butter yellow", "黄"],
  // 绿
  ["#9ACD32", "黄绿色", "yellow green", "绿"],
  ["#59A14F", "草绿色", "grass green", "绿"],
  ["#A8B79A", "鼠尾草绿", "sage green", "绿"],
  ["#8A9A5B", "苔藓绿", "moss green", "绿"],
  ["#6B8E23", "橄榄绿", "olive green", "绿"],
  ["#4B5320", "军绿色", "army green", "绿"],
  ["#228B22", "森林绿", "forest green", "绿"],
  ["#1F3D2B", "墨绿色", "dark green", "绿"],
  ["#175248", "松柏绿", "pine green", "绿"],
  ["#3CB371", "翡翠绿", "emerald green", "绿"],
  ["#217C7E", "孔雀绿", "peacock green", "绿"],
  ["#A0DCC2", "薄荷绿", "mint green", "绿"],
  // 蓝
  ["#87CEEB", "天蓝色", "sky blue", "蓝"],
  ["#A8CBE8", "粉蓝色", "powder blue", "蓝"],
  ["#7F9DBB", "雾霾蓝", "dusty blue", "蓝"],
  ["#30A9D9", "湖蓝色", "lake blue", "蓝"],
  ["#6495ED", "矢车菊蓝", "cornflower blue", "蓝"],
  ["#1E90FF", "电光蓝", "electric blue", "蓝"],
  ["#0047AB", "宝蓝色", "cobalt blue", "蓝"],
  ["#002FA7", "克莱因蓝", "Klein blue", "蓝"],
  ["#1E4FD8", "皇家蓝", "royal blue", "蓝"],
  // 紫
  ["#BFA2E8", "薰衣草紫", "lavender", "紫"],
  ["#C8A2C8", "香芋紫", "lilac", "紫"],
  ["#A79BC4", "灰紫色", "dusty lavender", "紫"],
  ["#7B2FBE", "紫罗兰", "violet", "紫"],
  ["#6B2E5F", "茄紫色", "eggplant", "紫"],
  ["#4B2E83", "深紫色", "deep purple", "紫"],
];

// 常见别名：说法 → 色名表里的名字
const ALIAS = {
  藏蓝: "藏青",
  米色: "米白",
  白色: "纯白",
  灰色: "中灰",
  黄色: "明黄",
  红色: "正红",
  咖啡: "棕色",
  褐色: "棕色",
  粉红: "粉色",
  肤色: "裸色",
  肉色: "裸色",
  深蓝色: "藏青",
  深绿色: "墨绿色",
  绿色: "草绿色",
  蓝色: "天蓝色",
  紫色: "紫罗兰",
  橙色: "橘色",
  橘黄: "橘色",
};

const noSe = (s) => s.replace(/色$/, "");

// 名字 → hex。认不出返回 null。
// 依次试：原样、「黑色 → 黑」去掉「色」字、别名、名字被包含在更长的说法里（「雾霾蓝大衣」找到「雾霾蓝」）。
export function lookupColorName(name) {
  const raw = String(name ?? "").trim();
  const key = raw.toLowerCase().replace(/\s+/g, "");
  if (!key) return null;
  for (const [hex, zh, en] of COLOR_NAMES) {
    if (zh === raw || noSe(zh) === noSe(raw) || en.toLowerCase().replace(/\s+/g, "") === key) return hex;
  }
  if (ALIAS[raw] || ALIAS[noSe(raw)]) {
    const want = ALIAS[raw] || ALIAS[noSe(raw)];
    const hit = COLOR_NAMES.find(([, zh]) => zh === want || noSe(zh) === noSe(want));
    if (hit) return hit[0];
  }
  let best = null;
  for (const [hex, zh] of COLOR_NAMES) {
    if (zh.length >= 2 && raw.includes(zh) && (!best || zh.length > best.zh.length)) best = { hex, zh };
  }
  return best ? best.hex : null;
}

// 金属色的名称，用来检查一身里有没有混用
export const METAL_NAMES = COLOR_NAMES.filter((c) => c[3] === "金属").map((c) => c[1]);
