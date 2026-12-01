import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  backgroundAnsi,
  CURSOR_MARKER,
  mixColors,
  parseColor,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import { ModalEditor } from "../index.js";
import type { Mode } from "../types.js";
import {
  applyVisualSelectionHighlight,
  buildVisualSelectionStyle,
  REVERSE_VIDEO_SELECTION,
  type VisualSelectionStyle,
} from "../visual-render.js";
import {
  sendKeys,
  setInternalCursor,
  stubKeybindings,
  stubTheme,
  stubTui,
} from "./harness.js";

const STYLE: VisualSelectionStyle = { start: "<s>", end: "</s>" };

function plain(line: string): string {
  return stripTerminalSequences(line).replaceAll("</s><s>", "");
}

function createStyledEditor(
  text: string,
  keys: string[],
  style: VisualSelectionStyle = STYLE,
): ModalEditor {
  const editor = new ModalEditor(stubTui, stubTheme, stubKeybindings, {
    visualSelectionStyle: style,
  });
  for (const char of text) editor.handleInput(char);
  editor.handleInput("\x1b");
  setInternalCursor(editor, 0);
  sendKeys(editor, keys);
  return editor;
}

function assertMode(editor: ModalEditor, mode: Mode): void {
  assert.equal(editor.getMode(), mode);
}

describe("visual selection rendering", () => {
  it("highlights a character-wise selection", () => {
    const editor = createStyledEditor("hello", ["v", "l", "l"]);
    assertMode(editor, "visual");

    const line = plain(editor.render(20)[1] ?? "");

    assert.ok(line.startsWith("<s>hel</s>lo"));
  });

  it("highlights a backward selection between the ordered ends", () => {
    const editor = createStyledEditor("hello", ["3", "l", "v", "h", "h"]);
    assertMode(editor, "visual");

    const line = plain(editor.render(20)[1] ?? "");

    assert.ok(line.startsWith("h<s>ell</s>o"));
  });

  it("marks the selected line break on a multi-line selection", () => {
    const editor = createStyledEditor("abc\ndef", ["v", "j", "l"]);
    assertMode(editor, "visual");

    const lines = editor.render(20).map(plain);

    assert.ok(lines[1]?.startsWith("<s>abc </s>"));
    assert.ok(lines[2]?.startsWith("<s>de</s>"));
  });

  it("highlights every line in a line-wise selection", () => {
    const editor = createStyledEditor("abc\ndef", ["V", "j"]);
    assertMode(editor, "visual-line");

    const lines = editor.render(20).map(plain);

    assert.ok(lines[1]?.startsWith("<s>abc </s>"));
    assert.ok(lines[2]?.startsWith("<s>def</s>"));
  });

  it("highlights an empty line selected line-wise", () => {
    const editor = new ModalEditor(stubTui, stubTheme, stubKeybindings, {
      visualSelectionStyle: STYLE,
    });
    for (const char of "a\n\nb") editor.handleInput(char);
    editor.handleInput("\x1b");
    setInternalCursor(editor, 0, 1);
    sendKeys(editor, ["V"]);
    assertMode(editor, "visual-line");

    const lines = editor.render(20).map(plain);

    assert.ok(lines[2]?.startsWith("<s> "));
  });

  it("keeps the highlight on every wrapped row", () => {
    const editor = createStyledEditor("abcdefghij", ["v", "9", "l"]);
    assertMode(editor, "visual");

    const lines = editor.render(8).map(plain);

    assert.ok(lines[1]?.startsWith("<s>"));
    assert.ok(lines[2]?.startsWith("<s>"));
  });

  it("keeps a wide grapheme whole inside the highlight", () => {
    const editor = new ModalEditor(stubTui, stubTheme, stubKeybindings, {
      visualSelectionStyle: STYLE,
    });
    for (const char of "a\u{1F600}b") editor.handleInput(char);
    editor.handleInput("\x1b");
    setInternalCursor(editor, 1);
    sendKeys(editor, ["v"]);

    const line = plain(editor.render(20)[1] ?? "");

    assert.ok(line.startsWith("a<s>\u{1F600}</s>b"));
  });

  it("stops highlighting when visual mode ends", () => {
    const editor = createStyledEditor("hello", ["v", "l", "l", "\x1b"]);
    assertMode(editor, "normal");

    const line = plain(editor.render(20)[1] ?? "");

    assert.equal(line.includes("<s>"), false);
  });

  it("defaults to reverse video when no style is supplied", () => {
    const editor = createStyledEditor("hello", ["v", "l"], {
      start: "\x1b[7m",
      end: "\x1b[27m",
    });

    assert.ok((editor.render(20)[1] ?? "").includes("\x1b[7m"));
  });
});

describe("visual selection ANSI and fake-cursor preservation", () => {
  const FAKE_CURSOR_START = "\x1b_pi:fc\x07";
  const FAKE_CURSOR_END = "\x1b_pi:/fc\x07";
  const BG_STYLE: VisualSelectionStyle = {
    start: "\x1b[48;5;4m",
    end: "\x1b[49m",
  };
  const FOCUSED_FAKE_CURSOR = new RegExp(
    `(${CURSOR_MARKER})${FAKE_CURSOR_START}(.*?)(?:${FAKE_CURSOR_END}|$)`,
    "s",
  );

  function resolveFakeCursors(
    line: string,
    showHardwareCursor: boolean,
  ): string {
    if (!line.includes(FAKE_CURSOR_START)) return line;
    const resolved = showHardwareCursor
      ? line.replace(FOCUSED_FAKE_CURSOR, "$1$2")
      : line;
    return resolved
      .replaceAll(FAKE_CURSOR_START, "\x1b[7m")
      .replaceAll(FAKE_CURSOR_END, "\x1b[27m");
  }

  function highlightSingleRow(
    renderedRow: string,
    logicalText: string,
    startCol: number,
    endCol: number,
    style: VisualSelectionStyle = BG_STYLE,
    paddingX = 1,
  ): string {
    const rows = ["─".repeat(20), renderedRow, "─".repeat(20)];
    applyVisualSelectionHighlight(
      rows,
      [logicalText],
      [{ logicalLine: 0, startCol: 0, length: logicalText.length }],
      { scrollOffset: 0, visibleLineCount: 1, paddingX },
      [{ line: 0, startCol, endCol, includesNewline: false }],
      style,
    );
    return rows[1] ?? "";
  }

  it("does not duplicate fake-cursor markers or leak reverse video on single-cell selection", () => {
    const row = ` he${CURSOR_MARKER}${FAKE_CURSOR_START}l${FAKE_CURSOR_END}lo world        `;
    const painted = highlightSingleRow(row, "hello world", 2, 3);

    assert.equal(painted.split(CURSOR_MARKER).length - 1, 1);
    assert.equal(painted.split(FAKE_CURSOR_START).length - 1, 1);
    assert.equal(painted.split(FAKE_CURSOR_END).length - 1, 1);
    assert.equal(
      resolveFakeCursors(painted, true),
      ` he${CURSOR_MARKER}\x1b[48;5;4ml\x1b[49mlo world        `,
    );
    assert.equal(
      resolveFakeCursors(painted, false),
      ` he${CURSOR_MARKER}\x1b[7m\x1b[48;5;4ml\x1b[49m\x1b[27mlo world        `,
    );
  });

  it("keeps fake-cursor markers intact when the cursor is at either end of the selection", () => {
    const forwardRow = ` hel${CURSOR_MARKER}${FAKE_CURSOR_START}l${FAKE_CURSOR_END}o world        `;
    const forwardPainted = highlightSingleRow(forwardRow, "hello world", 2, 4);
    assert.equal(
      resolveFakeCursors(forwardPainted, true),
      ` he\x1b[48;5;4ml${CURSOR_MARKER}l\x1b[49mo world        `,
    );

    const backwardRow = ` h${CURSOR_MARKER}${FAKE_CURSOR_START}e${FAKE_CURSOR_END}llo world        `;
    const backwardPainted = highlightSingleRow(
      backwardRow,
      "hello world",
      1,
      3,
    );
    assert.equal(
      resolveFakeCursors(backwardPainted, true),
      ` h${CURSOR_MARKER}\x1b[48;5;4mel\x1b[49mlo world        `,
    );
  });

  it("preserves trailing fake-cursor closing marker at the right edge of the row", () => {
    const row = `hell${CURSOR_MARKER}${FAKE_CURSOR_START}o${FAKE_CURSOR_END}`;
    const painted = highlightSingleRow(row, "hello", 4, 5, BG_STYLE, 0);

    assert.equal(painted.endsWith(FAKE_CURSOR_END), true);
    assert.equal(
      resolveFakeCursors(painted, true),
      `hell${CURSOR_MARKER}\x1b[48;5;4mo\x1b[49m`,
    );
    assert.equal(
      resolveFakeCursors(painted, false),
      `hell${CURSOR_MARKER}\x1b[7m\x1b[48;5;4mo\x1b[49m\x1b[27m`,
    );
  });

  it("reopens reverse-video selection after a fake cursor inside the span", () => {
    const row = ` h${CURSOR_MARKER}${FAKE_CURSOR_START}e${FAKE_CURSOR_END}llo`;
    const painted = highlightSingleRow(
      row,
      "hello",
      1,
      3,
      REVERSE_VIDEO_SELECTION,
    );

    assert.equal(
      resolveFakeCursors(painted, false),
      ` h${CURSOR_MARKER}\x1b[7m\x1b[7me\x1b[27m\x1b[7ml\x1b[27mlo`,
    );
    assert.equal(
      resolveFakeCursors(painted, true),
      ` h${CURSOR_MARKER}\x1b[7me\x1b[7ml\x1b[27mlo`,
    );
  });

  it("keeps highlighting across a legacy software-cursor reset without duplicating codes", () => {
    const row = ` h${CURSOR_MARKER}\x1b[7me\x1b[0mllo`;
    const painted = highlightSingleRow(row, "hello", 1, 3);

    assert.equal(
      painted,
      ` h${CURSOR_MARKER}\x1b[7m\x1b[48;5;4me\x1b[49m\x1b[0m\x1b[48;5;4ml\x1b[49mlo`,
    );
  });
});

describe("visual selection style resolution", () => {
  it("blends selectedBg toward accent when concrete theme colors are available", () => {
    const selectedBg = parseColor("#213b49");
    const accent = parseColor("#a798d7");
    const style = buildVisualSelectionStyle({
      colors: { selectedBg, accent },
      getColorMode: () => "truecolor",
      getBgAnsi: () => "\x1b[48;2;33;59;73m",
    });

    assert.deepEqual(style, {
      start: backgroundAnsi(mixColors(selectedBg, accent, 0.5), "truecolor"),
      end: "\x1b[49m",
    });
  });

  it("uses the theme's selection background", () => {
    const style = buildVisualSelectionStyle({
      getBgAnsi: (token) => (token === "selectedBg" ? "\x1b[48;5;4m" : ""),
    });

    assert.deepEqual(style, { start: "\x1b[48;5;4m", end: "\x1b[49m" });
  });

  it("falls back to reverse video for a partial theme", () => {
    const style = buildVisualSelectionStyle({
      getBgAnsi: () => {
        throw new Error("unknown token");
      },
    });

    assert.deepEqual(style, REVERSE_VIDEO_SELECTION);
  });

  it("falls back to reverse video for a terminal-default background", () => {
    const style = buildVisualSelectionStyle({
      getBgAnsi: () => "\x1b[49m",
    });

    assert.deepEqual(style, REVERSE_VIDEO_SELECTION);
  });
});
