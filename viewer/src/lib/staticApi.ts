/**
 * Static-site transport for the pika web UI (trajectory fork).
 *
 * The upstream UI talks to a pika server. This build is published as plain static files, so
 * every `api/public/v1/*` request is answered here, in the browser, from JSON snapshots that
 * `scripts/pika_snapshot.py` wrote under `data/`. Filtering, pagination, entry ranges, and
 * search are emulated with the server's response shapes; everything else is a 404.
 */
import { withBase } from "./base";

export const STATIC_SITE = true;

type Json = Record<string, unknown>;
type SessionItem = Json & { id: string; project?: string; device?: string; models?: string[]; parentSessionId?: string; startedAt?: string; lastAt?: string };
type EntryItem = Json & { seq: number };
interface SearchDoc { seq: number; entryId?: string; kind: string; at?: string; text: string }
interface SearchSession { sessionId: string; sessionTitle: string; project?: string; lastAt?: string; docs: SearchDoc[] }

function json(body: unknown, status = 200): Response {
	return new Response(status === 204 ? null : JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

const notFound = () => json({ error: "not_found" }, 404);

function page<T>(items: T[], params: URLSearchParams, defaultLimit = 50): { items: T[]; nextCursor: string | null } {
	const offset = Math.max(0, Number(params.get("cursor") ?? 0) || 0);
	const limit = Math.max(1, Number(params.get("limit") ?? defaultLimit) || defaultLimit);
	const slice = items.slice(offset, offset + limit);
	return { items: slice, nextCursor: offset + limit < items.length ? String(offset + limit) : null };
}

export function createStaticFetch(base: string): typeof fetch {
	const cache = new Map<string, Promise<unknown>>();
	const reqToSession = new Map<string, string>();
	const dataUrl = (rel: string) => withBase(base, `data/${rel}`);

	function load<T>(rel: string): Promise<T | undefined> {
		let hit = cache.get(rel);
		if (!hit) {
			hit = fetch(dataUrl(rel)).then(async (r) => (r.ok ? r.json() : undefined)).catch(() => undefined);
			cache.set(rel, hit);
		}
		return hit as Promise<T | undefined>;
	}

	async function file(rel: string): Promise<Response> {
		const body = await load(rel);
		return body === undefined ? notFound() : json(body);
	}

	async function sessions(params: URLSearchParams): Promise<Response> {
		const all = (await load<{ items: SessionItem[] }>("sessions.json"))?.items ?? [];
		const ids = new Set(all.map((s) => s.id));
		const project = params.get("project");
		const device = params.get("device");
		const model = params.get("model");
		const from = params.get("from");
		const to = params.get("to");
		const root = params.get("root") === "true";
		// trajectory fork: sessions translated from mini-swe-agent live on their own page (`source=mswea`);
		// every other list shows only native pi sessions.
		const msweaRaw = await load<{ projects?: string[]; sessions?: Record<string, { task?: string; model?: string; verdict?: string }> }>("mswea-projects.json");
		const mswea = new Set(msweaRaw?.projects ?? []);
		const results = msweaRaw?.sessions ?? {};
		const wantMswea = params.get("source") === "mswea";
		const task = params.get("task");
		const verdict = params.get("verdict");
		const items = all.filter((s) => {
			if (mswea.has(s.project ?? "") !== wantMswea) return false;
			if (task && results[s.id]?.task !== task) return false;
			if (verdict && results[s.id]?.verdict !== verdict) return false;
			if (project && s.project !== project) return false;
			if (device && s.device !== device) return false;
			if (model && !(s.models ?? []).includes(model)) return false;
			if (root && s.parentSessionId && ids.has(s.parentSessionId)) return false;
			if (from && (s.lastAt ?? "") < from) return false;
			if (to && (s.startedAt ?? "") > `${to}T23:59:59.999Z`) return false;
			return true;
		});
		// trajectory fork: the benchmark list goes by task (ids are zero-padded, so plain string order), then by model
		// name ignoring case, before paging, so the order holds across pages and under every filter. Native lists keep
		// their order.
		if (wantMswea) items.sort((a, b) => msweaOrder(results[a.id], results[b.id]) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
		return json(page(items, params));
	}

	async function entries(id: string, params: URLSearchParams): Promise<Response> {
		const all = (await load<{ items: EntryItem[] }>(`s/${id}/entries.json`))?.items;
		if (!all) return notFound();
		for (const e of all) {
			if (typeof e.requestId === "string" && e.requestId) reqToSession.set(e.requestId, id);
		}
		const from = params.has("from") ? Number(params.get("from")) : -Infinity;
		const to = params.has("to") ? Number(params.get("to")) : Infinity;
		const limit = params.has("limit") ? Number(params.get("limit")) : 200;
		return json({ items: all.filter((e) => e.seq >= from && e.seq <= to).slice(0, limit) });
	}

	async function rawEntry(id: string, seq: string): Promise<Response> {
		const all = (await load<{ items: EntryItem[] }>(`s/${id}/entries.json`))?.items;
		const hit = all?.find((e) => String(e.seq) === seq);
		if (hit && "raw" in hit) return json(hit.raw);
		return file(`s/${id}/raw/${seq}.json`);
	}

	async function trace(id: string): Promise<Response> {
		const body = await load<Json>(`s/${id}/trace.json`);
		if (!body) return notFound();
		const records = Array.isArray(body.records) ? (body.records as Json[]) : [];
		for (const r of records) {
			if (typeof r.requestId === "string" && r.requestId) reqToSession.set(r.requestId, id);
		}
		return json(body);
	}

	let searchDataPromise: Promise<SearchSession[]> | null = null;
	async function loadSearchSessions(): Promise<SearchSession[]> {
		if (!searchDataPromise) {
			searchDataPromise = (async () => {
				const manifest = await load<{ chunks?: string[] }>("search-manifest.json");
				if (manifest?.chunks?.length) {
					const parts = await Promise.all(
						manifest.chunks.map((c) => load<{ sessions?: SearchSession[] }>(c)),
					);
					return parts.flatMap((p) => p?.sessions ?? []);
				}
				return (await load<{ sessions?: SearchSession[] }>("search.json"))?.sessions ?? [];
			})();
		}
		return searchDataPromise;
	}

	async function request(id: string): Promise<Response> {
		let req: Record<string, unknown> | undefined;
		let sid = reqToSession.get(id);
		if (!sid) {
			const idx = await load<Record<string, string>>("requests-index.json");
			if (idx && typeof idx[id] === "string") {
				sid = idx[id];
				reqToSession.set(id, sid);
			}
		}
		if (sid) {
			const bundle = await load<Record<string, Record<string, unknown>>>(`s/${sid}/requests.json`);
			req = bundle?.[id];
		}
		if (!req) {
			req = await load<Record<string, unknown>>(`requests/${id}.json`);
		}
		if (!req) return notFound();
		const blobSid = typeof req._blobsSession === "string" ? req._blobsSession : null;
		if (blobSid && req.payload && typeof req.payload === "object") {
			const blobs = (await load<Record<string, unknown>>(`s/${blobSid}/req-blobs.json`)) ?? {};
			const payload = { ...(req.payload as Record<string, unknown>) };
			const resolveRef = (v: unknown): unknown => {
				if (v && typeof v === "object" && "$ref" in (v as Record<string, unknown>)) {
					const key = String((v as Record<string, unknown>).$ref);
					return key in blobs ? blobs[key] : v;
				}
				return v;
			};
			if (payload.systemPrompt) payload.systemPrompt = resolveRef(payload.systemPrompt);
			if (Array.isArray(payload.messages)) payload.messages = payload.messages.map(resolveRef);
			const { _blobsSession: _, ...clean } = req;
			return json({ ...clean, payload });
		}
		return json(req);
	}

	async function search(params: URLSearchParams): Promise<Response> {
		const q = (params.get("q") ?? "").trim().toLowerCase();
		const terms = q.split(/\s+/).filter(Boolean);
		const project = params.get("project");
		const device = params.get("device");
		const group = params.get("group") === "entry" ? "entry" : "session";
		const sort = params.get("sort") === "relevance" ? "relevance" : "newest";
		if (!terms.length) return json({ items: [], nextCursor: null });
		const data = await loadSearchSessions();

		let allowedDevices: Set<string> | undefined;
		if (device) {
			const allSessions = (await load<{ items: SessionItem[] }>("sessions.json"))?.items ?? [];
			allowedDevices = new Set(allSessions.filter((s) => s.device === device).map((s) => s.id));
		}

		const scoreText = (text: string, title?: string): number => {
			const lower = text.toLowerCase();
			let score = 0;
			for (const t of terms) {
				let idx = 0;
				let count = 0;
				while ((idx = lower.indexOf(t, idx)) !== -1 && count < 20) {
					count++;
					idx += t.length;
				}
				score += count;
				if (title && title.toLowerCase().includes(t)) score += 5;
			}
			return score;
		};

		if (group === "entry") {
			const hits: Array<{
				sessionId: string;
				sessionTitle: string;
				seq: number;
				entryId?: string;
				kind: string;
				snippet: string;
				at?: string;
				_score: number;
			}> = [];
			for (const s of data) {
				if (project && s.project !== project) continue;
				if (allowedDevices && !allowedDevices.has(s.sessionId)) continue;
				for (const d of s.docs) {
					const text = d.text.toLowerCase();
					if (!terms.every((t) => text.includes(t))) continue;
					hits.push({
						sessionId: s.sessionId,
						sessionTitle: s.sessionTitle,
						seq: d.seq,
						entryId: d.entryId,
						kind: d.kind,
						snippet: snippet(d.text, terms),
						at: d.at,
						_score: sort === "relevance" ? scoreText(d.text, s.sessionTitle) : 0,
					});
				}
			}
			if (sort === "relevance") {
				hits.sort((a, b) => b._score - a._score || String(b.at ?? "").localeCompare(String(a.at ?? "")) || b.seq - a.seq);
			} else {
				hits.sort((a, b) => String(b.at ?? "").localeCompare(String(a.at ?? "")) || b.seq - a.seq);
			}
			const paged = page(
				hits.map(({ _score: _, ...hit }) => hit),
				params,
				50,
			);
			return json(paged);
		}

		const items: Array<{
			sessionId: string;
			sessionTitle: string;
			project?: string;
			lastAt?: string;
			matches: number;
			hits: Array<{ sessionId: string; sessionTitle: string; seq: number; entryId?: string; kind: string; snippet: string; at?: string }>;
			_score: number;
		}> = [];
		for (const s of data) {
			if (project && s.project !== project) continue;
			if (allowedDevices && !allowedDevices.has(s.sessionId)) continue;
			const docs = s.docs.filter((d) => {
				const text = d.text.toLowerCase();
				return terms.every((t) => text.includes(t));
			});
			if (!docs.length) continue;
			const rankedDocs =
				sort === "relevance"
					? [...docs].sort((a, b) => scoreText(b.text, s.sessionTitle) - scoreText(a.text, s.sessionTitle) || b.seq - a.seq)
					: [...docs].sort((a, b) => b.seq - a.seq);
			const bestScore = sort === "relevance" ? scoreText(rankedDocs[0].text, s.sessionTitle) + Math.min(docs.length, 10) : 0;
			items.push({
				sessionId: s.sessionId,
				sessionTitle: s.sessionTitle,
				project: s.project,
				lastAt: s.lastAt,
				matches: docs.length,
				hits: rankedDocs.slice(0, 5).map((d) => ({
					sessionId: s.sessionId,
					sessionTitle: s.sessionTitle,
					seq: d.seq,
					entryId: d.entryId,
					kind: d.kind,
					snippet: snippet(d.text, terms),
					at: d.at,
				})),
				_score: bestScore,
			});
		}
		if (sort === "relevance") {
			items.sort((a, b) => b._score - a._score || String(b.lastAt ?? "").localeCompare(String(a.lastAt ?? "")));
		} else {
			items.sort((a, b) => String(b.lastAt ?? "").localeCompare(String(a.lastAt ?? "")));
		}
		return json(
			page(
				items.map(({ _score: _, ...item }) => item),
				params,
				20,
			),
		);
	}

	return async (input: RequestInfo | URL, init?: RequestInit) => {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		const url = new URL(raw, window.location.origin);
		let path = url.pathname;
		const prefix = base === "/" ? "/" : `${base}/`;
		if (path.startsWith(prefix)) path = path.slice(prefix.length);
		path = path.replace(/^\/+/, "");
		const params = url.searchParams;
		const method = (init?.method ?? "GET").toUpperCase();

		if (path === "api/health") return file("health.json");
		if (!path.startsWith("api/public/v1/")) return json({ error: "unauthorized" }, 401);
		const route = path.slice("api/public/v1/".length).split("/").map(decodeURIComponent);
		if (method !== "GET") return json(null, 204); // visitor-view and other beacons

		const [head, id, sub, seq, leaf] = route;
		switch (head) {
			case "facets":
				return file("facets.json");
			case "sessions":
				if (!id) return sessions(params);
				if (!sub) return file(`s/${id}/session.json`);
				if (sub === "trace") return trace(id);
				if (sub === "tree") return file(`s/${id}/tree.json`);
				if (sub === "turns") {
					const turns = await load<{ items: unknown[] }>(`s/${id}/turns.json`);
					return turns ? json(page(turns.items, params)) : notFound();
				}
				if (sub === "updates") return file(`s/${id}/updates.json`);
				if (sub === "entries" && seq === undefined) return entries(id, params);
				if (sub === "entries" && leaf === "raw" && seq !== undefined) return rawEntry(id, seq);
				return notFound();
			case "statistics": {
				const days = params.get("days") ?? "30";
				return file(`stats/statistics_${days}_${params.get("excludeUnpublished") === "true"}.json`);
			}
			case "usage": {
				const days = params.get("days") ?? "30";
				const by = params.get("by") || "total";
				const interval = params.get("interval") || "default";
				return file(`stats/usage_${days}_${by}_${interval}_${params.get("excludeUnpublished") === "true"}.json`);
			}
			case "search":
				return search(params);
			case "requests":
				return id ? request(id) : notFound();
			default:
				return notFound();
		}
	};
}

const MODEL_BASE = new Intl.Collator("en", { sensitivity: "base" });
const MODEL_FULL = new Intl.Collator("en");

/** Task first, then model, case-insensitively (a case-sensitive pass breaks ties); sessions without either go last. */
function msweaOrder(a: { task?: string; model?: string } | undefined, b: { task?: string; model?: string } | undefined): number {
	const ta = a?.task ?? "\uffff";
	const tb = b?.task ?? "\uffff";
	if (ta !== tb) return ta < tb ? -1 : 1;
	const ma = a?.model ?? "\uffff";
	const mb = b?.model ?? "\uffff";
	return MODEL_BASE.compare(ma, mb) || MODEL_FULL.compare(ma, mb);
}

function snippet(text: string, terms: string[]): string {
	const lower = text.toLowerCase();
	const at = Math.max(0, lower.indexOf(terms[0]));
	const start = Math.max(0, at - 60);
	const end = Math.min(text.length, at + 120);
	let out = text.slice(start, end);
	for (const term of terms) {
		const re = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi");
		out = out.replace(re, (m) => `<mark>${m}</mark>`);
	}
	return `${start > 0 ? "…" : ""}${out}${end < text.length ? "…" : ""}`;
}

/** The static copy of an entry's raw line (fallback URL; in static mode UI opens a Blob tab from entries.json). */
export function staticRawUrl(base: string, sessionId: string, seq: number): string {
	return withBase(base, `data/s/${encodeURIComponent(sessionId)}/raw/${seq}.json`);
}

/** Open an entry's raw JSON in a new browser tab without requiring per-entry static raw/*.json files. */
export function openStaticRawEntry(raw: unknown): void {
	const text = typeof raw === "string" ? raw : JSON.stringify(raw, null, 2);
	const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
	window.open(url, "_blank", "noopener,noreferrer");
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
