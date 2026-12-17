#!/usr/bin/env python3
"""Export the Finalized 40 Tasks + 26 Pre-Hardening Evolutionary Versions (66 Versions Total)
dataset for the interactive NetBench Evolution Explorer UI on Render.

Outputs:
  - netbench-site/netbench-evolution.json             (compact catalog + KPIs + all 40 tasks x 66 versions x 3 models)
  - netbench-site/netbench-evolution/<task_id>.json   (per-task multi-version public docs, files & round diff manifests)

Security / Anti-Contamination:
  - Only public task material is exported: instruction.md, scrubbed task.toml, and public files under environment/.
  - Reference solutions (solution/) and hidden test suites (tests/) are strictly withheld on every version.
  - Every serialized payload is verified by assert_clean_export() for host paths and secret patterns.
"""
from __future__ import annotations

import argparse
import difflib
import json
import pathlib
import re
import statistics
import sys
import tomllib
from collections import defaultdict
from datetime import datetime, timezone
from typing import Any

HERE = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import netbench_v9_export as nv9  # type: ignore

DEFAULT_BENCH_ROOT = pathlib.Path("/data/shared/benchmarks/network-agent-benchmark-20261107")
DEFAULT_V8_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-synth-20261211")
DEFAULT_V9_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-synth-20261212-v9")
DEFAULT_EVAL_V9_32 = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-20261212")
DEFAULT_EVAL_NEW = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-qwen-evo-20261214")
DEFAULT_EVAL_DS1214 = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-ds1214-20261217")
V8_KEPT_PREFIXES = ("635-", "790-", "796-", "798-", "802-", "807-", "811-", "812-")

MODELS = ("deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1214", "qwen4-35b-a3b")

SHORT_LABELS = {
    "routing": "Routing & TE",
    "transport": "Transport & CC",
    "dataplane": "Data Plane & HW",
    "datacenter": "Datacenter & Cloud",
    "wireless": "Wireless & Cellular",
    "satellite": "Satellite & NTN",
    "optical": "Optical & Link",
    "measurement": "Measurement",
    "applications": "Applications",
    "edge_iot": "Edge & IoT",
}

KEY_DOC_NAMES = {
    "instruction.md",
    "CONTRACT.md",
    "PROTOCOL.md",
    "SPEC.md",
    "Dockerfile",
    "task.toml",
}


def task_num(tid: str) -> int:
    try:
        return int(tid.split("-", 1)[0])
    except Exception:
        return 999999


def parse_hidden_tests(detail: str) -> tuple[int | None, int | None]:
    if not detail:
        return None, None
    m = re.search(r"hidden tests\s+(\d+)/(\d+)", detail)
    if m:
        return int(m.group(1)), int(m.group(2))
    return None, None


def extract_subcheck(rec: dict[str, Any] | None, fallback_detail: str = "") -> tuple[int | None, int | None, float | None]:
    if isinstance(rec, dict):
        vc = rec.get("verifier_checks")
        if isinstance(vc, dict) and vc.get("total"):
            p = int(vc.get("passed", 0))
            t = int(vc["total"])
            return p, t, round(100.0 * p / t, 1) if t > 0 else None
        td_s = rec.get("trial_dir")
        if td_s:
            ctsv = pathlib.Path(str(td_s)) / "verifier" / "cases.tsv"
            if ctsv.is_file():
                case_rows = [ln.split("\t") for ln in ctsv.read_text(encoding="utf-8", errors="ignore").splitlines() if ln.startswith("case\t")]
                if case_rows:
                    p = sum(1 for row in case_rows if len(row) >= 3 and row[2].strip().lower() == "pass")
                    t = len(case_rows)
                    return p, t, round(100.0 * p / t, 1)
    p, t = parse_hidden_tests(fallback_detail)
    if p is not None and t and t > 0:
        return p, t, round(100.0 * p / t, 1)
    if isinstance(rec, dict) and (str(rec.get("status") or "").upper() == "PASS" or float(rec.get("reward") or 0) >= 1.0):
        return None, None, 100.0
    return None, None, None


def find_contract_file(files: list[dict[str, Any]]) -> tuple[str | None, str | None]:
    """Find the primary technical contract/spec markdown file under environment/."""
    preferred = [
        "environment/CONTRACT.md",
        "environment/workspace/CONTRACT.md",
        "environment/PROTOCOL.md",
        "environment/SPEC.md",
        "environment/workspace/PROTOCOL.md",
        "environment/workspace/SPEC.md",
    ]
    by_path = {f["path"]: f for f in files if isinstance(f.get("content"), str)}
    for p in preferred:
        if p in by_path:
            return p, by_path[p]["content"]
    for f in files:
        if isinstance(f.get("content"), str) and f["path"].startswith("environment/"):
            name = pathlib.PurePosixPath(f["path"]).name.upper()
            if name in ("CONTRACT.MD", "PROTOCOL.MD", "SPEC.MD"):
                return f["path"], f["content"]
    return None, None


def line_diff_counts(old_text: str | None, new_text: str | None) -> tuple[int, int]:
    a = (old_text or "").splitlines()
    b = (new_text or "").splitlines()
    if a == b:
        return 0, 0
    sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
    adds = 0
    dels = 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "insert":
            adds += j2 - j1
        elif tag == "delete":
            dels += i2 - i1
        elif tag == "replace":
            dels += i2 - i1
            adds += j2 - j1
    return adds, dels


def compute_transition_changes(
    prev_files: list[dict[str, Any]],
    next_files: list[dict[str, Any]],
    prev_dir: pathlib.Path,
    next_dir: pathlib.Path,
) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Compute public file changes between two versions strictly on non-withheld files."""
    p_map = {f["path"]: f for f in prev_files if not f.get("withheld")}
    n_map = {f["path"]: f for f in next_files if not f.get("withheld")}
    all_paths = sorted(set(p_map) | set(n_map))

    changes: list[dict[str, Any]] = []
    counts = {"added": 0, "modified": 0, "removed": 0}

    for rel in all_paths:
        pf = p_map.get(rel)
        nf = n_map.get(rel)
        base_name = pathlib.PurePosixPath(rel).name
        is_key = rel == "instruction.md" or rel == "task.toml" or base_name in KEY_DOC_NAMES

        if pf is None and nf is not None:
            counts["added"] += 1
            text_b = nf.get("content")
            adds = len(text_b.splitlines()) if isinstance(text_b, str) else None
            changes.append({
                "path": rel,
                "kind": "added",
                "addedLines": adds,
                "removedLines": 0 if adds is not None else None,
                "isKeyDoc": is_key,
                "hasTextContent": isinstance(text_b, str),
            })
        elif pf is not None and nf is None:
            counts["removed"] += 1
            text_a = pf.get("content")
            dels = len(text_a.splitlines()) if isinstance(text_a, str) else None
            changes.append({
                "path": rel,
                "kind": "removed",
                "addedLines": 0 if dels is not None else None,
                "removedLines": dels,
                "isKeyDoc": is_key,
                "hasTextContent": isinstance(text_a, str),
            })
        elif pf is not None and nf is not None:
            text_a = pf.get("content")
            text_b = nf.get("content")
            if isinstance(text_a, str) and isinstance(text_b, str):
                if text_a == text_b:
                    continue
                adds, dels = line_diff_counts(text_a, text_b)
                counts["modified"] += 1
                changes.append({
                    "path": rel,
                    "kind": "modified",
                    "addedLines": adds,
                    "removedLines": dels,
                    "isKeyDoc": is_key,
                    "hasTextContent": True,
                })
            else:
                # Non-text or vendored/large file: compare raw bytes on disk if available
                fp_a = prev_dir / rel
                fp_b = next_dir / rel
                same = (
                    pf.get("size") == nf.get("size")
                    and fp_a.is_file()
                    and fp_b.is_file()
                    and fp_a.read_bytes() == fp_b.read_bytes()
                )
                if not same:
                    counts["modified"] += 1
                    changes.append({
                        "path": rel,
                        "kind": "modified",
                        "addedLines": None,
                        "removedLines": None,
                        "isKeyDoc": is_key,
                        "hasTextContent": False,
                    })

    # Sort key docs first (instruction.md -> CONTRACT/PROTOCOL/SPEC -> Dockerfile -> task.toml -> rest)
    def sort_key(ch: dict[str, Any]) -> tuple[int, str]:
        p = ch["path"]
        if p == "instruction.md":
            return (0, p)
        bn = pathlib.PurePosixPath(p).name.upper()
        if bn in ("CONTRACT.MD", "PROTOCOL.MD", "SPEC.MD"):
            return (1, p)
        if bn == "DOCKERFILE":
            return (2, p)
        if p == "task.toml":
            return (3, p)
        if ch["isKeyDoc"]:
            return (4, p)
        if ch["hasTextContent"]:
            return (5, p)
        return (6, p)

    changes.sort(key=sort_key)
    return changes, counts


def load_session_lookup(
    mswea_path: pathlib.Path,
    v9_meta_path: pathlib.Path,
    evo_meta_path: pathlib.Path,
    ds1214_meta_path: pathlib.Path | None = None,
) -> dict[tuple[str, int, str, int], dict[str, Any]]:
    """Build deterministic lookup: (base_task_id, round_int, model_key, sample_int) -> session dict.

    model_key in {"sol62m", "deepseek-v4.1-flash-1017", "deepseek-v4.1-flash-1214", "qwen4-35b-a3b"}.
    """
    mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {}
    mswea_sessions = mswea.get("sessions") or {}

    lookup: dict[tuple[str, int, str, int], dict[str, Any]] = {}

    # 1. Load netbench-v9 (32 finalized v9 tasks: sol62m final + DS avg@3 + Qwen4 avg@3)
    if v9_meta_path.is_file():
        pm = json.loads(v9_meta_path.read_text(encoding="utf-8"))
        for sid, info in (pm.get("sessions") or {}).items():
            if sid not in mswea_sessions:
                continue
            tid = str(info.get("task") or "")
            model = str(info.get("model") or "")
            sf = str(info.get("sessionFile") or "")
            if model == "gpt-6.2-sol":
                mkey, samp = "sol62m", 1
            else:
                m_a = re.search(r"-a(\d+)\.jsonl$", sf)
                mkey, samp = model, (int(m_a.group(1)) if m_a else 1)
            # Round is filled in as -1 placeholder for "final round" and remapped once final_round is known
            ms = mswea_sessions[sid]
            lookup[(tid, -1, mkey, samp)] = {
                "sessionId": sid,
                "project": ms.get("project") or "netbench-v9",
                "verdict": ms.get("verdict") or info.get("verdict") or "unscored",
                "detail": ms.get("detail") or info.get("detail") or "",
                "steps": ms.get("steps") if ms.get("steps") is not None else info.get("steps"),
                "durationMs": ms.get("durationMs") if ms.get("durationMs") is not None else info.get("durationMs"),
            }

    # 2. Load netbench-v9-breakthroughs (sol62m R0/R1 breakthrough sessions for v9 tasks)
    for sid, ms in mswea_sessions.items():
        if ms.get("project") != "netbench-v9-breakthroughs":
            continue
        tid = str(ms.get("task") or "")
        det = str(ms.get("detail") or "")
        m_r = re.match(r"^r(\d+)\s+breakthrough", det)
        if not m_r:
            continue
        rnd = int(m_r.group(1))
        lookup[(tid, rnd, "sol62m", 1)] = {
            "sessionId": sid,
            "project": "netbench-v9-breakthroughs",
            "verdict": ms.get("verdict") or "pass",
            "detail": det,
            "steps": ms.get("steps"),
            "durationMs": ms.get("durationMs"),
        }

    # 3. Load netbench-v9-final40-evo (136 DS/Qwen4 Full-Pika + 15 v8-kept sol62m sessions)
    if evo_meta_path.is_file():
        em = json.loads(evo_meta_path.read_text(encoding="utf-8"))
        for sid, info in em.items():
            if sid not in mswea_sessions:
                continue
            ms = mswea_sessions[sid]
            raw_task = str(info.get("task") or ms.get("task") or "")
            base_tid = str(info.get("base_task_id") or raw_task.split("__round-")[0])
            cohort = str(info.get("cohort") or "")
            model = str(info.get("model") or ms.get("model") or "")
            samp = int(info.get("sample") or 1)
            mkey = "sol62m" if model == "gpt-6.2-sol" else model

            if "__round-" in raw_task:
                rnd = int(raw_task.split("__round-")[-1])
            elif cohort in ("v8-kept8-final", "v8-kept8-sol62m-final"):
                rnd = -1  # final round
            else:
                r_raw = str(info.get("round") or "")
                m_r = re.search(r"(\d+)", r_raw)
                rnd = int(m_r.group(1)) if m_r else -1

            lookup[(base_tid, rnd, mkey, samp)] = {
                "sessionId": sid,
                "project": ms.get("project") or "netbench-v9-final40-evo",
                "verdict": ms.get("verdict") or info.get("verdict") or "unscored",
                "detail": ms.get("detail") or info.get("detail") or "",
                "steps": ms.get("steps") if ms.get("steps") is not None else info.get("steps"),
                "durationMs": ms.get("durationMs") if ms.get("durationMs") is not None else info.get("durationMs"),
            }

    # 4. Load netbench-v9-ds1214 (132 Full-Pika deepseek-v4.1-flash-1214 avg@2 sessions across all 66 versions)
    if ds1214_meta_path and ds1214_meta_path.is_file():
        dm = json.loads(ds1214_meta_path.read_text(encoding="utf-8"))
        for sid, info in dm.items():
            if sid not in mswea_sessions:
                continue
            ms = mswea_sessions[sid]
            raw_task = str(info.get("task") or ms.get("task") or "")
            base_tid = str(info.get("base_task_id") or raw_task.split("__round-")[0])
            model = str(info.get("model") or ms.get("model") or "deepseek-v4.1-flash-1214")
            samp = int(info.get("sample") or 1)
            if "__round-" in raw_task:
                rnd = int(raw_task.split("__round-")[-1])
            else:
                rnd = -1  # final round (both v8-kept8-final and v9-final32)
            lookup[(base_tid, rnd, model, samp)] = {
                "sessionId": sid,
                "project": ms.get("project") or "netbench-v9-ds1214",
                "verdict": ms.get("verdict") or info.get("verdict") or "unscored",
                "detail": ms.get("detail") or info.get("detail") or "",
                "steps": ms.get("steps") if ms.get("steps") is not None else info.get("steps"),
                "durationMs": ms.get("durationMs") if ms.get("durationMs") is not None else info.get("durationMs"),
            }

    return lookup


def load_ledgers(
    eval_v9_32: pathlib.Path,
    eval_new: pathlib.Path,
    v9_final_ids: set[str],
    eval_ds1214: pathlib.Path | None = None,
) -> dict[tuple[str, str, int], dict[str, Any]]:
    rec_all: dict[tuple[str, str, int], dict[str, Any]] = {}
    p1 = eval_v9_32 / "EVAL-LEDGER.jsonl"
    if p1.is_file():
        for ln in p1.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            r = json.loads(ln)
            if not r.get("valid_execution"):
                continue
            tid = str(r.get("task_id") or "")
            m = str(r.get("model") or "")
            s = int(r.get("sample") or 1)
            if tid in v9_final_ids and m in MODELS and s in (1, 2, 3):
                rec_all[(m, tid, s)] = r

    for p_extra in (eval_new / "EVAL-LEDGER.jsonl", (eval_ds1214 / "EVAL-LEDGER.jsonl") if eval_ds1214 else None):
        if p_extra and p_extra.is_file():
            for ln in p_extra.read_text(encoding="utf-8").splitlines():
                if not ln.strip():
                    continue
                r = json.loads(ln)
                if r.get("valid_execution"):
                    rec_all[(str(r["model"]), str(r["task_id"]), int(r.get("sample") or 1))] = r
    return rec_all


def load_sol62m_records(auth_root: pathlib.Path, tid: str, rnd: int) -> dict[str, Any]:
    sp = auth_root / tid / f"HARBOR-SOL62M-R{rnd}.json"
    if not sp.is_file():
        return {}
    try:
        d = json.loads(sp.read_text(encoding="utf-8"))
        atts = [a for a in (d.get("attempts") or []) if a.get("valid_execution")]
        return atts[-1] if atts else {}
    except Exception:
        return {}


def export_evolution(
    bench_root: pathlib.Path = DEFAULT_BENCH_ROOT,
    v8_root: pathlib.Path = DEFAULT_V8_ROOT,
    v9_root: pathlib.Path = DEFAULT_V9_ROOT,
    eval_v9_32: pathlib.Path = DEFAULT_EVAL_V9_32,
    eval_new: pathlib.Path = DEFAULT_EVAL_NEW,
    eval_ds1214: pathlib.Path = DEFAULT_EVAL_DS1214,
    mswea_path: pathlib.Path = HERE / "mswea-projects.json",
    out_catalog: pathlib.Path = HERE / "netbench-site" / "netbench-evolution.json",
    out_details_dir: pathlib.Path = HERE / "netbench-site" / "netbench-evolution",
) -> None:
    auth_root = bench_root / "authoring"
    papers_path = HERE / "netbench-site" / "papers.json"
    papers = json.loads(papers_path.read_text(encoding="utf-8")) if papers_path.is_file() else {}

    v8_tasks = json.loads((v8_root / "STATE.json").read_text(encoding="utf-8")).get("tasks") or {}
    v9_tasks = json.loads((v9_root / "STATE.json").read_text(encoding="utf-8")).get("tasks") or {}

    base_meta: dict[str, dict[str, Any]] = {}
    for tid, t in v8_tasks.items():
        if tid.startswith(V8_KEPT_PREFIXES) and t.get("state") == "FINALIZED":
            base_meta[tid] = {
                "sourcePool": "v8-kept",
                "subdomain": str(t.get("subdomain") or ""),
                "finalRound": int(t.get("round", 0) or 0),
                "origin": "v8-codex",
                "reviewScore": t.get("c_score"),
                "gpuRequired": bool(t.get("gpu_required", False)),
                "parentA": str(t.get("parent_a") or ""),
                "parentB": str(t.get("parent_b") or ""),
                "finalizedUtc": str(t.get("updated_utc") or ""),
            }

    for tid, t in v9_tasks.items():
        if t.get("state") == "FINALIZED":
            base_meta[tid] = {
                "sourcePool": "v9",
                "subdomain": str(t.get("subdomain") or ""),
                "finalRound": int(t.get("round", 0) or 0),
                "origin": str(t.get("origin") or "v9-codex"),
                "reviewScore": t.get("c_score"),
                "gpuRequired": bool(t.get("gpu_required", False)),
                "parentA": str(t.get("parent_a") or ""),
                "parentB": str(t.get("parent_b") or ""),
                "finalizedUtc": str(t.get("updated_utc") or ""),
            }

    # Supplement v9 fields from V9-FINALIZED.jsonl if needed
    fin_jsonl = v9_root / "V9-FINALIZED.jsonl"
    if fin_jsonl.is_file():
        for ln in fin_jsonl.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            r = json.loads(ln)
            tid = r["task_id"]
            if tid in base_meta:
                if base_meta[tid]["reviewScore"] is None and r.get("score") is not None:
                    base_meta[tid]["reviewScore"] = r.get("score")
                if not base_meta[tid]["parentA"] and r.get("parent_a"):
                    base_meta[tid]["parentA"] = r["parent_a"]
                if not base_meta[tid]["parentB"] and r.get("parent_b"):
                    base_meta[tid]["parentB"] = r["parent_b"]
                if r.get("gpu_required"):
                    base_meta[tid]["gpuRequired"] = True
                if not base_meta[tid]["finalizedUtc"] and r.get("utc"):
                    base_meta[tid]["finalizedUtc"] = r["utc"]

    v9_final_ids = {tid for tid, m in base_meta.items() if m["sourcePool"] == "v9"}
    rec_all = load_ledgers(eval_v9_32, eval_new, v9_final_ids, eval_ds1214=eval_ds1214)

    evo_manifest = json.loads((eval_new / "TASKS-FINAL40-EVO.json").read_text(encoding="utf-8"))
    evo_dir_by_key: dict[tuple[str, int], pathlib.Path] = {}
    for item in evo_manifest:
        if item.get("cohort", "").endswith("-evo"):
            rnd = int(str(item["round"]).split("-")[-1])
            evo_dir_by_key[(item["base_task_id"], rnd)] = pathlib.Path(item["task_path"])

    sess_lookup = load_session_lookup(
        mswea_path=mswea_path,
        v9_meta_path=eval_v9_32 / "pi-export" / "netbench-v9" / "project_meta.json",
        evo_meta_path=eval_new / "pi-export" / "netbench-v9-final40-evo" / "sessions_meta.json",
        ds1214_meta_path=eval_ds1214 / "pi-export" / "netbench-v9-ds1214" / "sessions_meta.json",
    )

    report_json_path = eval_new / "EVAL-FINAL40-EVO-REPORT-20261215.json"
    report_data = json.loads(report_json_path.read_text(encoding="utf-8")) if report_json_path.is_file() else {}

    out_details_dir.mkdir(parents=True, exist_ok=True)
    expected_detail_files = {f"{tid}.json" for tid in base_meta}
    for old in out_details_dir.glob("*.json"):
        if old.name not in expected_detail_files:
            old.unlink()

    catalog_tasks: list[dict[str, Any]] = []
    total_versions = 0
    total_trajectories = 0
    missing_sessions: list[str] = []

    for tid in sorted(base_meta, key=task_num):
        bm = base_meta[tid]
        sd = bm["subdomain"]
        final_r = bm["finalRound"]
        adir = auth_root / tid
        merge_spec_p = adir / "merge_spec.json"
        merge_spec = json.loads(merge_spec_p.read_text(encoding="utf-8")) if merge_spec_p.is_file() else {}
        pa = bm["parentA"] or str(merge_spec.get("parent_a") or "")
        pb = bm["parentB"] or str(merge_spec.get("parent_b") or "")

        ta, va = nv9.lookup_parent_paper(pa, papers, auth_root)
        tb, vb = nv9.lookup_parent_paper(pb, papers, auth_root)
        inspired_title = " × ".join(x for x in (ta or pa, tb or pb) if x)
        inspired_venue = " · ".join(x for x in (va, vb) if x)
        if not inspired_title:
            ts, vs = nv9.lookup_parent_paper(tid, papers, auth_root)
            inspired_title, inspired_venue = ts, vs
        inspired_by = (
            {"title": inspired_title, "venue": inspired_venue or ("NetBench Dual-Parent Merge" if (pa or pb) else "NetBench Research Seed")}
            if inspired_title
            else None
        )

        # Build each version R0 .. final_r
        versions_summary: list[dict[str, Any]] = []
        versions_detail: list[dict[str, Any]] = []
        version_dirs: dict[int, pathlib.Path] = {}
        version_files_cache: dict[int, list[dict[str, Any]]] = {}
        version_instr_cache: dict[int, str] = {}
        version_contract_cache: dict[int, str | None] = {}
        final_title = tid
        hardware = "gpu" if bm["gpuRequired"] else "cpu"
        ds_solved_evo = False
        ds1214_solved_evo = False

        for r in range(final_r + 1):
            is_final = r == final_r
            v_tid = tid if is_final else f"{tid}__round-{r}"
            vdir = (bench_root / "tasks" / tid) if is_final else evo_dir_by_key[(tid, r)]
            if not vdir.is_dir():
                raise FileNotFoundError(f"Missing version dir for {tid} R{r}: {vdir}")
            version_dirs[r] = vdir

            cfg = tomllib.loads((vdir / "task.toml").read_text(encoding="utf-8"))
            tmeta = cfg.get("task", {})
            meta = cfg.get("metadata", {})
            env = cfg.get("environment", {})
            agent = cfg.get("agent", {})

            statement = (vdir / "instruction.md").read_text(encoding="utf-8")
            heading = next((ln for ln in statement.splitlines() if ln.strip()), tid).strip()
            v_title = heading[2:] if heading.startswith("# ") else (tmeta.get("description") or heading)
            v_title = " ".join(v_title.replace("`", "").split())
            if is_final:
                final_title = v_title
                if (env.get("gpus") or 0) > 0:
                    hardware = "gpu"

            files = nv9.collect_files(vdir)
            for f in files:
                if f["path"].startswith(("solution/", "tests/")):
                    if not f.get("withheld") or "content" in f:
                        raise ValueError(f"Withheld violation on {v_tid}: {f['path']}")

            contract_path, contract_text = find_contract_file(files)
            version_files_cache[r] = files
            version_instr_cache[r] = statement
            version_contract_cache[r] = contract_text

            net_mode = "no-network" if env.get("allow_internet") is False else (env.get("network_mode") or "no-network")
            gpu_req = bool(bm["gpuRequired"] or (env.get("gpus") or 0) > 0)
            resources = {
                "cpus": env.get("cpus"),
                "memory_mb": env.get("memory_mb"),
                "storage_mb": env.get("storage_mb"),
                "gpus": env.get("gpus", 1 if gpu_req else 0),
                "network_mode": net_mode,
                "workdir": env.get("workdir") or "/workspace",
            }
            keywords = [k for k in dict.fromkeys(tmeta.get("keywords", []) or meta.get("tags", []) or []) if k and k != sd]
            if not keywords:
                keywords = [sd, "gpu" if gpu_req else "cpu"]

            ver_tag = str(tmeta.get("version") or cfg.get("version") or f"{r + 1}.0.0")
            if final_r == 0:
                r_label = "R0 · Final (1-shot)"
            elif is_final:
                r_label = f"R{r} · Final"
            elif r == 0:
                r_label = "R0 · Initial"
            else:
                r_label = f"R{r} · Hardened"

            # Diff summary from R(r-1) -> R(r)
            diff_from_prev = None
            if r > 0:
                changes_prev, counts_prev = compute_transition_changes(
                    version_files_cache[r - 1], files, version_dirs[r - 1], vdir
                )
                i_add, i_del = line_diff_counts(version_instr_cache[r - 1], statement)
                c_add, c_del = line_diff_counts(version_contract_cache[r - 1], contract_text)
                diff_from_prev = {
                    "fromRound": r - 1,
                    "toRound": r,
                    "filesAdded": counts_prev["added"],
                    "filesModified": counts_prev["modified"],
                    "filesRemoved": counts_prev["removed"],
                    "instructionAdded": i_add,
                    "instructionRemoved": i_del,
                    "contractAdded": c_add,
                    "contractRemoved": c_del,
                    "changedKeyFiles": [c["path"] for c in changes_prev if c["isKeyDoc"]][:6],
                }

            # Model 1: gpt-6.2-sol medium
            sol_att = load_sol62m_records(auth_root, tid, r)
            sol_sess = sess_lookup.get((tid, -1 if is_final else r, "sol62m", 1)) or sess_lookup.get((tid, r, "sol62m", 1))
            if not sol_sess:
                missing_sessions.append(f"{v_tid}/sol62m")
            sol_rw = sol_att.get("reward")
            if sol_rw is None and sol_sess:
                sol_rw = 1.0 if sol_sess["verdict"] == "pass" else 0.0
            sol_verdict = "pass" if (sol_rw is not None and float(sol_rw) >= 1.0) else (
                sol_sess["verdict"] if sol_sess else ("fail" if sol_rw is not None else "unscored")
            )
            sol_detail = (sol_sess or {}).get("detail") or ""
            sp, st_tot, spct = extract_subcheck(None, sol_detail)
            if sp is None and sol_verdict == "pass":
                spct = 100.0
            sol_obj = {
                "verdict": sol_verdict,
                "reward": float(sol_rw) if sol_rw is not None else None,
                "subcheckPassed": sp,
                "subcheckTotal": st_tot,
                "subcheckPct": spct,
                "turns": sol_att.get("turns") or (sol_sess or {}).get("steps"),
                "durationSec": round(float(sol_att["elapsed_sec"]), 1)
                if sol_att.get("elapsed_sec") is not None
                else (round(float(sol_sess["durationMs"]) / 1000.0, 1) if (sol_sess and sol_sess.get("durationMs")) else None),
                "detail": sol_detail,
                "sessionId": (sol_sess or {}).get("sessionId"),
                "project": (sol_sess or {}).get("project"),
            }
            if sol_obj["sessionId"]:
                total_trajectories += 1

            # Models 2, 3, 4: DeepSeek V4.1 Flash (1017), DeepSeek V4.1 Flash (1214), and Qwen4-35B-A3B
            model_aggs: dict[str, dict[str, Any]] = {}
            base_samples = (1, 2, 3) if (bm["sourcePool"] == "v9" and is_final) else (1, 2)
            model_specs = (
                ("deepseek-v4.1-flash-1017", "deepseek", base_samples),
                ("deepseek-v4.1-flash-1214", "deepseek1214", (1, 2)),
                ("qwen4-35b-a3b", "qwen4", base_samples),
            )
            for m_id, m_alias, samples in model_specs:
                runs = []
                for samp in samples:
                    lr = rec_all.get((m_id, v_tid, samp))
                    ss = sess_lookup.get((tid, -1 if is_final else r, m_id, samp)) or sess_lookup.get((tid, r, m_id, samp))
                    if not ss:
                        missing_sessions.append(f"{v_tid}/{m_alias}/s{samp}")
                    rw = lr.get("reward") if lr else None
                    status_s = str((lr or {}).get("status") or "").upper()
                    verdict = "pass" if (status_s == "PASS" or (rw is not None and float(rw) >= 1.0)) else (
                        "fail" if (status_s == "FAIL" or (ss and ss.get("verdict") == "fail") or rw is not None) else "unscored"
                    )
                    detail = (ss or {}).get("detail") or ""
                    p_chk, t_chk, pct_chk = extract_subcheck(lr, detail)
                    if p_chk is not None and t_chk and "hidden tests" not in detail:
                        detail = f"hidden tests {p_chk}/{t_chk}" + (f" · {detail}" if detail else "")
                    timeout = bool((lr or {}).get("exception_type") == "AgentTimeoutError") or ("timeout" in detail.lower())
                    dur_s = (
                        round(float(lr["elapsed_sec"]), 1)
                        if (lr and lr.get("elapsed_sec") is not None)
                        else (round(float(ss["durationMs"]) / 1000.0, 1) if (ss and ss.get("durationMs")) else None)
                    )
                    runs.append({
                        "sample": samp,
                        "verdict": verdict,
                        "reward": float(rw) if rw is not None else None,
                        "subcheckPassed": p_chk,
                        "subcheckTotal": t_chk,
                        "subcheckPct": pct_chk,
                        "turns": (lr or {}).get("agent_turns") or (ss or {}).get("steps"),
                        "durationSec": dur_s,
                        "timeout": timeout,
                        "detail": detail,
                        "sessionId": (ss or {}).get("sessionId"),
                        "project": (ss or {}).get("project"),
                    })
                    if (ss or {}).get("sessionId"):
                        total_trajectories += 1

                avg2_runs = [x for x in runs if x["sample"] in (1, 2)]
                pass_avg2 = sum(1 for x in avg2_runs if x["verdict"] == "pass")
                pass_all = sum(1 for x in runs if x["verdict"] == "pass")
                pcts_avg2 = [x["subcheckPct"] for x in avg2_runs if x["subcheckPct"] is not None]
                pcts_all = [x["subcheckPct"] for x in runs if x["subcheckPct"] is not None]
                if m_alias == "deepseek" and not is_final and pass_avg2 > 0:
                    ds_solved_evo = True
                if m_alias == "deepseek1214" and not is_final and pass_avg2 > 0:
                    ds1214_solved_evo = True
                model_aggs[m_alias] = {
                    "passAvg2": pass_avg2,
                    "totalAvg2": len(avg2_runs),
                    "passAll": pass_all,
                    "totalAll": len(runs),
                    "meanSubcheckPct": round(statistics.mean(pcts_avg2), 1) if pcts_avg2 else None,
                    "bestSubcheckPct": round(max(pcts_all), 1) if pcts_all else None,
                    "runs": runs,
                }

            v_summary = {
                "round": r,
                "roundId": f"round-{r}",
                "versionTaskId": v_tid,
                "isFinal": is_final,
                "label": r_label,
                "versionTag": ver_tag,
                "instructionLines": len(statement.splitlines()),
                "contractPath": contract_path,
                "contractLines": len(contract_text.splitlines()) if contract_text else 0,
                "publicFileCount": sum(1 for f in files if not f.get("withheld")),
                "diffFromPrev": diff_from_prev,
                "sol62m": sol_obj,
                "deepseek": model_aggs["deepseek"],
                "deepseek1214": model_aggs["deepseek1214"],
                "qwen4": model_aggs["qwen4"],
            }
            versions_summary.append(v_summary)

            desc = tmeta.get("description") or str(merge_spec.get("coupling_theme") or v_title)
            row_for_readme = {
                "subdomain": sd,
                "gpu_required": gpu_req,
                "round": r,
                "_cohort": "finalized",
            }
            tmp_detail = {
                "slug": v_tid,
                "description": desc,
                "keywords": keywords,
                "resources": resources,
                "agentTimeoutSec": agent.get("timeout_sec"),
                "instruction": statement,
                "review": {"score": bm["reviewScore"]},
                "files": files,
            }
            readme_text = nv9.build_v9_readme(tmp_detail, cfg, row_for_readme, merge_spec)
            if not is_final:
                readme_text = readme_text.replace(
                    "Difficulty gate: **`gpt-6.2-sol` (medium, 1 attempt) = `0/1` unsolved**.",
                    f"Pre-hardening evolutionary version (`R{r}`): **`gpt-6.2-sol` (medium) solved (`1/1`)**, motivating semantic hardening toward `R{final_r}`.",
                )

            versions_detail.append({
                **v_summary,
                "description": desc,
                "keywords": keywords,
                "resources": resources,
                "agentTimeoutSec": agent.get("timeout_sec"),
                "readme": readme_text,
                "instruction": statement,
                "contract": contract_text,
                "files": files,
            })
            total_versions += 1

        # Precompute transitions for all pairs (0->1, 1->2, and 0->2 when final_r == 2)
        round_transitions: list[dict[str, Any]] = []
        pairs_to_diff = [(r, r + 1) for r in range(final_r)]
        if final_r >= 2:
            pairs_to_diff.append((0, final_r))
        for r_from, r_to in pairs_to_diff:
            ch_list, _cnt = compute_transition_changes(
                version_files_cache[r_from],
                version_files_cache[r_to],
                version_dirs[r_from],
                version_dirs[r_to],
            )
            round_transitions.append({
                "fromRound": r_from,
                "toRound": r_to,
                "changes": ch_list,
            })

        task_summary = {
            "id": tid,
            "number": task_num(tid),
            "title": final_title,
            "subdomain": sd,
            "categoryLabel": nv9.CATEGORY_LABELS.get(sd, sd),
            "sourcePool": bm["sourcePool"],
            "origin": bm["origin"],
            "hardware": hardware,
            "gpuRequired": hardware == "gpu",
            "reviewScore": bm["reviewScore"],
            "finalRound": final_r,
            "evolved": final_r > 0,
            "deepseekSolvedEvo": ds_solved_evo,
            "deepseek1214SolvedEvo": ds1214_solved_evo,
            "parentA": pa,
            "parentB": pb,
            "inspiredBy": inspired_by,
            "couplingTheme": str(merge_spec.get("coupling_theme") or ""),
            "forwardCoupling": str(merge_spec.get("forward_coupling_a_to_b") or ""),
            "feedbackCoupling": str(merge_spec.get("feedback_coupling_b_to_a") or ""),
            "versions": versions_summary,
        }
        catalog_tasks.append(task_summary)

        task_detail = {
            **task_summary,
            "versions": versions_detail,
            "roundTransitions": round_transitions,
        }
        detail_text = json.dumps(task_detail, ensure_ascii=False, separators=(",", ":")) + "\n"
        nv9.assert_clean_export(detail_text, f"netbench-evolution/{tid}.json")
        (out_details_dir / f"{tid}.json").write_text(detail_text, encoding="utf-8")

    # Summary KPIs
    v9_count = sum(1 for t in catalog_tasks if t["sourcePool"] == "v9")
    v8_count = sum(1 for t in catalog_tasks if t["sourcePool"] == "v8-kept")
    evolved_count = sum(1 for t in catalog_tasks if t["evolved"])
    one_shot_count = len(catalog_tasks) - evolved_count
    two_round_count = sum(1 for t in catalog_tasks if t["finalRound"] == 2)
    one_round_count = sum(1 for t in catalog_tasks if t["finalRound"] == 1)
    gpu_count = sum(1 for t in catalog_tasks if t["gpuRequired"])
    cpu_count = len(catalog_tasks) - gpu_count
    ds_evo_solved_count = sum(1 for t in catalog_tasks if t["deepseekSolvedEvo"])
    ds1214_evo_solved_count = sum(1 for t in catalog_tasks if t["deepseek1214SolvedEvo"])

    def compute_model_stats(m_alias: str) -> dict[str, Any]:
        evo_pass = evo_tot = final_pass = final_tot = 0
        v8_evo_pass = v8_evo_tot = v9_evo_pass = v9_evo_tot = 0
        evo_pcts: list[float] = []
        final_pcts: list[float] = []
        evo_to = final_to = 0
        evo_tasks_solved: list[int] = []
        for t in catalog_tasks:
            task_solved_evo = False
            for v in t["versions"]:
                agg = v.get(m_alias) or {}
                avg2 = [x for x in (agg.get("runs") or []) if x.get("sample") in (1, 2)]
                p = sum(1 for x in avg2 if x.get("verdict") == "pass")
                n = len(avg2)
                pcts = [float(x["subcheckPct"]) for x in avg2 if x.get("subcheckPct") is not None]
                tos = sum(1 for x in avg2 if x.get("timeout"))
                if v["isFinal"]:
                    final_pass += p
                    final_tot += n
                    final_pcts.extend(pcts)
                    final_to += tos
                else:
                    evo_pass += p
                    evo_tot += n
                    evo_pcts.extend(pcts)
                    evo_to += tos
                    if p > 0:
                        task_solved_evo = True
                    if t["sourcePool"] == "v8-kept":
                        v8_evo_pass += p
                        v8_evo_tot += n
                    else:
                        v9_evo_pass += p
                        v9_evo_tot += n
            if task_solved_evo:
                evo_tasks_solved.append(int(t["number"]))
        return {
            "evoPass": evo_pass,
            "evoTotal": evo_tot,
            "v8EvoPass": v8_evo_pass,
            "v8EvoTotal": v8_evo_tot,
            "v9EvoPass": v9_evo_pass,
            "v9EvoTotal": v9_evo_tot,
            "finalPass": final_pass,
            "finalTotal": final_tot,
            "evoMeanSubcheckPct": round(statistics.mean(evo_pcts), 1) if evo_pcts else None,
            "finalMeanSubcheckPct": round(statistics.mean(final_pcts), 1) if final_pcts else None,
            "evoTimeoutPct": round(100.0 * evo_to / evo_tot, 1) if evo_tot else None,
            "finalTimeoutPct": round(100.0 * final_to / final_tot, 1) if final_tot else None,
            "evoSolvedTaskNumbers": evo_tasks_solved,
        }

    model_stats = {
        "deepseek": compute_model_stats("deepseek"),
        "deepseek1214": compute_model_stats("deepseek1214"),
        "qwen4": compute_model_stats("qwen4"),
    }

    sse_raw = report_data.get("sse_stats") or {}
    catalog = {
        "name": "NetBench Finalized 40 · Task Evolution Explorer",
        "generatedUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "summary": {
            "totalTasks": len(catalog_tasks),
            "v9Tasks": v9_count,
            "v8KeptTasks": v8_count,
            "totalVersions": total_versions,
            "evoVersions": total_versions - len(catalog_tasks),
            "evolvedTasks": evolved_count,
            "oneShotTasks": one_shot_count,
            "oneRoundTasks": one_round_count,
            "twoRoundTasks": two_round_count,
            "gpuTasks": gpu_count,
            "cpuTasks": cpu_count,
            "deepseekEvoSolvedTasks": ds_evo_solved_count,
            "deepseek1214EvoSolvedTasks": ds1214_evo_solved_count,
            "totalTrajectories": total_trajectories,
            "modelStats": model_stats,
            "cohortStats": report_data.get("cohort_stats") or {},
            "sseStats": {
                "totalRequests": sse_raw.get("total_requests", 0),
                "firstTokenPct": sse_raw.get("first_token_pct", 0.0),
                "firstContentPct": sse_raw.get("first_content_pct", 0.0),
                "medianTtftSec": sse_raw.get("median_ttft_s") or {},
                "meanThinkingSharePct": sse_raw.get("mean_thinking_share_pct") or {},
            },
        },
        "categories": [
            {"id": cid, "label": label, "shortLabel": SHORT_LABELS.get(cid, cid)}
            for cid, label in nv9.SUBDOMAIN_ORDER
        ],
        "tasks": catalog_tasks,
    }

    catalog_text = json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + "\n"
    nv9.assert_clean_export(catalog_text, "netbench-evolution.json")
    out_catalog.parent.mkdir(parents=True, exist_ok=True)
    out_catalog.write_text(catalog_text, encoding="utf-8")

    print(
        f"Exported NetBench Evolution Explorer: {len(catalog_tasks)} finalized tasks "
        f"({v9_count} v9 + {v8_count} v8-kept), {total_versions} versions ({total_versions - len(catalog_tasks)} evo), "
        f"{total_trajectories} linked trajectories (missing_sessions={len(missing_sessions)}) -> {out_catalog}"
    )
    if missing_sessions:
        print("  WARNING missing sessions (first 10):", missing_sessions[:10])


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out-catalog", type=pathlib.Path, default=HERE / "netbench-site" / "netbench-evolution.json")
    ap.add_argument("--out-details-dir", type=pathlib.Path, default=HERE / "netbench-site" / "netbench-evolution")
    args = ap.parse_args()
    export_evolution(out_catalog=args.out_catalog, out_details_dir=args.out_details_dir)


if __name__ == "__main__":
    main()
