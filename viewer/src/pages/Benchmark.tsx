/**
 * trajectory fork: benchmark leaderboard for trajectories translated from mini-swe-agent.
 *
 * Reads `data/mswea-projects.json` (scripts/mswea_import.py): per session its task, model, verifier verdict, and
 * figures. Models are ranked by tasks solved; ties go to the shorter trajectories (fewer model calls per task on
 * average). The task × model grid uses status colour plus a ✓/✗ glyph (never colour alone), validated for colour-vision
 * deficiency in light and dark mode.
 */
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { PikaLink as Link } from "../components/PikaLink";
import { ModelName } from "../components/ModelName";
import { cx, EmptyState, Page, PageTitle } from "../components/ui";
import { readBasePath, withBase } from "../lib/base";
import { formatCost, formatCount, formatDuration } from "../lib/format";
import { useMsweaData, type MsweaSession } from "../lib/mswea";

const verdicts = {
	pass: { label: "Passed", mark: "✓", color: "bg-[#0f9480] dark:bg-[#1aa898] text-white" },
	fail: { label: "Failed", mark: "✗", color: "bg-[#d52b1e] dark:bg-[#ef5a4c] text-white" },
	unscored: { label: "Unscored", mark: "–", color: "bg-soft text-muted" },
	skipped: { label: "Skipped", mark: "·", color: "bg-soft text-muted" },
} as const;

interface Cell extends Omit<MsweaSession, "verdict"> {
	id?: string;
	verdict: keyof typeof verdicts;
	cases?: [number, number] | null;
	previous?: boolean;
}
interface Row {
	model: string;
	name: string;
	solved: number;
	total: number;
	metrics?: { avgSteps: number; avgTokens: number; avgDuration: number; cost: number };
	provider?: string;
	cells: Map<string, Cell>;
}

interface FinalBenchmark {
	models: { id: string; provider: string }[];
	tasks: {
		id: string;
		number: number;
		category: string;
		cells: Record<string, {
			status: "pass" | "fail" | "ungraded" | "skipped";
			cases?: [number, number] | null;
			reason?: string;
			source?: "previous" | "new";
		}>;
	}[];
	scored: number;
	eligible: number;
	ungraded: number;
	reused: number;
}

const bare = (model: string) => model.split("/").pop() ?? model;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const providers: Record<string, string> = { paratera: "Paratera", bailian: "Alibaba Cloud Model Studio" };

export function BenchmarkPage() {
	const [params, setParams] = useSearchParams();
	const showFinal = params.get("set") === "120";

	function selectBenchmark(final: boolean) {
		if (final === showFinal) return;
		const next = new URLSearchParams(params);
		if (final) next.set("set", "120");
		else next.delete("set");
		setParams(next);
	}

	return (
		<Page className="pb-24">
			<PageTitle>Benchmark</PageTitle>
			<div className="mt-4 flex flex-wrap gap-1.5 text-[13px]" role="group" aria-label="Benchmark size">
				{[false, true].map((final) => (
					<button
						key={String(final)}
						type="button"
						aria-pressed={showFinal === final}
						onClick={() => selectBenchmark(final)}
						className={cx("h-8 rounded-sm border px-3", showFinal === final ? "border-ink bg-ink text-page" : "border-line hover:bg-hover")}
					>
						{final ? "120 tasks" : "20 tasks"}
					</button>
				))}
			</div>
			{showFinal ? <FinalBenchmarkResults /> : <OriginalBenchmarkResults />}
		</Page>
	);
}

function FinalBenchmarkResults() {
	const [search, setSearch] = useState("");
	const [category, setCategory] = useState("");
	const query = useQuery({
		queryKey: ["netbench-120"],
		queryFn: async ({ signal }): Promise<FinalBenchmark> => {
			const response = await fetch(withBase(readBasePath(), "data/benchmark-120.json"), { signal });
			if (!response.ok) throw new Error("Could not load the 120-task benchmark");
			return response.json();
		},
	});
	const data = query.data;
	const rows = useMemo(() => (data?.models.map(({ id, provider }): Row => {
		const cells = new Map(data.tasks.map(({ id: task, cells: results }): [string, Cell] => {
			const result = results[id];
			return [task, {
				task,
				model: id,
				verdict: result.status === "ungraded" ? "unscored" : result.status,
				cases: result.cases,
				detail: result.reason,
				previous: result.source === "previous",
			}];
		}));
		const verdicts = [...cells.values()].map((cell) => cell.verdict);
		return {
			model: id, name: id, provider: providers[provider] ?? provider, cells,
			solved: verdicts.filter((s) => s === "pass").length,
			total: verdicts.filter((s) => s === "pass" || s === "fail").length,
		};
	}) ?? []).sort((a, b) => b.solved - a.solved || a.name.localeCompare(b.name)), [data]);
	if (query.isPending) return <p className="mt-6 text-muted" role="status">Loading benchmark results…</p>;
	if (!data) return <EmptyState title="Could not load benchmark results">
		<button className="underline" type="button" onClick={() => void query.refetch()}>Try again</button>
	</EmptyState>;
	const categories = [...new Set(data.tasks.map((task) => task.category))].sort();
	const term = search.trim().toLowerCase();
	const tasks = data.tasks.filter((task) => (!category || category === task.category) &&
		(!term || `${task.number} ${task.id} ${task.category}`.toLowerCase().includes(term)));
	return (
		<>
			<p className="mt-3 max-w-[860px] text-[14px] leading-[1.6] text-muted">
				<span className="text-ink">NetBench CPU</span> · {data.scored} of {data.eligible} eligible results scored,
				{" "}{data.ungraded} unscored, {data.reused} from the 20-task benchmark. Solve rates use scored results.
			</p>
			<BenchmarkTables rows={rows} tasks={tasks.map((task) => task.id)} totalTasks={data.tasks.length}
				brief={(id) => data.tasks.find((task) => task.id === id)?.category} final
				filters={
					<div className="mb-3 mt-3 flex flex-wrap items-end gap-3 text-[13px]">
						<label className="grid gap-1 text-muted">Find a task
							<input type="search" value={search} onChange={(event) => setSearch(event.target.value)}
								className="h-8 rounded-sm border border-line bg-page px-2.5 text-ink" />
						</label>
						<label className="grid gap-1 text-muted">Category
							<select value={category} onChange={(event) => setCategory(event.target.value)}
								className="h-8 rounded-sm border border-line bg-page px-2.5 text-ink">
								<option value="">All categories</option>
								{categories.map((option) => <option key={option}>{option}</option>)}
							</select>
						</label>
					</div>
				}
			/>
		</>
	);
}

function OriginalBenchmarkResults() {
	const data = useMsweaData();
	const [params, setParams] = useSearchParams();

	const projects = useMemo(() => {
		const count = new Map<string, number>();
		const tasks = new Map<string, Set<string>>();
		for (const s of data?.sessions.values() ?? []) {
			if (!s.project) continue;
			count.set(s.project, (count.get(s.project) ?? 0) + 1);
			tasks.set(s.project, (tasks.get(s.project) ?? new Set()).add(s.task));
		}
		// A benchmark is a project that covers several tasks; single-task trial projects stay on the trajectory list.
		return [...count.entries()].filter(([p]) => (tasks.get(p)?.size ?? 0) >= 4).sort((a, b) => b[1] - a[1]).map(([p]) => p);
	}, [data]);
	const project = params.get("project") ?? projects[0];

	const { rows, tasks, perTask } = useMemo(() => {
		const cells: Cell[] = [...(data?.sessions.entries() ?? [])].filter(([, s]) => s.project === project)
			.map(([id, s]) => ({ ...s, id, verdict: s.verdict === "pass" ? "pass" : "fail" }));
		const tasks = [...new Set(cells.map((c) => c.task))].sort();
		const byModel = new Map<string, Cell[]>();
		for (const c of cells) byModel.set(c.model, [...(byModel.get(c.model) ?? []), c]);
		const rows: Row[] = [...byModel.entries()].map(([model, list]) => ({
			model,
			name: bare(model),
			solved: list.filter((c) => c.verdict === "pass").length,
			total: list.length,
			metrics: {
				avgSteps: mean(list.map((c) => c.steps ?? 0)),
				avgTokens: mean(list.map((c) => c.tokens ?? 0)),
				avgDuration: mean(list.map((c) => c.durationMs ?? 0)),
				cost: list.reduce((a, c) => a + (c.cost ?? 0), 0),
			},
			cells: new Map(list.map((c) => [c.task, c])),
		}));
		// Most tasks solved first; equal scores go to the shorter trajectories.
		rows.sort((a, b) => b.solved - a.solved || (a.metrics?.avgSteps ?? 0) - (b.metrics?.avgSteps ?? 0) || a.name.localeCompare(b.name));
		const perTask = new Map(tasks.map((t) => [t, cells.filter((c) => c.task === t && c.verdict === "pass").length]));
		return { rows, tasks, perTask };
	}, [data, project]);

	if (data && !rows.length) {
		return <EmptyState title="No benchmark results">No translated benchmark runs are published yet.</EmptyState>;
	}
	const brief = (task: string) => data?.tasks.get(task);

	return (
		<>
			<p className="mt-3 max-w-[860px] text-[14px] leading-[1.6] text-muted">
				<span className="text-ink">{project}</span>: {tasks.length} networking tasks, each attempted once by every model with the
				mini-swe-agent harness and checked by a hidden verifier. Models are ranked by tasks solved; models with the same
				score are ordered by trajectory length (fewer model calls per task first). Runs that ended without a gradable
				submission count as not solved.
			</p>
			{projects.length > 1 && (
				<div className="mt-4 flex flex-wrap gap-1.5 text-[13px]" role="group" aria-label="Benchmark">
					{projects.map((p) => (
						<button
							key={p}
							type="button"
							onClick={() => setParams({ project: p }, { replace: true })}
							className={cx("h-7 rounded-sm border px-2.5", p === project ? "border-ink bg-ink text-page" : "border-line hover:bg-hover")}
						>
							{p}
						</button>
					))}
				</div>
			)}
			<BenchmarkTables rows={rows} tasks={tasks} totalTasks={tasks.length} brief={brief} project={project} perTask={perTask} />
		</>
	);
}

function BenchmarkTables({ rows, tasks, totalTasks, brief, project, perTask, final = false, filters }: {
	rows: Row[];
	tasks: string[];
	totalTasks: number;
	brief: (task: string) => string | undefined;
	project?: string;
	perTask?: Map<string, number>;
	final?: boolean;
	filters?: ReactNode;
}) {
	const [hover, setHover] = useState<Cell>();
	const selected = hover && tasks.includes(hover.task) ? hover : undefined;
	const trajectories = rows.reduce((total, row) => total + row.total, 0);
	const solved = rows.reduce((total, row) => total + row.solved, 0);
	const visibleVerdicts = final ? (["pass", "fail", "unscored", "skipped"] as const) : (["pass", "fail"] as const);

	return (
		<>
			{/* Headline figures */}
			<dl className="mt-7 grid grid-cols-4 border-y border-line max-md:grid-cols-2" data-benchmark-kpis="">
				{[
					["Models", String(rows.length)],
					["Tasks", String(totalTasks)],
					[final ? "Scored results" : "Trajectories", String(trajectories)],
					["Solved overall", trajectories ? `${Math.round((100 * solved) / trajectories)}%` : "–"],
				].map(([label, value], i) => (
					<div key={label} className={cx("px-5 py-4", i > 0 && "border-l border-line max-md:[&:nth-child(3)]:border-l-0")}>
						<dd className="text-[26px] leading-none font-semibold tracking-[-0.02em]">{value}</dd>
						<dt className="mt-1.5 text-[12.5px] text-muted">{label}</dt>
					</div>
				))}
			</dl>

			{/* Leaderboard */}
			<h2 className="mt-10 text-[17px] font-semibold tracking-[-0.01em]">Leaderboard</h2>
			<div className="mt-3 overflow-x-auto">
				<table className={cx("w-full border-collapse text-[13.5px]", final ? "min-w-[560px]" : "min-w-[760px]")} data-leaderboard="">
					<thead>
						<tr className="h-8 border-b border-ink text-left text-[12px] font-medium text-muted">
							<th className="w-10 pl-1.5 font-medium">#</th>
							<th className="font-medium">Model</th>
							<th className="w-[260px] font-medium">Solved</th>
							{final ? <th className="pr-2 text-right font-medium">Provider</th> : <>
								<th className="text-right font-medium" title="Model calls per task that produced an answer (trajectory length)">Avg steps</th>
								<th className="text-right font-medium">Avg tokens</th>
								<th className="text-right font-medium">Avg time</th>
								<th className="pr-2 text-right font-medium" title="Estimated from list prices">Total cost</th>
							</>}
						</tr>
					</thead>
					<tbody>
						{rows.map((r, i) => {
							const rank = i === 0 || rows[i - 1].solved !== r.solved || rows[i - 1].metrics?.avgSteps !== r.metrics?.avgSteps ? i + 1 : undefined;
							return (
								<tr key={r.model} className="h-12 border-b border-line hover:bg-hover" data-leader={r.name}>
									<td className="pl-1.5 text-[15px] font-semibold tabular-nums">{rank ?? ""}</td>
									<td>
										{final ? <ModelName model={r.name} /> : <Link
											to={`/mswea?project=${encodeURIComponent(project ?? "")}&model=${encodeURIComponent(r.name)}`}
											className="inline-flex min-w-0 items-center gap-1.5 font-medium hover:underline"
											title={`Open ${r.name}'s trajectories`}
										>
											<ModelName model={r.name} />
										</Link>}
									</td>
									<td>
										<div className="flex items-center gap-3">
											<span className="w-[62px] shrink-0 tabular-nums">
												<span className="font-semibold">{r.solved}</span>
												<span className="text-muted">/{r.total}</span>
											</span>
											<span className="relative h-1.5 flex-1 rounded-full bg-line" aria-hidden="true">
												<span
													className="absolute inset-y-0 left-0 rounded-full bg-ink"
													style={{ width: `${r.total ? (100 * r.solved) / r.total : 0}%` }}
												/>
											</span>
											<span className="w-10 shrink-0 text-right text-muted tabular-nums">
												{r.total ? Math.round((100 * r.solved) / r.total) : 0}%
											</span>
										</div>
									</td>
									{r.metrics ? <>
										<td className="text-right tabular-nums">{r.metrics.avgSteps.toFixed(1)}</td>
										<td className="text-right tabular-nums">{formatCount(r.metrics.avgTokens)}</td>
										<td className="text-right tabular-nums">{formatDuration(r.metrics.avgDuration)}</td>
										<td className="pr-2 text-right tabular-nums">{formatCost(r.metrics.cost)}</td>
									</> : <td className="pr-2 text-right text-muted">{r.provider}</td>}
								</tr>
							);
						})}
					</tbody>
				</table>
			</div>

			{/* Task × model results */}
			<div className="mt-12 flex flex-wrap items-end justify-between gap-3">
				<h2 className="text-[17px] font-semibold tracking-[-0.01em]">Results by task</h2>
				<div className="flex flex-wrap items-center gap-4 text-[12.5px] text-muted" aria-label="Legend">
					{visibleVerdicts.map((status) => (
						<span key={status} className="inline-flex items-center gap-1.5">
							<span aria-hidden="true" className={cx("inline-flex size-4 items-center justify-center rounded-[4px] text-[10px] font-bold", verdicts[status].color)}>
								{verdicts[status].mark}
							</span>
							{verdicts[status].label}
						</span>
					))}
				</div>
			</div>
			{filters}
			{tasks.length === 0 && final ? <p className="py-4 text-[13px] text-muted">No tasks match these filters.</p> : (
			<div className="mt-3 overflow-x-auto" role="region" aria-label="Task results grid" tabIndex={0}
				onMouseLeave={() => { if (!final) setHover(undefined); }}>
				<table className="table-fixed border-separate border-spacing-[3px] pr-16 text-[12.5px]" data-results-grid="">
					<thead>
						<tr>
							<th className={cx("min-w-[190px]", final && "sticky left-0 z-10 bg-page")} />
							{tasks.map((t) => (
								<th key={t} className="relative h-[150px] w-8 min-w-8 max-w-8 p-0 align-bottom font-normal" title={brief(t) ? `${t}: ${brief(t)}` : t}>
									{/* Rotated labels take no column width: every column stays one cell wide. */}
									<span className="absolute bottom-1.5 left-[15px] origin-bottom-left -rotate-55 whitespace-nowrap text-muted">{t}</span>
								</th>
							))}
							<th className="pl-3 text-left align-bottom text-[12px] font-medium text-muted">Solved</th>
						</tr>
					</thead>
					<tbody>
						{rows.map((r) => (
							<tr key={r.model}>
								<th scope="row" className={cx("pr-3 text-left font-normal", final && "sticky left-0 z-10 bg-page")}>
									<ModelName model={r.name} />
								</th>
								{tasks.map((t) => {
									const c = r.cells.get(t);
									if (!c) return <td key={t} className="size-8 rounded-[4px] bg-soft" title={`${t} · ${r.name}: no run`} />;
									const verdict = verdicts[c.verdict];
									const label = `${t} · ${r.name}: ${verdict.label}${c.steps !== undefined ? ` · ${c.steps} steps` : ""}`;
									const control = {
										"aria-label": label,
										title: label,
										onMouseEnter: () => setHover(c),
										onFocus: () => setHover(c),
										className: cx(
											"flex size-8 items-center justify-center rounded-[4px] text-[13px] font-bold outline-offset-2 hover:opacity-85 focus-visible:outline-2 focus-visible:outline-ink",
											verdict.color,
											selected === c && "ring-2 ring-ink ring-offset-2 ring-offset-page",
										),
									};
									return (
										<td key={t} className="size-8 p-0">
											{c.id ? <Link to={`/s/${encodeURIComponent(c.id)}`} {...control}>{verdict.mark}</Link>
												: <button type="button" {...control} onClick={() => setHover(c)}>{verdict.mark}</button>}
										</td>
									);
								})}
								<td className="pl-3 font-semibold tabular-nums">
									{r.solved}
									<span className="font-normal text-muted">/{r.total}</span>
								</td>
							</tr>
						))}
						<tr>
							<th scope="row" className={cx("pt-1.5 pr-3 text-left text-[12px] font-medium text-muted", final && "sticky left-0 z-10 bg-page")}>Models solving</th>
							{tasks.map((t) => {
								const count = perTask?.get(t) ?? rows.filter((r) => r.cells.get(t)?.verdict === "pass").length;
								return <td key={t} className="pt-1.5 text-center text-[12px] text-muted tabular-nums" title={`${t}: ${count} of ${rows.length} models`}>{count}</td>;
							})}
							<td />
						</tr>
					</tbody>
				</table>
			</div>
			)}
			{/* Readout of the hovered or focused cell; every figure is also on the trajectory page. */}
			<div className="mt-3 min-h-[44px] rounded-md border border-line bg-soft px-3.5 py-2.5 text-[13px] leading-[1.5] text-muted" aria-live="polite" data-grid-readout="">
				{selected ? (
					<>
						<span className="font-medium text-ink">{selected.task}</span> · {bare(selected.model)} ·{" "}
						<span className={cx("font-medium", selected.verdict === "pass" && "text-[#0b7a6a] dark:text-[#5fd3c4]", selected.verdict === "fail" && "text-red")}>
							{verdicts[selected.verdict].label}
						</span>
						{selected.cases && ` · ${selected.cases.join(" / ")} verifier cases passed`}
						{selected.previous && " · From the 20-task benchmark"}
						{selected.steps !== undefined && ` · ${selected.steps} steps`}
						{selected.tokens !== undefined && ` · ${formatCount(selected.tokens)} tokens`}
						{selected.durationMs !== undefined && ` · ${formatDuration(selected.durationMs)}`}
						{selected.cost !== undefined && ` · ${formatCost(selected.cost)}`}
						{selected.detail && <span> · {selected.detail}</span>}
						{brief(selected.task) && <div className="mt-0.5">{brief(selected.task)}</div>}
					</>
				) : (
					final ? "Select a result to see its scoring details." : "Focus or hover over a result for details, or open its trajectory."
				)}
			</div>
		</>
	);
}
