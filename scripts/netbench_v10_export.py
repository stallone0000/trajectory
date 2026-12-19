#!/usr/bin/env python3
"""Export finalized DGX Spark v10 Real-Systems Pure Single-Task (19 tasks) for the Render static site.

Outputs:
  - netbench-site/netbench-v10-tasks.json
  - netbench-site/netbench-v10/<task_id>.json
  - netbench-site/benchmark-v10.json (3-model matrix: gpt-6.2-sol medium 0/1 + ds1214 avg@2 + qwen4-35b-a3b avg@2)

Only public material is exported: instruction.md, scrubbed task.toml, and public files under
environment/. Reference solutions (solution/) and hidden test suites (tests/) are strictly
withheld to prevent benchmark contamination.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import tomllib
from datetime import datetime, timezone
from typing import Any

HERE = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_BENCH_ROOT = pathlib.Path("/data/shared/benchmarks/network-agent-benchmark-20261107")
DEFAULT_V10_SYNTH_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-synth-20261218-v10-realnet")
DEFAULT_V10_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v10-realnet-20261219")
DEFAULT_V10_M4_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v10-minimax-m4-20261219")
V10_PROJECT = "netbench-v10-realnet"

MAX_FILE_CONTENT = 1_000_000
MAX_TEXT = 200_000
TASK_CONTENT_BUDGET = 4_000_000
VENDOR_DIR_FILES = 40
WITHHELD_DIRS = ("solution/", "tests/")
SKIP_PARTS = {"__pycache__", ".git", ".venv", "node_modules"}

SUBDOMAIN_ORDER = [
    ("routing", "Internet routing and traffic engineering"),
    ("transport", "Transport protocols and congestion control"),
    ("dataplane", "Switching, programmable data planes, and network hardware"),
    ("datacenter", "Data-center and cloud networking"),
    ("wireless", "Wireless, cellular, and mobile networking"),
    ("satellite", "Satellite and non-terrestrial networking"),
    ("optical", "Optical, wired access, and link technologies"),
    ("measurement", "Network measurement and performance analysis"),
    ("applications", "Network services and application-layer systems"),
    ("edge_iot", "Edge, IoT, and embedded networking"),
]
CATEGORY_LABELS = dict(SUBDOMAIN_ORDER)

STACK_ORDER = [
    ("ebpf-dpdk", "eBPF / XDP / DPDK"),
    ("netstack", "Linux Netstack (netns / BIRD / FRR / WireGuard)"),
    ("p4", "P4_16 / BMv2 / P4Runtime"),
    ("ns3", "ns-3.41 C++20 Packet Simulator"),
]
STACK_LABELS = dict(STACK_ORDER)

PROVENANCE_KEYS = re.compile(
    r"^\s*(source\w*|\w*paper\w*|\w*title\w*|\w*_record|research_source|conference|venue|authors?|doi\w*|\w*_url|\w*artifact\w*|implementation|parent_tasks)\s*=.*\n?",
    re.M,
)
PRIVATE_TEXT = re.compile(
    r"-----BEGIN (?:(?:RSA|EC|OPENSSH) )?PRIVATE KEY|(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{16,}|"
    r"api\.render\.com/deploy|/root/|/share/network-agent-benchmark|/home/sql/|/home/shiqilong|"
    r"/data/shared/benchmarks|\x00",
    re.I,
)
URL_PROVENANCE_LINE = re.compile(r"(?i)arxiv\.org|doi\.org|usenix\.org|dl\.acm")


def text_or_none(p: pathlib.Path) -> str | None:
    if p.stat().st_size > MAX_TEXT:
        return None
    b = p.read_bytes()
    if b"\0" in b:
        return None
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        return None


def scrub_toml(text: str) -> str:
    return PROVENANCE_KEYS.sub("", text)


def assert_clean_export(payload_text: str, label: str) -> None:
    m = PRIVATE_TEXT.search(payload_text)
    if m:
        raise ValueError(f"SECURITY/PRIVACY LEAK in {label}: matched {m.group(0)!r}")


def collect_files(d: pathlib.Path) -> list[dict[str, Any]]:
    """Export public files only; summarize large vendored upstream directories and withhold solution/ & tests/."""
    allp = [
        p for p in sorted(d.rglob("*"))
        if not p.is_symlink() and p.is_file() and not (SKIP_PARTS & set(p.parts))
    ]
    rels = [p.relative_to(d).as_posix() for p in allp]

    counts: dict[str, int] = {}
    for r in rels:
        parts = r.split("/")
        for k in range(2, len(parts)):
            key = "/".join(parts[:k]) + "/"
            counts[key] = counts.get(key, 0) + 1

    vendor_roots: list[str] = []
    candidates = [
        k for k, n in counts.items()
        if n > VENDOR_DIR_FILES
        and k.startswith("environment/")
        and k not in ("environment/", "environment/workspace/", "environment/workspace/submission/")
    ]
    for k in sorted(candidates, key=len):
        if not any(k.startswith(r) for r in vendor_roots):
            vendor_roots.append(k)

    hidden: dict[str, tuple[int, int]] = {}
    entries: dict[str, dict[str, Any]] = {}
    budget = TASK_CONTENT_BUDGET
    order = sorted(range(len(allp)), key=lambda i: (any(rels[i].startswith(r) for r in vendor_roots), rels[i]))

    for i in order:
        p, rel = allp[i], rels[i]
        if rel == "README.md" or rel.endswith(".pyc"):
            continue
        size = p.stat().st_size
        if rel.startswith(WITHHELD_DIRS) or not (
            rel in ("instruction.md", "task.toml", "LICENSE") or rel.startswith("environment/")
        ):
            top = rel.split("/")[0] + ("/" if "/" in rel else "")
            n, sz = hidden.get(top, (0, 0))
            hidden[top] = (n + 1, sz + size)
            continue

        entry: dict[str, Any] = {"path": rel, "size": size}
        if any(rel.startswith(r) for r in vendor_roots):
            entry["vendored"] = True
        elif size > MAX_FILE_CONTENT:
            entry["large"] = True
        else:
            c = text_or_none(p)
            if c is None:
                entry["binary"] = True
            elif len(c) > budget:
                entry["large"] = True
            elif PRIVATE_TEXT.search(c):
                entry["metadataOnly"] = True
            else:
                if rel == "task.toml":
                    c = scrub_toml(c)
                elif not rel.endswith((".md", ".txt")):
                    c = "\n".join(l for l in c.splitlines() if not URL_PROVENANCE_LINE.search(l)) + "\n"
                entry["content"] = c
                budget -= len(c)
        entries[rel] = entry

    files = [entries[r] for r in sorted(entries)]
    files += [{"path": top, "withheld": True, "count": n, "size": sz} for top, (n, sz) in sorted(hidden.items())]
    return files


def build_v10_readme(detail: dict[str, Any], cfg: dict[str, Any], row: dict[str, Any]) -> str:
    env = cfg.get("environment", {})
    agt = cfg.get("agent", {})
    ver = cfg.get("verifier", {})
    stack = str(row.get("stack") or "")
    stack_label = STACK_LABELS.get(stack, stack)
    rnd = int(row.get("round", 0) or 0)
    score = row.get("score")
    conf = str(row.get("conference") or "")
    ptitle = str(row.get("title") or "")
    repo = str(row.get("repo_url") or "")
    lines = [
        f"# {detail['name']}",
        "",
        "## Overview",
        f"- **Track**: NetBench v10 Real-Systems Pure Single-Task (Paper + Real Open-Source Repo, zero tree-merge, zero offline JSONL fallback)",
        f"- **Real Software Stack**: `{stack}` — {stack_label}",
        f"- **Subdomain**: `{row.get('subdomain', '')}` ({detail['category']})",
        f"- **Origin Research & Repo**: {ptitle} ({conf})" + (f" · `{repo}`" if repo else ""),
        f"- **Container Resources**: `{env.get('cpus', 2)}` CPU · `{env.get('memory_mb', 4096)}` MiB RAM · `{env.get('storage_mb', 8192)}` MiB disk · offline (`no-network`)",
        f"- **Timeouts**: Agent `{int(float(agt.get('timeout_sec', 3600)) // 60)}` min · Verifier `{int(float(ver.get('timeout_sec', 600)) // 60)}` min",
        "",
        "## Verification & Difficulty Gate",
        "- Verified natively in **Harbor 0.28.0** on ARM64 Linux 7.0 (`oracle = 1.0`, `nop = 0.0`) against live real-systems packet/protocol/kernel/simulator harnesses.",
        f"- **Independent Quality Audit**: `{score}/100` (C-final verified, zero provenance leak).",
        f"- **Solver Gate**: Defeated `gpt-6.2-sol (medium)` (`0/1`) at hardening round `R{rnd}`.",
        "",
        "## Notes",
        "- Reference solution (`solution/`) and hidden test suite (`tests/`) are withheld from this page to prevent benchmark contamination.",
        "",
    ]
    return "\n".join(lines)


def _extract_cases_pair(detail_str: str | None) -> list[int] | None:
    if not detail_str:
        return None
    m = re.search(r"hidden tests\s+(\d+)/(\d+)", detail_str)
    if m:
        return [int(m.group(1)), int(m.group(2))]
    return None


def build_benchmark_v10_json(
    rows: list[dict[str, Any]],
    v10_eval_root: pathlib.Path,
    mswea_path: pathlib.Path,
    out_bench: pathlib.Path,
) -> None:
    """Build netbench-site/benchmark-v10.json for /public/benchmark?set=v10."""
    mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {"sessions": {}}
    v10_sessions: list[tuple[str, dict[str, Any]]] = [
        (sid, info)
        for sid, info in (mswea.get("sessions") or {}).items()
        if info.get("project") == V10_PROJECT
    ]

    # Map (task_id, model_key) -> list of sample runs sorted by sample index
    # Normalize model_key to one of: gpt-6.2-sol, deepseek-v4.1-flash-1214, minimax-m4, qwen4-35b-a3b
    def norm_model(m: str) -> str:
        low = m.lower()
        if "gpt-6.2-sol" in low:
            return "gpt-6.2-sol"
        if "deepseek-v4.1-flash-1214" in low:
            return "deepseek-v4.1-flash-1214"
        if "minimax-m4" in low:
            return "minimax-m4"
        if "qwen4-35b-a3b" in low:
            return "qwen4-35b-a3b"
        return m.split("/")[-1]

    # Also load ledgers (Bailian + XHS-MaaS MiniMax M4) for exact verifier check counts & sub-check rates
    ledger_by_key: dict[tuple[str, str, int], dict[str, Any]] = {}
    for ledger_p in (v10_eval_root / "EVAL-LEDGER.jsonl", DEFAULT_V10_M4_EVAL_ROOT / "EVAL-LEDGER.jsonl"):
        if ledger_p.is_file():
            for ln in ledger_p.read_text(encoding="utf-8").splitlines():
                if not ln.strip():
                    continue
                r = json.loads(ln)
                if r.get("valid_execution"):
                    ledger_by_key[(norm_model(str(r["model"])), str(r["task_id"]), int(r.get("sample", 1)))] = r

    # Compute canonical full-suite denominator per task (guards against fail-fast early-abort smaller totals like 4/5 vs 866)
    canonical_total: dict[str, int] = {}
    for sid, info in v10_sessions:
        tid = str(info.get("task") or "")
        mk = norm_model(str(info.get("model") or ""))
        sample = int(info.get("sample") or 1)
        lrec = ledger_by_key.get((mk, tid, sample))
        tot = 0
        if lrec and isinstance(lrec.get("verifier_checks"), dict) and lrec["verifier_checks"].get("total"):
            tot = int(lrec["verifier_checks"]["total"])
        else:
            cp = _extract_cases_pair(info.get("detail"))
            if cp and cp[1] > 0:
                tot = int(cp[1])
        if tot > canonical_total.get(tid, 0):
            canonical_total[tid] = tot

    # Group sessions by (task_id, norm_model)
    grouped: dict[tuple[str, str], list[dict[str, Any]]] = {}
    for sid, info in v10_sessions:
        tid = str(info.get("task") or "")
        mk = norm_model(str(info.get("model") or ""))
        sample = int(info.get("sample") or 1)
        lrec = ledger_by_key.get((mk, tid, sample))
        cases = None
        if lrec and isinstance(lrec.get("verifier_checks"), dict) and lrec["verifier_checks"].get("total"):
            vc = lrec["verifier_checks"]
            cases = [int(vc.get("passed", 0)), max(int(vc["total"]), canonical_total.get(tid, 0))]
        if cases is None:
            cp = _extract_cases_pair(info.get("detail"))
            if cp:
                cases = [int(cp[0]), max(int(cp[1]), canonical_total.get(tid, 0))]
        grouped.setdefault((tid, mk), []).append({
            "sessionId": sid,
            "sample": sample,
            "verdict": info.get("verdict") or "unscored",
            "cases": cases,
            "steps": info.get("steps"),
            "tokens": info.get("tokens"),
            "durationMs": info.get("durationMs"),
            "cost": info.get("cost"),
            "detail": info.get("detail") or "",
        })
    for lst in grouped.values():
        lst.sort(key=lambda x: (x["sample"], x["sessionId"]))

    models_spec = [
        {"id": "gpt-6.2-sol", "label": "gpt-6.2-sol (medium)", "protocol": "avg@1 gate", "provider": "OpenAI / Codex"},
        {"id": "deepseek-v4.1-flash-1214", "label": "deepseek-v4.1-flash-1214", "protocol": "avg@2", "provider": "Alibaba Cloud Model Studio"},
        {"id": "minimax-m4", "label": "minimax-m4", "protocol": "avg@2", "provider": "XHS-MaaS"},
        {"id": "qwen4-35b-a3b", "label": "qwen4-35b-a3b", "protocol": "avg@2", "provider": "Alibaba Cloud Model Studio"},
    ]

    model_summaries: list[dict[str, Any]] = []
    for ms in models_spec:
        mid = ms["id"]
        trials_total = 0
        trials_passed = 0
        tasks_evaluated = 0
        tasks_passed_any = 0
        subcheck_rates: list[float] = []
        steps_list: list[float] = []
        tokens_list: list[float] = []
        dur_list: list[float] = []
        total_cost = 0.0
        by_stack: dict[str, dict[str, int]] = {}
        for row in rows:
            tid = row["task_id"]
            st = row["stack"]
            bs = by_stack.setdefault(st, {"tasks": 0, "trials": 0, "passed": 0, "tasksPassed": 0})
            bs["tasks"] += 1
            runs = grouped.get((tid, mid), [])
            if runs:
                tasks_evaluated += 1
                any_pass = False
                for r in runs:
                    trials_total += 1
                    bs["trials"] += 1
                    if r["verdict"] == "pass":
                        trials_passed += 1
                        bs["passed"] += 1
                        any_pass = True
                    if r.get("cases") and r["cases"][1] > 0:
                        subcheck_rates.append(r["cases"][0] / r["cases"][1])
                    if isinstance(r.get("steps"), (int, float)):
                        steps_list.append(float(r["steps"]))
                    if isinstance(r.get("tokens"), (int, float)):
                        tokens_list.append(float(r["tokens"]))
                    if isinstance(r.get("durationMs"), (int, float)):
                        dur_list.append(float(r["durationMs"]))
                    if isinstance(r.get("cost"), (int, float)):
                        total_cost += float(r["cost"])
                if any_pass:
                    tasks_passed_any += 1
                    bs["tasksPassed"] += 1
        model_summaries.append({
            **ms,
            "trialsTotal": trials_total,
            "trialsPassed": trials_passed,
            "avgRate": round(trials_passed / trials_total, 4) if trials_total else 0.0,
            "tasksEvaluated": tasks_evaluated,
            "tasksPassed": tasks_passed_any,
            "passAtK": round(tasks_passed_any / tasks_evaluated, 4) if tasks_evaluated else 0.0,
            "meanSubcheckRate": round(sum(subcheck_rates) / len(subcheck_rates), 4) if subcheck_rates else None,
            "avgSteps": round(sum(steps_list) / len(steps_list), 1) if steps_list else None,
            "avgTokens": round(sum(tokens_list) / len(tokens_list), 0) if tokens_list else None,
            "avgDurationMs": round(sum(dur_list) / len(dur_list), 0) if dur_list else None,
            "totalCost": round(total_cost, 4),
            "byStack": by_stack,
        })

    task_rows = []
    for row in rows:
        tid = row["task_id"]
        num = int(tid.split("-", 1)[0])
        cells: dict[str, Any] = {}
        for ms in models_spec:
            mid = ms["id"]
            runs = grouped.get((tid, mid), [])
            passed = sum(1 for r in runs if r["verdict"] == "pass")
            total = len(runs)
            if total == 0:
                status = "ungraded"
            elif passed == total:
                status = "pass"
            elif passed > 0:
                status = "partial"
            else:
                status = "fail"
            cells[mid] = {
                "status": status,
                "passed": passed,
                "total": total,
                "runs": runs,
            }
        task_rows.append({
            "id": tid,
            "number": num,
            "slug": row.get("slug", ""),
            "stack": row["stack"],
            "category": row["subdomain"],
            "conference": row.get("conference", ""),
            "paperTitle": row.get("title", ""),
            "round": int(row.get("round", 0) or 0),
            "score": row.get("score"),
            "wave": 1 if (cells["deepseek-v4.1-flash-1214"]["total"] > 0 or cells["qwen4-35b-a3b"]["total"] > 0) else 2,
            "cells": cells,
        })

    payload = {
        "name": f"NetBench v10 Real-Systems ({len(task_rows)} Tasks)",
        "project": V10_PROJECT,
        "generatedUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "stacks": [{"id": sid, "label": slabel} for sid, slabel in STACK_ORDER],
        "categories": [{"id": cid, "label": clabel} for cid, clabel in SUBDOMAIN_ORDER],
        "models": model_summaries,
        "tasks": task_rows,
    }
    text = json.dumps(payload, ensure_ascii=False, indent=1) + "\n"
    assert_clean_export(text, "benchmark-v10.json")
    out_bench.parent.mkdir(parents=True, exist_ok=True)
    out_bench.write_text(text, encoding="utf-8")
    print(f"Exported benchmark-v10.json ({len(task_rows)} tasks, {len(v10_sessions)} linked sessions) -> {out_bench}")


def export_v10(
    bench_root: pathlib.Path,
    v10_synth_root: pathlib.Path,
    v10_eval_root: pathlib.Path,
    out_catalog: pathlib.Path,
    out_details_dir: pathlib.Path,
    out_bench: pathlib.Path,
) -> None:
    fin_path = v10_synth_root / "V10-FINALIZED.jsonl"
    if not fin_path.is_file():
        raise FileNotFoundError(f"Missing {fin_path}")

    rows = [json.loads(line) for line in fin_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    rows.sort(key=lambda r: int(r["task_id"].split("-", 1)[0]))

    out_details_dir.mkdir(parents=True, exist_ok=True)
    expected_files = {f"{r['task_id']}.json" for r in rows}
    for old in out_details_dir.glob("*.json"):
        if old.name not in expected_files:
            old.unlink()

    catalog_tasks: list[dict[str, Any]] = []
    for row in rows:
        tid = row["task_id"]
        sd = row["subdomain"]
        stack = row["stack"]
        tdir = bench_root / "tasks" / tid
        cfg = tomllib.loads((tdir / "task.toml").read_text(encoding="utf-8"))
        tmeta = cfg.get("task", {})
        meta = cfg.get("metadata", {})
        env = cfg.get("environment", {})
        agent = cfg.get("agent", {})

        statement = (tdir / "instruction.md").read_text(encoding="utf-8")
        if not statement.strip():
            raise ValueError(f"Empty instruction.md for {tid}")
        heading = next(line for line in statement.splitlines() if line.strip()).strip()
        title = heading[2:] if heading.startswith("# ") else (tmeta.get("description") or heading)
        title = " ".join(title.replace("`", "").split())

        net_mode = "no-network" if env.get("allow_internet") is False else (env.get("network_mode") or "no-network")
        resources = {
            "cpus": env.get("cpus", 2),
            "memory_mb": env.get("memory_mb", 4096),
            "storage_mb": env.get("storage_mb", 8192),
            "gpus": 0,
            "network_mode": net_mode,
            "workdir": env.get("workdir") or "/workspace",
        }

        keywords = [k for k in dict.fromkeys([stack, "real-systems", "v10", *(meta.get("tags") or [])]) if k and k != sd]
        files = collect_files(tdir)
        for f in files:
            if f["path"].startswith(("solution/", "tests/")):
                if not f.get("withheld") or "content" in f:
                    raise ValueError(f"Withheld violation on {tid}: {f['path']}")

        score = row.get("score")
        rnd = int(row.get("round", 0) or 0)
        ptitle = str(row.get("title") or title)
        conf = str(row.get("conference") or "Real-Systems Research")
        inspired_by = {"title": ptitle, "venue": conf}

        detail: dict[str, Any] = {
            "id": tid,
            "name": f"netbench/{tid}",
            "description": f"{title} — real-systems {STACK_LABELS.get(stack, stack)} task grounded in {conf}.",
            "keywords": keywords,
            "category": CATEGORY_LABELS.get(sd, sd),
            "hardware": f"cpu · {stack}",
            "stack": stack,
            "resources": resources,
            "agentTimeoutSec": agent.get("timeout_sec"),
            "slug": tid,
            "version": "current",
            "overview": False,
            "instruction": statement,
            "inspiredBy": inspired_by,
            "review": {
                "status": "accepted",
                "score": score if isinstance(score, int) and 0 <= score <= 100 else None,
                "formal": f"Harbor 0.28.0 real-systems verified · gpt-6.2-sol medium 0/1 (R{rnd})",
            },
            "files": files,
        }
        detail["readme"] = build_v10_readme(detail, cfg, row)

        detail_text = json.dumps(detail, ensure_ascii=False, separators=(",", ":")) + "\n"
        assert_clean_export(detail_text, f"netbench-v10/{tid}.json")
        (out_details_dir / f"{tid}.json").write_text(detail_text, encoding="utf-8")

        evo_dirs = sorted(
            p for p in (bench_root / "easy-pool").glob(f"{tid}__round-*")
            if p.is_dir() and int(p.name.split("__round-")[1]) < rnd
        )
        catalog_tasks.append({
            "id": tid,
            "category": sd,
            "stack": stack,
            "stackLabel": STACK_LABELS.get(stack, stack),
            "title": title,
            "paperTitle": ptitle,
            "conference": conf,
            "repoUrl": row.get("repo_url") or "",
            "statement": statement,
            "kind": "instruction",
            "hardware": "cpu",
            "reviewScore": score,
            "hardeningRound": rnd,
            "evolutionCount": len(evo_dirs) + 1,
            "hasEvolution": len(evo_dirs) > 0,
            "agentTimeoutSec": int(float(agent.get("timeout_sec", 3600))),
            "gateLabel": row.get("difficulty_label") or "sol62-medium-unsolved-0of1",
            "finalizedUtc": row.get("utc") or "",
        })

    catalog = {
        "name": "NetBench v10 Real-Systems",
        "generatedUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "targetCount": len(catalog_tasks),
        "stacks": [{"id": sid, "label": slabel} for sid, slabel in STACK_ORDER],
        "categories": [{"id": cid, "label": clabel} for cid, clabel in SUBDOMAIN_ORDER],
        "tasks": catalog_tasks,
    }
    catalog_text = json.dumps(catalog, ensure_ascii=False, indent=1) + "\n"
    assert_clean_export(catalog_text, "netbench-v10-tasks.json")
    out_catalog.parent.mkdir(parents=True, exist_ok=True)
    out_catalog.write_text(catalog_text, encoding="utf-8")
    print(f"Exported {len(catalog_tasks)} v10 real-systems tasks -> {out_catalog} & {out_details_dir}")

    build_benchmark_v10_json(rows, v10_eval_root, HERE / "mswea-projects.json", out_bench)


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bench-root", type=pathlib.Path, default=DEFAULT_BENCH_ROOT)
    p.add_argument("--v10-synth-root", type=pathlib.Path, default=DEFAULT_V10_SYNTH_ROOT)
    p.add_argument("--v10-eval-root", type=pathlib.Path, default=DEFAULT_V10_EVAL_ROOT)
    p.add_argument("--out-catalog", type=pathlib.Path, default=HERE / "netbench-site" / "netbench-v10-tasks.json")
    p.add_argument("--out-details-dir", type=pathlib.Path, default=HERE / "netbench-site" / "netbench-v10")
    p.add_argument("--out-bench", type=pathlib.Path, default=HERE / "netbench-site" / "benchmark-v10.json")
    args = p.parse_args()
    export_v10(args.bench_root, args.v10_synth_root, args.v10_eval_root, args.out_catalog, args.out_details_dir, args.out_bench)


if __name__ == "__main__":
    main()
