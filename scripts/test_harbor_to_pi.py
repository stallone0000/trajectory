#!/usr/bin/env python3
"""Offline unit tests for harbor_to_pi.py (no network, no pika server needed).

Run: python3 /data/shared/benchmarks/trajectory/scripts/test_harbor_to_pi.py
"""
from __future__ import annotations

import csv
import hashlib
import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("harbor_to_pi", Path(__file__).with_name("harbor_to_pi.py"))
m = importlib.util.module_from_spec(spec)
assert spec.loader is not None
sys.modules[spec.name] = m
spec.loader.exec_module(m)


def msgs_by_role(lines: list[dict], role: str) -> list[dict]:
    return [x["message"] for x in lines if x.get("type") == "message" and (x.get("message") or {}).get("role") == role]


def make_codex_atif_trial(root: Path, *, include_secrets: bool = False) -> Path:
    trial = root / "816-demo__abc123"
    (trial / "agent").mkdir(parents=True)
    (trial / "verifier").mkdir(parents=True)

    secret_snippet = (
        " token=github_pat_11ABCDEF1234567890_xyz key=sk-proj-ABCDEFGHIJKLMNOP123456 "
        "hook=https://api.render.com/deploy/srv-123?key=SECRET "
        "path=/home/shiqilong/.config/secret and /data/shared/benchmarks/dgx-synth-20261212-v9/state.json "
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEFAKEKEY\n-----END RSA PRIVATE KEY-----"
        if include_secrets
        else ""
    )

    result = {
        "schema_version": 1,
        "task_name": "netbench/816-demo",
        "started_at": "2026-12-12T06:50:00.000Z",
        "finished_at": "2026-12-12T06:52:00.000Z",
        "environment_setup": {"started_at": "2026-12-12T06:50:00.000Z", "finished_at": "2026-12-12T06:50:10.000Z"},
        "agent_setup": {"started_at": "2026-12-12T06:50:10.000Z", "finished_at": "2026-12-12T06:50:15.000Z"},
        "agent_execution": {"started_at": "2026-12-12T06:50:15.000Z", "finished_at": "2026-12-12T06:51:45.000Z"},
        "verifier": {"started_at": "2026-12-12T06:51:45.000Z", "finished_at": "2026-12-12T06:52:00.000Z"},
        "verifier_environment_mode": "separate",
        "config": {
            "agent": {
                "name": "codex",
                "model_name": "openai/gpt-6.2-sol",
                "kwargs": {"reasoning_effort": "medium", "web_search": "disabled"},
            },
            "environment": {"type": "docker", "override_cpus": 4, "override_memory_mb": 8192},
        },
        "agent_result": {
            "n_input_tokens": 12000,
            "n_cache_tokens": 10000,
            "n_output_tokens": 500,
            "cost_usd": 0.01,
        },
        "verifier_result": {"rewards": {"reward": 0.0}},
        "reward_valid": True,
    }
    (trial / "result.json").write_text(json.dumps(result), encoding="utf-8")
    (trial / "verifier" / "reward.txt").write_text("0.0\n", encoding="utf-8")
    (trial / "verifier" / "results.json").write_text(
        json.dumps(
            {
                "counts": {"total": 10, "pass": 7, "fail": 3},
                "families": {
                    "core": {"total": 6, "pass": 6, "fail": 0, "means": [0.1, 0.2]},
                    "edge": {"total": 4, "pass": 1, "fail": 3},
                },
                "cases": [{"name": "SECRET_HIDDEN_TEST_CASE_DO_NOT_LEAK", "verdict": "fail", "trace": "assert x == 42"}],
            }
        ),
        encoding="utf-8",
    )

    patch_code = (
        "text(await tools.apply_patch(`*** Begin Patch\n"
        "*** Update File: edge/policy.py\n"
        "@@\n"
        " def solve(x):\n"
        "-    return 0\n"
        "+    return x + 1\n"
        "*** Add File: edge/helper.py\n"
        "+def helper():\n"
        "+    return 42\n"
        "*** End Patch`))"
    )
    batch_code = (
        'text(await Promise.allSettled(['
        'tools.exec_command({cmd:"cat CONTRACT.md"}),'
        'tools.exec_command({cmd:"rg foo edge"}),'
        'tools.exec_command({cmd:"make test"})'
        "]))"
    )
    batch_obs = (
        "Script completed\nWall time 0.5 seconds\nOutput:\n\n"
        + json.dumps(
            [
                {"status": "fulfilled", "value": {"exit_code": 0, "wall_time_seconds": 0.02, "output": "# Contract\nSpec text." + secret_snippet}},
                {"status": "fulfilled", "value": {"exit_code": 0, "wall_time_seconds": 0.03, "output": "edge/policy.py:1:foo"}},
                {"status": "fulfilled", "value": {"exit_code": 2, "wall_time_seconds": 0.45, "output": "AssertionError: boom"}},
            ]
        )
    )
    custom_js_code = "const x = 1;\ntext(await tools.exec_command({cmd: `echo ${x}`}))"
    custom_js_obs = 'Script completed\nWall time 0.1 seconds\nOutput:\n\n{"exit_code":0,"output":"1\\n"}'

    traj = {
        "schema_version": "ATIF-v1.7",
        "session_id": "codex-s1",
        "agent": {"name": "codex", "version": "0.177.3", "model_name": "gpt-6.2-sol", "extra": {"cwd": "/workspace"}},
        "steps": [
            {"step_id": 1, "timestamp": "2026-12-12T06:50:20.000Z", "source": "system", "message": "System rules."},
            {
                "step_id": 2,
                "timestamp": "2026-12-12T06:50:20.050Z",
                "source": "user",
                "message": "<environment_context>\n  <cwd>/workspace</cwd>\n</environment_context>",
            },
            {
                "step_id": 3,
                "timestamp": "2026-12-12T06:50:20.100Z",
                "source": "user",
                "message": "# Build the regional exchange controller\nImplement edge/policy.py.",
            },
            {
                "step_id": 4,
                "timestamp": "2026-12-12T06:50:25.000Z",
                "source": "agent",
                "model_name": "gpt-6.2-sol",
                "message": "Reading contract and testing.",
                "tool_calls": [{"tool_call_id": "c1", "function_name": "exec", "arguments": {"input": batch_code}}],
                "observation": {"results": [{"source_call_id": "c1", "content": batch_obs}]},
                "metrics": {
                    "prompt_tokens": 12145,
                    "completion_tokens": 89,
                    "cached_tokens": 9856,
                    "cost_usd": 0.0064536,
                    "extra": {"reasoning_output_tokens": 15, "total_tokens": 12234},
                },
                "extra": {"api_call_id": "api_1"},
            },
            {
                "step_id": 5,
                "timestamp": "2026-12-12T06:50:32.000Z",
                "source": "agent",
                "model_name": "gpt-6.2-sol",
                "message": "",
                "tool_calls": [{"tool_call_id": "c2", "function_name": "exec", "arguments": {"input": patch_code}}],
                "observation": {"results": [{"source_call_id": "c2", "content": "Script completed\nWall time 0.1 seconds\nOutput:\n\n{}"}]},
                "metrics": {
                    "prompt_tokens": 14000,
                    "completion_tokens": 200,
                    "cached_tokens": 12000,
                    "cost_usd": 0.0072,
                    "extra": {"reasoning_output_tokens": 50, "total_tokens": 14200},
                },
                "extra": {"api_call_id": "api_2"},
            },
            {
                "step_id": 6,
                "timestamp": "2026-12-12T06:50:36.000Z",
                "source": "agent",
                "model_name": "gpt-6.2-sol",
                "message": "",
                "tool_calls": [{"tool_call_id": "c3", "function_name": "exec", "arguments": {"input": custom_js_code}}],
                "observation": {"results": [{"source_call_id": "c3", "content": custom_js_obs}]},
                "metrics": {"prompt_tokens": 14500, "completion_tokens": 60, "cached_tokens": 13000, "cost_usd": 0.0049},
            },
            {
                "step_id": 7,
                "timestamp": "2026-12-12T06:50:40.000Z",
                "source": "agent",
                "model_name": "gpt-6.2-sol",
                "message": "Implemented edge/policy.py and edge/helper.py.",
                "metrics": {"prompt_tokens": 15000, "completion_tokens": 40, "cached_tokens": 14000, "cost_usd": 0.0038},
            },
        ],
    }
    (trial / "agent" / "trajectory.json").write_text(json.dumps(traj), encoding="utf-8")

    # Also write a standalone codex.txt in the same trial to test --prefer-codex-txt
    codex_lines = [
        json.dumps({"type": "thread.started", "thread_id": "t-1"}),
        json.dumps({"type": "turn.started"}),
        json.dumps({"type": "item.completed", "item": {"id": "i0", "type": "reasoning", "text": "Plan the fix."}}),
        json.dumps({"type": "item.completed", "item": {"id": "i1", "type": "agent_message", "text": "Inspecting contract."}}),
        json.dumps(
            {
                "type": "item.completed",
                "item": {
                    "id": "i2",
                    "type": "command_execution",
                    "command": "/bin/bash -lc 'cat CONTRACT.md'",
                    "aggregated_output": "# Contract\n" + secret_snippet,
                    "exit_code": 0,
                    "status": "completed",
                },
            }
        ),
        json.dumps(
            {
                "type": "item.completed",
                "item": {
                    "id": "i3",
                    "type": "command_execution",
                    "command": "/bin/bash -lc 'pytest -q'",
                    "aggregated_output": "1 failed",
                    "exit_code": 1,
                    "status": "completed",
                },
            }
        ),
        "2026-12-12T06:51:00Z ERROR codex_core::tools::router: error=apply_patch verification failed",
        json.dumps(
            {
                "type": "item.completed",
                "item": {
                    "id": "i4",
                    "type": "file_change",
                    "changes": [{"path": "/workspace/edge/policy.py", "kind": "update"}],
                    "status": "completed",
                },
            }
        ),
        json.dumps({"type": "item.completed", "item": {"id": "i5", "type": "agent_message", "text": "All done."}}),
        json.dumps(
            {
                "type": "turn.completed",
                "usage": {
                    "input_tokens": 12000,
                    "cached_input_tokens": 10000,
                    "cache_write_input_tokens": 0,
                    "output_tokens": 500,
                    "reasoning_output_tokens": 120,
                },
            }
        ),
    ]
    (trial / "agent" / "codex.txt").write_text("\n".join(codex_lines) + "\n", encoding="utf-8")
    return trial


def make_terminus_atif_trial(root: Path) -> Path:
    trial = root / "137-ebpf-prefetch__xyz789"
    (trial / "agent").mkdir(parents=True)
    (trial / "verifier").mkdir(parents=True)

    result = {
        "schema_version": 1,
        "task_name": "network-agent-benchmark/137-ebpf-prefetch",
        "started_at": "2026-12-09T11:22:48.000Z",
        "finished_at": "2026-12-09T11:25:00.000Z",
        "agent_execution": {"started_at": "2026-12-09T11:22:55.000Z", "finished_at": "2026-12-09T11:24:50.000Z"},
        "config": {
            "agent": {
                "name": "terminus-2",
                "model_name": "openai/deepseek-v4.1-flash-1017",
                "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
                "kwargs": {
                    "parser_name": "json",
                    "llm_call_kwargs": {"timeout": 900, "max_tokens": 65536},
                },
            },
            "environment": {"type": "docker"},
        },
        "agent_result": {
            "n_input_tokens": 15000,
            "n_cache_tokens": 12000,
            "n_output_tokens": 2000,
            "cost_usd": None,
            "metadata": {
                "n_episodes": 4,
                "api_request_times_msec": [1500.0, 2200.0, 1800.0, 1200.0],
                "summarization_count": 0,
            },
        },
        "verifier_result": {"rewards": {"reward": 1.0}},
        "exception_info": {
            "exception_type": "AgentTimeoutError",
            "exception_message": "Agent execution timed out after 3600.0 seconds",
            "exception_traceback": "Traceback: /data/shared/envs/harbor-bench/lib/python3.12/site-packages/harbor/trial.py",
        },
        "reward_valid": True,
    }
    (trial / "result.json").write_text(json.dumps(result), encoding="utf-8")
    (trial / "verifier" / "reward.txt").write_text("1.0\n", encoding="utf-8")

    traj = {
        "schema_version": "ATIF-v1.8",
        "session_id": "t2-s1",
        "agent": {"name": "terminus-2", "version": "2.0.0", "model_name": "openai/deepseek-v4.1-flash-1017"},
        "steps": [
            {"step_id": 1, "timestamp": "2026-12-09T11:22:59.000+00:00", "source": "user", "message": "Solve 137-ebpf-prefetch."},
            {
                "step_id": 2,
                "timestamp": "2026-12-09T11:23:01.200+00:00",
                "source": "agent",
                "model_name": "deepseek-v4.1-flash-1017",
                "reasoning_content": "Let me inspect the workspace first.",
                "message": "Analysis: Fresh terminal.\nPlan: List files and write helper.",
                "tool_calls": [
                    {"tool_call_id": "call_0_1", "function_name": "bash_command", "arguments": {"keystrokes": "ls -la\n", "duration": 0.1}},
                    {
                        "tool_call_id": "call_0_2",
                        "function_name": "bash_command",
                        "arguments": {"keystrokes": "cat > /app/sol.py <<'EOF'\nprint(1)\nEOF\n", "duration": 0.1},
                    },
                ],
                "observation": {"results": [{"content": "New Terminal Output:\nroot@abc:/app# ls -la\nsol.py\n"}]},
                "metrics": {"prompt_tokens": 3000, "completion_tokens": 400, "cached_tokens": 2000},
            },
            {
                "step_id": 3,
                "timestamp": "2026-12-09T11:23:04.000+00:00",
                "source": "agent",
                "model_name": "deepseek-v4.1-flash-1017",
                "reasoning_content": "Oops malformed json.",
                "message": "not json",
                "observation": {"results": [{"content": "Previous response had parsing errors:\nERROR: Invalid JSON"}]},
                "metrics": {"prompt_tokens": 4000, "completion_tokens": 200, "cached_tokens": 3000},
            },
            {
                "step_id": 4,
                "timestamp": "2026-12-09T11:23:05.000+00:00",
                "source": "user",
                "is_copied_context": True,
                "message": "Summarized previous conversation state.",
            },
            {
                "step_id": 5,
                "timestamp": "2026-12-09T11:23:07.500+00:00",
                "source": "agent",
                "model_name": "deepseek-v4.1-flash-1017",
                "reasoning_content": "Ready to submit.",
                "message": "Analysis: Done.",
                "tool_calls": [{"tool_call_id": "call_2_done", "function_name": "mark_task_complete", "arguments": {}}],
                "observation": {"results": [{"content": "Task marked complete."}]},
                "metrics": {"prompt_tokens": 8000, "completion_tokens": 1400, "cached_tokens": 7000},
            },
        ],
    }
    (trial / "agent" / "trajectory.json").write_text(json.dumps(traj), encoding="utf-8")
    return trial


class CodexAtifTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.trial = make_codex_atif_trial(Path(self.tmp.name))
        self.lines, self.meta, self.metrics, self.n_red = m.convert_trial(self.trial, benchmark="v9-sol62m")

    def tearDown(self):
        self.tmp.cleanup()

    def test_header_chain_and_determinism(self):
        h = self.lines[0]
        self.assertEqual((h["type"], h["version"], h["cwd"]), ("session", 3, "/workspace"))
        self.assertRegex(h["id"], r"^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
        parents = [x["parentId"] for x in self.lines[1:]]
        ids = [x["id"] for x in self.lines[1:]]
        self.assertIsNone(parents[0])
        self.assertEqual(parents[1:], ids[:-1])

        lines2, _, _, _ = m.convert_trial(self.trial, benchmark="v9-sol62m")
        self.assertEqual(self.lines, lines2)

    def test_environment_context_demoted_so_real_prompt_is_turn_zero(self):
        users = msgs_by_role(self.lines, "user")
        self.assertEqual(len(users), 1)
        self.assertIn("Build the regional exchange controller", users[0]["content"][0]["text"])
        sys_msgs = msgs_by_role(self.lines, "system")
        self.assertTrue(any("<environment_context>" in s["content"] for s in sys_msgs))

    def test_unpacked_codex_exec_tools_and_diffs(self):
        asst = msgs_by_role(self.lines, "assistant")
        self.assertEqual(len(asst), 4)
        self.assertTrue(all(a.get("thinkingLevel") == "medium" for a in asst))

        # Step 1: unpacked Promise.allSettled -> read, grep, bash(exit 2)
        c1 = [b for b in asst[0]["content"] if b["type"] == "toolCall"]
        self.assertEqual([c["name"] for c in c1], ["read", "grep", "bash"])
        self.assertEqual(c1[0]["arguments"], {"path": "CONTRACT.md"})
        self.assertEqual(c1[1]["arguments"], {"pattern": "foo", "path": "edge"})
        self.assertEqual(c1[2]["arguments"], {"command": "make test"})

        # Step 2: apply_patch -> edit (with DiffView edits) + write
        c2 = [b for b in asst[1]["content"] if b["type"] == "toolCall"]
        self.assertEqual([c["name"] for c in c2], ["edit", "write"])
        self.assertEqual(c2[0]["arguments"]["path"], "edge/policy.py")
        self.assertEqual(c2[0]["arguments"]["edits"][0]["oldText"], "def solve(x):\n    return 0")
        self.assertEqual(c2[0]["arguments"]["edits"][0]["newText"], "def solve(x):\n    return x + 1")
        self.assertEqual(c2[1]["arguments"]["path"], "edge/helper.py")
        self.assertIn("return 42", c2[1]["arguments"]["content"])

        # Step 3: JS template interpolation falls back losslessly to codemode
        c3 = [b for b in asst[2]["content"] if b["type"] == "toolCall"]
        self.assertEqual([c["name"] for c in c3], ["codemode"])

        # All timestamps strictly monotonic across the entire session (even with parallel tool calls)
        stamps = [x["timestamp"] for x in self.lines]
        self.assertEqual(stamps, sorted(stamps))

    def test_unwrap_dot_output_and_canonical_task_id(self):
        unpacked = m.unpack_codex_exec_call(
            "c_out",
            'text((await tools.exec_command({cmd:"cat arena/hash/jhash.h"})).output)\n',
            "Script completed\nWall time 0.05 seconds\nOutput:\n\n#pragma once\n",
        )
        self.assertIsNotNone(unpacked)
        assert unpacked is not None
        self.assertEqual(len(unpacked), 1)
        self.assertEqual(unpacked[0][1], "read")
        self.assertEqual(unpacked[0][2], {"path": "arena/hash/jhash.h"})
        self.assertEqual(unpacked[0][3], "#pragma once\n")
        self.assertEqual(unpacked[0][5], 50)

        # Canonical task_id.path beats shorter task_name alias
        with tempfile.TemporaryDirectory() as td:
            tr = make_codex_atif_trial(Path(td))
            rp = tr / "result.json"
            obj = json.loads(rp.read_text(encoding="utf-8"))
            obj["task_name"] = "netbench/822-short-alias"
            obj["task_id"] = {"path": "/tmp/tasks/822-merge-l1-skybandit-x-horizon"}
            rp.write_text(json.dumps(obj), encoding="utf-8")
            meta = m.load_trial_meta(tr)
            self.assertEqual(meta.task, "822-merge-l1-skybandit-x-horizon")

        # Tool results paired 1:1 and bash exit code formatted for BashTool
        trs = msgs_by_role(self.lines, "toolResult")
        self.assertEqual(len(trs), 6)
        self.assertEqual(trs[2]["isError"], True)
        self.assertTrue(trs[2]["content"][0]["text"].endswith("Command exited with code 2"))
        self.assertEqual(trs[0]["durationMs"], 20)
        self.assertEqual(trs[2]["durationMs"], 450)

    def test_exact_cost_breakdown_and_no_spurious_turns(self):
        a0 = msgs_by_role(self.lines, "assistant")[0]
        cost = a0["usage"]["cost"]
        self.assertTrue(cost["totalFromProvider"])
        self.assertAlmostEqual(cost["total"], 0.0064536, places=7)
        self.assertAlmostEqual(cost["input"] + cost["cacheRead"] + cost["output"], cost["total"], places=7)

        # Ensure NO top-level custom_message (which could start spurious turns in pika v0.19)
        top_cm = [x for x in self.lines if x.get("type") == "custom_message"]
        self.assertEqual(top_cm, [])

        # Verify pre-turn custom metadata + post-run inline role=custom notices
        pre_customs = [x["customType"] for x in self.lines if x.get("type") == "custom"]
        self.assertEqual(pre_customs, ["harbor.meta", "harbor.environment"])
        inline_customs = [m_["customType"] for m_ in msgs_by_role(self.lines, "custom")]
        self.assertEqual(inline_customs, ["harbor.exit", "harbor.verifier_summary"])

        # Verifier summary has sanitized family counts and NEVER leaks hidden case names/assertions
        raw_jsonl = m.format_jsonl(self.lines)
        self.assertNotIn("SECRET_HIDDEN_TEST_CASE_DO_NOT_LEAK", raw_jsonl)
        self.assertNotIn("assert x == 42", raw_jsonl)
        vs = [m_ for m_ in msgs_by_role(self.lines, "custom") if m_["customType"] == "harbor.verifier_summary"][0]
        self.assertEqual(vs["details"]["families"], {"core": {"pass": 6, "fail": 0, "total": 6}, "edge": {"pass": 1, "fail": 3, "total": 4}})


class CodexTxtFallbackTests(unittest.TestCase):
    def test_prefer_codex_txt_mode(self):
        with tempfile.TemporaryDirectory() as td:
            trial = make_codex_atif_trial(Path(td))
            lines, meta, metrics, _ = m.convert_trial(trial, benchmark="v9-sol62m", prefer_codex_txt=True)
            self.assertEqual(meta.source_format, "codex_jsonl")
            asst = msgs_by_role(lines, "assistant")
            self.assertGreaterEqual(len(asst), 3)
            # Thinking block preserved from reasoning item
            self.assertTrue(any(b["type"] == "thinking" and "Plan the fix" in b["thinking"] for b in asst[0]["content"]))
            # Unwrapped /bin/bash -lc 'cat CONTRACT.md' -> read, 'pytest -q' -> bash(exit 1)
            calls = [b for a in asst for b in a["content"] if b["type"] == "toolCall"]
            self.assertEqual([c["name"] for c in calls], ["read", "bash", "apply_patch"])
            trs = msgs_by_role(lines, "toolResult")
            self.assertTrue(trs[1]["isError"])
            self.assertIn("Command exited with code 1", trs[1]["content"][0]["text"])
            # Router error captured as harbor.feedback
            inline = [c["customType"] for c in msgs_by_role(lines, "custom")]
            self.assertIn("harbor.feedback", inline)
            # Aggregate usage attached on final assistant
            self.assertEqual(metrics["tokens"], 12500)
            self.assertAlmostEqual(metrics["cost"], 0.01, places=6)


class TerminusAtifTests(unittest.TestCase):
    def test_terminus_2_conversion_timing_compaction_and_pricing(self):
        with tempfile.TemporaryDirectory() as td:
            trial = make_terminus_atif_trial(Path(td))
            lines, meta, metrics, _ = m.convert_trial(trial, benchmark="bailian-10dom")
            self.assertEqual(meta.harness, "harbor-terminus-2")
            self.assertEqual(meta.provider, "bailian")
            self.assertEqual(meta.verdict, "pass")
            self.assertEqual(meta.score, "1")

            # Thinking preserved
            asst = msgs_by_role(lines, "assistant")
            self.assertEqual(len(asst), 3)
            self.assertEqual(asst[0]["content"][0]["type"], "thinking")
            self.assertEqual(asst[0]["durationMs"], 1500)  # from api_request_times_msec[0]

            # Batched 2 tool calls with 1 untagged obs -> 2 paired toolResults (zero dangling!)
            c0 = [b for b in asst[0]["content"] if b["type"] == "toolCall"]
            self.assertEqual([c["name"] for c in c0], ["ls", "write"])
            trs = msgs_by_role(lines, "toolResult")
            self.assertEqual([r["toolCallId"] for r in trs], ["call_0_1", "call_0_2", "call_2_done"])
            self.assertIn("batched terminal turn", trs[0]["content"][0]["text"])
            self.assertIn("sol.py", trs[1]["content"][0]["text"])

            # Zero-tool-call parsing error -> harbor.feedback
            fbs = [c for c in msgs_by_role(lines, "custom") if c["customType"] == "harbor.feedback"]
            self.assertEqual(len(fbs), 1)
            self.assertIn("Invalid JSON", fbs[0]["content"])

            # Compaction entry emitted
            comps = [x for x in lines if x.get("type") == "compaction"]
            self.assertEqual(len(comps), 1)
            self.assertEqual(comps[0]["tokensBefore"], 4000)

            # Pricing computed from built-in Bailian rates (cost > 0)
            self.assertGreater(metrics["cost"], 0.0)

            # Timeout exit sanitized (no /data/shared/envs traceback leaked)
            raw = m.format_jsonl(lines)
            self.assertNotIn("/data/shared/envs", raw)
            exits = [c for c in msgs_by_role(lines, "custom") if c["customType"] == "harbor.exit"]
            self.assertIn("AgentTimeoutError", exits[0]["content"])


class RedactionAndSidecarTests(unittest.TestCase):
    def test_redaction_covers_jsonl_and_requests_sidecar_and_batch_export(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            trial = make_codex_atif_trial(root, include_secrets=True)
            secret_file = root / "custom_secret.txt"
            secret_file.write_text("SUPER_SECRET_LITERAL_99887766\n", encoding="utf-8")
            # Inject custom secret literal into trajectory
            tp = trial / "agent" / "trajectory.json"
            tp.write_text(tp.read_text().replace("Spec text.", "Spec text. SUPER_SECRET_LITERAL_99887766"), encoding="utf-8")

            out_dir = root / "export"
            meta = m.export_batch([trial], out_dir=out_dir, benchmark="v9-test", secret_files=[secret_file])
            self.assertEqual(len(meta["sessions"]), 1)

            # Scan EVERY output file in out_dir for any forbidden substrings
            forbidden = [
                "github_pat_",
                "sk-proj-",
                "api.render.com/deploy",
                "PRIVATE KEY",
                "MIIEFAKEKEY",
                "/home/shiqilong",
                "/data/shared/benchmarks/dgx-synth",
                "SUPER_SECRET_LITERAL_99887766",
                "SECRET_HIDDEN_TEST_CASE_DO_NOT_LEAK",
            ]
            for fp in out_dir.rglob("*"):
                if fp.is_file():
                    txt = fp.read_text(encoding="utf-8")
                    for bad in forbidden:
                        self.assertNotIn(bad, txt, f"Found forbidden {bad!r} in {fp.name}")

            # Validate Context Drawer .requests.json blob integrity
            req_files = list((out_dir / "sessions").glob("*.requests.json"))
            self.assertEqual(len(req_files), 1)
            sidecar = json.loads(req_files[0].read_text(encoding="utf-8"))
            blobs = {b["hash"]: b["data"] for b in sidecar["blobs"]}
            for h, data in blobs.items():
                self.assertEqual(hashlib.sha256(data.encode("utf-8")).hexdigest(), h)
            self.assertEqual(len(sidecar["requests"]), 4)
            for req in sidecar["requests"]:
                for bh in req["blocks"]:
                    self.assertIn(bh, blobs)

            # Validate manifest.csv columns
            with (out_dir / "manifest.csv").open(encoding="utf-8") as mf:
                rows = list(csv.DictReader(mf))
            self.assertEqual(len(rows), 1)
            for col in ("session_id", "task", "model", "provider", "effort", "harness", "score", "reward", "turns", "elapsed_sec"):
                self.assertIn(col, rows[0])
            self.assertEqual(rows[0]["harness"], "harbor-codex")
            self.assertEqual(rows[0]["effort"], "medium")


class SseTimingFullPikaTests(unittest.TestCase):
    def test_sse_timing_provider_retries_tool_spans_and_usage_backfill(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            job_dir = root / "harbor-jobs" / "job-1"
            job_dir.mkdir(parents=True)
            trial = make_terminus_atif_trial(job_dir)

            # Route trial via loopback SSE proxy URL and omit cached/reasoning metrics in ATIF to verify SSE backfill
            res_p = trial / "result.json"
            res_obj = json.loads(res_p.read_text(encoding="utf-8"))
            task_id = m.strip_task_prefix(res_obj["task_name"])
            res_obj["config"]["agent"]["base_url"] = f"http://127.0.0.1:18189/trial/deepseek-v4.1-flash-1017__{task_id}"
            res_obj["config"]["agent"]["model_api_key_name"] = "DASHSCOPE_API_KEY"
            res_p.write_text(json.dumps(res_obj), encoding="utf-8")

            traj_p = trial / "agent" / "trajectory.json"
            traj_obj = json.loads(traj_p.read_text(encoding="utf-8"))
            for st in traj_obj["steps"]:
                if st.get("source") == "agent" and isinstance(st.get("metrics"), dict):
                    st["metrics"].pop("cached_tokens", None)
                    if isinstance(st["metrics"].get("extra"), dict):
                        st["metrics"]["extra"].pop("reasoning_output_tokens", None)
            traj_p.write_text(json.dumps(traj_obj), encoding="utf-8")

            # Write genuine SSE timing sidecar (plus one stale record from an older rerun to verify window filtering):
            # 0) Stale rerun record 1h earlier (must be ignored!)
            # 1) HTTP 502 retry before step 0
            # 2) Step 0 OK (thinking TTFT, batched 2 tools) -> 2400ms tool span until step 1
            # 3) Step 1 OK (text TTFT, invalid JSON feedback) -> 600ms until step 2
            # 4) Step 2 OK (thinking TTFT, final tool)
            # 5) Trailing HTTP 429 after step 2
            t0 = m.parse_iso_ms("2026-12-09T11:22:59.000Z")
            assert t0 is not None
            timing_dir = root / "timing"
            timing_dir.mkdir(parents=True)
            timing_records = [
                {
                    "trial_tag": f"deepseek-v4.1-flash-1017__{task_id}",
                    "provider": "bailian",
                    "model": "deepseek-v4.1-flash-1017",
                    "sentAt": t0 - 3_600_000,
                    "responseAt": t0 - 3_599_800,
                    "firstTokenAt": t0 - 3_599_700,
                    "firstToken": "thinking",
                    "endAt": t0 - 3_599_000,
                    "status": 200,
                },
                {
                    "trial_tag": f"deepseek-v4.1-flash-1017__{task_id}",
                    "provider": "bailian",
                    "model": "deepseek-v4.1-flash-1017",
                    "sentAt": t0 + 100,
                    "responseAt": t0 + 350,
                    "endAt": t0 + 360,
                    "status": 502,
                    "error": "Bad Gateway upstream reset",
                },
                {
                    "trial_tag": f"deepseek-v4.1-flash-1017__{task_id}",
                    "provider": "bailian",
                    "model": "deepseek-v4.1-flash-1017",
                    "sentAt": t0 + 1000,
                    "responseAt": t0 + 1400,
                    "firstTokenAt": t0 + 1600,
                    "firstToken": "thinking",
                    "endAt": t0 + 3000,
                    "status": 200,
                    "usage": {
                        "prompt_tokens": 2000,
                        "completion_tokens": 500,
                        "prompt_tokens_details": {"cached_tokens": 1500},
                        "completion_tokens_details": {"reasoning_tokens": 320},
                        "total_tokens": 2500,
                    },
                },
                {
                    "trial_tag": f"deepseek-v4.1-flash-1017__{task_id}",
                    "provider": "bailian",
                    "model": "deepseek-v4.1-flash-1017",
                    "sentAt": t0 + 5400,
                    "responseAt": t0 + 5600,
                    "firstTokenAt": t0 + 5750,
                    "firstToken": "text",
                    "endAt": t0 + 6200,
                    "status": 200,
                    "usage": {"prompt_tokens": 3000, "completion_tokens": 100},
                },
                {
                    "trial_tag": f"deepseek-v4.1-flash-1017__{task_id}",
                    "provider": "bailian",
                    "model": "deepseek-v4.1-flash-1017",
                    "sentAt": t0 + 6800,
                    "responseAt": t0 + 7050,
                    "firstTokenAt": t0 + 7150,
                    "firstToken": "thinking",
                    "endAt": t0 + 8000,
                    "status": 200,
                    "usage": {
                        "prompt_tokens": 4000,
                        "completion_tokens": 300,
                        "prompt_cache_hit_tokens": 3600,
                        "completion_tokens_details": {"reasoning_tokens": 180},
                    },
                },
                {
                    "trial_tag": f"deepseek-v4.1-flash-1017__{task_id}",
                    "provider": "bailian",
                    "model": "deepseek-v4.1-flash-1017",
                    "sentAt": t0 + 9500,
                    "responseAt": t0 + 9600,
                    "endAt": t0 + 9620,
                    "status": 429,
                    "error": "rate_limit_exceeded",
                },
            ]
            (timing_dir / f"deepseek-v4.1-flash-1017__{task_id}.timing.jsonl").write_text(
                "\n".join(json.dumps(r) for r in timing_records) + "\n",
                encoding="utf-8",
            )

            out_dir = root / "export"
            m.export_batch([trial], out_dir=out_dir, benchmark="netbench-v9")
            jsonl_file = next((out_dir / "sessions").glob("*.jsonl"))
            req_file = next((out_dir / "sessions").glob("*.requests.json"))
            lines = [json.loads(x) for x in jsonl_file.read_text(encoding="utf-8").splitlines() if x.strip()]
            sidecar = json.loads(req_file.read_text(encoding="utf-8"))

            # 1) Provider stays "bailian" (never mislabeled "local")
            asst = msgs_by_role(lines, "assistant")
            self.assertEqual(len(asst), 5)  # 1 pre-error + 3 ok + 1 trailing error
            self.assertTrue(all(a["provider"] == "bailian" for a in asst))

            # 2) Failed HTTP 502 and trailing 429 preserved with stopReason="error"
            self.assertEqual(asst[0]["stopReason"], "error")
            self.assertIn("HTTP 502", asst[0]["errorMessage"])
            self.assertEqual(asst[0]["durationMs"], 260)
            self.assertEqual(asst[-1]["stopReason"], "error")
            self.assertIn("HTTP 429", asst[-1]["errorMessage"])

            # 3) SSE usage backfill for cached_tokens & reasoning_tokens
            self.assertEqual(asst[1]["usage"]["cacheRead"], 1500)
            self.assertEqual(asst[1]["usage"]["reasoning"], 320)
            self.assertEqual(asst[3]["usage"]["cacheRead"], 3600)
            self.assertEqual(asst[3]["usage"]["reasoning"], 180)

            # 4) Real wall-clock tool execution spans: step 0 ends at t0+3000, step 1 starts at t0+5400 -> 2400ms total
            trs = [e for e in lines if e.get("type") == "message" and (e.get("message") or {}).get("role") == "toolResult"]
            self.assertEqual(len(trs), 3)
            # First batched step has 2 tools spaced sequentially across (t0+3000, t0+5400]: 1200ms and 2400ms
            self.assertEqual(trs[0]["message"]["durationMs"], 1200)
            self.assertEqual(trs[1]["message"]["durationMs"], 2400)
            self.assertEqual(m.parse_iso_ms(trs[1]["timestamp"]), t0 + 5400)
            # Final step ends at t0+8000, trailing 429 at t0+9500 -> 1500ms tool span
            self.assertEqual(trs[2]["message"]["durationMs"], 1500)

            # 5) Context Drawer requests have genuine provider timing & failed retry does NOT pollute next request history
            reqs = sidecar["requests"]
            self.assertEqual(len(reqs), 5)
            self.assertEqual(reqs[0]["timing"]["sentAt"], t0 + 100)
            self.assertEqual(reqs[0]["timing"]["responseAt"], t0 + 350)
            self.assertNotIn("firstTokenAt", reqs[0]["timing"])
            # Request 1 (first OK after failed 502) sees identical messages list as failed Request 0!
            self.assertEqual(reqs[1]["skeleton"]["messages"], reqs[0]["skeleton"]["messages"])
            self.assertEqual(reqs[1]["timing"], {
                "sentAt": t0 + 1000,
                "responseAt": t0 + 1400,
                "firstTokenAt": t0 + 1600,
                "firstToken": "thinking",
            })
            self.assertEqual(reqs[2]["timing"]["firstToken"], "text")
            self.assertEqual(reqs[3]["timing"]["firstToken"], "thinking")
            self.assertEqual(reqs[4]["timing"]["sentAt"], t0 + 9500)


if __name__ == "__main__":
    unittest.main()
