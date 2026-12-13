import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Entry, TraceLlmRecord } from "../src/lib/types";
import { hasThinkingTiming, llmPhases } from "../src/trace/kinds";
import { Ladder } from "../src/trace/Ladder";
import { Overview } from "../src/trace/Overview";
import { PhaseSwatch } from "../src/trace/parts";
import { assistantMessage, entry, header, iso, summary, toolCall, toolResultMessage, turn, userMessage } from "./support/fixtures";
import { firstRender, mockLayout, renderApp } from "./support/render";
import { createFakeServer, traceOf, type FakeSession } from "./support/server";
import { session as trajectorySession } from "./support/trajectory";

function installWideMedia(wide: boolean) {
	const original = window.matchMedia;
	window.matchMedia = ((query: string) => ({
		matches: query.includes("min-width") ? wide : false,
		media: query,
		onchange: null,
		addEventListener: () => {},
		removeEventListener: () => {},
		addListener: () => {},
		removeListener: () => {},
		dispatchEvent: () => false,
	})) as typeof window.matchMedia;
	return () => {
		window.matchMedia = original;
	};
}

function publicFetch(baseFetch: typeof fetch): typeof fetch {
	return (input, init) => {
		const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
		return baseFetch(raw.replace("/api/public/v1/", "/api/v1/"), init);
	};
}

function benchmarkSingleTurnSession(id: string, promptText: string): FakeSession {
	const entries: Entry[] = [
		entry(0, header(id)),
		entry(1, userMessage(promptText, 1_000)),
		entry(
			2,
			assistantMessage(
				[
					{ type: "thinking", thinking: "Inspect workspace and run the test suite first." },
					toolCall("c_read", "read", { path: "src/router.py" }),
				],
				2_000,
				{ durationMs: 1_200 },
			),
		),
		entry(3, toolResultMessage("c_read", "read", "def route(pkt): return 0", { at: 3_600 })),
		entry(
			4,
			assistantMessage(
				[
					{ type: "thinking", thinking: "Try running pytest to reproduce the failure." },
					toolCall("c_bash", "bash", { command: "pytest -q tests/test_router.py" }),
				],
				4_500,
				{ durationMs: 1_000 },
			),
		),
		entry(5, toolResultMessage("c_bash", "bash", "FAILED tests/test_router.py\n\nCommand exited with code 1", { isError: true, at: 6_400 })),
		entry(
			6,
			assistantMessage(
				[
					{ type: "text", text: "Applying the patch to fix forwarding." },
					toolCall("c_edit", "edit", { path: "src/router.py", oldText: "return 0", newText: "return 1" }),
				],
				7_000,
				{ durationMs: 900 },
			),
		),
		entry(7, toolResultMessage("c_edit", "edit", "Successfully replaced 1 block(s).", { at: 8_100 })),
	];
	return {
		detail: summary(id, { title: "Benchmark single-turn task", entryCount: entries.length }),
		entries,
		turns: [
			turn(0, 1, 7, {
				userText: promptText,
				at: iso(1_000),
				durationMs: 7_100,
				modelCalls: 3,
				toolCalls: 3,
				toolErrors: 1,
			}),
		],
	};
}

describe("Trajectory & Transcript UX regressions", () => {
	const cleanups: Array<() => void> = [];
	afterEach(() => {
		while (cleanups.length) cleanups.pop()?.();
	});

	it("omits overscroll-contain on Ledger and Inspector and forwards boundary wheel-up to [data-scroll-root]", async () => {
		cleanups.push(installWideMedia(true));
		cleanups.push(mockLayout({ viewport: 700, rowHeight: 36 }));
		const s = trajectorySession();
		const server = createFakeServer({ sessions: [s] });

		const { container } = renderApp(`/public/s/${s.detail.id}`, publicFetch(server.fetch));
		await waitFor(() => {
			expect(container.querySelector("[data-ledger] [data-scroll-pane]")).not.toBeNull();
			expect(container.querySelector("[data-inspector] [data-scroll-pane]")).not.toBeNull();
		}, firstRender);

		expect(container.querySelector(".overscroll-contain")).toBeNull();
		const root = container.querySelector<HTMLElement>("[data-scroll-root]")!;
		const ledgerPane = container.querySelector<HTMLElement>("[data-ledger] [data-scroll-pane]")!;
		const inspectorPane = container.querySelector<HTMLElement>("[data-inspector] [data-scroll-pane]")!;

		expect(ledgerPane.className).not.toMatch(/\boverscroll-contain\b/);
		expect(inspectorPane.className).not.toMatch(/\boverscroll-contain\b/);

		// At top of Ledger, wheel-up chains immediately to the outer page scroll root.
		root.scrollTop = 320;
		ledgerPane.scrollTop = 0;
		fireEvent(ledgerPane, new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true }));
		expect(root.scrollTop).toBeLessThan(320);

		// At top of Inspector, wheel-up chains immediately to the outer page scroll root.
		const afterLedger = root.scrollTop;
		inspectorPane.scrollTop = 0;
		fireEvent(inspectorPane, new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true }));
		expect(root.scrollTop).toBeLessThan(afterLedger);

		// When Ledger is scrolled down mid-list, wheel-up must NOT hijack the outer scroll root.
		root.scrollTop = 300;
		ledgerPane.scrollTop = 80;
		fireEvent(ledgerPane, new WheelEvent("wheel", { deltaY: -40, bubbles: true, cancelable: true }));
		expect(root.scrollTop).toBe(300);
	});

	it("leaves plain vertical wheel scrolling untouched on Overview (unzoomed and zoomed)", async () => {
		const trace = traceOf(trajectorySession());
		const onRange = vi.fn();
		const { container } = render(<Overview trace={trace} onRange={onRange} onSelect={vi.fn()} />);

		const plot = container.querySelector<HTMLElement>("[data-overview-plot]")!;
		expect(plot).not.toBeNull();

		// Mock non-zero bounding rect so zoom math works cleanly in jsdom
		vi.spyOn(plot, "getBoundingClientRect").mockReturnValue({
			x: 0,
			y: 0,
			left: 0,
			top: 0,
			right: 800,
			bottom: 120,
			width: 800,
			height: 120,
			toJSON: () => ({}),
		} as DOMRect);

		const plainWheel = new WheelEvent("wheel", {
			deltaY: -120,
			deltaX: 0,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			bubbles: true,
			cancelable: true,
		});
		plot.dispatchEvent(plainWheel);
		expect(plainWheel.defaultPrevented).toBe(false);

		// Zoom in via the HUD Zoom in button, then verify plain vertical wheel STILL is not intercepted
		const zoomIn = screen.getByRole("button", { name: /Zoom in/i });
		fireEvent.click(zoomIn);
		await waitFor(() => {
			expect(container.querySelector("[data-overview]")?.hasAttribute("data-zoomed")).toBe(true);
		});

		const zoomedPlainWheel = new WheelEvent("wheel", {
			deltaY: -120,
			deltaX: 0,
			ctrlKey: false,
			metaKey: false,
			shiftKey: false,
			bubbles: true,
			cancelable: true,
		});
		plot.dispatchEvent(zoomedPlainWheel);
		expect(zoomedPlainWheel.defaultPrevented).toBe(false);
	});

	it("supports drag-to-select brush range and double-click reset on Overview", async () => {
		const trace = traceOf(trajectorySession());
		function Harness() {
			const [range, setRange] = useState<{ start: number; end: number } | undefined>(undefined);
			return <Overview trace={trace} range={range} onRange={setRange} onSelect={vi.fn()} />;
		}

		const { container } = render(<Harness />);
		const plot = container.querySelector<HTMLElement>("[data-overview-plot]")!;
		// jsdom may not define PointerEvent or setPointerCapture on HTMLElement
		plot.setPointerCapture = vi.fn();
		plot.releasePointerCapture = vi.fn();
		vi.spyOn(plot, "getBoundingClientRect").mockReturnValue({
			x: 0,
			y: 0,
			left: 0,
			top: 0,
			right: 800,
			bottom: 120,
			width: 800,
			height: 120,
			toJSON: () => ({}),
		} as DOMRect);

		fireEvent.pointerDown(plot, { button: 0, pointerId: 1, clientX: 140, clientY: 20 });
		fireEvent.pointerMove(plot, { button: 0, pointerId: 1, clientX: 460, clientY: 20 });
		expect(container.querySelector("[data-brush-badge]")).not.toBeNull();
		fireEvent.pointerUp(plot, { button: 0, pointerId: 1, clientX: 460, clientY: 20 });

		await waitFor(() => {
			expect(container.querySelector("[data-range]")).not.toBeNull();
		});

		// Fit selection -> zoomed, then double-click resets both zoom and range
		const fitBtn = container.querySelector<HTMLButtonElement>("[data-zoom-range]");
		expect(fitBtn).not.toBeNull();
		fireEvent.click(fitBtn!);
		await waitFor(() => {
			expect(container.querySelector("[data-overview]")?.hasAttribute("data-zoomed")).toBe(true);
		});

		fireEvent.doubleClick(plot);
		await waitFor(() => {
			expect(container.querySelector("[data-overview]")?.hasAttribute("data-zoomed")).toBe(false);
			expect(container.querySelector("[data-range]")).toBeNull();
		});
	});

	it("renders single-turn benchmark Transcript steps expanded by default with compact collapsible long prompt", async () => {
		cleanups.push(installWideMedia(true));
		cleanups.push(mockLayout({ viewport: 900, rowHeight: 80 }));
		const longPrompt = Array.from({ length: 24 }, (_, i) => `Constraint line ${i + 1}: verify bounded latency and fairness.`).join("\n") + "\nTAIL_PROMPT_SENTINEL";
		const s = benchmarkSingleTurnSession("bench-1", longPrompt);
		const server = createFakeServer({ sessions: [s] });

		const { container } = renderApp(`/public/s/${s.detail.id}?view=transcript`, publicFetch(server.fetch));
		await waitFor(() => {
			expect(container.querySelectorAll("[data-model-call]").length).toBeGreaterThanOrEqual(3);
		}, firstRender);

		// Steps and tool calls are immediately visible WITHOUT clicking any collapsed turn accordion
		expect(container.querySelectorAll("[data-step]").length).toBe(3);
		expect(container.querySelector("[data-tool='bash']")).not.toBeNull();
		expect(container.querySelector("[data-tool='read']")).not.toBeNull();
		expect(container.querySelector("[data-tool='edit']")).not.toBeNull();

		// Long prompt starts compact with expand toggle button
		const promptToggle = screen.getByRole("button", { name: /Show full prompt/i });
		expect(promptToggle).toBeTruthy();
		fireEvent.click(promptToggle);
		await waitFor(() => {
			expect(screen.getByText(/TAIL_PROMPT_SENTINEL/)).toBeTruthy();
		});
		const collapseBtn = screen.getByRole("button", { name: /Collapse prompt/i });
		fireEvent.click(collapseBtn);
	});

	it("filters Transcript steps interactively via Errors, Thinking, Tools, and Edits chips", async () => {
		cleanups.push(installWideMedia(true));
		cleanups.push(mockLayout({ viewport: 900, rowHeight: 80 }));
		const s = benchmarkSingleTurnSession("bench-filter", "Short benchmark task prompt.");
		const server = createFakeServer({ sessions: [s] });

		const { container } = renderApp(`/public/s/${s.detail.id}?view=transcript`, publicFetch(server.fetch));
		await waitFor(() => {
			expect(container.querySelectorAll("[data-step]").length).toBe(3);
		}, firstRender);

		// Filter to Errors -> only the failing bash step stays
		const errorsBtn = screen.getByRole("button", { name: /^Errors\b/i });
		fireEvent.click(errorsBtn);
		await waitFor(() => {
			expect(container.querySelectorAll("[data-step]").length).toBe(1);
			expect(container.querySelector("[data-tool='bash']")).not.toBeNull();
			expect(container.querySelector("[data-tool='read']")).toBeNull();
		});

		// Filter to Edits -> only the edit step stays
		const editsBtn = screen.getByRole("button", { name: /^Edits\b/i });
		fireEvent.click(editsBtn);
		await waitFor(() => {
			expect(container.querySelectorAll("[data-step]").length).toBe(1);
			expect(container.querySelector("[data-tool='edit']")).not.toBeNull();
		});

		// Filter to Thinking -> only the 2 steps with thinking blocks stay
		const thinkingBtn = screen.getByRole("button", { name: /^Thinking\b/i });
		fireEvent.click(thinkingBtn);
		await waitFor(() => {
			expect(container.querySelectorAll("[data-step]").length).toBe(2);
		});

		// Back to All -> all 3 steps restored
		const allBtn = screen.getByRole("button", { name: /^All\b/i });
		fireEvent.click(allBtn);
		await waitFor(() => {
			expect(container.querySelectorAll("[data-step]").length).toBe(3);
		});
	});

	it("splits thinking stream and formal output stream in llmPhases, Ladder, and PhaseSwatch", () => {
		const thinkingRec: TraceLlmRecord = {
			kind: "llm",
			seq: 7,
			turn: 0,
			start: 1_000,
			end: 21_600,
			sentAt: 1_000,
			responseAt: 1_600,
			firstTokenAt: 1_600,
			firstToken: "thinking",
			firstContentAt: 19_600,
			model: "deepseek-v4.1-flash-1017",
			input: 1000,
			output: 2000,
			cacheRead: 9000,
			cacheWrite: 0,
			cost: 0.01,
		};
		const phases = llmPhases(thinkingRec)!;
		expect(phases.ttft).toBe(600);
		expect(phases.thinking).toBe(18_000);
		expect(phases.output).toBe(2_000);
		expect(phases.streaming).toBe(20_000);
		expect(phases.firstContent).toBe(19_600);
		expect(hasThinkingTiming({ records: [thinkingRec] })).toBe(true);

		// Legacy record without firstContentAt keeps 2-phase behavior unchanged
		const legacyRec: TraceLlmRecord = { ...thinkingRec, firstContentAt: undefined, firstToken: "toolCall" };
		const legacyPhases = llmPhases(legacyRec)!;
		expect(legacyPhases.firstContent).toBeUndefined();
		expect(legacyPhases.thinking).toBe(0);
		expect(legacyPhases.output).toBe(legacyPhases.streaming);
		expect(hasThinkingTiming({ records: [legacyRec] })).toBe(false);

		// Ladder renders 3-phase summary collapsed and 3-phase SVG arrows + <dl> expanded
		localStorage.removeItem("pika-ladder");
		const { container } = render(
			<>
				<PhaseSwatch phase="thinking" />
				<Ladder record={thinkingRec} />
			</>,
		);
		expect(container.querySelector("[data-ladder-summary]")?.textContent).toMatch(/thinking.*output/i);
		fireEvent.click(container.querySelector("[data-ladder-toggle]")!);
		expect(container.querySelector("[data-ladder-arrow='thinking']")).not.toBeNull();
		expect(container.querySelector("[data-ladder-arrow='output']")).not.toBeNull();
		expect(container.querySelector("[data-ladder-thinking]")?.textContent).toContain("18");
		expect(container.querySelector("[data-ladder-output]")?.textContent).toContain("2");
	});
});
