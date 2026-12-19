#!/usr/bin/env python3
"""Snapshot pika's anonymous read API (published projects only) into static JSON files.

    python3 pika_snapshot.py --server http://127.0.0.1:7171 --out site/data

The patched pika web UI (web/src/lib/staticApi.ts) answers every `api/public/v1/*` request
from these files, so the published site needs no backend. Layout:

    data/health.json, facets.json, sessions.json (every published session)
    data/s/<id>/{session,trace,tree,turns,entries,updates,requests,req-blobs}.json
    data/requests-index.json (requestId -> sessionId map for bundled per-session requests)
    data/stats/statistics_<days>_<exclude>.json
    data/stats/usage_<days>_<by>_<interval>_<exclude>.json
    data/search-manifest.json + data/search/p*.json (sharded <=12 MiB search chunks)

Everything the public API returns is already credential-scrubbed by pika; secrets listed in
~/.config/trajectory-render/redact.txt (if present) are masked on top of that.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

SECRET_RE = re.compile(
    r"-----BEGIN (?:(?:RSA|EC|OPENSSH) )?PRIVATE KEY-----|"
    r"(?:ghp_|github_pat_|pkn_|sk-)[A-Za-z0-9_-]{16,}|"
    r"https?://api\.render\.com/deploy/[^\s\"'<>]+|"
    r"/home/shiqilong|/data/shared/benchmarks/dgx-synth",
    re.I,
)

DAYS = ["7", "30", "90", "all"]
EXCLUDE = ["false", "true"]
BY = ["", "model", "project"]


def load_literals() -> list:
    p = Path(os.environ.get("TRAJECTORY_REDACT_FILE", "~/.config/trajectory-render/redact.txt")).expanduser()
    if not p.is_file():
        return []
    vals = [l.strip() for l in p.read_text().splitlines() if l.strip() and not l.startswith("#") and len(l.strip()) >= 6]
    return sorted(set(vals), key=len, reverse=True)


class Client:
    def __init__(self, server: str):
        self.base = server.rstrip("/") + "/"
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def get(self, path: str, **params) -> object:
        q = {k: v for k, v in params.items() if v not in (None, "")}
        url = self.base + path + ("?" + urllib.parse.urlencode(q) if q else "")
        with self.opener.open(url, timeout=120) as r:
            return json.loads(r.read().decode())

    def pages(self, path: str, limit: int = 200, **params) -> list:
        items, cursor = [], None
        while True:
            page = self.get(path, limit=limit, cursor=cursor, **params)
            items.extend(page.get("items", []))
            cursor = page.get("nextCursor")
            if not cursor:
                return items


def message_text(msg: dict) -> str:
    c = msg.get("content")
    if isinstance(c, str):
        return c
    out = []
    for b in c or []:
        t = b.get("type")
        if t == "text":
            out.append(b.get("text", ""))
        elif t == "thinking":
            out.append(b.get("thinking", ""))
        elif t == "toolCall":
            args = b.get("arguments") or {}
            out.extend(str(v) for v in (args.values() if isinstance(args, dict) else [args]))
    return "\n".join(out)


SEARCH_KIND = {"user": "user", "assistant": "assistant", "toolResult": "tool-result"}


def search_docs(entries: list) -> list:
    docs = []
    for e in entries:
        raw = e.get("raw")
        try:
            line = json.loads(raw) if isinstance(raw, str) else raw
        except ValueError:
            continue
        if not isinstance(line, dict):
            continue
        if line.get("type") == "message":
            msg = line.get("message") or {}
            kind = SEARCH_KIND.get(msg.get("role"))
            if not kind:
                continue
            text = message_text(msg)
        elif line.get("type") == "compaction":
            kind, text = "compaction", line.get("summary", "")
        else:
            continue
        if text.strip():
            docs.append({"seq": e['seq'], "entryId": e.get("id"), "kind": kind, "at": e.get("timestamp"), "text": text[:2500]})  # keep browser search RAM & git chunks lean
    return docs


def collect_request_ids(obj, out: set[str]) -> None:
    if isinstance(obj, dict):
        rid = obj.get("requestId")
        if isinstance(rid, str) and rid:
            out.add(rid)
        for v in obj.values():
            collect_request_ids(v, out)
    elif isinstance(obj, list):
        for v in obj:
            collect_request_ids(v, out)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--server", default="http://127.0.0.1:7171")
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--no-requests", action="store_true", help="skip exporting expanded requests/<id>.json for Context Drawer")
    args = ap.parse_args()

    api = Client(args.server)
    pub = "api/public/v1/"
    out: Path = args.out
    if out.exists():
        shutil.rmtree(out)
    files: dict = {}

    def put(rel: str, obj) -> None:
        files[rel] = obj

    put("health.json", api.get("api/health"))
    put("facets.json", api.get(pub + "facets"))
    sessions = api.pages(pub + "sessions")
    put("sessions.json", {"items": sessions})

    search = []
    request_ids: set[str] = set()
    # Only expose scrubbed Context Drawer requests for explicitly opted-in Harbor benchmark projects
    # (never expose legacy personal/trial sessions' raw owner requests).
    req_projects = {p.strip() for p in os.environ.get("PIKA_PUBLIC_REQUEST_PROJECTS", "netbench-v9,netbench-v9-ds1214,netbench-v9-agy40,netbench-v9-final40-evo,netbench-v9-evo,netbench-v9-breakthroughs,netbench-v10-realnet,netbench-v10-evo").split(",") if p.strip()}
    for s in sessions:
        sid = s["id"]
        d = f"s/{sid}/"
        put(d + "session.json", api.get(pub + f"sessions/{sid}"))
        trace_obj = api.get(pub + f"sessions/{sid}/trace")
        put(d + "tree.json", api.get(pub + f"sessions/{sid}/tree"))
        turns_obj = {"items": api.pages(pub + f"sessions/{sid}/turns")}
        put(d + "turns.json", turns_obj)
        entries = api.get(pub + f"sessions/{sid}/entries", **{"from": 0, "limit": 1_000_000})["items"]
        if not args.no_requests and s.get("project") in req_projects:
            try:
                owner_trace = api.get(f"api/v1/sessions/{sid}/trace")
                seq_to_rid = {
                    rec["seq"]: rec["requestId"]
                    for rec in (owner_trace.get("records") or [])
                    if rec.get("kind") == "llm" and rec.get("seq") is not None and rec.get("requestId")
                }
                if seq_to_rid:
                    for rec in (trace_obj.get("records") or []):
                        if rec.get("kind") == "llm" and rec.get("seq") in seq_to_rid:
                            rec["requestId"] = seq_to_rid[rec["seq"]]
                    for e in entries:
                        if e.get("seq") in seq_to_rid:
                            e["requestId"] = seq_to_rid[e["seq"]]
                    request_ids.update(seq_to_rid.values())
            except urllib.error.HTTPError:
                pass
        # Propagate genuine firstContentAt (thinking -> formal output boundary) stored on assistant entries into trace.json
        seq_to_first_content: dict[int, int] = {}
        for e in entries:
            raw_e = e.get("raw")
            if isinstance(raw_e, str):
                try:
                    raw_e = json.loads(raw_e)
                except Exception:
                    raw_e = None
            if isinstance(raw_e, dict):
                msg_e = raw_e.get("message")
                if isinstance(msg_e, dict) and isinstance(msg_e.get("firstContentAt"), int) and e.get("seq") is not None:
                    seq_to_first_content[int(e["seq"])] = int(msg_e["firstContentAt"])
        if seq_to_first_content:
            for rec in (trace_obj.get("records") or []):
                if rec.get("kind") == "llm" and rec.get("seq") in seq_to_first_content:
                    rec["firstContentAt"] = seq_to_first_content[int(rec["seq"])]
        put(d + "trace.json", trace_obj)
        put(d + "entries.json", {"items": entries})
        put(d + "updates.json", api.get(pub + f"sessions/{sid}/updates", since=10**9))
        search.append({"sessionId": sid, "sessionTitle": s.get("title"), "project": s.get("project"),
                       "lastAt": s.get("lastAt"), "docs": search_docs(entries)})

    # Shard search index into <=12 MiB chunks so GitHub's 50 MB warning / 100 MB hard limit is never hit
    MAX_SEARCH_CHUNK_BYTES = 12 * 1024 * 1024
    chunk_names: list[str] = []
    cur_chunk: list = []
    cur_bytes = 0
    for sdoc in search:
        s_len = len(json.dumps(sdoc, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
        if cur_chunk and cur_bytes + s_len > MAX_SEARCH_CHUNK_BYTES:
            cname = f"search/p{len(chunk_names):02d}.json"
            put(cname, {"sessions": cur_chunk})
            chunk_names.append(cname)
            cur_chunk, cur_bytes = [], 0
        cur_chunk.append(sdoc)
        cur_bytes += s_len
    if cur_chunk or not chunk_names:
        cname = f"search/p{len(chunk_names):02d}.json"
        put(cname, {"sessions": cur_chunk})
        chunk_names.append(cname)
    put("search-manifest.json", {"chunks": chunk_names})

    # Export Context Drawer requests with lossless per-session content-addressed blob deduplication
    # AND per-session bundling (`s/<sid>/requests.json` + `requests-index.json`) to avoid O(N) tiny files
    # in git/Render static hosting while making Context Drawer turn-switching instant in the browser.
    req_exported, req_bytes = 0, 0
    session_blobs: dict[str, dict[str, object]] = {}
    session_requests: dict[str, dict[str, object]] = {}
    req_index: dict[str, str] = {}
    if not args.no_requests and request_ids:
        for rid in sorted(request_ids):
            try:
                robj = api.get(f"api/v1/requests/{urllib.parse.quote(rid, safe='')}")
                if isinstance(robj, dict) and robj.get("sessionId"):
                    bsid = str(robj["sessionId"])
                    if isinstance(robj.get("payload"), dict):
                        bmap = session_blobs.setdefault(bsid, {})

                        def intern(val: object) -> dict[str, str]:
                            raw_v = json.dumps(val, ensure_ascii=False, separators=(",", ":"), sort_keys=True).encode("utf-8")
                            hk = hashlib.sha256(raw_v).hexdigest()[:16]
                            bmap.setdefault(hk, val)
                            return {"$ref": hk}

                        payload = dict(robj["payload"])
                        if isinstance(payload.get("systemPrompt"), str) and len(payload["systemPrompt"]) > 256:
                            payload["systemPrompt"] = intern(payload["systemPrompt"])
                        if isinstance(payload.get("messages"), list):
                            payload["messages"] = [intern(m) for m in payload["messages"]]
                        robj = {**robj, "_blobsSession": bsid, "payload": payload}
                    session_requests.setdefault(bsid, {})[rid] = robj
                    req_index[rid] = bsid
                else:
                    put(f"requests/{rid}.json", robj)
                req_exported += 1
            except urllib.error.HTTPError:
                continue
        for bsid, rmap in session_requests.items():
            if rmap:
                put(f"s/{bsid}/requests.json", rmap)
        for bsid, bmap in session_blobs.items():
            if bmap:
                put(f"s/{bsid}/req-blobs.json", bmap)
        if req_index:
            put("requests-index.json", req_index)

    for days in DAYS:
        for ex in EXCLUDE:
            put(f"stats/statistics_{days}_{ex}.json", api.get(pub + "statistics", days=days, excludeUnpublished=ex))
            for by in BY:
                put(f"stats/usage_{days}_{by or 'total'}_default_{ex}.json",
                    api.get(pub + "usage", days=days, by=by, excludeUnpublished=ex))
    put("stats/usage_all_model_month_false.json", api.get(pub + "usage", days="all", by="model", interval="month", excludeUnpublished="false"))

    literals = load_literals()
    total = 0
    for rel, obj in files.items():
        text = json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
        for lit in literals:
            text = text.replace(lit, "[REDACTED]")
        text = SECRET_RE.sub("[REDACTED]", text)
        p = out / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(text, encoding="utf-8")
        sz = len(text.encode())
        total += sz
        if rel.startswith("requests/") or rel == "requests-index.json" or rel.endswith("/requests.json") or rel.endswith("/req-blobs.json"):
            req_bytes += sz
    print(f"wrote {len(files)} files, {total / 1024:.0f} KiB ({req_exported} requests / {req_bytes / 1024:.0f} KiB, {len(chunk_names)} search chunks), {len(sessions)} sessions -> {out}")


if __name__ == "__main__":
    main()
