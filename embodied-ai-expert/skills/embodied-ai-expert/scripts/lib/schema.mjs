// 计算脚本的输入处理：把命令行参数和 JSON 文件里的值按「规格」核对、补默认值，并把问题一次报全。
import { readJson, fail } from "./cli.mjs";

const toNumber = (raw) => Number(String(raw).replace(/[,\s%]/g, ""));

const showDefault = (def) => {
  if (def.type === "percent") return `${(def.default * 100).toFixed(1)}%`;
  return String(def.default);
};

/** 把数组类输入（如负载清单、物料清单）的每一行核对一遍必填子字段，并换成数值 */
function resolveArray(raw, key, def, errors) {
  if (!Array.isArray(raw)) {
    errors.push(`「${def.label}」要写成数组，请放进 JSON 文件用 --in 传入（字段 ${key}）`);
    return undefined;
  }
  if (!raw.length) {
    errors.push(`「${def.label}」是空数组（字段 ${key}）`);
    return undefined;
  }
  const out = [];
  raw.forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      errors.push(`「${def.label}」第 ${index + 1} 行不是对象`);
      return;
    }
    const row = { ...item };
    const broken = [];
    for (const field of def.fields ?? []) {
      const spec = def.fieldTypes?.[field] ?? "number";
      const value = row[field];
      if (value === undefined || value === null || value === "") {
        if (def.requiredFields?.includes(field)) broken.push(field);
        continue;
      }
      if (spec === "number") {
        const number = toNumber(value);
        if (!Number.isFinite(number)) broken.push(field);
        else row[field] = number;
      }
    }
    if (broken.length) errors.push(`「${def.label}」第 ${index + 1} 行的 ${broken.join("、")} 缺失或不是数字`);
    else out.push(row);
  });
  return out.length ? out : undefined;
}

/**
 * raw：命令行和 JSON 合并后的原始值（都是字符串或 JSON 里的原值）。
 * schema：{ 参数名: { type, label, unit, required, default, min, max, fields, requiredFields, fieldTypes } }
 * 返回 { input, errors, assumptions }。
 */
export function resolveInputs(raw, schema) {
  const errors = [];
  const assumptions = [];
  const input = {};
  for (const [key, def] of Object.entries(schema)) {
    const value = raw[key];
    if (value === undefined || value === null || value === "") {
      if (def.required) errors.push(`缺少「${def.label}」（--${key}）`);
      else if (def.type === "array") continue;
      else if (def.default !== undefined) {
        input[key] = def.default;
        assumptions.push(`「${def.label}」${def.defaultNote ?? `未提供，按 ${showDefault(def)} 计算`}`);
      }
      continue;
    }
    if (def.type === "number") {
      const number = toNumber(value);
      if (!Number.isFinite(number)) errors.push(`「${def.label}」不是数字：${JSON.stringify(value)}（--${key}）`);
      else if (number < (def.min ?? -Infinity) || number > (def.max ?? Infinity)) errors.push(`「${def.label}」为 ${number}，超出合理范围 [${def.min ?? "-∞"}, ${def.max ?? "∞"}]（--${key}）`);
      else input[key] = number;
    } else if (def.type === "percent") {
      let number = toNumber(value);
      // 比例写成 85 时按 85% 理解
      if (Math.abs(number) > 1) {
        number /= 100;
        assumptions.push(`「${def.label}」填的是 ${JSON.stringify(value)}，按 ${(number * 100).toFixed(1)}% 理解`);
      }
      if (!Number.isFinite(number)) errors.push(`「${def.label}」不是比例：${JSON.stringify(value)}（--${key}）`);
      else if (number < (def.min ?? 0) || number > (def.max ?? 1)) errors.push(`「${def.label}」为 ${(number * 100).toFixed(1)}%，超出合理范围 [${((def.min ?? 0) * 100).toFixed(0)}%, ${((def.max ?? 1) * 100).toFixed(0)}%]（--${key}）`);
      else input[key] = number;
    } else if (def.type === "string") {
      input[key] = String(value);
    } else if (def.type === "array") {
      const rows = resolveArray(value, key, def, errors);
      if (rows) input[key] = rows;
    }
  }
  for (const key of Object.keys(raw)) if (!(key in schema)) errors.push(`不认识的参数 --${key}`);
  if (errors.length) fail(errors, "输入有问题：");
  return { input, assumptions };
}

/** 把「--in 文件」里的对象和命令行参数合并，命令行上的值优先 */
export function mergeRaw(args, valueKeys) {
  let file = {};
  if (args.value.in) {
    file = readJson(args.value.in, "输入文件");
    if (!file || typeof file !== "object" || Array.isArray(file)) fail(["输入文件里应该是一个 JSON 对象"]);
  }
  const raw = { ...file };
  for (const key of valueKeys) if (!["in", "out"].includes(key) && args.value[key] !== undefined && args.value[key] !== "") raw[key] = args.value[key];
  return raw;
}

/** 计算结果里的数值保留几位小数（单位越大位数越少） */
export const round = (value, digits) => (Number.isFinite(value) ? Number(value.toFixed(digits)) : null);
