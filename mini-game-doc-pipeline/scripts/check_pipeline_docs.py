#!/usr/bin/env python3
"""Check mini-game docs/pipeline structure and traceability tables.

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
    ("01-product-direction.md", "DOC-01"),
    ("02-market-research.md", "DOC-02"),
    ("03-competitor-analysis.md", "DOC-03"),
    ("04-concept-design.md", "DOC-04"),
    ("05-prototype-design.md", "DOC-05"),
    ("06-project-review.md", "DOC-06"),
    ("07-version-plan.md", "DOC-07"),
    ("08-requirements.md", "DOC-08"),
    ("09-level-economy.md", "DOC-09"),
    ("10-monetization.md", "DOC-10"),
    ("11-interaction-design.md", "DOC-11"),
    ("12-visual-design.md", "DOC-12"),
    ("13-art-design.md", "DOC-13"),
    ("14-motion-design.md", "DOC-14"),
    ("15-audio-design.md", "DOC-15"),
    ("16-engine-design.md", "DOC-16"),
    ("17-analytics-design.md", "DOC-17"),
    ("18-architecture.md", "DOC-18"),
    ("19-backend-outline.md", "DOC-19"),
    ("20-api-design.md", "DOC-20"),
    ("21-client-outline.md", "DOC-21"),
    ("22-cicd.md", "DOC-22"),
    ("23-compliance.md", "DOC-23"),
    ("24-operations.md", "DOC-24"),
    ("25-test-cases.md", "DOC-25"),
    ("26-product-design-walkthrough.md", "DOC-26"),
    ("27-delivery-check.md", "DOC-27"),
    ("28-store-release-check.md", "DOC-28"),
    ("29-doc-consistency.md", "DOC-29"),
]

PREFIX_TYPES = {
    "TERM": {"术语"},
    "DIR": {"方向"},
    "MKT": {"市场"},
    "CMP": {"竞品"},
    "TOPIC": {"选题"},
    "PROTO": {"原型"},
    "GATE": {"立项"},
    "VER": {"版本"},
    "REQ": {"需求"},
    "LVL": {"关卡", "数值"},
    "MON": {"商业化"},
    "IX": {"交互"},
    "VIS": {"视觉"},
    "ART": {"美术"},
    "MOT": {"动效"},
    "AUD": {"音频"},
    "ENG": {"引擎"},
    "EVT": {"埋点"},
    "ADR": {"决策"},
    "BE": {"后端"},
    "API": {"接口"},
    "FE": {"前端"},
    "CICD": {"流水线"},
    "LAW": {"合规"},
    "OPS": {"运营"},
    "TC": {"用例"},
    "WALK": {"走查"},
    "REL": {"交付"},
    "STORE": {"上架"},
    "CON": {"问题"},
}

PRIORITIES = {"P0", "P1", "P2", "-"}
STATUSES = {"草稿", "评审中", "已基线"}
COLUMNS = ["ID", "类型", "优先级", "平台", "上游", "状态"]
ID_RE = re.compile(r"^[A-Z]{2,6}-[A-Za-z0-9.]+$")
DOC_RE = re.compile(r"^DOC-(0[1-9]|[12]\d)$")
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
        issues.append(("阻塞", "README.md", "缺少流水线索引"))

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
        if filename == "01-product-direction.md":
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

    baselined = [name for name, _doc_id in STAGES if file_status.get(name) == "已基线"]
    if baselined:
        last = STAGES.index(next(item for item in STAGES if item[0] == baselined[-1]))
        for name, doc_id in STAGES[: last + 1]:
            if file_status.get(name) != "已基线":
                issues.append(("阻塞", name, f"{doc_id} 尚未基线，但更后的阶段已经基线"))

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


def write_stage(path: Path, doc_id: str, body: str, rows: list[str], status: str = "草稿") -> None:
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
                "DOC-01": [
                    "| TERM-001 | 术语 | - | - | - | 草稿 |",
                    "| DIR-001 | 方向 | - | all | TERM-001 | 草稿 |",
                ],
                "DOC-02": ["| MKT-001 | 市场 | - | all | DIR-001 | 草稿 |"],
                "DOC-03": ["| CMP-001 | 竞品 | - | all | MKT-001 | 草稿 |"],
                "DOC-04": ["| TOPIC-001 | 选题 | - | all | CMP-001 | 草稿 |"],
                "DOC-05": ["| PROTO-001 | 原型 | - | all | TOPIC-001 | 草稿 |"],
                "DOC-06": ["| GATE-001 | 立项 | - | all | PROTO-001 | 草稿 |"],
                "DOC-07": ["| VER-0.1.0 | 版本 | - | all | GATE-001 | 草稿 |"],
                "DOC-08": ["| REQ-001 | 需求 | P0 | wechat,douyin,alipay | VER-0.1.0 | 草稿 |"],
                "DOC-09": ["| LVL-001 | 关卡 | P0 | all | REQ-001 | 草稿 |"],
                "DOC-10": ["| MON-001 | 商业化 | P0 | all | LVL-001 | 草稿 |"],
                "DOC-11": ["| IX-001 | 交互 | P0 | all | REQ-001 | 草稿 |"],
                "DOC-12": ["| VIS-001 | 视觉 | - | all | IX-001 | 草稿 |"],
                "DOC-13": ["| ART-001 | 美术 | - | all | VIS-001 | 草稿 |"],
                "DOC-14": ["| MOT-001 | 动效 | - | all | IX-001 | 草稿 |"],
                "DOC-15": ["| AUD-001 | 音频 | - | all | IX-001 | 草稿 |"],
                "DOC-16": ["| ENG-001 | 引擎 | - | all | REQ-001 | 草稿 |"],
                "DOC-17": ["| EVT-001 | 埋点 | - | all | REQ-001 | 草稿 |"],
                "DOC-18": ["| ADR-001 | 决策 | - | all | ENG-001 | 草稿 |"],
                "DOC-19": ["| BE-001 | 后端 | - | all | REQ-001 | 草稿 |"],
                "DOC-20": ["| API-001 | 接口 | P0 | all | REQ-001 | 草稿 |"],
                "DOC-21": ["| FE-001 | 前端 | P0 | all | REQ-001,API-001 | 草稿 |"],
                "DOC-22": ["| CICD-001 | 流水线 | - | all | FE-001 | 草稿 |"],
                "DOC-23": ["| LAW-001 | 合规 | P0 | all | REQ-001 | 草稿 |"],
                "DOC-24": ["| OPS-001 | 运营 | - | all | EVT-001 | 草稿 |"],
                "DOC-25": ["| TC-001 | 用例 | P0 | wechat | REQ-001 | 草稿 |"],
                "DOC-26": ["| WALK-001 | 走查 | - | all | IX-001 | 草稿 |"],
                "DOC-27": ["| REL-001 | 交付 | - | all | CICD-001 | 草稿 |"],
                "DOC-28": ["| STORE-001 | 上架 | P0 | wechat | REQ-001,LAW-001 | 草稿 |"],
                "DOC-29": ["| CON-001 | 问题 | - | - | DOC-01 | 草稿 |"],
            }
            names = []
            for filename, doc_id in STAGES:
                body = "平台枚举: wechat, douyin, alipay\n" if doc_id == "DOC-01" else "正文"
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
        text = (root / "11-interaction-design.md").read_text(encoding="utf-8")
        text += "\n| REQ-001 | 需求 | P0 | all | VER-0.1.0 | 草稿 |\n"
        (root / "11-interaction-design.md").write_text(text, encoding="utf-8")

    def dangling(root: Path) -> None:
        text = (root / "25-test-cases.md").read_text(encoding="utf-8")
        text = text.replace("REQ-001 | 草稿 |", "REQ-999 | 草稿 |")
        (root / "25-test-cases.md").write_text(text, encoding="utf-8")

    def missing_platform(root: Path) -> None:
        text = (root / "08-requirements.md").read_text(encoding="utf-8")
        text = text.replace("| P0 | wechat,douyin,alipay |", "| P0 | - |")
        (root / "08-requirements.md").write_text(text, encoding="utf-8")

    def early_baseline(root: Path) -> None:
        text = (root / "07-version-plan.md").read_text(encoding="utf-8")
        text = text.replace("| 状态 | 草稿 |", "| 状态 | 已基线 |", 1)
        (root / "07-version-plan.md").write_text(text, encoding="utf-8")

    run_case("valid", noop, False)
    run_case("duplicate", duplicate, True)
    run_case("dangling", dangling, True)
    run_case("platform", missing_platform, True)
    run_case("baseline-order", early_baseline, True)
    failures.extend(check_bundled_templates())
    if failures:
        print("\n".join(failures), file=sys.stderr)
        return 1
    print("self-test ok")
    return 0


def check_bundled_templates() -> list[str]:
    stages_dir = Path(__file__).resolve().parents[1] / "skills" / "mini-game-doc-pipeline" / "stages"
    failures: list[str] = []
    if not stages_dir.is_dir():
        return ["stages 目录不存在，无法检查内置模板"]
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        names: list[str] = []
        for filename, _doc_id in STAGES:
            path = stages_dir / filename
            if not path.is_file():
                failures.append(f"缺少阶段模板 {filename}")
                continue
            text = path.read_text(encoding="utf-8")
            matches = re.findall(r"```markdown\n(.*?)\n```", text, re.S)
            if len(matches) != 1:
                failures.append(f"{filename}: 产出模板应恰好有 1 个 markdown 代码块，实际 {len(matches)}")
                continue
            (root / filename).write_text(matches[0] + "\n", encoding="utf-8")
            names.append(filename)
        if failures:
            return failures
        (root / "README.md").write_text("\n".join(names), encoding="utf-8")
        issues = check_dir(root)
        if issues:
            failures.append("内置模板未通过机械检查:\n" + render(root, issues))
    return failures


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="检查小游戏文档流水线的结构和追溯表")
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
