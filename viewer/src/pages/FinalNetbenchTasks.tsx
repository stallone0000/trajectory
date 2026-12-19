import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { PikaLink as Link } from "../components/PikaLink";
import { Icon } from "../components/icons";
import { cx, EmptyState, Page, PageTitle } from "../components/ui";
import { readBasePath, withBase } from "../lib/base";
import { useMsweaData } from "../lib/mswea";
import { useV10EvolutionCatalog } from "./EvolutionExplorer";
import type { NetbenchTask } from "./NetbenchTasks";

interface FinalTask {
	id: string;
	title: string;
	category: string;
	statement: string;
	kind: "instruction" | "overview";
}

interface Catalog {
	categories: { id: string; label: string }[];
	tasks: FinalTask[];
}

interface V9Task extends FinalTask {
	hardware: "cpu" | "gpu";
	gpuRequired?: boolean;
	reviewScore?: number | null;
	hardeningRound?: number;
	cohort?: "finalized" | "agy-expansion" | string;
	sourcePool?: "v9" | "v8-kept" | "agy-expansion" | string;
	gateLabel?: string;
	parentA?: string;
	parentB?: string;
	couplingTheme?: string;
	finalizedUtc?: string;
}

interface V9Catalog {
	name: string;
	generatedUtc?: string;
	targetCount?: number;
	categories: { id: string; label: string }[];
	tasks: V9Task[];
}

interface V10Task extends FinalTask {
	stack: string;
	stackLabel?: string;
	paperTitle?: string;
	conference?: string;
	repoUrl?: string;
	hardware: string;
	reviewScore?: number | null;
	hardeningRound?: number;
	evolutionCount?: number;
	hasEvolution?: boolean;
	agentTimeoutSec?: number;
	gateLabel?: string;
	finalizedUtc?: string;
}

interface V10Catalog {
	name: string;
	generatedUtc?: string;
	targetCount?: number;
	stacks: { id: string; label: string }[];
	categories: { id: string; label: string }[];
	tasks: V10Task[];
}

function useCatalog() {
	return useQuery({
		queryKey: ["netbench-final-tasks"],
		queryFn: async ({ signal }): Promise<Catalog> => {
			const response = await fetch(withBase(readBasePath(), "data/netbench-final-tasks.json"), { signal });
			if (!response.ok) throw new Error("Could not load the task catalog");
			return response.json();
		},
	});
}

function useV9Catalog() {
	return useQuery({
		queryKey: ["netbench-v9-tasks"],
		queryFn: async ({ signal }): Promise<V9Catalog> => {
			const response = await fetch(withBase(readBasePath(), "data/netbench-v9-tasks.json"), { signal });
			if (!response.ok) return { name: "NetBench v9 Semantic Tree-Merge", categories: [], tasks: [] };
			return response.json();
		},
	});
}

function useV10Catalog() {
	return useQuery({
		queryKey: ["netbench-v10-tasks"],
		queryFn: async ({ signal }): Promise<V10Catalog> => {
			const response = await fetch(withBase(readBasePath(), "data/netbench-v10-tasks.json"), { signal });
			if (!response.ok) return { name: "NetBench v10 Real-Systems", stacks: [], categories: [], tasks: [] };
			return response.json();
		},
	});
}

export function FinalTaskCatalog() {
	const catalog = useCatalog();
	const v9Catalog = useV9Catalog();
	const v10Catalog = useV10Catalog();
	const v9Count = v9Catalog.data?.tasks.length ?? 0;
	const v10Count = v10Catalog.data?.tasks.length ?? 0;
	const [params, setParams] = useSearchParams();
	const [search, setSearch] = useState("");
	const term = search.trim().toLowerCase();
	const data = catalog.data;
	const categories = data?.categories ?? [];
	const selected = categories.find((category) => category.id === params.get("category"));
	const groups = categories.map((category) => ({
		...category,
		tasks: data?.tasks.filter((task) => task.category === category.id) ?? [],
	}));
	const visibleGroups = groups.filter((group) => !selected || group.id === selected.id).map((group) => ({
		...group,
		tasks: group.tasks.filter((task) => `${task.id} ${task.title} ${group.label}`.toLowerCase().includes(term)),
	})).filter((group) => group.tasks.length > 0);
	const shown = visibleGroups.reduce((total, group) => total + group.tasks.length, 0);

	function selectCategory(id: string) {
		const next = new URLSearchParams(params);
		if (id) next.set("category", id);
		else next.delete("category");
		setParams(next, { replace: true });
	}

	return (
		<Page className="pb-16">
			<header className="rounded-xl border border-line bg-linear-to-br from-[#edf8f4] to-page px-6 py-7 dark:from-[#152b28] sm:px-8 sm:py-9">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div>
						<PageTitle>NetBench tasks</PageTitle>
						{data && <p className="mt-2 text-[14px] text-muted">{data.tasks.length} CPU tasks across {categories.length} categories</p>}
					</div>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
						{v10Count > 0 && (
							<Link to="/tasks?collection=v10"
								className="rounded-md border border-[#0f9480] bg-[#0f9480] px-3 py-1 font-medium text-white hover:opacity-90">
								v10 Real-Systems ({v10Count})
							</Link>
						)}
						<Link to="/evolution?track=v10"
							className="rounded-md border border-[#0f9480]/55 bg-[#0f9480]/10 px-3 py-1 font-medium text-[#0b7a6a] hover:opacity-90 dark:text-[#5fd3c4]">
							v10 Evolution
						</Link>
						<Link to="/evolution"
							className="rounded-md border border-accent bg-accent px-3 py-1 font-medium text-on-accent hover:opacity-90">
							v9 Evolution (40 · 66 vers)
						</Link>
						{v9Count > 0 && (
							<Link to="/tasks?collection=v9"
								className="rounded-md border border-ink bg-ink px-3 py-1 font-medium text-page hover:opacity-90">
								v9 Tree-Merge ({v9Count})
							</Link>
						)}
						<Link to="/benchmark?set=120" className="font-medium underline underline-offset-4">Benchmark results</Link>
						<Link to="/tasks?collection=archive" className="text-muted underline underline-offset-4 hover:text-ink">Earlier task catalog</Link>
					</div>
				</div>
			</header>
			{catalog.isPending ? <p className="mt-6 text-muted" role="status">Loading tasks…</p> : !data ? (
				<EmptyState title="Could not load tasks">
					<button type="button" className="underline" onClick={() => void catalog.refetch()}>Try again</button>
				</EmptyState>
			) : (
				<>
					<div className="mt-7 flex flex-wrap items-center justify-between gap-3">
						<label className="relative flex w-full max-w-[360px] items-center">
							<Icon name="search" size={15} aria-hidden="true" className="pointer-events-none absolute left-3 text-muted" />
							<input type="search" aria-label="Search final tasks" placeholder="Search by task, number or category"
								value={search} onChange={(event) => setSearch(event.target.value)}
								className="h-10 w-full rounded-md border border-line bg-page pl-9 pr-3 text-[13px] outline-none focus:border-ink" />
						</label>
						<div className="flex flex-wrap items-center gap-3">
							<button type="button" aria-pressed={!selected} onClick={() => selectCategory("")}
								className={cx("rounded-md border px-3 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
									selected ? "border-line bg-page hover:bg-hover" : "border-ink bg-ink text-page")}>
								All categories
							</button>
							<span className="text-[13px] tabular-nums text-muted" aria-live="polite">{shown} of {data.tasks.length} tasks</span>
						</div>
					</div>
					<nav aria-label="Task categories" className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-4">
						{groups.map((group) => {
							const active = group.id === selected?.id;
							return (
								<button key={group.id} type="button" aria-pressed={active} onClick={() => selectCategory(group.id)}
									className={cx("flex min-h-12 items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-left text-[13px] leading-snug focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
										active ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover")}>
									<span>{group.label}</span>
									<span className={cx("shrink-0 tabular-nums", !active && "text-muted")}>{group.tasks.length}</span>
								</button>
							);
						})}
					</nav>
					{shown === 0 && <EmptyState title="No tasks match your filters" />}
					{visibleGroups.map((group) => (
						<section key={group.id} aria-labelledby={`category-${group.id}`} className="mt-9">
							<div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-2">
								<h2 id={`category-${group.id}`} className="text-[17px] font-semibold tracking-[-0.01em]">{group.label}</h2>
								<span className="text-[12px] tabular-nums text-muted">{group.tasks.length} tasks</span>
							</div>
							<div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
								{group.tasks.map((task) => (
									<Link key={task.id} to={`/tasks/${task.id}`}
										className="group flex min-h-25 flex-col justify-between gap-2 rounded-lg border border-line bg-page p-3.5 transition-colors hover:border-ink hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
										<span className="font-medium leading-snug text-ink group-hover:underline group-hover:underline-offset-4">{task.title}</span>
										<span className="break-words font-mono text-[11.5px] text-muted">{task.id}</span>
									</Link>
								))}
							</div>
						</section>
					))}
				</>
			)}
		</Page>
	);
}

export function V9TaskCatalog() {
	const catalog = useV9Catalog();
	const v10Catalog = useV10Catalog();
	const v10Count = v10Catalog.data?.tasks.length ?? 0;
	const mswea = useMsweaData();
	const [params, setParams] = useSearchParams();
	const [search, setSearch] = useState("");
	const term = search.trim().toLowerCase();
	const data = catalog.data;
	const categories = data?.categories ?? [];
	const allTasks = data?.tasks ?? [];
	const selectedCohort = params.get("cohort") || "";
	const finalizedCount = allTasks.filter((task) => (task.cohort ?? "finalized") === "finalized").length;
	const agyCount = allTasks.filter((task) => task.cohort === "agy-expansion").length;
	const cohortTasks = selectedCohort
		? allTasks.filter((task) => (task.cohort ?? "finalized") === selectedCohort)
		: allTasks;
	const selected = categories.find((category) => category.id === params.get("category"));
	const groups = categories.map((category) => ({
		...category,
		tasks: cohortTasks.filter((task) => task.category === category.id),
	}));
	const visibleGroups = groups
		.filter((group) => !selected || group.id === selected.id)
		.map((group) => ({
			...group,
			tasks: group.tasks.filter((task) =>
				`${task.id} ${task.title} ${task.couplingTheme ?? ""} ${task.hardware} ${task.cohort ?? ""} ${group.label}`
					.toLowerCase()
					.includes(term),
			),
		}))
		.filter((group) => group.tasks.length > 0);
	const shown = visibleGroups.reduce((total, group) => total + group.tasks.length, 0);
	const gpuCount = cohortTasks.filter((task) => task.gpuRequired || task.hardware === "gpu").length;
	const cpuCount = cohortTasks.length - gpuCount;
	const coveredCategories = groups.filter((group) => group.tasks.length > 0).length;

	function selectCategory(id: string) {
		const next = new URLSearchParams(params);
		next.set("collection", "v9");
		if (id) next.set("category", id);
		else next.delete("category");
		setParams(next, { replace: true });
	}

	function selectCohort(cohort: string) {
		const next = new URLSearchParams(params);
		next.set("collection", "v9");
		if (cohort) next.set("cohort", cohort);
		else next.delete("cohort");
		setParams(next, { replace: true });
	}

	return (
		<Page className="pb-16">
			<header className="rounded-xl border border-line bg-linear-to-br from-[#eef4ff] to-page px-6 py-7 dark:from-[#162238] sm:px-8 sm:py-9">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div>
						<div className="text-[12.5px] font-medium uppercase tracking-[0.04em] text-muted">
							NetBench · Semantic Tree-Merge
						</div>
						<PageTitle>NetBench v9 tasks</PageTitle>
						{data && (
							<p className="mt-2 text-[14px] text-muted">
								{cohortTasks.length} dual-parent tasks ({cpuCount} CPU · {gpuCount} GPU) across {coveredCategories} of {categories.length} subdomains
								{agyCount > 0 && !selectedCohort
									? ` · ${finalizedCount} sol62m-finalized + ${agyCount} agy DeepSeek-gated`
									: selectedCohort === "agy-expansion"
										? " · agy Gemini 4 Neon · DeepSeek V4.1 Flash avg@2 0/2"
										: " · gpt-6.2-sol medium 0/1"}
							</p>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
						<Link to="/tasks?collection=v10"
							className="rounded-md border border-[#0f9480] bg-[#0f9480] px-3 py-1 font-medium text-white hover:opacity-90">
							v10 Real-Systems{v10Count > 0 ? ` (${v10Count})` : ""}
						</Link>
						<Link to="/evolution?track=v10"
							className="rounded-md border border-[#0f9480]/55 bg-[#0f9480]/10 px-3 py-1 font-medium text-[#0b7a6a] hover:opacity-90 dark:text-[#5fd3c4]">
							v10 Evolution
						</Link>
						<Link to="/evolution"
							className="rounded-md border border-accent bg-accent px-3 py-1 font-medium text-on-accent hover:opacity-90">
							v9 Evolution (40 · 66 vers)
						</Link>
						<Link to="/tasks" className="font-medium underline underline-offset-4">Final 120 tasks</Link>
						<Link to="/benchmark?set=120" className="text-muted underline underline-offset-4 hover:text-ink">Benchmark results</Link>
						<Link to="/tasks?collection=archive" className="text-muted underline underline-offset-4 hover:text-ink">Earlier task catalog</Link>
					</div>
				</div>
			</header>
			{catalog.isPending ? <p className="mt-6 text-muted" role="status">Loading v9 tasks…</p> : !data ? (
				<EmptyState title="Could not load v9 tasks">
					<button type="button" className="underline" onClick={() => void catalog.refetch()}>Try again</button>
				</EmptyState>
			) : (
				<>
					<div className="mt-7 flex flex-wrap items-center justify-between gap-3">
						<label className="relative flex w-full max-w-[360px] items-center">
							<Icon name="search" size={15} aria-hidden="true" className="pointer-events-none absolute left-3 text-muted" />
							<input type="search" aria-label="Search v9 tasks" placeholder="Search by task, theme, GPU/CPU or category"
								value={search} onChange={(event) => setSearch(event.target.value)}
								className="h-10 w-full rounded-md border border-line bg-page pl-9 pr-3 text-[13px] outline-none focus:border-ink" />
						</label>
						<div className="flex flex-wrap items-center gap-2">
							{agyCount > 0 && (
								<>
									<button type="button" aria-pressed={!selectedCohort} onClick={() => selectCohort("")}
										className={cx("rounded-md border px-2.5 py-2 text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
											!selectedCohort ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover")}>
										All ({allTasks.length})
									</button>
									<button type="button" aria-pressed={selectedCohort === "finalized"} onClick={() => selectCohort("finalized")}
										className={cx("rounded-md border px-2.5 py-2 text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
											selectedCohort === "finalized" ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover")}>
										Finalized ({finalizedCount})
									</button>
									<button type="button" aria-pressed={selectedCohort === "agy-expansion"} onClick={() => selectCohort("agy-expansion")}
										className={cx("rounded-md border px-2.5 py-2 text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
											selectedCohort === "agy-expansion" ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover")}>
										agy Expansion ({agyCount})
									</button>
								</>
							)}
							<button type="button" aria-pressed={!selected} onClick={() => selectCategory("")}
								className={cx("rounded-md border px-3 py-2 text-[13px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
									selected ? "border-line bg-page hover:bg-hover" : "border-ink bg-ink text-page")}>
								All subdomains
							</button>
							<span className="text-[13px] tabular-nums text-muted" aria-live="polite">{shown} of {cohortTasks.length} tasks</span>
						</div>
					</div>
					<nav aria-label="v9 Task subdomains" className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-5">
						{groups.map((group) => {
							const active = group.id === selected?.id;
							return (
								<button key={group.id} type="button" aria-pressed={active} onClick={() => selectCategory(group.id)}
									className={cx("flex min-h-12 items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-left text-[13px] leading-snug focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
										active ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover",
										!active && group.tasks.length === 0 && "opacity-60")}>
									<span>{group.label}</span>
									<span className={cx("shrink-0 tabular-nums", !active && "text-muted")}>{group.tasks.length}</span>
								</button>
							);
						})}
					</nav>
					{shown === 0 && <EmptyState title="No v9 tasks match your filters" />}
					{visibleGroups.map((group) => (
						<section key={group.id} aria-labelledby={`v9-category-${group.id}`} className="mt-9">
							<div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-2">
								<h2 id={`v9-category-${group.id}`} className="text-[17px] font-semibold tracking-[-0.01em]">{group.label}</h2>
								<span className="text-[12px] tabular-nums text-muted">{group.tasks.length} {group.tasks.length === 1 ? "task" : "tasks"}</span>
							</div>
							<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
								{group.tasks.map((task) => {
									const isGpu = task.gpuRequired || task.hardware === "gpu";
									const runs = mswea
										? Array.from(mswea.sessions.entries()).filter(([, s]) => s.task === task.id)
										: [];
									return (
										<div key={task.id}
											className="group flex min-h-32 flex-col justify-between gap-2.5 rounded-lg border border-line bg-page p-4 transition-colors hover:border-ink hover:bg-hover">
											<Link to={`/tasks/${task.id}?collection=v9`}
												className="block space-y-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
												<div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
													<span className={cx("rounded px-1.5 py-0.5 uppercase tracking-[0.03em]",
														isGpu ? "bg-[#fff3bf] text-[#664100] dark:bg-[#3d2e00] dark:text-[#ffd43b]"
															: "bg-surface text-muted")}>
														{isGpu ? "GPU" : "CPU"}
													</span>
													{task.reviewScore != null && (
														<span className="rounded bg-surface px-1.5 py-0.5 tabular-nums text-muted">
															Score {task.reviewScore}/100
														</span>
													)}
													{task.cohort === "agy-expansion" ? (
														<span className="rounded bg-[#e7f0ff] px-1.5 py-0.5 tabular-nums text-[#1d4ed8] dark:bg-[#172554] dark:text-[#93c5fd]">
															agy · DS 0/2
														</span>
													) : (
														<>
															{task.sourcePool === "v8-kept" && (
																<span className="rounded bg-blue-soft px-1.5 py-0.5 text-blue">v8-kept</span>
															)}
															<span className="rounded bg-[#edf8f4] px-1.5 py-0.5 tabular-nums text-[#0b5e40] dark:bg-[#14332a] dark:text-[#63e6be]">
																R{task.hardeningRound ?? 0} · sol62m 0/1
															</span>
														</>
													)}
												</div>
												<div className="font-medium leading-snug text-ink group-hover:underline group-hover:underline-offset-4">
													{task.title}
												</div>
												{task.couplingTheme && (
													<p className="line-clamp-2 text-[12px] leading-relaxed text-muted">{task.couplingTheme}</p>
												)}
											</Link>
											<div className="space-y-1.5">
												{runs.length > 0 && (
													<div className="flex flex-wrap items-center gap-1.5 pt-1">
														{runs.map(([sid, run]) => (
															<Link key={sid} to={`/s/${sid}`}
																title={`Open trajectory: ${run.model} (${run.verdict}${run.detail ? ` · ${run.detail}` : ""})`}
																className={cx("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium hover:underline",
																	run.verdict === "pass"
																		? "border-[#0f9480]/50 bg-[#0f9480]/10 text-[#0b7a6a] dark:text-[#5fd3c4]"
																		: run.verdict === "fail"
																			? "border-red/40 bg-red-soft text-red"
																			: "border-line bg-soft text-muted")}>
																<span>{run.verdict === "pass" ? "✓" : run.verdict === "fail" ? "✗" : "–"}</span>
																<span>{run.model}</span>
															</Link>
														))}
													</div>
												)}
												<div className="break-words font-mono text-[11.5px] text-muted">{task.id}</div>
											</div>
										</div>
									);
								})}
							</div>
						</section>
					))}
				</>
			)}
		</Page>
	);
}

const STACK_TONES: Record<string, string> = {
	"ebpf-dpdk": "bg-[#fff3bf] text-[#664100] dark:bg-[#3d2e00] dark:text-[#ffd43b]",
	"netstack": "bg-[#e7f0ff] text-[#1d4ed8] dark:bg-[#172554] dark:text-[#93c5fd]",
	"p4": "bg-[#f3e8ff] text-[#6b21a8] dark:bg-[#3b0764] dark:text-[#d8b4fe]",
	"ns3": "bg-[#edf8f4] text-[#0b5e40] dark:bg-[#14332a] dark:text-[#63e6be]",
};

export function V10TaskCatalog() {
	const catalog = useV10Catalog();
	const v10Evo = useV10EvolutionCatalog();
	const mswea = useMsweaData();
	const [params, setParams] = useSearchParams();
	const [search, setSearch] = useState("");
	const term = search.trim().toLowerCase();
	const data = catalog.data;
	const categories = data?.categories ?? [];
	const stacks = data?.stacks ?? [];
	const allTasks = data?.tasks ?? [];
	const selectedStack = params.get("stack") || "";
	const stackTasks = selectedStack ? allTasks.filter((task) => task.stack === selectedStack) : allTasks;
	const selected = categories.find((category) => category.id === params.get("category"));
	const groups = categories.map((category) => ({
		...category,
		tasks: stackTasks.filter((task) => task.category === category.id),
	}));
	const visibleGroups = groups
		.filter((group) => !selected || group.id === selected.id)
		.map((group) => ({
			...group,
			tasks: group.tasks.filter((task) =>
				`${task.id} ${task.title} ${task.paperTitle ?? ""} ${task.conference ?? ""} ${task.stack} ${group.label}`
					.toLowerCase()
					.includes(term),
			),
		}))
		.filter((group) => group.tasks.length > 0);
	const shown = visibleGroups.reduce((total, group) => total + group.tasks.length, 0);
	const coveredCategories = groups.filter((group) => group.tasks.length > 0).length;

	function selectCategory(id: string) {
		const next = new URLSearchParams(params);
		next.set("collection", "v10");
		if (id) next.set("category", id);
		else next.delete("category");
		setParams(next, { replace: true });
	}

	function selectStack(stack: string) {
		const next = new URLSearchParams(params);
		next.set("collection", "v10");
		if (stack) next.set("stack", stack);
		else next.delete("stack");
		setParams(next, { replace: true });
	}

	return (
		<Page className="pb-16">
			<header className="rounded-xl border border-line bg-linear-to-br from-[#e8faf4] to-page px-6 py-7 dark:from-[#102b26] sm:px-8 sm:py-9">
				<div className="flex flex-wrap items-start justify-between gap-4">
					<div>
						<div className="text-[12.5px] font-medium uppercase tracking-[0.04em] text-[#0b7a6a] dark:text-[#5fd3c4]">
							NetBench v10 · Real-Systems Pure Single-Task
						</div>
						<PageTitle>NetBench v10 Real-Systems tasks</PageTitle>
						{data && (
							<p className="mt-2 max-w-[740px] text-[14px] text-muted">
								{stackTasks.length} real-systems tasks across {stacks.length} live networking stacks (Linux 7.0 eBPF/XDP · netns/BIRD/FRR/WireGuard · P4/BMv2 · ns-3.41) &amp; {coveredCategories} subdomains · grounded in top-venue papers + real open-source repos · gpt-6.2-sol medium 0/1
							</p>
						)}
					</div>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
						<Link to="/evolution?track=v10"
							className="rounded-md border border-accent bg-accent px-3 py-1 font-medium text-on-accent hover:opacity-90">
							v10 Evolution ({allTasks.length} · {v10Evo.data?.summary.totalVersions ?? allTasks.length} vers)
						</Link>
						<Link to="/benchmark?set=v10"
							className="rounded-md border border-[#0f9480] bg-[#0f9480] px-3 py-1 font-medium text-white hover:opacity-90">
							v10 Leaderboard ({allTasks.length})
						</Link>
						<Link to="/tasks?collection=v9"
							className="rounded-md border border-ink bg-ink px-3 py-1 font-medium text-page hover:opacity-90">
							v9 Tree-Merge
						</Link>
						<Link to="/evolution" className="font-medium underline underline-offset-4">v9 Evolution</Link>
						<Link to="/tasks" className="text-muted underline underline-offset-4 hover:text-ink">Final 120 tasks</Link>
					</div>
				</div>
			</header>
			{catalog.isPending ? <p className="mt-6 text-muted" role="status">Loading v10 tasks…</p> : !data ? (
				<EmptyState title="Could not load v10 tasks">
					<button type="button" className="underline" onClick={() => void catalog.refetch()}>Try again</button>
				</EmptyState>
			) : (
				<>
					<div className="mt-7 flex flex-wrap items-center justify-between gap-3">
						<label className="relative flex w-full max-w-[360px] items-center">
							<Icon name="search" size={15} aria-hidden="true" className="pointer-events-none absolute left-3 text-muted" />
							<input type="search" aria-label="Search v10 tasks" placeholder="Search by task, stack, paper, venue or subdomain"
								value={search} onChange={(event) => setSearch(event.target.value)}
								className="h-10 w-full rounded-md border border-line bg-page pl-9 pr-3 text-[13px] outline-none focus:border-ink" />
						</label>
						<div className="flex flex-wrap items-center gap-2">
							<button type="button" aria-pressed={!selectedStack} onClick={() => selectStack("")}
								className={cx("rounded-md border px-2.5 py-2 text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
									!selectedStack ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover")}>
								All stacks ({allTasks.length})
							</button>
							{stacks.map((st) => {
								const cnt = allTasks.filter((t) => t.stack === st.id).length;
								const active = selectedStack === st.id;
								return (
									<button key={st.id} type="button" aria-pressed={active} onClick={() => selectStack(st.id)}
										className={cx("rounded-md border px-2.5 py-2 text-[12.5px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
											active ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover")}>
										{st.id} ({cnt})
									</button>
								);
							})}
							<span className="text-[13px] tabular-nums text-muted" aria-live="polite">{shown} of {stackTasks.length} tasks</span>
						</div>
					</div>
					<nav aria-label="v10 Task subdomains" className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-5">
						{groups.map((group) => {
							const active = group.id === selected?.id;
							return (
								<button key={group.id} type="button" aria-pressed={active} onClick={() => selectCategory(active ? "" : group.id)}
									className={cx("flex min-h-12 items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-left text-[13px] leading-snug focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
										active ? "border-ink bg-ink text-page" : "border-line bg-page hover:bg-hover",
										!active && group.tasks.length === 0 && "opacity-60")}>
									<span>{group.label}</span>
									<span className={cx("shrink-0 tabular-nums", !active && "text-muted")}>{group.tasks.length}</span>
								</button>
							);
						})}
					</nav>
					{shown === 0 && <EmptyState title="No v10 tasks match your filters" />}
					{visibleGroups.map((group) => (
						<section key={group.id} aria-labelledby={`v10-category-${group.id}`} className="mt-9">
							<div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line pb-2">
								<h2 id={`v10-category-${group.id}`} className="text-[17px] font-semibold tracking-[-0.01em]">{group.label}</h2>
								<span className="text-[12px] tabular-nums text-muted">{group.tasks.length} {group.tasks.length === 1 ? "task" : "tasks"}</span>
							</div>
							<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
								{group.tasks.map((task) => {
									const runs = mswea
										? Array.from(mswea.sessions.entries()).filter(([, s]) => s.task === task.id)
										: [];
									return (
										<div key={task.id}
											className="group flex min-h-36 flex-col justify-between gap-2.5 rounded-lg border border-line bg-page p-4 transition-colors hover:border-ink hover:bg-hover">
											<Link to={`/tasks/${task.id}?collection=v10`}
												className="block space-y-1.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink">
												<div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
													<span className={cx("rounded px-1.5 py-0.5 font-mono", STACK_TONES[task.stack] ?? "bg-surface text-muted")}>
														{task.stack}
													</span>
													{task.conference && (
														<span className="rounded bg-surface px-1.5 py-0.5 text-muted">{task.conference}</span>
													)}
													{task.reviewScore != null && (
														<span className="rounded bg-surface px-1.5 py-0.5 tabular-nums text-muted">
															C={task.reviewScore}
														</span>
													)}
													<span className="rounded bg-[#edf8f4] px-1.5 py-0.5 tabular-nums text-[#0b5e40] dark:bg-[#14332a] dark:text-[#63e6be]">
														R{task.hardeningRound ?? 0} · sol62m 0/1
													</span>
												</div>
												<div className="font-medium leading-snug text-ink group-hover:underline group-hover:underline-offset-4">
													{task.title}
												</div>
												{task.paperTitle && (
													<p className="line-clamp-2 text-[12px] leading-relaxed text-muted">{task.paperTitle}</p>
												)}
											</Link>
											<div className="space-y-1.5">
												<div className="flex flex-wrap items-center gap-1.5 pt-1">
													<Link to={`/evolution/${encodeURIComponent(task.id)}`}
														title={task.hasEvolution ? `Inspect all ${task.evolutionCount} versions (R0 → R${task.hardeningRound}) & public diffs` : "Inspect in v10 Evolution Explorer"}
														className={cx("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium hover:underline",
															task.hasEvolution
																? "border-accent/45 bg-accent-soft text-accent"
																: "border-line bg-soft text-muted")}>
														<Icon name="branch" size={11} />
														<span>{task.hasEvolution ? `R0→R${task.hardeningRound} (${task.evolutionCount} vers)` : "1-shot R0"}</span>
													</Link>
													{runs.map(([sid, run]) => (
														<Link key={sid} to={`/s/${sid}`}
															title={`Open trajectory: ${run.model} (${run.verdict}${run.detail ? ` · ${run.detail}` : ""})`}
															className={cx("inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium hover:underline",
																run.verdict === "pass"
																	? "border-[#0f9480]/50 bg-[#0f9480]/10 text-[#0b7a6a] dark:text-[#5fd3c4]"
																	: run.verdict === "fail"
																		? "border-red/40 bg-red-soft text-red"
																		: "border-line bg-soft text-muted")}>
															<span>{run.verdict === "pass" ? "✓" : run.verdict === "fail" ? "✗" : "–"}</span>
															<span>{run.model.split("/").pop()}</span>
														</Link>
													))}
												</div>
												<div className="break-words font-mono text-[11.5px] text-muted">{task.id}</div>
											</div>
										</div>
									);
								})}
							</div>
						</section>
					))}
				</>
			)}
		</Page>
	);
}

export function FinalTaskDetail({ id, archive, render }: {
	id: string | undefined;
	archive: ReactNode;
	render: (task: NetbenchTask, category: string, collection?: "final" | "v9" | "v10") => ReactNode;
}) {
	const catalog = useCatalog();
	const v9Catalog = useV9Catalog();
	const v10Catalog = useV10Catalog();
	const finalTask = catalog.data?.tasks.find((entry) => entry.id === id);
	const v9Task = !finalTask ? v9Catalog.data?.tasks.find((entry) => entry.id === id) : undefined;
	const v10Task = !finalTask && !v9Task ? v10Catalog.data?.tasks.find((entry) => entry.id === id) : undefined;
	const matched = finalTask ?? v9Task ?? v10Task;
	const collection: "final" | "v9" | "v10" = finalTask ? "final" : v9Task ? "v9" : "v10";
	const detail = useQuery({
		queryKey: ["netbench-task-detail", collection, matched?.id],
		enabled: !!matched,
		queryFn: async ({ signal }): Promise<NetbenchTask> => {
			if (!matched) throw new Error("Task is missing from the task catalogs");
			const dir = collection === "v10" ? "data/netbench-v10" : collection === "v9" ? "data/netbench-v9" : "data/netbench-final";
			const path = `${dir}/${encodeURIComponent(matched.id)}.json`;
			const response = await fetch(withBase(readBasePath(), path), { signal });
			if (!response.ok) throw new Error("Could not load task information");
			return response.json();
		},
	});
	if (catalog.isPending || (!finalTask && v9Catalog.isPending) || (!finalTask && !v9Task && v10Catalog.isPending)) return <Page><p role="status" className="text-muted">Loading task…</p></Page>;
	if (!catalog.data && !v9Catalog.data && !v10Catalog.data) return <Page><EmptyState title="Could not load task">
		<button type="button" className="underline" onClick={() => { void catalog.refetch(); void v9Catalog.refetch(); void v10Catalog.refetch(); }}>Try again</button>
	</EmptyState></Page>;
	if (!matched) return archive;
	if (detail.isPending) return <Page><p role="status" className="text-muted">Loading task information…</p></Page>;
	if (!detail.data) return <Page><EmptyState title="Could not load task information">
		<button type="button" className="underline" onClick={() => void detail.refetch()}>Try again</button>
	</EmptyState></Page>;
	return render(detail.data, matched.category, collection);
}
