import { bareModelOf } from "../lib/model";
import type {
	AssistantMessage,
	BashExecutionMessage,
	ContentBlock,
	Entry,
	ImageContent,
	TextContent,
	ToolCall,
	ToolResultMessage,
} from "../lib/types";
import { toolFamily } from "../trace/kinds";

interface Base {
	key: string;
	seq: number;
	entry: Entry;
	/** Hidden unless the "show hidden" toggle is on. */
	hidden?: boolean;
}

export interface StepThinkingBlock {
	kind: "thinking";
	key: string;
	text: string;
	redacted: boolean;
}

export interface StepTextBlock {
	kind: "text";
	key: string;
	text: string;
}

export interface StepToolBlock {
	kind: "tool";
	key: string;
	call: ToolCall;
	result?: ToolResultMessage;
	resultEntry?: Entry;
	durationMs?: number;
	isEdit: boolean;
	isError: boolean;
}

export type StepBlock = StepThinkingBlock | StepTextBlock | StepToolBlock;

export interface TimelineStepItem extends Base {
	kind: "step";
	/** 1-based step number within the turn. */
	stepNumber: number;
	message: AssistantMessage;
	blocks: StepBlock[];
	tools: StepToolBlock[];
	toolCount: number;
	toolErrorCount: number;
	hasThinking: boolean;
	hasText: boolean;
	hasEdits: boolean;
	hasModelError: boolean;
	hasToolError: boolean;
	hasError: boolean;
	startMs?: number;
	endMs?: number;
	durationMs?: number;
	elapsedMs?: number;
	searchText: string;
}

export type TimelineItem =
	| TimelineStepItem
	| (Base &
			(
				| { kind: "model-call"; message: AssistantMessage }
				| { kind: "text"; text: string }
				| { kind: "thinking"; text: string; redacted: boolean }
				| { kind: "tool"; call: ToolCall; result?: ToolResultMessage; resultEntry?: Entry }
				| { kind: "tool-result"; message: ToolResultMessage }
				| { kind: "assistant-error"; message: AssistantMessage }
				| { kind: "user"; content: string | (TextContent | ImageContent)[] }
				| { kind: "bash-execution"; message: BashExecutionMessage }
				| { kind: "note"; icon: "model" | "sparkle" | "tag" | "pencil" | "info"; text: string }
				| { kind: "compaction"; summary: string; tokensBefore?: number }
				| { kind: "branch-summary"; summary: string }
				| { kind: "custom-message"; customType: string; content: unknown; details?: unknown }
				| { kind: "raw"; label: string }
			));

export type StepFilter = "all" | "errors" | "thinking" | "tools" | "edits";

export interface BuildTimelineOptions {
	/** Turn start epoch ms, used to compute relative `+mm:ss.t` timestamps on each step. */
	turnStartMs?: number;
	/** Group each assistant message with its thinking, text, and child tool calls into one `step` item. Defaults to `true`. */
	grouped?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function parseIsoMs(iso: string | null | undefined): number | undefined {
	if (!iso) return undefined;
	const ms = Date.parse(iso);
	return Number.isFinite(ms) ? ms : undefined;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function isEditToolName(name: string): boolean {
	if (toolFamily(name) === "write") return true;
	const lower = name.toLowerCase();
	return /(?:^|_)(?:edit|write|patch|replace|apply_patch)(?:$|_)/.test(lower);
}

export function computeToolDuration(result?: ToolResultMessage, resultEntry?: Entry, callEntry?: Entry): number | undefined {
	const explicit = finiteNumber((result as { durationMs?: unknown } | undefined)?.durationMs);
	if (explicit !== undefined && explicit >= 0) return explicit;
	const end = finiteNumber(result?.timestamp) ?? parseIsoMs(resultEntry?.timestamp);
	const start = parseIsoMs(callEntry?.timestamp);
	return end !== undefined && start !== undefined && end >= start ? end - start : undefined;
}

function computeAssistantDuration(message: AssistantMessage, entry: Entry): { startMs?: number; endMs?: number; durationMs?: number } {
	const startMs = finiteNumber(message.timestamp) ?? parseIsoMs(entry.timestamp);
	const endMs = parseIsoMs(entry.timestamp);
	const explicit = finiteNumber((message as { durationMs?: unknown }).durationMs);
	if (explicit !== undefined && explicit >= 0) {
		return { startMs, endMs: endMs ?? (startMs !== undefined ? startMs + explicit : undefined), durationMs: explicit };
	}
	const durationMs = startMs !== undefined && endMs !== undefined && endMs > startMs ? endMs - startMs : undefined;
	return { startMs, endMs, durationMs };
}

function collectArgSearchText(args: unknown, parts: string[]): void {
	if (!isRecord(args)) return;
	for (const value of Object.values(args)) {
		if (typeof value === "string" && value) {
			parts.push(value.length > 4000 ? value.slice(0, 4000) : value);
		} else if (Array.isArray(value)) {
			for (const item of value.slice(0, 8)) {
				if (typeof item === "string") parts.push(item.slice(0, 800));
				else if (isRecord(item)) collectArgSearchText(item, parts);
			}
		}
	}
}

export function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((block): block is TextContent => isRecord(block) && block.type === "text" && typeof block.text === "string")
		.map((block) => block.text)
		.join("\n");
}

export function contentImages(content: unknown): ImageContent[] {
	if (!Array.isArray(content)) return [];
	return content.filter((block): block is ImageContent => isRecord(block) && block.type === "image");
}

/** Lowercase searchable text for any non-step or step TimelineItem. */
export function itemSearchText(item: TimelineItem): string {
	switch (item.kind) {
		case "step":
			return item.searchText;
		case "text":
		case "thinking":
		case "note":
			return item.text.toLowerCase();
		case "model-call":
			return `${bareModelOf(item.message.model)} ${item.message.errorMessage ?? ""}`.toLowerCase();
		case "assistant-error":
			return `${item.message.stopReason ?? ""} ${item.message.errorMessage ?? ""}`.toLowerCase();
		case "tool": {
			const parts = [item.call.name];
			collectArgSearchText(item.call.arguments, parts);
			if (item.result) parts.push(contentText(item.result.content).slice(0, 4000));
			return parts.join(" ").toLowerCase();
		}
		case "tool-result":
			return `${item.message.toolName} ${contentText(item.message.content).slice(0, 4000)}`.toLowerCase();
		case "user":
			return contentText(item.content).toLowerCase();
		case "bash-execution":
			return `${item.message.command} ${(item.message.output ?? "").slice(0, 4000)}`.toLowerCase();
		case "compaction":
		case "branch-summary":
			return item.summary.toLowerCase();
		case "custom-message":
			return `${item.customType} ${contentText(item.content)}`.toLowerCase();
		case "raw":
			return item.label.toLowerCase();
	}
}

/** Whether an item represents an error (for the `Errors` filter chip). */
export function itemIsError(item: TimelineItem): boolean {
	switch (item.kind) {
		case "step":
			return item.hasError;
		case "tool":
			return item.result?.isError === true;
		case "tool-result":
			return item.message.isError === true;
		case "assistant-error":
			return true;
		case "model-call":
			return item.message.stopReason === "error" || item.message.stopReason === "aborted" || Boolean(item.message.errorMessage);
		case "bash-execution":
			return item.message.exitCode !== undefined && item.message.exitCode !== 0;
		case "custom-message": {
			if (item.customType === "harbor.verifier_summary" && isRecord(item.details)) {
				return item.details.verdict === "fail" || (typeof item.details.failed === "number" && item.details.failed > 0);
			}
			if (item.customType === "harbor.exit" && isRecord(item.details)) {
				const st = str(item.details.exit_status)?.toLowerCase();
				return Boolean(st && st !== "completed" && st !== "ok" && st !== "success");
			}
			return false;
		}
		default:
			return false;
	}
}

/** Whether an item matches one of the Transcript filter chips (`All | Errors | Thinking | Tools | Edits`). */
export function itemMatchesCategory(item: TimelineItem, filter: StepFilter): boolean {
	if (filter === "all") return true;
	switch (filter) {
		case "errors":
			return itemIsError(item);
		case "thinking":
			return (item.kind === "step" && item.hasThinking) || item.kind === "thinking";
		case "tools":
			return (item.kind === "step" && item.toolCount > 0) || item.kind === "tool" || item.kind === "tool-result" || item.kind === "bash-execution";
		case "edits":
			return (item.kind === "step" && item.hasEdits) || (item.kind === "tool" && isEditToolName(item.call.name));
	}
}

/** Whether an item matches a multi-term case-insensitive search query. */
export function itemMatchesQuery(item: TimelineItem, normalizedTerms: readonly string[]): boolean {
	if (normalizedTerms.length === 0) return true;
	const haystack = itemSearchText(item);
	return normalizedTerms.every((term) => haystack.includes(term));
}

export interface TimelineCounts {
	total: number;
	steps: number;
	errors: number;
	thinking: number;
	tools: number;
	edits: number;
}

/** Counts visible items for each filter chip in a single linear pass. */
export function countTimelineCategories(items: readonly TimelineItem[]): TimelineCounts {
	let steps = 0;
	let errors = 0;
	let thinking = 0;
	let tools = 0;
	let edits = 0;
	for (const item of items) {
		if (item.kind === "step") steps++;
		if (itemMatchesCategory(item, "errors")) errors++;
		if (itemMatchesCategory(item, "thinking")) thinking++;
		if (itemMatchesCategory(item, "tools")) tools++;
		if (itemMatchesCategory(item, "edits")) edits++;
	}
	return { total: items.length, steps, errors, thinking, tools, edits };
}

/**
 * Builds the timeline for one turn. `promptSeq` is the turn's prompt entry, which the card shows
 * already. Tool results are paired with their calls by `toolCallId`. When `grouped` is true (default),
 * each assistant model call and its thinking, assistant text, and child tool calls are bundled into
 * a single cohesive `step` item for dense Vals.ai-style scanning and crisp virtualization.
 */
export function buildTimeline(entries: Entry[], promptSeq?: number, options?: BuildTimelineOptions): TimelineItem[] {
	const grouped = options?.grouped ?? true;
	const results = new Map<string, Entry>();
	let firstTimestampMs: number | undefined;
	for (const entry of entries) {
		if (firstTimestampMs === undefined) {
			const ts = parseIsoMs(entry.timestamp);
			if (ts !== undefined) firstTimestampMs = ts;
		}
		const message = entry.raw.message;
		if (entry.type === "message" && isRecord(message) && message.role === "toolResult") {
			const id = str(message.toolCallId);
			if (id) results.set(id, entry);
		}
	}
	const anchorMs = options?.turnStartMs ?? firstTimestampMs;
	const paired = new Set<string>();
	const items: TimelineItem[] = [];
	let stepCounter = 0;

	for (const entry of entries) {
		const raw = entry.raw;
		const seq = entry.seq;
		const key = `${seq}`;
		switch (entry.type) {
			case "session":
				break;
			case "message": {
				const message = raw.message;
				if (!isRecord(message)) {
					items.push({ kind: "raw", key, seq, entry, label: "message", hidden: true });
					break;
				}
				const role = str(message.role);
				if (role === "user") {
					if (seq === promptSeq) break;
					items.push({ kind: "user", key, seq, entry, content: message.content as string | (TextContent | ImageContent)[] });
				} else if (role === "assistant") {
					const assistant = message as unknown as AssistantMessage;
					const contentBlocks: ContentBlock[] = Array.isArray(assistant.content) ? assistant.content : [];
					if (grouped) {
						stepCounter++;
						const blocks: StepBlock[] = [];
						const tools: StepToolBlock[] = [];
						const searchParts: string[] = [
							`#${stepCounter}`,
							`#${String(stepCounter).padStart(2, "0")}`,
							bareModelOf(assistant.model) ?? "",
						];
						if (assistant.stopReason) searchParts.push(assistant.stopReason);
						if (assistant.errorMessage) searchParts.push(assistant.errorMessage);

						let hasThinking = false;
						let hasText = false;
						let hasEdits = false;
						let toolErrorCount = 0;

						contentBlocks.forEach((block, index) => {
							const blockKey = `${seq}:${index}`;
							if (!isRecord(block)) return;
							if (block.type === "thinking") {
								const text = block.thinking ?? "";
								hasThinking = true;
								blocks.push({ kind: "thinking", key: blockKey, text, redacted: block.redacted === true });
								if (text) searchParts.push(text.length > 6000 ? text.slice(0, 6000) : text);
							} else if (block.type === "text") {
								if (block.text.trim()) {
									hasText = true;
									blocks.push({ kind: "text", key: blockKey, text: block.text });
									searchParts.push(block.text.length > 6000 ? block.text.slice(0, 6000) : block.text);
								}
							} else if (block.type === "toolCall") {
								const resultEntry = results.get(block.id);
								if (resultEntry) paired.add(block.id);
								const result = resultEntry?.raw.message as ToolResultMessage | undefined;
								const isEdit = isEditToolName(block.name);
								const isError = result?.isError === true;
								if (isEdit) hasEdits = true;
								if (isError) toolErrorCount++;
								const toolBlock: StepToolBlock = {
									kind: "tool",
									key: blockKey,
									call: block,
									result,
									resultEntry,
									durationMs: computeToolDuration(result, resultEntry, entry),
									isEdit,
									isError,
								};
								blocks.push(toolBlock);
								tools.push(toolBlock);
								searchParts.push(block.name);
								collectArgSearchText(block.arguments, searchParts);
								if (result) {
									const out = contentText(result.content);
									if (out) searchParts.push(out.length > 4000 ? out.slice(0, 4000) : out);
								}
							}
						});

						const hasModelError =
							assistant.stopReason === "error" || assistant.stopReason === "aborted" || Boolean(assistant.errorMessage);
						const { startMs, endMs, durationMs } = computeAssistantDuration(assistant, entry);
						const elapsedMs = startMs !== undefined && anchorMs !== undefined ? Math.max(0, startMs - anchorMs) : undefined;

						items.push({
							kind: "step",
							key: `${seq}:step`,
							seq,
							entry,
							stepNumber: stepCounter,
							message: assistant,
							blocks,
							tools,
							toolCount: tools.length,
							toolErrorCount,
							hasThinking,
							hasText,
							hasEdits,
							hasModelError,
							hasToolError: toolErrorCount > 0,
							hasError: hasModelError || toolErrorCount > 0,
							startMs,
							endMs,
							durationMs,
							elapsedMs,
							searchText: searchParts.join(" ").toLowerCase(),
						});
					} else {
						items.push({ kind: "model-call", key: `${seq}:call`, seq, entry, message: assistant });
						contentBlocks.forEach((block, index) => {
							const blockKey = `${seq}:${index}`;
							if (!isRecord(block)) return;
							if (block.type === "text") {
								if (block.text.trim()) items.push({ kind: "text", key: blockKey, seq, entry, text: block.text });
							} else if (block.type === "thinking") {
								items.push({
									kind: "thinking",
									key: blockKey,
									seq,
									entry,
									text: block.thinking ?? "",
									redacted: block.redacted === true,
								});
							} else if (block.type === "toolCall") {
								const resultEntry = results.get(block.id);
								if (resultEntry) paired.add(block.id);
								items.push({
									kind: "tool",
									key: blockKey,
									seq,
									entry,
									call: block,
									result: resultEntry?.raw.message as ToolResultMessage | undefined,
									resultEntry,
								});
							}
						});
						if (assistant.stopReason === "error" || assistant.stopReason === "aborted" || assistant.errorMessage) {
							items.push({ kind: "assistant-error", key: `${seq}:error`, seq, entry, message: assistant });
						}
					}
				} else if (role === "toolResult") {
					const result = message as unknown as ToolResultMessage;
					if (!paired.has(result.toolCallId)) items.push({ kind: "tool-result", key, seq, entry, message: result });
				} else if (role === "bashExecution") {
					items.push({ kind: "bash-execution", key, seq, entry, message: message as unknown as BashExecutionMessage });
				} else if (role === "custom") {
					items.push({
						kind: "custom-message",
						key,
						seq,
						entry,
						customType: str(message.customType) ?? "custom",
						content: message.content,
						details: message.details,
						hidden: message.display === false,
					});
				} else if (role === "compactionSummary") {
					items.push({ kind: "compaction", key, seq, entry, summary: str(message.summary) ?? "" });
				} else if (role === "branchSummary") {
					items.push({ kind: "branch-summary", key, seq, entry, summary: str(message.summary) ?? "" });
				} else if (role === "system") {
					items.push({ kind: "raw", key, seq, entry, label: "System prompt update", hidden: true });
				} else {
					items.push({ kind: "raw", key, seq, entry, label: `${role ?? "unknown"} message`, hidden: true });
				}
				break;
			}
			case "model_change": {
				// pika names models by their bare name and leaves the provider out.
				const modelId = bareModelOf(raw.modelId);
				items.push({
					kind: "note",
					key,
					seq,
					entry,
					icon: "model",
					text: modelId ? `Switched model to ${modelId}` : "Switched model",
				});
				break;
			}
			case "thinking_level_change":
				items.push({ kind: "note", key, seq, entry, icon: "sparkle", text: `Thinking level set to ${str(raw.thinkingLevel) ?? "default"}` });
				break;
			case "compaction":
				items.push({
					kind: "compaction",
					key,
					seq,
					entry,
					summary: str(raw.summary) ?? "",
					tokensBefore: typeof raw.tokensBefore === "number" ? raw.tokensBefore : undefined,
				});
				break;
			case "branch_summary":
				items.push({ kind: "branch-summary", key, seq, entry, summary: str(raw.summary) ?? "" });
				break;
			case "label": {
				const label = str(raw.label);
				items.push({
					kind: "note",
					key,
					seq,
					entry,
					icon: "tag",
					text: label ? `Labeled ${str(raw.targetId) ?? "entry"} “${label}”` : `Cleared label on ${str(raw.targetId) ?? "entry"}`,
				});
				break;
			}
			case "session_info":
				items.push({ kind: "note", key, seq, entry, icon: "pencil", text: `Renamed session to “${str(raw.name) ?? ""}”` });
				break;
			case "custom_message":
				// A displayed extension message can be the turn's prompt, such as `/herder <goal>`'s.
				if (seq === promptSeq) break;
				items.push({
					kind: "custom-message",
					key,
					seq,
					entry,
					customType: str(raw.customType) ?? "custom",
					content: raw.content,
					details: raw.details,
					hidden: raw.display === false,
				});
				break;
			case "custom":
				items.push({ kind: "raw", key, seq, entry, label: `custom · ${str(raw.customType) ?? "unknown"}`, hidden: true });
				break;
			case "usage":
				items.push({ kind: "raw", key, seq, entry, label: `usage · ${str(raw.kind) ?? "unknown"}`, hidden: true });
				break;
			case "context_edit":
				items.push({ kind: "raw", key, seq, entry, label: "context edit", hidden: true });
				break;
			default:
				items.push({ kind: "raw", key, seq, entry, label: entry.type, hidden: true });
		}
	}
	return items;
}
