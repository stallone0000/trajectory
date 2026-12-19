#!/usr/bin/env python3
"""Export all finalized v9 sol62m + completed Bailian Harbor trials into pi JSONL,
ingest into local pika 0.19.0 (with Context Drawer .requests.json), and merge into mswea-projects.json.
"""
from __future__ import annotations

import json
import pathlib
import subprocess
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent
V9_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-synth-20261212-v9")
V8_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-synth-20261211")
BENCH_ROOT = pathlib.Path("/data/shared/benchmarks/network-agent-benchmark-20261107")
EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-20261212")
AGY40_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-agy40-20261214")
EVO_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-qwen-evo-20261214")
DS1214_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-ds1214-20261217")
V10_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v10-realnet-20261219")
PROJECT = "netbench-v9"
AGY40_PROJECT = "netbench-v9-agy40"
FINAL40_EVO_PROJECT = "netbench-v9-final40-evo"
DS1214_PROJECT = "netbench-v9-ds1214"
V10_PROJECT = "netbench-v10-realnet"
V10_EVO_PROJECT = "netbench-v10-evo"
BREAKTHROUGH_PROJECT = "netbench-v9-breakthroughs"
V8_KEPT_PREFIXES = ("635-", "790-", "796-", "798-", "802-", "807-", "811-", "812-")


def find_sol62m_breakthroughs() -> list[dict]:
    """Collect all valid gpt-6.2-sol medium breakthrough (reward == 1.0) trials from STATE.json."""
    state_path = V9_ROOT / "STATE.json"
    if not state_path.is_file():
        return []
    st = json.loads(state_path.read_text(encoding="utf-8"))
    by_key: dict[tuple[str, int], dict] = {}
    for tid, t in sorted((st.get("tasks") or {}).items()):
        tstate = str(t.get("state") or "")
        if tstate == "FINALIZED":
            status_tag = "hardened->FINALIZED"
        elif tstate == "BLOCKED":
            status_tag = "R2-BLOCKED/easy-pool"
        else:
            status_tag = f"in-progress/{tstate}"
        for lr in t.get("luna_results") or []:
            if not (lr.get("valid_execution") and lr.get("reward") == 1.0):
                continue
            td = pathlib.Path(str(lr.get("trial_dir") or ""))
            if not (
                td.is_dir()
                and (td / "result.json").is_file()
                and ((td / "agent" / "trajectory.json").is_file() or (td / "agent" / "codex.txt").is_file())
            ):
                continue
            rnd = int(lr.get("round", 0))
            by_key[(tid, rnd)] = {
                "task_id": tid,
                "subdomain": str(t.get("subdomain") or ""),
                "round": rnd,
                "state": tstate,
                "status_tag": status_tag,
                "parent_a": str(t.get("parent_a") or ""),
                "parent_b": str(t.get("parent_b") or ""),
                "trial_dir": td,
            }
    return [by_key[k] for k in sorted(by_key, key=lambda x: (int(x[0].split("-", 1)[0]), x[1]))]


def export_breakthrough_project(
    breakthroughs: list[dict],
    tasks_brief: dict[str, str],
) -> tuple[dict[str, dict], dict[str, str]]:
    """Export all sol62m breakthrough (reward=1.0) trials into pi JSONL + Context Drawer sidecars and ingest."""
    if not breakthroughs:
        return {}, {}

    sys.path.insert(0, str(REPO / "scripts"))
    import harbor_to_pi as h2p  # type: ignore

    out_dir = EVAL_ROOT / "pi-export" / BREAKTHROUGH_PROJECT
    sdir = out_dir / "sessions"
    sdir.mkdir(parents=True, exist_ok=True)
    for f in sdir.iterdir():
        if f.is_file():
            f.unlink()

    # Enrich task briefs for blocked/in-progress tasks from SEMANTIC-PAIRS-20261212.json
    extra_briefs: dict[str, str] = {}
    pairs_path = V9_ROOT / "SEMANTIC-PAIRS-20261212.json"
    pair_theme: dict[tuple[str, str], str] = {}
    if pairs_path.is_file():
        pdata = json.loads(pairs_path.read_text(encoding="utf-8"))
        pair_list = pdata if isinstance(pdata, list) else (pdata.get("pairs") or [])
        for p in pair_list:
            if isinstance(p, dict):
                pa, pb = str(p.get("parent_a") or ""), str(p.get("parent_b") or "")
                th = str(p.get("coupling_theme") or p.get("theme") or "")
                if pa and pb and th:
                    pair_theme[(pa, pb)] = th

    sessions_meta: dict[str, dict] = {}
    for item in breakthroughs:
        tid = item["task_id"]
        rnd = item["round"]
        status_tag = item["status_tag"]
        td: pathlib.Path = item["trial_dir"]

        if tid not in tasks_brief and tid not in extra_briefs:
            th = pair_theme.get((item["parent_a"], item["parent_b"])) or f"{item['subdomain']} ({item['parent_a']} x {item['parent_b']})"
            extra_briefs[tid] = th

        label = f"r{rnd}-pass"
        sess_name = f"{BREAKTHROUGH_PROJECT}/{tid}/gpt-6.2-sol (r{rnd} breakthrough · {status_tag})"
        lines, meta, metrics, _n_red = h2p.convert_trial(
            td,
            benchmark=BREAKTHROUGH_PROJECT,
            name=sess_name,
            label=label,
            include_verifier_summary=True,
        )
        stem = f"{h2p.safe_slug(tid)}-gpt-6.2-sol-r{rnd}"
        dest = sdir / f"{stem}.jsonl"
        dest.write_text(h2p.format_jsonl(lines), encoding="utf-8")
        sid = lines[0]["id"]

        sse_timings = h2p.discover_sse_timing_records(td, meta)
        sidecar = h2p.build_requests_sidecar(lines, meta, timing_records=sse_timings)
        if sidecar["requests"]:
            (sdir / f"{stem}.requests.json").write_text(
                json.dumps(sidecar, ensure_ascii=False, separators=(",", ":")) + "\n",
                encoding="utf-8",
            )

        base_detail = meta.detail or ""
        detail = f"r{rnd} breakthrough ({status_tag})" + (f" · {base_detail}" if base_detail else "")
        sessions_meta[sid] = {
            "project": BREAKTHROUGH_PROJECT,
            "task": meta.task,
            "model": meta.model,
            "harness": meta.harness or "harbor-codex",
            "verdict": meta.verdict,
            "detail": detail,
            "steps": metrics["steps"],
            "failedRequests": metrics["failedRequests"],
            "toolCalls": metrics["toolCalls"],
            "tokens": metrics["tokens"],
            "cost": metrics["cost"],
            "durationMs": metrics["durationMs"],
        }

    jsonl_files = sorted(sdir.glob("*.jsonl"))
    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", BREAKTHROUGH_PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)
    print(f"Exported & ingested {len(sessions_meta)} sol62m breakthrough sessions into {BREAKTHROUGH_PROJECT}")
    return sessions_meta, extra_briefs


def export_agy40_project(tasks_brief: dict[str, str]) -> dict[str, dict]:
    """Export all valid 40-task agy DeepSeek/Qwen avg@2 trials (Full-Pika SSE timing) into netbench-v9-agy40."""
    ledger_path = AGY40_EVAL_ROOT / "EVAL-LEDGER.jsonl"
    if not ledger_path.is_file():
        return {}

    by_key: dict[tuple[str, str, int], dict] = {}
    for line in ledger_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        r = json.loads(line)
        if not r.get("valid_execution"):
            continue
        td = pathlib.Path(str(r.get("trial_dir") or ""))
        if not (td.is_dir() and (td / "result.json").is_file() and (td / "agent" / "trajectory.json").is_file()):
            continue
        by_key[(str(r["model"]), str(r["task_id"]), int(r.get("sample", 1)))] = r

    if not by_key:
        return {}

    sys.path.insert(0, str(REPO / "scripts"))
    import harbor_to_pi as h2p  # type: ignore

    out_dir = AGY40_EVAL_ROOT / "pi-export" / AGY40_PROJECT
    sdir = out_dir / "sessions"
    sdir.mkdir(parents=True, exist_ok=True)
    for f in sdir.iterdir():
        if f.is_file():
            f.unlink()

    sessions_meta: dict[str, dict] = {}
    for (model_slug, tid, sample), r in sorted(by_key.items(), key=lambda x: (int(x[0][1].split("-", 1)[0]), x[0][0], x[0][2])):
        td = pathlib.Path(r["trial_dir"])
        label = f"s{sample}"
        sess_name = f"{AGY40_PROJECT}/{tid}/{model_slug} ({label})"
        lines, meta, metrics, _n_red = h2p.convert_trial(
            td,
            benchmark=AGY40_PROJECT,
            name=sess_name,
            label=label,
            include_verifier_summary=True,
        )
        stem = f"{h2p.safe_slug(tid)}-{h2p.safe_slug(model_slug)}-s{sample}"
        dest = sdir / f"{stem}.jsonl"
        dest.write_text(h2p.format_jsonl(lines), encoding="utf-8")
        sid = lines[0]["id"]

        sse_timings = h2p.discover_sse_timing_records(td, meta)
        sidecar = h2p.build_requests_sidecar(lines, meta, timing_records=sse_timings)
        if sidecar["requests"]:
            (sdir / f"{stem}.requests.json").write_text(
                json.dumps(sidecar, ensure_ascii=False, separators=(",", ":")) + "\n",
                encoding="utf-8",
            )

        verdict = meta.verdict
        detail = meta.detail or ""
        if verdict == "unscored" and str(r.get("status", "")).upper() == "FAIL":
            verdict = "fail"
            if not detail or detail == "VerifierTimeoutError":
                detail = "VerifierTimeoutError (candidate hang / complexity timeout)"
        elif str(r.get("exception_type") or "") == "AgentTimeoutError" and "timeout" not in detail.lower():
            detail = f"{detail} · AgentTimeoutError (7200s)" if detail else "AgentTimeoutError (7200s)"

        sessions_meta[sid] = {
            "project": AGY40_PROJECT,
            "task": meta.task,
            "model": meta.model,
            "harness": meta.harness or "harbor-terminus-2",
            "verdict": verdict,
            "detail": detail,
            "steps": metrics["steps"],
            "failedRequests": metrics["failedRequests"],
            "toolCalls": metrics["toolCalls"],
            "tokens": metrics["tokens"],
            "cost": metrics["cost"],
            "durationMs": metrics["durationMs"],
        }

    jsonl_files = sorted(sdir.glob("*.jsonl"))
    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", AGY40_PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)
    print(f"Exported & ingested {len(sessions_meta)} agy40 sessions into {AGY40_PROJECT}")
    return sessions_meta


def export_final40_evo_project(tasks_brief: dict[str, str]) -> tuple[dict[str, dict], dict[str, str]]:
    """Ingest all 136 audited Full-Pika DS/Qwen4 avg@2 sessions + 15 v8-kept sol62m gate sessions
    into netbench-v9-final40-evo, keeping sessions_meta.json synchronized for Evolution Explorer."""
    out_dir = EVO_EVAL_ROOT / "pi-export" / FINAL40_EVO_PROJECT
    sdir = out_dir / "sessions"
    meta_cache_path = out_dir / "sessions_meta.json"
    ledger_path = EVO_EVAL_ROOT / "EVAL-LEDGER.jsonl"
    if not (sdir.is_dir() and meta_cache_path.is_file()):
        return {}, {}

    # Load ledger for subcheck detail enrichment (e.g., 635__round-0 re-verified 112/112)
    ledger_by_key: dict[tuple[str, str, int], dict] = {}
    if ledger_path.is_file():
        for ln in ledger_path.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            r = json.loads(ln)
            if r.get("valid_execution"):
                ledger_by_key[(str(r["model"]), str(r["task_id"]), int(r.get("sample", 1)))] = r

    raw_meta = json.loads(meta_cache_path.read_text(encoding="utf-8"))
    # Keep only the 136 DS/Qwen4 entries from raw_meta; we refresh the 15 v8 sol62m entries deterministically below
    sessions_meta: dict[str, dict] = {}
    extra_briefs: dict[str, str] = {}
    for sid, info in raw_meta.items():
        if str(info.get("cohort") or "").startswith("v8-kept8-sol62m"):
            continue
        tid = str(info.get("task") or "")
        model = str(info.get("model") or "")
        samp = int(info.get("sample") or 1)
        lr = ledger_by_key.get((model, tid, samp))
        detail = str(info.get("detail") or "")
        if lr:
            vc = lr.get("verifier_checks")
            if isinstance(vc, dict) and vc.get("total") and "hidden tests" not in detail:
                chk = f"hidden tests {vc.get('passed', 0)}/{vc['total']}"
                detail = f"{chk} · {detail}" if detail else chk
        entry = {**info, "project": FINAL40_EVO_PROJECT, "detail": detail}
        sessions_meta[sid] = entry
        base_tid = str(info.get("base_task_id") or tid.split("__round-")[0])
        if tid not in tasks_brief and base_tid in tasks_brief:
            rnd_tag = f" ({info.get('round')})" if info.get("round") else ""
            extra_briefs[tid] = f"{tasks_brief[base_tid]}{rnd_tag}"

    # Convert the 15 v8-kept sol62m trials (8 final 0/1 + 7 evo 1/1) via harbor_to_pi.py
    sys.path.insert(0, str(REPO / "scripts"))
    import harbor_to_pi as h2p  # type: ignore

    sol_dir = out_dir / "sol62m-v8"
    sol_dir.mkdir(parents=True, exist_ok=True)
    for f in sol_dir.iterdir():
        if f.is_file():
            f.unlink()

    v8_state_path = V8_ROOT / "STATE.json"
    auth_root = BENCH_ROOT / "authoring"
    if v8_state_path.is_file():
        v8_tasks = json.loads(v8_state_path.read_text(encoding="utf-8")).get("tasks") or {}
        for tid in sorted(v8_tasks, key=lambda x: int(x.split("-", 1)[0])):
            if not tid.startswith(V8_KEPT_PREFIXES) or v8_tasks[tid].get("state") != "FINALIZED":
                continue
            final_r = int(v8_tasks[tid].get("round", 0) or 0)
            for r in range(final_r + 1):
                sp = auth_root / tid / f"HARBOR-SOL62M-R{r}.json"
                if not sp.is_file():
                    continue
                sd = json.loads(sp.read_text(encoding="utf-8"))
                atts = [a for a in (sd.get("attempts") or []) if a.get("valid_execution")]
                if not atts:
                    continue
                td = pathlib.Path(str(atts[-1].get("trial_dir") or ""))
                if not (td.is_dir() and (td / "result.json").is_file()):
                    continue
                is_final = r == final_r
                v_tid = tid if is_final else f"{tid}__round-{r}"
                label = f"r{r}-final" if is_final else f"r{r}-breakthrough"
                sess_name = f"{FINAL40_EVO_PROJECT}/{v_tid}/gpt-6.2-sol ({label})"
                lines, meta, metrics, n_red = h2p.convert_trial(
                    td,
                    benchmark=FINAL40_EVO_PROJECT,
                    name=sess_name,
                    label=label,
                    include_verifier_summary=True,
                )
                stem = f"{h2p.safe_slug(v_tid)}-gpt-6.2-sol-r{r}"
                dest = sol_dir / f"{stem}.jsonl"
                dest.write_text(h2p.format_jsonl(lines), encoding="utf-8")
                sid = lines[0]["id"]

                sse_timings = h2p.discover_sse_timing_records(td, meta)
                sidecar = h2p.build_requests_sidecar(lines, meta, timing_records=sse_timings)
                if sidecar["requests"]:
                    (sol_dir / f"{stem}.requests.json").write_text(
                        json.dumps(sidecar, ensure_ascii=False, separators=(",", ":")) + "\n",
                        encoding="utf-8",
                    )

                base_detail = meta.detail or ""
                detail = (
                    base_detail
                    if is_final
                    else (f"r{r} breakthrough · {base_detail}" if base_detail else f"r{r} breakthrough (hardened->FINALIZED)")
                )
                sessions_meta[sid] = {
                    "_stem": stem,
                    "cohort": "v8-kept8-sol62m-final" if is_final else "v8-kept8-sol62m-evo",
                    "base_task_id": tid,
                    "round": f"round-{r}",
                    "sample": 1,
                    "project": FINAL40_EVO_PROJECT,
                    "task": v_tid,
                    "model": meta.model,
                    "harness": meta.harness or "harbor-codex",
                    "verdict": meta.verdict,
                    "detail": detail,
                    "steps": metrics["steps"],
                    "failedRequests": metrics["failedRequests"],
                    "toolCalls": metrics["toolCalls"],
                    "tokens": metrics["tokens"],
                    "cost": metrics["cost"],
                    "durationMs": metrics["durationMs"],
                    "redactions": n_red,
                }
                if v_tid not in tasks_brief and tid in tasks_brief:
                    extra_briefs[v_tid] = f"{tasks_brief[tid]} (round-{r})"

    meta_cache_path.write_text(json.dumps(sessions_meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    jsonl_files = sorted(sdir.glob("*.jsonl")) + sorted(sol_dir.glob("*.jsonl"))
    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", FINAL40_EVO_PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)

    # Return mswea-format session entries
    mswea_entries = {
        sid: {
            "project": FINAL40_EVO_PROJECT,
            "task": info["task"],
            "model": info["model"],
            "harness": info.get("harness") or "harbor-terminus-2",
            "verdict": info["verdict"],
            "detail": info.get("detail") or "",
            "steps": info.get("steps"),
            "failedRequests": info.get("failedRequests", 0),
            "toolCalls": info.get("toolCalls"),
            "tokens": info.get("tokens"),
            "cost": info.get("cost"),
            "durationMs": info.get("durationMs"),
        }
        for sid, info in sessions_meta.items()
    }
    print(f"Exported & ingested {len(mswea_entries)} sessions ({len(list(sdir.glob('*.jsonl')))} Full-Pika DS/Qwen4 + {len(list(sol_dir.glob('*.jsonl')))} v8 sol62m) into {FINAL40_EVO_PROJECT}")
    return mswea_entries, extra_briefs


def export_ds1214_project(tasks_brief: dict[str, str]) -> tuple[dict[str, dict], dict[str, str]]:
    """Ingest all audited Full-Pika deepseek-v4.1-flash-1214 avg@2 sessions (66 versions x 2 = 132)
    into netbench-v9-ds1214, keeping sessions_meta.json synchronized for Evolution Explorer."""
    out_dir = DS1214_EVAL_ROOT / "pi-export" / DS1214_PROJECT
    sdir = out_dir / "sessions"
    meta_cache_path = out_dir / "sessions_meta.json"
    ledger_path = DS1214_EVAL_ROOT / "EVAL-LEDGER.jsonl"
    if not (sdir.is_dir() and meta_cache_path.is_file()):
        return {}, {}

    ledger_by_key: dict[tuple[str, str, int], dict] = {}
    if ledger_path.is_file():
        for ln in ledger_path.read_text(encoding="utf-8").splitlines():
            if not ln.strip():
                continue
            r = json.loads(ln)
            if r.get("valid_execution"):
                ledger_by_key[(str(r["model"]), str(r["task_id"]), int(r.get("sample", 1)))] = r

    raw_meta = json.loads(meta_cache_path.read_text(encoding="utf-8"))
    sessions_meta: dict[str, dict] = {}
    extra_briefs: dict[str, str] = {}
    for sid, info in raw_meta.items():
        tid = str(info.get("task") or "")
        model = str(info.get("model") or "")
        samp = int(info.get("sample") or 1)
        lr = ledger_by_key.get((model, tid, samp))
        detail = str(info.get("detail") or "")
        if lr:
            vc = lr.get("verifier_checks")
            if isinstance(vc, dict) and vc.get("total") and "hidden tests" not in detail:
                chk = f"hidden tests {vc.get('passed', 0)}/{vc['total']}"
                detail = f"{chk} · {detail}" if detail else chk
        entry = {**info, "project": DS1214_PROJECT, "detail": detail}
        sessions_meta[sid] = entry
        base_tid = str(info.get("base_task_id") or tid.split("__round-")[0])
        if tid not in tasks_brief and base_tid in tasks_brief:
            rnd_tag = f" ({info.get('round')})" if info.get("round") else ""
            extra_briefs[tid] = f"{tasks_brief[base_tid]}{rnd_tag}"

    jsonl_files = sorted(sdir.glob("*.jsonl"))
    if not jsonl_files:
        return {}, {}

    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", DS1214_PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)

    mswea_entries = {
        sid: {
            "project": DS1214_PROJECT,
            "task": info["task"],
            "model": info["model"],
            "harness": info.get("harness") or "harbor-terminus-2",
            "verdict": info["verdict"],
            "detail": info.get("detail") or "",
            "steps": info.get("steps"),
            "failedRequests": info.get("failedRequests", 0),
            "toolCalls": info.get("toolCalls"),
            "tokens": info.get("tokens"),
            "cost": info.get("cost"),
            "durationMs": info.get("durationMs"),
        }
        for sid, info in sessions_meta.items()
    }
    print(f"Exported & ingested {len(mswea_entries)} Full-Pika DS-1214 sessions into {DS1214_PROJECT}")
    return mswea_entries, extra_briefs


def export_v10_realnet_project() -> tuple[dict[str, dict], dict[str, str]]:
    """Ingest all pre-exported NetBench v10 Real-Systems sessions (sol62m + ds1214 avg@2 + qwen4-35b-a3b avg@2)
    into netbench-v10-realnet."""
    exporter = V10_EVAL_ROOT / "export_pika_v10.py"
    if exporter.is_file():
        subprocess.run([sys.executable, str(exporter)], check=True)
    out_dir = V10_EVAL_ROOT / "pi-export" / V10_PROJECT
    sdir = out_dir / "sessions"
    meta_cache_path = out_dir / "sessions_meta.json"
    if not (sdir.is_dir() and meta_cache_path.is_file()):
        return {}, {}

    raw_meta = json.loads(meta_cache_path.read_text(encoding="utf-8"))
    jsonl_files = sorted(sdir.glob("*.jsonl"))
    if not jsonl_files:
        return {}, {}

    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", V10_PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)

    mswea_entries = {
        sid: {
            "project": V10_PROJECT,
            "task": info["task"],
            "model": info["model"],
            "harness": info.get("harness") or "harbor-terminus-2",
            "verdict": info["verdict"],
            "detail": info.get("detail") or "",
            "sample": info.get("sample", 1),
            "steps": info.get("steps"),
            "failedRequests": info.get("failedRequests", 0),
            "toolCalls": info.get("toolCalls"),
            "tokens": info.get("tokens"),
            "cost": info.get("cost"),
            "durationMs": info.get("durationMs"),
        }
        for sid, info in raw_meta.items()
    }
    v10_briefs: dict[str, str] = {}
    v10_cat_p = REPO / "netbench-site" / "netbench-v10-tasks.json"
    if v10_cat_p.is_file():
        v10_cat = json.loads(v10_cat_p.read_text(encoding="utf-8"))
        for t in v10_cat.get("tasks", []):
            v10_briefs[t["id"]] = f"[{t.get('stack', '')}] {t.get('title', '')} ({t.get('conference', '')})"
    print(f"Exported & ingested {len(mswea_entries)} NetBench v10 Real-Systems sessions into {V10_PROJECT}")
    return mswea_entries, v10_briefs


def export_v10_evo_project() -> tuple[dict[str, dict], dict[str, str]]:
    """Ingest all pre-exported NetBench v10 evolutionary round sol62m sessions into netbench-v10-evo."""
    out_dir = V10_EVAL_ROOT / "pi-export" / V10_EVO_PROJECT
    sdir = out_dir / "sessions"
    meta_cache_path = out_dir / "sessions_meta.json"
    if not (sdir.is_dir() and meta_cache_path.is_file()):
        return {}, {}

    raw_meta = json.loads(meta_cache_path.read_text(encoding="utf-8"))
    jsonl_files = sorted(sdir.glob("*.jsonl"))
    if not jsonl_files:
        return {}, {}

    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", V10_EVO_PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)

    mswea_entries = {
        sid: {
            "project": V10_EVO_PROJECT,
            "task": info["task"],
            "model": info["model"],
            "harness": info.get("harness") or "harbor-codex",
            "verdict": info["verdict"],
            "detail": info.get("detail") or "",
            "sample": info.get("sample", 1),
            "steps": info.get("steps"),
            "failedRequests": info.get("failedRequests", 0),
            "toolCalls": info.get("toolCalls"),
            "tokens": info.get("tokens"),
            "cost": info.get("cost"),
            "durationMs": info.get("durationMs"),
        }
        for sid, info in raw_meta.items()
    }
    evo_briefs: dict[str, str] = {}
    v10_cat_p = REPO / "netbench-site" / "netbench-v10-tasks.json"
    title_by_tid: dict[str, str] = {}
    if v10_cat_p.is_file():
        for t in json.loads(v10_cat_p.read_text(encoding="utf-8")).get("tasks", []):
            title_by_tid[t["id"]] = f"[{t.get('stack', '')}] {t.get('title', '')}"
    for info in raw_meta.values():
        vtid = str(info.get("task") or "")
        btid = str(info.get("base_task_id") or vtid.split("__round-")[0])
        rnd = str(info.get("round") or "")
        if vtid and btid in title_by_tid:
            evo_briefs[vtid] = f"{title_by_tid[btid]} ({rnd} evo)"
    print(f"Exported & ingested {len(mswea_entries)} NetBench v10 Evo sessions into {V10_EVO_PROJECT}")
    return mswea_entries, evo_briefs


def find_sol62m_trial(tid: str, rnd: int) -> pathlib.Path | None:
    hdir = V9_ROOT / "harbor-jobs"
    stem = tid[:28]
    cands = sorted(
        (p for p in hdir.glob(f"sol62m-{stem}*-r{rnd}-*") if p.is_dir()),
        key=lambda p: p.stat().st_mtime,
    )
    for jdir in reversed(cands):
        # Verify valid trial directory inside
        for sub in sorted(jdir.iterdir()):
            if sub.is_dir() and (sub / "result.json").is_file() and (
                (sub / "agent" / "trajectory.json").is_file() or (sub / "agent" / "codex.txt").is_file()
            ):
                return sub
    return None


def find_bailian_trials(finalized_ids: set[str]) -> list[tuple[str, pathlib.Path]]:
    """Find the latest completed Bailian Harbor trial per (model, task, sample) under dgx-eval-v9-20261212/harbor-jobs.

    Supports both legacy flat layout `<model>/<task>/<trial_dir>` (sample=s1) and
    avg@3 multi-sample layout `<model>/<task>/s<k>/<trial_dir>`.
    """
    out = []
    hroot = EVAL_ROOT / "harbor-jobs"
    if not hroot.is_dir():
        return out

    def inspect_trial(sub: pathlib.Path) -> tuple[str, float, pathlib.Path] | None:
        rj = sub / "result.json"
        tj = sub / "agent" / "trajectory.json"
        if not (rj.is_file() and tj.is_file()):
            return None
        try:
            d = json.loads(rj.read_text(encoding="utf-8"))
            fin_at = str(d.get("finished_at") or "")
            if not fin_at:
                return None
            # Only publish valid completed evaluations (exclude INFRA_ERROR like InternalServerError/ConnectionError)
            exc = d.get("exception_info") if isinstance(d.get("exception_info"), dict) else None
            exc_type = str(exc.get("exception_type") or "") if exc else ""
            if exc_type and exc_type != "AgentTimeoutError":
                return None
            vr = d.get("verifier_result") if isinstance(d.get("verifier_result"), dict) else {}
            rewards = vr.get("rewards") if isinstance(vr.get("rewards"), dict) else {}
            if rewards.get("reward") is None:
                return None
            return (fin_at, rj.stat().st_mtime, sub)
        except Exception:
            return None
        return None

    for model_dir in sorted(p for p in hroot.iterdir() if p.is_dir()):
        for task_dir in sorted(p for p in model_dir.iterdir() if p.is_dir()):
            if task_dir.name not in finalized_ids:
                continue
            best_by_sample: dict[str, tuple[str, float, pathlib.Path]] = {}
            for sub in sorted(p for p in task_dir.iterdir() if p.is_dir()):
                # Check if sub is an avg@3 sample container dir (`s1`, `s2`, `s3`)
                if sub.name.startswith("s") and sub.name[1:].isdigit():
                    sample_key = sub.name
                    for trial_sub in sorted(p for p in sub.iterdir() if p.is_dir()):
                        cand = inspect_trial(trial_sub)
                        if cand and (sample_key not in best_by_sample or cand[:2] > best_by_sample[sample_key][:2]):
                            best_by_sample[sample_key] = cand
                else:
                    cand = inspect_trial(sub)
                    if cand and ("s1" not in best_by_sample or cand[:2] > best_by_sample["s1"][:2]):
                        best_by_sample["s1"] = cand
            for sk in sorted(best_by_sample, key=lambda s: int(s[1:]) if s[1:].isdigit() else 99):
                out.append((model_dir.name, best_by_sample[sk][2]))
    return out


def main() -> None:
    v10_only = "--v10-only" in sys.argv[1:]
    if v10_only:
        subprocess.run(["bash", str(REPO / "scripts" / "pika_serve.sh")], check=True)
        subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v10_export.py")], check=True)
        v10_sessions, v10_briefs = export_v10_realnet_project()
        v10_evo_sessions, v10_evo_briefs = export_v10_evo_project()
        mswea_path = REPO / "mswea-projects.json"
        mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {"projects": [], "sessions": {}, "tasks": {}}
        projs = list(mswea.get("projects") or [])
        if v10_sessions and V10_PROJECT not in projs:
            projs.append(V10_PROJECT)
        if v10_evo_sessions and V10_EVO_PROJECT not in projs:
            projs.append(V10_EVO_PROJECT)
        mswea["projects"] = projs
        sessions = {
            sid: info for sid, info in (mswea.get("sessions") or {}).items()
            if info.get("project") not in (V10_PROJECT, V10_EVO_PROJECT)
        }
        sessions.update(v10_sessions)
        sessions.update(v10_evo_sessions)
        mswea["sessions"] = sessions
        tasks_map = dict(mswea.get("tasks") or {})
        tasks_map.update(v10_briefs)
        tasks_map.update(v10_evo_briefs)
        mswea["tasks"] = tasks_map
        mswea_path.write_text(json.dumps(mswea, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print(f"Updated {len(v10_sessions)} {V10_PROJECT} + {len(v10_evo_sessions)} {V10_EVO_PROJECT} sessions in {mswea_path} (total sessions={len(sessions)})")
        subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v10_export.py")], check=True)
        subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v10_evolution_export.py")], check=True)
        return

    fin_path = V9_ROOT / "V9-FINALIZED.jsonl"
    by_tid = {}
    for line in fin_path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            r = json.loads(line)
            by_tid[r["task_id"]] = r
    rows = sorted(by_tid.values(), key=lambda r: int(r["task_id"].split("-", 1)[0]))

    # Refresh v9 public task catalog first so tasks brief map is up to date
    subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v9_export.py")], check=True)
    v9_cat = json.loads((REPO / "netbench-site" / "netbench-v9-tasks.json").read_text(encoding="utf-8"))
    tasks_brief = {
        t["id"]: (t.get("couplingTheme") or t.get("title") or "")
        for t in v9_cat.get("tasks", [])
    }

    out_dir = EVAL_ROOT / "pi-export" / PROJECT
    out_dir.mkdir(parents=True, exist_ok=True)
    tasks_json = out_dir / "tasks-brief.json"
    tasks_json.write_text(json.dumps(tasks_brief, ensure_ascii=False, indent=1), encoding="utf-8")

    trial_dirs: list[pathlib.Path] = []
    missing: list[str] = []
    for r in rows:
        tid, rnd = r["task_id"], int(r.get("round", 0))
        td = find_sol62m_trial(tid, rnd)
        if td:
            trial_dirs.append(td)
        else:
            missing.append(f"{tid}@r{rnd}")

    bailian = find_bailian_trials(set(by_tid.keys()))
    for model_name, td in bailian:
        trial_dirs.append(td)

    print(f"Found {len(rows) - len(missing)}/{len(rows)} sol62m trials + {len(bailian)} completed Bailian trials (missing={missing})")
    if not trial_dirs:
        sys.exit("No Harbor trials found to export")

    # Clean old session exports in out_dir/sessions to avoid stale duplicates
    sdir = out_dir / "sessions"
    if sdir.exists():
        for f in sdir.iterdir():
            if f.is_file():
                f.unlink()

    cmd = [
        sys.executable,
        str(REPO / "scripts" / "harbor_to_pi.py"),
        "--benchmark", PROJECT,
        "--out-dir", str(out_dir),
        "--tasks", str(tasks_json),
        *[str(p) for p in trial_dirs],
    ]
    subprocess.run(cmd, check=True)

    # Start local pika 0.19.0 server & ingest all sessions + requests sidecars
    subprocess.run(["bash", str(REPO / "scripts" / "pika_serve.sh")], check=True)
    jsonl_files = sorted(sdir.glob("*.jsonl"))
    subprocess.run([
        sys.executable,
        str(REPO / "scripts" / "pika_ingest.py"),
        "--server", "http://127.0.0.1:7171",
        "--token-file", "/data/shared/benchmarks/pika-data-dgx/ingest.token",
        "--project", PROJECT,
        "--publish",
        *[str(f) for f in jsonl_files],
    ], check=True)

    # Also export & ingest all sol62m breakthrough (reward=1.0) trajectories into netbench-v9-breakthroughs
    breakthroughs = find_sol62m_breakthroughs()
    bt_sessions, bt_briefs = export_breakthrough_project(breakthroughs, tasks_brief)

    # Also export & ingest 40-task agy expansion Full-Pika trajectories into netbench-v9-agy40
    agy40_sessions = export_agy40_project(tasks_brief)

    # Also export & ingest 136 Full-Pika DS/Qwen4 + 15 v8 sol62m finalized-40 & evo trajectories into netbench-v9-final40-evo
    evo_sessions, evo_briefs = export_final40_evo_project(tasks_brief)

    # Also export & ingest 132 Full-Pika deepseek-v4.1-flash-1214 avg@2 trajectories into netbench-v9-ds1214
    ds1214_sessions, ds1214_briefs = export_ds1214_project(tasks_brief)

    # Also export & ingest NetBench v10 Real-Systems + Evolution rounds
    subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v10_export.py")], check=True)
    v10_sessions, v10_briefs = export_v10_realnet_project()
    v10_evo_sessions, v10_evo_briefs = export_v10_evo_project()

    # Merge project_meta.json + agy40 + final40-evo + ds1214 + v10 + v10-evo + breakthrough sessions cleanly into mswea-projects.json
    meta = json.loads((out_dir / "project_meta.json").read_text(encoding="utf-8"))
    mswea_path = REPO / "mswea-projects.json"
    mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {"projects": [], "sessions": {}, "tasks": {}}

    projs = list(mswea.get("projects") or [])
    if PROJECT not in projs:
        projs.append(PROJECT)
    if v10_sessions and V10_PROJECT not in projs:
        projs.append(V10_PROJECT)
    if v10_evo_sessions and V10_EVO_PROJECT not in projs:
        projs.append(V10_EVO_PROJECT)
    if ds1214_sessions and DS1214_PROJECT not in projs:
        projs.append(DS1214_PROJECT)
    if evo_sessions and FINAL40_EVO_PROJECT not in projs:
        projs.append(FINAL40_EVO_PROJECT)
    if agy40_sessions and AGY40_PROJECT not in projs:
        projs.append(AGY40_PROJECT)
    if bt_sessions and BREAKTHROUGH_PROJECT not in projs:
        projs.append(BREAKTHROUGH_PROJECT)
    mswea["projects"] = projs

    sessions = dict(mswea.get("sessions") or {})
    # Remove any superseded sessions previously belonging to managed v9/v10 projects before inserting fresh sets
    sessions = {
        sid: info
        for sid, info in sessions.items()
        if info.get("project") not in (PROJECT, V10_PROJECT, V10_EVO_PROJECT, DS1214_PROJECT, FINAL40_EVO_PROJECT, AGY40_PROJECT, BREAKTHROUGH_PROJECT)
    }
    for sid, info in (meta.get("sessions") or {}).items():
        sessions[sid] = {
            "project": PROJECT,
            "task": info["task"],
            "model": info["model"],
            "harness": info.get("harness") or "harbor/codex",
            "verdict": info["verdict"],
            "detail": info.get("detail") or "",
            "steps": info.get("steps"),
            "failedRequests": info.get("failedRequests", 0),
            "toolCalls": info.get("toolCalls"),
            "tokens": info.get("tokens"),
            "cost": info.get("cost"),
            "durationMs": info.get("durationMs"),
        }
    for sid, info in v10_sessions.items():
        sessions[sid] = info
    for sid, info in v10_evo_sessions.items():
        sessions[sid] = info
    for sid, info in ds1214_sessions.items():
        sessions[sid] = info
    for sid, info in evo_sessions.items():
        sessions[sid] = info
    for sid, info in agy40_sessions.items():
        sessions[sid] = info
    for sid, info in bt_sessions.items():
        sessions[sid] = info
    mswea["sessions"] = sessions

    tasks_map = dict(mswea.get("tasks") or {})
    tasks_map.update(bt_briefs)
    tasks_map.update(evo_briefs)
    tasks_map.update(ds1214_briefs)
    tasks_map.update(tasks_brief)
    tasks_map.update(v10_briefs)
    tasks_map.update(v10_evo_briefs)
    mswea["tasks"] = tasks_map

    mswea_path.write_text(json.dumps(mswea, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(
        f"Merged {len(meta.get('sessions') or {})} {PROJECT} + {len(v10_sessions)} {V10_PROJECT} "
        f"+ {len(v10_evo_sessions)} {V10_EVO_PROJECT} "
        f"+ {len(ds1214_sessions)} {DS1214_PROJECT} "
        f"+ {len(evo_sessions)} {FINAL40_EVO_PROJECT} "
        f"+ {len(agy40_sessions)} {AGY40_PROJECT} + {len(bt_sessions)} {BREAKTHROUGH_PROJECT} "
        f"sessions into {mswea_path} (total sessions={len(sessions)})"
    )

    # Refresh benchmark-v10.json & netbench-v10-evolution.json with live merged session IDs
    subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v10_export.py")], check=True)
    subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_v10_evolution_export.py")], check=True)

    # Export NetBench Evolution Explorer catalog + 40 multi-version task JSONs with live session IDs
    subprocess.run([sys.executable, str(REPO / "scripts" / "netbench_evolution_export.py")], check=True)


if __name__ == "__main__":
    main()
