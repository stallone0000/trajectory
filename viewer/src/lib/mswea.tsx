/**
 * trajectory fork: sessions translated from mini-swe-agent (scripts/mswea_to_pi.py).
 *
 * `data/mswea-projects.json` lists the projects whose sessions came from mini-swe-agent, and per session its task,
 * model, and verifier result. The static site shows these sessions on their own page, marks each of their session
 * pages, and shows each result as a badge, so they are never mistaken for native pi runs.
 */
import { useEffect, useState } from "react";
import { PikaLink as Link } from "../components/PikaLink";
import { Icon } from "../components/icons";
import { cx } from "../components/ui";
import { readBasePath, withBase } from "./base";

export type Verdict = "pass" | "fail" | "unscored";
export interface MsweaSession {
	project?: string;
	task: string;
	model: string;
	verdict: Verdict;
	/** Agent harness used for the run (e.g. "harbor/codex", "harbor/terminus-2", or "mini-swe-agent"). */
	harness?: string;
	/** Model calls that produced an answer, and the trajectory's totals (see scripts/mswea_import.py). */
	steps?: number;
	failedRequests?: number;
	toolCalls?: number;
	tokens?: number;
	cost?: number;
	durationMs?: number;
	/** Why there is no score, or how a score was decided (e.g. "API error", "adjudicated"). */
	detail?: string;
}
export interface MsweaData {
	projects: Set<string>;
	sessions: Map<string, MsweaSession>;
	/** Task id -> a one or two sentence description of what it tests. */
	tasks: Map<string, string>;
}
type RawData = { projects?: string[]; sessions?: Record<string, MsweaSession>; tasks?: Record<string, string> };

let cached: Promise<MsweaData> | undefined;

export function msweaData(): Promise<MsweaData> {
	cached ??= fetch(withBase(readBasePath(), "data/mswea-projects.json"))
		.then(async (r): Promise<RawData> => (r.ok ? ((await r.json()) as RawData) : {}))
		.catch((): RawData => ({}))
		.then((raw) => ({
			projects: new Set(raw.projects ?? []),
			sessions: new Map(Object.entries(raw.sessions ?? {})),
			tasks: new Map(Object.entries(raw.tasks ?? {})),
		}));
	return cached;
}

export function useMsweaData(): MsweaData | undefined {
	const [data, setData] = useState<MsweaData>();
	useEffect(() => {
		let live = true;
		void msweaData().then((d) => live && setData(d));
		return () => {
			live = false;
		};
	}, []);
	return data;
}

export function useIsMswea(project: string | undefined): boolean {
	const data = useMsweaData();
	return !!project && !!data?.projects.has(project);
}

export const VERDICT_LABELS: Record<Verdict, string> = { pass: "Passed", fail: "Failed", unscored: "Unscored" };

const VERDICT_STYLE: Record<Verdict, string> = {
	pass: "border-[#0f9480]/45 bg-[#0f9480]/12 text-[#0b7a6a] dark:border-[#1aa898]/45 dark:bg-[#1aa898]/15 dark:text-[#5fd3c4]",
	fail: "border-red/35 bg-red-soft text-red",
	unscored: "border-line bg-soft text-muted",
};

function HarborMark({ size = 12, className }: { size?: number; className?: string }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.55}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={className}
		>
			<circle cx="8" cy="3.5" r="1.6" />
			<path d="M8 5.2v8.3M5 7.5h6M3 10.2c.6 2.2 2.5 3.3 5 3.3s4.4-1.1 5-3.3" />
		</svg>
	);
}

/** The verifier's result for a translated session, as a small badge; nothing for other sessions. */
export function VerdictBadge({ id, large = false }: { id: string; large?: boolean }) {
	const data = useMsweaData();
	const s = data?.sessions.get(id);
	if (!s) return null;
	const mark = s.verdict === "pass" ? "✓" : s.verdict === "fail" ? "✗" : "–";
	const text = s.verdict === "unscored" && s.detail ? `Unscored · ${s.detail}` : VERDICT_LABELS[s.verdict];
	return (
		<span
			className={cx(
				"inline-flex shrink-0 items-center gap-1 rounded-[5px] border font-semibold tracking-[-0.005em] shadow-card",
				VERDICT_STYLE[s.verdict],
				large ? "h-[25px] px-2.5 text-[12px]" : "h-5 px-1.5 text-[11.5px]",
			)}
			title={`Verifier result: ${text}${s.verdict !== "unscored" && s.detail ? ` (${s.detail})` : ""}`}
			data-verdict={s.verdict}
		>
			<span aria-hidden="true" className="text-[11px] leading-none">
				{mark}
			</span>
			{text}
		</span>
	);
}

/** The task a translated session ran, and what it tests; nothing for other sessions. */
export function TaskBrief({ id }: { id: string }) {
	const data = useMsweaData();
	const task = data?.sessions.get(id)?.task;
	const brief = task ? data?.tasks.get(task) : undefined;
	if (!task || !brief) return null;
	return (
		<div className="mt-1.5 text-[12.5px] leading-[1.5] text-muted" data-task-brief="">
			<span className="mr-1.5 font-medium text-ink">Task {task}</span>
			{brief}
		</div>
	);
}

function normalizeHarnessBadge(harness: string): string {
	return harness.startsWith("harbor/") ? `harbor-${harness.slice("harbor/".length)}` : harness;
}

export function MsweaNotice({ compact = false, id }: { compact?: boolean; id?: string }) {
	const data = useMsweaData();
	const [expanded, setExpanded] = useState(false);
	const session = id ? data?.sessions.get(id) : undefined;
	const harness = session?.harness;
	const isHarbor = !!harness && harness.startsWith("harbor");
	const harnessBadge = isHarbor ? normalizeHarnessBadge(harness) : "mini-swe-agent";
	const task = session?.task;
	const brief = task ? data?.tasks.get(task) : undefined;
	const roundMatch = task ? /^(.+)__round-(\d+)$/.exec(task) : null;
	const baseTask = roundMatch ? roundMatch[1] : task;
	const btRoundMatch = !roundMatch && session?.project === "netbench-v9-breakthroughs" && session?.detail
		? /^r(\d+)\s+breakthrough/.exec(session.detail)
		: null;
	const roundNum = roundMatch ? roundMatch[2] : btRoundMatch ? btRoundMatch[1] : undefined;
	const isFinalizedBreakthrough =
		session?.project === "netbench-v9-breakthroughs" && !!session?.detail?.includes("hardened->FINALIZED");
	const isBlockedBreakthrough =
		session?.project === "netbench-v9-breakthroughs" && !isFinalizedBreakthrough;
	const isEvoProject =
		session?.project === "netbench-v10-realnet" ||
		session?.project === "netbench-v10-evo" ||
		session?.project === "netbench-v9-final40-evo" ||
		session?.project === "netbench-v9-ds1214" ||
		session?.project === "netbench-v9" ||
		isFinalizedBreakthrough;
	const taskHref =
		baseTask && !isBlockedBreakthrough
			? isEvoProject
				? `/evolution/${encodeURIComponent(baseTask)}${roundNum !== undefined ? `?round=${roundNum}` : ""}`
				: `/tasks/${encodeURIComponent(baseTask)}${session?.project?.startsWith("netbench-v9") ? "?collection=v9" : ""}`
			: undefined;
	const taskLinkLabel = isEvoProject ? (roundNum !== undefined ? `Evolution R${roundNum}` : "Evolution") : "Task spec";
	const detail = session?.verdict !== "unscored" ? session?.detail : undefined;

	if (compact) {
		return (
			<div
				className="mt-2 rounded-md border border-line/85 bg-sidebar/55 px-2.5 py-1.5 text-[12px] leading-5 text-muted shadow-card"
				data-mswea-notice=""
			>
				<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<span
						className={cx(
							"inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border px-1.5 text-[11px] font-semibold tracking-[0.01em]",
							isHarbor
								? "border-accent/25 bg-accent-soft text-accent"
								: "border-line-strong/80 bg-soft text-ink/85",
						)}
					>
						{isHarbor ? <HarborMark size={11} className="shrink-0" /> : <Icon name="terminal" size={11} className="shrink-0 opacity-80" />}
						{isHarbor ? "Harbor 0.28.0" : "mini-swe-agent"}
					</span>
					{isHarbor && (
						<span
							className="mono inline-flex h-5 shrink-0 items-center rounded-sm border border-line bg-raised px-1.5 text-[11px] font-medium text-ink/85"
							title={`Agent harness: ${harnessBadge}`}
						>
							{harnessBadge}
						</span>
					)}
					{detail && (
						<span
							className={cx(
								"tnum inline-flex h-5 shrink-0 items-center rounded-sm px-1.5 text-[11px] font-medium",
								session?.verdict === "pass" ? "bg-green-soft text-green" : "bg-red-soft text-red",
							)}
							title={`Verifier detail: ${detail}`}
						>
							{detail}
						</span>
					)}
					{brief ? (
						<span className="min-w-0 flex-1 truncate text-muted" title={`Task ${task}: ${brief}`} data-task-brief="">
							<span className="mr-1 font-medium text-ink/85">{task}</span>
							<span aria-hidden="true" className="mr-1 text-subtle/70">
								·
							</span>
							{brief}
						</span>
					) : (
						<span className="min-w-0 flex-1 truncate text-muted">
							{isHarbor
								? "Translated Harbor benchmark trajectory · hidden verifier badge"
								: "Translated mini-swe-agent bash trajectory · hidden verifier badge"}
						</span>
					)}
					<span className="ml-auto flex shrink-0 items-center gap-1.5">
						{taskHref && (
							<Link
								to={taskHref}
								className="inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border border-line-strong/75 bg-raised px-2 text-[11.5px] font-medium text-ink/90 shadow-xs transition-colors duration-150 hover:border-accent/50 hover:bg-accent-soft/60 hover:text-accent"
								title={`Open task specification for ${task}`}
								data-task-spec-link=""
							>
								<Icon name={isEvoProject ? "branch" : "file"} size={11} className="shrink-0 opacity-80" />
								<span>{taskLinkLabel}</span>
								<Icon name="external" size={10} className="shrink-0 opacity-65" />
							</Link>
						)}
						<button
							type="button"
							onClick={() => setExpanded((v) => !v)}
							aria-expanded={expanded}
							aria-label={expanded ? "Hide provenance details" : "Show provenance details"}
							title={expanded ? "Hide provenance details" : "Trajectory provenance & notes"}
							className={cx(
								"inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-[11px] font-medium transition-colors duration-150",
								expanded ? "bg-hover text-ink" : "text-subtle hover:bg-hover hover:text-ink",
							)}
						>
							<Icon name="info" size={12} className="shrink-0" />
							<span className="max-sm:sr-only">{expanded ? "Less" : "Info"}</span>
						</button>
					</span>
				</div>
				{expanded && (
					<div className="mt-2 border-t border-line/75 pt-2 text-[12.5px] leading-[1.55] text-muted">
						{isHarbor ? (
							<p>
								Recorded by <span className="font-medium text-ink">Harbor 0.28.0 · {harnessBadge}</span> and translated into
								pi&apos;s rich session format (thinking traces, structured tools, per-turn token/cache costs, and Context Drawer).
								The badge reflects the hidden verifier&apos;s result.
							</p>
						) : (
							<p>
								Recorded by <span className="font-medium text-ink">mini-swe-agent</span> (bash-only harness), not by pi, and
								translated into pi&apos;s session format for display. The badge reflects the hidden verifier&apos;s result.
							</p>
						)}
						{task && brief && (
							<p className="mt-1 text-muted">
								<span className="mr-1.5 font-medium text-ink">Task {task}:</span>
								{brief}
							</p>
						)}
					</div>
				)}
			</div>
		);
	}

	return (
		<div
			className="mt-3 flex items-start gap-2.5 rounded-lg border border-line bg-sidebar/55 px-3.5 py-2.5 text-[13px] leading-[1.55] text-muted shadow-card"
			data-mswea-notice=""
		>
			<span className="mt-0.5 inline-flex h-5 shrink-0 items-center gap-1 rounded-sm border border-accent/25 bg-accent-soft px-1.5 text-[11px] font-semibold tracking-[0.01em] text-accent">
				<HarborMark size={11} className="shrink-0" />
				Harbor 0.28.0 &amp; mini-swe-agent
			</span>
			<p className="min-w-0 flex-1">
				These benchmark trajectories were recorded by <span className="font-medium text-ink">Harbor 0.28.0</span> (codex / terminus-2)
				or <span className="font-medium text-ink">mini-swe-agent</span> and translated into pi&apos;s session format for display. Each
				badge is the hidden verifier&apos;s result; &quot;Unscored&quot; means the run ended without a gradable submission.
				Red shell steps are commands that exited non-zero (usually failing tests while the model works), not API failures.
				Harbor runs include thinking traces, structured tool calls, token/cache breakdowns, and Context Drawer snapshots.
			</p>
		</div>
	);
}
