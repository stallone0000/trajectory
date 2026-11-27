import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { Markdown } from "../components/Markdown";
import { PikaLink as Link } from "../components/PikaLink";
import { Icon } from "../components/icons";
import { cx, EmptyState, Page, PageTitle, Pill } from "../components/ui";
import { readBasePath, withBase } from "../lib/base";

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

export function FinalTaskCatalog() {
	const catalog = useCatalog();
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
					<div className="flex flex-wrap gap-x-4 gap-y-2 text-[13px]">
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

export function FinalTaskDetail({ id, archive }: { id: string | undefined; archive: ReactNode }) {
	const catalog = useCatalog();
	if (catalog.isPending) return <Page><p role="status" className="text-muted">Loading task…</p></Page>;
	if (!catalog.data) return <Page><EmptyState title="Could not load task">
		<button type="button" className="underline" onClick={() => void catalog.refetch()}>Try again</button>
	</EmptyState></Page>;
	const task = catalog.data.tasks.find((entry) => entry.id === id);
	if (!task) return archive;
	const category = catalog.data.categories.find((entry) => entry.id === task.category);
	const heading = `# ${task.title}\n`;
	const body = task.statement.startsWith(heading) ? task.statement.slice(heading.length) : task.statement;
	return (
		<Page className="pb-16">
			<div className="mb-3 flex flex-wrap items-center gap-2 text-[13px] text-muted">
				<Link to="/tasks" className="hover:text-ink hover:underline">NetBench tasks</Link>
				{category && <><span aria-hidden="true">/</span>
					<Link to={`/tasks?category=${category.id}`} className="hover:text-ink hover:underline">{category.label}</Link>
				</>}
			</div>
			<header className="max-w-[860px] rounded-xl border border-line bg-soft p-5 sm:p-7">
				<p className="mb-2 break-words font-mono text-[12px] text-muted">{task.id}</p>
				<PageTitle>{task.title}</PageTitle>
				<div className="mt-3"><Pill>{task.kind === "instruction" ? "Original instruction" : "Task overview"}</Pill></div>
			</header>
			<article className="mt-6 max-w-[860px] rounded-xl border border-line bg-page p-5 sm:p-7">
				<Markdown text={body} />
			</article>
		</Page>
	);
}
