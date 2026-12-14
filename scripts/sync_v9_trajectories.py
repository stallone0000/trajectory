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
EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-20261212")
AGY40_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v9-agy40-20261214")
PROJECT = "netbench-v9"
AGY40_PROJECT = "netbench-v9-agy40"
BREAKTHROUGH_PROJECT = "netbench-v9-breakthroughs"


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

    # Merge project_meta.json + agy40 + breakthrough sessions cleanly into mswea-projects.json
    meta = json.loads((out_dir / "project_meta.json").read_text(encoding="utf-8"))
    mswea_path = REPO / "mswea-projects.json"
    mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {"projects": [], "sessions": {}, "tasks": {}}

    projs = list(mswea.get("projects") or [])
    if PROJECT not in projs:
        projs.append(PROJECT)
    if agy40_sessions and AGY40_PROJECT not in projs:
        projs.append(AGY40_PROJECT)
    if bt_sessions and BREAKTHROUGH_PROJECT not in projs:
        projs.append(BREAKTHROUGH_PROJECT)
    mswea["projects"] = projs

    sessions = dict(mswea.get("sessions") or {})
    # Remove any superseded sessions previously belonging to managed v9 projects before inserting fresh sets
    sessions = {
        sid: info
        for sid, info in sessions.items()
        if info.get("project") not in (PROJECT, AGY40_PROJECT, BREAKTHROUGH_PROJECT)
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
    for sid, info in agy40_sessions.items():
        sessions[sid] = info
    for sid, info in bt_sessions.items():
        sessions[sid] = info
    mswea["sessions"] = sessions

    tasks_map = dict(mswea.get("tasks") or {})
    tasks_map.update(bt_briefs)
    tasks_map.update(tasks_brief)
    mswea["tasks"] = tasks_map

    mswea_path.write_text(json.dumps(mswea, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(
        f"Merged {len(meta.get('sessions') or {})} {PROJECT} + {len(agy40_sessions)} {AGY40_PROJECT} "
        f"+ {len(bt_sessions)} {BREAKTHROUGH_PROJECT} sessions into {mswea_path} (total sessions={len(sessions)})"
    )


if __name__ == "__main__":
    main()
