#!/usr/bin/env python3
"""Export the final CPU benchmark from the frozen task list and accepted results."""
import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import tempfile

MODELS = {
    "MiniMax-M3.1-Flash": "paratera",
    "GLM-5.3-Flash": "paratera",
    "qwen3.8-flash": "bailian",
}
EXTENSION_MODELS = {
    "deepseek-v4.1-flash-1017": "bailian",
    "MiMo-V2.6-Pro": "paratera",
}
REUSED_NUMBERS = {2, 3, 19, 20}
RETESTED_PREVIOUS = {("03-scamp-trie", "MiniMax-M3.1-Flash")}
SUBMISSION_RULE_FROM = 1795528636
FINAL_OUTPUT_TRIALS = {
    ("349-dynafilter-contact-replay", "MiMo-V2.6-Pro"):
        "20261202T181558-349-dynafilter-contact-replay-MiMo-V2.6-Pro-b479ff27b7",  # d26aad6c
    ("179-cc-isolation", "MiMo-V2.6-Pro"):
        "20261202T184737-179-cc-isolation-MiMo-V2.6-Pro-c2e5d1aa90",  # adc20459
}
VISIBLE_STATUSES = {"pass", "fail", "running", "infrastructure_error", "cancelled", "pending_decision"}
PUBLIC_FAILURE_REASONS = {
    "context_exhausted": "Context window exhausted",
    "work_time_cap": "Four-hour work limit",
    "output_limit_exhausted": "Output limit exhausted",
    "output_limit_exhausted_at_registered_cap": "Output limit exhausted",
}
REPO = Path(__file__).resolve().parents[1]
SUPPLEMENT_APPROVALS = {
    ("178-express-backbone", "MiniMax-M3.1-Flash"): "d3b30ca0",
    **{("70-localhost-tracking", model): "b6fdffbf" for model in MODELS},
}
WORKSPACE_CLOSEOUTS = {
    "179-cc-isolation": ("20261126T191301-179-cc-isolation-GLM-5.3-Flash-9f5949d11d", "6f2c93d4"),
    "351-atlas-backhaul-energy": ("20261126T194326-351-atlas-backhaul-energy-GLM-5.3-Flash-64e8dabbd0", "6f2c93d4"),
    "361-adaptsize-object-admission": (
        "20261127T002808-361-adaptsize-object-admission-GLM-5.3-Flash-b7b0a45ef9", "f9c255fa"),
}


def authorized_workspace(path, data):
    evidence = data.get("workspace_closeout") or {}
    if (data.get("grade_basis") != "authorized_interrupted_workspace"
            or data.get("model") != "GLM-5.3-Flash" or str(data.get("host")) != "37"
            or WORKSPACE_CLOSEOUTS.get(data.get("task")) != (path.parent.name, evidence.get("approval"))
            or evidence.get("status") != "completed"):
        return False
    raw = path.with_name("result-before-authorized-workspace-closeout.json").read_bytes()
    if hashlib.sha256(raw).hexdigest() != evidence.get("source_result_sha256"):
        raise ValueError(f"interrupted workspace source differs in {path.parent.name}")
    return True


def selected_tasks(path):
    with path.open(newline="", encoding="utf-8") as rows:
        tasks = [
            {"id": row["task_id"], "number": int(row["number"]), "category": row["primary"]}
            for row in csv.DictReader(rows) if row["selected"].lower() == "true"
        ]
    tasks.sort(key=lambda task: task["number"])
    if len(tasks) != 120 or len({task["id"] for task in tasks}) != 120:
        raise ValueError("expected 120 distinct selected task IDs")
    if sum(task["number"] in REUSED_NUMBERS for task in tasks) != len(REUSED_NUMBERS):
        raise ValueError("expected four overlapping tasks")
    return tasks


def case_count(passed, total):
    if type(total) is int and type(passed) is int and 0 <= passed <= total and total > 0:
        return [passed, total]
    return None


def historical_results(path, overlap, models=MODELS):
    with path.open(newline="", encoding="utf-8") as rows:
        result = {}
        for row in csv.DictReader(rows):
            if row["task"] not in overlap or row["model"] not in models:
                continue
            key = (row["task"], row["model"])
            if row["verdict"] not in {"pass", "fail"} or row["provider"] != models[row["model"]] or key in result:
                raise ValueError(f"ambiguous prior result for {key}")
            tests = re.fullmatch(r"hidden tests (\d+)/(\d+)", row["detail"])
            result[key] = {
                "status": row["verdict"],
                "cases": case_count(*map(int, tests.groups())) if tests else None,
                "source": "previous",
            }
    if len(result) != len(overlap) * len(models):
        raise ValueError("previous results do not cover the four overlap tasks")
    return result


def new_results(eval_dir, task_ids, retested_previous, active_supplements, models=MODELS):
    accepted = {}
    observed = {}
    context_attempts = Counter()
    for path in sorted((eval_dir / "runs").glob("*/result.json")):
        data = json.loads(path.read_text(encoding="utf-8"))
        task, model, provider, status = (data.get(key) for key in ("task", "model", "provider", "status"))
        if model in EXTENSION_MODELS and model not in models:
            continue
        if ((task not in task_ids and (task, model) not in retested_previous)
                or model not in models or models[model] != provider):
            raise ValueError(f"unexpected trial identity in {path.parent.name}")
        if status not in VISIBLE_STATUSES:
            raise ValueError(f"unexpected trial status in {path.parent.name}")
        if status == "cancelled" and str(data.get("reason", "")).startswith("duplicate_retry_cancelled_"):
            continue
        key = (task, model)
        if SUPPLEMENT_APPROVALS.get(key, "") == data.get("retest_approval") and status in {"running", "pass", "fail"}:
            active_supplements.add(key)
        terminal = (data.get("agent") or {}).get("exit_status")
        finished = data.get("finished_at") or (data.get("started") or 0) + (data.get("elapsed_seconds") or 0)
        gradeable = terminal in {"Submitted", "TimeExceeded"} or authorized_workspace(path, data)
        if (path.parent.name == FINAL_OUTPUT_TRIALS.get(key) and provider == "paratera"
                and status == "infrastructure_error" and not gradeable and not data.get("submission")
                and data.get("reason") == "output_limit_exhausted"
                and (data.get("length_exhaustion") or {}).get("reason") == "output_limit_exhausted"
                and (data.get("length_exhaustion") or {}).get("finish_reason") == "length"):
            if key in accepted:
                raise ValueError(f"duplicate scored trials for {key}")
            accepted[key] = {"status": "fail", "cases": None, "source": "new",
                             "reason": "No submission after output limit on the final allowed attempt"}
            continue
        confirmed_context = (
            status not in {"running", "cancelled"} and not gradeable
            and (model == "MiniMax-M3.1-Flash" or model in EXTENSION_MODELS)
            and ((data.get("http_400") or {}).get("category") == "context"
                 or (data.get("length_exhaustion") or {}).get("reason") == "context_exhausted"
                 or data.get("reason") == "context_exhausted" and finished < SUBMISSION_RULE_FROM)
        )
        if confirmed_context:
            context_attempts[key] += 1
            if context_attempts[key] == 1:
                observed[key] = {"status": "infrastructure_error",
                                 "reason": "Context window exhausted, awaiting retry"}
                continue
            if status != "fail" or data.get("score") != 0:
                observed[key] = {"status": "scoring_pending", "reason": "Context window exhausted twice"}
                continue
        # Older controller processes can still write a provisional verdict before
        # their supervisor has applied the submission rule.
        if (status in {"pass", "fail"} and finished >= SUBMISSION_RULE_FROM
                and not gradeable and not confirmed_context):
            observed[key] = {"status": "infrastructure_error"}
            continue
        if status in {"pass", "fail"}:
            if data.get("score") != int(status == "pass"):
                raise ValueError(f"inconsistent verdict in {path.parent.name}")
            if key in accepted:
                raise ValueError(f"duplicate scored trials for {key}")
            # The first 178 grade needs the read-only submission staging correction.
            if path.parent.name.startswith("20261124T124406-178-") and "submission" in data and not data.get("regrade"):
                observed[key] = {"status": "running"}
                continue
            grade = data.get("grade") or {}
            accepted[key] = {
                "status": status,
                "cases": case_count(grade.get("passed"), grade.get("total")),
                "source": "new",
            }
            reason = ("Graded from preserved workspace after interruption"
                      if data.get("grade_basis") == "authorized_interrupted_workspace"
                      else "Context window exhausted twice" if confirmed_context
                      else PUBLIC_FAILURE_REASONS.get(data.get("reason")))
            if (data.get("grade_basis") == "authorized_interrupted_workspace"
                    and data.get("reason") == "missing or unsafe submitted file"):
                reason = "No required executable in the preserved workspace"
            if (task == "359-artemis-live-ladder" and data.get("grade_basis") == "work_time_cap"
                    and data.get("reason") == "missing or unsafe submitted file"):
                reason = "No required executable was submitted by the work limit"
            if reason and (status == "fail" or data.get("grade_basis") == "authorized_interrupted_workspace"):
                accepted[key]["reason"] = reason
        else:
            if (status == "infrastructure_error" and data.get("http400_disposition") == "review_required"
                    and data.get("submission_review") != "retry_unsubmitted"):
                observed[key] = {"status": "review_required",
                                 "reason": "Two HTTP 400 responses without a confirmed cause"}
            elif terminal == "TimeExceeded" and status in {"pending_decision", "infrastructure_error"}:
                observed[key] = {"status": "scoring_pending", "reason": "Four-hour work limit"}
            elif status == "pending_decision":
                observed[key] = {"status": status, "reason": PUBLIC_FAILURE_REASONS.get(data.get("reason"))}
            elif status == "infrastructure_error" and gradeable and (data.get("submission") or data.get("scoring_pending")):
                observed[key] = {"status": "scoring_pending"}
            elif status == "infrastructure_error" and data.get("reason") == "output_limit_exhausted":
                observed[key] = {"status": status, "reason": PUBLIC_FAILURE_REASONS[data["reason"]]}
            else:
                observed[key] = {"status": status}
    return {**observed, **accepted}


def matrix(eval_dir, final_csv, old_csv, *, include_extension=False):
    models = {**MODELS, **EXTENSION_MODELS} if include_extension else MODELS
    tasks = selected_tasks(final_csv)
    task_ids = {task["id"] for task in tasks}
    overlap = {task["id"] for task in tasks if task["number"] in REUSED_NUMBERS}
    skip_file = eval_dir / "SKIPPED.json"
    skipped = json.loads(skip_file.read_text(encoding="utf-8")) if skip_file.exists() else {}
    if skipped.keys() - (task_ids - overlap) or not all(isinstance(reason, str) and reason for reason in skipped.values()):
        raise ValueError("unexpected skipped task")
    ungraded_file = eval_dir / "UNGRADED.json"
    unavailable = json.loads(ungraded_file.read_text(encoding="utf-8")) if ungraded_file.exists() else {}
    ungraded = {}
    for key, reason in unavailable.items():
        model, separator, task = key.partition("|")
        if model in EXTENSION_MODELS and model not in models:
            continue
        if (not separator or model not in models or task not in task_ids - overlap - skipped.keys()
                or not isinstance(reason, str) or not reason):
            raise ValueError("unexpected ungraded combination")
        ungraded[task, model] = {"status": "ungraded", "reason": reason}
    results = historical_results(old_csv, overlap, models)
    if not RETESTED_PREVIOUS <= results.keys():
        raise ValueError("expected the original receipt for each approved historical retest")
    for key in RETESTED_PREVIOUS:
        del results[key]
    reused = len(results)
    active_supplements = set()
    results.update(new_results(eval_dir, task_ids - overlap - skipped.keys(),
                               RETESTED_PREVIOUS, active_supplements, models))
    # An active or scored supplement supersedes only its specific prior disposition.
    ungraded = {key: value for key, value in ungraded.items() if key not in active_supplements}
    if any(results.get(key, {}).get("status") in {"pass", "fail", "running"} for key in ungraded):
        raise ValueError("ungraded decision conflicts with a scored or active trial")
    results.update(ungraded)
    rows = []
    for task in tasks:
        task_id = task["id"]
        if task_id in skipped:
            cells = {model: {"status": "skipped", "reason": skipped[task_id]} for model in models}
        else:
            cells = {model: results.get((task_id, model), {"status": "pending"}) for model in models}
        rows.append({**task, "cells": cells})
    done = sum(cell["status"] in {"pass", "fail"} for row in rows for cell in row["cells"].values())
    return {
        "updated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "models": [{"id": model, "provider": provider} for model, provider in models.items()],
        "tasks": rows,
        "scored": done,
        "eligible": (len(rows) - len(skipped)) * len(models),
        "reused": reused,
        "pending_decisions": sum(cell["status"] == "pending_decision" for row in rows for cell in row["cells"].values()),
        "ungraded": len(ungraded),
    }


def public_snapshot(data):
    """Project unfinished outcomes into the public viewer's unscored cells."""
    descriptions = {
        "running": "Evaluation in progress",
        "pending": "Awaiting evaluation",
        "scoring_pending": "Awaiting scoring",
        "pending_decision": "Awaiting a scoring decision",
        "review_required": "Awaiting review of the evaluation failure",
        "infrastructure_error": "Evaluation ended without a score",
        "cancelled": "Evaluation cancelled",
    }
    for row in data["tasks"]:
        for cell in row["cells"].values():
            if cell["status"] in descriptions:
                cell["reason"] = cell.get("reason") or descriptions[cell["status"]]
                cell["status"] = "ungraded"
    data["ungraded"] = sum(cell["status"] == "ungraded" for row in data["tasks"] for cell in row["cells"].values())
    return data


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--evaluation", type=Path, required=True)
    cli.add_argument("--final-csv", type=Path, required=True)
    cli.add_argument("--previous-csv", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--format", choices=("html", "json", "public-json"), default="html")
    cli.add_argument("--preview", action="store_true", help="include the current state of incomplete evaluations")
    cli.add_argument("--include-extension", action="store_true", help="include the December evaluation models")
    args = cli.parse_args()
    data = matrix(args.evaluation, args.final_csv, args.previous_csv, include_extension=args.include_extension)
    recorded = data["scored"] + data["ungraded"]
    if not args.preview and recorded != data["eligible"]:
        cli.error(f"only {recorded}/{data['eligible']} eligible combinations have final outcomes")
    if args.format == "public-json":
        data = public_snapshot(data)
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    rendered = payload + "\n"
    if args.format == "html":
        template = (REPO / "netbench-site/benchmark-120.html").read_text(encoding="utf-8")
        rendered = template.replace("/*BENCHMARK_DATA*/null", payload.replace("<", "\\u003c"))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=args.output.parent, delete=False) as stream:
        stream.write(rendered)
        temp = Path(stream.name)
    temp.chmod(0o644)
    temp.replace(args.output)
    print(f"{data['scored']}/{data['eligible']} eligible scores · {data['reused']} previous results"
          f" · {data['ungraded']} ungraded")


if __name__ == "__main__":
    main()
