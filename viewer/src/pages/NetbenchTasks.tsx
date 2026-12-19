/**
 * trajectory fork: NetBench task pages in the style of Terminal-Bench on Harbor Hub (task list, then per task a header
 * with tags and the run command, and README / Instruction / Files tabs).
 *
 * Reads `data/netbench-tasks-site.json` (scripts/netbench_tasks_export.py). Only public material is in that file:
 * instruction, task.toml and the environment/ build context. Reference solutions and hidden tests are listed as withheld.
 */
import { useEffect, useMemo, useState } from "react";
import { useParams, useSearchParams } from "react-router";
import { PikaLink as Link } from "../components/PikaLink";
import { CodeBlock } from "../components/code";
import { Markdown } from "../components/Markdown";
import { Icon } from "../components/icons";
import { cx, EmptyState, Page, PageTitle, Pill } from "../components/ui";
import { readBasePath, withBase } from "../lib/base";
import { useMsweaData } from "../lib/mswea";
import { useEvolutionCatalog, useV10EvolutionCatalog } from "./EvolutionExplorer";
import { FinalTaskCatalog, FinalTaskDetail, V9TaskCatalog, V10TaskCatalog } from "./FinalNetbenchTasks";

interface TaskFile {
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
export interface NetbenchTask {
	id: string;
	/** Task directory name (same for a legacy v1 task and its regenerated version). */
	slug: string;
	version: "current" | "legacy-v1";
	name: string;
	description: string;
	keywords: string[];
	category: string;
	hardware: string;
	resources: { cpus?: number; memory_mb?: number; storage_mb?: number; gpus?: number; network_mode?: string; workdir?: string };
	agentTimeoutSec?: number;
	review: { score?: number; status: string; formal: string };
	/** Seed paper (site metadata only; never shown to the agent). */
	inspiredBy?: { title: string; venue: string } | null;
	readme: string;
	instruction: string;
	files: TaskFile[];
	overview?: boolean;
}
interface SiteData {
	benchmark: string;
	tasks: NetbenchTask[];
}

let cached: Promise<SiteData> | undefined;
function useNetbench(): SiteData | null | undefined {
	const [data, setData] = useState<SiteData | null>();
	useEffect(() => {
		cached ??= fetch(withBase(readBasePath(), "data/netbench-tasks-site.json"))
			.then(async (r) => (r.ok ? ((await r.json()) as SiteData) : { benchmark: "NetBench", tasks: [] }))
			.catch(() => ({ benchmark: "NetBench", tasks: [] }));
		let live = true;
		cached.then((d) => live && setData(d));
		return () => {
			live = false;
		};
	}, []);
	return data;
}

const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const LANGS: Record<string, string> = { py: "python", sh: "bash", md: "markdown", json: "json", jsonl: "json", toml: "ini", c: "c", h: "c", rs: "rust", go: "go", yaml: "yaml", yml: "yaml" };
const langOf = (path: string) => (path.endsWith("Dockerfile") ? "dockerfile" : LANGS[path.split(".").pop() ?? ""]);
const isLegacy = (t: NetbenchTask) => t.version === "legacy-v1";
const runCommand = (t: NetbenchTask) => (isLegacy(t) ? `harbor run -p archive/batch-1-v1-20261111/tasks/${t.slug}` : `harbor run -p tasks/${t.slug}`);

function StatusPill({ task }: { task: NetbenchTask }) {
	const s = task.review.status;
	const tone = s === "accepted" ? "accent" : s.startsWith("difficulty gate passed") ? "neutral" : "yellow";
	return <Pill tone={tone} title={s}>{s === "accepted" ? "accepted" : s.split(" · ")[1] ?? s}</Pill>;
}

function Tags({ task }: { task: NetbenchTask }) {
	return (
		<div className="flex flex-wrap gap-1.5">
			{isLegacy(task) && <Pill tone="yellow" title="Archived first version; being regenerated">legacy v1</Pill>}
			<Pill tone="accent">{task.category}</Pill>
			{task.keywords.map((k) => (
				<Pill key={k}>{k}</Pill>
			))}
		</div>
	);
}

export function NetbenchTasksPage() {
	const [params] = useSearchParams();
	const collection = params.get("collection");
	if (collection === "archive") return <EarlierTasksPage />;
	if (collection === "v10") return <V10TaskCatalog />;
	if (collection === "v9") return <V9TaskCatalog />;
	return <FinalTaskCatalog />;
}

function EarlierTasksPage() {
	const data = useNetbench();
	const [query, setQuery] = useState("");
	const tasks = useMemo(() => {
		const q = query.trim().toLowerCase();
		return (data?.tasks ?? []).filter((t) => !q || [t.id, t.description, ...t.keywords].join(" ").toLowerCase().includes(q));
	}, [data, query]);
	if (data === undefined) return <Page><div role="status" className="text-muted">Loading tasks…</div></Page>;
	return (
		<Page className="pb-16">
			<div className="text-[13px] text-muted">Datasets / netbench</div>
			<PageTitle>Earlier task catalog</PageTitle>
			<Link to="/tasks" className="mt-2 inline-block text-[13px] underline underline-offset-4">Final 120 tasks</Link>
			<p className="mt-2 max-w-[760px] text-[14px] leading-[1.6] text-muted">
				Network-research agent tasks. Each task was authored, given an
				independent grader, reviewed by a separate agent, and must defeat a gpt-6-luna (high) baseline in at least one of two
				attempts. Tasks marked <b>in progress</b> are still being revised and may change. Large vendored code directories are
				summarised rather than expanded. Reference solutions and hidden tests are withheld to prevent benchmark contamination.
			</p>
			<div className="mt-6 flex items-center gap-3">
				<input
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="Search tasks…"
					aria-label="Search tasks"
					className="h-8 w-72 rounded-sm border border-line bg-page px-2.5 text-[13px] outline-none focus:border-ink"
				/>
				<span className="text-[13px] text-muted">{tasks.length} tasks</span>
			</div>
			{tasks.length === 0 ? (
				<EmptyState title="No tasks match" />
			) : (
				<div className="mt-4 overflow-x-auto">
					<table className="w-full border-collapse text-left text-[13.5px]">
						<thead>
							<tr className="border-b border-line text-[12px] tracking-wide text-muted uppercase">
								<th className="py-2 pr-4 font-medium">Task</th>
								<th className="py-2 pr-4 font-medium">Description</th>
								<th className="py-2 pr-4 font-medium">Tags</th>
								<th className="py-2 pr-4 font-medium">Status</th>
								<th className="py-2 pr-0 text-right font-medium" title="Independent reviewer score (0–100)">Review</th>
							</tr>
						</thead>
						<tbody>
							{tasks.map((t) => (
								<tr key={t.id} className="border-b border-line align-top hover:bg-hover">
									<td className="py-3 pr-4 font-medium whitespace-nowrap">
										<Link to={`/tasks/${t.id}?collection=archive`} className="hover:underline">{t.slug}</Link>
									</td>
									<td className="py-3 pr-4 leading-[1.5]">
										{t.description}
									</td>
									<td className="py-3 pr-4"><Tags task={t} /></td>
									<td className="py-3 pr-4"><StatusPill task={t} /></td>
									<td className="py-3 pr-0 text-right tabular-nums">{t.review.score ?? "—"}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Page>
	);
}

type Tab = "readme" | "instruction" | "files";
const TABS: { id: Tab; label: string }[] = [
	{ id: "readme", label: "README" },
	{ id: "instruction", label: "Instruction" },
	{ id: "files", label: "Files" },
];

function CopyCommand({ text }: { text: string }) {
	const [done, setDone] = useState(false);
	return (
		<div className="flex max-w-full items-center gap-2 rounded-sm border border-line bg-hover px-3 py-2 font-mono text-[13px]">
			<span className="truncate">{text}</span>
			<button
				type="button"
				aria-label="Copy command"
				className="ml-auto text-muted hover:text-ink"
				onClick={() => {
					void navigator.clipboard?.writeText(text);
					setDone(true);
					setTimeout(() => setDone(false), 1200);
				}}
			>
				<Icon name={done ? "check" : "copy"} size={14} />
			</button>
		</div>
	);
}

function FilesTab({ task }: { task: NetbenchTask }) {
	const first = task.files.find((f) => f.content !== undefined)?.path;
	const [sel, setSel] = useState(first);
	const file = task.files.find((f) => f.path === sel);
	return (
		<div className="grid gap-4 md:grid-cols-[280px_minmax(0,1fr)]">
			<ul className="text-[13px]">
				{task.files.map((f) => (
					<li key={f.path}>
						{f.collapsed ? (
							<div className="flex items-center gap-1.5 px-2 py-1 text-muted" title="Large directory (e.g. vendored upstream code) — not expanded on this page">
								<Icon name="folder" size={13} />
								<span className="truncate">{f.path}</span>
								<span className="ml-auto shrink-0 text-[11.5px]">{f.count} files · {fmtBytes(f.size)}</span>
							</div>
						) : f.withheld ? (
							<div className="flex items-center gap-1.5 px-2 py-1 text-muted" title="Withheld to prevent benchmark contamination">
								<Icon name="key" size={13} />
								<span className="truncate">{f.path}</span>
								<span className="ml-auto shrink-0 text-[11.5px]">{f.count} files withheld</span>
							</div>
						) : (
							<button
								type="button"
								onClick={() => setSel(f.path)}
								className={cx("flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left hover:bg-hover", sel === f.path && "bg-hover font-medium")}
							>
								<Icon name="file" size={13} />
								<span className="truncate">{f.path}</span>
								<span className="ml-auto shrink-0 text-[11.5px] text-muted">{fmtBytes(f.size)}</span>
							</button>
						)}
					</li>
				))}
			</ul>
			<div className="min-w-0">
				{file?.content !== undefined ? (
					<>
						<div className="mb-2 font-mono text-[12.5px] text-muted">{file.path}</div>
						<CodeBlock code={file.content} language={langOf(file.path)} maxHeight="70vh" />
					</>
				) : (
					<div className="text-[13px] text-muted">
						{!file
							? "Select a file."
							: file.vendored
								? `${file.path} (${fmtBytes(file.size)}) is part of vendored upstream code; its content is not reproduced on this preview page (it is in the full release repository).`
								: file.large
									? `${file.path} is larger than 1 MB (${fmtBytes(file.size)}); only its presence is shown here (full content is in the release repository).`
							: file.metadataOnly
								? `${file.path} (${fmtBytes(file.size)}) is listed for reference.`
								: `${file.path} is a binary file (${fmtBytes(file.size)}).`}
					</div>
				)}
			</div>
		</div>
	);
}

function Facts({ task }: { task: NetbenchTask }) {
	const r = task.resources;
	const rows: [string, string][] = [
		["Hardware", task.hardware],
		["Resources", `${r.cpus ?? "?"} CPU · ${r.memory_mb ?? "?"} MiB RAM · ${r.storage_mb ?? "?"} MiB disk · ${r.gpus ?? 0} GPU · ${r.network_mode ?? ""}`],
		["Agent timeout", task.agentTimeoutSec ? `${Math.round(task.agentTimeoutSec / 60)} min` : "—"],
		["Review", `${task.review.score ?? "—"}/100 · ${task.review.status} · ${task.review.formal}`],
	];
	if (task.inspiredBy) rows.push(["Inspired by", `${task.inspiredBy.title} (${task.inspiredBy.venue})`]);
	return (
		<dl className="grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
			{rows.map(([k, v]) => (
				<div key={k} className="contents">
					<dt className="text-muted">{k}</dt>
					<dd className="min-w-0 break-words">{v}</dd>
				</div>
			))}
		</dl>
	);
}

export function NetbenchTaskPage() {
	const { id } = useParams();
	const [params] = useSearchParams();
	const archive = <EarlierTaskDetail />;
	return params.get("collection") === "archive" ? archive : <FinalTaskDetail id={id} archive={archive}
		render={(task, category, collection) => <TaskDetails key={task.id} task={task} category={category} collection={collection} />} />;
}

function EarlierTaskDetail() {
	const { id } = useParams();
	const data = useNetbench();
	const task = data?.tasks.find((t) => t.id === id);
	if (data === undefined) return <Page><div role="status" className="text-muted">Loading task…</div></Page>;
	if (!task) return <Page><EmptyState title="Task not found"><Link to="/tasks" className="underline">All tasks</Link></EmptyState></Page>;
	return <TaskDetails key={task.id} task={task} />;
}

function TaskTrajectories({ taskId }: { taskId: string }) {
	const mswea = useMsweaData();
	if (!mswea) return null;
	const runs = Array.from(mswea.sessions.entries()).filter(([, s]) => s.task === taskId);
	if (runs.length === 0) return null;
	return (
		<div className="mt-4 flex flex-wrap items-center gap-2 text-[13px]">
			<span className="text-muted">Trajectories:</span>
			{runs.map(([sid, run]) => (
				<Link key={sid} to={`/s/${sid}`}
					className={cx("inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[12.5px] font-medium hover:underline",
						run.verdict === "pass"
							? "border-[#0f9480]/50 bg-[#0f9480]/10 text-[#0b7a6a] dark:text-[#5fd3c4]"
							: run.verdict === "fail"
								? "border-red/40 bg-red-soft text-red"
								: "border-line bg-soft text-muted")}>
					<span>{run.verdict === "pass" ? "✓" : run.verdict === "fail" ? "✗" : "–"}</span>
					<span>{run.model}</span>
					{run.detail && <span className="text-[11.5px] opacity-80">({run.detail})</span>}
				</Link>
			))}
		</div>
	);
}

function TaskDetails({ task, category, collection }: { task: NetbenchTask; category?: string; collection?: "final" | "v9" | "v10" }) {
	const [params, setParams] = useSearchParams();
	const evoCatalog = useEvolutionCatalog();
	const v10EvoCatalog = useV10EvolutionCatalog();
	const evoTask =
		(collection === "v10"
			? v10EvoCatalog.data?.tasks.find((entry) => entry.id === task.id)
			: evoCatalog.data?.tasks.find((entry) => entry.id === task.id)) ??
		v10EvoCatalog.data?.tasks.find((entry) => entry.id === task.id);
	const tab = TABS.some((item) => item.id === params.get("tab")) ? params.get("tab") as Tab : "readme";
	const backTo = collection === "v10"
		? (category ? `/tasks?collection=v10&category=${category}` : "/tasks?collection=v10")
		: collection === "v9"
			? (category ? `/tasks?collection=v9&category=${category}` : "/tasks?collection=v9")
			: (category ? `/tasks?category=${category}` : "/tasks?collection=archive");
	const backLabel = collection === "v10"
		? `NetBench v10 Real-Systems · ${task.category}`
		: collection === "v9"
			? `NetBench v9 · ${task.category}`
			: (category ? task.category : "Earlier task catalog");
	return (
		<Page className="pb-16">
			<div className="text-[13px] text-muted">
				<Link to={backTo} className="hover:underline">
					{backLabel}
				</Link> / {task.slug}
			</div>
			<PageTitle>netbench / {task.slug}{isLegacy(task) ? " (legacy v1)" : ""}</PageTitle>
			<p className="mt-2 max-w-[820px] text-[15px] leading-[1.55]">{task.description}</p>
			<div className="mt-3 flex flex-wrap items-center gap-2"><StatusPill task={task} /><Tags task={task} /></div>
			{!task.overview && <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_380px]">
				<CopyCommand text={runCommand(task)} />
			</div>}
			<div className="mt-5"><Facts task={task} /></div>
			{evoTask && (
				<div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/35 bg-accent-soft/45 px-3.5 py-2.5 text-[13px]">
					<div>
						<span className="font-semibold text-ink">
							{evoTask.evolved
								? `Evolution history available: ${evoTask.versions.length} versions (R0 → R${evoTask.finalRound})`
								: evoTask.sourcePool === "v10-realnet"
									? "Part of the NetBench v10 Evolution Explorer (1-shot R0)"
									: "Part of the Finalized 40 Evolution Explorer (1-shot R0)"}
						</span>
						<span className="ml-2 text-muted">Compare public specs/diffs and model trajectories side-by-side.</span>
					</div>
					<Link
						to={`/evolution/${encodeURIComponent(evoTask.id)}`}
						className="inline-flex items-center gap-1 rounded-md border border-accent bg-accent px-2.5 py-1 text-[12px] font-medium text-on-accent hover:opacity-90"
					>
						<Icon name="branch" size={12} />
						Open in Evolution Explorer →
					</Link>
				</div>
			)}
			<TaskTrajectories taskId={task.id} />
			<div role="tablist" className="mt-7 flex gap-5 border-b border-line text-[14px]">
				{TABS.map((t) => (
					<button
						key={t.id}
						role="tab"
						type="button"
						aria-selected={tab === t.id}
						onClick={() => {
							const next = new URLSearchParams(params);
							if (t.id === "readme") next.delete("tab");
							else next.set("tab", t.id);
							setParams(next, { replace: true });
						}}
						className={cx("-mb-px border-b-2 pb-2", tab === t.id ? "border-ink font-medium" : "border-transparent text-muted hover:text-ink")}
					>
						{task.overview && t.id === "instruction" ? "Overview" : t.label}
					</button>
				))}
			</div>
			<div className="mt-5">
				{tab === "readme" && (task.readme ? <Markdown text={task.readme} /> : <EmptyState title="No README" />)}
				{tab === "instruction" && (
					<>
						{!task.overview && <div className="mb-2 font-mono text-[12.5px] text-muted">instruction.md</div>}
						<Markdown text={task.instruction} />
					</>
				)}
				{tab === "files" && (task.files.length ? <FilesTab task={task} /> : <EmptyState title="Public overview" />)}
			</div>
		</Page>
	);
}
