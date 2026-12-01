import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  clampVisualPosition,
  compareVisualPositions,
  getInclusiveEndColumn,
  getVisualLineRange,
  getVisualLineSelections,
  isVisualMode,
  orderVisualEndpoints,
} from "../visual.js";

describe("isVisualMode", () => {
  it("recognises both visual modes", () => {
    assert.equal(isVisualMode("visual"), true);
    assert.equal(isVisualMode("visual-line"), true);
    assert.equal(isVisualMode("normal"), false);
    assert.equal(isVisualMode("insert"), false);
  });
});

describe("compareVisualPositions", () => {
  it("orders by line first, then column", () => {
    assert.ok(
      compareVisualPositions({ line: 0, col: 9 }, { line: 1, col: 0 }) < 0,
    );
    assert.ok(
      compareVisualPositions({ line: 1, col: 0 }, { line: 0, col: 9 }) > 0,
    );
    assert.ok(
      compareVisualPositions({ line: 2, col: 1 }, { line: 2, col: 3 }) < 0,
    );
    assert.equal(
      compareVisualPositions({ line: 2, col: 3 }, { line: 2, col: 3 }),
      0,
    );
  });
});

describe("orderVisualEndpoints", () => {
  it("keeps a forward selection in place", () => {
    assert.deepEqual(
      orderVisualEndpoints({ line: 0, col: 1 }, { line: 0, col: 4 }),
      { start: { line: 0, col: 1 }, end: { line: 0, col: 4 } },
    );
  });

  it("swaps a backward selection", () => {
    assert.deepEqual(
      orderVisualEndpoints({ line: 2, col: 0 }, { line: 1, col: 5 }),
      { start: { line: 1, col: 5 }, end: { line: 2, col: 0 } },
    );
  });

  it("treats the anchor as the start when both ends coincide", () => {
    const anchor = { line: 1, col: 1 };
    const cursor = { line: 1, col: 1 };
    assert.equal(orderVisualEndpoints(anchor, cursor).start, anchor);
  });
});

describe("getVisualLineRange", () => {
  it("normalises the line range in both directions", () => {
    assert.deepEqual(
      getVisualLineRange({ line: 0, col: 3 }, { line: 2, col: 0 }),
      { startLine: 0, endLine: 2 },
    );
    assert.deepEqual(
      getVisualLineRange({ line: 2, col: 0 }, { line: 0, col: 3 }),
      { startLine: 0, endLine: 2 },
    );
  });

  it("collapses a single-line selection", () => {
    assert.deepEqual(
      getVisualLineRange({ line: 1, col: 0 }, { line: 1, col: 9 }),
      {
        startLine: 1,
        endLine: 1,
      },
    );
  });
});

describe("getInclusiveEndColumn", () => {
  it("includes the whole grapheme under the end of the selection", () => {
    assert.equal(getInclusiveEndColumn("abc", 1), 2);
  });

  it("takes an entire emoji cluster", () => {
    assert.equal(getInclusiveEndColumn("a\u{1F600}b", 1), 3);
  });

  it("returns the line length at or past the end of the line", () => {
    assert.equal(getInclusiveEndColumn("abc", 3), 3);
    assert.equal(getInclusiveEndColumn("abc", 99), 3);
  });

  it("returns zero on an empty line", () => {
    assert.equal(getInclusiveEndColumn("", 0), 0);
  });
});

describe("clampVisualPosition", () => {
  it("leaves an in-bounds position untouched", () => {
    assert.deepEqual(clampVisualPosition({ line: 1, col: 2 }, ["abc", "def"]), {
      line: 1,
      col: 2,
    });
  });

  it("clamps a stale anchor back into the buffer", () => {
    assert.deepEqual(clampVisualPosition({ line: 9, col: 9 }, ["abc"]), {
      line: 0,
      col: 3,
    });
    assert.deepEqual(clampVisualPosition({ line: -1, col: -1 }, ["abc"]), {
      line: 0,
      col: 0,
    });
  });
});

describe("getVisualLineSelections", () => {
  it("keeps a character-wise selection on one line inclusive", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual",
        ["hello"],
        { line: 0, col: 1 },
        { line: 0, col: 3 },
      ),
      [
        {
          line: 0,
          startCol: 1,
          endCol: 4,
          includesNewline: false,
        },
      ],
    );
  });

  it("orders a backward character-wise selection", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual",
        ["hello"],
        { line: 0, col: 4 },
        { line: 0, col: 1 },
      ),
      [
        {
          line: 0,
          startCol: 1,
          endCol: 5,
          includesNewline: false,
        },
      ],
    );
  });

  it("splits a character-wise selection across lines", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual",
        ["abc", "def", "ghi"],
        { line: 0, col: 1 },
        { line: 1, col: 1 },
      ),
      [
        {
          line: 0,
          startCol: 1,
          endCol: 3,
          includesNewline: true,
        },
        {
          line: 1,
          startCol: 0,
          endCol: 2,
          includesNewline: false,
        },
      ],
    );
  });

  it("marks the line break when the selection ends at EOL", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual",
        ["abc", "def"],
        { line: 0, col: 0 },
        { line: 0, col: 3 },
      ),
      [
        {
          line: 0,
          startCol: 0,
          endCol: 3,
          includesNewline: true,
        },
      ],
    );
  });

  it("omits the line break on the last buffer line", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual",
        ["abc", "def"],
        { line: 1, col: 0 },
        { line: 1, col: 9 },
      ),
      [
        {
          line: 1,
          startCol: 0,
          endCol: 3,
          includesNewline: false,
        },
      ],
    );
  });

  it("includes an emoji grapheme at the selection end", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual",
        ["a\u{1F600}b"],
        { line: 0, col: 1 },
        { line: 0, col: 1 },
      ),
      [
        {
          line: 0,
          startCol: 1,
          endCol: 3,
          includesNewline: false,
        },
      ],
    );
  });

  it("selects whole lines and their breaks in line-wise mode", () => {
    assert.deepEqual(
      getVisualLineSelections(
        "visual-line",
        ["abc", "def", "ghi"],
        { line: 0, col: 2 },
        { line: 1, col: 0 },
      ),
      [
        {
          line: 0,
          startCol: 0,
          endCol: 3,
          includesNewline: true,
        },
        {
          line: 1,
          startCol: 0,
          endCol: 3,
          includesNewline: true,
        },
      ],
    );
  });
});
