import { skipToken, useInfiniteQuery, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Icon } from "../components/icons";
import { useScrollRoot } from "../components/Layout";
import { Markdown } from "../components/Markdown";
import { ReportList } from "../components/Ticket";
import { cx, EmptyState, ErrorState, Pill, Skeleton, SkeletonLines, Toggle } from "../components/ui";
import { useApi } from "../lib/api";
import { dataId } from "../lib/dataId";
import { formatCost, formatCount, formatDateTime, formatDuration, plural } from "../lib/format";
import { useShortcuts } from "../lib/keyboard";
import { turnReports } from "../lib/tickets";
import type { Entry, SessionTrace, TraceLlmRecord, Turn } from "../lib/types";
import { useViewState } from "../lib/viewState";
import { useScrollMargin } from "../lib/virtual";
import { traceKey } from "../trace/data";
import { recordIsError, turnStart } from "../trace/kinds";
import { KindBullet } from "../trace/parts";
import {
	buildTimeline,
	countTimelineCategories,
	itemMatchesCategory,
	itemMatchesQuery,
	type StepFilter,
	type TimelineCounts,
	type TimelineItem,
} from "./timeline";
import { TimelineItemView, type TranscriptDisplayPrefs } from "./TimelineItemView";

export const TURN_PAGE_SIZE = 100;
export const ENTRY_PAGE_SIZE = 200;

type Row =
	| { type: "head"; key: string; turn: Turn; position: number; expanded: boolean }
	| { type: "item"; key: string; turn: Turn; item: TimelineItem }
	| { type: "status"; key: string; turn: Turn; status: "loading" | "error" | "more" | "empty" | "filtered-empty"; error?: unknown }
	| { type: "foot"; key: string; turn: Turn }
	| { type: "turns-loader"; key: string };

interface TurnEntries {
	entries: Entry[];
	pages: Entry[][];
	loading: boolean;
	error: unknown;
	hasMore: boolean;
}

interface StepJumpEntry {
	stepNumber: number;
	seq: number;
	isError: boolean;
	toolCount: number;
}

export function entriesKey(sessionId: string, turn: Pick<Turn, "endSeq">, from: number) {
	return ["entries", sessionId, from, turn.endSeq] as const;
}

const HIGHLIGHT_MS = 2500;
const LONG_PROMPT_CHARS = 420;
const LONG_PROMPT_LINES = 7;

function parseTurnStartMs(turn: Turn): number | undefined {
	const ms = Date.parse(turn.at);
	return Number.isFinite(ms) ? ms : undefined;
}

function estimateRow(row: Row | undefined, prefs: TranscriptDisplayPrefs): number {
	if (!row) return 80;
	switch (row.type) {
		case "head":
			return 200;
		case "item": {
			const item = row.item;
			if (item.kind === "step") {
				const header = 34;
				const thinking = item.hasThinking ? (prefs.cotMode === "full" ? 150 : 54) : 0;
				const text = item.hasText ? 54 : 0;
				const tools = item.toolCount * (prefs.outputMode === "full" ? 140 : 44);
				const err = item.hasModelError ? 44 : 0;
				return Math.max(46, header + thinking + text + tools + err + 22);
			}
			if (item.kind === "custom-message" && item.customType === "harbor.verifier_summary") return 190;
			if (item.kind === "custom-message" && item.customType === "harbor.exit") return 54;
			return item.kind === "tool" || item.kind === "model-call" ? 36 : 64;
		}
		case "foot":
			return row.turn.finalText ? 130 : 20;
		default:
			return 52;
	}
}

function Chevron({ open, size = 13 }: { open: boolean; size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.4"
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			className={cx("shrink-0 text-muted transition-transform duration-150", open && "rotate-90")}
		>
			<path d="M6 4.25 9.75 8 6 11.75" />
		</svg>
	);
}

function MiniSegmented({
	label,
	value,
	onChange,
}: {
	label: string;
	value: "compact" | "full";
	onChange: (next: "compact" | "full") => void;
}) {
	return (
		<div
			role="group"
			aria-label={`${label} display mode`}
			className="inline-flex h-[24px] shrink-0 items-center rounded-sm border border-line bg-soft p-[1.5px] text-[11px]"
		>
			<span className="px-1.5 font-medium text-subtle select-none">{label}</span>
			{(["compact", "full"] as const).map((mode) => {
				const active = value === mode;
				return (
					<button
						key={mode}
						type="button"
						aria-pressed={active}
						onClick={() => onChange(mode)}
						className={cx(
							"h-full rounded-[3px] px-1.5 font-medium capitalize transition-colors",
							active ? "bg-raised text-ink shadow-xs" : "text-muted hover:text-ink",
						)}
					>
						{mode}
					</button>
				);
			})}
		</div>
	);
}

const FILTER_OPTIONS: readonly { id: StepFilter; label: string }[] = [
	{ id: "all", label: "All" },
	{ id: "errors", label: "Errors" },
	{ id: "thinking", label: "Thinking" },
	{ id: "tools", label: "Tools" },
	{ id: "edits", label: "Edits" },
];

function TranscriptControlBar({
	turn,
	counts,
	filteredCount,
	hasMoreEntries,
	loadingMoreEntries,
	filter,
	onFilterChange,
	search,
	onSearchChange,
	prefs,
	onCotModeChange,
	onOutputModeChange,
	jumpSteps,
	onJumpToSeq,
	currentStep,
	totalExpectedSteps,
	sticky,
	workStripTurnIndex,
}: {
	turn?: Turn;
	counts: TimelineCounts;
	filteredCount: number;
	hasMoreEntries: boolean;
	loadingMoreEntries: boolean;
	filter: StepFilter;
	onFilterChange: (next: StepFilter) => void;
	search: string;
	onSearchChange: (next: string) => void;
	prefs: TranscriptDisplayPrefs;
	onCotModeChange: (next: "compact" | "full") => void;
	onOutputModeChange: (next: "compact" | "full") => void;
	jumpSteps: readonly StepJumpEntry[];
	onJumpToSeq: (seq: number) => void;
	currentStep?: number;
	totalExpectedSteps: number;
	sticky: boolean;
	workStripTurnIndex?: number;
}) {
	const hasActiveFilter = filter !== "all" || search.trim().length > 0;
	const errorTotal = Math.max(turn?.toolErrors ?? 0, counts.errors);
	const metricParts = turn
		? [
				plural(turn.modelCalls, "step"),
				plural(turn.toolCalls, "tool"),
				formatDuration(turn.durationMs),
				formatCost(turn.cost),
			]
		: null;

	const countFor = (id: StepFilter): number => {
		switch (id) {
			case "all":
				return counts.total;
			case "errors":
				return counts.errors;
			case "thinking":
				return counts.thinking;
			case "tools":
				return counts.tools;
			case "edits":
				return counts.edits;
		}
	};

	const padWidth = totalExpectedSteps >= 100 ? 3 : 2;

	return (
		<div
			className={cx(
				"mb-2.5 rounded-md border border-line bg-page/95 px-3 py-2 backdrop-blur-xs",
				sticky && "sticky top-0 z-20 shadow-[0_1px_0_var(--color-line)]",
			)}
			data-work-strip={workStripTurnIndex}
		>
			{/* Row 1: Summary metrics + visible progress + bulk display toggles + Jump to # */}
			<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
				{metricParts && (
					<div className="tnum flex min-w-0 items-center gap-2 text-[12px]">
						<span className="truncate font-medium text-ink">{metricParts.join(" · ")}</span>
						{errorTotal > 0 && <Pill tone="red">{plural(errorTotal, "error")}</Pill>}
					</div>
				)}

				{currentStep !== undefined && totalExpectedSteps > 0 && (
					<span
						className="mono tnum hidden rounded-[3px] bg-soft px-1.5 py-[1px] text-[11px] text-muted md:inline-flex"
						data-step-progress=""
					>
						#{String(currentStep).padStart(padWidth, "0")} / {totalExpectedSteps}
					</span>
				)}

				<div className="ml-auto flex flex-wrap items-center gap-1.5">
					<MiniSegmented label="CoT" value={prefs.cotMode} onChange={onCotModeChange} />
					<MiniSegmented label="Outputs" value={prefs.outputMode} onChange={onOutputModeChange} />

					{jumpSteps.length > 0 && (
						<label className="inline-flex h-[24px] items-center rounded-sm border border-line bg-raised px-1.5 text-[11px] text-muted hover:border-line-strong focus-within:border-accent">
							<span className="sr-only">Jump to step</span>
							<select
								aria-label="Jump to step"
								value=""
								onChange={(event) => {
									const seq = Number(event.target.value);
									if (Number.isFinite(seq) && seq >= 0) onJumpToSeq(seq);
								}}
								className="mono tnum max-w-[108px] cursor-pointer bg-transparent text-[11px] text-ink outline-none"
							>
								<option value="">Jump # ({jumpSteps.length})</option>
								{jumpSteps.map((step) => (
									<option key={`${step.stepNumber}:${step.seq}`} value={step.seq}>
										#{String(step.stepNumber).padStart(padWidth, "0")}
										{step.isError ? " !" : ""}
										{step.toolCount > 0 ? ` · ${step.toolCount}t` : ""}
									</option>
								))}
							</select>
						</label>
					)}
				</div>
			</div>

			{/* Row 2: Interactive Filter Chips + Inline Step Search */}
			<div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-1.5">
				<div className="flex flex-wrap items-center gap-1" role="group" aria-label="Filter transcript steps">
					{FILTER_OPTIONS.map((opt) => {
						const active = filter === opt.id;
						const count = countFor(opt.id);
						const isErrorChip = opt.id === "errors";
						return (
							<button
								key={opt.id}
								type="button"
								aria-pressed={active}
								onClick={() => onFilterChange(opt.id)}
								className={cx(
									"tnum inline-flex h-[22px] items-center gap-1 rounded-sm border px-2 text-[11.5px] font-medium transition-colors",
									active
										? isErrorChip
											? "border-red/40 bg-red-soft text-red"
											: "border-accent/40 bg-accent-soft text-accent"
										: isErrorChip && count > 0
											? "border-red/25 bg-red-soft/35 text-red/90 hover:bg-red-soft/60"
											: "border-line bg-raised text-muted hover:border-line-strong hover:text-ink",
								)}
								data-filter-chip={opt.id}
							>
								<span>{opt.label}</span>{" "}
								<span className={cx("mono text-[10.5px]", active ? "opacity-90" : "opacity-75")}>
									{count}
									{hasMoreEntries && opt.id !== "all" ? "+" : ""}
								</span>
							</button>
						);
					})}
				</div>

				<div className="ml-auto flex min-w-0 items-center gap-1.5 max-sm:w-full">
					{hasActiveFilter && (
						<span className="tnum shrink-0 text-[11px] text-muted">
							{filteredCount}/{counts.total}
						</span>
					)}
					{loadingMoreEntries && hasActiveFilter && (
						<span className="shrink-0 text-[11px] text-accent">loading…</span>
					)}
					<div className="flex h-[24px] w-48 items-center gap-1.5 rounded-sm border border-line bg-raised px-2 text-muted transition-colors hover:border-line-strong focus-within:border-accent focus-within:text-ink max-sm:flex-1 sm:w-56">
						<Icon name="search" size={12} className="shrink-0" />
						<input
							type="search"
							value={search}
							onChange={(event) => onSearchChange(event.target.value)}
							placeholder="Search steps, cmds, CoT…"
							aria-label="Search transcript steps"
							className="min-w-0 flex-1 bg-transparent text-[11.5px] text-ink outline-none placeholder:text-subtle"
						/>
					</div>
					{hasActiveFilter && (
						<button
							type="button"
							onClick={() => {
								onFilterChange("all");
								onSearchChange("");
							}}
							className="h-[24px] shrink-0 rounded-sm border border-line bg-raised px-2 text-[11px] font-medium text-muted hover:bg-hover hover:text-ink"
						>
							Reset
						</button>
					)}
				</div>
			</div>
		</div>
	);
}

function MultiTurnWorkStrip({ turn, expanded, onToggle }: { turn: Turn; expanded: boolean; onToggle: () => void }) {
	const parts = [
		plural(turn.modelCalls, "step"),
		plural(turn.toolCalls, "tool"),
		formatDuration(turn.durationMs),
		formatCost(turn.cost),
	];
	return (
		<button
			type="button"
			aria-expanded={expanded}
			onClick={onToggle}
			className="tnum flex w-full items-center gap-1.5 border-t border-line/70 bg-soft/45 px-3.5 py-1.5 text-left text-[12px] text-muted transition-colors hover:bg-hover hover:text-ink"
			data-work-strip={turn.index}
		>
			<Chevron open={expanded} size={13} />
			<span className="truncate font-medium text-ink/85">{parts.join(" · ")}</span>
			{turn.toolErrors > 0 && <Pill tone="red">{plural(turn.toolErrors, "error")}</Pill>}
			<span className="ml-auto shrink-0 text-[11px] text-subtle">{expanded ? "Collapse" : "Expand"}</span>
		</button>
	);
}

function PromptCard({
	turn,
	active,
	highlighted,
	isSingleTurn,
	promptExpanded,
	onTogglePrompt,
	workStrip,
}: {
	turn: Turn;
	active: boolean;
	highlighted: boolean;
	isSingleTurn: boolean;
	promptExpanded: boolean;
	onTogglePrompt: () => void;
	workStrip?: ReactNode;
}) {
	const start = turnStart(turn);
	const reports = turnReports(turn);
	const userText = turn.userText ?? "";
	const lineCount = useMemo(() => (userText ? userText.split("\n").length : 0), [userText]);
	const isLong = userText.length > LONG_PROMPT_CHARS || lineCount > LONG_PROMPT_LINES;
	const showCompact = isLong && !promptExpanded;
	const headingLabel = !turn.customType && (isSingleTurn || turn.index === 0) ? "Task Prompt" : start.label;

	return (
		<section
			className={cx(
				"mb-2.5 overflow-hidden rounded-md border bg-raised transition-colors duration-500",
				highlighted
					? "border-accent bg-accent-soft/20 ring-1 ring-accent/35"
					: active
						? "border-accent/60 shadow-[inset_2px_0_0_var(--color-accent)]"
						: "border-line",
			)}
			data-turn={turn.index}
			data-active={active || undefined}
			data-highlighted={highlighted || undefined}
		>
			<header className="flex min-h-[32px] flex-wrap items-center gap-2 border-b border-line/70 bg-soft/65 px-3.5 py-1.5 text-[12px] text-muted">
				<KindBullet family="user" glyph={start.glyph} size={15} />
				<span className="font-semibold text-ink" title={turn.customType} data-turn-start={turn.customType ?? "prompt"}>
					{headingLabel}
				</span>
				<span className="mono tnum rounded-[3px] bg-ink/[0.07] px-1.5 py-[1px] text-[11px] font-medium text-ink/80">
					#{turn.index + 1}
				</span>
				{userText && (
					<span className="tnum text-[11px] text-subtle">
						{formatCount(lineCount)} {lineCount === 1 ? "line" : "lines"} · {formatCount(userText.length)} chars
					</span>
				)}
				<span className="tnum ml-auto text-[11.5px]">{formatDateTime(turn.at)}</span>
				{isLong && !reports.length && (
					<button
						type="button"
						aria-expanded={promptExpanded}
						onClick={onTogglePrompt}
						className="inline-flex items-center gap-1 rounded-sm border border-line bg-raised px-2 py-0.5 text-[11px] font-medium text-ink/85 hover:bg-hover hover:text-ink"
					>
						{promptExpanded ? "Collapse" : "Full prompt"}
					</button>
				)}
			</header>

			<div className="px-3.5 py-2.5">
				{reports.length ? (
					<>
						<ReportList reports={reports} className="my-1 max-w-[820px]" />
						{/* The reports' own text, which says what each ticket needs; open for one report, closed for a batch. */}
						<Toggle
							className="mt-1 text-[13.5px]"
							defaultOpen={reports.length === 1}
							label={<span className="text-muted">{reports.length === 1 ? "Report" : "Reports"}</span>}
						>
							<Markdown text={userText} className="max-w-[820px] text-[13.5px]" />
						</Toggle>
					</>
				) : userText ? (
					<div className={cx("relative", showCompact && "max-h-[7.25rem] overflow-hidden")}>
						<Markdown text={userText} className="max-w-[860px] text-[13.5px] leading-[1.48]" />
						{showCompact && (
							<div
								aria-hidden="true"
								className="pointer-events-none absolute inset-x-0 bottom-0 h-11 bg-gradient-to-t from-raised via-raised/85 to-transparent"
							/>
						)}
					</div>
				) : (
					<div className="text-[13px] text-muted italic">(empty prompt)</div>
				)}
			</div>

			{isLong && !reports.length && (
				<div className="flex items-center justify-between border-t border-line/60 bg-soft/30 px-3.5 py-1.5 text-[11.5px]">
					<span className="tnum text-subtle">
						{promptExpanded ? `Showing full prompt (${formatCount(lineCount)} lines)` : `Showing compact preview · ${formatCount(lineCount)} lines`}
					</span>
					<button
						type="button"
						aria-expanded={promptExpanded}
						onClick={onTogglePrompt}
						className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
					>
						{promptExpanded ? "Collapse prompt" : "Show full prompt"}
					</button>
				</div>
			)}

			{workStrip}
		</section>
	);
}

function TurnFoot({ turn }: { turn: Turn }) {
	if (!turn.finalText) return <div className="h-3" />;
	return (
		<div className="pt-1 pb-4">
			<section
				className="overflow-hidden rounded-md border border-line bg-raised"
				data-final-answer={turn.index}
			>
				<header className="flex items-center gap-2 border-b border-line/70 bg-soft/60 px-3.5 py-1.5 text-[12px] font-medium text-muted">
					<KindBullet family="llm" size={14} />
					<span className="text-ink">Final Answer</span>
				</header>
				<div className="px-3.5 py-2.5">
					<Markdown text={turn.finalText} className="max-w-[860px] text-[14px] leading-[1.55]" />
				</div>
			</section>
		</div>
	);
}

function ItemShell({
	active,
	children,
	seq,
	highlighted = false,
	nested = false,
}: {
	active: boolean;
	children: ReactNode;
	seq?: number;
	highlighted?: boolean;
	nested?: boolean;
}) {
	return (
		<div
			className={cx(
				"pb-2 transition-colors duration-500",
				nested && "pl-2",
				active && "rounded-md shadow-[inset_2px_0_0_var(--color-accent)]",
				highlighted && "rounded-md bg-accent-soft/25",
			)}
			data-entry-seq={seq}
			data-highlighted={highlighted || undefined}
		>
			{children}
		</div>
	);
}

function itemHasSeq(item: TimelineItem, seq: number): boolean {
	if (item.seq === seq) return true;
	if (item.kind === "tool" && item.resultEntry?.seq === seq) return true;
	if (item.kind === "step") return item.tools.some((t) => t.resultEntry?.seq === seq);
	return false;
}

export function TurnList({
	sessionId,
	showHidden,
	nested = false,
	focusSeq,
	onFocusHandled,
}: {
	sessionId: string;
	showHidden: boolean;
	/** Inline inside another session's timeline: no j/k shortcuts. */
	nested?: boolean;
	/** An entry to scroll to: its turn is expanded and the entry briefly highlighted. */
	focusSeq?: number;
	onFocusHandled?: () => void;
}) {
	const api = useApi();
	const queryClient = useQueryClient();
	const turns = useInfiniteQuery({
		queryKey: ["turns", sessionId],
		queryFn: ({ pageParam }) => api.turns(sessionId, pageParam, TURN_PAGE_SIZE),
		initialPageParam: undefined as string | undefined,
		getNextPageParam: (last) => last.nextCursor ?? undefined,
	});
	const turnItems = useMemo(() => turns.data?.pages.flatMap((page) => page.items) ?? [], [turns.data]);

	// Passively read cached session trace (already fetched by SessionView) for real TTFT & full Jump-to-# index.
	const traceQuery = useQuery<SessionTrace>({
		queryKey: traceKey(sessionId),
		queryFn: skipToken,
	});
	const trace = traceQuery.data;
	const llmBySeq = useMemo(() => {
		const map = new Map<number, TraceLlmRecord>();
		if (trace) {
			for (const record of trace.records) {
				if (record.kind === "llm") map.set(record.seq, record);
			}
		}
		return map;
	}, [trace]);

	// Default-expanded: turn 0 is open immediately (zero collapsed turn trap on benchmark trajectories!).
	const [expanded, setExpanded] = useViewState<Map<number, number>>(`turns-expanded:${sessionId}`, () => new Map([[0, 1]]));
	const [manuallyCollapsed, setManuallyCollapsed] = useViewState<Set<number>>(`turns-collapsed:${sessionId}`, () => new Set());
	const [expandedPrompts, setExpandedPrompts] = useViewState<Set<number>>(`prompts-expanded:${sessionId}`, () => new Set());

	// Transcript filtering, search, and bulk CoT / Output density toggles.
	const [filter, setFilter] = useViewState<StepFilter>(`transcript-filter:${sessionId}`, "all");
	const [search, setSearch] = useViewState<string>(`transcript-search:${sessionId}`, "");
	const [prefs, setPrefs] = useViewState<TranscriptDisplayPrefs>(`transcript-prefs:${sessionId}`, () => ({
		cotMode: "compact",
		cotGen: 0,
		outputMode: "compact",
		outputGen: 0,
	}));
	const [active, setActive] = useState(-1);

	const isSingleTurn = !nested && turnItems.length === 1 && !turns.hasNextPage;

	// Automatically expand all turns for short/benchmark sessions (<= 3 turns), and turn 0 for multi-turn sessions.
	useEffect(() => {
		if (turnItems.length === 0) return;
		const shouldExpandAll = !turns.hasNextPage && turnItems.length <= 3;
		setExpanded((current) => {
			let changed = false;
			const next = new Map(current);
			for (const turn of turnItems) {
				const mustStayOpen = isSingleTurn;
				const autoOpen = mustStayOpen || ((shouldExpandAll || turn.index === 0) && !manuallyCollapsed.has(turn.index));
				if (autoOpen && !next.has(turn.index)) {
					next.set(turn.index, 1);
					changed = true;
				}
			}
			return changed ? next : current;
		});
	}, [turnItems, turns.hasNextPage, isSingleTurn, manuallyCollapsed, setExpanded]);

	const turnsByIndex = useMemo(() => new Map(turnItems.map((turn) => [turn.index, turn])), [turnItems]);

	// Entry pages chain: each page starts after the previous page's last seq.
	const entryQueries: { turn: Turn; from: number }[] = [];
	for (const [index, pages] of expanded) {
		const turn = turnsByIndex.get(index);
		if (!turn) continue;
		let from = turn.startSeq;
		for (let page = 0; page < pages; page++) {
			entryQueries.push({ turn, from });
			const data = queryClient.getQueryData<{ items: Entry[] }>(entriesKey(sessionId, turn, from));
			if (!data) break;
			const last = data.items[data.items.length - 1];
			if (!last || data.items.length < ENTRY_PAGE_SIZE || last.seq >= turn.endSeq) break;
			from = last.seq + 1;
		}
	}

	const entryResults = useQueries({
		queries: entryQueries.map(({ turn, from }) => ({
			queryKey: entriesKey(sessionId, turn, from),
			queryFn: () => api.entries(sessionId, { from, to: turn.endSeq, limit: ENTRY_PAGE_SIZE }),
			staleTime: Infinity,
		})),
	});
	const entrySignature = entryQueries
		.map(({ turn, from }, i) => `${turn.index}:${from}:${entryResults[i]?.status}:${dataId(entryResults[i]?.data)}`)
		.join(",");

	const timelineCache = useRef(
		new Map<number, { pages: Entry[][]; showHidden: boolean; turnStartMs?: number; items: TimelineItem[] }>(),
	);

	const searchTerms = useMemo(
		() =>
			search
				.trim()
				.toLowerCase()
				.split(/\s+/)
				.filter(Boolean),
		[search],
	);
	const hasActiveFilter = filter !== "all" || searchTerms.length > 0;

	const { rows, byTurn, counts, filteredItemCount, loadedSteps, anyHasMore, anyLoading } = useMemo(() => {
		const byTurn = new Map<number, TurnEntries>();
		entryQueries.forEach(({ turn }, i) => {
			const result = entryResults[i];
			const state = byTurn.get(turn.index) ?? { entries: [], pages: [], loading: false, error: null, hasMore: false };
			if (result?.data) state.pages.push(result.data.items);
			if (result?.isPending) state.loading = true;
			if (result?.isError) state.error = result.error;
			byTurn.set(turn.index, state);
		});
		let anyHasMore = false;
		let anyLoading = false;
		for (const [index, state] of byTurn) {
			const turn = turnsByIndex.get(index)!;
			state.entries = state.pages.flat();
			const lastPage = state.pages[state.pages.length - 1];
			const lastSeq = state.entries[state.entries.length - 1]?.seq ?? -1;
			const complete = !lastPage || lastPage.length < ENTRY_PAGE_SIZE || lastSeq >= turn.endSeq;
			const requested = expanded.get(index) ?? 0;
			if (!state.loading && !state.error && !complete) {
				if (state.pages.length < requested) state.loading = true;
				else state.hasMore = true;
			}
			if (state.hasMore) anyHasMore = true;
			if (state.loading) anyLoading = true;
		}

		const allVisibleItems: TimelineItem[] = [];
		const loadedSteps: StepJumpEntry[] = [];
		let filteredItemCount = 0;
		const out: Row[] = [];

		turnItems.forEach((turn, position) => {
			const isExpanded = isSingleTurn || expanded.has(turn.index);
			if (!isSingleTurn) {
				out.push({ type: "head", key: `h${turn.index}`, turn, position, expanded: isExpanded });
			}
			if (isExpanded) {
				const state = byTurn.get(turn.index);
				if (state) {
					const turnStartMs = parseTurnStartMs(turn);
					const cached = timelineCache.current.get(turn.index);
					let items: TimelineItem[];
					if (
						cached &&
						cached.showHidden === showHidden &&
						cached.turnStartMs === turnStartMs &&
						cached.pages.length === state.pages.length &&
						cached.pages.every((page, i) => page === state.pages[i])
					) {
						items = cached.items;
					} else {
						items = buildTimeline(state.entries, turn.startSeq, { turnStartMs }).filter((item) => showHidden || !item.hidden);
						timelineCache.current.set(turn.index, { pages: state.pages, showHidden, turnStartMs, items });
					}

					for (const item of items) {
						allVisibleItems.push(item);
						if (item.kind === "step") {
							loadedSteps.push({
								stepNumber: item.stepNumber,
								seq: item.seq,
								isError: item.hasError,
								toolCount: item.toolCount,
							});
						}
					}

					const filtered = hasActiveFilter
						? items.filter((item) => itemMatchesCategory(item, filter) && itemMatchesQuery(item, searchTerms))
						: items;

					for (const item of filtered) {
						filteredItemCount++;
						out.push({ type: "item", key: `i${turn.index}:${item.key}`, turn, item });
					}

					if (state.error) out.push({ type: "status", key: `s${turn.index}`, turn, status: "error", error: state.error });
					else if (state.loading) out.push({ type: "status", key: `s${turn.index}`, turn, status: "loading" });
					else if (state.hasMore) out.push({ type: "status", key: `s${turn.index}`, turn, status: "more" });
					else if (items.length === 0) out.push({ type: "status", key: `s${turn.index}`, turn, status: "empty" });
					else if (hasActiveFilter && filtered.length === 0) {
						out.push({ type: "status", key: `s${turn.index}:filtered`, turn, status: "filtered-empty" });
					}
				} else {
					out.push({ type: "status", key: `s${turn.index}`, turn, status: "loading" });
				}
			}
			out.push({ type: "foot", key: `f${turn.index}`, turn });
		});
		if (turns.hasNextPage) out.push({ type: "turns-loader", key: "turns-loader" });

		return {
			rows: out,
			byTurn,
			counts: countTimelineCategories(allVisibleItems),
			filteredItemCount,
			loadedSteps,
			anyHasMore,
			anyLoading,
		};
		// `entrySignature` stands in for `entryQueries` and `entryResults`, which are new arrays every render.
	}, [turnItems, turnsByIndex, expanded, entrySignature, showHidden, turns.hasNextPage, isSingleTurn, hasActiveFilter, filter, searchTerms]);

	// Build complete step jump directory from cached trace (covers all pages immediately) or loaded steps.
	const jumpSteps = useMemo<StepJumpEntry[]>(() => {
		if (isSingleTurn && trace) {
			const turn0 = turnItems[0];
			const traceSteps: StepJumpEntry[] = [];
			let n = 0;
			for (const record of trace.records) {
				if (record.kind !== "llm") continue;
				if (record.turn !== undefined && record.turn !== turn0.index) continue;
				if (record.seq < turn0.startSeq || record.seq > turn0.endSeq) continue;
				n++;
				traceSteps.push({
					stepNumber: n,
					seq: record.seq,
					isError: recordIsError(record),
					toolCount: record.toolCalls ?? 0,
				});
			}
			if (traceSteps.length > 0) return traceSteps;
		}
		return loadedSteps;
	}, [isSingleTurn, trace, turnItems, loadedSteps]);

	const totalExpectedSteps = useMemo(() => {
		if (isSingleTurn) return Math.max(turnItems[0]?.modelCalls ?? 0, jumpSteps.length, counts.steps);
		return Math.max(
			turnItems.reduce((sum, t) => sum + t.modelCalls, 0),
			counts.steps,
		);
	}, [isSingleTurn, turnItems, jumpSteps.length, counts.steps]);

	// When filtering or searching, automatically pull remaining entry pages so matches across all 100+ steps appear.
	useEffect(() => {
		if (!hasActiveFilter) return;
		const wanted: number[] = [];
		for (const [index, state] of byTurn) {
			if (state.hasMore && !state.loading && !state.error) wanted.push(index);
		}
		if (wanted.length === 0) return;
		setExpanded((current) => {
			const next = new Map(current);
			for (const index of wanted) if (next.has(index)) next.set(index, (next.get(index) ?? 1) + 1);
			return next;
		});
	}, [hasActiveFilter, byTurn, setExpanded]);

	const scrollRoot = useScrollRoot();
	const listRef = useRef<HTMLDivElement>(null);
	const singlePromptRef = useRef<HTMLDivElement>(null);
	const scrollMargin = useScrollMargin(listRef, scrollRoot);
	const virtualizer = useVirtualizer({
		count: rows.length,
		getScrollElement: () => scrollRoot,
		estimateSize: (index) => estimateRow(rows[index], prefs),
		overscan: 8,
		scrollMargin,
		getItemKey: (index) => rows[index]?.key ?? index,
	});
	const virtualItems = virtualizer.getVirtualItems();

	// Derive currently viewed step number from the virtualizer's visible window (zero extra scroll handlers!).
	const currentVisibleStep = useMemo(() => {
		for (const v of virtualItems) {
			const row = rows[v.index];
			if (row?.type === "item" && row.item.kind === "step") return row.item.stepNumber;
		}
		return undefined;
	}, [virtualItems, rows]);

	const toggleTurn = useCallback(
		(turn: Turn) => {
			setExpanded((current) => {
				const next = new Map(current);
				if (next.has(turn.index)) {
					next.delete(turn.index);
					setManuallyCollapsed((prev) => new Set(prev).add(turn.index));
				} else {
					next.set(turn.index, 1);
					setManuallyCollapsed((prev) => {
						if (!prev.has(turn.index)) return prev;
						const copy = new Set(prev);
						copy.delete(turn.index);
						return copy;
					});
				}
				return next;
			});
		},
		[setExpanded, setManuallyCollapsed],
	);

	const togglePrompt = useCallback(
		(turnIndex: number) => {
			setExpandedPrompts((current) => {
				const next = new Set(current);
				if (next.has(turnIndex)) next.delete(turnIndex);
				else next.add(turnIndex);
				return next;
			});
		},
		[setExpandedPrompts],
	);

	const setCotMode = useCallback(
		(next: "compact" | "full") => {
			setPrefs((current) => ({ ...current, cotMode: next, cotGen: current.cotGen + 1 }));
		},
		[setPrefs],
	);

	const setOutputMode = useCallback(
		(next: "compact" | "full") => {
			setPrefs((current) => ({ ...current, outputMode: next, outputGen: current.outputGen + 1 }));
		},
		[setPrefs],
	);

	// Load more turns or entry pages when their placeholder rows come into view.
	const visibleKeys = virtualItems.map((item) => item.key).join(",");
	const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = turns;
	useEffect(() => {
		const wanted: number[] = [];
		for (const virtual of virtualizer.getVirtualItems()) {
			const row = rows[virtual.index];
			if (!row) continue;
			if (row.type === "turns-loader" && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
			if (row.type === "status" && row.status === "more") wanted.push(row.turn.index);
		}
		if (wanted.length) {
			setExpanded((current) => {
				const next = new Map(current);
				for (const index of wanted) if (next.has(index)) next.set(index, (next.get(index) ?? 1) + 1);
				return next;
			});
		}
	}, [visibleKeys, rows, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage, setExpanded]);

	// Deep link & Jump-to-step: load turns until one holds `focus`, expand it, page its entries, then scroll.
	const [focus, setFocus] = useState(focusSeq);
	const [highlight, setHighlight] = useState<number | undefined>();
	useEffect(() => setFocus(focusSeq), [focusSeq]);
	useEffect(() => {
		if (highlight === undefined) return;
		const timer = setTimeout(() => setHighlight(undefined), HIGHLIGHT_MS);
		return () => clearTimeout(timer);
	}, [highlight]);

	const jumpToSeq = useCallback(
		(seq: number) => {
			// Ensure active filter/search cannot hide the explicitly chosen jump target.
			if (hasActiveFilter) {
				setFilter("all");
				setSearch("");
			}
			setFocus(seq);
		},
		[hasActiveFilter, setFilter, setSearch],
	);

	useEffect(() => {
		if (focus === undefined || turns.isPending) return;
		const finish = (rowIndex: number | undefined, seq?: number) => {
			if (rowIndex !== undefined && rowIndex >= 0) {
				virtualizer.scrollToIndex(rowIndex, { align: "center" });
				setHighlight(seq);
			}
			setFocus(undefined);
			onFocusHandled?.();
		};
		const target = turnItems.find((turn) => turn.startSeq <= focus && focus <= turn.endSeq);
		if (!target) {
			const last = turnItems[turnItems.length - 1];
			if (hasNextPage && (!last || last.endSeq < focus)) {
				if (!isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
				if (!isFetchNextPageError) return;
			}
			finish(undefined);
			return;
		}
		if (focus === target.startSeq) {
			if (isSingleTurn) {
				singlePromptRef.current?.scrollIntoView?.({ block: "start" });
				setHighlight(target.startSeq);
				setFocus(undefined);
				onFocusHandled?.();
				return;
			}
			const headIndex = rows.findIndex((row) => row.type === "head" && row.turn.index === target.index);
			finish(headIndex, target.startSeq);
			return;
		}
		if (!expanded.has(target.index)) {
			setExpanded((current) => new Map(current).set(target.index, 1));
			return;
		}
		const itemIndex = rows.findIndex((row) => row.type === "item" && row.turn.index === target.index && itemHasSeq(row.item, focus));
		if (itemIndex >= 0) {
			finish(itemIndex, focus);
			return;
		}
		const state = byTurn.get(target.index);
		if (!state || state.loading) return;
		if (state.hasMore) {
			setExpanded((current) => new Map(current).set(target.index, (current.get(target.index) ?? 1) + 1));
			return;
		}
		// If filters hid the target item after all entries loaded, clear filters and retry on next render.
		if (hasActiveFilter) {
			setFilter("all");
			setSearch("");
			return;
		}
		const headIndex = rows.findIndex((row) => row.type === "head" && row.turn.index === target.index);
		finish(headIndex >= 0 ? headIndex : 0, target.startSeq);
	});

	// `j` / `k` steps cleanly through steps in single-turn benchmark transcripts, and through turns in multi-turn sessions.
	const navRows = useMemo(
		() =>
			rows.flatMap((row, index) => {
				if (isSingleTurn) return row.type === "item" && row.item.kind === "step" ? [index] : [];
				return row.type === "head" ? [index] : [];
			}),
		[rows, isSingleTurn],
	);
	const activeRow = rows[navRows[active] ?? -1];
	const activeTurnIndex = !isSingleTurn && activeRow?.type === "head" ? activeRow.turn.index : -1;
	const activeStepSeq = isSingleTurn && activeRow?.type === "item" ? activeRow.item.seq : -1;

	const move = (delta: number) => {
		if (navRows.length === 0) return;
		const next = Math.max(0, Math.min(navRows.length - 1, active + delta));
		setActive(next);
		virtualizer.scrollToIndex(navRows[next], { align: isSingleTurn ? "center" : "start" });
		if (next === navRows.length - 1 && hasNextPage && !isFetchingNextPage) void fetchNextPage();
	};
	useShortcuts(nested ? {} : { j: () => move(1), k: () => move(-1) });

	if (turns.isPending) {
		return (
			<div className="space-y-3" aria-busy="true" aria-label="Loading prompts">
				{[0, 1].map((i) => (
					<div key={i} className="rounded-md border border-line bg-raised p-4">
						<Skeleton className="mb-3 h-3 w-28" />
						<SkeletonLines lines={3} />
					</div>
				))}
			</div>
		);
	}
	if (turns.isError && turnItems.length === 0) return <ErrorState error={turns.error} onRetry={() => void turns.refetch()} />;
	if (turnItems.length === 0) return <EmptyState title="No prompts in this session" />;

	const singleTurn = isSingleTurn ? turnItems[0] : undefined;

	return (
		<div>
			{singleTurn && (
				<div ref={singlePromptRef}>
					<PromptCard
						turn={singleTurn}
						active={false}
						highlighted={highlight !== undefined && highlight === singleTurn.startSeq}
						isSingleTurn
						promptExpanded={expandedPrompts.has(singleTurn.index)}
						onTogglePrompt={() => togglePrompt(singleTurn.index)}
					/>
				</div>
			)}

			{(!nested || totalExpectedSteps > 3) && (
				<TranscriptControlBar
					turn={singleTurn}
					counts={counts}
					filteredCount={filteredItemCount}
					hasMoreEntries={anyHasMore}
					loadingMoreEntries={anyLoading}
					filter={filter}
					onFilterChange={setFilter}
					search={search}
					onSearchChange={setSearch}
					prefs={prefs}
					onCotModeChange={setCotMode}
					onOutputModeChange={setOutputMode}
					jumpSteps={jumpSteps}
					onJumpToSeq={jumpToSeq}
					currentStep={currentVisibleStep}
					totalExpectedSteps={totalExpectedSteps}
					sticky={!nested}
					workStripTurnIndex={singleTurn?.index}
				/>
			)}

			<div ref={listRef} className="relative" style={{ height: virtualizer.getTotalSize() }} data-turn-list="">
				{virtualItems.map((virtual) => {
					const row = rows[virtual.index];
					if (!row) return null;
					const isActive =
						row.type !== "turns-loader" &&
						(isSingleTurn
							? row.type === "item" && row.item.seq === activeStepSeq
							: row.turn.index === activeTurnIndex);
					const itemHighlighted =
						row.type === "item" &&
						highlight !== undefined &&
						highlight !== row.turn.startSeq &&
						itemHasSeq(row.item, highlight);
					return (
						<div
							key={virtual.key}
							ref={virtualizer.measureElement}
							data-index={virtual.index}
							className="absolute top-0 left-0 w-full"
							style={{ transform: `translateY(${virtual.start - scrollMargin}px)` }}
						>
							{row.type === "head" ? (
								<PromptCard
									turn={row.turn}
									active={isActive}
									highlighted={highlight !== undefined && highlight === row.turn.startSeq}
									isSingleTurn={false}
									promptExpanded={expandedPrompts.has(row.turn.index)}
									onTogglePrompt={() => togglePrompt(row.turn.index)}
									workStrip={
										<MultiTurnWorkStrip
											turn={row.turn}
											expanded={row.expanded}
											onToggle={() => toggleTurn(row.turn)}
										/>
									}
								/>
							) : row.type === "item" ? (
								<ItemShell
									active={isActive}
									seq={row.item.seq}
									highlighted={itemHighlighted}
									nested={!isSingleTurn}
								>
									<TimelineItemView
										item={row.item}
										highlighted={itemHighlighted}
										highlightSeq={itemHighlighted ? highlight : undefined}
										prefs={prefs}
										traceLlm={row.item.kind === "step" ? llmBySeq.get(row.item.seq) : undefined}
										totalSteps={row.turn.modelCalls || totalExpectedSteps}
									/>
								</ItemShell>
							) : row.type === "status" ? (
								<ItemShell active={isActive} nested={!isSingleTurn}>
									{row.status === "error" ? (
										<ErrorState
											error={row.error}
											onRetry={() => void queryClient.refetchQueries({ queryKey: ["entries", sessionId], type: "all" })}
										/>
									) : row.status === "empty" ? (
										<div className="rounded-md border border-line bg-soft/40 px-3.5 py-2.5 text-[13px] text-muted italic">
											No entries in this turn
										</div>
									) : row.status === "filtered-empty" ? (
										<div className="flex items-center justify-between rounded-md border border-line bg-soft/40 px-3.5 py-2.5 text-[13px] text-muted">
											<span>No steps match the current filter or search query.</span>
											<button
												type="button"
												onClick={() => {
													setFilter("all");
													setSearch("");
												}}
												className="rounded-sm border border-line bg-raised px-2 py-0.5 text-[12px] font-medium text-ink hover:bg-hover"
											>
												Clear filters
											</button>
										</div>
									) : (
										<div className="rounded-md border border-line bg-raised px-3.5 py-2.5" aria-busy="true" aria-label="Loading entries">
											<SkeletonLines lines={2} />
										</div>
									)}
								</ItemShell>
							) : row.type === "foot" ? (
								<TurnFoot turn={row.turn} />
							) : (
								<div className="py-2" aria-busy="true" aria-label="Loading more prompts">
									<SkeletonLines lines={2} />
								</div>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}
