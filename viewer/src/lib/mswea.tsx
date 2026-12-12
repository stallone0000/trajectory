/**
 * trajectory fork: sessions translated from mini-swe-agent (scripts/mswea_to_pi.py).
 *
 * `data/mswea-projects.json` lists the projects whose sessions came from mini-swe-agent, and per session its task,
 * model, and verifier result. The static site shows these sessions on their own page, marks each of their session
 * pages, and shows each result as a badge, so they are never mistaken for native pi runs.
 */
import { useEffect, useState } from "react";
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
	pass: "border-[#0f9480]/50 bg-[#0f9480]/10 text-[#0b7a6a] dark:border-[#1aa898]/50 dark:bg-[#1aa898]/15 dark:text-[#5fd3c4]",
	fail: "border-red/40 bg-red-soft text-red",
	unscored: "border-line bg-soft text-muted",
};

/** The verifier's result for a translated session, as a small badge; nothing for other sessions. */
export function VerdictBadge({ id, large = false }: { id: string; large?: boolean }) {
	const data = useMsweaData();
	const s = data?.sessions.get(id);
	if (!s) return null;
	const mark = s.verdict === "pass" ? "✓" : s.verdict === "fail" ? "✗" : "–";
	const text = s.verdict === "unscored" && s.detail ? `Unscored · ${s.detail}` : VERDICT_LABELS[s.verdict];
	return (
		<span
			className={`inline-flex shrink-0 items-center gap-1 rounded-sm border font-medium ${VERDICT_STYLE[s.verdict]} ${
				large ? "h-6 px-2 text-[12.5px]" : "h-5 px-1.5 text-[11.5px]"
			}`}
			title={`Verifier result: ${text}${s.verdict !== "unscored" && s.detail ? ` (${s.detail})` : ""}`}
			data-verdict={s.verdict}
		>
			<span aria-hidden="true">{mark}</span>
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
		<div className="mt-1.5 text-[13px] leading-[1.55] text-muted" data-task-brief="">
			<span className="mr-1.5 font-medium text-ink">Task {task}</span>
			{brief}
		</div>
	);
}

export function MsweaNotice({ compact = false, id }: { compact?: boolean; id?: string }) {
	const data = useMsweaData();
	const harness = id ? data?.sessions.get(id)?.harness : undefined;
	const isHarbor = !!harness && harness.startsWith("harbor");
	const harnessLabel = isHarbor ? `Harbor 0.28.0 · ${harness.replace(/^harbor\//, "")}` : "mini-swe-agent";
	return (
		<div
			className="mt-3 rounded-md border border-line bg-soft px-3.5 py-2.5 text-[13px] leading-[1.55] text-muted"
			data-mswea-notice=""
		>
			<span className="mr-1.5 inline-flex items-center rounded-sm bg-ink px-1.5 py-[1px] text-[11px] font-medium tracking-wide text-page">
				{compact ? harnessLabel : "Harbor 0.28.0 & mini-swe-agent"}
			</span>
			{compact ? (
				isHarbor ? (
					<>
						This trajectory was recorded by <span className="text-ink">{harnessLabel}</span> and translated into pi&apos;s
						rich session format (thinking, structured tools, per-turn token/cache costs, and Context Drawer). The badge is
						the hidden verifier&apos;s result.
						{id && <TaskBrief id={id} />}
					</>
				) : (
					<>
						This trajectory was recorded by <span className="text-ink">mini-swe-agent</span> (bash-only harness), not by pi,
						and translated into pi&apos;s session format for display. The badge is the hidden verifier&apos;s result.
						{id && <TaskBrief id={id} />}
					</>
				)
			) : (
				<>
					These benchmark trajectories were recorded by <span className="text-ink">Harbor 0.28.0</span> (codex / terminus-2)
					or <span className="text-ink">mini-swe-agent</span> and translated into pi&apos;s session format for display. Each
					badge is the hidden verifier&apos;s result; &quot;Unscored&quot; means the run ended without a gradable submission.
					Red shell steps are commands that exited non-zero (usually failing tests while the model works), not API failures.
					Harbor runs include thinking traces, structured tool calls, token/cache breakdowns, and Context Drawer snapshots.
				</>
			)}
		</div>
	);
}
