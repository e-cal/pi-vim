/**
 * Renders a live visual selection onto Pi's editor output.
 *
 * Pi renders logical lines into wrapped rows, then adds padding and cursor
 * styling. This module maps the selection spans back to those rows and applies
 * a style to the selected cells, so the highlight follows wrapping, wide
 * graphemes, and the host's cursor.
 */

import {
  backgroundAnsi,
  type Color,
  mixColors,
  type TerminalColorMode,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { VisualLineSelection } from "./visual.js";

export type VisualSelectionStyle = { start: string; end: string };

export type VisualSelectionTheme = {
  getBgAnsi?: (token: "selectedBg") => string;
  getColorMode?: () => TerminalColorMode;
  colors?: { selectedBg?: Color; accent?: Color };
};

/** Theme-neutral fallback, matching the reverse-video selection common in Vim. */
export const REVERSE_VIDEO_SELECTION: VisualSelectionStyle = {
  start: "\x1b[7m",
  end: "\x1b[27m",
};

/** The host's wrapped-row map uses code unit offsets, like cursor positions. */
export type VisualLayoutLine = {
  logicalLine: number;
  startCol: number;
  length: number;
};

export type VisualViewport = {
  scrollOffset: number;
  visibleLineCount: number;
  paddingX: number;
};

const FULL_RESET = "\x1b[0m";
const SHORT_RESET = "\x1b[m";
const FAKE_CURSOR_END = "\x1b_pi:/fc\x07";
const REVERSE_VIDEO_END = "\x1b[27m";

const GRAPHEME_SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/**
 * Choose a higher-contrast selection background by blending the theme's
 * `selectedBg` toward `accent`, falling back to `selectedBg` or reverse video.
 */
export function buildVisualSelectionStyle(
  theme: VisualSelectionTheme | null | undefined,
): VisualSelectionStyle {
  try {
    const selectedBg = theme?.colors?.selectedBg;
    const accent = theme?.colors?.accent;
    if (selectedBg && accent) {
      const mode = theme.getColorMode?.() ?? "truecolor";
      const start = backgroundAnsi(mixColors(selectedBg, accent, 0.5), mode);
      if (start && start !== "\x1b[49m") return { start, end: "\x1b[49m" };
    }
    const start = theme?.getBgAnsi?.("selectedBg");
    if (start && start !== "\x1b[49m") return { start, end: "\x1b[49m" };
  } catch {
    // A partial theme may not define selectedBg; reverse video still works.
  }
  return REVERSE_VIDEO_SELECTION;
}

/** Length of a CSI, OSC, or APC escape sequence at `start`, or 0 if none. */
function escapeSequenceLength(line: string, start: number): number {
  if (start >= line.length || line.charCodeAt(start) !== 0x1b) return 0;
  const next = line[start + 1];

  if (next === "[") {
    for (let i = start + 2; i < line.length; i++) {
      const code = line.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) return i + 1 - start;
      if (code < 0x20 || code > 0x3f) return 0;
    }
    return 0;
  }

  if (next === "]" || next === "_") {
    for (let i = start + 2; i < line.length; i++) {
      const code = line.charCodeAt(i);
      if (code === 0x07) return i + 1 - start;
      if (code === 0x1b && line[i + 1] === "\\") return i + 2 - start;
    }
    return 0;
  }

  return 0;
}

function graphemeWidth(segment: string): number {
  if (segment.length === 1) {
    const code = segment.charCodeAt(0);
    if (code >= 0x20 && code <= 0x7e) return 1;
  }
  return visibleWidth(segment);
}

/**
 * Wrap columns `[startCol, startCol + length)` in a single pass so zero-width
 * cursor markers and fake-cursor APC wrappers are preserved once in place
 * instead of being replayed across slice boundaries.
 */
function highlightColumns(
  line: string,
  startCol: number,
  length: number,
  style: VisualSelectionStyle,
): string {
  if (length <= 0) return line;
  const start = Math.max(0, startCol);
  const end = start + length;

  let out = "";
  let col = 0;
  let inHighlight = false;
  let i = 0;

  while (i < line.length) {
    const escLen = escapeSequenceLength(line, i);
    if (escLen > 0) {
      const code = line.slice(i, i + escLen);
      if (inHighlight) {
        if (code === FULL_RESET || code === SHORT_RESET) {
          out += style.end + code + style.start;
        } else if (
          code === style.end ||
          (code === FAKE_CURSOR_END && style.end === REVERSE_VIDEO_END)
        ) {
          out += code + style.start;
        } else {
          out += code;
        }
      } else {
        out += code;
      }
      i += escLen;
      continue;
    }

    let textEnd = i;
    while (textEnd < line.length && escapeSequenceLength(line, textEnd) === 0) {
      textEnd++;
    }

    const chunk = line.slice(i, textEnd);
    const segments = GRAPHEME_SEGMENTER
      ? GRAPHEME_SEGMENTER.segment(chunk)
      : Array.from(chunk, (segment) => ({ segment }));

    for (const { segment } of segments) {
      const w = graphemeWidth(segment);
      if (w > 0 && col >= start && col < end) {
        if (!inHighlight) {
          out += style.start;
          inHighlight = true;
        }
        out += segment;
        col += w;
        if (col >= end) {
          out += style.end;
          inHighlight = false;
        }
      } else {
        out += segment;
        col += w;
      }
    }

    i = textEnd;
  }

  if (inHighlight) out += style.end;
  return out;
}

/** Apply selection styling to the visible rows of an already-rendered editor. */
export function applyVisualSelectionHighlight(
  renderedLines: string[],
  logicalLines: readonly string[],
  layout: readonly VisualLayoutLine[],
  viewport: VisualViewport,
  selections: readonly VisualLineSelection[],
  style: VisualSelectionStyle,
): void {
  if (selections.length === 0) return;

  const selectionsByLine = new Map<number, VisualLineSelection[]>();
  for (const selection of selections) {
    const lineSelections = selectionsByLine.get(selection.line);
    if (lineSelections) lineSelections.push(selection);
    else selectionsByLine.set(selection.line, [selection]);
  }

  for (let row = 0; row < viewport.visibleLineCount; row++) {
    const visual = layout[viewport.scrollOffset + row];
    if (!visual) continue;
    const lineSelections = selectionsByLine.get(visual.logicalLine);
    if (!lineSelections) continue;

    const index = row + 1;
    const rendered = renderedLines[index];
    if (rendered === undefined) continue;

    const text = logicalLines[visual.logicalLine] ?? "";
    const visualEnd = visual.startCol + visual.length;
    const endsLogicalLine = visualEnd === text.length;
    let line = rendered;

    for (const selection of lineSelections) {
      const start = Math.max(selection.startCol, visual.startCol);
      const end = Math.min(selection.endCol, visualEnd);
      if (end < start) continue;

      const column =
        viewport.paddingX + visibleWidth(text.slice(visual.startCol, start));
      let width = visibleWidth(text.slice(start, end));
      // Mark the selected line break with one cell past the line content. An
      // empty line still shows that cell, so a line-wise selection is visible.
      if (selection.includesNewline && endsLogicalLine) width += 1;

      line = highlightColumns(line, column, width, style);
    }

    renderedLines[index] = line;
  }
}
