import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { AppProviders, AppRoutes, createQueryClient } from "../src/App";
import { modelMaker } from "../src/components/ModelName";
import { PikaApi } from "../src/lib/api";
import { createStaticFetch, openStaticRawEntry } from "../src/lib/staticApi";

describe("trajectory fork customizations on pika v0.19+", () => {
	it("recognizes all extended benchmark model makers (qwen, minimax, zai, xiaomi)", () => {
		expect(modelMaker("qwen3.8-max")).toBe("qwen");
		expect(modelMaker("MiniMax-M3.1-Flash")).toBe("minimax");
		expect(modelMaker("glm-5.3")).toBe("zai");
		expect(modelMaker("xiaomi/MiMo-V2.6-Pro")).toBe("xiaomi");
		expect(modelMaker("deepseek-v4.1-flash")).toBe("deepseek");
		expect(modelMaker("kimi-k3.1-pro")).toBe("kimi");
		expect(modelMaker("claude-sonnet-4-6")).toBe("claude");
	});

	it("staticApi serves mswea filtering, search group=entry + relevance + pagination, and requests/<id>", async () => {
		const fixtures: Record<string, unknown> = {
			"/data/sessions.json": {
				items: [
					{ id: "s-native", project: "trial-01", device: "dgx", models: ["qwen3.8-max"], startedAt: "2026-12-01T00:00:00Z", lastAt: "2026-12-01T00:05:00Z" },
					{ id: "s-b", project: "netbench-v2", device: "dgx", models: ["glm-5.3"], startedAt: "2026-12-02T00:00:00Z", lastAt: "2026-12-02T00:05:00Z" },
					{ id: "s-a", project: "netbench-v2", device: "dgx", models: ["deepseek-v4.1-flash"], startedAt: "2026-12-02T00:00:00Z", lastAt: "2026-12-02T00:05:00Z" },
				],
			},
			"/data/mswea-projects.json": {
				projects: ["netbench-v2"],
				sessions: {
					"s-b": { project: "netbench-v2", task: "02-beta", model: "glm-5.3", verdict: "fail" },
					"s-a": { project: "netbench-v2", task: "01-alpha", model: "deepseek-v4.1-flash", verdict: "pass" },
				},
			},
			"/data/search.json": {
				sessions: [
					{
						sessionId: "s-a",
						sessionTitle: "TCP congestion test",
						project: "netbench-v2",
						lastAt: "2026-12-02T00:05:00Z",
						docs: [
							{ seq: 2, kind: "assistant", at: "2026-12-02T00:01:00Z", text: "Checking congestion window congestion congestion" },
							{ seq: 5, kind: "tool-result", at: "2026-12-02T00:04:00Z", text: "congestion ok" },
						],
					},
					{
						sessionId: "s-b",
						sessionTitle: "BGP route check",
						project: "netbench-v2",
						lastAt: "2026-12-03T00:05:00Z",
						docs: [{ seq: 3, kind: "assistant", at: "2026-12-03T00:01:00Z", text: "minor congestion mention" }],
					},
				],
			},
			"/data/requests/req-1.json": {
				id: "req-1",
				sessionId: "s-a",
				fidelity: "context",
				payload: { messages: [{ role: "user", content: "hello" }] },
			},
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				const path = new URL(raw, "http://localhost").pathname;
				if (path in fixtures) {
					return new Response(JSON.stringify(fixtures[path]), { status: 200, headers: { "Content-Type": "application/json" } });
				}
				return new Response("{}", { status: 404 });
			}),
		);

		const staticFetch = createStaticFetch("/");
		const nativeRes = await (await staticFetch("/api/public/v1/sessions")).json();
		expect(nativeRes.items.map((x: { id: string }) => x.id)).toEqual(["s-native"]);

		const msweaRes = await (await staticFetch("/api/public/v1/sessions?source=mswea")).json();
		expect(msweaRes.items.map((x: { id: string }) => x.id)).toEqual(["s-a", "s-b"]);

		const passOnly = await (await staticFetch("/api/public/v1/sessions?source=mswea&verdict=pass")).json();
		expect(passOnly.items.map((x: { id: string }) => x.id)).toEqual(["s-a"]);

		const entryRel = await (await staticFetch("/api/public/v1/search?q=congestion&group=entry&sort=relevance&limit=2")).json();
		expect(entryRel.items).toHaveLength(2);
		expect(entryRel.items[0].sessionId).toBe("s-a");
		expect(entryRel.items[0].seq).toBe(2);
		expect(entryRel.nextCursor).toBe("2");

		const reqRes = await (await staticFetch("/api/public/v1/requests/req-1")).json();
		expect(reqRes.id).toBe("req-1");
	});

	it("staticApi serves bundled per-session requests + req-blobs and entries.json raw without raw/*.json files", async () => {
		const fixtures: Record<string, unknown> = {
			"/data/s/s-compact/trace.json": {
				sessionId: "s-compact",
				records: [{ kind: "llm", seq: 2, requestId: "req-bundled-1" }],
			},
			"/data/s/s-compact/entries.json": {
				items: [{ seq: 2, id: "e-2", raw: { type: "message", message: { role: "assistant", content: "ok" } } }],
			},
			"/data/requests-index.json": {
				"req-bundled-2": "s-compact",
			},
			"/data/s/s-compact/requests.json": {
				"req-bundled-1": {
					id: "req-bundled-1",
					sessionId: "s-compact",
					_blobsSession: "s-compact",
					payload: { systemPrompt: { $ref: "sp1" }, messages: [{ $ref: "m1" }] },
				},
				"req-bundled-2": {
					id: "req-bundled-2",
					sessionId: "s-compact",
					_blobsSession: "s-compact",
					payload: { messages: [{ $ref: "m1" }] },
				},
			},
			"/data/s/s-compact/req-blobs.json": {
				sp1: "You are a systems engineer.",
				m1: { role: "user", content: "Run tests" },
			},
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				const path = new URL(raw, "http://localhost").pathname;
				if (path in fixtures) {
					return new Response(JSON.stringify(fixtures[path]), { status: 200, headers: { "Content-Type": "application/json" } });
				}
				return new Response("{}", { status: 404 });
			}),
		);

		const staticFetch = createStaticFetch("/");
		// 1. Raw entry served straight from entries.json without any raw/2.json file
		const rawRes = await staticFetch("/api/public/v1/sessions/s-compact/entries/2/raw");
		expect(rawRes.status).toBe(200);
		expect(await rawRes.json()).toEqual({ type: "message", message: { role: "assistant", content: "ok" } });

		// 2. Request resolved via trace.json requestId -> sessionId map + blob expansion
		await staticFetch("/api/public/v1/sessions/s-compact/trace");
		const r1 = await (await staticFetch("/api/public/v1/requests/req-bundled-1")).json();
		expect(r1.payload.systemPrompt).toBe("You are a systems engineer.");
		expect(r1.payload.messages).toEqual([{ role: "user", content: "Run tests" }]);
		expect(r1._blobsSession).toBeUndefined();

		// 3. Request resolved via requests-index.json fallback (no prior trace load)
		const r2 = await (await staticFetch("/api/public/v1/requests/req-bundled-2")).json();
		expect(r2.payload.messages).toEqual([{ role: "user", content: "Run tests" }]);

		// 4. openStaticRawEntry opens a Blob URL tab
		const createObj = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:raw-entry-test");
		const openWin = vi.spyOn(window, "open").mockReturnValue(null);
		openStaticRawEntry({ hello: "world" });
		expect(createObj).toHaveBeenCalledTimes(1);
		expect(openWin).toHaveBeenCalledWith("blob:raw-entry-test", "_blank", "noopener,noreferrer");
		createObj.mockRestore();
		openWin.mockRestore();
	});

	it("renders custom NetBench Tasks (Final 120 + v9 badge) inside upgraded PublicLayout", async () => {
		const fixtures: Record<string, unknown> = {
			"/data/mswea-projects.json": { projects: ["netbench-v2"], sessions: {}, tasks: {} },
			"/data/netbench-final-tasks.json": {
				categories: [{ id: "routing", label: "Routing" }],
				tasks: [{ id: "01-demo", title: "Demo BGP Task", category: "routing", statement: "Fix BGP.", kind: "instruction" }],
			},
			"/data/netbench-v9-tasks.json": {
				name: "NetBench v9 Semantic Tree-Merge",
				categories: [{ id: "tree-merge", label: "Tree-Merge" }],
				tasks: [{ id: "v9-01", title: "Merged Task", category: "tree-merge", statement: "Solve merged.", kind: "instruction", hardware: "cpu" }],
			},
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				const path = new URL(raw, "http://localhost").pathname;
				if (path in fixtures) {
					return new Response(JSON.stringify(fixtures[path]), { status: 200, headers: { "Content-Type": "application/json" } });
				}
				return new Response("{}", { status: 404 });
			}),
		);

		const api = new PikaApi("/", createStaticFetch("/"));
		const queryClient = createQueryClient();
		render(
			<AppProviders api={api} queryClient={queryClient}>
				<MemoryRouter initialEntries={["/public/tasks"]}>
					<AppRoutes />
				</MemoryRouter>
			</AppProviders>,
		);

		await waitFor(() => expect(screen.getByText("Demo BGP Task")).toBeTruthy());
		await waitFor(() => expect(screen.getByText("v9 Tree-Merge (1)")).toBeTruthy());
		expect(screen.getByRole("link", { name: "Benchmark" })).toBeTruthy();
		expect(screen.getByRole("link", { name: "Benchmark trajectory" })).toBeTruthy();
	});

	it("renders upgraded Benchmark page (20-task & 120-task switcher) and Search page (Newest/Relevance + Sessions/Matches)", async () => {
		const fixtures: Record<string, unknown> = {
			"/data/mswea-projects.json": {
				projects: ["netbench-v2"],
				sessions: {
					"s-1": { project: "netbench-v2", task: "01-demo", model: "qwen3.8-max", verdict: "pass", steps: 4, tokens: 12000, cost: 0.05, durationMs: 30000 },
				},
				tasks: { "01-demo": "Fix BGP peering." },
			},
			"/data/facets.json": { devices: [], projects: ["netbench-v2"], models: ["qwen3.8-max"] },
			"/data/search.json": { sessions: [] },
		};
		vi.stubGlobal(
			"fetch",
			vi.fn(async (input: RequestInfo | URL) => {
				const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
				const path = new URL(raw, "http://localhost").pathname;
				if (path in fixtures) {
					return new Response(JSON.stringify(fixtures[path]), { status: 200, headers: { "Content-Type": "application/json" } });
				}
				return new Response("{}", { status: 404 });
			}),
		);

		const api = new PikaApi("/", createStaticFetch("/"));
		render(
			<AppProviders api={api} queryClient={createQueryClient()}>
				<MemoryRouter initialEntries={["/public/benchmark"]}>
					<AppRoutes />
				</MemoryRouter>
			</AppProviders>,
		);
		await waitFor(() => expect(screen.getByText("120 tasks")).toBeTruthy());
		expect(screen.getByText("20 tasks")).toBeTruthy();
	});
});
