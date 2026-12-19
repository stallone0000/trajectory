#!/usr/bin/env python3
"""Export all finalized NetBench v10 Real-Systems tasks (55) + all pre-hardening evolutionary
versions (84 from easy-pool -> 139 versions total) for the interactive NetBench Evolution Explorer UI.

Outputs:
  - netbench-site/netbench-v10-evolution.json             (catalog + KPIs + 55 tasks x 139 versions)
  - netbench-site/netbench-v10-evolution/<task_id>.json   (per-task multi-version public docs, files & round diff manifests)

Security / Anti-Contamination:
  - Only public task material is exported: instruction.md, scrubbed task.toml, and public files under environment/.
  - Reference solutions (solution/) and hidden test suites (tests/) are strictly withheld on every version.
  - Every serialized payload is verified by assert_clean_export() for host paths and secret patterns.
"""
from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
import tomllib
from collections import Counter
from datetime import datetime, timezone
from typing import Any

HERE = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import netbench_evolution_export as nevo  # type: ignore
import netbench_v10_export as nv10  # type: ignore

DEFAULT_BENCH_ROOT = pathlib.Path("/data/shared/benchmarks/network-agent-benchmark-20261107")
DEFAULT_V10_SYNTH_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-synth-20261218-v10-realnet")
DEFAULT_V10_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v10-realnet-20261219")
DEFAULT_V10_M4_EVAL_ROOT = pathlib.Path("/data/shared/benchmarks/dgx-eval-v10-minimax-m4-20261219")
V10_PROJECT = "netbench-v10-realnet"
V10_EVO_PROJECT = "netbench-v10-evo"


def _norm_model(m: str) -> str:
    low = m.lower()
    if "gpt-6.2-sol" in low:
        return "gpt-6.2-sol"
    if "deepseek-v4.1-flash-1214" in low:
        return "deepseek-v4.1-flash-1214"
    if "qwen4-35b-a3b" in low:
        return "qwen4-35b-a3b"
    if "minimax-m4" in low:
        return "minimax-m4"
    return m.split("/")[-1]


def _extract_hidden_tests(detail: str | None) -> tuple[int | None, int | None]:
    if not detail:
        return None, None
    m = re.search(r"hidden tests\s+(\d+)/(\d+)", detail)
    if m:
        return int(m.group(1)), int(m.group(2))
    return None, None


def _empty_model_agg() -> dict[str, Any]:
    return {
        "passAvg2": 0,
        "totalAvg2": 0,
        "passAll": 0,
        "totalAll": 0,
        "meanSubcheckPct": None,
        "bestSubcheckPct": None,
        "runs": [],
    }


def _build_model_agg(runs: list[dict[str, Any]]) -> dict[str, Any]:
    if not runs:
        return _empty_model_agg()
    runs_sorted = sorted(runs, key=lambda r: (r["sample"], r.get("sessionId") or ""))
    avg2_runs = [r for r in runs_sorted if r["sample"] in (1, 2)] or runs_sorted[:2]
    pcts = [r["subcheckPct"] for r in avg2_runs if r.get("subcheckPct") is not None]
    return {
        "passAvg2": sum(1 for r in avg2_runs if r["verdict"] == "pass"),
        "totalAvg2": len(avg2_runs),
        "passAll": sum(1 for r in runs_sorted if r["verdict"] == "pass"),
        "totalAll": len(runs_sorted),
        "meanSubcheckPct": round(sum(pcts) / len(pcts), 1) if pcts else None,
        "bestSubcheckPct": round(max(pcts), 1) if pcts else None,
        "runs": runs_sorted,
    }


def _read_version_public(vdir: pathlib.Path, row: dict[str, Any], rnd: int, is_final: bool) -> dict[str, Any]:
    cfg = tomllib.loads((vdir / "task.toml").read_text(encoding="utf-8"))
    tmeta = cfg.get("task", {})
    meta = cfg.get("metadata", {})
    env = cfg.get("environment", {})
    agent = cfg.get("agent", {})
    ver = cfg.get("verifier", {})

    statement = (vdir / "instruction.md").read_text(encoding="utf-8")
    heading = next((ln.strip() for ln in statement.splitlines() if ln.strip()), row["task_id"])
    title = heading[2:] if heading.startswith("# ") else (tmeta.get("description") or heading)
    title = " ".join(title.replace("`", "").split())

    files = nv10.collect_files(vdir)
    for f in files:
        if f["path"].startswith(("solution/", "tests/")):
            if not f.get("withheld") or "content" in f:
                raise ValueError(f"Withheld violation on {vdir.name}: {f['path']}")

    contract_path, contract_text = nevo.find_contract_file(files)
    net_mode = "no-network" if env.get("allow_internet") is False else (env.get("network_mode") or "no-network")
    resources = {
        "cpus": env.get("cpus", 2),
        "memory_mb": env.get("memory_mb", 4096),
        "storage_mb": env.get("storage_mb", 8192),
        "gpus": 0,
        "network_mode": net_mode,
        "workdir": env.get("workdir") or "/workspace",
    }
    stack = str(row.get("stack") or "")
    sd = str(row.get("subdomain") or "")
    keywords = [k for k in dict.fromkeys([stack, "real-systems", "v10", *(meta.get("tags") or [])]) if k and k != sd]
    version_tag = str(tmeta.get("version") or meta.get("version") or f"{rnd + 1}.0.0")
    if is_final:
        label = "R0 · Final (1-shot)" if rnd == 0 else f"R{rnd} · Final"
    else:
        label = "R0 · Initial" if rnd == 0 else f"R{rnd} · Hardened"

    stack_label = nv10.STACK_LABELS.get(stack, stack)
    conf = str(row.get("conference") or "")
    ptitle = str(row.get("title") or title)
    repo = str(row.get("repo_url") or "")
    readme = "\n".join([
        f"# netbench/{vdir.name}",
        "",
        f"- **Track**: NetBench v10 Real-Systems ({'Finalized' if is_final else f'Evolution snapshot R{rnd}'})",
        f"- **Real Software Stack**: `{stack}` — {stack_label}",
        f"- **Subdomain**: `{sd}` ({nv10.CATEGORY_LABELS.get(sd, sd)})",
        f"- **Origin Research & Repo**: {ptitle} ({conf})" + (f" · `{repo}`" if repo else ""),
        f"- **Resources**: `{resources['cpus']}` CPU · `{resources['memory_mb']}` MiB RAM · `{resources['storage_mb']}` MiB disk · `{net_mode}`",
        f"- **Timeouts**: Agent `{int(float(agent.get('timeout_sec', 3600)) // 60)}` min · Verifier `{int(float(ver.get('timeout_sec', 600)) // 60)}` min",
        "",
        "- Reference solution (`solution/`) and hidden test suite (`tests/`) are strictly withheld.",
        "",
    ])

    return {
        "title": title,
        "versionTaskId": vdir.name,
        "label": label,
        "versionTag": version_tag,
        "description": f"{title} — real-systems {stack_label} task grounded in {conf}.",
        "keywords": keywords,
        "resources": resources,
        "agentTimeoutSec": int(float(agent.get("timeout_sec", 3600))),
        "readme": readme,
        "instruction": statement,
        "instructionLines": len(statement.splitlines()),
        "contractPath": contract_path,
        "contract": contract_text,
        "contractLines": len(contract_text.splitlines()) if isinstance(contract_text, str) else 0,
        "publicFileCount": sum(1 for f in files if not f.get("withheld")),
        "files": files,
    }


def export_v10_evolution(
    bench_root: pathlib.Path,
    v10_synth_root: pathlib.Path,
    v10_eval_root: pathlib.Path,
    mswea_path: pathlib.Path,
    out_catalog: pathlib.Path,
    out_details_dir: pathlib.Path,
) -> None:
    fin_path = v10_synth_root / "V10-FINALIZED.jsonl"
    rows = [json.loads(ln) for ln in fin_path.read_text(encoding="utf-8").splitlines() if ln.strip()]
    rows.sort(key=lambda r: int(r["task_id"].split("-", 1)[0]))

    mswea = json.loads(mswea_path.read_text(encoding="utf-8")) if mswea_path.is_file() else {"sessions": {}}
    mswea_sessions = mswea.get("sessions") or {}

    # Load v10 eval ledgers (Bailian + XHS-MaaS MiniMax M4) for canonical verifier sub-check denominators
    ledger_by_key: dict[tuple[str, str, int], dict[str, Any]] = {}
    for ledger_p in (v10_eval_root / "EVAL-LEDGER.jsonl", DEFAULT_V10_M4_EVAL_ROOT / "EVAL-LEDGER.jsonl"):
        if ledger_p.is_file():
            for ln in ledger_p.read_text(encoding="utf-8").splitlines():
                if not ln.strip():
                    continue
                r = json.loads(ln)
                if r.get("valid_execution"):
                    ledger_by_key[(_norm_model(str(r["model"])), str(r["task_id"]), int(r.get("sample", 1)))] = r

    # Index all sessions from netbench-v10-realnet & netbench-v10-evo by (version_task_id, norm_model)
    canonical_total: dict[str, int] = {}
    sess_by_key: dict[tuple[str, str], list[tuple[str, dict[str, Any]]]] = {}
    v10_session_count = 0
    for sid, info in mswea_sessions.items():
        proj = str(info.get("project") or "")
        if proj not in (V10_PROJECT, V10_EVO_PROJECT):
            continue
        v10_session_count += 1
        vtid = str(info.get("task") or "")
        mk = _norm_model(str(info.get("model") or ""))
        sess_by_key.setdefault((vtid, mk), []).append((sid, info))
        samp = int(info.get("sample") or 1)
        lrec = ledger_by_key.get((mk, vtid, samp))
        tot = 0
        if lrec and isinstance(lrec.get("verifier_checks"), dict) and lrec["verifier_checks"].get("total"):
            tot = int(lrec["verifier_checks"]["total"])
        else:
            _, t_cnt = _extract_hidden_tests(info.get("detail"))
            if t_cnt:
                tot = t_cnt
        if tot > canonical_total.get(vtid, 0):
            canonical_total[vtid] = tot

    out_details_dir.mkdir(parents=True, exist_ok=True)
    expected_detail_files = {f"{r['task_id']}.json" for r in rows}
    for old in out_details_dir.glob("*.json"):
        if old.name not in expected_detail_files:
            old.unlink()

    ep_root = bench_root / "easy-pool"
    catalog_tasks: list[dict[str, Any]] = []
    stack_counts: Counter[str] = Counter()
    total_versions = 0
    evo_versions = 0
    evolved_tasks = 0
    one_shot_tasks = 0
    one_round_tasks = 0
    two_round_tasks = 0
    three_plus_tasks = 0
    sol_evo_pass = 0
    sol_evo_total = 0

    # Wave-1 eval aggregates for summary KPIs
    ds1214_final_pass = 0
    ds1214_final_total = 0
    ds1214_final_pcts: list[float] = []
    m4_final_pass = 0
    m4_final_total = 0
    m4_final_pcts: list[float] = []
    qwen4_final_pass = 0
    qwen4_final_total = 0
    qwen4_final_pcts: list[float] = []

    for row in rows:
        tid = row["task_id"]
        num = int(tid.split("-", 1)[0])
        sd = str(row["subdomain"])
        stack = str(row["stack"])
        stack_label = nv10.STACK_LABELS.get(stack, stack)
        final_rnd = int(row.get("round", 0) or 0)
        score = row.get("score")
        conf = str(row.get("conference") or "Real-Systems Research")
        ptitle = str(row.get("title") or tid)
        repo_url = str(row.get("repo_url") or "")
        stack_counts[stack] += 1

        # Collect ordered version directories: R0..R{final_rnd-1} in easy-pool + final in tasks/<tid>
        ver_dirs: list[tuple[int, pathlib.Path, bool]] = []
        for ep in sorted(ep_root.glob(f"{tid}__round-*"), key=lambda p: int(p.name.split("__round-")[1])):
            if not ep.is_dir():
                continue
            ernd = int(ep.name.split("__round-")[1])
            if ernd < final_rnd:
                ver_dirs.append((ernd, ep, False))
        final_dir = bench_root / "tasks" / tid
        ver_dirs.append((final_rnd, final_dir, True))

        version_details: list[dict[str, Any]] = []
        version_summaries: list[dict[str, Any]] = []
        round_transitions: list[dict[str, Any]] = []

        pub_by_idx: list[tuple[int, pathlib.Path, dict[str, Any]]] = []
        for rnd, vdir, is_final in ver_dirs:
            pub = _read_version_public(vdir, row, rnd, is_final)
            pub_by_idx.append((rnd, vdir, pub))

        # Compute adjacent diffs AND full-span R0 -> Rfinal diff when len >= 3
        diff_by_pair: dict[tuple[int, int], tuple[list[dict[str, Any]], dict[str, int]]] = {}
        for idx in range(1, len(pub_by_idx)):
            r_prev, d_prev, p_prev = pub_by_idx[idx - 1]
            r_curr, d_curr, p_curr = pub_by_idx[idx]
            changes, counts = nevo.compute_transition_changes(p_prev["files"], p_curr["files"], d_prev, d_curr)
            diff_by_pair[(r_prev, r_curr)] = (changes, counts)
            round_transitions.append({
                "fromRound": r_prev,
                "toRound": r_curr,
                "changes": changes,
            })
        if len(pub_by_idx) >= 3:
            r0, d0, p0 = pub_by_idx[0]
            rf, df, pf = pub_by_idx[-1]
            if (r0, rf) not in diff_by_pair:
                changes, counts = nevo.compute_transition_changes(p0["files"], pf["files"], d0, df)
                diff_by_pair[(r0, rf)] = (changes, counts)
                round_transitions.append({
                    "fromRound": r0,
                    "toRound": rf,
                    "changes": changes,
                })

        task_has_wave1_eval = False
        for idx, (rnd, vdir, pub) in enumerate(pub_by_idx):
            is_final = (idx == len(pub_by_idx) - 1)
            vtid = pub["versionTaskId"]

            diff_from_prev = None
            if idx > 0:
                r_prev, _, p_prev = pub_by_idx[idx - 1]
                changes, counts = diff_by_pair[(r_prev, rnd)]
                i_add, i_del = nevo.line_diff_counts(p_prev["instruction"], pub["instruction"])
                c_add, c_del = nevo.line_diff_counts(p_prev["contract"], pub["contract"])
                diff_from_prev = {
                    "fromRound": r_prev,
                    "toRound": rnd,
                    "filesAdded": counts["added"],
                    "filesModified": counts["modified"],
                    "filesRemoved": counts["removed"],
                    "instructionAdded": i_add,
                    "instructionRemoved": i_del,
                    "contractAdded": c_add,
                    "contractRemoved": c_del,
                    "changedKeyFiles": [c["path"] for c in changes if c["isKeyDoc"]][:6],
                }

            # Build sol62m summary
            sol_entries = sess_by_key.get((vtid, "gpt-6.2-sol"), [])
            if sol_entries:
                sid, sinfo = sol_entries[-1]
                p_cnt, t_cnt = _extract_hidden_tests(sinfo.get("detail"))
                if t_cnt:
                    t_cnt = max(t_cnt, canonical_total.get(vtid, 0))
                pct = round(100.0 * p_cnt / t_cnt, 1) if (p_cnt is not None and t_cnt and t_cnt > 0) else (
                    100.0 if sinfo.get("verdict") == "pass" else None
                )
                verdict = str(sinfo.get("verdict") or ("fail" if is_final else "pass"))
                sol_summary = {
                    "verdict": verdict,
                    "reward": 1.0 if verdict == "pass" else 0.0,
                    "subcheckPassed": p_cnt,
                    "subcheckTotal": t_cnt,
                    "subcheckPct": pct,
                    "turns": sinfo.get("steps"),
                    "durationSec": round(float(sinfo["durationMs"]) / 1000.0, 1) if sinfo.get("durationMs") else None,
                    "detail": sinfo.get("detail") or "",
                    "sessionId": sid,
                    "project": sinfo.get("project"),
                }
            else:
                sol_summary = {
                    "verdict": "fail" if is_final else "pass",
                    "reward": 0.0 if is_final else 1.0,
                    "subcheckPassed": None,
                    "subcheckTotal": None,
                    "subcheckPct": None if is_final else 100.0,
                    "turns": None,
                    "durationSec": None,
                    "detail": "",
                    "sessionId": None,
                    "project": None,
                }
            if not is_final:
                sol_evo_total += 1
                if sol_summary["verdict"] == "pass":
                    sol_evo_pass += 1

            # Build model runs for deepseek-v4.1-flash-1214 & qwen4-35b-a3b
            def collect_model_runs(model_key: str) -> list[dict[str, Any]]:
                out_runs = []
                for sid, sinfo in sess_by_key.get((vtid, model_key), []):
                    samp = int(sinfo.get("sample") or 1)
                    lrec = ledger_by_key.get((model_key, vtid, samp))
                    p_cnt, t_cnt = _extract_hidden_tests(sinfo.get("detail"))
                    if lrec and isinstance(lrec.get("verifier_checks"), dict) and lrec["verifier_checks"].get("total"):
                        p_cnt = int(lrec["verifier_checks"].get("passed", 0))
                        t_cnt = int(lrec["verifier_checks"]["total"])
                    if t_cnt:
                        t_cnt = max(t_cnt, canonical_total.get(vtid, 0))
                    pct = round(100.0 * p_cnt / t_cnt, 1) if (p_cnt is not None and t_cnt and t_cnt > 0) else (
                        100.0 if sinfo.get("verdict") == "pass" else None
                    )
                    detail_s = str(sinfo.get("detail") or "")
                    dur_s = round(float(sinfo["durationMs"]) / 1000.0, 1) if sinfo.get("durationMs") else None
                    out_runs.append({
                        "sample": samp,
                        "verdict": str(sinfo.get("verdict") or "unscored"),
                        "reward": 1.0 if sinfo.get("verdict") == "pass" else 0.0,
                        "subcheckPassed": p_cnt,
                        "subcheckTotal": t_cnt,
                        "subcheckPct": pct,
                        "turns": sinfo.get("steps"),
                        "durationSec": dur_s,
                        "timeout": "AgentTimeoutError" in detail_s or bool(lrec and lrec.get("exception_type") == "AgentTimeoutError"),
                        "detail": detail_s,
                        "sessionId": sid,
                        "project": sinfo.get("project"),
                    })
                return out_runs

            ds1214_runs = collect_model_runs("deepseek-v4.1-flash-1214")
            m4_runs = collect_model_runs("minimax-m4")
            qwen4_runs = collect_model_runs("qwen4-35b-a3b")
            ds1214_agg = _build_model_agg(ds1214_runs)
            m4_agg = _build_model_agg(m4_runs)
            qwen4_agg = _build_model_agg(qwen4_runs)
            if is_final and (ds1214_runs or m4_runs or qwen4_runs):
                task_has_wave1_eval = True
                ds1214_final_pass += ds1214_agg["passAvg2"]
                ds1214_final_total += ds1214_agg["totalAvg2"]
                for r in ds1214_runs[:2]:
                    if r["subcheckPct"] is not None:
                        ds1214_final_pcts.append(r["subcheckPct"])
                m4_final_pass += m4_agg["passAvg2"]
                m4_final_total += m4_agg["totalAvg2"]
                for r in m4_runs[:2]:
                    if r["subcheckPct"] is not None:
                        m4_final_pcts.append(r["subcheckPct"])
                qwen4_final_pass += qwen4_agg["passAvg2"]
                qwen4_final_total += qwen4_agg["totalAvg2"]
                for r in qwen4_runs[:2]:
                    if r["subcheckPct"] is not None:
                        qwen4_final_pcts.append(r["subcheckPct"])

            ver_summary = {
                "round": rnd,
                "roundId": f"round-{rnd}",
                "versionTaskId": vtid,
                "isFinal": is_final,
                "label": pub["label"],
                "versionTag": pub["versionTag"],
                "instructionLines": pub["instructionLines"],
                "contractPath": pub["contractPath"],
                "contractLines": pub["contractLines"],
                "publicFileCount": pub["publicFileCount"],
                "diffFromPrev": diff_from_prev,
                "sol62m": sol_summary,
                "deepseek": _empty_model_agg(),
                "deepseek1214": ds1214_agg,
                "minimaxM4": m4_agg,
                "qwen4": qwen4_agg,
            }
            version_summaries.append(ver_summary)
            version_details.append({
                **ver_summary,
                "description": pub["description"],
                "keywords": pub["keywords"],
                "resources": pub["resources"],
                "agentTimeoutSec": pub["agentTimeoutSec"],
                "readme": pub["readme"],
                "instruction": pub["instruction"],
                "contract": pub["contract"],
                "files": pub["files"],
            })

        total_versions += len(version_summaries)
        n_evo = len(version_summaries) - 1
        evo_versions += n_evo
        if n_evo > 0:
            evolved_tasks += 1
        if final_rnd == 0:
            one_shot_tasks += 1
        elif final_rnd == 1:
            one_round_tasks += 1
        elif final_rnd == 2:
            two_round_tasks += 1
        else:
            three_plus_tasks += 1

        final_pub = pub_by_idx[-1][2]
        task_summary = {
            "id": tid,
            "number": num,
            "title": final_pub["title"],
            "subdomain": sd,
            "categoryLabel": nv10.CATEGORY_LABELS.get(sd, sd),
            "sourcePool": "v10-realnet",
            "origin": "v10-realnet",
            "stack": stack,
            "stackLabel": stack_label,
            "conference": conf,
            "repoUrl": repo_url,
            "paperTitle": ptitle,
            "wave": 1 if task_has_wave1_eval else 2,
            "hardware": "cpu",
            "gpuRequired": False,
            "reviewScore": score if isinstance(score, int) else None,
            "finalRound": final_rnd,
            "evolved": n_evo > 0,
            "deepseekSolvedEvo": False,
            "deepseek1214SolvedEvo": False,
            "parentA": "",
            "parentB": "",
            "inspiredBy": {"title": ptitle, "venue": conf},
            "couplingTheme": f"[{stack_label}] {ptitle} ({conf})",
            "forwardCoupling": "",
            "feedbackCoupling": "",
            "versions": version_summaries,
        }
        catalog_tasks.append(task_summary)

        detail_obj = {
            **task_summary,
            "versions": version_details,
            "roundTransitions": round_transitions,
        }
        detail_text = json.dumps(detail_obj, ensure_ascii=False, separators=(",", ":")) + "\n"
        nv10.assert_clean_export(detail_text, f"netbench-v10-evolution/{tid}.json")
        (out_details_dir / f"{tid}.json").write_text(detail_text, encoding="utf-8")

    covered_subdomains = len({t["subdomain"] for t in catalog_tasks})
    catalog = {
        "name": f"NetBench v10 Real-Systems ({len(catalog_tasks)} Tasks) · Task Evolution Explorer",
        "track": "v10",
        "generatedUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "stacks": [
            {"id": sid, "label": slabel, "count": int(stack_counts.get(sid, 0))}
            for sid, slabel in nv10.STACK_ORDER
        ],
        "summary": {
            "totalTasks": len(catalog_tasks),
            "v9Tasks": 0,
            "v8KeptTasks": 0,
            "totalVersions": total_versions,
            "evoVersions": evo_versions,
            "evolvedTasks": evolved_tasks,
            "oneShotTasks": one_shot_tasks,
            "oneRoundTasks": one_round_tasks,
            "twoRoundTasks": two_round_tasks,
            "threePlusRoundTasks": three_plus_tasks,
            "coveredSubdomains": covered_subdomains,
            "gpuTasks": 0,
            "cpuTasks": len(catalog_tasks),
            "deepseekEvoSolvedTasks": 0,
            "deepseek1214EvoSolvedTasks": 0,
            "sol62mEvoPassed": sol_evo_pass,
            "sol62mEvoTotal": sol_evo_total,
            "totalTrajectories": v10_session_count,
            "stackCounts": dict(stack_counts),
            "modelStats": {
                "deepseek1214": {
                    "evoPass": 0,
                    "evoTotal": 0,
                    "v8EvoPass": 0,
                    "v8EvoTotal": 0,
                    "v9EvoPass": 0,
                    "v9EvoTotal": 0,
                    "finalPass": ds1214_final_pass,
                    "finalTotal": ds1214_final_total,
                    "evoMeanSubcheckPct": None,
                    "finalMeanSubcheckPct": round(sum(ds1214_final_pcts) / len(ds1214_final_pcts), 1) if ds1214_final_pcts else None,
                    "evoTimeoutPct": None,
                    "finalTimeoutPct": None,
                    "evoSolvedTaskNumbers": [],
                },
                "minimaxM4": {
                    "evoPass": 0,
                    "evoTotal": 0,
                    "v8EvoPass": 0,
                    "v8EvoTotal": 0,
                    "v9EvoPass": 0,
                    "v9EvoTotal": 0,
                    "finalPass": m4_final_pass,
                    "finalTotal": m4_final_total,
                    "evoMeanSubcheckPct": None,
                    "finalMeanSubcheckPct": round(sum(m4_final_pcts) / len(m4_final_pcts), 1) if m4_final_pcts else None,
                    "evoTimeoutPct": None,
                    "finalTimeoutPct": None,
                    "evoSolvedTaskNumbers": [],
                },
                "qwen4": {
                    "evoPass": 0,
                    "evoTotal": 0,
                    "v8EvoPass": 0,
                    "v8EvoTotal": 0,
                    "v9EvoPass": 0,
                    "v9EvoTotal": 0,
                    "finalPass": qwen4_final_pass,
                    "finalTotal": qwen4_final_total,
                    "evoMeanSubcheckPct": None,
                    "finalMeanSubcheckPct": round(sum(qwen4_final_pcts) / len(qwen4_final_pcts), 1) if qwen4_final_pcts else None,
                    "evoTimeoutPct": None,
                    "finalTimeoutPct": None,
                    "evoSolvedTaskNumbers": [],
                },
            },
        },
        "categories": [
            {"id": cid, "label": clabel, "shortLabel": nevo.SHORT_LABELS.get(cid, cid)}
            for cid, clabel in nv10.SUBDOMAIN_ORDER
        ],
        "tasks": catalog_tasks,
    }
    catalog_text = json.dumps(catalog, ensure_ascii=False, indent=1) + "\n"
    nv10.assert_clean_export(catalog_text, "netbench-v10-evolution.json")
    out_catalog.parent.mkdir(parents=True, exist_ok=True)
    out_catalog.write_text(catalog_text, encoding="utf-8")
    print(
        f"Exported NetBench v10 Evolution Explorer: {len(catalog_tasks)} tasks, "
        f"{total_versions} versions ({evo_versions} evo + {len(catalog_tasks)} final), "
        f"sol62m evo={sol_evo_pass}/{sol_evo_total}, linked sessions={v10_session_count} -> {out_catalog}"
    )


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bench-root", type=pathlib.Path, default=DEFAULT_BENCH_ROOT)
    p.add_argument("--v10-synth-root", type=pathlib.Path, default=DEFAULT_V10_SYNTH_ROOT)
    p.add_argument("--v10-eval-root", type=pathlib.Path, default=DEFAULT_V10_EVAL_ROOT)
    p.add_argument("--mswea-path", type=pathlib.Path, default=HERE / "mswea-projects.json")
    p.add_argument("--out-catalog", type=pathlib.Path, default=HERE / "netbench-site" / "netbench-v10-evolution.json")
    p.add_argument("--out-details-dir", type=pathlib.Path, default=HERE / "netbench-site" / "netbench-v10-evolution")
    args = p.parse_args()
    export_v10_evolution(
        args.bench_root,
        args.v10_synth_root,
        args.v10_eval_root,
        args.mswea_path,
        args.out_catalog,
        args.out_details_dir,
    )


if __name__ == "__main__":
    main()
