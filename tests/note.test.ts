import { describe, expect, it } from "vitest";
import { RICH_NOTE_PREFIX, noteToPlainText, splitMarkdownBoldText } from "../src/shared/note";

describe("rich task notes", () => {
  it("keeps existing plain-text notes unchanged", () => {
    expect(noteToPlainText("第一行\n第二行")).toBe("第一行\n第二行");
  });

  it("converts stored rich notes to readable text", () => {
    const note = `${RICH_NOTE_PREFIX}<h2>标题</h2><div><strong>重点</strong></div><ul><li>事项</li></ul>`;
    expect(noteToPlainText(note)).toBe("标题\n重点\n• 事项");
  });

  it("keeps text separated around horizontal rules", () => {
    const note = `${RICH_NOTE_PREFIX}<div>before</div><hr><div>after</div>`;
    expect(noteToPlainText(note)).toBe("before\n\nafter");
  });

  it("recognizes text wrapped by double asterisks as bold", () => {
    expect(splitMarkdownBoldText("前面 **3点到4点** 后面 **重点**")).toEqual([
      { text: "前面 ", strong: false },
      { text: "3点到4点", strong: true },
      { text: " 后面 ", strong: false },
      { text: "重点", strong: true }
    ]);
  });

  it("leaves unmatched asterisks unchanged", () => {
    expect(splitMarkdownBoldText("**还没写完")).toEqual([{ text: "**还没写完", strong: false }]);
  });
});
