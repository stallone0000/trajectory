import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppProviders, AppRoutes, createQueryClient } from "../src/App";
import { PikaApi } from "../src/lib/api";
import {
	filterEvolutionTasks,
	formatDiffCompact,
	formatMinutes,
	formatSubcheckLabel,
	type EvolutionCatalog,
	type EvolutionTaskSummary,
} from "../src/pages/EvolutionExplorer";

const SAMPLE_TASKS: EvolutionTaskSummary[] = [
	{
		id: "807-merge-l1-skyshare-beam-x-atlas-backhaul",
		number: 807,
		title: "Live satellite relay control",
		subdomain: "satellite",
		categoryLabel: "Satellite and non-terrestrial networking",
		sourcePool: "v8-kept",
		origin: "v8-codex",
		hardware: "cpu",
		gpuRequired: false,
		reviewScore: 100,
		finalRound: 1,
		evolved: true,
		deepseekSolvedEvo: true,
		deepseek1214SolvedEvo: true,
		parentA: "351-atlas-backhaul",
		parentB: "412-skyshare",
		inspiredBy: { title: "SkyShare × Atlas", venue: "SIGCOMM 2025" },
		couplingTheme: "Joint beam assignment and backhaul battery recovery",
		forwardCoupling: "Beam allocation shapes battery drain",
		feedbackCoupling: "Battery state shifts link budgets",
		versions: [
			{
				round: 0,
				roundId: "round-0",
				versionTaskId: "807-merge-l1-skyshare-beam-x-atlas-backhaul__round-0",
				isFinal: false,
				label: "R0 · Initial",
				versionTag: "1.0.0",
				instructionLines: 23,
				contractPath: "environment/CONTRACT.md",
				contractLines: 240,
				publicFileCount: 16,
				diffFromPrev: null,
				sol62m: {
					verdict: "pass",
					reward: 1,
					subcheckPassed: 44,
					subcheckTotal: 44,
					subcheckPct: 100,
					turns: 26,
					durationSec: 641.6,
					detail: "r0 breakthrough · hidden tests 44/44",
					sessionId: "sess-807-sol-r0",
					project: "netbench-v9-final40-evo",
				},
				deepseek: {
					passAvg2: 1,
					totalAvg2: 2,
					passAll: 1,
					totalAll: 2,
					meanSubcheckPct: 69.3,
					bestSubcheckPct: 100,
					runs: [
						{
							sample: 1,
							verdict: "pass",
							reward: 1,
							subcheckPassed: 44,
							subcheckTotal: 44,
							subcheckPct: 100,
							turns: 112,
							durationSec: 2100,
							timeout: false,
							detail: "hidden tests 44/44",
							sessionId: "sess-807-ds-r0-s1",
							project: "netbench-v9-final40-evo",
						},
						{
							sample: 2,
							verdict: "fail",
							reward: 0,
							subcheckPassed: 17,
							subcheckTotal: 44,
							subcheckPct: 38.6,
							turns: 120,
							durationSec: 3200,
							timeout: false,
							detail: "hidden tests 17/44",
							sessionId: "sess-807-ds-r0-s2",
							project: "netbench-v9-final40-evo",
						},
					],
				},
				deepseek1214: {
					passAvg2: 2,
					totalAvg2: 2,
					passAll: 2,
					totalAll: 2,
					meanSubcheckPct: 100,
					bestSubcheckPct: 100,
					runs: [
						{
							sample: 1,
							verdict: "pass",
							reward: 1,
							subcheckPassed: 44,
							subcheckTotal: 44,
							subcheckPct: 100,
							turns: 72,
							durationSec: 1850,
							timeout: false,
							detail: "hidden tests 44/44",
							sessionId: "sess-807-ds1214-r0-s1",
							project: "netbench-v9-ds1214",
						},
					],
				},
				qwen4: {
					passAvg2: 0,
					totalAvg2: 2,
					passAll: 0,
					totalAll: 2,
					meanSubcheckPct: 0,
					bestSubcheckPct: 0,
					runs: [
						{
							sample: 1,
							verdict: "fail",
							reward: 0,
							subcheckPassed: 0,
							subcheckTotal: 44,
							subcheckPct: 0,
							turns: 65,
							durationSec: 7200,
							timeout: true,
							detail: "AgentTimeoutError (7200s)",
							sessionId: "sess-807-q4-r0-s1",
							project: "netbench-v9-final40-evo",
						},
					],
				},
			},
			{
				round: 1,
				roundId: "round-1",
				versionTaskId: "807-merge-l1-skyshare-beam-x-atlas-backhaul",
				isFinal: true,
				label: "R1 · Final",
				versionTag: "2.0.0",
				instructionLines: 25,
				contractPath: "environment/CONTRACT.md",
				contractLines: 358,
				publicFileCount: 26,
				diffFromPrev: {
					fromRound: 0,
					toRound: 1,
					filesAdded: 13,
					filesModified: 8,
					filesRemoved: 3,
					instructionAdded: 20,
					instructionRemoved: 18,
					contractAdded: 377,
					contractRemoved: 259,
					changedKeyFiles: ["instruction.md", "environment/CONTRACT.md"],
				},
				sol62m: {
					verdict: "fail",
					reward: 0,
					subcheckPassed: 11,
					subcheckTotal: 17,
					subcheckPct: 64.7,
					turns: 33,
					durationSec: 518.8,
					detail: "hidden tests 11/17",
					sessionId: "sess-807-sol-r1",
					project: "netbench-v9-final40-evo",
				},
				deepseek: {
					passAvg2: 0,
					totalAvg2: 2,
					passAll: 0,
					totalAll: 2,
					meanSubcheckPct: 38.2,
					bestSubcheckPct: 47.1,
					runs: [
						{
							sample: 1,
							verdict: "fail",
							reward: 0,
							subcheckPassed: 8,
							subcheckTotal: 17,
							subcheckPct: 47.1,
							turns: 98,
							durationSec: 2800,
							timeout: false,
							detail: "hidden tests 8/17",
							sessionId: "sess-807-ds-r1-s1",
							project: "netbench-v9-final40-evo",
						},
					],
				},
				deepseek1214: {
					passAvg2: 0,
					totalAvg2: 2,
					passAll: 0,
					totalAll: 2,
					meanSubcheckPct: 41.2,
					bestSubcheckPct: 47.1,
					runs: [
						{
							sample: 1,
							verdict: "fail",
							reward: 0,
							subcheckPassed: 8,
							subcheckTotal: 17,
							subcheckPct: 47.1,
							turns: 91,
							durationSec: 7200,
							timeout: true,
							detail: "hidden tests 8/17 · AgentTimeoutError (7200s)",
							sessionId: "sess-807-ds1214-r1-s1",
							project: "netbench-v9-ds1214",
						},
					],
				},
				qwen4: {
					passAvg2: 0,
					totalAvg2: 2,
					passAll: 0,
					totalAll: 2,
					meanSubcheckPct: 0,
					bestSubcheckPct: 0,
					runs: [],
				},
			},
		],
	},
	{
		id: "814-merge-l1-ebpf-prefetch-x-cc-isolation",
		number: 814,
		title: "Shared eBPF prefetch and congestion isolation",
		subdomain: "dataplane",
		categoryLabel: "Switching, programmable data planes, and network hardware",
		sourcePool: "v9",
		origin: "v9-codex",
		hardware: "gpu",
		gpuRequired: true,
		reviewScore: 98,
		finalRound: 0,
		evolved: false,
		deepseekSolvedEvo: false,
		parentA: "137-ebpf-prefetch",
		parentB: "160-cc-isolation",
		inspiredBy: null,
		couplingTheme: "Prefetch queue pacing coupled with multi-tenant isolation",
		forwardCoupling: "",
		feedbackCoupling: "",
		versions: [
			{
				round: 0,
				roundId: "round-0",
				versionTaskId: "814-merge-l1-ebpf-prefetch-x-cc-isolation",
				isFinal: true,
				label: "R0 · Final (1-shot)",
				versionTag: "1.0.0",
				instructionLines: 20,
				contractPath: "environment/CONTRACT.md",
				contractLines: 210,
				publicFileCount: 18,
				diffFromPrev: null,
				sol62m: {
					verdict: "fail",
					reward: 0,
					subcheckPassed: 21,
					subcheckTotal: 29,
					subcheckPct: 72.4,
					turns: 41,
					durationSec: 997,
					detail: "hidden tests 21/29",
					sessionId: "sess-814-sol-r0",
					project: "netbench-v9",
				},
				deepseek: {
					passAvg2: 0,
					totalAvg2: 2,
					passAll: 0,
					totalAll: 3,
					meanSubcheckPct: 3.4,
					bestSubcheckPct: 6.9,
					runs: [],
				},
				qwen4: {
					passAvg2: 0,
					totalAvg2: 2,
					passAll: 0,
					totalAll: 3,
					meanSubcheckPct: 0,
					bestSubcheckPct: 0,
					runs: [],
				},
			},
		],
	},
];

const SAMPLE_CATALOG: EvolutionCatalog = {
	name: "NetBench Finalized 40 · Task Evolution Explorer",
	generatedUtc: "2026-12-15T06:00:00+00:00",
	summary: {
		totalTasks: 2,
		v9Tasks: 1,
		v8KeptTasks: 1,
		totalVersions: 3,
		evoVersions: 1,
		evolvedTasks: 1,
		oneShotTasks: 1,
		oneRoundTasks: 1,
		twoRoundTasks: 0,
		gpuTasks: 1,
		cpuTasks: 1,
		deepseekEvoSolvedTasks: 1,
		deepseek1214EvoSolvedTasks: 1,
		totalTrajectories: 8,
		modelStats: {
			deepseek1214: {
				evoPass: 2,
				evoTotal: 2,
				v8EvoPass: 2,
				v8EvoTotal: 2,
				v9EvoPass: 0,
				v9EvoTotal: 0,
				finalPass: 0,
				finalTotal: 4,
				evoMeanSubcheckPct: 100,
				finalMeanSubcheckPct: 41.2,
				evoTimeoutPct: 0,
				finalTimeoutPct: 100,
				evoSolvedTaskNumbers: [807],
			},
			deepseek: {
				evoPass: 1,
				evoTotal: 2,
				v8EvoPass: 1,
				v8EvoTotal: 2,
				v9EvoPass: 0,
				v9EvoTotal: 0,
				finalPass: 0,
				finalTotal: 4,
				evoMeanSubcheckPct: 69.3,
				finalMeanSubcheckPct: 20.8,
				evoTimeoutPct: 0,
				finalTimeoutPct: 50,
				evoSolvedTaskNumbers: [807],
			},
			qwen4: {
				evoPass: 0,
				evoTotal: 2,
				v8EvoPass: 0,
				v8EvoTotal: 2,
				v9EvoPass: 0,
				v9EvoTotal: 0,
				finalPass: 0,
				finalTotal: 4,
				evoMeanSubcheckPct: 0,
				finalMeanSubcheckPct: 0,
				evoTimeoutPct: 100,
				finalTimeoutPct: 100,
				evoSolvedTaskNumbers: [],
			},
		},
	},
	categories: [
		{ id: "satellite", label: "Satellite and non-terrestrial networking", shortLabel: "Satellite & NTN" },
		{ id: "dataplane", label: "Switching, programmable data planes, and network hardware", shortLabel: "Data Plane & HW" },
	],
	tasks: SAMPLE_TASKS,
};

const SAMPLE_DETAIL = {
	...SAMPLE_TASKS[0],
	versions: SAMPLE_TASKS[0].versions.map((v) => ({
		...v,
		description: "Satellite relay planner",
		keywords: ["satellite", "tree-merge"],
		resources: { cpus: 4, memory_mb: 6144, storage_mb: 10240, gpus: 0, network_mode: "no-network", workdir: "/workspace" },
		agentTimeoutSec: 7200,
		readme: `# ${v.versionTaskId}\nOverview for round ${v.round}`,
		instruction: v.round === 0 ? "# Relay R0\nSolve fixed contact planning." : "# Relay R1\nSolve RF field + battery recovery.",
		contract: v.round === 0 ? "# Contract R0\nLine A\nLine B" : "# Contract R1\nLine A\nLine C (hardened)",
		files: [
			{ path: "instruction.md", size: 42, content: v.round === 0 ? "# Relay R0\nSolve fixed contact planning." : "# Relay R1\nSolve RF field + battery recovery." },
			{ path: "environment/CONTRACT.md", size: 40, content: v.round === 0 ? "# Contract R0\nLine A\nLine B" : "# Contract R1\nLine A\nLine C (hardened)" },
			{ path: "tests/", size: 1200, withheld: true, count: 4 },
		],
	})),
	roundTransitions: [
		{
			fromRound: 0,
			toRound: 1,
			changes: [
				{ path: "instruction.md", kind: "modified", addedLines: 2, removedLines: 2, isKeyDoc: true, hasTextContent: true },
				{ path: "environment/CONTRACT.md", kind: "modified", addedLines: 2, removedLines: 2, isKeyDoc: true, hasTextContent: true },
			],
		},
	],
};

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("EvolutionExplorer helpers and views", () => {
	it("filters tasks by depth, pool, hardware, category, and search query", () => {
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "", category: "", depth: "evolved", pool: "" }).map((t) => t.number)).toEqual([807]);
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "", category: "", depth: "r0", pool: "" }).map((t) => t.number)).toEqual([814]);
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "", category: "", depth: "", pool: "ds-evo" }).map((t) => t.number)).toEqual([807]);
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "", category: "", depth: "", pool: "ds1214-evo" }).map((t) => t.number)).toEqual([807]);
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "", category: "", depth: "", pool: "gpu" }).map((t) => t.number)).toEqual([814]);
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "ebpf", category: "", depth: "", pool: "" }).map((t) => t.number)).toEqual([814]);
		expect(filterEvolutionTasks(SAMPLE_TASKS, { query: "", category: "satellite", depth: "", pool: "" }).map((t) => t.number)).toEqual([807]);
	});

	it("formats duration, compact diffs, and subcheck labels cleanly", () => {
		expect(formatMinutes(45)).toBe("45s");
		expect(formatMinutes(518.8)).toBe("8.6m");
		expect(formatMinutes(3600)).toBe("60m");
		expect(formatMinutes(null)).toBe("—");
		expect(formatSubcheckLabel(44, 44, 100)).toBe("44/44");
		expect(formatSubcheckLabel(null, null, 38.2)).toBe("38%");
		expect(formatDiffCompact(SAMPLE_TASKS[0].versions[1].diffFromPrev)).toBe("instr +20/-18 · spec +377/-259 · 24 files");
	});

	it("renders EvolutionExplorerPage cards and switches to matrix view", async () => {
		const fixtures: Record<string, unknown> = {
			"/data/netbench-evolution.json": SAMPLE_CATALOG,
			"/data/mswea-projects.json": { projects: [], sessions: {}, tasks: {} },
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

		const api = new PikaApi("/");
		render(
			<AppProviders api={api} queryClient={createQueryClient()}>
				<MemoryRouter initialEntries={["/public/evolution"]}>
					<AppRoutes />
				</MemoryRouter>
			</AppProviders>,
		);

		await waitFor(() => expect(screen.getByText("Live satellite relay control")).toBeTruthy());
		expect(screen.getByText("Task Evolution Explorer")).toBeTruthy();
		expect(screen.getByText("Shared eBPF prefetch and congestion isolation")).toBeTruthy();
		expect(screen.getByText("DS-1214 Solved Evo → 0/2 Final")).toBeTruthy();
		expect(screen.getByText("DS-1017 Solved Evo → 0/2 Final")).toBeTruthy();
		expect(screen.getByText("DeepSeek 1214 (avg@2)")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Matrix Table" }));
		await waitFor(() => expect(screen.getByText("Task & Round")).toBeTruthy());
		expect(screen.getByText("DeepSeek 1214 (avg@2)", { selector: "th" })).toBeTruthy();
		expect(screen.getByText(/R1 · Final/)).toBeTruthy();
	});

	it("renders EvolutionTaskDetailPage with round switching and Compare Rounds diff", async () => {
		const fixtures: Record<string, unknown> = {
			"/data/netbench-evolution.json": SAMPLE_CATALOG,
			"/data/netbench-evolution/807-merge-l1-skyshare-beam-x-atlas-backhaul.json": SAMPLE_DETAIL,
			"/data/mswea-projects.json": { projects: [], sessions: {}, tasks: {} },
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

		const api = new PikaApi("/");
		render(
			<AppProviders api={api} queryClient={createQueryClient()}>
				<MemoryRouter initialEntries={["/public/evolution/807-merge-l1-skyshare-beam-x-atlas-backhaul"]}>
					<AppRoutes />
				</MemoryRouter>
			</AppProviders>,
		);

		await waitFor(() => expect(screen.getByText("Live satellite relay control")).toBeTruthy());
		expect(screen.getByText(/Solve RF field \+ battery recovery\./)).toBeTruthy();

		// Switch to Compare Rounds (Diff) tab
		fireEvent.click(screen.getByRole("tab", { name: "Compare Rounds (Diff)" }));
		await waitFor(() => expect(screen.getByText("Changed Public Files (2)")).toBeTruthy());
		expect(screen.getByText(/Solve fixed contact planning\./)).toBeTruthy();
		expect(screen.getByText(/Solve RF field \+ battery recovery\./)).toBeTruthy();
	});

	it("supports v10 Real-Systems Evolution Explorer (?track=v10) with R3+ depth and stack filters", async () => {
		const v10Task: EvolutionTaskSummary = {
			...SAMPLE_TASKS[0],
			id: "7259-realnet-sonic-dash",
			number: 7259,
			title: "SONiC DASH programmable P4 data plane",
			subdomain: "dataplane",
			categoryLabel: "Switching, programmable data planes, and network hardware",
			sourcePool: "v10-realnet",
			origin: "v10-realnet",
			stack: "p4",
			stackLabel: "P4_16 / BMv2 / P4Runtime",
			conference: "SIGCOMM",
			wave: 2,
			finalRound: 4,
			evolved: true,
			deepseekSolvedEvo: false,
			deepseek1214SolvedEvo: false,
		};
		const v10Catalog: EvolutionCatalog = {
			...SAMPLE_CATALOG,
			name: "NetBench v10 Real-Systems (55 Tasks) · Task Evolution Explorer",
			track: "v10",
			stacks: [{ id: "p4", label: "P4_16 / BMv2 / P4Runtime", count: 1 }],
			summary: {
				...SAMPLE_CATALOG.summary,
				totalTasks: 1,
				totalVersions: 2,
				evoVersions: 1,
				evolvedTasks: 1,
				oneShotTasks: 0,
				oneRoundTasks: 0,
				twoRoundTasks: 0,
				threePlusRoundTasks: 1,
				coveredSubdomains: 1,
				stackCounts: { p4: 1 },
			},
			tasks: [v10Task],
		};
		expect(filterEvolutionTasks([v10Task], { query: "", category: "", depth: "r3+", pool: "p4" }).map((t) => t.number)).toEqual([7259]);
		expect(filterEvolutionTasks([v10Task], { query: "", category: "", depth: "r3+", pool: "ns3" })).toEqual([]);

		const fixtures: Record<string, unknown> = {
			"/data/netbench-evolution.json": SAMPLE_CATALOG,
			"/data/netbench-v10-evolution.json": v10Catalog,
			"/data/mswea-projects.json": { projects: [], sessions: {}, tasks: {} },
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

		const api = new PikaApi("/");
		render(
			<AppProviders api={api} queryClient={createQueryClient()}>
				<MemoryRouter initialEntries={["/public/evolution?track=v10"]}>
					<AppRoutes />
				</MemoryRouter>
			</AppProviders>,
		);

		await waitFor(() => expect(screen.getByText("SONiC DASH programmable P4 data plane")).toBeTruthy());
		expect(screen.getByText("v10 Real-Systems Evolution Explorer")).toBeTruthy();
		expect(screen.getByText("R0 → R1 → R2 → R3 → R4")).toBeTruthy();
	});
});
