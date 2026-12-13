// 极简 xlsx 生成器：内联字符串、按需注册样式、冻结窗格、合并单元格、按内容估算行高、打印时适配一页宽。
// 只依赖 Node 自带模块，不需要装任何包。
import { zip } from "./zip.mjs";

const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;
const xml = (text) => String(text ?? "").replace(INVALID, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const displayWidth = (text) => {
  let width = 0;
  for (const ch of String(text)) width += ch.codePointAt(0) >= 0x2E80 ? 2 : 1;
  return width;
};

/** 0 → A，25 → Z，26 → AA */
export const colName = (index) => {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
};

export class Workbook {
  constructor({ font = "微软雅黑", size = 10.5, title = "", creator = "" } = {}) {
    this.fontName = font;
    this.size = size;
    this.title = title;
    this.creator = creator;
    this.fonts = [{ key: "base", xml: `<font><sz val="${size}"/><name val="${font}"/></font>` }];
    this.fills = [{ key: "none", xml: '<fill><patternFill patternType="none"/></fill>' }, { key: "gray", xml: '<fill><patternFill patternType="gray125"/></fill>' }];
    this.borders = [{ key: "none", xml: "<border><left/><right/><top/><bottom/><diagonal/></border>" }];
    this.xfs = [{ key: "base", xml: '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' }];
    this.sheets = [];
  }

  register(list, key, make) {
    const found = list.findIndex((item) => item.key === key);
    if (found >= 0) return found;
    list.push({ key, xml: make() });
    return list.length - 1;
  }

  /** 登记一种单元格样式，返回样式号。fill 是六位十六进制底色；percent 把数字显示成百分比。 */
  style({ size = this.size, bold = false, color = "1E293B", fill = "", border = false, percent = false, decimals = false, align = "", valign = "", wrap = false } = {}) {
    const fontId = this.register(this.fonts, `${size}|${bold}|${color}`, () => `<font>${bold ? "<b/>" : ""}<sz val="${size}"/><color rgb="FF${color}"/><name val="${this.fontName}"/><charset val="134"/></font>`);
    const fillId = fill ? this.register(this.fills, fill, () => `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
    const borderId = border ? this.register(this.borders, "thin", () => '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>') : 0;
    const numFmtId = percent ? 164 : decimals ? 165 : 0;
    const aligned = !!(align || valign || wrap);
    const xfKey = `${fontId}|${fillId}|${borderId}|${numFmtId}|${align}|${valign}|${wrap}`;
    return this.register(
      this.xfs,
      xfKey,
      () =>
        `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"${fontId ? ' applyFont="1"' : ""}${numFmtId ? ' applyNumberFormat="1"' : ""}${fillId ? ' applyFill="1"' : ""}${borderId ? ' applyBorder="1"' : ""}${aligned ? ' applyAlignment="1"' : ""}>` +
        (aligned ? `<alignment${align ? ` horizontal="${align}"` : ""}${valign ? ` vertical="${valign}"` : ""}${wrap ? ' wrapText="1"' : ""}/>` : "") +
        "</xf>"
    );
  }

  /**
   * 加一张表。rows 是二维数组，单元格可以直接写值，也可以写 { v, s }（s 是 style() 返回的样式号）。
   * cols：[{ width }]，单位约等于一个半角字符；freeze：{ rows, cols } 冻结的行数和列数；merges：["A1:N1"]；autofilter：["A4", "N48"]。
   */
  addSheet(name, { cols = [], rows = [], freeze = {}, merges = [], autofilter = "", tabColor = "", landscape = true } = {}) {
    const sheetName = String(name).replace(/[[\]:*?/\\]/g, " ").slice(0, 31) || `Sheet${this.sheets.length + 1}`;
    const widths = cols.map((col) => col.width ?? 12);
    const body = rows.map((row, r) => {
      const cells = Array.isArray(row) ? row : row.cells || [];
      const parts = [];
      let lines = 1;
      cells.forEach((cell, c) => {
        const value = cell && typeof cell === "object" && !Array.isArray(cell) ? cell : { v: cell };
        if (value.v === undefined || value.v === null || value.v === "") return;
        const ref = `${colName(c)}${r + 1}`;
        const style = value.s ? ` s="${value.s}"` : "";
        if (typeof value.v === "number" && Number.isFinite(value.v)) parts.push(`<c r="${ref}"${style}><v>${value.v}</v></c>`);
        else {
          parts.push(`<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(value.v)}</t></is></c>`);
          if (value.wrap !== false) {
            const wrapped = String(value.v).split("\n").reduce((count, segment) => count + Math.max(1, Math.ceil(displayWidth(segment) / Math.max(4, widths[c] - 1.5))), 0);
            lines = Math.max(lines, wrapped);
          }
        }
      });
      if (!parts.length) return "";
      const height = row.height ?? Math.max(18, lines * (this.size * 1.5) + 5);
      return `<row r="${r + 1}" ht="${height.toFixed(0)}" customHeight="1">${parts.join("")}</row>`;
    });
    const lastRow = rows.length;
    const lastCol = colName(Math.max(0, ...rows.map((row) => (Array.isArray(row) ? row : row.cells || []).length)) - 1);
    const pane = freeze.rows || freeze.cols ? `<pane${freeze.cols ? ` xSplit="${freeze.cols}"` : ""}${freeze.rows ? ` ySplit="${freeze.rows}"` : ""} topLeftCell="${colName(freeze.cols || 0)}${(freeze.rows || 0) + 1}" activePane="${freeze.cols && freeze.rows ? "bottomRight" : freeze.cols ? "topRight" : "bottomLeft"}" state="frozen"/>` : "";
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
<dimension ref="A1:${lastCol}${Math.max(1, lastRow)}"/>
<sheetViews><sheetView${this.sheets.length ? "" : ' tabSelected="1"'} workbookViewId="0">${pane}</sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="18"/>
${cols.length ? `<cols>${cols.map((col, i) => `<col min="${i + 1}" max="${i + 1}" width="${widths[i]}" customWidth="1"/>`).join("")}</cols>` : ""}
<sheetData>${body.join("")}</sheetData>
${autofilter ? `<autoFilter ref="${autofilter}"/>` : ""}
${merges.length ? `<mergeCells count="${merges.length}">${merges.map((ref) => `<mergeCell ref="${ref}"/>`).join("")}</mergeCells>` : ""}
<printOptions horizontalCentered="1"/>
<pageMargins left="0.4" right="0.4" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>
<pageSetup paperSize="9" orientation="${landscape ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;
    this.sheets.push({ name: sheetName, xml: sheet, tabColor });
    return this;
  }

  /** 生成 .xlsx 文件内容 */
  toBuffer({ date = new Date() } = {}) {
    const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    const relNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    // 标签颜色是 sheet 的子元素，不是属性
    const sheetEntries = this.sheets.map((sheet, i) => `<sheet name="${xml(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"${sheet.tabColor ? `><tabColor rgb="FF${sheet.tabColor}"/></sheet>` : "/>"}`).join("");
    const created = `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}T${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")}:${String(date.getUTCSeconds()).padStart(2, "0")}Z`;
    const files = [
      {
        name: "[Content_Types].xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${this.sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`,
      },
      {
        name: "_rels/.rels",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
      },
      {
        name: "docProps/core.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(this.title)}</dc:title><dc:creator>${xml(this.creator)}</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created></cp:coreProperties>`,
      },
      {
        name: "xl/workbook.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${ns}" xmlns:r="${relNs}"><sheets>${sheetEntries}</sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${this.sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${relNs}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${this.sheets.length + 1}" Type="${relNs}/styles" Target="styles.xml"/></Relationships>`,
      },
      {
        name: "xl/styles.xml",
        data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${ns}"><numFmts count="2"><numFmt numFmtId="164" formatCode="0.0%"/><numFmt numFmtId="165" formatCode="#,##0.0"/></numFmts><fonts count="${this.fonts.length}">${this.fonts.map((item) => item.xml).join("")}</fonts><fills count="${this.fills.length}">${this.fills.map((item) => item.xml).join("")}</fills><borders count="${this.borders.length}">${this.borders.map((item) => item.xml).join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.xfs.length}">${this.xfs.map((item) => item.xml).join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
      },
      ...this.sheets.map((sheet, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheet.xml })),
    ];
    return zip(files, { date });
  }
}
