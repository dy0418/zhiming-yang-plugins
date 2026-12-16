// Assets loaded once: the calendar, the styling library and the watermark mask.
import { readFileSync } from "node:fs";

const load = (name) => JSON.parse(readFileSync(new URL(`../../assets/${name}`, import.meta.url), "utf8"));

export const CALENDAR = load("calendar.json");
export const LIBRARY = load("library.json");
export const LABEL_MASK_ASSET = load("label-mask.json");

const byId = (list) => new Map(list.map((item) => [item.id, item]));
export const LOOKS = byId(LIBRARY.looks);
export const SCENES = byId(LIBRARY.scenes);
export const ANGLES = byId(LIBRARY.angles);

export const SEASONS_ZH = { winter: "冬", spring: "春", summer: "夏", autumn: "秋" };
export const WEEKDAYS_ZH = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
