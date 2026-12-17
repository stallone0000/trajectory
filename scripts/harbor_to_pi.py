#!/usr/bin/env python3
"""Convert Harbor 0.28.0 agent trajectories into rich pi session v3 JSONL for pika (v0.19.0+).

Supported Harbor inputs (auto-detected):
  * ATIF v1.x (`agent/trajectory.json`) — produced by Harbor `codex`, `terminus-2`, and other
    ATIF-emitting agents. Unpacks Codex `exec` / `Promise.allSettled` batches (`exec_command`,
    `apply_patch`, `write_stdin`, `clock__curr_time`) into native pi structured tools (`read`,
    `edit` with unified diff hunks, `write`, `bash`, `ls`, `grep`, `find`, `codemode`) with
    individual exit codes and wall-time durations, and maps `terminus-2` `bash_command` /
    `mark_task_complete` with exact `api_request_times_msec` splits, thinking blocks, and
    compaction events.
  * Codex JSONL (`agent/codex.txt`) — standalone fallback when `agent/trajectory.json` is absent
    or when `--prefer-codex-txt` is passed. Parses `item.completed` (`agent_message`, `reasoning`,
    `command_execution`, `file_change`, etc.), `turn.completed` usage, and router error lines.
  * Optional `episode-*` artifacts & `result.json` phase timings (`environment_setup`,
    `agent_setup`, `agent_execution`, `verifier`).

Rich pika UI panels populated:
  * Session Timeline & Tool Renderers (`read`, `edit` DiffView, `write`, `bash` exit pill,
    `codemode`, `ls`/`grep`/`find`, `thinking` blocks, inline `thinkingLevel` pills).
  * Overview, Time Breakdown, Ledger, Usage Breakdowns & Context Growth (real per-turn `usage`
    with `input`/`output`/`cacheRead`/`cacheWrite`/`totalTokens`, per-component USD `cost`,
    monotonic LLM vs tool `durationMs`).
  * Context Drawer sidecar (`<stem>.requests.json` with SHA-256 content-addressed `blobs` +
    `pi-context` `requests` ready for `POST /api/ingest/v1/batch`).
  * Structured Harbor metadata entries:
      - Pre-turn `type: "custom"` (`harbor.meta`, `harbor.environment`) — zero spurious turns.
      - In-turn/post-run `type: "message"` with `role: "custom"` (`harbor.feedback`,
        `harbor.exit`, `harbor.verifier_summary`) — renders rich inline Markdown without
        creating empty turns in pika v0.19.0.
    Hidden `tests/` source code is NEVER read; only sanitized numeric pass/fail family counts
    are summarized in `harbor.verifier_summary`, `manifest.csv`, and `project_meta.json`.

Usage:
  # Single trial or trajectory file -> single pi JSONL
  python3 harbor_to_pi.py /path/to/trial_dir -o out.jsonl --benchmark v9-sol62m

  # Batch export of Harbor trial/job dirs -> sessions/*.jsonl + *.requests.json + manifest.csv + project_meta.json
  python3 harbor_to_pi.py --benchmark v9-sol62m --out-dir /path/to/export JOB_OR_TRIAL_DIR ...
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import json
import os
import re
import shlex
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

TRANSLATOR_VERSION = "harbor_to_pi/2"

RETURNCODE_RE = re.compile(r"<returncode>\s*(-?\d+)\s*</returncode>")
OUTPUT_RE = re.compile(r"<output>\n?(.*?)\n?</output>", re.DOTALL)
EXIT_CODE_LINE_RE = re.compile(r"(?:^|\n\n)Command exited with code (-?\d+)\s*$")
WALL_TIME_RE = re.compile(r"^Wall time\s+(\d+(?:\.\d+)?)\s+seconds?\b", re.MULTILINE)
ENV_CTX_RE = re.compile(r"^\s*<environment_context>[\s\S]*?</environment_context>\s*$")

HEREDOC_WRITE_RE = re.compile(
    r"^\s*cat\s+(?:>\s*(?P<p1>[^\s<>|;&\"']+)\s+<<-?\s*['\"]?(?P<d1>[A-Za-z0-9_]+)['\"]?|"
    r"<<-?\s*['\"]?(?P<d2>[A-Za-z0-9_]+)['\"]?\s+>\s*(?P<p2>[^\s<>|;&\"']+))\s*\n"
    r"(?P<body>[\s\S]*?)\n(?P<end>[A-Za-z0-9_]+)\s*$"
)
SHELL_META_RE = re.compile(r"[|;&><$`\n]")
SED_RANGE_RE = re.compile(r"^(\d+)(?:,(\d+))?p$")
SED_RANGE_Q_RE = re.compile(r"^['\"]?(\d+)(?:,(\d+))?p['\"]?$")

# Built-in fallback USD per 1M token prices (checked after --prices / sibling prices-360.json).
# `gpt-6.2-sol` rates match Harbor Codex ATIF per-step `cost_usd` to 8 decimal places.
BUILTIN_PRICES_USD_PER_M: dict[str, dict[str, float]] = {
    "gpt-6.2-sol": {"input": 2.00, "cacheRead": 0.10, "output": 10.00},
    "gpt-6.3-astra": {"input": 2.50, "cacheRead": 0.25, "output": 15.00},
    "gpt-6.1-sol": {"input": 1.9712, "cacheRead": 0.19712, "output": 9.856},
    "gpt-6-sol": {"input": 1.9712, "cacheRead": 0.19712, "output": 9.856},
    "deepseek-v4.1-flash-1017": {"input": 0.2816, "cacheRead": 0.02816, "output": 1.1264},
    "deepseek-v4.1-flash-1214": {"input": 0.2816, "cacheRead": 0.02816, "output": 1.1264},
    "deepseek-v4.1-flash": {"input": 0.2816, "cacheRead": 0.02816, "output": 1.1264},
    "qwen4-35b-a3b": {"input": 0.1408, "cacheRead": 0.01408, "output": 0.5632},
    "qwen3.8-max-0902": {"input": 1.408, "cacheRead": 0.1408, "output": 5.632},
}

# Built-in secret & host-path redaction rules (applied in addition to ~/.config/trajectory-render/redact.txt).
REDACT_PATTERNS: list[tuple[re.Pattern[str], str]] = [
    (
        re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----"),
        "[REDACTED_PRIVATE_KEY]",
    ),
    (
        re.compile(r"-----BEGIN (?:(?:RSA|EC|OPENSSH|DSA|PGP) )?PRIVATE KEY[^\n]*"),
        "[REDACTED_PRIVATE_KEY]",
    ),
    (
        re.compile(r"\b(?:github_pat_|ghp_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9_]{12,}\b"),
        "[REDACTED_TOKEN]",
    ),
    (
        re.compile(r"\bsk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{16,}\b"),
        "[REDACTED_API_KEY]",
    ),
    (
        re.compile(r"https?://api\.render\.com/deploy/[^\s\"'<>\\]+", re.IGNORECASE),
        "[REDACTED_DEPLOY_HOOK]",
    ),
    (
        re.compile(r"api\.render\.com/deploy[^\s\"'<>\\]*", re.IGNORECASE),
        "[REDACTED_DEPLOY_HOOK]",
    ),
    (
        re.compile(r"\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{20,}"),
        r"\1 [REDACTED_AUTH]",
    ),
    (
        re.compile(
            r"\b(DASHSCOPE_API_KEY|OPENAI_API_KEY|ANTHROPIC_API_KEY|CODEX_FORCE_AUTH_JSON|"
            r"GITHUB_TOKEN|RENDER_DEPLOY_HOOK|HF_TOKEN)\s*([:=])\s*[\"']?[^\s\"'\\},;]+",
            re.IGNORECASE,
        ),
        r"\1\2[REDACTED]",
    ),
    (
        re.compile(r"/home/shiqilong(?:/[^\s\"'<>|;,)}\]\\]*)?"),
        "[REDACTED_HOST_PATH]",
    ),
    (
        re.compile(r"/home/sql(?:/[^\s\"'<>|;,)}\]\\]*)?"),
        "[REDACTED_HOST_PATH]",
    ),
    (
        re.compile(r"/data/shared/benchmarks/dgx-synth[^\s\"'<>|;,)}\]\\]*"),
        "[REDACTED_HOST_PATH]",
    ),
    (
        re.compile(r"/data/shared/(?:benchmarks|envs|models|datasets|cache)(?:/[^\s\"'<>|;,)}\]\\]*)?"),
        "[REDACTED_HOST_PATH]",
    ),
    (
        re.compile(r"/share/network-agent-benchmark(?:/[^\s\"'<>|;,)}\]\\]*)?"),
        "[REDACTED_HOST_PATH]",
    ),
]


def safe_slug(s: str) -> str:
    return re.sub(r"[^A-Za-z0-9._-]+", "_", s).strip("_") or "x"


def iso(ms: int) -> str:
    return (
        dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.")
        + f"{ms % 1000:03d}Z"
    )


def parse_iso_ms(val: Any) -> int | None:
    if isinstance(val, (int, float)) and val > 0:
        return int(round(val * 1000 if val < 1e11 else val))
    if not isinstance(val, str) or not val.strip():
        return None
    s = val.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(s)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return int(round(parsed.timestamp() * 1000))


def phase_duration_sec(phase_obj: Any) -> float | None:
    if not isinstance(phase_obj, dict):
        return None
    s = parse_iso_ms(phase_obj.get("started_at"))
    e = parse_iso_ms(phase_obj.get("finished_at"))
    if s is not None and e is not None and e >= s:
        return round((e - s) / 1000.0, 3)
    return None


def uuid7_like(ms: int, digest: bytes) -> str:
    """Deterministic UUIDv7-shaped session id from timestamp ms and content digest."""
    rand = int.from_bytes(digest[:10], "big")
    value = (
        (ms & ((1 << 48) - 1)) << 80
        | 0x7 << 76
        | (rand >> 68 & 0xFFF) << 64
        | 0b10 << 62
        | rand & ((1 << 62) - 1)
    )
    h = f"{value:032x}"
    return f"{h[:8]}-{h[8:12]}-{h[12:16]}-{h[16:20]}-{h[20:]}"


def text_of(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for part in content:
            if isinstance(part, dict):
                t = part.get("text")
                if t:
                    parts.append(str(t))
            elif isinstance(part, str) and part:
                parts.append(part)
        return "\n".join(parts)
    if isinstance(content, dict):
        if "text" in content and isinstance(content["text"], str):
            return content["text"]
        return json.dumps(content, ensure_ascii=False)
    return str(content)


def load_secrets(extra: list[Path] | None = None) -> list[str]:
    redact_env = os.environ.get("TRAJECTORY_REDACT_FILE", "~/.config/trajectory-render/redact.txt")
    paths = [Path(redact_env).expanduser(), *(extra or [])]
    out: list[str] = []
    for p in paths:
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        lines = text.splitlines() if p.suffix == ".txt" else [text]
        for ln in lines:
            v = ln.strip()
            if len(v) >= 6 and not v.startswith("#"):
                out.append(v)
    return sorted(set(out), key=len, reverse=True)


class Redactor:
    """Redacts exact secret literals and built-in secret/host-path patterns without exposing values."""

    def __init__(self, literals: list[str] | None = None):
        self.literals = sorted(set(literals or []), key=len, reverse=True)
        self.count = 0

    def scrub_str(self, text: str) -> str:
        if not text:
            return text
        out = text
        for lit in self.literals:
            if lit in out:
                self.count += out.count(lit)
                out = out.replace(lit, "[REDACTED]")
        for pat, repl in REDACT_PATTERNS:
            out, n = pat.subn(repl, out)
            self.count += n
        return out

    def scrub_obj(self, obj: Any) -> Any:
        if isinstance(obj, str):
            return self.scrub_str(obj)
        if isinstance(obj, list):
            return [self.scrub_obj(x) for x in obj]
        if isinstance(obj, dict):
            return {k: self.scrub_obj(v) for k, v in obj.items()}
        return obj


def load_price(prices_path: Path | None, model: str) -> dict[str, float] | None:
    """Resolve USD per 1M token prices from explicit JSON, sibling prices-360.json, or built-ins."""
    if not model:
        return None
    bare = model.split("/")[-1].lower()
    candidates: list[Path] = []
    if prices_path:
        candidates.append(Path(prices_path))
    else:
        default_prices = Path(__file__).resolve().with_name("prices-360.json")
        if default_prices.is_file():
            candidates.append(default_prices)

    # Check built-in exact overrides for models whose exact Harbor/Bailian billing is verified
    # when no explicit --prices file was supplied.
    if not prices_path and bare in BUILTIN_PRICES_USD_PER_M:
        return dict(BUILTIN_PRICES_USD_PER_M[bare])

    for p in candidates:
        if not p.is_file():
            continue
        try:
            table = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        models = table.get("models") or {}
        row = models.get(model)
        if not row and "/" in model:
            row = models.get(model.split("/", 1)[1])
        if not row:
            for k, v in models.items():
                if k.lower() == model.lower() or k.split("/")[-1].lower() == bare:
                    row = v
                    break
        if row:
            rate = float(table.get("usd_per_cny", 1.0)) if table.get("currency") == "CNY" else 1.0
            price = {
                "input": row["input_cny_per_m"] * rate if "input_cny_per_m" in row else float(row["input"]),
                "output": row["output_cny_per_m"] * rate if "output_cny_per_m" in row else float(row["output"]),
            }
            if "cache_read_cny_per_m" in row:
                price["cacheRead"] = row["cache_read_cny_per_m"] * rate
            elif "cacheRead" in row:
                price["cacheRead"] = float(row["cacheRead"])
            else:
                price["cacheRead"] = price["input"] * float(table.get("cache_read_ratio", 1.0))
            return price

    if bare in BUILTIN_PRICES_USD_PER_M:
        return dict(BUILTIN_PRICES_USD_PER_M[bare])
    return None


def build_usage(
    prompt_tokens: int,
    completion_tokens: int,
    cached_tokens: int = 0,
    cache_write_tokens: int = 0,
    reasoning_tokens: int = 0,
    total_tokens: int | None = None,
    cost_usd: float | None = None,
    price: dict[str, float] | None = None,
) -> dict[str, Any] | None:
    if not any((prompt_tokens, completion_tokens, cached_tokens, cache_write_tokens, reasoning_tokens, cost_usd)):
        return None
    prompt = max(0, int(prompt_tokens))
    output = max(0, int(completion_tokens))
    cached = min(max(0, int(cached_tokens)), prompt)
    cache_write = max(0, int(cache_write_tokens))
    reasoning = max(0, int(reasoning_tokens))
    uncached = prompt - cached
    tot = int(total_tokens) if total_tokens is not None and total_tokens > 0 else (prompt + output)

    if price:
        c_in = uncached * price["input"] / 1e6
        c_cache = cached * price.get("cacheRead", price["input"]) / 1e6
        c_out = output * price["output"] / 1e6
        est_total = c_in + c_cache + c_out
        if cost_usd is not None:
            prov_total = float(cost_usd)
            # Keep exact provider total while proportionally allocating component costs.
            if est_total > 0 and abs(est_total - prov_total) > 1e-12:
                scale = prov_total / est_total
                c_in *= scale
                c_cache *= scale
                c_out *= scale
            cost_obj = {
                "input": c_in,
                "output": c_out,
                "cacheRead": c_cache,
                "cacheWrite": 0.0,
                "total": prov_total,
                "totalFromProvider": True,
            }
        else:
            cost_obj = {
                "input": c_in,
                "output": c_out,
                "cacheRead": c_cache,
                "cacheWrite": 0.0,
                "total": est_total,
                "totalFromProvider": False,
            }
    else:
        total_cost = float(cost_usd) if cost_usd is not None else 0.0
        cost_obj = {
            "input": 0.0,
            "output": 0.0,
            "cacheRead": 0.0,
            "cacheWrite": 0.0,
            "total": total_cost,
            "totalFromProvider": cost_usd is not None,
        }

    return {
        "input": uncached,
        "output": output,
        "cacheRead": cached,
        "cacheWrite": cache_write,
        "totalTokens": tot,
        "reasoning": reasoning,
        "cost": cost_obj,
    }


class Writer:
    def __init__(self, digest: bytes):
        self.lines: list[dict[str, Any]] = []
        self.parent: str | None = None
        self.digest = digest
        self.n = 0

    def entry_id(self) -> str:
        self.n += 1
        return hashlib.sha256(self.digest + self.n.to_bytes(4, "big")).hexdigest()[:8]

    def add(self, entry: dict[str, Any], at_ms: int) -> dict[str, Any]:
        eid = self.entry_id()
        entry_type = entry.pop("type")
        line = {"type": entry_type, "id": eid, "parentId": self.parent, "timestamp": iso(at_ms), **entry}
        self.parent = eid
        self.lines.append(line)
        return line


@dataclass
class VerifierSummary:
    verdict: str = "unscored"
    reward: float | None = None
    score: str = ""
    detail: str = ""
    passed: int | None = None
    total: int | None = None
    failed: int | None = None
    families: dict[str, dict[str, int]] = field(default_factory=dict)
    verifier_sec: float | None = None


@dataclass
class TrialMeta:
    trial_dir: Path | None
    source_path: Path
    source_format: str  # "atif" | "codex_jsonl"
    harness: str  # e.g. "harbor-codex" | "harbor-terminus-2"
    task: str
    model: str
    provider: str
    effort: str = ""
    thinking: str = ""
    thinking_pill: str = ""
    cwd: str = "/workspace"
    reward: float | None = None
    score: str = ""
    verdict: str = "unscored"
    detail: str = ""
    verifier: VerifierSummary = field(default_factory=VerifierSummary)
    exit_status: str = "Completed"
    exit_note: str = ""
    started_at_ms: int | None = None
    finished_at_ms: int | None = None
    agent_started_ms: int | None = None
    agent_finished_ms: int | None = None
    phase_timings_sec: dict[str, float] = field(default_factory=dict)
    environment: dict[str, Any] = field(default_factory=dict)
    cost_usd: float | None = None
    api_request_times_msec: list[float] = field(default_factory=list)
    summarization_count: int = 0
    prompt_fallback: str | None = None
    label: str = ""
    base_url: str = ""


def infer_provider(
    model_name: str | None,
    base_url: str | None,
    agent_name: str | None,
    api_key_name: str | None = None,
) -> str:
    url = (base_url or "").lower()
    key = (api_key_name or "").upper()
    if "dashscope.aliyuncs.com" in url or "bailian" in url or key == "DASHSCOPE_API_KEY":
        return "bailian"
    if "360" in url:
        return "360"
    if "paratera" in url or key == "PARATERA_API_KEY":
        return "paratera"
    # Loopback SSE timing proxy (`/trial/<tag>`): infer real upstream provider from key/model before falling back to "local"
    if ("127.0.0.1" in url or "localhost" in url) and "/trial/" in url:
        if key == "ANTHROPIC_API_KEY":
            return "anthropic"
        if key == "OPENAI_API_KEY":
            return "openai"
        if model_name and "/" in model_name:
            return model_name.split("/", 1)[0]
        return "local"
    if "127.0.0.1" in url or "localhost" in url:
        return "local"
    if model_name and "/" in model_name:
        return model_name.split("/", 1)[0]
    if agent_name:
        return agent_name
    return "harbor"


def strip_task_prefix(task_name: str) -> str:
    t = task_name.strip()
    if "/" in t:
        t = t.split("/", 1)[1]
    return t


def parse_verifier_summary(trial_dir: Path | None, reward: float | None, verdict: str, score: str, verifier_sec: float | None) -> VerifierSummary:
    """Extract ONLY sanitized numeric counts & family pass/fail stats from verifier/results.json.

    NEVER reads hidden `tests/` files, case assertions, tracebacks, or verifier stdout logs.
    """
    summary = VerifierSummary(
        verdict=verdict,
        reward=reward,
        score=score,
        verifier_sec=verifier_sec,
    )
    if not trial_dir:
        return summary
    vdir = trial_dir / "verifier"
    if not vdir.is_dir():
        return summary

    for fn in ("results.json", "result.json"):
        fp = vdir / fn
        if not fp.is_file():
            continue
        try:
            obj = json.loads(fp.read_text(encoding="utf-8", errors="replace"))
        except Exception:
            continue
        if not isinstance(obj, dict):
            continue

        counts = obj.get("counts")
        if isinstance(counts, dict):
            p = counts.get("pass", counts.get("passed"))
            t = counts.get("total")
            f = counts.get("fail", counts.get("failed"))
            if isinstance(p, int) and isinstance(t, int) and t > 0:
                summary.passed = p
                summary.total = t
                summary.failed = f if isinstance(f, int) else (t - p)
                summary.detail = f"hidden tests {p}/{t}"
        elif isinstance(obj.get("passed"), int) and isinstance(obj.get("total"), int) and obj["total"] > 0:
            summary.passed = obj["passed"]
            summary.total = obj["total"]
            summary.failed = obj.get("failed") if isinstance(obj.get("failed"), int) else (obj["total"] - obj["passed"])
            summary.detail = f"hidden tests {summary.passed}/{summary.total}"
        elif isinstance(obj.get("cases"), list) and obj["cases"]:
            t = len(obj["cases"])
            p = sum(
                1
                for c in obj["cases"]
                if isinstance(c, dict)
                and (c.get("verdict") == "pass" or c.get("passed") is True or c.get("ok") is True)
            )
            summary.passed = p
            summary.total = t
            summary.failed = t - p
            summary.detail = f"hidden tests {p}/{t}"

        fams = obj.get("families")
        if isinstance(fams, dict):
            clean_fams: dict[str, dict[str, int]] = {}
            for fam_name, fval in sorted(fams.items()):
                if not isinstance(fam_name, str) or not isinstance(fval, dict):
                    continue
                fp_cnt = fval.get("pass", fval.get("passed"))
                ft_cnt = fval.get("total")
                ff_cnt = fval.get("fail", fval.get("failed"))
                if isinstance(fp_cnt, int) and isinstance(ft_cnt, int) and ft_cnt >= 0:
                    clean_fams[fam_name] = {
                        "pass": fp_cnt,
                        "fail": ff_cnt if isinstance(ff_cnt, int) else max(0, ft_cnt - fp_cnt),
                        "total": ft_cnt,
                    }
            summary.families = clean_fams
        break

    return summary


def parse_reward_file(trial_dir: Path) -> float | None:
    rp = trial_dir / "verifier" / "reward.txt"
    if not rp.is_file():
        return None
    try:
        return float(rp.read_text(encoding="utf-8", errors="replace").strip())
    except ValueError:
        return None


def load_trial_meta(
    path: Path,
    *,
    prefer_codex_txt: bool = False,
    task_override: str | None = None,
    model_override: str | None = None,
    provider_override: str | None = None,
    thinking_override: str | None = None,
    cwd_override: str | None = None,
    label: str = "",
) -> TrialMeta:
    """Resolve a Harbor trial directory or direct trajectory file into TrialMeta."""
    trial_dir: Path | None = None
    source_path: Path
    source_format: str

    if path.is_file():
        source_path = path
        if path.parent.name == "agent" and (path.parent.parent / "result.json").is_file():
            trial_dir = path.parent.parent
        elif (path.parent / "result.json").is_file():
            trial_dir = path.parent
        source_format = "atif" if path.suffix == ".json" else "codex_jsonl"
    elif path.is_dir():
        trial_dir = path
        agent_dir = path / "agent"
        traj_p = agent_dir / "trajectory.json"
        codex_p = agent_dir / "codex.txt"
        if prefer_codex_txt and codex_p.is_file():
            source_path = codex_p
            source_format = "codex_jsonl"
        elif traj_p.is_file():
            source_path = traj_p
            source_format = "atif"
        elif codex_p.is_file():
            source_path = codex_p
            source_format = "codex_jsonl"
        else:
            raise FileNotFoundError(f"{path}: no agent/trajectory.json or agent/codex.txt found")
    else:
        raise FileNotFoundError(f"{path}: path does not exist")

    res: dict[str, Any] = {}
    if trial_dir and (trial_dir / "result.json").is_file():
        res = json.loads((trial_dir / "result.json").read_text(encoding="utf-8", errors="replace"))

    cfg = res.get("config") or {}
    cfg_agent = cfg.get("agent") or {}
    cfg_env = cfg.get("environment") or {}
    agent_info = res.get("agent_info") or {}
    agent_result = res.get("agent_result") or {}
    agent_meta = agent_result.get("metadata") or {}
    kwargs = cfg_agent.get("kwargs") or {}

    agent_name = cfg_agent.get("name") or agent_info.get("name") or ""
    model_raw = model_override or cfg_agent.get("model_name") or ""
    base_url = cfg_agent.get("base_url")

    atif_agent: dict[str, Any] = {}
    if source_format == "atif":
        try:
            peek = json.loads(source_path.read_text(encoding="utf-8", errors="replace"))
            atif_agent = peek.get("agent") or {}
            if not agent_name:
                agent_name = atif_agent.get("name") or ""
            if not model_raw:
                model_raw = atif_agent.get("model_name") or ""
        except Exception:
            pass
    elif not agent_name:
        agent_name = "codex"

    harness = f"harbor-{agent_name}" if agent_name else "harbor"
    api_key_name = str(cfg_agent.get("model_api_key_name") or kwargs.get("model_api_key_name") or "")
    provider = provider_override or infer_provider(model_raw, base_url, agent_name, api_key_name=api_key_name)
    bare_model = (model_raw.split("/")[-1] if model_raw else "unknown-model").strip()

    effort = str(kwargs.get("reasoning_effort") or "").strip()
    llm_kw = kwargs.get("llm_call_kwargs") or {}
    eb = llm_kw.get("extra_body") or {}
    thinking = (thinking_override or "").strip()
    if not thinking:
        parts: list[str] = []
        if effort:
            parts.append(f"reasoning_effort={effort}")
        if eb.get("thinking_budget") is not None:
            parts.append(f"thinking_budget={eb['thinking_budget']}")
        if llm_kw.get("max_tokens") is not None:
            parts.append(f"max_tokens={llm_kw['max_tokens']}")
        thinking = "; ".join(parts)

    # Compact pill string for `assistant.thinkingLevel` in ModelCall rows
    if effort:
        thinking_pill = effort
    elif eb.get("thinking_budget") is not None:
        thinking_pill = f"budget:{eb['thinking_budget']}"
    elif thinking_override:
        thinking_pill = thinking_override.strip()
    else:
        thinking_pill = ""

    task_path_raw = ((res.get("task_id") or {}).get("path")) or ((cfg.get("task") or {}).get("path"))
    canonical_dir_task = Path(task_path_raw).name if isinstance(task_path_raw, str) and task_path_raw.strip() else ""
    task = task_override or canonical_dir_task or strip_task_prefix(res.get("task_name") or "")
    if not task and trial_dir:
        task = trial_dir.name.split("__", 1)[0]
    if not task:
        task = source_path.stem

    cwd = cwd_override or ((atif_agent.get("extra") or {}).get("cwd")) or "/workspace"

    # Phase timings
    phase_timings: dict[str, float] = {}
    for pname, key in (
        ("envSetup", "environment_setup"),
        ("agentSetup", "agent_setup"),
        ("agentExecution", "agent_execution"),
        ("verifier", "verifier"),
    ):
        dur = phase_duration_sec(res.get(key))
        if dur is not None:
            phase_timings[pname] = dur
    total_dur = phase_duration_sec(res)
    if total_dur is not None:
        phase_timings["total"] = total_dur

    # Sanitized environment snapshot (no host paths, no credentials)
    env_info: dict[str, Any] = {"cwd": cwd}
    if cfg_env.get("type"):
        env_info["type"] = cfg_env["type"]
    if cfg_env.get("override_cpus") is not None:
        env_info["cpus"] = cfg_env["override_cpus"]
    if cfg_env.get("override_memory_mb") is not None:
        env_info["memoryMb"] = cfg_env["override_memory_mb"]
    if cfg_env.get("override_storage_mb") is not None:
        env_info["storageMb"] = cfg_env["override_storage_mb"]
    if res.get("verifier_environment_mode"):
        env_info["verifierMode"] = res["verifier_environment_mode"]
    if kwargs.get("parser_name"):
        env_info["parser"] = kwargs["parser_name"]
    if atif_agent.get("version"):
        env_info["agentVersion"] = str(atif_agent["version"])

    # Reward / verdict / sanitized numeric verifier summary
    rewards = (res.get("verifier_result") or {}).get("rewards") or {}
    reward: float | None = None
    if isinstance(rewards, dict) and rewards.get("reward") is not None:
        try:
            reward = float(rewards["reward"])
        except (TypeError, ValueError):
            reward = None
    if reward is None and trial_dir:
        reward = parse_reward_file(trial_dir)

    reward_valid = res.get("reward_valid")
    exc = res.get("exception_info") if isinstance(res.get("exception_info"), dict) else None
    exc_type = str(exc.get("exception_type") or "") if exc else ""
    exc_msg = str(exc.get("exception_message") or "") if exc else ""

    if reward is None or reward_valid is False:
        score = ""
        verdict = "unscored"
    elif reward >= 1.0:
        score = "1"
        verdict = "pass"
    elif reward <= 0.0:
        score = "0"
        verdict = "fail"
    else:
        score = f"{reward:.4f}".rstrip("0").rstrip(".")
        verdict = "fail"

    verifier = parse_verifier_summary(trial_dir, reward, verdict, score, phase_timings.get("verifier"))
    detail = verifier.detail
    if not detail and verdict == "unscored" and exc_type:
        detail = exc_type
        verifier.detail = detail

    if exc_type:
        exit_status = exc_type
        exit_note = exc_msg.splitlines()[0][:240] if exc_msg else ""
    else:
        exit_status = "Completed"
        exit_note = ""

    started_at_ms = parse_iso_ms(res.get("started_at"))
    finished_at_ms = parse_iso_ms(res.get("finished_at"))
    ag_exec = res.get("agent_execution") or {}
    agent_started_ms = parse_iso_ms(ag_exec.get("started_at"))
    agent_finished_ms = parse_iso_ms(ag_exec.get("finished_at"))

    cost_usd = agent_result.get("cost_usd")
    cost_val = float(cost_usd) if isinstance(cost_usd, (int, float)) else None

    req_times_raw = agent_meta.get("api_request_times_msec") or []
    req_times = [float(x) for x in req_times_raw if isinstance(x, (int, float))]
    summ_cnt = int(agent_meta.get("summarization_count") or 0)

    # Optionally load public instruction.md for standalone codex.txt (NEVER tests/ or solution/)
    prompt_fallback: str | None = None
    if source_format == "codex_jsonl":
        task_path_str = ((res.get("task_id") or {}).get("path")) or ((cfg.get("task") or {}).get("path"))
        if task_path_str:
            instr = Path(task_path_str) / "instruction.md"
            if instr.is_file():
                try:
                    prompt_fallback = instr.read_text(encoding="utf-8", errors="replace").strip()
                except OSError:
                    pass

    return TrialMeta(
        trial_dir=trial_dir,
        source_path=source_path,
        source_format=source_format,
        harness=harness,
        task=task,
        model=bare_model,
        provider=provider,
        effort=effort,
        thinking=thinking,
        thinking_pill=thinking_pill,
        cwd=cwd,
        reward=reward,
        score=score,
        verdict=verdict,
        detail=detail,
        verifier=verifier,
        exit_status=exit_status,
        exit_note=exit_note,
        started_at_ms=started_at_ms,
        finished_at_ms=finished_at_ms,
        agent_started_ms=agent_started_ms,
        agent_finished_ms=agent_finished_ms,
        phase_timings_sec=phase_timings,
        environment=env_info,
        cost_usd=cost_val,
        api_request_times_msec=req_times,
        summarization_count=summ_cnt,
        prompt_fallback=prompt_fallback,
        label=label,
        base_url=str(base_url or ""),
    )


def discover_trials(paths: list[Path]) -> list[Path]:
    """Expand Harbor job directories into trial directories; pass through trial dirs & direct files."""
    out: list[Path] = []
    for p in paths:
        if p.is_file():
            out.append(p)
            continue
        if not p.is_dir():
            raise FileNotFoundError(f"input path not found: {p}")
        if (p / "agent" / "trajectory.json").is_file() or (p / "agent" / "codex.txt").is_file():
            out.append(p)
            continue
        children = sorted(
            c
            for c in p.iterdir()
            if c.is_dir()
            and ((c / "agent" / "trajectory.json").is_file() or (c / "agent" / "codex.txt").is_file())
        )
        if children:
            out.extend(children)
        else:
            raise FileNotFoundError(
                f"{p}: neither a Harbor trial dir nor a job dir containing trials with agent/trajectory.json or agent/codex.txt"
            )
    return out


# ---------------------------------------------------------------------------
# Codex JS `exec` unpacker, `apply_patch` diff parser & semantic shell mapper
# ---------------------------------------------------------------------------

def _skip_ws(s: str, i: int) -> int:
    n = len(s)
    while i < n and s[i].isspace():
        i += 1
    return i


def _parse_js_string(s: str, i: int) -> tuple[str | None, int]:
    """Parse a JS string literal ('...', \"...\", or `...` without ${} interpolation)."""
    n = len(s)
    if i >= n or s[i] not in ("'", '"', "`"):
        return None, i
    q = s[i]
    i += 1
    out: list[str] = []
    while i < n:
        ch = s[i]
        if ch == "\\" and i + 1 < n:
            nxt = s[i + 1]
            if nxt == "n":
                out.append("\n")
                i += 2
            elif nxt == "r":
                out.append("\r")
                i += 2
            elif nxt == "t":
                out.append("\t")
                i += 2
            elif nxt == "u" and i + 5 < n and all(c in "0123456789abcdefABCDEF" for c in s[i + 2 : i + 6]):
                out.append(chr(int(s[i + 2 : i + 6], 16)))
                i += 6
            elif nxt == "x" and i + 3 < n and all(c in "0123456789abcdefABCDEF" for c in s[i + 2 : i + 4]):
                out.append(chr(int(s[i + 2 : i + 4], 16)))
                i += 4
            elif nxt in ("'", '"', "`", "\\", "$", "/"):
                out.append(nxt)
                i += 2
            else:
                out.append("\\" + nxt)
                i += 2
            continue
        if q == "`" and ch == "$" and i + 1 < n and s[i + 1] == "{":
            # Template interpolation cannot be statically decoded losslessly.
            return None, i
        if ch == q:
            return "".join(out), i + 1
        out.append(ch)
        i += 1
    return None, i


def _find_matching(s: str, i: int, open_ch: str, close_ch: str) -> int | None:
    """Return index of matching close_ch starting from open_ch at s[i], respecting JS strings."""
    n = len(s)
    if i >= n or s[i] != open_ch:
        return None
    depth = 0
    while i < n:
        ch = s[i]
        if ch in ("'", '"', "`"):
            q = ch
            i += 1
            while i < n:
                if s[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if s[i] == q:
                    i += 1
                    break
                i += 1
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return None


def _split_top_level(s: str, sep: str = ",") -> list[str]:
    parts: list[str] = []
    depth = 0
    start = 0
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch in ("'", '"', "`"):
            q = ch
            i += 1
            while i < n:
                if s[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if s[i] == q:
                    i += 1
                    break
                i += 1
            continue
        if ch in "([{":
            depth += 1
        elif ch in ")]}":
            depth -= 1
        elif ch == sep and depth == 0:
            item = s[start:i].strip()
            if item:
                parts.append(item)
            start = i + 1
        i += 1
    tail = s[start:].strip()
    if tail:
        parts.append(tail)
    return parts


def _parse_js_value(s: str, i: int) -> tuple[Any, int, bool]:
    i = _skip_ws(s, i)
    n = len(s)
    if i >= n:
        return None, i, False
    ch = s[i]
    if ch in ("'", '"', "`"):
        val, j = _parse_js_string(s, i)
        return val, j, val is not None
    if ch == "{":
        end = _find_matching(s, i, "{", "}")
        if end is None:
            return None, i, False
        inner = s[i + 1 : end].strip()
        obj: dict[str, Any] = {}
        if inner:
            for item in _split_top_level(inner, ","):
                # Split key: value at top-level ':'
                colon = None
                j = 0
                while j < len(item):
                    c = item[j]
                    if c in ("'", '"', "`"):
                        _, j = _parse_js_string(item, j)
                        continue
                    if c == ":":
                        colon = j
                        break
                    j += 1
                if colon is None:
                    return None, i, False
                raw_k = item[:colon].strip()
                if raw_k and raw_k[0] in ("'", '"', "`"):
                    k, _ = _parse_js_string(raw_k, 0)
                    if k is None:
                        return None, i, False
                else:
                    if not re.match(r"^[A-Za-z_$][A-Za-z0-9_$]*$", raw_k):
                        return None, i, False
                    k = raw_k
                v, _, ok = _parse_js_value(item, colon + 1)
                if not ok:
                    return None, i, False
                obj[k] = v
        return obj, end + 1, True
    if ch == "[":
        end = _find_matching(s, i, "[", "]")
        if end is None:
            return None, i, False
        inner = s[i + 1 : end].strip()
        arr: list[Any] = []
        if inner:
            for item in _split_top_level(inner, ","):
                v, _, ok = _parse_js_value(item, 0)
                if not ok:
                    return None, i, False
                arr.append(v)
        return arr, end + 1, True
    m_num = re.match(r"-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?", s[i:])
    if m_num:
        raw_num = m_num.group(0)
        val_num: Any = float(raw_num) if ("." in raw_num or "e" in raw_num.lower()) else int(raw_num)
        return val_num, i + len(raw_num), True
    for kw, pyv in (("true", True), ("false", False), ("null", None)):
        if s.startswith(kw, i) and (i + len(kw) == n or not (s[i + len(kw)].isalnum() or s[i + len(kw)] == "_")):
            return pyv, i + len(kw), True
    return None, i, False


def parse_codex_js_calls(code: str) -> tuple[bool, bool, list[tuple[str, Any]]] | None:
    """Parse Codex's `text(await tools.X(...))`, `text((await tools.X(...)).output)`,
    or `text(await Promise.all[Settled]([...]))`.

    Returns `(is_batch, unwrapped_output_prop, [(fn_name, arg_value), ...])` or `None` if arbitrary JS.
    """
    s = code.strip().rstrip(";").strip()
    if s.startswith("text("):
        end = _find_matching(s, 4, "(", ")")
        if end != len(s) - 1:
            return None
        s = s[5:end].strip()

    unwrapped_output = False
    if s.endswith(".output") and s.startswith("("):
        p_end = _find_matching(s, 0, "(", ")")
        if p_end == len(s) - len(".output") - 1:
            s = s[1:p_end].strip()
            unwrapped_output = True

    if s.startswith("await "):
        s = s[6:].strip()

    def parse_single_tool(expr: str) -> tuple[str, Any] | None:
        m = re.match(r"^(?:await\s+)?tools\.([A-Za-z0-9_]+)\s*\(", expr.strip())
        if not m:
            return None
        fn = m.group(1)
        open_idx = expr.find("(", m.start())
        close_idx = _find_matching(expr, open_idx, "(", ")")
        if close_idx != len(expr.strip()) - 1:
            return None
        arg_str = expr[open_idx + 1 : close_idx].strip()
        if not arg_str:
            return fn, {}
        val, j, ok = _parse_js_value(arg_str, 0)
        if not ok or _skip_ws(arg_str, j) != len(arg_str):
            return None
        return fn, val

    for prom_fn in ("Promise.allSettled(", "Promise.all("):
        if s.startswith(prom_fn):
            p_open = s.find("(")
            p_end = _find_matching(s, p_open, "(", ")")
            if p_end != len(s) - 1:
                return None
            arr_str = s[p_open + 1 : p_end].strip()
            if not (arr_str.startswith("[") and _find_matching(arr_str, 0, "[", "]") == len(arr_str) - 1):
                return None
            items = _split_top_level(arr_str[1:-1], ",")
            if not items:
                return None
            parsed: list[tuple[str, Any]] = []
            for it in items:
                one = parse_single_tool(it)
                if one is None:
                    return None
                parsed.append(one)
            return True, unwrapped_output, parsed

    one = parse_single_tool(s)
    if one is None:
        return None
    return False, unwrapped_output, [one]


def parse_apply_patch(patch_text: str) -> list[tuple[str, dict[str, Any]]]:
    """Convert Codex `*** Begin Patch` text into native pi `edit` / `write` / `apply_patch` tool calls."""
    lines = patch_text.splitlines()
    ops: list[tuple[str, dict[str, Any]]] = []
    i = 0
    n = len(lines)
    while i < n:
        ln = lines[i]
        if ln.startswith("*** Update File: "):
            path = ln[len("*** Update File: ") :].strip()
            i += 1
            if i < n and lines[i].startswith("*** Move to: "):
                i += 1
            edits: list[dict[str, str]] = []
            cur_old: list[str] = []
            cur_new: list[str] = []
            in_hunk = False

            def flush_hunk() -> None:
                nonlocal in_hunk
                if in_hunk and (cur_old or cur_new):
                    edits.append({"oldText": "\n".join(cur_old), "newText": "\n".join(cur_new)})
                cur_old.clear()
                cur_new.clear()
                in_hunk = False

            while i < n and not lines[i].startswith("*** "):
                hl = lines[i]
                if hl.startswith("@@"):
                    flush_hunk()
                    in_hunk = True
                elif in_hunk:
                    if hl.startswith("+"):
                        cur_new.append(hl[1:])
                    elif hl.startswith("-"):
                        cur_old.append(hl[1:])
                    elif hl.startswith(" "):
                        cur_old.append(hl[1:])
                        cur_new.append(hl[1:])
                    elif hl == "":
                        cur_old.append("")
                        cur_new.append("")
                i += 1
            flush_hunk()
            if edits:
                ops.append(("edit", {"path": path, "edits": edits}))
            else:
                ops.append(("apply_patch", {"path": path, "patch": patch_text}))
            continue

        if ln.startswith("*** Add File: "):
            path = ln[len("*** Add File: ") :].strip()
            i += 1
            body: list[str] = []
            while i < n and not lines[i].startswith("*** "):
                hl = lines[i]
                body.append(hl[1:] if hl.startswith("+") else hl)
                i += 1
            ops.append(("write", {"path": path, "content": "\n".join(body) + ("\n" if body else "")}))
            continue

        if ln.startswith("*** Delete File: "):
            path = ln[len("*** Delete File: ") :].strip()
            i += 1
            ops.append(("apply_patch", {"path": path, "kind": "delete"}))
            continue

        i += 1

    return ops or [("apply_patch", {"patch": patch_text})]


def unwrap_bash_lc(cmd: str) -> str:
    """Unwrap `/bin/bash -lc '...'` (emitted by codex.txt) to the inner command string."""
    s = cmd.strip()
    for prefix in ("/bin/bash -lc ", "bash -lc ", "/bin/sh -c "):
        if s.startswith(prefix):
            rest = s[len(prefix) :].strip()
            try:
                toks = shlex.split(rest)
                if len(toks) == 1:
                    return toks[0]
            except ValueError:
                pass
    return cmd


def classify_shell_command(
    cmd: str, *, allow_read: bool = True, exit_code: int | None = 0
) -> tuple[str, dict[str, Any]]:
    """Map clean, unambiguous shell commands to semantic pi tools (`read`/`write`/`ls`/`grep`/`find`/`bash`)."""
    s = cmd.strip()
    if not s:
        return "bash", {"command": cmd}

    # Pure single-file heredoc write: `cat > path <<'EOF'\n...\nEOF`
    if exit_code in (0, None):
        m_hd = HEREDOC_WRITE_RE.match(s)
        if m_hd:
            delim = m_hd.group("d1") or m_hd.group("d2")
            path = m_hd.group("p1") or m_hd.group("p2")
            if delim and path and m_hd.group("end") == delim:
                return "write", {"path": path, "content": m_hd.group("body") + "\n"}

    # Only reclassify read-only utilities when there are no shell metacharacters / pipes / chains.
    if SHELL_META_RE.search(s):
        return "bash", {"command": cmd}

    try:
        toks = shlex.split(s)
    except ValueError:
        return "bash", {"command": cmd}
    if not toks:
        return "bash", {"command": cmd}

    prog = toks[0]

    if allow_read and exit_code in (0, None):
        if prog == "cat" and len(toks) == 2 and not toks[1].startswith("-"):
            return "read", {"path": toks[1]}
        if prog == "nl" and len(toks) == 3 and toks[1] in ("-ba", "-b") and not toks[2].startswith("-"):
            return "read", {"path": toks[2]}
        if prog == "head":
            if len(toks) == 4 and toks[1] == "-n" and toks[2].isdigit() and not toks[3].startswith("-"):
                return "read", {"path": toks[3], "offset": 1, "limit": int(toks[2])}
            if len(toks) == 3 and re.match(r"^-\d+$", toks[1]) and not toks[2].startswith("-"):
                return "read", {"path": toks[2], "offset": 1, "limit": int(toks[1][1:])}
            if len(toks) == 2 and not toks[1].startswith("-"):
                return "read", {"path": toks[1], "offset": 1, "limit": 10}
        if prog == "sed" and len(toks) == 4 and toks[1] == "-n" and not toks[3].startswith("-"):
            m_sed = SED_RANGE_RE.match(toks[2])
            if m_sed:
                a = int(m_sed.group(1))
                b = int(m_sed.group(2)) if m_sed.group(2) else a
                if b >= a >= 1:
                    return "read", {"path": toks[3], "offset": a, "limit": b - a + 1}

    if prog == "ls" and exit_code in (0, None):
        non_flags = [t for t in toks[1:] if not t.startswith("-")]
        if len(non_flags) <= 1:
            return "ls", {"path": non_flags[0] if non_flags else "."}

    if prog in ("rg", "grep"):
        non_flags = [t for t in toks[1:] if not t.startswith("-")]
        if 1 <= len(non_flags) <= 2:
            args: dict[str, Any] = {"pattern": non_flags[0]}
            if len(non_flags) == 2:
                args["path"] = non_flags[1]
            return "grep", args

    if prog == "find" and len(toks) >= 2:
        target = toks[1] if not toks[1].startswith("-") else "."
        pat = None
        for idx, t in enumerate(toks):
            if t in ("-name", "-iname") and idx + 1 < len(toks):
                pat = toks[idx + 1]
                break
        args = {"path": target}
        if pat:
            args["pattern"] = pat
        return "find", args

    return "bash", {"command": cmd}


def parse_codex_exec_observation(text: str) -> tuple[bool, int | None, Any | None]:
    """Extract (is_error, wall_time_ms, parsed_json_payload_or_None) from Codex ATIF `exec` obs."""
    wall_ms: int | None = None
    m = WALL_TIME_RE.search(text)
    if m:
        wall_ms = int(round(float(m.group(1)) * 1000))
    stripped = text.lstrip()
    if stripped.startswith("Script failed") or "\nScript error:\n" in text:
        return True, wall_ms, None

    marker = "\nOutput:\n"
    idx = text.find(marker)
    parsed: Any = None
    if idx >= 0:
        payload = text[idx + len(marker) :].strip()
        if payload.startswith("[") or payload.startswith("{") or payload.startswith('"'):
            try:
                parsed = json.loads(payload)
            except json.JSONDecodeError:
                parsed = None

    if parsed is not None:
        items = parsed if isinstance(parsed, list) else [parsed]
        for it in items:
            if not isinstance(it, dict):
                continue
            if it.get("status") == "rejected":
                return True, wall_ms, parsed
            val = it.get("value") if isinstance(it.get("value"), dict) else it
            rc = val.get("exit_code")
            if isinstance(rc, int) and rc != 0:
                return True, wall_ms, parsed
    return False, wall_ms, parsed


def unpack_codex_exec_call(
    base_cid: str, code: str, obs_text: str
) -> list[tuple[str, str, dict[str, Any], str, bool, int | None]] | None:
    """Unpack Codex ATIF `exec` into native pi tool calls + paired outputs.

    Returns list of `(call_id, tool_name, arguments, result_text, is_error, duration_ms)` or `None`
    to fall back losslessly to `codemode`.
    """
    parsed_js = parse_codex_js_calls(code)
    if parsed_js is None:
        return None
    is_batch, unwrapped_output, js_calls = parsed_js
    is_err_overall, wall_ms_overall, payload = parse_codex_exec_observation(obs_text)

    # Match observation payload entries to JS calls.
    if is_batch:
        if unwrapped_output or not isinstance(payload, list) or len(payload) != len(js_calls):
            return None
        raw_results = payload
    else:
        if len(js_calls) != 1:
            return None
        if unwrapped_output and not is_err_overall:
            marker = "\nOutput:\n"
            idx_m = obs_text.find(marker)
            raw_out = obs_text[idx_m + len(marker) :].lstrip("\n") if idx_m >= 0 else obs_text
            raw_results = [{"status": "fulfilled", "value": {"exit_code": 0, "output": raw_out}}]
        elif payload is not None:
            raw_results = [{"status": "fulfilled", "value": payload}]
        elif is_err_overall:
            err_body = obs_text.split("Script error:\n", 1)[-1].strip() if "Script error:\n" in obs_text else obs_text
            raw_results = [{"status": "rejected", "reason": err_body}]
        else:
            return None

    unpacked: list[tuple[str, str, dict[str, Any], str, bool, int | None]] = []

    for idx, ((fn, arg), res_item) in enumerate(zip(js_calls, raw_results)):
        cid = base_cid if len(js_calls) == 1 else f"{base_cid}_{idx + 1}"
        rejected = isinstance(res_item, dict) and res_item.get("status") == "rejected"
        val = res_item.get("value") if isinstance(res_item, dict) and "value" in res_item else res_item
        reason = res_item.get("reason") if isinstance(res_item, dict) else None

        if fn == "exec_command" and isinstance(arg, dict) and isinstance(arg.get("cmd"), str):
            cmd = arg["cmd"]
            if rejected:
                unpacked.append((cid, "bash", {"command": cmd}, text_of(reason or "exec_command rejected"), True, wall_ms_overall))
                continue
            if not isinstance(val, dict):
                return None
            rc = val.get("exit_code")
            out_s = str(val.get("output") or "")
            wt = val.get("wall_time_seconds")
            dur = int(round(float(wt) * 1000)) if isinstance(wt, (int, float)) else wall_ms_overall
            tname, targs = classify_shell_command(cmd, allow_read=True, exit_code=rc if isinstance(rc, int) else 0)
            is_err = isinstance(rc, int) and rc != 0
            if tname == "bash" and is_err:
                out_s = f"{out_s}\n\nCommand exited with code {rc}".lstrip()
            unpacked.append((cid, tname, targs, out_s, is_err, dur))
            continue

        if fn == "apply_patch" and isinstance(arg, str):
            ops = parse_apply_patch(arg)
            res_text = text_of(reason) if rejected else (text_of(val) if val not in ({}, None, "") else "Patch applied successfully.")
            for op_i, (op_name, op_args) in enumerate(ops):
                op_cid = cid if len(ops) == 1 else f"{cid}_f{op_i + 1}"
                unpacked.append((op_cid, op_name, op_args, res_text, rejected, wall_ms_overall))
            continue

        if fn == "write_stdin" and isinstance(arg, dict):
            if rejected:
                unpacked.append((cid, "write_stdin", arg, text_of(reason or "write_stdin rejected"), True, wall_ms_overall))
                continue
            if not isinstance(val, dict):
                return None
            rc = val.get("exit_code")
            out_s = str(val.get("output") or "")
            wt = val.get("wall_time_seconds")
            dur = int(round(float(wt) * 1000)) if isinstance(wt, (int, float)) else wall_ms_overall
            is_err = isinstance(rc, int) and rc != 0
            if is_err:
                out_s = f"{out_s}\n\nCommand exited with code {rc}".lstrip()
            unpacked.append((cid, "write_stdin", arg, out_s, is_err, dur))
            continue

        if fn == "clock__curr_time":
            out_s = text_of(reason) if rejected else text_of(val)
            unpacked.append((cid, "clock", {}, out_s, rejected, wall_ms_overall))
            continue

        return None

    return unpacked


def parse_generic_tool_observation(text: str, tool_name: str) -> tuple[str, bool, int | None]:
    """Return (formatted_text, is_error, wall_time_ms) for a tool observation."""
    if tool_name in ("codemode", "exec", "wait"):
        is_err, wall_ms, _ = parse_codex_exec_observation(text)
        return text, is_err, wall_ms

    rc_match = RETURNCODE_RE.search(text)
    if rc_match:
        rc = int(rc_match.group(1))
        out_match = OUTPUT_RE.search(text)
        body = out_match.group(1) if out_match else text
        if rc != 0:
            body = f"{body}\n\nCommand exited with code {rc}".lstrip()
        return body, rc != 0, None

    exit_match = EXIT_CODE_LINE_RE.search(text)
    if exit_match:
        rc = int(exit_match.group(1))
        return text, rc != 0, None

    return text, False, None


def normalize_atif_tool_call(tc: dict[str, Any], idx: int) -> tuple[str, str, dict[str, Any]]:
    """Map a non-Codex-exec ATIF tool_call dict to pi (call_id, tool_name, arguments)."""
    cid = str(tc.get("tool_call_id") or f"harbor_call_{idx}")
    fn = str(tc.get("function_name") or "bash")
    raw_args = tc.get("arguments")
    if isinstance(raw_args, str):
        try:
            args = json.loads(raw_args)
        except json.JSONDecodeError:
            args = {"raw": raw_args}
    elif isinstance(raw_args, dict):
        args = dict(raw_args)
    elif raw_args is None:
        args = {}
    else:
        args = {"value": raw_args}

    if fn == "bash_command":
        ks = str(args.get("keystrokes") or "")
        cmd = ks.rstrip("\r\n")
        if not cmd and ks:
            cmd = repr(ks)
        # Map unambiguous file writes / directory/search commands for Terminus-2 while keeping
        # tmux pane reads as `bash` (since pane output includes shell prompts).
        tname, targs = classify_shell_command(cmd, allow_read=False, exit_code=0)
        dur = args.get("duration")
        if tname == "bash" and isinstance(dur, (int, float)) and dur not in (0, 0.1):
            targs["waitSec"] = dur
        return cid, tname, targs

    if fn == "exec" and "input" in args:
        return cid, "codemode", {"code": str(args["input"])}

    if fn in ("exec_command", "shell", "shell_command", "bash"):
        cmd = str(args.get("command") or args.get("cmd") or "")
        tname, targs = classify_shell_command(cmd, allow_read=True, exit_code=0)
        return cid, tname, targs

    return cid, fn, args


# ---------------------------------------------------------------------------
# Custom Harbor metadata & verifier summary helpers (pika v0.19.0 turn-safe!)
# ---------------------------------------------------------------------------

def emit_pre_turn_custom_entries(w: Writer, meta: TrialMeta, at_ms: int) -> None:
    """Emit structured `harbor.meta` and `harbor.environment` as `type: "custom"` (never starts a turn)."""
    meta_data: dict[str, Any] = {
        "harness": meta.harness,
        "translatorVersion": TRANSLATOR_VERSION,
        "task": meta.task,
        "model": meta.model,
        "provider": meta.provider,
    }
    if meta.effort:
        meta_data["effort"] = meta.effort
    if meta.thinking:
        meta_data["thinking"] = meta.thinking
    if meta.phase_timings_sec:
        meta_data["phaseTimingsSec"] = meta.phase_timings_sec
    w.add({"type": "custom", "customType": "harbor.meta", "data": meta_data}, at_ms)

    if meta.environment:
        w.add({"type": "custom", "customType": "harbor.environment", "data": meta.environment}, at_ms)


def emit_inline_custom_message(
    w: Writer,
    *,
    custom_type: str,
    content: str,
    at_ms: int,
    details: dict[str, Any] | None = None,
    display: bool = True,
) -> None:
    """Emit a turn-safe inline extension message (`type: "message"`, `message.role: "custom"`).

    In pika v0.19.0 this renders visibly inline as Markdown without ever creating a spurious empty turn.
    """
    msg: dict[str, Any] = {
        "role": "custom",
        "customType": custom_type,
        "content": content,
        "display": display,
        "timestamp": at_ms,
    }
    if details:
        msg["details"] = details
    w.add({"type": "message", "message": msg}, at_ms)


def format_verifier_markdown(v: VerifierSummary) -> str:
    label = {"pass": "Passed", "fail": "Failed", "unscored": "Unscored"}.get(v.verdict, v.verdict)
    parts = [f"**Harbor Verifier:** {label}"]
    if v.passed is not None and v.total is not None:
        parts.append(f"({v.passed}/{v.total} hidden tests passed)")
    elif v.detail:
        parts.append(f"({v.detail})")
    if v.verifier_sec is not None:
        parts.append(f"· {v.verifier_sec:.1f}s")
    lines = [" ".join(parts)]
    if v.families:
        lines.append("")
        lines.append("| Test Family | Pass | Fail | Total |")
        lines.append("| --- | ---: | ---: | ---: |")
        for fam, stats in sorted(v.families.items()):
            lines.append(f"| `{fam}` | {stats['pass']} | {stats['fail']} | {stats['total']} |")
    return "\n".join(lines)


def emit_post_run_entries(
    w: Writer,
    meta: TrialMeta,
    *,
    exit_status: str,
    exit_note: str,
    end_ms: int,
    include_verifier_summary: bool = True,
) -> None:
    exit_text = f"**Agent exited:** `{exit_status}`" + (f" — {exit_note}" if exit_note else "")
    exit_details: dict[str, Any] = {"exit_status": exit_status, "harness": meta.harness}
    if meta.phase_timings_sec:
        exit_details["phaseTimingsSec"] = meta.phase_timings_sec
    emit_inline_custom_message(
        w,
        custom_type="harbor.exit",
        content=exit_text,
        details=exit_details,
        at_ms=end_ms,
        display=True,
    )

    if include_verifier_summary and (
        meta.verifier.reward is not None or meta.verifier.total is not None or meta.verifier.families
    ):
        v = meta.verifier
        v_details: dict[str, Any] = {"verdict": v.verdict}
        if v.reward is not None:
            v_details["reward"] = v.reward
        if v.passed is not None and v.total is not None:
            v_details["passed"] = v.passed
            v_details["failed"] = v.failed
            v_details["total"] = v.total
        if v.families:
            v_details["families"] = v.families
        if v.verifier_sec is not None:
            v_details["verifierSec"] = v.verifier_sec
        emit_inline_custom_message(
            w,
            custom_type="harbor.verifier_summary",
            content=format_verifier_markdown(v),
            details=v_details,
            at_ms=end_ms,
            display=True,
        )


# ---------------------------------------------------------------------------
# ATIF v1.x translator (Codex ATIF + Terminus-2 ATIF + generic ATIF)
# ---------------------------------------------------------------------------

def translate_atif(
    traj: dict[str, Any],
    meta: TrialMeta,
    *,
    name: str,
    source_bytes: bytes,
    fallback_end_ms: int,
    price: dict[str, float] | None = None,
    include_verifier_summary: bool = True,
    sse_timings: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    steps = traj.get("steps")
    if not isinstance(steps, list) or not steps:
        raise ValueError("ATIF trajectory has no steps")

    raw_ok_timings = [r for r in (sse_timings or []) if r.get("status") == 200 and isinstance(r.get("sentAt"), int)]
    err_timings = [r for r in (sse_timings or []) if r.get("status") != 200 and isinstance(r.get("sentAt"), int)]
    err_cursor = 0

    agent_steps_only = [s for s in steps if s.get("source") == "agent"]
    if raw_ok_timings and len(raw_ok_timings) != len(agent_steps_only):
        # When overlapping reruns share a single timing.jsonl file, align each agent step by
        # exact (prompt_tokens, completion_tokens) usage and monotonic endAt/timestamp proximity.
        aligned: list[dict[str, Any] | None] = []
        used_idx: set[int] = set()
        last_sent = -1
        for s in agent_steps_only:
            m = s.get("metrics") or {}
            pt, ct = m.get("prompt_tokens"), m.get("completion_tokens")
            sts = parse_iso_ms(s.get("timestamp"))
            pick_i: int | None = None
            best_score: tuple[int, int] | None = None
            if pt is not None and ct is not None:
                for idx, r in enumerate(raw_ok_timings):
                    if idx in used_idx:
                        continue
                    u = r.get("usage") or {}
                    if u.get("prompt_tokens") == pt and u.get("completion_tokens") == ct:
                        sent = int(r["sentAt"])
                        mono_pen = 0 if sent >= last_sent else 1
                        end_ref = int(r.get("endAt") or sent)
                        diff = abs(end_ref - sts) if sts is not None else idx
                        sc = (mono_pen, diff)
                        if best_score is None or sc < best_score:
                            best_score = sc
                            pick_i = idx
            if pick_i is None and sts is not None:
                best_diff = 5_000
                for idx, r in enumerate(raw_ok_timings):
                    if idx in used_idx:
                        continue
                    sent = int(r["sentAt"])
                    if sent < last_sent:
                        continue
                    end_ref = int(r.get("endAt") or sent)
                    diff = abs(end_ref - sts)
                    if diff < best_diff:
                        best_diff = diff
                        pick_i = idx
            if pick_i is not None:
                used_idx.add(pick_i)
                last_sent = max(last_sent, int(raw_ok_timings[pick_i]["sentAt"]))
                aligned.append(raw_ok_timings[pick_i])
            else:
                aligned.append(None)
        ok_timings: list[dict[str, Any] | None] = aligned
    else:
        ok_timings = list(raw_ok_timings)

    stamps = [parse_iso_ms(s.get("timestamp")) for s in steps]
    known = [t for t in stamps if t is not None]
    first_ok_sent = next((int(r["sentAt"]) for r in ok_timings if r is not None), None)
    if first_ok_sent is not None:
        known.append(first_ok_sent)
    if err_timings:
        known.append(int(err_timings[0]["sentAt"]))
    timed = bool(known)
    if timed:
        first_ts = min(known)
        start_ms = first_ts - 1000
    else:
        start_ms = fallback_end_ms - 1000 * (len(steps) + 2)

    digest = hashlib.sha256(
        source_bytes
        + json.dumps(
            [TRANSLATOR_VERSION, meta.harness, name, meta.provider, meta.model, meta.cwd]
        ).encode("utf-8")
    ).digest()
    sid = uuid7_like(start_ms, digest)

    w = Writer(digest)
    w.lines.append(
        {"type": "session", "version": 3, "id": sid, "timestamp": iso(start_ms), "cwd": meta.cwd}
    )
    w.add({"type": "session_info", "name": name}, start_ms)
    w.add({"type": "model_change", "provider": meta.provider, "modelId": meta.model}, start_ms)
    if meta.thinking:
        w.add({"type": "thinking_level_change", "thinkingLevel": meta.thinking}, start_ms)
    emit_pre_turn_custom_entries(w, meta, start_ms)

    first_agent_idx = next((i for i, s in enumerate(steps) if s.get("source") == "agent"), len(steps))
    pre_agent_users = [i for i in range(first_agent_idx) if steps[i].get("source") == "user"]

    agent_step_count = sum(1 for s in steps if s.get("source") == "agent")
    use_req_times = (
        bool(meta.api_request_times_msec)
        and meta.summarization_count == 0
        and len(meta.api_request_times_msec) in (agent_step_count, agent_step_count + 1)
    )

    clock = start_ms
    seen_prompt = False
    call_counter = 0
    agent_idx = 0
    prev_prompt_tokens = 0

    for i, step in enumerate(steps):
        src = step.get("source")
        t = stamps[i] if timed else start_ms + 1000 * (i + 1)
        if t is None:
            t = clock
        t = max(t, clock)

        if src == "system":
            w.add(
                {"type": "message", "message": {"role": "system", "content": text_of(step.get("message"))}},
                t,
            )
            clock = t
            continue

        if src == "user":
            content = text_of(step.get("message"))
            if (
                not seen_prompt
                and len(pre_agent_users) > 1
                and i == pre_agent_users[0]
                and ENV_CTX_RE.match(content)
            ):
                w.add({"type": "message", "message": {"role": "system", "content": content}}, t)
                clock = t
                continue
            if not seen_prompt:
                seen_prompt = True
                w.add(
                    {
                        "type": "message",
                        "message": {
                            "role": "user",
                            "content": [{"type": "text", "text": content}],
                            "timestamp": t,
                        },
                    },
                    t,
                )
            else:
                # Detect Terminus-2 context summarization / compaction handoff if marked
                if step.get("is_copied_context") or "summarized previous" in content.lower():
                    w.add(
                        {
                            "type": "compaction",
                            "summary": content[:4000],
                            **({"tokensBefore": prev_prompt_tokens} if prev_prompt_tokens else {}),
                        },
                        t,
                    )
                else:
                    emit_inline_custom_message(
                        w, custom_type="harbor.feedback", content=content, at_ms=t, display=True
                    )
            clock = t
            continue

        if src == "agent":
            blocks: list[dict[str, Any]] = []
            reasoning = step.get("reasoning_content")
            if reasoning and text_of(reasoning).strip():
                blocks.append({"type": "thinking", "thinking": text_of(reasoning)})
            msg_text = text_of(step.get("message"))
            if msg_text.strip():
                blocks.append({"type": "text", "text": msg_text})

            raw_tcs = [tc for tc in (step.get("tool_calls") or []) if isinstance(tc, dict)]
            obs_results = [r for r in (((step.get("observation") or {}).get("results")) or []) if isinstance(r, dict)]

            # Build structured tool calls + paired tool results (unpacking Codex `exec` calls cleanly!).
            paired_results: list[tuple[str, str, str, bool, int | None]] = []
            unpacked_any_codex = False
            max_wall_ms = 0

            obs_by_id: dict[str, str] = {}
            untagged_obs: list[str] = []
            for r in obs_results:
                scid = r.get("source_call_id")
                txt = text_of(r.get("content"))
                if scid:
                    obs_by_id[str(scid)] = txt
                else:
                    untagged_obs.append(txt)

            norm_calls_remaining: list[tuple[str, str]] = []
            for tc in raw_tcs:
                fn = str(tc.get("function_name") or "bash")
                raw_args = tc.get("arguments")
                base_cid = str(tc.get("tool_call_id") or f"harbor_call_{call_counter + 1}")
                if (
                    fn == "exec"
                    and isinstance(raw_args, dict)
                    and isinstance(raw_args.get("input"), str)
                    and base_cid in obs_by_id
                ):
                    unpacked = unpack_codex_exec_call(base_cid, raw_args["input"], obs_by_id[base_cid])
                    if unpacked is not None:
                        unpacked_any_codex = True
                        for ucid, utname, utargs, uout, uerr, udur in unpacked:
                            call_counter += 1
                            blocks.append({"type": "toolCall", "id": ucid, "name": utname, "arguments": utargs})
                            paired_results.append((ucid, utname, uout, uerr, udur))
                            if udur is not None and udur > max_wall_ms:
                                max_wall_ms = udur
                        continue

                call_counter += 1
                cid, tname, targs = normalize_atif_tool_call(tc, call_counter)
                blocks.append({"type": "toolCall", "id": cid, "name": tname, "arguments": targs})
                norm_calls_remaining.append((cid, tname))

            for call_idx, (cid, tname) in enumerate(norm_calls_remaining):
                is_last = call_idx == len(norm_calls_remaining) - 1
                if cid in obs_by_id:
                    body, is_err, wall_ms = parse_generic_tool_observation(obs_by_id[cid], tname)
                elif is_last and untagged_obs:
                    combined = "\n\n".join(untagged_obs)
                    body, is_err, wall_ms = parse_generic_tool_observation(combined, tname)
                elif untagged_obs:
                    body, is_err, wall_ms = "(executed in batched terminal turn; see final command output)", False, 0
                else:
                    body, is_err, wall_ms = "", False, None
                if wall_ms is not None and wall_ms > max_wall_ms:
                    max_wall_ms = wall_ms
                paired_results.append((cid, tname, body, is_err, wall_ms))

            has_tool_calls = bool(paired_results)
            if not has_tool_calls and not raw_tcs:
                # Check if raw observations carry wall time
                pass

            # Emit any failed/retried upstream HTTP attempts logged by the SSE timing proxy before this call
            ok_t = ok_timings[agent_idx] if agent_idx < len(ok_timings) else None
            if ok_t is not None:
                while err_cursor < len(err_timings) and int(err_timings[err_cursor]["sentAt"]) < int(ok_t["sentAt"]):
                    er = err_timings[err_cursor]
                    err_cursor += 1
                    es = max(clock, int(er["sentAt"]))
                    ee = max(es, int(er.get("endAt") or es))
                    err_msg = {
                        "role": "assistant",
                        "content": [],
                        "api": "openai-completions",
                        "provider": meta.provider,
                        "model": str(er.get("model") or meta.model).split("/")[-1],
                        "stopReason": "error",
                        "errorMessage": f"HTTP {er.get('status')}: {str(er.get('error') or 'upstream error')[:400]}",
                        "timestamp": es,
                        "durationMs": max(0, ee - es),
                    }
                    w.add({"type": "message", "message": err_msg}, ee)
                    clock = max(clock, ee)

            # Monotonic LLM start/end vs tool completion timestamps
            llm_start = clock
            if ok_t is not None and isinstance(ok_t.get("sentAt"), int) and isinstance(ok_t.get("endAt"), int):
                llm_start = max(clock, int(ok_t["sentAt"]))
                llm_end = max(llm_start, int(ok_t["endAt"]))
                llm_dur: int | None = max(0, llm_end - llm_start)
            elif use_req_times and agent_idx < len(meta.api_request_times_msec):
                req_ms = max(0, int(round(meta.api_request_times_msec[agent_idx])))
                llm_end = min(t, llm_start + req_ms) if timed else llm_start + req_ms
                llm_dur = max(0, llm_end - llm_start)
            elif timed and has_tool_calls and max_wall_ms > 0:
                llm_end = max(llm_start, t - max_wall_ms)
                llm_dur = max(0, llm_end - llm_start)
            elif timed:
                llm_end = t
                llm_dur = max(0, t - llm_start) if clock > start_ms else None
            else:
                llm_end = t
                llm_dur = None

            step_model = str(step.get("model_name") or meta.model).split("/")[-1]
            met = step.get("metrics") if isinstance(step.get("metrics"), dict) else {}
            met_extra = met.get("extra") if isinstance(met.get("extra"), dict) else {}
            sse_usage = (ok_t.get("usage") if isinstance(ok_t, dict) else None) or {}
            ptok = int(met.get("prompt_tokens") or sse_usage.get("prompt_tokens") or 0)
            if ptok > 0:
                prev_prompt_tokens = ptok

            ctok_cached = int(
                met.get("cached_tokens")
                or (sse_usage.get("prompt_tokens_details") or {}).get("cached_tokens")
                or sse_usage.get("prompt_cache_hit_tokens")
                or 0
            )
            rtok = int(
                met_extra.get("reasoning_output_tokens")
                or (sse_usage.get("completion_tokens_details") or {}).get("reasoning_tokens")
                or 0
            )
            usage = build_usage(
                prompt_tokens=ptok,
                completion_tokens=int(met.get("completion_tokens") or sse_usage.get("completion_tokens") or 0),
                cached_tokens=ctok_cached,
                cache_write_tokens=int(met_extra.get("cache_write_input_tokens") or 0),
                reasoning_tokens=rtok,
                total_tokens=met_extra.get("total_tokens") or sse_usage.get("total_tokens"),
                cost_usd=met.get("cost_usd"),
                price=price,
            )

            asst_msg: dict[str, Any] = {
                "role": "assistant",
                "content": blocks,
                "api": "openai-responses" if meta.harness == "harbor-codex" else "openai-completions",
                "provider": meta.provider,
                "model": step_model,
                "stopReason": "toolUse" if has_tool_calls else "stop",
                "timestamp": llm_start if timed else t,
            }
            if meta.thinking_pill:
                asst_msg["thinkingLevel"] = meta.thinking_pill
            if usage:
                asst_msg["usage"] = usage
            if llm_dur is not None:
                asst_msg["durationMs"] = llm_dur
            if ok_t is not None and isinstance(ok_t.get("firstContentAt"), int):
                asst_msg["firstContentAt"] = int(ok_t["firstContentAt"])
            api_call_id = (step.get("extra") or {}).get("api_call_id")
            if api_call_id:
                asst_msg["responseId"] = str(api_call_id)

            w.add({"type": "message", "message": asst_msg}, llm_end)

            # Use real wall-clock gap to the next SSE request when available so tool bars have genuine durations
            next_req_sent: int | None = None
            if ok_t is not None:
                cands_next: list[int] = []
                if agent_idx + 1 < len(ok_timings) and ok_timings[agent_idx + 1] is not None:
                    cands_next.append(int(ok_timings[agent_idx + 1]["sentAt"]))
                if err_cursor < len(err_timings):
                    cands_next.append(int(err_timings[err_cursor]["sentAt"]))
                if cands_next:
                    next_req_sent = min(cands_next)
            tool_end = max(t, llm_end)
            if next_req_sent is not None and next_req_sent > llm_end:
                tool_end = next_req_sent
            if paired_results:
                # Emit tool results in completion order so entry timestamps stay strictly monotonic.
                ordered_results: list[tuple[int, int, str, str, str, bool, int | None]] = []
                n_tools = len(paired_results)
                span_ms = max(0, tool_end - llm_end)
                for idx_r, (cid, tname, body, is_err, wall_ms) in enumerate(paired_results):
                    if wall_ms is not None and wall_ms > 0:
                        tool_dur: int | None = wall_ms
                        tr_end = min(tool_end, llm_end + tool_dur) if timed else tool_end
                    elif timed and span_ms > 0:
                        # Space sequential commands in a batched step cleanly across (llm_end, tool_end]
                        tr_end = llm_end + max(1, round(span_ms * (idx_r + 1) / n_tools))
                        tool_dur = max(1, tr_end - llm_end)
                    else:
                        tool_dur = wall_ms if wall_ms is not None else (span_ms if timed else None)
                        tr_end = min(tool_end, llm_end + tool_dur) if (timed and tool_dur is not None) else tool_end
                    tr_end = max(llm_end, min(tool_end, tr_end))
                    ordered_results.append((tr_end, idx_r, cid, tname, body, is_err, tool_dur))
                ordered_results.sort(key=lambda x: (x[0], x[1]))
                last_tr_ts = llm_end
                for tr_end, _idx_r, cid, tname, body, is_err, tool_dur in ordered_results:
                    tr_ts = max(last_tr_ts, tr_end)
                    last_tr_ts = tr_ts
                    tr_msg: dict[str, Any] = {
                        "role": "toolResult",
                        "toolCallId": cid,
                        "toolName": tname,
                        "content": [{"type": "text", "text": body}],
                        "isError": is_err,
                        "timestamp": tr_ts,
                    }
                    if tool_dur is not None:
                        tr_msg["durationMs"] = tool_dur
                    w.add({"type": "message", "message": tr_msg}, tr_ts)
                tool_end = max(tool_end, last_tr_ts)
            elif obs_results:
                fb_text = "\n\n".join(text_of(r.get("content")) for r in obs_results if text_of(r.get("content")).strip())
                if fb_text:
                    emit_inline_custom_message(
                        w, custom_type="harbor.feedback", content=fb_text, at_ms=tool_end, display=True
                    )

            agent_idx += 1
            clock = tool_end
            continue

        # Unknown step source -> hidden custom entry
        w.add(
            {
                "type": "custom",
                "customType": f"harbor.{src or 'event'}",
                "data": {"message": text_of(step.get("message"))},
            },
            t,
        )
        clock = t

    # Drain any trailing failed HTTP attempts logged after the last successful step (e.g., terminal 429/502)
    while err_cursor < len(err_timings):
        er = err_timings[err_cursor]
        err_cursor += 1
        es = max(clock, int(er["sentAt"]))
        ee = max(es, int(er.get("endAt") or es))
        err_msg = {
            "role": "assistant",
            "content": [],
            "api": "openai-completions",
            "provider": meta.provider,
            "model": str(er.get("model") or meta.model).split("/")[-1],
            "stopReason": "error",
            "errorMessage": f"HTTP {er.get('status')}: {str(er.get('error') or 'upstream error')[:400]}",
            "timestamp": es,
            "durationMs": max(0, ee - es),
        }
        w.add({"type": "message", "message": err_msg}, ee)
        clock = max(clock, ee)

    exit_end = max(clock, meta.agent_finished_ms or clock)
    emit_post_run_entries(
        w,
        meta,
        exit_status=meta.exit_status,
        exit_note=meta.exit_note,
        end_ms=exit_end,
        include_verifier_summary=include_verifier_summary,
    )
    return w.lines


# ---------------------------------------------------------------------------
# Standalone Codex `agent/codex.txt` JSONL translator
# ---------------------------------------------------------------------------

def translate_codex_jsonl(
    raw_text: str,
    meta: TrialMeta,
    *,
    name: str,
    source_bytes: bytes,
    fallback_end_ms: int,
    price: dict[str, float] | None = None,
    include_verifier_summary: bool = True,
) -> list[dict[str, Any]]:
    """Translate standalone Codex `agent/codex.txt` JSONL into rich pi session v3 JSONL."""
    events: list[dict[str, Any]] = []
    usage_total: dict[str, Any] | None = None
    turn_error: str | None = None
    err_buf: list[str] = []

    def flush_err() -> None:
        if err_buf:
            events.append({"_kind": "feedback", "text": "\n".join(err_buf)})
            err_buf.clear()

    for line in raw_text.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("{"):
            try:
                obj = json.loads(s)
            except json.JSONDecodeError:
                err_buf.append(line)
                continue
            flush_err()
            etype = obj.get("type")
            if etype == "item.completed" and isinstance(obj.get("item"), dict):
                events.append({"_kind": "item", "item": obj["item"]})
            elif etype == "turn.completed" and isinstance(obj.get("usage"), dict):
                usage_total = obj["usage"]
            elif etype in ("turn.failed", "error"):
                turn_error = text_of(obj.get("error") or obj.get("message") or etype)
                events.append({"_kind": "feedback", "text": f"Codex error: {turn_error}"})
        else:
            if "ERROR " in line or err_buf:
                err_buf.append(line)
    flush_err()

    if not events and usage_total is None:
        raise ValueError("codex.txt contains no completed Codex events")

    end_ms = meta.agent_finished_ms or meta.finished_at_ms or fallback_end_ms
    n_slots = max(1, len(events) + 2)
    if meta.agent_started_ms and meta.agent_started_ms < end_ms:
        start_ms = meta.agent_started_ms
    elif meta.started_at_ms and meta.started_at_ms < end_ms:
        start_ms = meta.started_at_ms
    else:
        start_ms = end_ms - 1000 * n_slots
    step_ms = max(1, (end_ms - start_ms) // n_slots)

    digest = hashlib.sha256(
        source_bytes
        + json.dumps(
            [TRANSLATOR_VERSION, "codex_jsonl", name, meta.provider, meta.model, meta.cwd]
        ).encode("utf-8")
    ).digest()
    sid = uuid7_like(start_ms, digest)

    w = Writer(digest)
    w.lines.append(
        {"type": "session", "version": 3, "id": sid, "timestamp": iso(start_ms), "cwd": meta.cwd}
    )
    w.add({"type": "session_info", "name": name}, start_ms)
    w.add({"type": "model_change", "provider": meta.provider, "modelId": meta.model}, start_ms)
    if meta.thinking:
        w.add({"type": "thinking_level_change", "thinkingLevel": meta.thinking}, start_ms)
    emit_pre_turn_custom_entries(w, meta, start_ms)

    prompt_text = meta.prompt_fallback or f"Solve Harbor task {meta.task}."
    t = start_ms + step_ms
    w.add(
        {
            "type": "message",
            "message": {
                "role": "user",
                "content": [{"type": "text", "text": prompt_text}],
                "timestamp": t,
            },
        },
        t,
    )

    pending_thinking: list[str] = []
    pending_text: list[str] = []
    assistant_entries: list[dict[str, Any]] = []
    call_counter = 0

    def emit_assistant(
        blocks: list[dict[str, Any]], stop_reason: str, req_start_ms: int, resp_end_ms: int
    ) -> dict[str, Any]:
        msg: dict[str, Any] = {
            "role": "assistant",
            "content": blocks,
            "api": "openai-responses",
            "provider": meta.provider,
            "model": meta.model,
            "stopReason": stop_reason,
            "timestamp": req_start_ms,
            "durationMs": max(0, resp_end_ms - req_start_ms),
        }
        if meta.thinking_pill:
            msg["thinkingLevel"] = meta.thinking_pill
        entry = w.add({"type": "message", "message": msg}, resp_end_ms)
        assistant_entries.append(entry)
        return entry

    def flush_text_only(req_start_ms: int, resp_end_ms: int) -> None:
        if not pending_thinking and not pending_text:
            return
        blocks: list[dict[str, Any]] = []
        if pending_thinking:
            blocks.append({"type": "thinking", "thinking": "\n\n".join(pending_thinking)})
            pending_thinking.clear()
        if pending_text:
            blocks.append({"type": "text", "text": "\n\n".join(pending_text)})
            pending_text.clear()
        emit_assistant(blocks, "stop", req_start_ms, resp_end_ms)

    clock = t
    for ev in events:
        t = min(end_ms, clock + step_ms)
        if ev["_kind"] == "feedback":
            flush_text_only(clock, t)
            emit_inline_custom_message(
                w, custom_type="harbor.feedback", content=ev["text"], at_ms=t, display=True
            )
            clock = t
            continue

        item = ev["item"]
        itype = item.get("type")

        if itype == "reasoning":
            rtxt = text_of(item.get("text") or item.get("summary") or "")
            if rtxt.strip():
                pending_thinking.append(rtxt)
            continue

        if itype == "agent_message":
            txt = text_of(item.get("text") or "")
            if txt.strip():
                if pending_text:
                    flush_text_only(clock, t)
                    clock = t
                pending_text.append(txt)
            continue

        if itype == "command_execution":
            call_counter += 1
            cid = str(item.get("id") or f"codex_cmd_{call_counter}")
            raw_cmd = str(item.get("command") or "")
            cmd = unwrap_bash_lc(raw_cmd)
            rc = item.get("exit_code")
            tname, targs = classify_shell_command(cmd, allow_read=True, exit_code=rc if isinstance(rc, int) else 0)
            blocks = []
            if pending_thinking:
                blocks.append({"type": "thinking", "thinking": "\n\n".join(pending_thinking)})
                pending_thinking.clear()
            if pending_text:
                blocks.append({"type": "text", "text": "\n\n".join(pending_text)})
                pending_text.clear()
            blocks.append({"type": "toolCall", "id": cid, "name": tname, "arguments": targs})
            llm_end = clock + max(1, (t - clock) * 3 // 4) if t > clock else t
            emit_assistant(blocks, "toolUse", clock, llm_end)

            out_text = str(item.get("aggregated_output") or "")
            is_err = (isinstance(rc, int) and rc != 0) or item.get("status") == "failed"
            if tname == "bash" and isinstance(rc, int) and rc != 0:
                out_text = f"{out_text}\n\nCommand exited with code {rc}".lstrip()
            w.add(
                {
                    "type": "message",
                    "message": {
                        "role": "toolResult",
                        "toolCallId": cid,
                        "toolName": tname,
                        "content": [{"type": "text", "text": out_text}],
                        "isError": is_err,
                        "durationMs": max(0, t - llm_end),
                        "timestamp": t,
                    },
                },
                t,
            )
            clock = t
            continue

        if itype == "file_change":
            changes = [c for c in (item.get("changes") or []) if isinstance(c, dict)]
            status = str(item.get("status") or "completed")
            blocks = []
            if pending_thinking:
                blocks.append({"type": "thinking", "thinking": "\n\n".join(pending_thinking)})
                pending_thinking.clear()
            if pending_text:
                blocks.append({"type": "text", "text": "\n\n".join(pending_text)})
                pending_text.clear()

            sub_calls: list[tuple[str, str, dict[str, Any], str]] = []
            if changes:
                for ci, c in enumerate(changes):
                    call_counter += 1
                    cid = str(item.get("id") or f"codex_patch_{call_counter}")
                    if len(changes) > 1:
                        cid = f"{cid}_{ci + 1}"
                    kind = str(c.get("kind") or "update").lower()
                    cpath = str(c.get("path") or "")
                    if kind == "add":
                        tname, targs = "write", {"path": cpath, "content": ""}
                    elif kind == "update":
                        tname, targs = "apply_patch", {"path": cpath, "kind": "update"}
                    else:
                        tname, targs = "apply_patch", {"path": cpath, "kind": kind}
                    sub_calls.append((cid, tname, targs, f"{status}: {kind} {cpath}".strip()))
            else:
                call_counter += 1
                cid = str(item.get("id") or f"codex_patch_{call_counter}")
                sub_calls.append((cid, "apply_patch", {"changes": []}, status))

            for cid, tname, targs, _ in sub_calls:
                blocks.append({"type": "toolCall", "id": cid, "name": tname, "arguments": targs})
            llm_end = clock + max(1, (t - clock) * 3 // 4) if t > clock else t
            emit_assistant(blocks, "toolUse", clock, llm_end)
            for cid, tname, _, rtxt in sub_calls:
                w.add(
                    {
                        "type": "message",
                        "message": {
                            "role": "toolResult",
                            "toolCallId": cid,
                            "toolName": tname,
                            "content": [{"type": "text", "text": rtxt}],
                            "isError": status != "completed",
                            "durationMs": max(0, t - llm_end),
                            "timestamp": t,
                        },
                    },
                    t,
                )
            clock = t
            continue

        call_counter += 1
        cid = str(item.get("id") or f"codex_item_{call_counter}")
        blocks = []
        if pending_thinking:
            blocks.append({"type": "thinking", "thinking": "\n\n".join(pending_thinking)})
            pending_thinking.clear()
        if pending_text:
            blocks.append({"type": "text", "text": "\n\n".join(pending_text)})
            pending_text.clear()
        tname = str(itype or "tool")
        blocks.append(
            {
                "type": "toolCall",
                "id": cid,
                "name": tname,
                "arguments": {k: v for k, v in item.items() if k not in ("id", "type", "result", "output")},
            }
        )
        llm_end = clock + max(1, (t - clock) * 3 // 4) if t > clock else t
        emit_assistant(blocks, "toolUse", clock, llm_end)
        w.add(
            {
                "type": "message",
                "message": {
                    "role": "toolResult",
                    "toolCallId": cid,
                    "toolName": tname,
                    "content": [{"type": "text", "text": text_of(item.get("result") or item.get("output") or item.get("status") or "")}],
                    "isError": item.get("status") == "failed",
                    "durationMs": max(0, t - llm_end),
                    "timestamp": t,
                },
            },
            t,
        )
        clock = t

    flush_text_only(clock, end_ms)

    if usage_total:
        usage = build_usage(
            prompt_tokens=int(usage_total.get("input_tokens") or 0),
            completion_tokens=int(usage_total.get("output_tokens") or 0),
            cached_tokens=int(usage_total.get("cached_input_tokens") or 0),
            cache_write_tokens=int(usage_total.get("cache_write_input_tokens") or 0),
            reasoning_tokens=int(usage_total.get("reasoning_output_tokens") or 0),
            cost_usd=meta.cost_usd,
            price=price,
        )
        if usage:
            if not assistant_entries:
                emit_assistant([], "stop", clock, end_ms)
            assistant_entries[-1]["message"]["usage"] = usage

    exit_status = "Error" if turn_error and meta.exit_status == "Completed" else meta.exit_status
    exit_note = turn_error or meta.exit_note
    emit_post_run_entries(
        w,
        meta,
        exit_status=exit_status,
        exit_note=exit_note,
        end_ms=end_ms,
        include_verifier_summary=include_verifier_summary,
    )
    return w.lines


# ---------------------------------------------------------------------------
# Context Drawer sidecar (`<stem>.requests.json`) with content-addressed blobs
# ---------------------------------------------------------------------------

def discover_sse_timing_records(trial_path: Path, meta: TrialMeta) -> list[dict[str, Any]]:
    """Auto-discover genuine SSE timing records (`sse_timing_proxy.py` / `bailian_sse_timing_proxy.py`)."""
    cands: list[Path] = []
    tdir = trial_path if trial_path.is_dir() else trial_path.parent
    cands.append(tdir / "timing.jsonl")
    tags: list[str] = []
    m_tag = re.search(r"/trial/([^/?#]+)", meta.base_url or "")
    if m_tag:
        tags.append(re.sub(r"[^A-Za-z0-9._-]+", "_", m_tag.group(1))[:160])
    default_tag = re.sub(r"[^A-Za-z0-9._-]+", "_", f"{meta.model}__{meta.task}")[:160]
    if default_tag not in tags:
        tags.append(default_tag)
    for parent in (tdir, *tdir.parents):
        troot = parent / "timing"
        if troot.is_dir():
            for tg in tags:
                cands.append(troot / f"{tg}.timing.jsonl")
            break

    records: list[dict[str, Any]] = []
    for p in cands:
        if not p.is_file():
            continue
        for ln in p.read_text(encoding="utf-8", errors="ignore").splitlines():
            ln = ln.strip()
            if not ln:
                continue
            try:
                rec = json.loads(ln)
            except json.JSONDecodeError:
                continue
            if not isinstance(rec.get("sentAt"), int):
                continue
            # Filter to this trial's execution window when multiple reruns share a tag file
            if meta.agent_started_ms and rec["sentAt"] < meta.agent_started_ms - 10_000:
                continue
            if meta.agent_finished_ms and rec["sentAt"] > meta.agent_finished_ms + 10_000:
                continue
            records.append(rec)
        if records:
            break
    records.sort(key=lambda r: int(r["sentAt"]))
    return records


def build_requests_sidecar(
    lines: list[dict[str, Any]],
    meta: TrialMeta,
    timing_records: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Build SHA-256 content-addressed `blobs` + `requests` for pika's Context Drawer.

    Must be called on ALREADY-REDACTED `lines` so zero secrets can enter blobs or hashes.
    """
    sid = lines[0]["id"]
    blobs_map: dict[str, str] = {}
    requests: list[dict[str, Any]] = []

    def put_blob(data: str) -> str:
        h = hashlib.sha256(data.encode("utf-8")).hexdigest()
        blobs_map.setdefault(h, data)
        return h

    system_parts: list[str] = []
    seen_assistant = False
    history_refs: list[dict[str, str]] = []
    tool_names_seen: list[str] = []
    req_seq = 0
    used_timing_idx: set[int] = set()

    for entry in lines[1:]:
        if entry.get("type") != "message":
            continue
        msg = entry.get("message") or {}
        role = msg.get("role")
        if role == "system":
            stxt = text_of(msg.get("content"))
            if stxt.strip():
                if not seen_assistant:
                    system_parts.append(stxt)
                else:
                    compact_sys = {"role": "system", "content": stxt}
                    sh = put_blob(json.dumps(compact_sys, ensure_ascii=False, separators=(",", ":")))
                    history_refs.append({"$pika": sh})
            continue

        if role == "assistant":
            seen_assistant = True
            req_seq += 1
            for b in msg.get("content") or []:
                if isinstance(b, dict) and b.get("type") == "toolCall":
                    tn = str(b.get("name") or "")
                    if tn and tn not in tool_names_seen:
                        tool_names_seen.append(tn)

            req_blocks: list[str] = []
            skeleton: dict[str, Any] = {"messages": list(history_refs)}
            for ref in history_refs:
                req_blocks.append(ref["$pika"])
            if system_parts:
                sys_str = "\n\n".join(system_parts)
                if len(sys_str) > 2048:
                    sh = put_blob(sys_str)
                    skeleton["systemPrompt"] = {"$pika": sh, "$type": "string"}
                    req_blocks.append(sh)
                else:
                    skeleton["systemPrompt"] = sys_str
            if tool_names_seen:
                skeleton["tools"] = [{"name": tn} for tn in tool_names_seen]

            sent_ms = msg.get("timestamp")
            rid_h = hashlib.sha256(f"{sid}:req:{req_seq}".encode("utf-8")).hexdigest()
            rid = f"{rid_h[:8]}-{rid_h[8:12]}-{rid_h[12:16]}-{rid_h[16:20]}-{rid_h[20:32]}"
            assistant_ref: dict[str, Any] = {"timestamp": sent_ms}
            if msg.get("responseId"):
                assistant_ref["responseId"] = msg["responseId"]

            req_obj: dict[str, Any] = {
                "id": rid,
                "sessionId": sid,
                "seq": req_seq,
                "at": iso(sent_ms) if isinstance(sent_ms, int) else entry.get("timestamp"),
                "fidelity": "context",
                "provider": msg.get("provider") or meta.provider,
                "api": msg.get("api") or "openai-completions",
                "model": msg.get("model") or meta.model,
                "assistant": assistant_ref,
                "skeleton": skeleton,
                "blocks": sorted(set(req_blocks)),
            }
            if isinstance(sent_ms, int):
                timing_obj: dict[str, Any] = {"sentAt": sent_ms}
                trec = None
                if timing_records:
                    # Match unused timing record by exact sentAt first, then nearest within +-2000ms, else positional fallback
                    for ti, r in enumerate(timing_records):
                        if ti not in used_timing_idx and r.get("sentAt") == sent_ms:
                            trec = r
                            used_timing_idx.add(ti)
                            break
                    if trec is None:
                        best_ti: int | None = None
                        best_diff = 2001
                        for ti, r in enumerate(timing_records):
                            if ti in used_timing_idx or not isinstance(r.get("sentAt"), int):
                                continue
                            diff = abs(int(r["sentAt"]) - sent_ms)
                            if diff < best_diff:
                                best_diff = diff
                                best_ti = ti
                        if best_ti is not None:
                            trec = timing_records[best_ti]
                            used_timing_idx.add(best_ti)
                    if trec is None and req_seq - 1 < len(timing_records) and (req_seq - 1) not in used_timing_idx:
                        trec = timing_records[req_seq - 1]
                        used_timing_idx.add(req_seq - 1)
                if trec is not None:
                    if isinstance(trec.get("sentAt"), int):
                        timing_obj["sentAt"] = trec["sentAt"]
                    if isinstance(trec.get("responseAt"), int):
                        timing_obj["responseAt"] = trec["responseAt"]
                    if isinstance(trec.get("firstTokenAt"), int):
                        timing_obj["firstTokenAt"] = trec["firstTokenAt"]
                        ft_kind = trec.get("firstToken")
                        if ft_kind in ("thinking", "text", "toolCall"):
                            timing_obj["firstToken"] = ft_kind
                    if isinstance(trec.get("firstContentAt"), int):
                        timing_obj["firstContentAt"] = trec["firstContentAt"]
                req_obj["timing"] = timing_obj
            requests.append(req_obj)

            # Append successful assistant replies into history for subsequent requests (failed retries were never committed)
            if msg.get("stopReason") != "error":
                compact_asst = {
                    "role": "assistant",
                    "content": msg.get("content") or [],
                }
                ah = put_blob(json.dumps(compact_asst, ensure_ascii=False, separators=(",", ":")))
                history_refs.append({"$pika": ah})
            continue

        if role in ("user", "toolResult"):
            compact = {k: v for k, v in msg.items() if k in ("role", "content", "toolCallId", "toolName", "isError")}
            mh = put_blob(json.dumps(compact, ensure_ascii=False, separators=(",", ":")))
            history_refs.append({"$pika": mh})
            continue

        if role == "custom" and msg.get("customType") == "harbor.feedback":
            compact = {"role": "user", "content": [{"type": "text", "text": text_of(msg.get("content"))}]}
            mh = put_blob(json.dumps(compact, ensure_ascii=False, separators=(",", ":")))
            history_refs.append({"$pika": mh})

    blobs = [{"hash": h, "data": d} for h, d in blobs_map.items()]
    return {"blobs": blobs, "requests": requests}


def compute_session_metrics(lines: list[dict[str, Any]]) -> dict[str, Any]:
    asst = [
        x["message"]
        for x in lines
        if x.get("type") == "message" and (x.get("message") or {}).get("role") == "assistant"
    ]
    ok = [m for m in asst if m.get("stopReason") not in ("error", "length")]
    tool_calls = sum(1 for m in asst for b in (m.get("content") or []) if b.get("type") == "toolCall")
    tool_kinds: dict[str, int] = {}
    for m in asst:
        for b in m.get("content") or []:
            if b.get("type") == "toolCall":
                tn = str(b.get("name") or "tool")
                tool_kinds[tn] = tool_kinds.get(tn, 0) + 1
    in_tok = sum((m.get("usage") or {}).get("input", 0) for m in asst)
    cache_tok = sum((m.get("usage") or {}).get("cacheRead", 0) for m in asst)
    out_tok = sum((m.get("usage") or {}).get("output", 0) for m in asst)
    reas_tok = sum((m.get("usage") or {}).get("reasoning", 0) for m in asst)
    tot_tok = sum((m.get("usage") or {}).get("totalTokens", 0) for m in asst)
    cost = round(sum(((m.get("usage") or {}).get("cost") or {}).get("total", 0.0) for m in asst), 6)
    t0 = parse_iso_ms(lines[0].get("timestamp")) or 0
    t1 = parse_iso_ms(lines[-1].get("timestamp")) or t0
    dur_ms = max(0, t1 - t0)
    return {
        "steps": len(ok),
        "turns": len(ok),
        "failedRequests": len(asst) - len(ok),
        "toolCalls": tool_calls,
        "toolBreakdown": tool_kinds,
        "inputTokens": in_tok,
        "cacheReadTokens": cache_tok,
        "outputTokens": out_tok,
        "reasoningTokens": reas_tok,
        "tokens": tot_tok,
        "cost": cost,
        "durationMs": dur_ms,
        "elapsedSec": round(dur_ms / 1000.0, 3),
    }


def convert_trial(
    path: Path,
    *,
    benchmark: str = "harbor",
    name: str | None = None,
    task: str | None = None,
    model: str | None = None,
    provider: str | None = None,
    thinking: str | None = None,
    cwd: str | None = None,
    label: str = "",
    prefer_codex_txt: bool = False,
    prices_path: Path | None = None,
    secret_files: list[Path] | None = None,
    include_verifier_summary: bool = True,
) -> tuple[list[dict[str, Any]], TrialMeta, dict[str, Any], int]:
    """Convert one Harbor trial or trajectory file. Returns (lines, meta, metrics, redacted_count)."""
    meta = load_trial_meta(
        path,
        prefer_codex_txt=prefer_codex_txt,
        task_override=task,
        model_override=model,
        provider_override=provider,
        thinking_override=thinking,
        cwd_override=cwd,
        label=label,
    )
    session_name = name or (
        f"{benchmark}/{meta.task}/{meta.model}" + (f" ({meta.label})" if meta.label else "")
    )
    raw = meta.source_path.read_bytes()
    fallback_end_ms = int(os.stat(meta.source_path).st_mtime * 1000)
    price = load_price(prices_path, meta.model)

    sse_timings = discover_sse_timing_records(path, meta)
    if not provider and sse_timings:
        proxy_prov = next((str(r.get("provider") or "").strip() for r in sse_timings if r.get("provider")), "")
        if proxy_prov and meta.provider in ("local", "openai", "harbor", ""):
            meta.provider = proxy_prov
    if meta.source_format == "atif":
        traj = json.loads(raw.decode("utf-8", errors="replace"))
        lines = translate_atif(
            traj,
            meta,
            name=session_name,
            source_bytes=raw,
            fallback_end_ms=fallback_end_ms,
            price=price,
            include_verifier_summary=include_verifier_summary,
            sse_timings=sse_timings,
        )
    elif meta.source_format == "codex_jsonl":
        lines = translate_codex_jsonl(
            raw.decode("utf-8", errors="replace"),
            meta,
            name=session_name,
            source_bytes=raw,
            fallback_end_ms=fallback_end_ms,
            price=price,
            include_verifier_summary=include_verifier_summary,
        )
    else:
        raise ValueError(f"unsupported Harbor format: {meta.source_format}")

    redactor = Redactor(load_secrets(secret_files))
    lines = redactor.scrub_obj(lines)
    meta.exit_note = redactor.scrub_str(meta.exit_note)
    meta.detail = redactor.scrub_str(meta.detail)
    meta.verifier.detail = redactor.scrub_str(meta.verifier.detail)
    metrics = compute_session_metrics(lines)
    return lines, meta, metrics, redactor.count


def format_jsonl(lines: list[dict[str, Any]]) -> str:
    return "".join(json.dumps(x, ensure_ascii=False, separators=(",", ":")) + "\n" for x in lines)


MANIFEST_FIELDS = [
    "session_id",
    "session_file",
    "requests_file",
    "task",
    "model",
    "provider",
    "effort",
    "thinking",
    "harness",
    "score",
    "reward",
    "verdict",
    "detail",
    "turns",
    "tool_calls",
    "failed_requests",
    "input_tokens",
    "cache_read_tokens",
    "output_tokens",
    "reasoning_tokens",
    "total_tokens",
    "cost_usd",
    "elapsed_sec",
    "duration_ms",
    "exit_status",
    "label",
]


def export_batch(
    inputs: list[Path],
    *,
    out_dir: Path,
    benchmark: str,
    provider: str | None = None,
    model: str | None = None,
    thinking: str | None = None,
    cwd: str | None = None,
    prefer_codex_txt: bool = False,
    prices_path: Path | None = None,
    secret_files: list[Path] | None = None,
    tasks_json: Path | None = None,
    emit_requests: bool = True,
    include_verifier_summary: bool = True,
) -> dict[str, Any]:
    trials = discover_trials(inputs)
    sessions_dir = out_dir / "sessions"
    sessions_dir.mkdir(parents=True, exist_ok=True)

    manifest_rows: list[dict[str, Any]] = []
    project_sessions: dict[str, dict[str, Any]] = {}
    used_stems: dict[str, int] = {}
    total_redacted = 0

    for trial_path in trials:
        lines, meta, metrics, n_red = convert_trial(
            trial_path,
            benchmark=benchmark,
            model=model,
            provider=provider,
            thinking=thinking,
            cwd=cwd,
            prefer_codex_txt=prefer_codex_txt,
            prices_path=prices_path,
            secret_files=secret_files,
            include_verifier_summary=include_verifier_summary,
        )
        total_redacted += n_red
        base_stem = "-".join(
            filter(None, [safe_slug(meta.task), safe_slug(meta.model), safe_slug(meta.label) if meta.label else ""])
        )
        count = used_stems.get(base_stem, 0)
        used_stems[base_stem] = count + 1
        stem = base_stem if count == 0 else f"{base_stem}-a{count + 1}"
        label_eff = meta.label or (f"attempt{count + 1}" if count > 0 else "")

        dest = sessions_dir / f"{stem}.jsonl"
        dest.write_text(format_jsonl(lines), encoding="utf-8")
        sid = lines[0]["id"]
        rel_file = f"sessions/{stem}.jsonl"
        rel_req = ""

        if emit_requests:
            sse_timings = discover_sse_timing_records(trial_path, meta)
            sidecar = build_requests_sidecar(lines, meta, timing_records=sse_timings)
            if sidecar["requests"]:
                req_dest = sessions_dir / f"{stem}.requests.json"
                req_dest.write_text(
                    json.dumps(sidecar, ensure_ascii=False, separators=(",", ":")) + "\n",
                    encoding="utf-8",
                )
                rel_req = f"sessions/{stem}.requests.json"

        manifest_rows.append(
            {
                "session_id": sid,
                "session_file": rel_file,
                "requests_file": rel_req,
                "task": meta.task,
                "model": meta.model,
                "provider": meta.provider,
                "effort": meta.effort,
                "thinking": meta.thinking,
                "harness": meta.harness,
                "score": meta.score,
                "reward": "" if meta.reward is None else f"{meta.reward:.4f}".rstrip("0").rstrip(".") or "0",
                "verdict": meta.verdict,
                "detail": meta.detail,
                "turns": metrics["turns"],
                "tool_calls": metrics["toolCalls"],
                "failed_requests": metrics["failedRequests"],
                "input_tokens": metrics["inputTokens"],
                "cache_read_tokens": metrics["cacheReadTokens"],
                "output_tokens": metrics["outputTokens"],
                "reasoning_tokens": metrics["reasoningTokens"],
                "total_tokens": metrics["tokens"],
                "cost_usd": metrics["cost"],
                "elapsed_sec": metrics["elapsedSec"],
                "duration_ms": metrics["durationMs"],
                "exit_status": meta.exit_status,
                "label": label_eff,
            }
        )

        entry: dict[str, Any] = {
            "project": benchmark,
            "task": meta.task,
            "model": meta.model,
            "provider": meta.provider,
            "harness": meta.harness,
            "verdict": meta.verdict,
            "score": meta.score,
            "reward": meta.reward,
            "steps": metrics["steps"],
            "turns": metrics["turns"],
            "failedRequests": metrics["failedRequests"],
            "toolCalls": metrics["toolCalls"],
            "toolBreakdown": metrics["toolBreakdown"],
            "tokens": metrics["tokens"],
            "cost": metrics["cost"],
            "durationMs": metrics["durationMs"],
            "elapsedSec": metrics["elapsedSec"],
            "sessionFile": rel_file,
            "exitStatus": meta.exit_status,
        }
        if rel_req:
            entry["requestsFile"] = rel_req
        if meta.effort:
            entry["effort"] = meta.effort
        if meta.thinking:
            entry["thinking"] = meta.thinking
        if meta.detail:
            entry["detail"] = meta.detail
        if meta.verifier.families:
            entry["verifierFamilies"] = meta.verifier.families
        if meta.phase_timings_sec:
            entry["phaseTimingsSec"] = meta.phase_timings_sec
        if label_eff:
            entry["label"] = label_eff
        project_sessions[sid] = entry

        print(
            f"{stem}: {len(lines)} lines, turns={metrics['turns']}, tools={metrics['toolCalls']} "
            f"{metrics['toolBreakdown']}, tokens={metrics['tokens']}, cost=${metrics['cost']:.4f}, "
            f"verdict={meta.verdict}"
            + (f" ({meta.detail})" if meta.detail else "")
            + (f", redacted={n_red}" if n_red else ""),
            file=sys.stderr,
        )

    manifest_path = out_dir / "manifest.csv"
    with manifest_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=MANIFEST_FIELDS)
        writer.writeheader()
        writer.writerows(manifest_rows)

    tasks_map: dict[str, str] = {}
    if tasks_json and tasks_json.is_file():
        tasks_map = json.loads(tasks_json.read_text(encoding="utf-8"))

    project_meta = {
        "project": benchmark,
        "projects": [benchmark],
        "translator_version": TRANSLATOR_VERSION,
        "sessions": project_sessions,
        "tasks": tasks_map,
    }
    meta_path = out_dir / "project_meta.json"
    meta_path.write_text(json.dumps(project_meta, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(
        f"exported {len(manifest_rows)} session(s) -> {sessions_dir}; "
        f"manifest -> {manifest_path}; meta -> {meta_path}; redacted={total_redacted}",
        file=sys.stderr,
    )
    return project_meta


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "inputs",
        nargs="+",
        type=Path,
        help="Harbor trial dir(s), job dir(s), or direct trajectory.json / codex.txt file(s)",
    )
    ap.add_argument("-o", "--output", type=Path, help="single-session output .jsonl (default: stdout)")
    ap.add_argument(
        "--out-dir",
        type=Path,
        help="batch export directory (writes sessions/*.jsonl, *.requests.json, manifest.csv, project_meta.json)",
    )
    ap.add_argument("--benchmark", default="harbor", help="project / benchmark name (default: harbor)")
    ap.add_argument("--name", help="override session title (single-session mode)")
    ap.add_argument("--task", help="override task id (single-session mode)")
    ap.add_argument("--provider", help="override provider shown in pika")
    ap.add_argument("--model", help="override model id")
    ap.add_argument("--thinking", help="override thinking/effort note")
    ap.add_argument("--cwd", help="override container working directory (default: /workspace)")
    ap.add_argument("--label", default="", help="optional run label suffix")
    ap.add_argument(
        "--prefer-codex-txt",
        action="store_true",
        help="prefer agent/codex.txt JSONL over agent/trajectory.json when both exist",
    )
    ap.add_argument(
        "--no-requests",
        action="store_true",
        help="do not emit .requests.json Context Drawer sidecar files",
    )
    ap.add_argument(
        "--no-verifier-summary",
        action="store_true",
        help="omit harbor.verifier_summary inline message from pi session JSONL",
    )
    ap.add_argument("--prices", type=Path, help="prices JSON (default: sibling prices-360.json + built-ins)")
    ap.add_argument("--tasks", type=Path, help="JSON {task_id: brief description} for project_meta.json")
    ap.add_argument(
        "--secret-file",
        type=Path,
        action="append",
        default=[],
        help="extra file whose literals must be redacted (repeatable)",
    )
    args = ap.parse_args()

    if args.out_dir:
        export_batch(
            args.inputs,
            out_dir=args.out_dir,
            benchmark=args.benchmark,
            provider=args.provider,
            model=args.model,
            thinking=args.thinking,
            cwd=args.cwd,
            prefer_codex_txt=args.prefer_codex_txt,
            prices_path=args.prices,
            secret_files=args.secret_file,
            tasks_json=args.tasks,
            emit_requests=not args.no_requests,
            include_verifier_summary=not args.no_verifier_summary,
        )
        return

    if len(args.inputs) != 1:
        ap.error("multiple inputs require --out-dir")

    trials = discover_trials(args.inputs)
    if len(trials) != 1:
        ap.error(f"input resolved to {len(trials)} trials; pass --out-dir for batch export")

    lines, meta, _metrics, n_red = convert_trial(
        trials[0],
        benchmark=args.benchmark,
        name=args.name,
        task=args.task,
        model=args.model,
        provider=args.provider,
        thinking=args.thinking,
        cwd=args.cwd,
        label=args.label,
        prefer_codex_txt=args.prefer_codex_txt,
        prices_path=args.prices,
        secret_files=args.secret_file,
        include_verifier_summary=not args.no_verifier_summary,
    )
    text = format_jsonl(lines)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text, encoding="utf-8")
        if not args.no_requests:
            sse_timings = discover_sse_timing_records(trials[0], meta)
            sidecar = build_requests_sidecar(lines, meta, timing_records=sse_timings)
            if sidecar["requests"]:
                args.output.with_suffix(".requests.json").write_text(
                    json.dumps(sidecar, ensure_ascii=False, separators=(",", ":")) + "\n",
                    encoding="utf-8",
                )
        print(
            f"{args.output}: {len(lines)} lines, session {lines[0]['id']}"
            + (f", redacted={n_red}" if n_red else ""),
            file=sys.stderr,
        )
    else:
        sys.stdout.write(text)


if __name__ == "__main__":
    main()
