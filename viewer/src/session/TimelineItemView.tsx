import { useEffect, useMemo, type ReactNode } from "react";
import { CodeBlock } from "../components/code";
import { Icon, type IconName } from "../components/icons";
import { Markdown } from "../components/Markdown";
import { ReportList } from "../components/Ticket";
import { Callout, cx, Pill, Toggle } from "../components/ui";
import { useApi } from "../lib/api";
import { openStaticRawEntry, STATIC_SITE } from "../lib/staticApi";
import { costStep, formatCount, formatDuration, formatTime } from "../lib/format";
import { bareModelOf } from "../lib/model";
import { classifyImageContent } from "../lib/safe-image";
import { messageReports, REPORT_TYPE, reportsLabel } from "../lib/tickets";
import type { Entry, ToolCall, ToolResultMessage, TraceLlmRecord } from "../lib/types";
import { useViewState } from "../lib/viewState";
import { formatElapsed, formatFineCost, formatPhase, formatSpan } from "../trace/format";
import { firstStringArg, llmPhases, recordBadge, recordDuration, showsToolName, summaryIsPath } from "../trace/kinds";
import { CostDot, DiffStat, diffStatOf, KindBadge, PathChip } from "../trace/parts";
import { useSessionSlots, useSessionView } from "./context";
import {
	computeToolDuration,
	contentImages,
	contentText,
	type StepBlock,
	type StepToolBlock,
	type TimelineItem,
	type TimelineStepItem,
} from "./timeline";
import { BashOutput, parseBashOutput } from "./tools/bash";
import { findToolRenderer } from "./tools/registry";
import { ToolErrorCallout } from "./tools/shared";

export interface TranscriptDisplayPrefs {
	cotMode: "compact" | "full";
	cotGen: number;
	outputMode: "compact" | "full";
	outputGen: number;
}

const DEFAULT_PREFS: TranscriptDisplayPrefs = {
	cotMode: "compact",
	cotGen: 0,
	outputMode: "compact",
	outputGen: 0,
};

const BATCHED_PLACEHOLDER = "(executed in batched terminal turn; see final command output)";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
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

interface StoredToggle {
	open: boolean;
	gen: number;
}

/**
 * Computes a concise 2-line preview of tool output for compact transcript mode.
 * Returns `null` when the output is empty, boilerplate batched text, or best left collapsed (e.g. read/edit/write).
 */
function toolOutputPreview(
	rendererId: string,
	result: ToolResultMessage | undefined,
): { lines: string[]; moreLines: number } | null {
	if (!result || result.isError) return null;
	if (rendererId === "read" || rendererId === "edit" || rendererId === "write" || rendererId === "agent" || rendererId === "ticket") {
		return null;
	}
	const raw = contentText(result.content).trim();
	if (!raw || raw === BATCHED_PLACEHOLDER) return null;
	const text = rendererId === "bash" ? parseBashOutput(raw, result.isError).output.trim() : raw;
	if (!text) return null;
	const allLines = text.split("\n").map((l) => l.replace(/\r$/, ""));
	const nonEmpty = allLines.filter((l) => l.trim().length > 0);
	if (nonEmpty.length === 0) return null;
	const shown = nonEmpty.slice(0, 2).map((l) => (l.length > 180 ? `${l.slice(0, 180)}…` : l));
	return { lines: shown, moreLines: Math.max(0, allLines.length - shown.length) };
}

/**
 * A tool call as one dense row that expands to its full renderer. `defaultOpen` defaults to `true`
 * for standalone use; inside Transcript step cards, `compact` mode shows a crisp 1-line action bar
 * with an optional 2-line output peek and expands failed calls, highlighted links, or when `outputMode === "full"`.
 */
export function ToolView({
	call,
	result,
	resultEntry,
	callEntry,
	defaultOpen = true,
	reveal = false,
	compact = false,
	outputMode,
	outputGen = 0,
}: {
	call: ToolCall;
	result?: ToolResultMessage;
	resultEntry?: Entry;
	callEntry?: Entry;
	defaultOpen?: boolean;
	reveal?: boolean;
	compact?: boolean;
	outputMode?: "compact" | "full";
	outputGen?: number;
}) {
	const renderer = findToolRenderer(call.name);
	const { sessionId } = useSessionView();
	const error = result?.isError === true;
	const modeOpen = outputMode !== undefined ? outputMode === "full" || error : defaultOpen;

	const [stored, setStored] = useViewState<StoredToggle | boolean | undefined>(`tool-open:${sessionId}:${call.id}`, undefined);
	const open =
		stored === undefined
			? modeOpen
			: typeof stored === "boolean"
				? stored
				: outputMode !== undefined && stored.gen !== outputGen
					? modeOpen
					: stored.open;

	const setOpen = (next: boolean) => {
		setStored(outputMode !== undefined ? { open: next, gen: outputGen } : next);
	};

	useEffect(() => {
		if (reveal) setStored(outputMode !== undefined ? { open: true, gen: outputGen } : true);
	}, [reveal, outputMode, outputGen, setStored]);

	const Component = renderer.Component;
	const duration = computeToolDuration(result, resultEntry, callEntry);
	const record = { kind: "tool" as const, seq: 0, callId: call.id, name: call.name, isError: error };
	const badge = recordBadge(record);
	const summary = renderer.summary?.(call) ?? firstStringArg(call.arguments);
	const isPath = summary !== undefined && summaryIsPath(record);
	const diffStat = compact ? diffStatOf(call) : undefined;
	const rawResultText = result ? contentText(result.content).trim() : "";
	const isBatched = compact && rawResultText === BATCHED_PLACEHOLDER;
	const bashExitCode = compact && error && renderer.id === "bash" && result ? parseBashOutput(rawResultText, true).exitCode : null;
	const preview = compact && !open && outputMode === "compact" ? toolOutputPreview(renderer.id, result) : null;

	return (
		<div data-tool={renderer.id} data-tool-name={call.name} className={cx(compact && error && "bg-red-soft/20")}>
			<button
				type="button"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
				className={cx(
					"flex w-full min-w-0 items-center gap-2 text-left transition-colors duration-100 hover:bg-hover/70",
					compact ? "min-h-[28px] px-2.5 py-1 text-[12.5px]" : "-mx-1.5 h-7 w-[calc(100%+0.75rem)] rounded-sm px-1.5 text-[13px]",
				)}
			>
				<KindBadge variant="dot" record={record} label={badge} error={error} className={compact ? "w-[58px]" : undefined} />
				{showsToolName(record) && <span className="shrink-0 text-[12px] font-medium text-ink">{call.name}</span>}
				{summary &&
					(isPath ? (
						<PathChip path={summary} className="min-w-0 flex-1 text-[12px]" />
					) : (
						<span className="mono min-w-0 flex-1 truncate text-[12px] text-ink/85" title={summary}>
							{summary}
						</span>
					))}
				<span className="ml-auto flex shrink-0 items-center gap-1.5">
					{diffStat && <DiffStat value={diffStat} />}
					{isBatched && (
						<span className="mono rounded-[3px] bg-soft px-1 text-[10px] text-subtle" title="Executed inside batched terminal turn">
							batched
						</span>
					)}
					{compact && result && !error && !isBatched && (
						<span className="mono rounded-[3px] bg-green-soft/75 px-1.5 py-[1px] text-[10.5px] leading-none font-medium text-green">ok</span>
					)}
					{error && <Pill tone="red">{compact ? (bashExitCode !== null ? `exit ${bashExitCode}` : "err") : "error"}</Pill>}
					{!result && <Pill>no result</Pill>}
					{duration !== undefined && <span className="mono tnum text-[11px] text-muted">{formatSpan(duration)}</span>}
					<Chevron open={open} size={compact ? 12 : 14} />
				</span>
			</button>
			{preview && (
				<div
					role="button"
					tabIndex={0}
					onClick={() => setOpen(true)}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							setOpen(true);
						}
					}}
					className="group flex cursor-pointer items-end gap-2 border-t border-line/45 bg-soft/45 px-2.5 py-1 transition-colors hover:bg-soft/80"
				>
					<pre className="mono min-w-0 flex-1 overflow-hidden text-[11px] leading-[1.4] whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
						{preview.lines.join("\n")}
					</pre>
					{preview.moreLines > 0 && (
						<span className="mono tnum shrink-0 rounded-[3px] bg-raised/90 px-1.5 py-0.5 text-[10px] text-subtle group-hover:text-ink">
							+{preview.moreLines} {preview.moreLines === 1 ? "line" : "lines"}
						</span>
					)}
				</div>
			)}
			{open && (
				<div
					className={cx(
						compact ? "border-t border-line/60 bg-page/80 px-3 py-2.5" : "mt-1.5 mb-2.5 ml-2 border-l-2 border-line pl-3.5",
					)}
				>
					<Component call={call} result={result} resultEntry={resultEntry} />
					{result?.isError && !renderer.handlesErrors && (
						<div className="mt-2">
							<ToolErrorCallout result={result} />
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function Note({ icon, children }: { icon: IconName; children: ReactNode }) {
	return (
		<div className="flex items-center gap-2 text-[12.5px] text-muted">
			<Icon name={icon} size={13} className="shrink-0" />
			<span className="min-w-0">{children}</span>
		</div>
	);
}

function ThinkingBlock({
	blockKey,
	text,
	redacted,
	prefs,
}: {
	blockKey: string;
	text: string;
	redacted: boolean;
	prefs: TranscriptDisplayPrefs;
}) {
	const { sessionId } = useSessionView();
	const defaultOpen = prefs.cotMode === "full";
	const [stored, setStored] = useViewState<StoredToggle | undefined>(`cot-open:${sessionId}:${blockKey}`, undefined);
	const expanded = stored !== undefined && stored.gen === prefs.cotGen ? stored.open : defaultOpen;
	const toggle = () => setStored({ open: !expanded, gen: prefs.cotGen });

	const trimmed = text.trim();
	const wordCount = useMemo(() => (trimmed ? trimmed.split(/\s+/).length : 0), [trimmed]);
	const isShort = !trimmed || (trimmed.length <= 160 && !trimmed.includes("\n"));

	return (
		<div
			className="rounded-r-sm border-l-2 border-yellow-glyph/60 bg-yellow-soft/30 px-2.5 py-1.5 dark:bg-yellow-soft/15"
			data-thinking-block=""
		>
			<button
				type="button"
				aria-expanded={expanded}
				onClick={toggle}
				className="flex w-full items-center gap-1.5 text-left text-[11.5px] transition-colors hover:text-ink"
			>
				<Icon name="sparkle" size={11} className="shrink-0 text-yellow" />
				<span className="font-medium text-yellow">{redacted ? "Thinking (redacted)" : "Thinking"}</span>
				{wordCount > 0 && (
					<span className="tnum text-[11px] text-muted">
						· {formatCount(wordCount)} {wordCount === 1 ? "word" : "words"}
					</span>
				)}
				{!isShort && (
					<span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted">
						<span>{expanded ? "Compact" : "Expand"}</span>
						<Chevron open={expanded} size={11} />
					</span>
				)}
			</button>
			{!trimmed ? (
				<div className="mt-0.5 text-[12px] text-muted italic">No visible reasoning text</div>
			) : expanded || isShort ? (
				<Markdown text={trimmed} className="mt-1 max-w-[840px] text-[12.5px] leading-[1.5] text-ink/85" />
			) : (
				<div
					role="button"
					tabIndex={0}
					onClick={toggle}
					onKeyDown={(event) => {
						if (event.key === "Enter" || event.key === " ") {
							event.preventDefault();
							toggle();
						}
					}}
					className="mt-0.5 line-clamp-2 cursor-pointer text-[12px] leading-[1.45] whitespace-pre-wrap text-muted transition-colors hover:text-ink/85 [overflow-wrap:anywhere]"
				>
					{trimmed}
				</div>
			)}
		</div>
	);
}

type RenderSegment =
	| { kind: "thinking"; key: string; text: string; redacted: boolean }
	| { kind: "text"; key: string; text: string }
	| { kind: "tools"; key: string; tools: StepToolBlock[] };

function groupStepBlocks(blocks: readonly StepBlock[]): RenderSegment[] {
	const out: RenderSegment[] = [];
	for (const block of blocks) {
		if (block.kind === "tool") {
			const prev = out[out.length - 1];
			if (prev && prev.kind === "tools") {
				prev.tools.push(block);
			} else {
				out.push({ kind: "tools", key: `tools:${block.key}`, tools: [block] });
			}
		} else {
			out.push(block);
		}
	}
	return out;
}

function StepCard({
	item,
	highlighted,
	highlightSeq,
	prefs,
	traceLlm,
	totalSteps,
}: {
	item: TimelineStepItem;
	highlighted: boolean;
	highlightSeq?: number;
	prefs: TranscriptDisplayPrefs;
	traceLlm?: TraceLlmRecord;
	totalSteps?: number;
}) {
	const { sessionId } = useSessionView();
	const { ModelCallExtra } = useSessionSlots();
	const { message } = item;
	const model = bareModelOf(message.model);
	const usage = message.usage;
	const promptTokens = usage ? usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : 0;
	const cachePct = usage && promptTokens > 0 ? Math.round(((usage.cacheRead ?? 0) / promptTokens) * 100) : undefined;
	const callCost = usage?.cost?.total;
	const callCostStep = callCost ? costStep(callCost, "record") : 0;
	const phases = traceLlm ? llmPhases(traceLlm) : undefined;
	const durationMs = item.durationMs ?? (traceLlm ? recordDuration(traceLlm) : undefined);
	const elapsedLabel = item.elapsedMs !== undefined ? formatElapsed(item.elapsedMs) : "";
	const padWidth = totalSteps !== undefined && totalSteps >= 100 ? 3 : 2;
	const stepLabel = `#${String(item.stepNumber).padStart(padWidth, "0")}`;
	const segments = useMemo(() => groupStepBlocks(item.blocks), [item.blocks]);

	const tokenTitle = usage
		? [
				`${formatCount(usage.input)} uncached input`,
				usage.cacheRead ? `${formatCount(usage.cacheRead)} cache read` : null,
				usage.cacheWrite ? `${formatCount(usage.cacheWrite)} cache write` : null,
				`${formatCount(usage.output)} output`,
			]
				.filter(Boolean)
				.join(" · ")
		: undefined;

	const ttftTitle = phases
		? `TTFT ${formatPhase(phases.ttft)} · Streaming ${formatPhase(phases.streaming)}${phases.kind ? ` · first: ${phases.kind}` : ""}`
		: undefined;

	return (
		<article
			className={cx(
				"overflow-hidden rounded-md border bg-raised transition-colors duration-200",
				highlighted
					? "border-accent ring-1 ring-accent/40"
					: item.hasModelError
						? "border-red/40"
						: item.hasToolError
							? "border-red/30"
							: "border-line hover:border-line-strong/80",
			)}
			data-step={item.stepNumber}
		>
			<header
				className={cx(
					"flex min-h-[30px] flex-wrap items-center gap-x-2 gap-y-1 border-b px-2.5 py-1 text-[11.5px]",
					item.hasModelError ? "border-red/25 bg-red-soft/55" : "border-line/70 bg-soft/75",
				)}
				data-model-call=""
			>
				<span
					className={cx(
						"mono tnum inline-flex h-[19px] shrink-0 items-center rounded-[3px] px-1.5 text-[11px] font-semibold",
						item.hasModelError ? "bg-red-soft text-red" : "bg-ink/[0.08] text-ink",
					)}
				>
					{stepLabel}
				</span>

				{elapsedLabel ? (
					<span
						className="mono tnum shrink-0 text-[11px] text-muted"
						title={formatTime(message.timestamp ?? item.entry.timestamp) || undefined}
					>
						{elapsedLabel}
					</span>
				) : (
					<span className="mono tnum shrink-0 text-[11px] text-muted">{formatTime(message.timestamp ?? item.entry.timestamp)}</span>
				)}

				{durationMs !== undefined && (
					<span className="mono tnum shrink-0 text-[11px] font-medium text-ink/80" title="Step wall duration">
						{formatSpan(durationMs)}
					</span>
				)}

				{model && (
					<span className="hidden max-w-[180px] min-w-0 truncate text-[11px] text-subtle sm:inline" title={message.model ?? model}>
						{model}
					</span>
				)}

				{message.thinkingLevel && message.thinkingLevel !== "off" && (
					<span className="hidden rounded-[3px] bg-page/70 px-1.5 py-[1px] text-[10.5px] text-muted md:inline">
						{message.thinkingLevel}
					</span>
				)}

				{item.hasModelError && (
					<Pill tone="red">{message.stopReason === "aborted" ? "Aborted" : "Error"}</Pill>
				)}
				{!item.hasModelError && item.toolErrorCount > 0 && (
					<Pill tone="red">
						{item.toolErrorCount} {item.toolErrorCount === 1 ? "tool err" : "tool errs"}
					</Pill>
				)}

				<div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
					{phases !== undefined && (
						<span
							title={ttftTitle}
							className="mono tnum rounded-[3px] border border-line/80 bg-page/80 px-1.5 py-[1px] text-[10.5px] leading-tight text-muted"
						>
							TTFT {formatSpan(phases.ttft)}
						</span>
					)}
					{usage && promptTokens > 0 && (
						<span
							title={tokenTitle}
							className="mono tnum rounded-[3px] bg-page/70 px-1.5 py-[1px] text-[10.5px] leading-tight text-muted"
						>
							<span className="text-ink/80">{formatCount(promptTokens)}</span> in
							{cachePct !== undefined && cachePct > 0 && (
								<>
									{" · "}
									<span className={cachePct >= 80 ? "text-green" : "text-muted"}>{cachePct}% cache</span>
								</>
							)}
						</span>
					)}
					{usage && usage.output > 0 && (
						<span title={tokenTitle} className="mono tnum text-[11px] text-muted">
							<span className="text-ink/80">{formatCount(usage.output)}</span> out
						</span>
					)}
					{callCost ? (
						<span className="inline-flex items-center gap-1">
							<span className={cx("mono tnum text-[11px]", callCostStep === 0 ? "text-subtle" : "font-medium text-ink/85")}>
								{formatFineCost(callCost)}
							</span>
							{callCostStep > 0 && <CostDot cost={callCost} scale="record" />}
						</span>
					) : null}
					{ModelCallExtra && (
						<span className="inline-flex items-center border-l border-line pl-1.5 empty:hidden">
							<ModelCallExtra sessionId={sessionId} entry={item.entry} />
						</span>
					)}
				</div>
			</header>

			{(segments.length > 0 || item.hasModelError) && (
				<div className="space-y-2 px-3 py-2">
					{segments.map((seg) => {
						if (seg.kind === "thinking") {
							return <ThinkingBlock key={seg.key} blockKey={seg.key} text={seg.text} redacted={seg.redacted} prefs={prefs} />;
						}
						if (seg.kind === "text") {
							return (
								<div key={seg.key}>
									<Markdown text={seg.text} className="max-w-[860px] text-[13.5px] leading-[1.5]" />
									<TruncatedNote entry={item.entry} />
								</div>
							);
						}
						return (
							<div
								key={seg.key}
								className="divide-y divide-line/60 overflow-hidden rounded-sm border border-line/80 bg-page/55"
							>
								{seg.tools.map((tool) => {
									const revealTool =
										highlightSeq !== undefined &&
										tool.resultEntry?.seq !== undefined &&
										tool.resultEntry.seq === highlightSeq;
									return (
										<ToolView
											key={tool.key}
											call={tool.call}
											result={tool.result}
											resultEntry={tool.resultEntry}
											callEntry={item.entry}
											defaultOpen={tool.isError}
											reveal={revealTool}
											compact
											outputMode={prefs.outputMode}
											outputGen={prefs.outputGen}
										/>
									);
								})}
							</div>
						);
					})}

					{item.hasModelError && (
						<div
							role="alert"
							className="flex items-start gap-2 rounded-sm border border-red/25 bg-red-soft/50 px-2.5 py-1.5 text-[12.5px] text-red"
						>
							<Icon name="alert" size={14} className="mt-0.5 shrink-0" />
							<div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
								<span className="font-medium">
									{message.stopReason === "aborted" ? "Response aborted" : "Model request failed"}
								</span>
								{message.errorMessage && <span className="ml-1.5 text-ink/90">— {message.errorMessage}</span>}
							</div>
						</div>
					)}
				</div>
			)}
		</article>
	);
}

interface ParsedVerifierSummary {
	verdict: "pass" | "fail" | "partial" | "unknown";
	verdictLabel: string;
	reward?: number;
	passed?: number;
	failed?: number;
	total?: number;
	verifierSec?: number;
	families: { name: string; pass: number; fail: number; total: number }[];
}

function parseVerifierDetails(details: unknown): ParsedVerifierSummary | null {
	if (!isRecord(details)) return null;
	const rawVerdict = typeof details.verdict === "string" ? details.verdict.toLowerCase() : "";
	const reward = typeof details.reward === "number" && Number.isFinite(details.reward) ? details.reward : undefined;
	const verifierSec = typeof details.verifierSec === "number" && Number.isFinite(details.verifierSec) ? details.verifierSec : undefined;

	const families: { name: string; pass: number; fail: number; total: number }[] = [];
	if (isRecord(details.families)) {
		for (const [name, stats] of Object.entries(details.families).sort(([a], [b]) => a.localeCompare(b))) {
			if (!isRecord(stats)) continue;
			const pass = typeof stats.pass === "number" && Number.isFinite(stats.pass) ? stats.pass : 0;
			const fail = typeof stats.fail === "number" && Number.isFinite(stats.fail) ? stats.fail : 0;
			const total = typeof stats.total === "number" && Number.isFinite(stats.total) ? stats.total : pass + fail;
			families.push({ name, pass, fail, total });
		}
	}

	let passed = typeof details.passed === "number" && Number.isFinite(details.passed) ? details.passed : undefined;
	let failed = typeof details.failed === "number" && Number.isFinite(details.failed) ? details.failed : undefined;
	let total = typeof details.total === "number" && Number.isFinite(details.total) ? details.total : undefined;
	if (total === undefined && families.length > 0) {
		passed = families.reduce((s, f) => s + f.pass, 0);
		failed = families.reduce((s, f) => s + f.fail, 0);
		total = families.reduce((s, f) => s + f.total, 0);
	}

	const isPass = rawVerdict === "pass" || (reward !== undefined && reward >= 1) || (total !== undefined && total > 0 && passed === total);
	const isPartial = !isPass && ((passed !== undefined && passed > 0) || (reward !== undefined && reward > 0 && reward < 1));
	const isFail = !isPass && (rawVerdict === "fail" || (failed !== undefined && failed > 0) || reward === 0);

	const verdict: ParsedVerifierSummary["verdict"] = isPass ? "pass" : isPartial ? "partial" : isFail ? "fail" : "unknown";
	const verdictLabel = isPass ? "PASS" : isFail || isPartial ? "FAIL" : rawVerdict ? rawVerdict.toUpperCase() : "VERDICT";

	return { verdict, verdictLabel, reward, passed, failed, total, verifierSec, families };
}

function HarborVerifierCard({ item }: { item: Extract<TimelineItem, { kind: "custom-message" }> }) {
	const parsed = parseVerifierDetails(item.details);
	if (!parsed) {
		return (
			<div className="rounded-md border border-line bg-raised px-3.5 py-2.5" data-verifier-scorecard="">
				<div className="mb-1 text-[11.5px] font-medium text-muted">Execution Verdict · harbor.verifier_summary</div>
				<Markdown text={contentText(item.content)} className="text-[13.5px]" />
			</div>
		);
	}

	const isPass = parsed.verdict === "pass";
	const isPartial = parsed.verdict === "partial";
	const pct =
		parsed.total !== undefined && parsed.total > 0 && parsed.passed !== undefined
			? Math.round((parsed.passed / parsed.total) * 100)
			: parsed.reward !== undefined
				? Math.round(parsed.reward * 100)
				: undefined;

	return (
		<section
			className={cx(
				"overflow-hidden rounded-md border bg-raised",
				isPass ? "border-green/40" : isPartial ? "border-yellow/40" : "border-red/40",
			)}
			data-verifier-scorecard={parsed.verdict}
		>
			<div
				className={cx(
					"flex flex-wrap items-center gap-2.5 border-b px-3.5 py-2",
					isPass
						? "border-green/25 bg-green-soft/55"
						: isPartial
							? "border-yellow/25 bg-yellow-soft/55"
							: "border-red/25 bg-red-soft/55",
				)}
			>
				<span
					className={cx(
						"inline-flex items-center gap-1 rounded-sm px-2 py-0.5 text-[11.5px] font-semibold tracking-wide",
						isPass ? "bg-green-glyph text-on-accent" : "bg-red-glyph text-on-red",
					)}
				>
					<Icon name={isPass ? "check" : "alert"} size={12} />
					{parsed.verdictLabel}
				</span>

				<span className="text-[13px] font-semibold text-ink">Execution Verdict</span>

				{parsed.passed !== undefined && parsed.total !== undefined && (
					<span className="mono tnum text-[12.5px] font-semibold text-ink">
						{parsed.passed}/{parsed.total}
						<span className="ml-1 font-normal text-muted">tests passed{pct !== undefined ? ` (${pct}%)` : ""}</span>
					</span>
				)}

				{parsed.reward !== undefined && (
					<Pill tone={isPass ? "green" : isPartial ? "yellow" : "red"}>reward {parsed.reward.toFixed(parsed.reward === 0 || parsed.reward === 1 ? 1 : 2)}</Pill>
				)}

				{parsed.verifierSec !== undefined && (
					<span className="mono tnum text-[11.5px] text-muted">{formatDuration(parsed.verifierSec * 1000)}</span>
				)}

				{pct !== undefined && (
					<div className="ml-auto flex items-center gap-2">
						<div className="h-2 w-28 overflow-hidden rounded-full bg-ink/10 sm:w-36" aria-hidden="true">
							<div
								className={cx("h-full rounded-full transition-all", isPass ? "bg-green-glyph" : isPartial ? "bg-yellow-glyph" : "bg-red-glyph")}
								style={{ width: `${Math.max(pct > 0 ? 4 : 0, Math.min(100, pct))}%` }}
							/>
						</div>
					</div>
				)}
			</div>

			{parsed.families.length > 0 ? (
				<div className="grid grid-cols-1 gap-x-5 gap-y-1.5 px-3.5 py-2.5 sm:grid-cols-2">
					{parsed.families.map((fam) => {
						const ratio = fam.total > 0 ? fam.pass / fam.total : 0;
						const allPassed = fam.total > 0 && fam.pass === fam.total;
						const nonePassed = fam.pass === 0;
						return (
							<div key={fam.name} className="flex items-center gap-2.5 py-0.5 text-[12px]">
								<span className="mono min-w-0 flex-1 truncate text-ink/90" title={fam.name}>
									{fam.name}
								</span>
								<div className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-red-soft" aria-hidden="true">
									<div
										className={cx("h-full rounded-full", allPassed ? "bg-green-glyph" : "bg-yellow-glyph")}
										style={{ width: `${Math.round(ratio * 100)}%` }}
									/>
								</div>
								<span
									className={cx(
										"mono tnum w-10 shrink-0 text-right text-[11.5px] font-medium",
										allPassed ? "text-green" : nonePassed ? "text-red" : "text-yellow",
									)}
								>
									{fam.pass}/{fam.total}
								</span>
							</div>
						);
					})}
				</div>
			) : (
				<div className="px-3.5 py-2 text-[13px]">
					<Markdown text={contentText(item.content)} />
				</div>
			)}
		</section>
	);
}

function HarborExitCard({ item }: { item: Extract<TimelineItem, { kind: "custom-message" }> }) {
	const details = isRecord(item.details) ? item.details : null;
	const exitStatus = typeof details?.exit_status === "string" ? details.exit_status : undefined;
	const harness = typeof details?.harness === "string" ? details.harness : undefined;
	const timings = isRecord(details?.phaseTimingsSec) ? details.phaseTimingsSec : null;
	const isOk = !exitStatus || /^(completed|ok|success)$/i.test(exitStatus);

	const phaseEntries: [string, number][] = [];
	if (timings) {
		const map: [string, string][] = [
			["envSetup", "Env"],
			["agentSetup", "Setup"],
			["agentExecution", "Agent"],
			["verifier", "Verifier"],
			["total", "Total"],
		];
		for (const [key, label] of map) {
			const val = timings[key];
			if (typeof val === "number" && Number.isFinite(val)) phaseEntries.push([label, val]);
		}
	}

	return (
		<div
			className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 rounded-md border border-line bg-soft/60 px-3 py-2 text-[12px]"
			data-harbor-exit=""
		>
			<Icon name="terminal" size={13} className="shrink-0 text-muted" />
			<span className="font-medium text-ink">Agent exited</span>
			{exitStatus && <Pill tone={isOk ? "green" : "red"}>{exitStatus}</Pill>}
			{harness && <Pill>{harness}</Pill>}
			{phaseEntries.length > 0 && (
				<div className="ml-auto flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11.5px] text-muted">
					{phaseEntries.map(([label, sec]) => (
						<span key={label} className="tnum whitespace-nowrap">
							<span>{label}</span>{" "}
							<span className="mono font-medium text-ink/85">{formatDuration(sec * 1000)}</span>
						</span>
					))}
				</div>
			)}
		</div>
	);
}

function ModelCall({ item }: { item: Extract<TimelineItem, { kind: "model-call" }> }) {
	const { sessionId } = useSessionView();
	const { ModelCallExtra } = useSessionSlots();
	const { message } = item;
	const model = bareModelOf(message.model);
	const usage = message.usage;
	const prompt = usage ? usage.input + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) : 0;
	const hit = usage && prompt > 0 ? (usage.cacheRead ?? 0) / prompt : undefined;
	const error = message.stopReason === "error" || message.stopReason === "aborted" || Boolean(message.errorMessage);
	const callCost = usage?.cost?.total;
	const callCostStep = callCost ? costStep(callCost, "record") : 0;
	return (
		<div className="flex h-7 items-center gap-2 text-[12px] text-muted" data-model-call="">
			<KindBadge variant="dot" family="llm" label="LLM" error={error} />
			<span className="min-w-0 truncate text-ink/80">{model}</span>
			{message.thinkingLevel && message.thinkingLevel !== "off" && <span className="shrink-0">thinking {message.thinkingLevel}</span>}
			<span className="ml-auto flex shrink-0 items-center gap-2.5">
				{usage && (
					<span
						className="tnum text-[12px]"
						title={`${formatCount(usage.input)} input · ${formatCount(usage.cacheRead ?? 0)} cache read · ${formatCount(usage.output)} output`}
					>
						{formatCount(prompt)}→{formatCount(usage.output)}
					</span>
				)}
				{hit !== undefined && <span className="tnum text-[12px] text-muted">{Math.round(hit * 100)}% cached</span>}
				{callCost ? (
					<span className="flex items-center gap-1.5">
						<span className={cx("tnum text-[12px]", callCostStep === 0 && "text-subtle")}>{formatFineCost(callCost)}</span>
						{callCostStep > 0 && <CostDot cost={callCost} scale="record" />}
					</span>
				) : null}
				<span className="tnum text-[12px]">{formatTime(message.timestamp ?? item.entry.timestamp)}</span>
				{ModelCallExtra && <ModelCallExtra sessionId={sessionId} entry={item.entry} />}
			</span>
		</div>
	);
}

function RawEntry({ item }: { item: Extract<TimelineItem, { kind: "raw" }> }) {
	const api = useApi();
	const { sessionId } = useSessionView();
	return (
		<Toggle
			className="text-[12.5px]"
			label={
				<span className="text-muted">
					{item.label} <span className="opacity-70">#{item.seq}</span>
				</span>
			}
		>
			<CodeBlock code={JSON.stringify(item.entry.raw, null, 2)} language="json" />
			{item.entry.truncated && (
				<a
					className="text-[12.5px] text-ink underline decoration-ink/30 underline-offset-[3px] hover:decoration-ink"
					href={api.rawEntryUrl(sessionId, item.seq)}
					target="_blank"
					rel="noreferrer"
					onClick={
						STATIC_SITE
							? (e) => {
									e.preventDefault();
									openStaticRawEntry(item.entry.raw);
								}
							: undefined
					}
				>
					View the full entry
				</a>
			)}
		</Toggle>
	);
}

function TruncatedNote({ entry }: { entry: Entry }) {
	const api = useApi();
	const { sessionId } = useSessionView();
	if (!entry.truncated) return null;
	return (
		<div className="mt-1 text-[11.5px] text-muted">
			Long strings were shortened.{" "}
			<a
				className="text-ink underline decoration-ink/30 underline-offset-[3px] hover:decoration-ink"
				href={api.rawEntryUrl(sessionId, entry.seq)}
				target="_blank"
				rel="noreferrer"
				onClick={
					STATIC_SITE
						? (e) => {
								e.preventDefault();
								openStaticRawEntry(entry.raw);
							}
						: undefined
				}
			>
				View the verbatim entry
			</a>
		</div>
	);
}

function Images({ content }: { content: unknown }) {
	const images = contentImages(content);
	if (images.length === 0) return null;
	return (
		<div className="mt-2 flex flex-wrap gap-2">
			{images.map((image, index) => {
				const classified = classifyImageContent(image);
				if (classified.kind === "allowed") {
					return (
						<img
							key={index}
							src={classified.src}
							alt={`Image ${index + 1}`}
							referrerPolicy="no-referrer"
							className="max-h-80 max-w-full rounded-sm border border-line"
						/>
					);
				}
				if (classified.kind === "external") {
					return (
						<a
							key={index}
							href={classified.href}
							target="_blank"
							rel="noopener noreferrer"
							data-blocked-external-image=""
							className="inline-flex items-center rounded-sm border border-line bg-soft px-2.5 py-1.5 text-[12px] text-muted underline decoration-ink/30 underline-offset-[3px] hover:text-ink hover:decoration-ink"
						>
							[External image: Image {index + 1}]
						</a>
					);
				}
				const mime = typeof image.mimeType === "string" && image.mimeType.trim() ? image.mimeType.trim() : "unsupported type";
				const detail = classified.reason === "disallowed-mime" ? ` (${mime})` : "";
				return (
					<div
						key={index}
						data-blocked-image=""
						className="inline-flex items-center rounded-sm border border-line bg-soft px-2.5 py-1.5 text-[12px] text-muted"
					>
						Blocked image{detail}
					</div>
				);
			})}
		</div>
	);
}

/** One row of an expanded turn's timeline. */
export function TimelineItemView({
	item,
	highlighted = false,
	highlightSeq,
	prefs = DEFAULT_PREFS,
	traceLlm,
	totalSteps,
}: {
	item: TimelineItem;
	highlighted?: boolean;
	highlightSeq?: number;
	prefs?: TranscriptDisplayPrefs;
	traceLlm?: TraceLlmRecord;
	totalSteps?: number;
}) {
	switch (item.kind) {
		case "step":
			return (
				<StepCard
					item={item}
					highlighted={highlighted}
					highlightSeq={highlightSeq}
					prefs={prefs}
					traceLlm={traceLlm}
					totalSteps={totalSteps}
				/>
			);
		case "model-call":
			return <ModelCall item={item} />;
		case "text":
			return (
				<>
					<Markdown text={item.text} className="max-w-[760px]" />
					<TruncatedNote entry={item.entry} />
				</>
			);
		case "thinking":
			return <ThinkingBlock blockKey={item.key} text={item.text} redacted={item.redacted} prefs={prefs} />;
		case "tool":
			return (
				<ToolView
					call={item.call}
					result={item.result}
					resultEntry={item.resultEntry}
					callEntry={item.entry}
					defaultOpen={item.result?.isError === true}
					reveal={highlighted}
				/>
			);
		case "tool-result":
			return (
				<div className="rounded-sm border border-line bg-raised px-3 py-2">
					<Note icon="tool">Result of {item.message.toolName}</Note>
					<div className="mt-1.5">
						{item.message.isError ? (
							<ToolErrorCallout result={item.message} />
						) : (
							<pre className="code-block wrap" style={{ maxHeight: "24rem" }}>
								{contentText(item.message.content)}
							</pre>
						)}
					</div>
				</div>
			);
		case "assistant-error":
			return (
				<Callout tone="red" title={item.message.stopReason === "aborted" ? "Response aborted" : "Model error"}>
					{item.message.errorMessage && <div className="text-[13.5px] [overflow-wrap:anywhere]">{item.message.errorMessage}</div>}
				</Callout>
			);
		case "user":
			return (
				<div className="max-w-[860px] rounded-md border border-line bg-soft/70 px-3 py-2">
					<div className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-muted">
						<Icon name="user" size={13} /> User
					</div>
					<Markdown text={contentText(item.content)} />
					<Images content={item.content} />
				</div>
			);
		case "bash-execution": {
			const { message } = item;
			const parsed = parseBashOutput(message.output ?? "", false);
			const exitCode = message.exitCode ?? null;
			return (
				<div data-tool="bash-execution" className="rounded-md border border-line bg-raised px-3 py-2">
					<Note icon="terminal">User ran a shell command{message.cancelled ? " (cancelled)" : ""}</Note>
					<div className="mt-1.5">
						<CodeBlock code={message.command} language="bash" wrap />
						<BashOutput
							output={parsed.output}
							exitCode={exitCode}
							isError={exitCode !== null && exitCode !== 0}
							note={message.truncated ? `Output truncated${message.fullOutputPath ? `; full output in ${message.fullOutputPath}` : ""}` : null}
						/>
					</div>
				</div>
			);
		}
		case "note":
			return <Note icon={item.icon}>{item.text}</Note>;
		case "compaction":
			return (
				<Callout icon="compress" title="Context compacted">
					{item.tokensBefore !== undefined && (
						<div className="text-[12.5px] text-muted">{formatCount(item.tokensBefore)} tokens summarized</div>
					)}
					<Toggle className="mt-1 text-[13px]" label={<span className="text-muted">Summary</span>}>
						<Markdown text={item.summary} className="max-w-[820px] text-[13px]" />
					</Toggle>
				</Callout>
			);
		case "branch-summary":
			return (
				<Callout icon="branch" title="Branch summary">
					<Toggle className="mt-1 text-[13px]" label={<span className="text-muted">Summary</span>}>
						<Markdown text={item.summary} className="max-w-[820px] text-[13px]" />
					</Toggle>
				</Callout>
			);
		case "custom-message": {
			if (item.customType === "harbor.verifier_summary") {
				return <HarborVerifierCard item={item} />;
			}
			if (item.customType === "harbor.exit") {
				return <HarborExitCard item={item} />;
			}
			if (item.customType === "harbor.feedback") {
				return (
					<div className={cx("rounded-sm border border-blue/25 bg-blue-soft/30 px-3 py-1.5 text-[13px]", item.hidden && "opacity-80")}>
						<div className="mb-0.5 text-[11px] font-medium text-blue">Harness feedback</div>
						<Markdown text={contentText(item.content)} className="max-w-[840px] text-[13px]" />
					</div>
				);
			}
			if (item.customType === REPORT_TYPE) {
				const text = contentText(item.content);
				const reports = messageReports(item.details, text);
				// A ticket's report steered into a running turn: one entry for the whole batch.
				return (
					<div
						className={cx("max-w-[840px] border-l border-k-agent py-0.5 pl-3", item.hidden && "opacity-80")}
						data-report-message={reports.length}
					>
						<div className="mb-1 text-[12px] text-muted">
							<span className="font-medium text-ink">{reportsLabel(reports)}</span> · <span className="mono">{item.customType}</span>
						</div>
						<ReportList reports={reports} detail />
						{text && (
							<Toggle className="mt-1 text-[13.5px]" label={<span className="text-muted">{reports.length > 1 ? "Reports" : "Report"}</span>}>
								<Markdown text={text} className="max-w-[820px] text-[13.5px]" />
							</Toggle>
						)}
					</div>
				);
			}
			return (
				<div className={cx("max-w-[840px] rounded-sm border border-line bg-soft/45 px-3 py-2", item.hidden && "opacity-80")}>
					<div className="mb-1 text-[11.5px] text-muted">
						Extension message · <span className="mono">{item.customType}</span>
					</div>
					<Markdown text={contentText(item.content)} className="max-w-[820px] text-[13.5px]" />
				</div>
			);
		}
		case "raw":
			return <RawEntry item={item} />;
	}
}
