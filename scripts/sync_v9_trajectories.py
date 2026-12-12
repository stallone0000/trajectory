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
PROJECT = "netbench-v9"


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
    """Find any completed Bailian Harbor trials under dgx-eval-v9-20261212/harbor-jobs."""
    out = []
    hroot = EVAL_ROOT / "harbor-jobs"
    if not hroot.is_dir():
        return out
    for model_dir in sorted(p for p in hroot.iterdir() if p.is_dir()):
        for task_dir in sorted(p for p in model_dir.iterdir() if p.is_dir()):
            if task_dir.name not in finalized_ids:
                continue
            for sub in sorted(p for p in task_dir.iterdir() if p.is_dir()):
                rj = sub / "result.json"
                tj = sub / "agent" / "trajectory.json"
                if rj.is_file() and tj.is_file():
                    try:
                        d = json.loads(rj.read_text(encoding="utf-8"))
                        # Only include finished trials (finished_at set and verifier ran or agent finished)
                        if d.get("finished_at") and (d.get("verifier_result") or d.get("exception_info")):
                            out.append((model_dir.name, sub))
                    except Exception:
                        continue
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

    # Merge project_meta.json cleanly into mswea-projects.json
    meta = json.loads((out_dir / "project_meta.json").read_text(encoding="utf-8"))
    mswea_path = REPO / "mswea-projects.json"
    mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {"projects": [], "sessions": {}, "tasks": {}}

    projs = list(mswea.get("projects") or [])
    if PROJECT not in projs:
        projs.append(PROJECT)
    mswea["projects"] = projs

    sessions = dict(mswea.get("sessions") or {})
    # Remove any superseded sessions previously belonging to PROJECT before inserting fresh set
    sessions = {sid: info for sid, info in sessions.items() if info.get("project") != PROJECT}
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
    mswea["sessions"] = sessions

    tasks_map = dict(mswea.get("tasks") or {})
    tasks_map.update(tasks_brief)
    mswea["tasks"] = tasks_map

    mswea_path.write_text(json.dumps(mswea, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"Merged {len(meta.get('sessions') or {})} {PROJECT} sessions into {mswea_path} (total sessions={len(sessions)})")


if __name__ == "__main__":
    main()
