/**
 * NetBench Finalized 40 · Task Evolution Explorer.
 *
 * Intuitively visualizes all 40 gpt-6.2-sol medium-gated tasks (32 v9 + 8 v8-kept across 10 subdomains)
 * together with all 26 pre-hardening evolutionary versions (66 versions total, 394 Harbor 0.28.0 trajectories):
 *   - Overview (/public/evolution): KPI summary, interactive filters (evolution depth, source pool, subdomain,
 *     DeepSeek evo-solved highlights, CPU/GPU), Evolution Cards with inline R0 -> R1 -> R2 progression steppers
 *     and clickable model trajectory badges, plus a dense Matrix Table mode.
 *   - Detail (/public/evolution/:id): interactive round switcher, cross-round 3-model trajectory comparison matrix,
 *     rendered Instruction & Contract views, interactive Round-to-Round Public Diff Viewer (DiffView),
 *     and scrubbed Public Files explorer (solution/ & tests/ strictly withheld).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { CodeBlock } from "../components/code";
import { Icon } from "../components/icons";
import { Markdown } from "../components/Markdown";
import { PikaLink as Link } from "../components/PikaLink";
import { cx, EmptyState, Page, PageTitle, Pill } from "../components/ui";
import { readBasePath, withBase } from "../lib/base";
import { unifiedDiff } from "../lib/diff";
import { DiffView } from "../session/tools/files";

export interface ModelRunSummary {
	sample: number;
	verdict: "pass" | "fail" | "unscored";
	reward: number | null;
	subcheckPassed: number | null;
	subcheckTotal: number | null;
	subcheckPct: number | null;
	turns: number | null;
	durationSec: number | null;
	timeout: boolean;
	detail: string;
	sessionId: string | null;
	project: string | null;
}

export interface ModelVersionAggregate {
	passAvg2: number;
	totalAvg2: number;
	passAll: number;
	totalAll: number;
	meanSubcheckPct: number | null;
	bestSubcheckPct: number | null;
	runs: ModelRunSummary[];
}

export interface Sol62mVersionSummary {
	verdict: "pass" | "fail" | "unscored";
	reward: number | null;
	subcheckPassed: number | null;
	subcheckTotal: number | null;
	subcheckPct: number | null;
	turns: number | null;
	durationSec: number | null;
	detail: string;
	sessionId: string | null;
	project: string | null;
}

export interface RoundDiffSummary {
	fromRound: number;
	toRound: number;
	filesAdded: number;
	filesModified: number;
	filesRemoved: number;
	instructionAdded: number;
	instructionRemoved: number;
	contractAdded: number;
	contractRemoved: number;
	changedKeyFiles: string[];
}

export interface EvolutionVersionSummary {
	round: number;
	roundId: string;
	versionTaskId: string;
	isFinal: boolean;
	label: string;
	versionTag: string;
	instructionLines: number;
	contractPath: string | null;
	contractLines: number;
	publicFileCount: number;
	diffFromPrev: RoundDiffSummary | null;
	sol62m: Sol62mVersionSummary;
	deepseek: ModelVersionAggregate;
	deepseek1214?: ModelVersionAggregate;
	minimaxM4?: ModelVersionAggregate;
	qwen4: ModelVersionAggregate;
}

export interface EvolutionTaskSummary {
	id: string;
	number: number;
	title: string;
	subdomain: string;
	categoryLabel: string;
	sourcePool: "v9" | "v8-kept" | "v10-realnet";
	origin: string;
	stack?: string;
	stackLabel?: string;
	conference?: string;
	repoUrl?: string;
	paperTitle?: string;
	wave?: number;
	hardware: "cpu" | "gpu";
	gpuRequired: boolean;
	reviewScore: number | null;
	finalRound: number;
	evolved: boolean;
	deepseekSolvedEvo: boolean;
	deepseek1214SolvedEvo?: boolean;
	parentA: string;
	parentB: string;
	inspiredBy: { title: string; venue: string } | null;
	couplingTheme: string;
	forwardCoupling: string;
	feedbackCoupling: string;
	versions: EvolutionVersionSummary[];
}

export interface ModelSummaryStats {
	evoPass: number;
	evoTotal: number;
	v8EvoPass: number;
	v8EvoTotal: number;
	v9EvoPass: number;
	v9EvoTotal: number;
	finalPass: number;
	finalTotal: number;
	evoMeanSubcheckPct: number | null;
	finalMeanSubcheckPct: number | null;
	evoTimeoutPct: number | null;
	finalTimeoutPct: number | null;
	evoSolvedTaskNumbers: number[];
}

export interface EvolutionCatalog {
	name: string;
	track?: "v9" | "v10";
	generatedUtc: string;
	stacks?: { id: string; label: string; count: number }[];
	summary: {
		totalTasks: number;
		v9Tasks: number;
		v8KeptTasks: number;
		totalVersions: number;
		evoVersions: number;
		evolvedTasks: number;
		oneShotTasks: number;
		oneRoundTasks: number;
		twoRoundTasks: number;
		threePlusRoundTasks?: number;
		coveredSubdomains?: number;
		gpuTasks: number;
		cpuTasks: number;
		deepseekEvoSolvedTasks: number;
		deepseek1214EvoSolvedTasks?: number;
		sol62mEvoPassed?: number;
		sol62mEvoTotal?: number;
		stackCounts?: Record<string, number>;
		totalTrajectories: number;
		modelStats?: {
			deepseek?: ModelSummaryStats;
			deepseek1214?: ModelSummaryStats;
			minimaxM4?: ModelSummaryStats;
			qwen4?: ModelSummaryStats;
		};
		sseStats?: {
			totalRequests: number;
			firstTokenPct: number;
			firstContentPct: number;
			medianTtftSec: Record<string, number>;
			meanThinkingSharePct: Record<string, number>;
		};
	};
	categories: { id: string; label: string; shortLabel: string }[];
	tasks: EvolutionTaskSummary[];
}

interface EvolutionTaskFile {
	path: string;
	size: number;
	content?: string;
	binary?: boolean;
	withheld?: boolean;
	collapsed?: boolean;
	vendored?: boolean;
	large?: boolean;
	count?: number;
	metadataOnly?: boolean;
}

interface RoundFileChange {
	path: string;
	kind: "added" | "modified" | "removed";
	addedLines: number | null;
	removedLines: number | null;
	isKeyDoc: boolean;
	hasTextContent: boolean;
}

interface EvolutionVersionDetail extends EvolutionVersionSummary {
	description: string;
	keywords: string[];
	resources: { cpus?: number; memory_mb?: number; storage_mb?: number; gpus?: number; network_mode?: string; workdir?: string };
	agentTimeoutSec?: number | null;
	readme: string;
	instruction: string;
	contract: string | null;
	files: EvolutionTaskFile[];
}

interface EvolutionTaskDetail extends EvolutionTaskSummary {
	versions: EvolutionVersionDetail[];
	roundTransitions: {
		fromRound: number;
		toRound: number;
		changes: RoundFileChange[];
	}[];
}

export type DepthFilter = "" | "evolved" | "r3+" | "r2" | "r1" | "r0";
export type PoolFilter =
	| ""
	| "v9"
	| "v8-kept"
	| "ds1214-evo"
	| "ds-evo"
	| "gpu"
	| "cpu"
	| "netstack"
	| "ebpf-dpdk"
	| "p4"
	| "ns3"
	| "wave1"
	| "wave2";
export type ViewMode = "cards" | "matrix";
export type EvolutionTrack = "v9" | "v10";

const V10_STACK_TONES: Record<string, string> = {
	"ebpf-dpdk": "bg-[#edf2ff] text-[#2b4cb0] dark:bg-[#19284c] dark:text-[#9dbbff]",
	netstack: "bg-[#e6fcf5] text-[#096b52] dark:bg-[#10382e] dark:text-[#63e6be]",
	p4: "bg-[#fff4e6] text-[#9c4221] dark:bg-[#3e2214] dark:text-[#ffc078]",
	ns3: "bg-[#f3f0ff] text-[#5f3dc4] dark:bg-[#2a1f4b] dark:text-[#d0bfff]",
};

export function isV10EvolutionTaskId(id: string | undefined): boolean {
	return !!id && id.includes("-realnet-");
}

function formatRoundChain(finalRound: number): string {
	if (finalRound <= 0) return "1-shot R0";
	return Array.from({ length: finalRound + 1 }, (_, i) => `R${i}`).join(" → ");
}

export function filterEvolutionTasks(
	tasks: EvolutionTaskSummary[],
	opts: {
		query: string;
		category: string;
		depth: DepthFilter;
		pool: PoolFilter;
	},
): EvolutionTaskSummary[] {
	const term = opts.query.trim().toLowerCase();
	return tasks.filter((t) => {
		if (opts.category && t.subdomain !== opts.category) return false;
		if (opts.depth === "evolved" && !t.evolved) return false;
		if (opts.depth === "r3+" && t.finalRound < 3) return false;
		if (opts.depth === "r2" && t.finalRound !== 2) return false;
		if (opts.depth === "r1" && t.finalRound !== 1) return false;
		if (opts.depth === "r0" && t.finalRound !== 0) return false;
		if (opts.pool === "v9" && t.sourcePool !== "v9") return false;
		if (opts.pool === "v8-kept" && t.sourcePool !== "v8-kept") return false;
		if (opts.pool === "ds1214-evo" && !t.deepseek1214SolvedEvo) return false;
		if (opts.pool === "ds-evo" && !t.deepseekSolvedEvo) return false;
		if (opts.pool === "gpu" && !t.gpuRequired) return false;
		if (opts.pool === "cpu" && t.gpuRequired) return false;
		if ((opts.pool === "netstack" || opts.pool === "ebpf-dpdk" || opts.pool === "p4" || opts.pool === "ns3") && t.stack !== opts.pool) {
			return false;
		}
		if (opts.pool === "wave1" && t.wave !== 1) return false;
		if (opts.pool === "wave2" && t.wave !== 2) return false;
		if (term) {
			const hay = [
				t.id,
				String(t.number),
				t.title,
				t.subdomain,
				t.categoryLabel,
				t.sourcePool,
				t.stack ?? "",
				t.stackLabel ?? "",
				t.conference ?? "",
				t.paperTitle ?? "",
				t.hardware,
				t.parentA,
				t.parentB,
				t.couplingTheme,
				t.inspiredBy?.title ?? "",
				t.inspiredBy?.venue ?? "",
			]
				.join(" ")
				.toLowerCase();
			if (!hay.includes(term)) return false;
		}
		return true;
	});
}

export function formatMinutes(sec: number | null | undefined): string {
	if (sec == null || !Number.isFinite(sec)) return "—";
	if (sec < 60) return `${Math.round(sec)}s`;
	return `${(sec / 60).toFixed(sec >= 600 ? 0 : 1)}m`;
}

export function formatDiffCompact(diff: RoundDiffSummary | null): string {
	if (!diff) return "";
	const totalFiles = diff.filesAdded + diff.filesModified + diff.filesRemoved;
	const parts: string[] = [];
	if (diff.instructionAdded || diff.instructionRemoved) {
		parts.push(`instr +${diff.instructionAdded}/-${diff.instructionRemoved}`);
	}
	if (diff.contractAdded || diff.contractRemoved) {
		parts.push(`spec +${diff.contractAdded}/-${diff.contractRemoved}`);
	}
	parts.push(`${totalFiles} ${totalFiles === 1 ? "file" : "files"}`);
	return parts.join(" · ");
}

export function formatSubcheckLabel(passed: number | null, total: number | null, pct: number | null): string {
	if (passed != null && total != null && total > 0) return `${passed}/${total}`;
	if (pct != null) return `${pct.toFixed(0)}%`;
	return "—";
}

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const LANGS: Record<string, string> = {
	py: "python",
	sh: "bash",
	md: "markdown",
	json: "json",
	jsonl: "json",
	toml: "ini",
	c: "c",
	h: "c",
	cc: "cpp",
	cpp: "cpp",
	hpp: "cpp",
	rs: "rust",
	go: "go",
	yaml: "yaml",
	yml: "yaml",
	cu: "cpp",
};
const langOf = (path: string) => (path.endsWith("Dockerfile") ? "dockerfile" : LANGS[path.split(".").pop() ?? ""]);

export function useEvolutionCatalog() {
	return useQuery({
		queryKey: ["netbench-evolution-catalog"],
		queryFn: async ({ signal }): Promise<EvolutionCatalog> => {
			const res = await fetch(withBase(readBasePath(), "data/netbench-evolution.json"), { signal });
			if (!res.ok) throw new Error("Could not load the NetBench Evolution catalog");
			return res.json();
		},
	});
}

export function useV10EvolutionCatalog() {
	return useQuery({
		queryKey: ["netbench-v10-evolution-catalog"],
		queryFn: async ({ signal }): Promise<EvolutionCatalog | null> => {
			const res = await fetch(withBase(readBasePath(), "data/netbench-v10-evolution.json"), { signal });
			if (!res.ok) return null;
			return res.json();
		},
	});
}

function useEvolutionTaskDetail(id: string | undefined, track?: EvolutionTrack) {
	const isV10 = track === "v10" || isV10EvolutionTaskId(id);
	return useQuery({
		queryKey: ["netbench-evolution-detail", isV10 ? "v10" : "v9", id],
		enabled: !!id,
		queryFn: async ({ signal }): Promise<EvolutionTaskDetail> => {
			if (!id) throw new Error("Missing task id");
			const dir = isV10 ? "data/netbench-v10-evolution" : "data/netbench-evolution";
			const res = await fetch(withBase(readBasePath(), `${dir}/${encodeURIComponent(id)}.json`), { signal });
			if (!res.ok) throw new Error("Could not load task evolution details");
			return res.json();
		},
	});
}

function SubcheckBar({
	pct,
	passCount,
	tone,
}: {
	pct: number | null;
	passCount?: number;
	tone: "deepseek" | "deepseek1214" | "minimax" | "qwen4" | "sol62m";
}) {
	const width = pct == null ? 0 : Math.max(0, Math.min(100, pct));
	const fill =
		passCount && passCount > 0
			? "bg-[#0f9480] dark:bg-[#1aa898]"
			: tone === "deepseek1214"
				? "bg-[#0284c7]/80 dark:bg-[#38bdf8]/80"
				: tone === "minimax"
					? "bg-[#e11d48]/80 dark:bg-[#fb7185]/80"
					: tone === "deepseek"
						? "bg-model-deepseek/75"
						: tone === "qwen4"
							? "bg-model-qwen/75"
							: "bg-model-openai/75";
	return (
		<div className="h-1.5 w-14 overflow-hidden rounded-full bg-soft" aria-hidden="true">
			<div className={cx("h-full rounded-full transition-all", fill)} style={{ width: `${width}%` }} />
		</div>
	);
}

function RunChip({
	run,
	label,
	modelLabel,
	compact = false,
}: {
	run: ModelRunSummary;
	label: string;
	modelLabel: string;
	compact?: boolean;
}) {
	const sub = formatSubcheckLabel(run.subcheckPassed, run.subcheckTotal, run.subcheckPct);
	const titleParts = [
		`${modelLabel} ${label}: ${run.verdict.toUpperCase()}`,
		sub !== "—" ? `checks ${sub}${run.subcheckPct != null ? ` (${run.subcheckPct}%)` : ""}` : null,
		run.turns != null ? `${run.turns} turns` : null,
		run.durationSec != null ? formatMinutes(run.durationSec) : null,
		run.timeout ? "AgentTimeoutError" : null,
		run.sessionId ? "Click to open Full-Pika trajectory" : null,
	].filter(Boolean);

	const style =
		run.verdict === "pass"
			? "border-[#0f9480]/55 bg-[#0f9480]/12 text-[#0b7a6a] dark:border-[#1aa898]/55 dark:bg-[#1aa898]/15 dark:text-[#5fd3c4]"
			: run.verdict === "fail"
				? "border-line-strong/80 bg-page text-ink/85 hover:border-ink"
				: "border-line bg-soft text-muted";

	const inner = (
		<>
			<span
				className={cx(
					"text-[10px] leading-none font-bold",
					run.verdict === "pass" ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : run.verdict === "fail" ? "text-red" : "text-muted",
				)}
			>
				{run.verdict === "pass" ? "✓" : run.verdict === "fail" ? "✗" : "–"}
			</span>
			<span>{label}</span>
			{!compact && sub !== "—" && <span className="tnum text-[10.5px] text-muted">{sub}</span>}
			{!compact && run.timeout && (
				<span className="rounded bg-yellow-soft px-1 text-[9.5px] font-semibold text-yellow" title="Hit agent timeout">
					TO
				</span>
			)}
		</>
	);

	const cls = cx(
		"inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[11px] font-medium transition-colors",
		style,
		run.sessionId && "hover:underline",
	);

	if (run.sessionId) {
		return (
			<Link to={`/s/${run.sessionId}`} title={titleParts.join(" · ")} className={cls}>
				{inner}
			</Link>
		);
	}
	return (
		<span title={titleParts.join(" · ")} className={cls}>
			{inner}
		</span>
	);
}

function SolChip({ sol, compact = false }: { sol: Sol62mVersionSummary; compact?: boolean }) {
	const sub = formatSubcheckLabel(sol.subcheckPassed, sol.subcheckTotal, sol.subcheckPct);
	const titleParts = [
		`gpt-6.2-sol (medium): ${sol.verdict === "pass" ? "SOLVED (1/1)" : "DEFEATED (0/1)"}`,
		sub !== "—" ? `checks ${sub}` : null,
		sol.turns != null ? `${sol.turns} turns` : null,
		sol.durationSec != null ? formatMinutes(sol.durationSec) : null,
		sol.sessionId ? "Click to open trajectory" : null,
	].filter(Boolean);
	const style =
		sol.verdict === "pass"
			? "border-[#0f9480]/55 bg-[#0f9480]/12 text-[#0b7a6a] dark:border-[#1aa898]/55 dark:bg-[#1aa898]/15 dark:text-[#5fd3c4]"
			: sol.verdict === "fail"
				? "border-red/40 bg-red-soft text-red"
				: "border-line bg-soft text-muted";

	const inner = (
		<>
			<span className="text-[10px] leading-none font-bold">{sol.verdict === "pass" ? "✓" : sol.verdict === "fail" ? "✗" : "–"}</span>
			<span className="tnum">{sol.verdict === "pass" ? "1/1" : sol.verdict === "fail" ? "0/1" : "—"}</span>
			{!compact && sub !== "—" && <span className="tnum text-[10.5px] opacity-80">({sub})</span>}
		</>
	);
	const cls = cx(
		"inline-flex items-center gap-1 rounded-[4px] border px-1.5 py-0.5 text-[11px] font-semibold transition-colors",
		style,
		sol.sessionId && "hover:underline",
	);
	return sol.sessionId ? (
		<Link to={`/s/${sol.sessionId}`} title={titleParts.join(" · ")} className={cls}>
			{inner}
		</Link>
	) : (
		<span title={titleParts.join(" · ")} className={cls}>
			{inner}
		</span>
	);
}

function VersionRoundCard({ task, version }: { task: EvolutionTaskSummary; version: EvolutionVersionSummary }) {
	const isV10 = task.sourcePool === "v10-realnet";
	const isBreakthrough = !version.isFinal && version.sol62m.verdict === "pass";
	const dsPassed = version.deepseek.passAvg2 > 0;
	const ds1214 = version.deepseek1214;
	const ds1214Passed = (ds1214?.passAvg2 ?? 0) > 0;
	const m4 = version.minimaxM4;
	const m4Passed = (m4?.passAvg2 ?? 0) > 0;
	const showDs1214 = !!ds1214 && (!isV10 || ds1214.totalAll > 0);
	const showM4 = isV10 && !!m4 && m4.totalAll > 0;
	const showDs1017 = !isV10;
	const showQwen4 = !isV10 || version.qwen4.totalAll > 0;
	return (
		<div
			className={cx(
				"flex min-w-0 flex-1 flex-col justify-between gap-2.5 rounded-lg border p-3 transition-colors",
				version.isFinal
					? "border-[#0f9480]/45 bg-[#0f9480]/[0.035] dark:border-[#1aa898]/40 dark:bg-[#1aa898]/[0.05]"
					: isBreakthrough
						? "border-yellow-glyph/40 bg-yellow-soft/35"
						: "border-line bg-sidebar/35",
			)}
		>
			<div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-line/70 pb-2">
				<Link
					to={`/evolution/${encodeURIComponent(task.id)}?round=${version.round}`}
					className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-ink hover:underline"
				>
					<span
						className={cx(
							"inline-flex h-5 items-center rounded px-1.5 font-mono text-[11px] font-bold",
							version.isFinal
								? "bg-[#0f9480] text-white dark:bg-[#1aa898]"
								: "bg-yellow-glyph/85 text-white",
						)}
					>
						R{version.round}
					</span>
					<span>{version.isFinal ? (task.evolved ? "Final" : "Final · 1-shot") : version.round === 0 ? "Initial" : "Hardened"}</span>
				</Link>
				<span className="tnum font-mono text-[10.5px] text-muted" title={`task.toml version ${version.versionTag} · ${version.publicFileCount} public files`}>
					v{version.versionTag}
				</span>
			</div>

			<div className="space-y-1.5 text-[11.5px]">
				{/* gpt-6.2-sol medium */}
				<div className="flex items-center justify-between gap-2">
					<span className="shrink-0 font-medium text-model-openai">sol62m</span>
					<div className="flex flex-wrap items-center justify-end gap-1">
						<SolChip sol={version.sol62m} />
					</div>
				</div>

				{/* DeepSeek V4.1 Flash 1214 */}
				{showDs1214 && ds1214 && (
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-1.5">
							<span className="shrink-0 font-medium text-[#0284c7] dark:text-[#38bdf8]">DS-1214</span>
							<span
								className={cx(
									"tnum rounded px-1 py-0.25 text-[10.5px] font-semibold",
									ds1214Passed
										? "bg-[#0f9480]/15 text-[#0b7a6a] dark:text-[#5fd3c4]"
										: "bg-soft text-muted",
								)}
								title={`DeepSeek V4.1 Flash 1214 avg@2: ${ds1214.passAvg2}/${ds1214.totalAvg2}`}
							>
								{ds1214.passAvg2}/{ds1214.totalAvg2}
							</span>
							<SubcheckBar pct={ds1214.meanSubcheckPct} passCount={ds1214.passAvg2} tone="deepseek1214" />
							<span className="tnum text-[10.5px] text-muted">
								{ds1214.meanSubcheckPct != null ? `${ds1214.meanSubcheckPct.toFixed(0)}%` : "—"}
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							{ds1214.runs.map((r) => (
								<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="DeepSeek V4.1 Flash 1214" compact />
							))}
						</div>
					</div>
				)}

				{/* MiniMax M4 (XHS-MaaS) */}
				{showM4 && m4 && (
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-1.5">
							<span className="shrink-0 font-medium text-[#e11d48] dark:text-[#fb7185]">M4</span>
							<span
								className={cx(
									"tnum rounded px-1 py-0.25 text-[10.5px] font-semibold",
									m4Passed
										? "bg-[#0f9480]/15 text-[#0b7a6a] dark:text-[#5fd3c4]"
										: "bg-soft text-muted",
								)}
								title={`MiniMax M4 avg@2: ${m4.passAvg2}/${m4.totalAvg2}`}
							>
								{m4.passAvg2}/{m4.totalAvg2}
							</span>
							<SubcheckBar pct={m4.meanSubcheckPct} passCount={m4.passAvg2} tone="minimax" />
							<span className="tnum text-[10.5px] text-muted">
								{m4.meanSubcheckPct != null ? `${m4.meanSubcheckPct.toFixed(0)}%` : "—"}
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							{m4.runs.map((r) => (
								<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="MiniMax M4" compact />
							))}
						</div>
					</div>
				)}

				{/* DeepSeek V4.1 Flash 1017 */}
				{showDs1017 && (
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-1.5">
							<span className="shrink-0 font-medium text-model-deepseek">DS-1017</span>
							<span
								className={cx(
									"tnum rounded px-1 py-0.25 text-[10.5px] font-semibold",
									dsPassed
										? "bg-[#0f9480]/15 text-[#0b7a6a] dark:text-[#5fd3c4]"
										: "bg-soft text-muted",
								)}
								title={`DeepSeek V4.1 Flash 1017 avg@2: ${version.deepseek.passAvg2}/${version.deepseek.totalAvg2}${version.deepseek.totalAll > 2 ? ` (avg@3: ${version.deepseek.passAll}/${version.deepseek.totalAll})` : ""}`}
							>
								{version.deepseek.passAvg2}/{version.deepseek.totalAvg2}
							</span>
							<SubcheckBar pct={version.deepseek.meanSubcheckPct} passCount={version.deepseek.passAvg2} tone="deepseek" />
							<span className="tnum text-[10.5px] text-muted">
								{version.deepseek.meanSubcheckPct != null ? `${version.deepseek.meanSubcheckPct.toFixed(0)}%` : "—"}
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							{version.deepseek.runs.map((r) => (
								<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="DeepSeek V4.1 Flash 1017" compact />
							))}
						</div>
					</div>
				)}

				{/* Qwen4-35B-A3B */}
				{showQwen4 && (
					<div className="flex items-center justify-between gap-2">
						<div className="flex min-w-0 items-center gap-1.5">
							<span className="shrink-0 font-medium text-model-qwen">Qwen4</span>
							<span className="tnum rounded bg-soft px-1 py-0.25 text-[10.5px] font-semibold text-muted">
								{version.qwen4.passAvg2}/{version.qwen4.totalAvg2}
							</span>
							<SubcheckBar pct={version.qwen4.meanSubcheckPct} passCount={version.qwen4.passAvg2} tone="qwen4" />
							<span className="tnum text-[10.5px] text-muted">
								{version.qwen4.meanSubcheckPct != null ? `${version.qwen4.meanSubcheckPct.toFixed(0)}%` : "—"}
							</span>
						</div>
						<div className="flex shrink-0 items-center gap-1">
							{version.qwen4.runs.map((r) => (
								<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="Qwen4-35B-A3B" compact />
							))}
						</div>
					</div>
				)}

				{isV10 && !showDs1214 && !showQwen4 && (
					<div className="tnum flex items-center justify-between text-[11px] text-muted">
						<span>{version.publicFileCount} public files · {version.instructionLines}L instr</span>
						{version.sol62m.turns != null && <span>{version.sol62m.turns}t · {formatMinutes(version.sol62m.durationSec)}</span>}
					</div>
				)}
			</div>
		</div>
	);
}

function EvolutionTaskCard({ task }: { task: EvolutionTaskSummary }) {
	const isV10 = task.sourcePool === "v10-realnet";
	const denseChain = task.versions.length >= 4;
	return (
		<article className="rounded-xl border border-line bg-raised p-4 shadow-card transition-colors hover:border-line-strong">
			{/* Card Header */}
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 flex-1 space-y-1">
					<div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
						<span className="tnum rounded bg-ink px-1.5 py-0.5 font-mono text-[11px] font-bold text-page">
							#{task.number}
						</span>
						{isV10 && task.stack ? (
							<span className={cx("rounded px-1.5 py-0.5 font-mono", V10_STACK_TONES[task.stack] ?? "bg-soft text-muted")}>
								{task.stack}
							</span>
						) : (
							<span
								className={cx(
									"rounded px-1.5 py-0.5 uppercase tracking-[0.03em]",
									task.sourcePool === "v9"
										? "bg-accent-soft text-accent"
										: "bg-blue-soft text-blue",
								)}
							>
								{task.sourcePool === "v9" ? "v9" : "v8-kept"}
							</span>
						)}
						{isV10 && task.conference ? (
							<span className="rounded bg-soft px-1.5 py-0.5 text-muted">{task.conference}</span>
						) : (
							<span
								className={cx(
									"rounded px-1.5 py-0.5 uppercase tracking-[0.03em]",
									task.gpuRequired
										? "bg-[#fff3bf] text-[#664100] dark:bg-[#3d2e00] dark:text-[#ffd43b]"
										: "bg-soft text-muted",
								)}
							>
								{task.gpuRequired ? "GPU" : "CPU"}
							</span>
						)}
						{task.reviewScore != null && (
							<span className="tnum rounded bg-soft px-1.5 py-0.5 text-muted">
								Audit {task.reviewScore}/100
							</span>
						)}
						<span
							className={cx(
								"tnum rounded px-1.5 py-0.5 font-semibold",
								task.finalRound >= 2
									? "bg-yellow-soft text-yellow"
									: task.finalRound === 1
										? "bg-blue-soft text-blue"
										: "bg-green-soft text-green",
							)}
						>
							{formatRoundChain(task.finalRound)}
						</span>
						{task.deepseek1214SolvedEvo && (
							<span
								className="rounded border border-[#0284c7]/45 bg-[#0284c7]/12 px-1.5 py-0.5 font-semibold text-[#0369a1] dark:border-[#38bdf8]/45 dark:bg-[#38bdf8]/15 dark:text-[#7dd3fc]"
								title="DeepSeek V4.1 Flash 1214 solved a pre-hardening round and dropped to 0/2 on the hardened final"
							>
								DS-1214 Solved Evo → 0/2 Final
							</span>
						)}
						{task.deepseekSolvedEvo && (
							<span
								className="rounded border border-[#0f9480]/45 bg-[#0f9480]/12 px-1.5 py-0.5 font-semibold text-[#0b7a6a] dark:text-[#5fd3c4]"
								title="DeepSeek V4.1 Flash 1017 solved a pre-hardening round and dropped to 0/2 on the hardened final"
							>
								DS-1017 Solved Evo → 0/2 Final
							</span>
						)}
					</div>
					<div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
						<Link
							to={`/evolution/${encodeURIComponent(task.id)}`}
							className="text-[15.5px] font-semibold leading-snug text-ink hover:underline hover:underline-offset-4"
						>
							{task.title}
						</Link>
						<span className="font-mono text-[11.5px] text-muted">{task.id}</span>
					</div>
					{(task.couplingTheme || task.inspiredBy) && (
						<p className="line-clamp-1 text-[12.5px] text-muted">
							{task.couplingTheme || `${task.inspiredBy?.title} (${task.inspiredBy?.venue})`}
						</p>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{task.evolved && (
						<Link
							to={`/evolution/${encodeURIComponent(task.id)}?tab=diff&from=0&to=${task.finalRound}`}
							className="inline-flex items-center gap-1 rounded-md border border-line bg-page px-2.5 py-1.5 text-[12px] font-medium text-ink transition-colors hover:border-ink hover:bg-hover"
						>
							<Icon name="branch" size={13} />
							Compare Diff
						</Link>
					)}
					<Link
						to={`/evolution/${encodeURIComponent(task.id)}`}
						className="inline-flex items-center gap-1 rounded-md border border-ink bg-ink px-2.5 py-1.5 text-[12px] font-medium text-page transition-opacity hover:opacity-90"
					>
						Inspect →
					</Link>
				</div>
			</div>

			{/* Evolution Stepper Pipeline */}
			<div
				className={cx(
					"mt-3.5 flex flex-col gap-2.5",
					task.versions.length > 1 && (denseChain ? "overflow-x-auto pb-1 lg:flex-row lg:items-stretch lg:gap-0" : "lg:flex-row lg:items-stretch lg:gap-0"),
				)}
			>
				{task.versions.map((ver, idx) => (
					<div
						key={ver.roundId}
						className={cx(
							"flex min-w-0 flex-1 flex-col lg:flex-row lg:items-stretch",
							denseChain && "lg:min-w-[235px]",
						)}
					>
						{idx > 0 && ver.diffFromPrev && (
							<div className="flex shrink-0 flex-row items-center justify-center gap-1.5 py-0.5 lg:w-[92px] lg:flex-col lg:px-1.5">
								<div className="hidden h-px w-full bg-line-strong lg:block" aria-hidden="true" />
								<Link
									to={`/evolution/${encodeURIComponent(task.id)}?tab=diff&from=${ver.diffFromPrev.fromRound}&to=${ver.diffFromPrev.toRound}`}
									title={`Compare R${ver.diffFromPrev.fromRound} → R${ver.diffFromPrev.toRound}: ${formatDiffCompact(ver.diffFromPrev)}`}
									className="group inline-flex flex-col items-center rounded-md border border-line bg-sidebar/70 px-2 py-1 text-center text-[10px] leading-tight text-muted transition-colors hover:border-ink hover:bg-hover hover:text-ink"
								>
									<span className="font-semibold text-ink">R{ver.diffFromPrev.fromRound} → R{ver.diffFromPrev.toRound}</span>
									<span className="tnum mt-0.5">
										+{ver.diffFromPrev.filesAdded} ~{ver.diffFromPrev.filesModified}
										{ver.diffFromPrev.filesRemoved > 0 ? ` -${ver.diffFromPrev.filesRemoved}` : ""}
									</span>
									{(ver.diffFromPrev.contractAdded > 0 || ver.diffFromPrev.instructionAdded > 0) && (
										<span className="tnum text-[9.5px] opacity-80">
											+{ver.diffFromPrev.instructionAdded + ver.diffFromPrev.contractAdded}L
										</span>
									)}
								</Link>
								<div className="hidden h-px w-full bg-line-strong lg:block" aria-hidden="true" />
							</div>
						)}
						<VersionRoundCard task={task} version={ver} />
					</div>
				))}
			</div>
		</article>
	);
}

function EvolutionMatrixTable({ tasks, isV10 = false }: { tasks: EvolutionTaskSummary[]; isV10?: boolean }) {
	return (
		<div className="mt-5 overflow-x-auto rounded-xl border border-line bg-raised shadow-card">
			<table className="w-full border-collapse text-left text-[12.5px]">
				<thead>
					<tr className="border-b border-line bg-sidebar/75 text-[11px] font-semibold tracking-wide text-muted uppercase">
						<th className="px-3 py-2.5">Task & Round</th>
						<th className="px-3 py-2.5">{isV10 ? "Subdomain / Stack" : "Subdomain / Pool"}</th>
						<th className="px-3 py-2.5">Diff vs Prev</th>
						<th className="px-3 py-2.5">gpt-6.2-sol (m)</th>
						<th className="px-3 py-2.5 text-[#0284c7] dark:text-[#38bdf8]">DeepSeek 1214 (avg@2)</th>
						{isV10 && <th className="px-3 py-2.5 text-[#e11d48] dark:text-[#fb7185]">MiniMax M4 (avg@2)</th>}
						{!isV10 && <th className="px-3 py-2.5">DeepSeek 1017 (avg@2)</th>}
						<th className="px-3 py-2.5">Qwen4-35B-A3B (avg@2)</th>
						<th className="px-3 py-2.5 text-right">Action</th>
					</tr>
				</thead>
				<tbody>
					{tasks.map((task) =>
						task.versions.map((ver, idx) => (
							<tr
								key={`${task.id}-${ver.roundId}`}
								className={cx(
									"border-b border-line/70 align-middle transition-colors hover:bg-hover/65",
									idx === 0 && "border-t-2 border-t-line-strong/70",
									ver.isFinal ? "bg-[#0f9480]/[0.025] dark:bg-[#1aa898]/[0.035]" : "bg-yellow-soft/15",
								)}
							>
								<td className="px-3 py-2">
									<div className="flex items-center gap-2">
										<span
											className={cx(
												"inline-flex h-5 shrink-0 items-center rounded px-1.5 font-mono text-[10.5px] font-bold",
												ver.isFinal ? "bg-[#0f9480] text-white dark:bg-[#1aa898]" : "bg-yellow-glyph/85 text-white",
											)}
										>
											R{ver.round}
										</span>
										<div className="min-w-0">
											{idx === 0 ? (
												<Link to={`/evolution/${encodeURIComponent(task.id)}`} className="font-semibold text-ink hover:underline">
													#{task.number} {task.title}
												</Link>
											) : (
												<Link
													to={`/evolution/${encodeURIComponent(task.id)}?round=${ver.round}`}
													className="text-[12px] font-medium text-muted hover:text-ink hover:underline"
												>
													↳ {ver.label} (v{ver.versionTag})
												</Link>
											)}
											{idx === 0 && (
												<div className="font-mono text-[11px] text-muted">{task.id}</div>
											)}
										</div>
									</div>
								</td>
								<td className="px-3 py-2 whitespace-nowrap">
									{idx === 0 ? (
										<div className="flex flex-wrap items-center gap-1">
											<span className="rounded bg-soft px-1.5 py-0.5 text-[11px] text-ink/85">{task.subdomain}</span>
											{isV10 && task.stack ? (
												<span className={cx("rounded px-1.5 py-0.5 font-mono text-[10.5px] font-medium", V10_STACK_TONES[task.stack] ?? "bg-soft text-muted")}>
													{task.stack}
												</span>
											) : (
												<span
													className={cx(
														"rounded px-1.5 py-0.5 text-[10.5px] font-medium",
														task.sourcePool === "v9" ? "bg-accent-soft text-accent" : "bg-blue-soft text-blue",
													)}
												>
													{task.sourcePool}
												</span>
											)}
											{task.gpuRequired && (
												<span className="rounded bg-[#fff3bf] px-1 py-0.5 text-[10px] font-semibold text-[#664100] dark:bg-[#3d2e00] dark:text-[#ffd43b]">
													GPU
												</span>
											)}
										</div>
									) : (
										<span className="text-[11px] text-subtle">—</span>
									)}
								</td>
								<td className="px-3 py-2 whitespace-nowrap">
									{ver.diffFromPrev ? (
										<Link
											to={`/evolution/${encodeURIComponent(task.id)}?tab=diff&from=${ver.diffFromPrev.fromRound}&to=${ver.diffFromPrev.toRound}`}
											className="tnum font-mono text-[11px] text-accent hover:underline"
										>
											{formatDiffCompact(ver.diffFromPrev)}
										</Link>
									) : (
										<span className="text-[11px] text-subtle">Initial</span>
									)}
								</td>
								<td className="px-3 py-2 whitespace-nowrap">
									<SolChip sol={ver.sol62m} />
								</td>
								<td className="px-3 py-2 whitespace-nowrap">
									{ver.deepseek1214 && ver.deepseek1214.totalAll > 0 ? (
										<div className="flex items-center gap-2">
											<span
												className={cx(
													"tnum w-8 font-semibold",
													ver.deepseek1214.passAvg2 > 0 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-muted",
												)}
											>
												{ver.deepseek1214.passAvg2}/{ver.deepseek1214.totalAvg2}
											</span>
											<SubcheckBar pct={ver.deepseek1214.meanSubcheckPct} passCount={ver.deepseek1214.passAvg2} tone="deepseek1214" />
											<span className="tnum w-9 text-[11px] text-muted">
												{ver.deepseek1214.meanSubcheckPct != null ? `${ver.deepseek1214.meanSubcheckPct.toFixed(0)}%` : "—"}
											</span>
											<div className="flex items-center gap-1">
												{ver.deepseek1214.runs.map((r) => (
													<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="DeepSeek V4.1 Flash 1214" compact />
												))}
											</div>
										</div>
									) : (
										<span className="text-[11px] text-subtle">—</span>
									)}
								</td>
								{isV10 && (
									<td className="px-3 py-2 whitespace-nowrap">
										{ver.minimaxM4 && ver.minimaxM4.totalAll > 0 ? (
											<div className="flex items-center gap-2">
												<span
													className={cx(
														"tnum w-8 font-semibold",
														ver.minimaxM4.passAvg2 > 0 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-muted",
													)}
												>
													{ver.minimaxM4.passAvg2}/{ver.minimaxM4.totalAvg2}
												</span>
												<SubcheckBar pct={ver.minimaxM4.meanSubcheckPct} passCount={ver.minimaxM4.passAvg2} tone="minimax" />
												<span className="tnum w-9 text-[11px] text-muted">
													{ver.minimaxM4.meanSubcheckPct != null ? `${ver.minimaxM4.meanSubcheckPct.toFixed(0)}%` : "—"}
												</span>
												<div className="flex items-center gap-1">
													{ver.minimaxM4.runs.map((r) => (
														<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="MiniMax M4" compact />
													))}
												</div>
											</div>
										) : (
											<span className="text-[11px] text-subtle">—</span>
										)}
									</td>
								)}
								{!isV10 && (
									<td className="px-3 py-2 whitespace-nowrap">
										<div className="flex items-center gap-2">
											<span
												className={cx(
													"tnum w-8 font-semibold",
													ver.deepseek.passAvg2 > 0 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-muted",
												)}
											>
												{ver.deepseek.passAvg2}/{ver.deepseek.totalAvg2}
											</span>
											<SubcheckBar pct={ver.deepseek.meanSubcheckPct} passCount={ver.deepseek.passAvg2} tone="deepseek" />
											<span className="tnum w-9 text-[11px] text-muted">
												{ver.deepseek.meanSubcheckPct != null ? `${ver.deepseek.meanSubcheckPct.toFixed(0)}%` : "—"}
											</span>
											<div className="flex items-center gap-1">
												{ver.deepseek.runs.map((r) => (
													<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="DeepSeek V4.1 Flash 1017" compact />
												))}
											</div>
										</div>
									</td>
								)}
								<td className="px-3 py-2 whitespace-nowrap">
									{ver.qwen4.totalAll > 0 || !isV10 ? (
										<div className="flex items-center gap-2">
											<span className="tnum w-8 font-semibold text-muted">
												{ver.qwen4.passAvg2}/{ver.qwen4.totalAvg2}
											</span>
											<SubcheckBar pct={ver.qwen4.meanSubcheckPct} passCount={ver.qwen4.passAvg2} tone="qwen4" />
											<span className="tnum w-9 text-[11px] text-muted">
												{ver.qwen4.meanSubcheckPct != null ? `${ver.qwen4.meanSubcheckPct.toFixed(0)}%` : "—"}
											</span>
											<div className="flex items-center gap-1">
												{ver.qwen4.runs.map((r) => (
													<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="Qwen4-35B-A3B" compact />
												))}
											</div>
										</div>
									) : (
										<span className="text-[11px] text-subtle">—</span>
									)}
								</td>
								<td className="px-3 py-2 text-right whitespace-nowrap">
									<Link
										to={`/evolution/${encodeURIComponent(task.id)}?round=${ver.round}`}
										className="text-[12px] font-medium text-accent hover:underline"
									>
										Open →
									</Link>
								</td>
							</tr>
						)),
					)}
				</tbody>
			</table>
		</div>
	);
}

export function EvolutionExplorerPage() {
	const v9Catalog = useEvolutionCatalog();
	const v10Catalog = useV10EvolutionCatalog();
	const [params, setParams] = useSearchParams();
	const [search, setSearch] = useState(params.get("q") ?? "");

	const track: EvolutionTrack = params.get("track") === "v10" ? "v10" : "v9";
	const isV10 = track === "v10";
	const catalog = isV10 ? v10Catalog : v9Catalog;

	const selectedCategory = params.get("category") ?? "";
	const depth = (params.get("depth") ?? "") as DepthFilter;
	const pool = (params.get("pool") ?? "") as PoolFilter;
	const viewMode: ViewMode = params.get("view") === "matrix" ? "matrix" : "cards";

	function updateParam(key: string, value: string) {
		const next = new URLSearchParams(params);
		if (value) next.set(key, value);
		else next.delete(key);
		setParams(next, { replace: true });
	}

	function selectTrack(nextTrack: EvolutionTrack) {
		if (nextTrack === track) return;
		setSearch("");
		const next = new URLSearchParams();
		if (nextTrack === "v10") next.set("track", "v10");
		if (viewMode === "matrix") next.set("view", "matrix");
		setParams(next, { replace: true });
	}

	const data = catalog.data;
	const allTasks = data?.tasks ?? [];
	const categories = data?.categories ?? [];
	const v9Sum = v9Catalog.data?.summary;
	const v10Sum = v10Catalog.data?.summary;

	const filteredTasks = useMemo(
		() => filterEvolutionTasks(allTasks, { query: search, category: selectedCategory, depth, pool }),
		[allTasks, search, selectedCategory, depth, pool],
	);

	const filteredVersionsCount = useMemo(
		() => filteredTasks.reduce((sum, t) => sum + t.versions.length, 0),
		[filteredTasks],
	);

	const groups = useMemo(
		() =>
			categories.map((cat) => {
				const allInCat = allTasks.filter((t) => t.subdomain === cat.id);
				const visInCat = filteredTasks.filter((t) => t.subdomain === cat.id);
				return {
					...cat,
					totalCount: allInCat.length,
					evolvedCount: allInCat.filter((t) => t.evolved).length,
					tasks: visInCat,
				};
			}),
		[categories, allTasks, filteredTasks],
	);

	const visibleGroups = groups.filter((g) => g.tasks.length > 0);
	const s = data?.summary;

	return (
		<Page className="pb-20">
			{/* Hero Header */}
			<header
				className={cx(
					"rounded-xl border border-line bg-linear-to-br px-6 py-7 sm:px-8",
					isV10
						? "from-[#e8faf4] via-page to-[#eef4ff] dark:from-[#102b26] dark:via-page dark:to-[#162238]"
						: "from-[#eef4ff] via-page to-[#edf8f4] dark:from-[#162238] dark:via-page dark:to-[#132924]",
				)}
			>
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div className="max-w-[780px]">
						<div className="mb-2.5 flex flex-wrap items-center gap-2" role="group" aria-label="Evolution track">
							<button
								type="button"
								aria-pressed={isV10}
								onClick={() => selectTrack("v10")}
								className={cx(
									"rounded-md border px-3 py-1 text-[12.5px] font-semibold transition-colors",
									isV10
										? "border-[#0f9480] bg-[#0f9480] text-white"
										: "border-line bg-raised text-ink hover:border-ink hover:bg-hover",
								)}
							>
								v10 Real-Systems{v10Sum ? ` (${v10Sum.totalTasks} · ${v10Sum.totalVersions} vers)` : ""}
							</button>
							<button
								type="button"
								aria-pressed={!isV10}
								onClick={() => selectTrack("v9")}
								className={cx(
									"rounded-md border px-3 py-1 text-[12.5px] font-semibold transition-colors",
									!isV10
										? "border-ink bg-ink text-page"
										: "border-line bg-raised text-ink hover:border-ink hover:bg-hover",
								)}
							>
								v9 Tree-Merge{v9Sum ? ` (${v9Sum.totalTasks} · ${v9Sum.totalVersions} vers)` : ""}
							</button>
						</div>
						<div className={cx("text-[12px] font-semibold uppercase tracking-[0.06em]", isV10 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-accent")}>
							{isV10
								? "NetBench v10 · Real-Systems Pure Single-Task · 4 Live Stacks × 10 Subdomains"
								: "NetBench · Finalized 40 Pool · 10 Subdomains × 4"}
						</div>
						<PageTitle>{isV10 ? "v10 Real-Systems Evolution Explorer" : "Task Evolution Explorer"}</PageTitle>
						<p className="mt-2 text-[14px] leading-relaxed text-muted">
							{s
								? isV10
									? `${s.totalTasks} finalized gpt-6.2-sol medium-gated real-systems tasks and all ${s.evoVersions} pre-hardening evolutionary snapshots (${s.totalVersions} versions · ${s.totalTrajectories} Harbor 0.28.0 trajectories across 4 live stacks & ${s.coveredSubdomains ?? 10}/10 subdomains). Inspect every round's public spec, round-to-round diffs, and trajectories.`
									: `${s.totalTasks} gpt-6.2-sol medium-gated tasks (${s.v9Tasks} v9 + ${s.v8KeptTasks} v8-kept) and all ${s.evoVersions} pre-hardening evolutionary rounds (${s.totalVersions} versions · ${s.totalTrajectories} Harbor 0.28.0 trajectories). Inspect every round's task spec, public diffs, and Full-Pika SSE trajectories.`
								: "Loading NetBench task evolution dataset…"}
						</p>
					</div>
					<div className="flex flex-wrap items-center gap-2 text-[12.5px]">
						{isV10 ? (
							<>
								<Link
									to="/tasks?collection=v10"
									className="rounded-md border border-[#0f9480] bg-[#0f9480] px-3 py-1.5 font-medium text-white shadow-card hover:opacity-90"
								>
									v10 Task Catalog ({s?.totalTasks ?? 55})
								</Link>
								<Link
									to="/benchmark?set=v10"
									className="rounded-md border border-line bg-raised px-3 py-1.5 font-medium text-ink shadow-card hover:border-ink hover:bg-hover"
								>
									v10 Leaderboard
								</Link>
								<Link
									to="/mswea?project=netbench-v10-realnet"
									className="rounded-md border border-line bg-raised px-3 py-1.5 font-medium text-ink shadow-card hover:border-ink hover:bg-hover"
								>
									v10 Final Trajectories
								</Link>
								<Link
									to="/mswea?project=netbench-v10-evo"
									className="rounded-md border border-line bg-raised px-3 py-1.5 text-muted shadow-card hover:border-ink hover:text-ink"
								>
									v10 Evo Breakthroughs ({s?.evoVersions ?? 84})
								</Link>
							</>
						) : (
							<>
								<Link
									to="/mswea?project=netbench-v9-ds1214"
									className="rounded-md border border-[#0284c7]/45 bg-[#0284c7]/10 px-3 py-1.5 font-medium text-[#0369a1] shadow-card hover:border-[#0284c7] hover:bg-[#0284c7]/15 dark:border-[#38bdf8]/45 dark:bg-[#38bdf8]/15 dark:text-[#7dd3fc]"
								>
									DS-1214 Trajectories
								</Link>
								<Link
									to="/mswea?project=netbench-v9-final40-evo"
									className="rounded-md border border-line bg-raised px-3 py-1.5 font-medium text-ink shadow-card hover:border-ink hover:bg-hover"
								>
									Evo & v8 Trajectories
								</Link>
								<Link
									to="/mswea?project=netbench-v9"
									className="rounded-md border border-line bg-raised px-3 py-1.5 font-medium text-ink shadow-card hover:border-ink hover:bg-hover"
								>
									v9 Final Trajectories
								</Link>
								<Link
									to="/tasks?collection=v9"
									className="rounded-md border border-line bg-raised px-3 py-1.5 text-muted shadow-card hover:border-ink hover:text-ink"
								>
									All v9 + agy Tasks
								</Link>
							</>
						)}
					</div>
				</div>

				{/* KPI Summary Cards */}
				{s && (() => {
					const m1214 = s.modelStats?.deepseek1214;
					const m1017 = s.modelStats?.deepseek;
					const mq4 = s.modelStats?.qwen4;
					const fmtPct = (p: number, n: number) => (n > 0 ? `${((100 * p) / n).toFixed(1)}%` : "—");
					const ds1214EvoCount = s.deepseek1214EvoSolvedTasks ?? m1214?.evoSolvedTaskNumbers.length ?? 0;
					const ds1017EvoCount = s.deepseekEvoSolvedTasks ?? m1017?.evoSolvedTaskNumbers.length ?? 3;
					if (isV10) {
						const r3p = s.threePlusRoundTasks ?? 0;
						const sc = s.stackCounts ?? {};
						return (
							<div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
								<div className="rounded-lg border border-line/90 bg-raised/90 p-3.5 shadow-card">
									<div className="text-[11.5px] font-medium text-muted">Versions & Evolution Depth</div>
									<div className="tnum mt-1 flex items-baseline gap-2">
										<span className="text-[22px] font-bold tracking-tight text-ink">{s.totalVersions}</span>
										<span className="text-[12px] text-muted">
											({s.totalTasks} final + {s.evoVersions} evo)
										</span>
									</div>
									<div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-soft">
										<button
											type="button"
											onClick={() => updateParam("depth", depth === "r0" ? "" : "r0")}
											title={`${s.oneShotTasks} tasks finalized at R0 (1-shot)`}
											className="bg-[#0f9480] transition-opacity hover:opacity-80"
											style={{ width: `${(100 * s.oneShotTasks) / Math.max(1, s.totalTasks)}%` }}
										/>
										<button
											type="button"
											onClick={() => updateParam("depth", depth === "r1" ? "" : "r1")}
											title={`${s.oneRoundTasks} tasks hardened R0 → R1`}
											className="bg-blue-glyph transition-opacity hover:opacity-80"
											style={{ width: `${(100 * s.oneRoundTasks) / Math.max(1, s.totalTasks)}%` }}
										/>
										<button
											type="button"
											onClick={() => updateParam("depth", depth === "r2" ? "" : "r2")}
											title={`${s.twoRoundTasks} tasks hardened R0 → R2`}
											className="bg-yellow-glyph transition-opacity hover:opacity-80"
											style={{ width: `${(100 * s.twoRoundTasks) / Math.max(1, s.totalTasks)}%` }}
										/>
										{r3p > 0 && (
											<button
												type="button"
												onClick={() => updateParam("depth", depth === "r3+" ? "" : "r3+")}
												title={`${r3p} tasks hardened R0 → R3/R4`}
												className="bg-[#c92a2a] transition-opacity hover:opacity-80"
												style={{ width: `${(100 * r3p) / Math.max(1, s.totalTasks)}%` }}
											/>
										)}
									</div>
									<div className="tnum mt-1.5 flex flex-wrap gap-x-2 text-[11px] text-muted">
										<span><b className="text-[#0b7a6a] dark:text-[#5fd3c4]">{s.oneShotTasks}</b> R0</span>
										<span><b className="text-blue">{s.oneRoundTasks}</b> R1</span>
										<span><b className="text-yellow">{s.twoRoundTasks}</b> R2</span>
										<span><b className="text-red">{r3p}</b> R3–R4</span>
									</div>
								</div>

								<div className="rounded-lg border border-line/90 bg-raised/90 p-3.5 shadow-card">
									<div className="text-[11.5px] font-medium text-model-openai">gpt-6.2-sol (medium) Gate</div>
									<div className="tnum mt-1 flex items-baseline gap-1.5">
										<span className="text-[22px] font-bold tracking-tight text-[#0b7a6a] dark:text-[#5fd3c4]">
											{s.sol62mEvoPassed ?? s.evoVersions}/{s.sol62mEvoTotal ?? s.evoVersions}
										</span>
										<span className="text-[14px] text-muted">→</span>
										<span className="text-[22px] font-bold tracking-tight text-red">0/{s.totalTasks}</span>
									</div>
									<p className="mt-1.5 text-[11.5px] leading-snug text-muted">
										All {s.evoVersions} pre-hardening rounds solved → 0/{s.totalTasks} on hardened finals ({s.totalTrajectories} trajectories live).
									</p>
								</div>

								<div className="rounded-lg border border-[#0f9480]/40 bg-raised/90 p-3.5 shadow-card">
									<div className="text-[11.5px] font-medium text-[#0b7a6a] dark:text-[#5fd3c4]">4 Live Networking Stacks</div>
									<div className="tnum mt-1 flex items-baseline gap-2">
										<span className="text-[22px] font-bold tracking-tight text-ink">{s.coveredSubdomains ?? 10}/10</span>
										<span className="text-[12px] text-muted">subdomains covered</span>
									</div>
									<p className="tnum mt-1.5 text-[11.5px] leading-snug text-muted">
										netstack {sc.netstack ?? 0} · ebpf-dpdk {sc["ebpf-dpdk"] ?? 0} · p4 {sc.p4 ?? 0} · ns3 {sc.ns3 ?? 0}
									</p>
								</div>

								<div className="rounded-lg border border-[#0284c7]/40 bg-raised/90 p-3.5 shadow-card">
									<div className="text-[11.5px] font-medium text-[#0284c7] dark:text-[#38bdf8]">Wave-1 19-Task avg@2 Eval</div>
									<div className="tnum mt-1 flex flex-wrap items-baseline gap-x-2 text-[15px] font-bold tracking-tight text-ink">
										<span>DS1214 {m1214 ? `${m1214.finalPass}/${m1214.finalTotal}` : "—"}</span>
										{s.modelStats?.minimaxM4 && (
											<span className="text-[#e11d48] dark:text-[#fb7185]">
												M4 {s.modelStats.minimaxM4.finalPass}/{s.modelStats.minimaxM4.finalTotal}
											</span>
										)}
										<span className="text-[12px] font-medium text-muted">
											Q4 {mq4 ? `${mq4.finalPass}/${mq4.finalTotal}` : "—"}
										</span>
									</div>
									<p className="tnum mt-1.5 text-[11.5px] leading-snug text-muted">
										Sub-check: DS1214 {m1214?.finalMeanSubcheckPct != null ? `${m1214.finalMeanSubcheckPct.toFixed(1)}%` : "—"}
										{s.modelStats?.minimaxM4?.finalMeanSubcheckPct != null ? ` · M4 ${s.modelStats.minimaxM4.finalMeanSubcheckPct.toFixed(1)}%` : ""}
										{` · Q4 ${mq4?.finalMeanSubcheckPct != null ? `${mq4.finalMeanSubcheckPct.toFixed(1)}%` : "—"}`}
									</p>
								</div>
							</div>
						);
					}
					return (
						<div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
							<div className="rounded-lg border border-line/90 bg-raised/90 p-3.5 shadow-card">
								<div className="text-[11.5px] font-medium text-muted">Versions & Evolution Depth</div>
								<div className="tnum mt-1 flex items-baseline gap-2">
									<span className="text-[22px] font-bold tracking-tight text-ink">{s.totalVersions}</span>
									<span className="text-[12px] text-muted">
										({s.totalTasks} final + {s.evoVersions} evo)
									</span>
								</div>
								<div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-soft">
									<button
										type="button"
										onClick={() => updateParam("depth", depth === "r0" ? "" : "r0")}
										title={`${s.oneShotTasks} tasks finalized at R0 (1-shot)`}
										className="bg-[#0f9480] transition-opacity hover:opacity-80"
										style={{ width: `${(100 * s.oneShotTasks) / s.totalTasks}%` }}
									/>
									<button
										type="button"
										onClick={() => updateParam("depth", depth === "r1" ? "" : "r1")}
										title={`${s.oneRoundTasks} tasks hardened R0 → R1`}
										className="bg-blue-glyph transition-opacity hover:opacity-80"
										style={{ width: `${(100 * s.oneRoundTasks) / s.totalTasks}%` }}
									/>
									<button
										type="button"
										onClick={() => updateParam("depth", depth === "r2" ? "" : "r2")}
										title={`${s.twoRoundTasks} tasks hardened R0 → R1 → R2`}
										className="bg-yellow-glyph transition-opacity hover:opacity-80"
										style={{ width: `${(100 * s.twoRoundTasks) / s.totalTasks}%` }}
									/>
								</div>
								<div className="tnum mt-1.5 flex flex-wrap gap-x-2.5 text-[11px] text-muted">
									<span><b className="text-[#0b7a6a] dark:text-[#5fd3c4]">{s.oneShotTasks}</b> 1-shot</span>
									<span><b className="text-blue">{s.oneRoundTasks}</b> R0→R1</span>
									<span><b className="text-yellow">{s.twoRoundTasks}</b> R0→R2</span>
								</div>
							</div>

							<div className="rounded-lg border border-line/90 bg-raised/90 p-3.5 shadow-card">
								<div className="text-[11.5px] font-medium text-model-openai">gpt-6.2-sol (medium) Gate</div>
								<div className="tnum mt-1 flex items-baseline gap-1.5">
									<span className="text-[22px] font-bold tracking-tight text-[#0b7a6a] dark:text-[#5fd3c4]">{s.evoVersions}/{s.evoVersions}</span>
									<span className="text-[14px] text-muted">→</span>
									<span className="text-[22px] font-bold tracking-tight text-red">0/{s.totalTasks}</span>
								</div>
								<p className="mt-1.5 text-[11.5px] leading-snug text-muted">
									100% on {s.evoVersions} pre-hardening rounds → 0.0% on all {s.totalTasks} hardened finals.
								</p>
							</div>

							<div className="rounded-lg border border-[#0284c7]/45 bg-raised/90 p-3.5 shadow-card dark:border-[#38bdf8]/40">
								<div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-[#0284c7] dark:text-[#38bdf8]">
									<span>DeepSeek 1214 (avg@2)</span>
									{ds1214EvoCount > 0 && (
										<button
											type="button"
											onClick={() => updateParam("pool", pool === "ds1214-evo" ? "" : "ds1214-evo")}
											className="text-[10.5px] underline underline-offset-2 hover:text-ink"
										>
											{ds1214EvoCount} evo passes
										</button>
									)}
								</div>
								<div className="tnum mt-1 flex items-baseline gap-1.5">
									<span className="text-[22px] font-bold tracking-tight text-[#0b7a6a] dark:text-[#5fd3c4]">
										{m1214 ? `${m1214.evoPass}/${m1214.evoTotal}` : "—"}
									</span>
									{m1214 && <span className="text-[11.5px] text-muted">({fmtPct(m1214.evoPass, m1214.evoTotal)})</span>}
									<span className="text-[14px] text-muted">→</span>
									<span className="text-[22px] font-bold tracking-tight text-red">
										{m1214 ? `${m1214.finalPass}/${m1214.finalTotal}` : "—"}
									</span>
								</div>
								<p className="tnum mt-1.5 text-[11.5px] leading-snug text-muted">
									{m1214
										? `v8 evo ${m1214.v8EvoPass}/${m1214.v8EvoTotal} · v9 evo ${m1214.v9EvoPass}/${m1214.v9EvoTotal} → all 0/2 final · sub-check ${m1214.evoMeanSubcheckPct != null ? `${m1214.evoMeanSubcheckPct.toFixed(1)}%` : "—"} → ${m1214.finalMeanSubcheckPct != null ? `${m1214.finalMeanSubcheckPct.toFixed(1)}%` : "—"}.`
										: "Full 66-version avg@2 evaluation."}
								</p>
							</div>

							<div className="rounded-lg border border-line/90 bg-raised/90 p-3.5 shadow-card">
								<div className="flex items-center justify-between gap-1 text-[11.5px] font-medium text-model-deepseek">
									<span>DeepSeek 1017 (avg@2)</span>
									<button
										type="button"
										onClick={() => updateParam("pool", pool === "ds-evo" ? "" : "ds-evo")}
										className="text-[10.5px] underline underline-offset-2 hover:text-ink"
									>
										{ds1017EvoCount} evo passes
									</button>
								</div>
								<div className="tnum mt-1 flex items-baseline gap-1.5">
									<span className="text-[22px] font-bold tracking-tight text-[#0b7a6a] dark:text-[#5fd3c4]">
										{m1017 ? `${m1017.evoPass}/${m1017.evoTotal}` : "5/52"}
									</span>
									<span className="text-[11.5px] text-muted">
										({m1017 ? fmtPct(m1017.evoPass, m1017.evoTotal) : "9.6%"})
									</span>
									<span className="text-[14px] text-muted">→</span>
									<span className="text-[22px] font-bold tracking-tight text-red">
										{m1017 ? `${m1017.finalPass}/${m1017.finalTotal}` : "0/80"}
									</span>
								</div>
								<p className="tnum mt-1.5 text-[11.5px] leading-snug text-muted">
									{m1017
										? `v8 evo ${m1017.v8EvoPass}/${m1017.v8EvoTotal} · v9 evo ${m1017.v9EvoPass}/${m1017.v9EvoTotal} → all 0/2 final · sub-check ${m1017.evoMeanSubcheckPct != null ? `${m1017.evoMeanSubcheckPct.toFixed(1)}%` : "—"} → ${m1017.finalMeanSubcheckPct != null ? `${m1017.finalMeanSubcheckPct.toFixed(1)}%` : "—"}.`
										: "v8 evo 5/14 (35.7%) on #635, #802, #807 → all 0/2 final · sub-check 25.8% → 19.0%."}
								</p>
							</div>

							<div className="rounded-lg border border-line/90 bg-raised/90 p-3.5 shadow-card">
								<div className="text-[11.5px] font-medium text-model-qwen">Qwen4-35B-A3B (avg@2)</div>
								<div className="tnum mt-1 flex items-baseline gap-1.5">
									<span className="text-[22px] font-bold tracking-tight text-red">
										{mq4 ? `${mq4.evoPass}/${mq4.evoTotal}` : "0/52"}
									</span>
									<span className="text-[14px] text-muted">→</span>
									<span className="text-[22px] font-bold tracking-tight text-red">
										{mq4 ? `${mq4.finalPass}/${mq4.finalTotal}` : "0/80"}
									</span>
								</div>
								<p className="tnum mt-1.5 text-[11.5px] leading-snug text-muted">
									0.0% across all {s.totalVersions} versions · sub-check{" "}
									{mq4?.evoMeanSubcheckPct != null ? `${mq4.evoMeanSubcheckPct.toFixed(1)}%` : "4.4%"} (evo) /{" "}
									{mq4?.finalMeanSubcheckPct != null ? `${mq4.finalMeanSubcheckPct.toFixed(1)}%` : "7.1%"} (final).
								</p>
							</div>
						</div>
					);
				})()}
			</header>

			{catalog.isPending ? (
				<p className="mt-8 text-muted" role="status">
					Loading task evolution catalog…
				</p>
			) : !data ? (
				<EmptyState title="Could not load Task Evolution Explorer">
					<button type="button" className="underline" onClick={() => void catalog.refetch()}>
						Try again
					</button>
				</EmptyState>
			) : (
				<>
					{/* Search + Filter Controls */}
					<div className="mt-6 flex flex-wrap items-center justify-between gap-3">
						<label className="relative flex w-full max-w-[360px] items-center">
							<Icon name="search" size={15} aria-hidden="true" className="pointer-events-none absolute left-3 text-muted" />
							<input
								type="search"
								aria-label="Search tasks and versions"
								placeholder="Search by #id, title, parent repo, theme, or subdomain"
								value={search}
								onChange={(e) => {
									setSearch(e.target.value);
									updateParam("q", e.target.value);
								}}
								className="h-9 w-full rounded-md border border-line bg-page pl-9 pr-3 text-[13px] outline-none focus:border-ink"
							/>
						</label>

						<div className="flex flex-wrap items-center gap-2">
							{/* View mode toggle */}
							<div className="inline-flex rounded-md border border-line bg-sidebar p-0.5 text-[12px]" role="group" aria-label="View mode">
								<button
									type="button"
									aria-pressed={viewMode === "cards"}
									onClick={() => updateParam("view", "")}
									className={cx(
										"rounded-[4px] px-2.5 py-1 font-medium transition-colors",
										viewMode === "cards" ? "bg-raised text-ink shadow-card" : "text-muted hover:text-ink",
									)}
								>
									Evolution Cards
								</button>
								<button
									type="button"
									aria-pressed={viewMode === "matrix"}
									onClick={() => updateParam("view", "matrix")}
									className={cx(
										"rounded-[4px] px-2.5 py-1 font-medium transition-colors",
										viewMode === "matrix" ? "bg-raised text-ink shadow-card" : "text-muted hover:text-ink",
									)}
								>
									Matrix Table
								</button>
							</div>
							<span className="tnum text-[12.5px] text-muted" aria-live="polite">
								{filteredTasks.length} tasks · {filteredVersionsCount} versions
							</span>
						</div>
					</div>

					{/* Filter Chips Row */}
					<div className="mt-3 flex flex-wrap items-center gap-2 text-[12px]">
						<span className="text-muted">Evolution:</span>
						{(
							[
								["", `All (${s?.totalTasks ?? 40})`],
								["evolved", `Evolved (${s?.evolvedTasks ?? 19})`],
								...(isV10 && (s?.threePlusRoundTasks ?? 0) > 0
									? ([["r3+", `R0→R3–R4 (${s?.threePlusRoundTasks ?? 0})`]] as [DepthFilter, string][])
									: []),
								["r2", `R0→R1→R2 (${s?.twoRoundTasks ?? 7})`],
								["r1", `R0→R1 (${s?.oneRoundTasks ?? 12})`],
								["r0", `1-shot R0 (${s?.oneShotTasks ?? 21})`],
							] as [DepthFilter, string][]
						).map(([val, lbl]) => (
							<button
								key={val || "all"}
								type="button"
								aria-pressed={depth === val}
								onClick={() => updateParam("depth", val)}
								className={cx(
									"rounded-md border px-2.5 py-1 font-medium transition-colors",
									depth === val ? "border-ink bg-ink text-page" : "border-line bg-page text-ink hover:bg-hover",
								)}
							>
								{lbl}
							</button>
						))}

						<span className="ml-2 text-muted">{isV10 ? "Stack / Wave:" : "Slice:"}</span>
						{(isV10
							? ([
									["", "All"],
									...(data.stacks ?? []).map((st) => [st.id as PoolFilter, `${st.id} (${st.count})`] as [PoolFilter, string]),
									["wave1", `Wave 1 Eval (${allTasks.filter((t) => t.wave === 1).length})`],
									["wave2", `Wave 2 New (${allTasks.filter((t) => t.wave === 2).length})`],
								] as [PoolFilter, string][])
							: ([
									["", "All"],
									["v9", `v9 (${s?.v9Tasks ?? 32})`],
									["v8-kept", `v8-kept (${s?.v8KeptTasks ?? 8})`],
									...(s?.deepseek1214EvoSolvedTasks
										? ([["ds1214-evo", `DS-1214 Evo (${s.deepseek1214EvoSolvedTasks})`]] as [PoolFilter, string][])
										: []),
									["ds-evo", `DS-1017 Evo (${s?.deepseekEvoSolvedTasks ?? 3})`],
									["gpu", `GPU (${s?.gpuTasks ?? 10})`],
									["cpu", `CPU (${s?.cpuTasks ?? 30})`],
								] as [PoolFilter, string][])
						).map(([val, lbl]) => (
							<button
								key={val || "all-pool"}
								type="button"
								aria-pressed={pool === val}
								onClick={() => updateParam("pool", val)}
								className={cx(
									"rounded-md border px-2.5 py-1 font-medium transition-colors",
									pool === val ? "border-accent bg-accent text-on-accent" : "border-line bg-page text-ink hover:bg-hover",
								)}
							>
								{lbl}
							</button>
						))}

						{(selectedCategory || depth || pool || search) && (
							<button
								type="button"
								onClick={() => {
									setSearch("");
									const next: Record<string, string> = {};
									if (isV10) next.track = "v10";
									if (viewMode === "matrix") next.view = "matrix";
									setParams(next, { replace: true });
								}}
								className="ml-auto text-[12px] text-muted underline underline-offset-4 hover:text-ink"
							>
								Reset filters
							</button>
						)}
					</div>

					{/* 10 Subdomains Quick Bar */}
					<nav aria-label="Subdomains" className="mt-4 grid grid-cols-2 gap-1.5 sm:grid-cols-5">
						{groups.map((g) => {
							const active = selectedCategory === g.id;
							return (
								<button
									key={g.id}
									type="button"
									aria-pressed={active}
									onClick={() => updateParam("category", active ? "" : g.id)}
									className={cx(
										"flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-2 text-left text-[12px] leading-tight transition-colors",
										active ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover",
										!active && g.tasks.length === 0 && "opacity-50",
									)}
								>
									<span className="truncate font-medium">{g.shortLabel}</span>
									<span className={cx("tnum shrink-0 text-[11px]", active ? "text-page/85" : "text-muted")}>
										{g.tasks.length}
										{g.evolvedCount > 0 ? ` (${g.evolvedCount}e)` : ""}
									</span>
								</button>
							);
						})}
					</nav>

					{/* Main Content */}
					{filteredTasks.length === 0 ? (
						<EmptyState title="No tasks match your current filters" />
					) : viewMode === "matrix" ? (
						<EvolutionMatrixTable tasks={filteredTasks} isV10={isV10} />
					) : (
						<div className="mt-7 space-y-9">
							{visibleGroups.map((group) => (
								<section key={group.id} aria-labelledby={`evo-cat-${group.id}`}>
									<div className="mb-3 flex flex-wrap items-baseline justify-between gap-2 border-b border-line pb-2">
										<div className="flex flex-wrap items-baseline gap-2.5">
											<h2 id={`evo-cat-${group.id}`} className="text-[16.5px] font-semibold tracking-[-0.01em] text-ink">
												{group.label}
											</h2>
											<span className="tnum text-[12px] text-muted">
												{group.tasks.length} {group.tasks.length === 1 ? "task" : "tasks"} ·{" "}
												{group.tasks.reduce((sum, t) => sum + t.versions.length, 0)} versions
											</span>
										</div>
										<span className="font-mono text-[11px] text-subtle">{group.id}</span>
									</div>
									<div className="space-y-3.5">
										{group.tasks.map((task) => (
											<EvolutionTaskCard key={task.id} task={task} />
										))}
									</div>
								</section>
							))}
						</div>
					)}
				</>
			)}
		</Page>
	);
}

type DetailTab = "instruction" | "contract" | "diff" | "files" | "overview";

function VersionFilesExplorer({ files }: { files: EvolutionTaskFile[] }) {
	const first = files.find((f) => f.content !== undefined)?.path;
	const [sel, setSel] = useState(first);
	useEffect(() => {
		if (!files.some((f) => f.path === sel)) {
			setSel(files.find((f) => f.content !== undefined)?.path);
		}
	}, [files, sel]);
	const file = files.find((f) => f.path === sel);
	return (
		<div className="grid gap-4 md:grid-cols-[290px_minmax(0,1fr)]">
			<ul className="max-h-[70vh] overflow-y-auto rounded-lg border border-line bg-sidebar/35 p-1.5 text-[12.5px]">
				{files.map((f) => (
					<li key={f.path}>
						{f.withheld ? (
							<div
								className="flex items-center gap-1.5 px-2 py-1 text-muted"
								title="Withheld to prevent benchmark contamination"
							>
								<Icon name="key" size={13} />
								<span className="truncate">{f.path}</span>
								<span className="tnum ml-auto shrink-0 text-[11px]">{f.count} withheld</span>
							</div>
						) : (
							<button
								type="button"
								onClick={() => setSel(f.path)}
								className={cx(
									"flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left transition-colors hover:bg-hover",
									sel === f.path && "bg-hover font-semibold text-ink",
								)}
							>
								<Icon name="file" size={13} />
								<span className="truncate">{f.path}</span>
								<span className="tnum ml-auto shrink-0 text-[11px] text-muted">{fmtBytes(f.size)}</span>
							</button>
						)}
					</li>
				))}
			</ul>
			<div className="min-w-0">
				{file?.content !== undefined ? (
					<>
						<div className="mb-2 flex items-center justify-between font-mono text-[12px] text-muted">
							<span>{file.path}</span>
							<span className="tnum">{fmtBytes(file.size)}</span>
						</div>
						<CodeBlock code={file.content} language={langOf(file.path)} maxHeight="70vh" />
					</>
				) : (
					<div className="rounded-lg border border-line bg-sidebar/35 p-4 text-[13px] text-muted">
						{!file
							? "Select a file from the left tree."
							: file.vendored
								? `${file.path} (${fmtBytes(file.size)}) is part of vendored upstream code; listed for structure only.`
								: file.large
									? `${file.path} (${fmtBytes(file.size)}) exceeds the inline preview cap.`
									: file.metadataOnly
										? `${file.path} (${fmtBytes(file.size)}) is listed for reference.`
										: `${file.path} is a binary file (${fmtBytes(file.size)}).`}
					</div>
				)}
			</div>
		</div>
	);
}

function RoundComparePane({
	task,
	fromRound,
	toRound,
	onChangePair,
}: {
	task: EvolutionTaskDetail;
	fromRound: number;
	toRound: number;
	onChangePair: (from: number, to: number) => void;
}) {
	const transitions = task.roundTransitions;
	const activeTransition =
		transitions.find((tr) => tr.fromRound === fromRound && tr.toRound === toRound) ?? transitions[0];
	const verFrom = task.versions.find((v) => v.round === activeTransition?.fromRound);
	const verTo = task.versions.find((v) => v.round === activeTransition?.toRound);
	const changes = activeTransition?.changes ?? [];
	const [selectedPath, setSelectedPath] = useState<string>(changes[0]?.path ?? "");
	const [displayMode, setDisplayMode] = useState<"diff" | "side-by-side">("diff");

	useEffect(() => {
		if (!changes.some((c) => c.path === selectedPath)) {
			setSelectedPath(changes[0]?.path ?? "");
		}
	}, [activeTransition?.fromRound, activeTransition?.toRound, changes, selectedPath]);

	const activeChange = changes.find((c) => c.path === selectedPath) ?? changes[0];
	const oldFile = verFrom?.files.find((f) => f.path === activeChange?.path);
	const newFile = verTo?.files.find((f) => f.path === activeChange?.path);
	const oldText = oldFile?.content ?? "";
	const newText = newFile?.content ?? "";

	const diffLines = useMemo(() => {
		if (!activeChange?.hasTextContent) return [];
		return unifiedDiff(oldText, newText, 4);
	}, [activeChange?.hasTextContent, oldText, newText]);

	if (!activeTransition || !verFrom || !verTo) {
		return <EmptyState title="No prior evolutionary rounds to compare" />;
	}

	const isMarkdown = activeChange?.path.endsWith(".md") ?? false;

	return (
		<div className="space-y-4">
			{/* Pair selector + mode toggle */}
			<div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-sidebar/55 px-3.5 py-2.5">
				<div className="flex flex-wrap items-center gap-2 text-[12.5px]">
					<span className="font-medium text-muted">Compare transition:</span>
					{transitions.map((tr) => {
						const active = tr.fromRound === activeTransition.fromRound && tr.toRound === activeTransition.toRound;
						return (
							<button
								key={`${tr.fromRound}-${tr.toRound}`}
								type="button"
								aria-pressed={active}
								onClick={() => onChangePair(tr.fromRound, tr.toRound)}
								className={cx(
									"rounded-md border px-2.5 py-1 font-mono text-[12px] font-semibold transition-colors",
									active ? "border-ink bg-ink text-page" : "border-line bg-page text-ink hover:bg-hover",
								)}
							>
								R{tr.fromRound} → R{tr.toRound} ({tr.changes.length} files)
							</button>
						);
					})}
				</div>
				<div className="inline-flex rounded-md border border-line bg-page p-0.5 text-[12px]" role="group" aria-label="Diff display mode">
					<button
						type="button"
						aria-pressed={displayMode === "diff"}
						onClick={() => setDisplayMode("diff")}
						className={cx(
							"rounded-[4px] px-2.5 py-1 font-medium",
							displayMode === "diff" ? "bg-ink text-page" : "text-muted hover:text-ink",
						)}
					>
						Unified Diff
					</button>
					<button
						type="button"
						aria-pressed={displayMode === "side-by-side"}
						onClick={() => setDisplayMode("side-by-side")}
						className={cx(
							"rounded-[4px] px-2.5 py-1 font-medium",
							displayMode === "side-by-side" ? "bg-ink text-page" : "text-muted hover:text-ink",
						)}
					>
						{isMarkdown ? "Side-by-Side Rendered" : "Side-by-Side Raw"}
					</button>
				</div>
			</div>

			{/* File change list + diff viewer */}
			<div className="grid gap-4 lg:grid-cols-[310px_minmax(0,1fr)]">
				<div className="max-h-[72vh] overflow-y-auto rounded-lg border border-line bg-sidebar/35 p-1.5">
					<div className="px-2 py-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
						Changed Public Files ({changes.length})
					</div>
					<ul className="mt-1 space-y-0.5 text-[12px]">
						{changes.map((ch) => {
							const active = ch.path === activeChange?.path;
							const badge =
								ch.kind === "added"
									? "bg-green-soft text-green"
									: ch.kind === "removed"
										? "bg-red-soft text-red"
										: "bg-yellow-soft text-yellow";
							const sign = ch.kind === "added" ? "+" : ch.kind === "removed" ? "-" : "~";
							return (
								<li key={ch.path}>
									<button
										type="button"
										onClick={() => setSelectedPath(ch.path)}
										className={cx(
											"flex w-full items-center gap-1.5 rounded-sm px-2 py-1.5 text-left transition-colors hover:bg-hover",
											active && "bg-hover font-semibold text-ink",
										)}
									>
										<span className={cx("inline-flex h-4 w-4 shrink-0 items-center justify-center rounded font-mono text-[11px] font-bold", badge)}>
											{sign}
										</span>
										<span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={ch.path}>
											{ch.path}
										</span>
										{(ch.addedLines != null || ch.removedLines != null) && (
											<span className="tnum shrink-0 font-mono text-[10.5px]">
												{ch.addedLines ? <span className="text-green">+{ch.addedLines}</span> : null}
												{ch.addedLines && ch.removedLines ? " " : ""}
												{ch.removedLines ? <span className="text-red">-{ch.removedLines}</span> : null}
											</span>
										)}
									</button>
								</li>
							);
						})}
					</ul>
				</div>

				<div className="min-w-0">
					{!activeChange ? (
						<EmptyState title="No public file differences recorded" />
					) : !activeChange.hasTextContent ? (
						<div className="rounded-lg border border-line bg-sidebar/35 p-5 text-[13px] text-muted">
							<div className="font-mono font-medium text-ink">{activeChange.path}</div>
							<p className="mt-2">
								File was <b>{activeChange.kind}</b> between R{activeTransition.fromRound} and R{activeTransition.toRound} (binary, large, or vendored upstream asset — inline text diff unavailable).
							</p>
						</div>
					) : displayMode === "diff" ? (
						<div>
							<div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
								<span className="font-mono font-medium text-ink">{activeChange.path}</span>
								<span className="tnum text-muted">
									R{activeTransition.fromRound} (v{verFrom.versionTag}) → R{activeTransition.toRound} (v{verTo.versionTag})
									{activeChange.addedLines != null ? ` · +${activeChange.addedLines} / -${activeChange.removedLines ?? 0} lines` : ""}
								</span>
							</div>
							{diffLines.length > 0 ? (
								<DiffView lines={diffLines} />
							) : (
								<div className="rounded-lg border border-line bg-sidebar/35 p-4 text-[13px] text-muted">
									No textual line differences.
								</div>
							)}
						</div>
					) : (
						<div className="grid gap-3 xl:grid-cols-2">
							<div className="min-w-0 rounded-lg border border-line bg-raised p-3.5">
								<div className="mb-2 flex items-center justify-between border-b border-line pb-1.5 text-[12px]">
									<span className="font-semibold text-yellow">R{activeTransition.fromRound} · {verFrom.label}</span>
									<span className="font-mono text-[11px] text-muted">{activeChange.path}</span>
								</div>
								{oldText ? (
									isMarkdown ? (
										<div className="max-h-[68vh] overflow-y-auto pr-1 text-[13.5px]">
											<Markdown text={oldText} />
										</div>
									) : (
										<CodeBlock code={oldText} language={langOf(activeChange.path)} maxHeight="68vh" />
									)
								) : (
									<p className="text-[13px] italic text-muted">(File did not exist in R{activeTransition.fromRound})</p>
								)}
							</div>
							<div className="min-w-0 rounded-lg border border-[#0f9480]/45 bg-raised p-3.5">
								<div className="mb-2 flex items-center justify-between border-b border-line pb-1.5 text-[12px]">
									<span className="font-semibold text-[#0b7a6a] dark:text-[#5fd3c4]">R{activeTransition.toRound} · {verTo.label}</span>
									<span className="font-mono text-[11px] text-muted">{activeChange.path}</span>
								</div>
								{newText ? (
									isMarkdown ? (
										<div className="max-h-[68vh] overflow-y-auto pr-1 text-[13.5px]">
											<Markdown text={newText} />
										</div>
									) : (
										<CodeBlock code={newText} language={langOf(activeChange.path)} maxHeight="68vh" />
									)
								) : (
									<p className="text-[13px] italic text-muted">(File removed in R{activeTransition.toRound})</p>
								)}
							</div>
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

export function EvolutionTaskDetailPage() {
	const { id } = useParams();
	const [params, setParams] = useSearchParams();
	const isV10 = params.get("track") === "v10" || isV10EvolutionTaskId(id);
	const v9Catalog = useEvolutionCatalog();
	const v10Catalog = useV10EvolutionCatalog();
	const catalog = isV10 ? v10Catalog : v9Catalog;
	const detail = useEvolutionTaskDetail(id, isV10 ? "v10" : "v9");

	const task = detail.data;
	const allTasks = catalog.data?.tasks ?? [];
	const currentIdx = allTasks.findIndex((t) => t.id === id);
	const prevTask = currentIdx > 0 ? allTasks[currentIdx - 1] : null;
	const nextTask = currentIdx >= 0 && currentIdx < allTasks.length - 1 ? allTasks[currentIdx + 1] : null;
	const backRoot = isV10 ? "/evolution?track=v10" : "/evolution";
	const backCat = (sd: string) =>
		isV10 ? `/evolution?track=v10&category=${encodeURIComponent(sd)}` : `/evolution?category=${encodeURIComponent(sd)}`;

	const rawRound = params.get("round");
	const selectedRound = useMemo(() => {
		if (!task) return 0;
		const parsed = rawRound != null ? Number(rawRound) : task.finalRound;
		return task.versions.some((v) => v.round === parsed) ? parsed : task.finalRound;
	}, [task, rawRound]);

	const activeVersion = task?.versions.find((v) => v.round === selectedRound) ?? task?.versions[task.versions.length - 1];

	const rawTab = params.get("tab") as DetailTab | null;
	const validTabs: DetailTab[] = task?.evolved
		? ["instruction", "contract", "diff", "files", "overview"]
		: ["instruction", "contract", "files", "overview"];
	const activeTab: DetailTab = rawTab && validTabs.includes(rawTab) ? rawTab : "instruction";

	const fromRound = Number(params.get("from") ?? "0");
	const toRound = Number(params.get("to") ?? String(task?.finalRound ?? 1));

	function selectRound(r: number) {
		const next = new URLSearchParams(params);
		next.set("round", String(r));
		if (next.get("tab") === "diff") next.set("tab", "instruction");
		setParams(next, { replace: true });
	}

	function selectTab(t: DetailTab) {
		const next = new URLSearchParams(params);
		if (t === "instruction") next.delete("tab");
		else next.set("tab", t);
		setParams(next, { replace: true });
	}

	function openDiff(from: number, to: number) {
		const next = new URLSearchParams(params);
		next.set("tab", "diff");
		next.set("from", String(from));
		next.set("to", String(to));
		setParams(next, { replace: true });
	}

	if (detail.isPending) {
		return (
			<Page>
				<p role="status" className="text-muted">
					Loading task evolution details…
				</p>
			</Page>
		);
	}
	if (!task || !activeVersion) {
		return (
			<Page>
				<EmptyState title="Task not found in Evolution Explorer">
					<Link to={backRoot} className="underline">
						Back to Evolution Explorer
					</Link>
				</EmptyState>
			</Page>
		);
	}

	return (
		<Page className="pb-20">
			{/* Breadcrumb + Prev/Next */}
			<div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-muted">
				<div className="flex flex-wrap items-center gap-1.5">
					<Link to={backRoot} className="font-medium text-ink hover:underline">
						{isV10 ? "v10 Evolution Explorer" : "Evolution Explorer"}
					</Link>
					<span>/</span>
					<Link to={backCat(task.subdomain)} className="hover:underline">
						{task.categoryLabel}
					</Link>
					<span>/</span>
					<span className="font-mono text-ink/85">#{task.number}</span>
				</div>
				<div className="flex items-center gap-2">
					{prevTask && (
						<Link
							to={`/evolution/${encodeURIComponent(prevTask.id)}`}
							className="rounded border border-line bg-page px-2 py-0.5 text-[12px] hover:border-ink hover:bg-hover"
						>
							← #{prevTask.number}
						</Link>
					)}
					{nextTask && (
						<Link
							to={`/evolution/${encodeURIComponent(nextTask.id)}`}
							className="rounded border border-line bg-page px-2 py-0.5 text-[12px] hover:border-ink hover:bg-hover"
						>
							#{nextTask.number} →
						</Link>
					)}
				</div>
			</div>

			{/* Task Title & Metadata Header */}
			<header className="mt-3 rounded-xl border border-line bg-raised p-5 shadow-card">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div className="min-w-0 flex-1">
						<div className="flex flex-wrap items-center gap-1.5 text-[11.5px] font-medium">
							<span className="tnum rounded bg-ink px-1.5 py-0.5 font-mono font-bold text-page">#{task.number}</span>
							<Pill tone="accent">{task.categoryLabel}</Pill>
							{isV10 && task.stack ? (
								<span className={cx("rounded px-2 py-0.5 font-mono text-[11px] font-semibold", V10_STACK_TONES[task.stack] ?? "bg-soft text-muted")}>
									{task.stack}
								</span>
							) : (
								<Pill tone={task.sourcePool === "v9" ? "accent" : "neutral"}>
									{task.sourcePool === "v9" ? "v9 Tree-Merge" : "v8 Kept Base"}
								</Pill>
							)}
							{isV10 && task.conference ? (
								<Pill>{task.conference}</Pill>
							) : (
								<Pill tone={task.gpuRequired ? "yellow" : "neutral"}>{task.gpuRequired ? "GPU" : "CPU"}</Pill>
							)}
							{task.reviewScore != null && <Pill>Audit {task.reviewScore}/100</Pill>}
							<Pill tone={task.evolved ? "yellow" : "accent"}>
								{task.evolved ? `${task.versions.length} versions (R0 → R${task.finalRound})` : "1-shot R0 Final"}
							</Pill>
						</div>
						<PageTitle>{task.title}</PageTitle>
						<div className="mt-1 font-mono text-[12.5px] text-muted">{task.id}</div>
						{task.couplingTheme && !isV10 && (
							<p className="mt-2.5 max-w-[920px] text-[13.5px] leading-relaxed text-ink/90">
								<span className="font-semibold text-muted">Coupling Theme: </span>
								{task.couplingTheme}
							</p>
						)}
						{(task.forwardCoupling || task.feedbackCoupling) && (
							<div className="mt-2 grid gap-2 text-[12.5px] text-muted md:grid-cols-2">
								{task.forwardCoupling && (
									<div className="rounded-md border border-line/70 bg-sidebar/40 px-3 py-1.5">
										<span className="font-semibold text-ink">A → B: </span>
										{task.forwardCoupling}
									</div>
								)}
								{task.feedbackCoupling && (
									<div className="rounded-md border border-line/70 bg-sidebar/40 px-3 py-1.5">
										<span className="font-semibold text-ink">B → A: </span>
										{task.feedbackCoupling}
									</div>
								)}
							</div>
						)}
						{task.inspiredBy && (
							<div className="mt-2 text-[12px] text-muted">
								<span className="font-medium text-ink/80">Research lineage: </span>
								{task.inspiredBy.title} ({task.inspiredBy.venue})
								{task.repoUrl && <span className="ml-1.5 font-mono text-[11.5px]">· {task.repoUrl}</span>}
							</div>
						)}
					</div>
					<Link
						to={`/tasks/${encodeURIComponent(task.id)}?collection=${isV10 ? "v10" : "v9"}`}
						className="shrink-0 rounded-md border border-line bg-page px-2.5 py-1.5 text-[12px] text-muted hover:border-ink hover:text-ink"
					>
						Standard Task Page ↗
					</Link>
				</div>

				{/* Interactive Round Evolution Stepper */}
				<div className="mt-5 border-t border-line pt-4">
					<div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[12px]">
						<span className="font-semibold tracking-wide text-muted uppercase">
							Evolution Timeline ({task.versions.length} {task.versions.length === 1 ? "Version" : "Versions"}) — Click a round to inspect
						</span>
						{task.evolved && (
							<button
								type="button"
								onClick={() => openDiff(0, task.finalRound)}
								className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
							>
								<Icon name="branch" size={13} />
								Compare R0 → R{task.finalRound} (Full Evolution Diff)
							</button>
						)}
					</div>
					<div className={cx("flex flex-col gap-2 lg:flex-row lg:items-center", task.versions.length >= 4 && "overflow-x-auto pb-1")}>
						{task.versions.map((ver, idx) => {
							const active = ver.round === activeVersion.round && activeTab !== "diff";
							return (
								<div key={ver.roundId} className={cx("flex min-w-0 flex-1 flex-col lg:flex-row lg:items-center", task.versions.length >= 4 && "lg:min-w-[215px]")}>
									{idx > 0 && ver.diffFromPrev && (
										<button
											type="button"
											onClick={() => openDiff(ver.diffFromPrev!.fromRound, ver.diffFromPrev!.toRound)}
											className={cx(
												"mx-auto my-1 flex shrink-0 flex-col items-center rounded-md border px-2.5 py-1 text-[10.5px] leading-tight transition-colors lg:mx-2 lg:my-0",
												activeTab === "diff" &&
													fromRound === ver.diffFromPrev.fromRound &&
													toRound === ver.diffFromPrev.toRound
													? "border-accent bg-accent text-on-accent"
													: "border-line bg-sidebar text-muted hover:border-ink hover:text-ink",
											)}
											title="Inspect public file diffs for this hardening step"
										>
											<span className="font-semibold">Diff R{ver.diffFromPrev.fromRound}→R{ver.diffFromPrev.toRound}</span>
											<span className="tnum opacity-85">
												+{ver.diffFromPrev.filesAdded} ~{ver.diffFromPrev.filesModified}
												{ver.diffFromPrev.filesRemoved ? ` -${ver.diffFromPrev.filesRemoved}` : ""}
											</span>
										</button>
									)}
									<button
										type="button"
										aria-pressed={active}
										onClick={() => selectRound(ver.round)}
										className={cx(
											"flex w-full min-w-0 flex-1 items-center justify-between gap-3 rounded-lg border px-3.5 py-2.5 text-left transition-all",
											active
												? "border-ink bg-ink text-page shadow-card"
												: ver.isFinal
													? "border-[#0f9480]/50 bg-[#0f9480]/[0.05] text-ink hover:border-ink"
													: "border-yellow-glyph/45 bg-yellow-soft/35 text-ink hover:border-ink",
										)}
									>
										<div className="min-w-0">
											<div className="flex items-center gap-1.5 text-[13px] font-semibold">
												<span>{ver.label}</span>
												<span className={cx("font-mono text-[11px] font-normal", active ? "text-page/75" : "text-muted")}>
													v{ver.versionTag}
												</span>
											</div>
											<div className={cx("tnum mt-0.5 text-[11px]", active ? "text-page/80" : "text-muted")}>
												sol62m {ver.sol62m.verdict === "pass" ? "✓ 1/1" : "✗ 0/1"}
												{isV10
													? (ver.deepseek1214 && ver.deepseek1214.totalAll > 0
														? ` · DS1214 ${ver.deepseek1214.passAvg2}/${ver.deepseek1214.totalAvg2} · Q4 ${ver.qwen4.passAvg2}/${ver.qwen4.totalAvg2}`
														: "")
													: `${ver.deepseek1214 ? ` · DS1214 ${ver.deepseek1214.passAvg2}/${ver.deepseek1214.totalAvg2}` : ""} · DS1017 ${ver.deepseek.passAvg2}/${ver.deepseek.totalAvg2} · Q4 ${ver.qwen4.passAvg2}/${ver.qwen4.totalAvg2}`}
											</div>
										</div>
										<span className={cx("tnum shrink-0 font-mono text-[11px]", active ? "text-page/80" : "text-muted")}>
											{ver.publicFileCount} files
										</span>
									</button>
								</div>
							);
						})}
					</div>
				</div>
			</header>

			{/* Cross-Round Evaluation & Trajectory Comparison Matrix */}
			<section className="mt-6 rounded-xl border border-line bg-raised p-4 shadow-card">
				<div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
					<h2 className="text-[14.5px] font-semibold text-ink">
						Cross-Round Model Outcomes &amp; Full-Pika Trajectories
					</h2>
					<span className="text-[12px] text-muted">Click any run badge to open its 3-phase SSE Trajectory Viewer</span>
				</div>
				<div className="overflow-x-auto">
					<table className="w-full border-collapse text-left text-[12.5px]">
						<thead>
							<tr className="border-b border-line text-[11px] font-semibold tracking-wide text-muted uppercase">
								<th className="py-2 pr-3">Version</th>
								<th className="py-2 pr-3 text-model-openai">gpt-6.2-sol (medium)</th>
								<th className="py-2 pr-3 text-[#0284c7] dark:text-[#38bdf8]">DeepSeek 1214</th>
								{isV10 && <th className="py-2 pr-3 text-[#e11d48] dark:text-[#fb7185]">MiniMax M4</th>}
								{!isV10 && <th className="py-2 pr-3 text-model-deepseek">DeepSeek 1017</th>}
								<th className="py-2 pr-0 text-model-qwen">Qwen4-35B-A3B</th>
							</tr>
						</thead>
						<tbody>
							{task.versions.map((ver) => {
								const isSelected = ver.round === activeVersion.round;
								return (
									<tr
										key={ver.roundId}
										className={cx(
											"border-b border-line/70 align-top",
											isSelected && "bg-accent-soft/35",
										)}
									>
										<td className="py-2.5 pr-3 whitespace-nowrap">
											<button
												type="button"
												onClick={() => selectRound(ver.round)}
												className="text-left hover:underline"
											>
												<div className="flex items-center gap-1.5 font-semibold text-ink">
													<span
														className={cx(
															"inline-flex h-5 items-center rounded px-1.5 font-mono text-[11px] font-bold",
															ver.isFinal ? "bg-[#0f9480] text-white dark:bg-[#1aa898]" : "bg-yellow-glyph/85 text-white",
														)}
													>
														R{ver.round}
													</span>
													<span>{ver.isFinal ? "Final" : ver.round === 0 ? "Initial" : "Hardened"}</span>
												</div>
												<div className="tnum mt-0.5 font-mono text-[11px] text-muted">
													v{ver.versionTag} · {ver.instructionLines}L instr
												</div>
											</button>
										</td>
										<td className="py-2.5 pr-3">
											<div className="flex flex-wrap items-center gap-1.5">
												<SolChip sol={ver.sol62m} />
												{ver.sol62m.turns != null && (
													<span className="tnum text-[11px] text-muted">
														{ver.sol62m.turns}t · {formatMinutes(ver.sol62m.durationSec)}
													</span>
												)}
											</div>
										</td>
										<td className="py-2.5 pr-3">
											{ver.deepseek1214 && ver.deepseek1214.totalAll > 0 ? (
												<div className="space-y-1.5">
													<div className="flex items-center gap-2">
														<span
															className={cx(
																"tnum font-semibold",
																ver.deepseek1214.passAvg2 > 0 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-ink",
															)}
														>
															{ver.deepseek1214.passAvg2}/{ver.deepseek1214.totalAvg2} avg@2
														</span>
														<SubcheckBar pct={ver.deepseek1214.meanSubcheckPct} passCount={ver.deepseek1214.passAvg2} tone="deepseek1214" />
														<span className="tnum text-[11.5px] text-muted">
															mean {ver.deepseek1214.meanSubcheckPct != null ? `${ver.deepseek1214.meanSubcheckPct.toFixed(1)}%` : "—"}
														</span>
													</div>
													<div className="flex flex-wrap gap-1.5">
														{ver.deepseek1214.runs.map((r) => (
															<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="DeepSeek V4.1 Flash 1214" />
														))}
													</div>
												</div>
											) : (
												<span className="text-[11.5px] text-subtle">—</span>
											)}
										</td>
										{isV10 && (
											<td className="py-2.5 pr-3">
												{ver.minimaxM4 && ver.minimaxM4.totalAll > 0 ? (
													<div className="space-y-1.5">
														<div className="flex items-center gap-2">
															<span
																className={cx(
																	"tnum font-semibold",
																	ver.minimaxM4.passAvg2 > 0 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-ink",
																)}
															>
																{ver.minimaxM4.passAvg2}/{ver.minimaxM4.totalAvg2} avg@2
															</span>
															<SubcheckBar pct={ver.minimaxM4.meanSubcheckPct} passCount={ver.minimaxM4.passAvg2} tone="minimax" />
															<span className="tnum text-[11.5px] text-muted">
																mean {ver.minimaxM4.meanSubcheckPct != null ? `${ver.minimaxM4.meanSubcheckPct.toFixed(1)}%` : "—"}
															</span>
														</div>
														<div className="flex flex-wrap gap-1.5">
															{ver.minimaxM4.runs.map((r) => (
																<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="MiniMax M4" />
															))}
														</div>
													</div>
												) : (
													<span className="text-[11.5px] text-subtle">—</span>
												)}
											</td>
										)}
										{!isV10 && (
											<td className="py-2.5 pr-3">
												<div className="space-y-1.5">
													<div className="flex items-center gap-2">
														<span
															className={cx(
																"tnum font-semibold",
																ver.deepseek.passAvg2 > 0 ? "text-[#0b7a6a] dark:text-[#5fd3c4]" : "text-ink",
															)}
														>
															{ver.deepseek.passAvg2}/{ver.deepseek.totalAvg2} avg@2
														</span>
														<SubcheckBar pct={ver.deepseek.meanSubcheckPct} passCount={ver.deepseek.passAvg2} tone="deepseek" />
														<span className="tnum text-[11.5px] text-muted">
															mean {ver.deepseek.meanSubcheckPct != null ? `${ver.deepseek.meanSubcheckPct.toFixed(1)}%` : "—"}
														</span>
													</div>
													<div className="flex flex-wrap gap-1.5">
														{ver.deepseek.runs.map((r) => (
															<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="DeepSeek V4.1 Flash 1017" />
														))}
													</div>
												</div>
											</td>
										)}
										<td className="py-2.5 pr-0">
											{ver.qwen4.totalAll > 0 || !isV10 ? (
												<div className="space-y-1.5">
													<div className="flex items-center gap-2">
														<span className="tnum font-semibold text-ink">
															{ver.qwen4.passAvg2}/{ver.qwen4.totalAvg2} avg@2
														</span>
														<SubcheckBar pct={ver.qwen4.meanSubcheckPct} passCount={ver.qwen4.passAvg2} tone="qwen4" />
														<span className="tnum text-[11.5px] text-muted">
															mean {ver.qwen4.meanSubcheckPct != null ? `${ver.qwen4.meanSubcheckPct.toFixed(1)}%` : "—"}
														</span>
													</div>
													<div className="flex flex-wrap gap-1.5">
														{ver.qwen4.runs.map((r) => (
															<RunChip key={r.sample} run={r} label={`s${r.sample}`} modelLabel="Qwen4-35B-A3B" />
														))}
													</div>
												</div>
											) : (
												<span className="text-[11.5px] text-subtle">—</span>
											)}
										</td>
									</tr>
								);
							})}
						</tbody>
					</table>
				</div>
			</section>

			{/* Tabs Bar */}
			<div role="tablist" className="mt-7 flex flex-wrap items-center gap-5 border-b border-line text-[13.5px]">
				{(
					[
						["instruction", `Instruction (R${activeVersion.round})`],
						["contract", activeVersion.contract ? `Contract / Spec (R${activeVersion.round})` : `Contract (none in R${activeVersion.round})`],
						...(task.evolved ? ([["diff", `Compare Rounds (Diff)`]] as [DetailTab, string][]) : []),
						["files", `Public Files (${activeVersion.publicFileCount})`],
						["overview", `Overview & Resources (R${activeVersion.round})`],
					] as [DetailTab, string][]
				).map(([tid, label]) => (
					<button
						key={tid}
						role="tab"
						type="button"
						aria-selected={activeTab === tid}
						onClick={() => selectTab(tid)}
						className={cx(
							"-mb-px border-b-2 pb-2.5 transition-colors",
							activeTab === tid ? "border-ink font-semibold text-ink" : "border-transparent text-muted hover:text-ink",
						)}
					>
						{label}
					</button>
				))}
			</div>

			{/* Tab Body */}
			<div className="mt-5">
				{activeTab === "instruction" && (
					<div>
						<div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-sidebar/50 px-3 py-2 text-[12px]">
							<span className="font-mono text-muted">
								{activeVersion.versionTaskId} / instruction.md ({activeVersion.instructionLines} lines)
							</span>
							{activeVersion.round > 0 && (
								<button
									type="button"
									onClick={() => openDiff(activeVersion.round - 1, activeVersion.round)}
									className="font-medium text-accent hover:underline"
								>
									Show Diff vs R{activeVersion.round - 1} →
								</button>
							)}
						</div>
						<div className="rounded-xl border border-line bg-raised p-5 shadow-card">
							<Markdown text={activeVersion.instruction} />
						</div>
					</div>
				)}

				{activeTab === "contract" && (
					<div>
						{activeVersion.contract ? (
							<>
								<div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-sidebar/50 px-3 py-2 text-[12px]">
									<span className="font-mono text-muted">
										{activeVersion.versionTaskId} / {activeVersion.contractPath} ({activeVersion.contractLines} lines)
									</span>
									{activeVersion.round > 0 && (
										<button
											type="button"
											onClick={() => openDiff(activeVersion.round - 1, activeVersion.round)}
											className="font-medium text-accent hover:underline"
										>
											Show Diff vs R{activeVersion.round - 1} →
										</button>
									)}
								</div>
								<div className="rounded-xl border border-line bg-raised p-5 shadow-card">
									<Markdown text={activeVersion.contract} />
								</div>
							</>
						) : (
							<EmptyState title={`No standalone CONTRACT.md in R${activeVersion.round}`}>
								<p className="text-[13px] text-muted">
									Check the Instruction or Public Files tabs for this round's full specification.
								</p>
							</EmptyState>
						)}
					</div>
				)}

				{activeTab === "diff" && task.evolved && (
					<RoundComparePane
						task={task}
						fromRound={fromRound}
						toRound={toRound}
						onChangePair={(f, t) => openDiff(f, t)}
					/>
				)}

				{activeTab === "files" && <VersionFilesExplorer files={activeVersion.files} />}

				{activeTab === "overview" && (
					<div className="space-y-4">
						<dl className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-xl border border-line bg-raised p-4 text-[13px] shadow-card">
							<dt className="text-muted">Version ID</dt>
							<dd className="font-mono">{activeVersion.versionTaskId} (v{activeVersion.versionTag})</dd>
							<dt className="text-muted">Hardware</dt>
							<dd>{task.hardware.toUpperCase()}</dd>
							<dt className="text-muted">Resources</dt>
							<dd className="tnum">
								{activeVersion.resources.cpus ?? "?"} CPU · {activeVersion.resources.memory_mb ?? "?"} MiB RAM ·{" "}
								{activeVersion.resources.storage_mb ?? "?"} MiB disk · {activeVersion.resources.gpus ?? 0} GPU ·{" "}
								{activeVersion.resources.network_mode ?? "no-network"}
							</dd>
							<dt className="text-muted">Agent timeout</dt>
							<dd className="tnum">
								{activeVersion.agentTimeoutSec ? `${Math.round(activeVersion.agentTimeoutSec / 60)} min (${activeVersion.agentTimeoutSec}s)` : "—"}
							</dd>
							<dt className="text-muted">Workdir</dt>
							<dd className="font-mono">{activeVersion.resources.workdir ?? "/workspace"}</dd>
						</dl>
						<div className="rounded-xl border border-line bg-raised p-5 shadow-card">
							<Markdown text={activeVersion.readme} />
						</div>
					</div>
				)}
			</div>
		</Page>
	);
}
