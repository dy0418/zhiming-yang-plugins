#!/usr/bin/env python3
"""Check docs/pipeline structure and traceability tables.

Exit 0 when there is no blocking issue. Exit 1 when there is.
Exit 2 when the path is missing or arguments are invalid.
"""

from __future__ import annotations

import argparse
import re
import sys
import tempfile
from pathlib import Path

STAGES = [
    ("01-doc-standard.md", "DOC-01"),
    ("02-market-research.md", "DOC-02"),
    ("03-pain-points.md", "DOC-03"),
    ("04-competitor-analysis.md", "DOC-04"),
    ("05-version-plan.md", "DOC-05"),
    ("06-requirements.md", "DOC-06"),
    ("07-interaction-design.md", "DOC-07"),
    ("08-visual-design.md", "DOC-08"),
    ("09-environment-check.md", "DOC-09"),
    ("10-architecture.md", "DOC-10"),
    ("11-backend-outline.md", "DOC-11"),
    ("12-algorithm-design.md", "DOC-12"),
    ("13-api-design.md", "DOC-13"),
    ("14-frontend-outline.md", "DOC-14"),
    ("15-cicd.md", "DOC-15"),
    ("16-test-cases.md", "DOC-16"),
    ("17-operations.md", "DOC-17"),
    ("18-product-design-walkthrough.md", "DOC-18"),
    ("19-delivery-check.md", "DOC-19"),
    ("20-store-release-check.md", "DOC-20"),
    ("21-doc-consistency.md", "DOC-21"),
]

UPSTREAM = {
    "01-doc-standard.md": [],
    "02-market-research.md": ["01-doc-standard.md"],
    "03-pain-points.md": ["02-market-research.md"],
    "04-competitor-analysis.md": ["02-market-research.md", "03-pain-points.md"],
    "05-version-plan.md": [
        "02-market-research.md",
        "03-pain-points.md",
        "04-competitor-analysis.md",
    ],
    "06-requirements.md": ["05-version-plan.md"],
    "07-interaction-design.md": ["06-requirements.md"],
    "08-visual-design.md": ["07-interaction-design.md"],
    "09-environment-check.md": ["01-doc-standard.md"],
    "10-architecture.md": ["06-requirements.md", "09-environment-check.md"],
    "11-backend-outline.md": ["06-requirements.md", "10-architecture.md"],
    "12-algorithm-design.md": ["06-requirements.md", "10-architecture.md"],
    "13-api-design.md": [
        "06-requirements.md",
        "10-architecture.md",
        "11-backend-outline.md",
        "12-algorithm-design.md",
    ],
    "14-frontend-outline.md": [
        "07-interaction-design.md",
        "08-visual-design.md",
        "10-architecture.md",
        "13-api-design.md",
    ],
    "15-cicd.md": [
        "09-environment-check.md",
        "10-architecture.md",
        "14-frontend-outline.md",
    ],
    "16-test-cases.md": [
        "06-requirements.md",
        "07-interaction-design.md",
        "13-api-design.md",
        "14-frontend-outline.md",
    ],
    "17-operations.md": [
        "02-market-research.md",
        "05-version-plan.md",
        "06-requirements.md",
    ],
    "18-product-design-walkthrough.md": [
        "06-requirements.md",
        "07-interaction-design.md",
        "08-visual-design.md",
    ],
    "19-delivery-check.md": [
        "15-cicd.md",
        "16-test-cases.md",
        "18-product-design-walkthrough.md",
    ],
    "20-store-release-check.md": [
        "01-doc-standard.md",
        "06-requirements.md",
        "17-operations.md",
        "19-delivery-check.md",
    ],
    "21-doc-consistency.md": [name for name, _doc_id in STAGES if name != "21-doc-consistency.md"],
}

PREFIX_TYPES = {
    "TERM": {"术语"},
    "MKT": {"市场"},
    "PAIN": {"痛点"},
    "CMP": {"竞品"},
    "VER": {"版本"},
    "REQ": {"需求"},
    "IX": {"交互"},
    "VIS": {"视觉"},
    "ENV": {"环境"},
    "ADR": {"决策"},
    "BE": {"后端"},
    "ALG": {"算法", "结论"},
    "API": {"接口"},
    "FE": {"前端"},
    "CICD": {"流水线"},
    "TC": {"用例"},
    "OPS": {"运营"},
    "WALK": {"走查"},
    "REL": {"交付"},
    "STORE": {"上架"},
    "CON": {"问题"},
}

PRIORITIES = {"P0", "P1", "P2", "-"}
STATUSES = {"成品", "修订中"}
COLUMNS = ["ID", "类型", "优先级", "平台", "上游", "状态"]
ID_RE = re.compile(r"^[A-Z]{2,6}-[A-Za-z0-9.]+$")
DOC_RE = re.compile(r"^DOC-(0[1-9]|1\d|2[01])$")
ENUM_RE = re.compile(r"^平台枚举:\s*([a-z][a-z0-9]*(?:\s*,\s*[a-z][a-z0-9]*){2})\s*$", re.M)
TOKEN_RE = re.compile(r"\b(?:%s)-[A-Za-z0-9.]+\b" % "|".join(PREFIX_TYPES))


def split_list(value: str) -> list[str]:
    if value.strip() in {"", "-"}:
        return []
    return [part.strip() for part in re.split(r"[,，、]\s*", value) if part.strip()]


def parse_field(text: str, label: str) -> str | None:
    match = re.search(rf"^\|\s*{label}\s*\|\s*([^|]+?)\s*\|", text, re.M)
    return match.group(1).strip() if match else None


def parse_enum(text: str) -> list[str] | None:
    match = ENUM_RE.search(text)
    if not match:
        return None
    return [part.strip() for part in match.group(1).split(",")]


def parse_trace(text: str) -> tuple[list[dict[str, str]], str | None]:
    lines = text.splitlines()
    start = next((i for i, line in enumerate(lines) if line.strip() == "## 追溯"), None)
    if start is None:
        return [], "缺少 ## 追溯"
    table: list[list[str]] = []
    for line in lines[start + 1 :]:
        if line.startswith("#"):
            break
        if line.startswith("|"):
            cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
            table.append(cells)
    if not table:
        return [], "追溯节没有表格"
    header = table[0]
    missing = [column for column in COLUMNS if column not in header]
    if missing:
        return [], "追溯表缺少列：" + "、".join(missing)
    rows: list[dict[str, str]] = []
    for cells in table[1:]:
        if all(re.fullmatch(r":?-{3,}:?", cell.replace(" ", "")) for cell in cells):
            continue
        if len(cells) < len(header):
            return rows, "追溯表有一行单元格数量不够"
        rows.append(dict(zip(header, cells)))
    if not rows:
        return [], "追溯表没有数据行"
    return rows, None


def check_dir(root: Path) -> list[tuple[str, str, str]]:
    issues: list[tuple[str, str, str]] = []
    if not root.is_dir():
        return [("阻塞", str(root), "目录不存在")]

    readme = root / "README.md"
    readme_text = readme.read_text(encoding="utf-8") if readme.is_file() else ""
    if not readme.is_file():
        issues.append(("阻塞", "README.md", "缺少文档索引"))

    defined: dict[str, str] = {}
    mentions: list[tuple[str, str]] = []
    file_status: dict[str, str] = {}
    platforms: list[str] | None = None

    for filename, doc_id in STAGES:
        path = root / filename
        if filename not in readme_text:
            issues.append(("阻塞", "README.md", f"索引未列入 {filename}"))
        if not path.is_file():
            issues.append(("阻塞", filename, "文件不存在"))
            continue
        text = path.read_text(encoding="utf-8").replace("\r\n", "\n")
        found_id = parse_field(text, "文档编号")
        status = parse_field(text, "状态")
        if found_id != doc_id:
            issues.append(("阻塞", filename, f"文档编号应为 {doc_id}，实际为 {found_id or '空'}"))
        if status not in STATUSES:
            issues.append(("阻塞", filename, f"文首状态非法：{status or '空'}"))
        else:
            file_status[filename] = status
        if filename == "01-doc-standard.md":
            platforms = parse_enum(text)
            if platforms is None:
                issues.append(("阻塞", filename, "缺少单独一行：平台枚举: a, b, c"))
        for token in TOKEN_RE.findall(text):
            mentions.append((filename, token))
        rows, error = parse_trace(text)
        if error:
            issues.append(("阻塞", filename, error))
            continue
        for row in rows:
            item_id = row["ID"]
            kind = row["类型"]
            priority = row["优先级"]
            raw_platforms = row["平台"]
            parents = split_list(row["上游"])
            row_status = row["状态"]
            loc = f"{filename}#{item_id or '?'}"
            if not ID_RE.match(item_id):
                issues.append(("阻塞", loc, "ID 格式应为 PREFIX-后缀"))
                continue
            prefix = item_id.split("-", 1)[0]
            allowed = PREFIX_TYPES.get(prefix)
            if allowed is None:
                issues.append(("阻塞", loc, f"未知前缀 {prefix}"))
                continue
            if item_id in defined:
                issues.append(("阻塞", loc, f"ID 与 {defined[item_id]} 重复"))
            else:
                defined[item_id] = filename
            if kind not in allowed:
                issues.append(("阻塞", loc, f"类型「{kind}」不能用于 {prefix}"))
            if priority not in PRIORITIES:
                issues.append(("阻塞", loc, f"优先级非法：{priority}"))
            if kind == "需求" and priority not in {"P0", "P1", "P2"}:
                issues.append(("阻塞", loc, "需求必须标记 P0、P1 或 P2"))
            if row_status not in STATUSES:
                issues.append(("阻塞", loc, f"行状态非法：{row_status}"))
            if priority == "P0" and raw_platforms.strip() in {"", "-"}:
                issues.append(("阻塞", loc, "P0 必须填写平台"))
            if kind == "用例" and not any(parent.startswith("REQ-") for parent in parents):
                issues.append(("阻塞", loc, "用例的上游需要包含 REQ-"))
            if kind == "需求" and priority == "P0" and not parents:
                issues.append(("阻塞", loc, "P0 需求需要上游"))
            row["_parents"] = parents  # type: ignore[index]
            row["_platforms"] = split_list(raw_platforms)

    allowed_platforms = set(platforms or [])
    for filename, _doc_id in STAGES:
        path = root / filename
        if not path.is_file():
            continue
        text = path.read_text(encoding="utf-8").replace("\r\n", "\n")
        rows, error = parse_trace(text)
        if error:
            continue
        for row in rows:
            item_id = row["ID"]
            if not ID_RE.match(item_id):
                continue
            loc = f"{filename}#{item_id}"
            for token in split_list(row["平台"]):
                if token == "all":
                    continue
                if token not in allowed_platforms:
                    issues.append(("阻塞", loc, f"平台「{token}」不在平台枚举中"))
            for parent in split_list(row["上游"]):
                if DOC_RE.match(parent):
                    continue
                if parent not in defined:
                    issues.append(("阻塞", loc, f"上游 {parent} 不存在"))

    for filename, token in mentions:
        if token not in defined:
            issues.append(("阻塞", filename, f"正文引用了未定义的 {token}"))

    doc_by_file = dict(STAGES)
    for filename, doc_id in STAGES:
        if file_status.get(filename) != "成品":
            continue
        for upstream in UPSTREAM[filename]:
            if file_status.get(upstream) != "成品":
                issues.append(
                    (
                        "阻塞",
                        filename,
                        f"{doc_id} 已是成品，但上游 {doc_by_file[upstream]} 还不是成品",
                    )
                )

    return issues


def render(root: Path, issues: list[tuple[str, str, str]]) -> str:
    blocking = [issue for issue in issues if issue[0] == "阻塞"]
    result = "不通过" if blocking else "通过"
    lines = [
        "# 文档一致性机械检查",
        "",
        f"- 目录: {root}",
        f"- 结果: {result}",
        f"- 阻塞: {len(blocking)}",
        f"- 一般: {len(issues) - len(blocking)}",
        "",
    ]
    if not issues:
        lines.append("没有发现问题。")
        return "\n".join(lines) + "\n"
    lines.extend(["## 问题", "", "| 级别 | 位置 | 说明 |", "| --- | --- | --- |"])
    for level, loc, message in issues:
        lines.append(f"| {level} | {loc} | {message} |")
    return "\n".join(lines) + "\n"


def write_stage(path: Path, doc_id: str, body: str, rows: list[str], status: str = "成品") -> None:
    trace = [
        "## 追溯",
        "",
        "| ID | 类型 | 优先级 | 平台 | 上游 | 状态 |",
        "| --- | --- | --- | --- | --- | --- |",
        *rows,
    ]
    header = [
        f"# {doc_id}",
        "",
        "| 项 | 内容 |",
        "| --- | --- |",
        f"| 文档编号 | {doc_id} |",
        f"| 状态 | {status} |",
        "",
        body,
        "",
        *trace,
        "",
    ]
    path.write_text("\n".join(header), encoding="utf-8")


def self_test() -> int:
    failures: list[str] = []

    def run_case(name: str, mutate, expect_block: bool) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            rows = {
                "DOC-01": ["| TERM-001 | 术语 | - | - | - | 成品 |"],
                "DOC-02": ["| MKT-001 | 市场 | - | all | TERM-001 | 成品 |"],
                "DOC-03": ["| PAIN-001 | 痛点 | P0 | all | MKT-001 | 成品 |"],
                "DOC-04": ["| CMP-001 | 竞品 | - | all | PAIN-001 | 成品 |"],
                "DOC-05": ["| VER-0.1.0 | 版本 | - | all | CMP-001 | 成品 |"],
                "DOC-06": ["| REQ-001 | 需求 | P0 | ios,android,ohos | VER-0.1.0,PAIN-001 | 成品 |"],
                "DOC-07": ["| IX-001 | 交互 | P0 | all | REQ-001 | 成品 |"],
                "DOC-08": ["| VIS-001 | 视觉 | - | all | IX-001 | 成品 |"],
                "DOC-09": ["| ENV-001 | 环境 | - | all | - | 成品 |"],
                "DOC-10": ["| ADR-001 | 决策 | - | all | ENV-001 | 成品 |"],
                "DOC-11": ["| BE-001 | 后端 | - | all | REQ-001 | 成品 |"],
                "DOC-12": ["| ALG-001 | 结论 | - | - | REQ-001 | 成品 |"],
                "DOC-13": ["| API-001 | 接口 | P0 | all | REQ-001 | 成品 |"],
                "DOC-14": ["| FE-001 | 前端 | P0 | all | REQ-001,API-001 | 成品 |"],
                "DOC-15": ["| CICD-001 | 流水线 | - | all | FE-001 | 成品 |"],
                "DOC-16": ["| TC-001 | 用例 | P0 | ios | REQ-001 | 成品 |"],
                "DOC-17": ["| OPS-001 | 运营 | - | all | REQ-001 | 成品 |"],
                "DOC-18": ["| WALK-001 | 走查 | - | all | IX-001 | 成品 |"],
                "DOC-19": ["| REL-001 | 交付 | - | all | CICD-001 | 成品 |"],
                "DOC-20": ["| STORE-001 | 上架 | P0 | ios | REQ-001 | 成品 |"],
                "DOC-21": ["| CON-001 | 问题 | - | - | DOC-06 | 成品 |"],
            }
            names = []
            for filename, doc_id in STAGES:
                body = "平台枚举: ios, android, ohos\n" if doc_id == "DOC-01" else "正文"
                write_stage(root / filename, doc_id, body, rows[doc_id])
                names.append(f"| {filename} |")
            (root / "README.md").write_text("\n".join(names), encoding="utf-8")
            mutate(root)
            issues = check_dir(root)
            blocked = any(level == "阻塞" for level, _, _ in issues)
            if blocked != expect_block:
                failures.append(f"{name}: blocked={blocked}, issues={issues}")

    def noop(_root: Path) -> None:
        return None

    def duplicate(root: Path) -> None:
        text = (root / "07-interaction-design.md").read_text(encoding="utf-8")
        text += "\n| REQ-001 | 需求 | P0 | all | PAIN-001 | 成品 |\n"
        (root / "07-interaction-design.md").write_text(text, encoding="utf-8")

    def dangling(root: Path) -> None:
        text = (root / "16-test-cases.md").read_text(encoding="utf-8")
        text = text.replace("REQ-001 | 成品 |", "REQ-999 | 成品 |")
        (root / "16-test-cases.md").write_text(text, encoding="utf-8")

    def missing_platform(root: Path) -> None:
        text = (root / "06-requirements.md").read_text(encoding="utf-8")
        text = text.replace("| P0 | ios,android,ohos |", "| P0 | - |")
        (root / "06-requirements.md").write_text(text, encoding="utf-8")

    def upstream_revising(root: Path) -> None:
        text = (root / "04-competitor-analysis.md").read_text(encoding="utf-8")
        text = text.replace("| 状态 | 成品 |", "| 状态 | 修订中 |", 1)
        (root / "04-competitor-analysis.md").write_text(text, encoding="utf-8")

    run_case("valid", noop, False)
    run_case("duplicate", duplicate, True)
    run_case("dangling", dangling, True)
    run_case("platform", missing_platform, True)
    run_case("upstream-not-finished", upstream_revising, True)
    if failures:
        print("\n".join(failures), file=sys.stderr)
        return 1
    print("self-test ok")
    return 0


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="检查 Flutter 文档成品的结构和追溯表")
    parser.add_argument("pipeline_dir", nargs="?", help="项目中的 docs/pipeline 目录")
    parser.add_argument("--self-test", action="store_true", help="运行内置检查")
    args = parser.parse_args(argv)
    if args.self_test:
        return self_test()
    if not args.pipeline_dir:
        parser.error("需要 docs/pipeline 目录，或使用 --self-test")
    root = Path(args.pipeline_dir)
    issues = check_dir(root)
    sys.stdout.write(render(root, issues))
    return 1 if any(level == "阻塞" for level, _, _ in issues) else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
