// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { normalizeNoteClipboardHtml } from "../src/client/rich-note-clipboard";
import { sanitizeRichNoteHtml } from "../src/client/App";

const pasteHtml = (html: string) => sanitizeRichNoteHtml(normalizeNoteClipboardHtml(html));
const parse = (html: string) => new DOMParser().parseFromString(html, "text/html").body;

describe("rich note clipboard", () => {
  it("retains report structure, nested lists, numbering, indentation and checked items", () => {
    const html = '<h2>本周汇报</h2><hr><p><b>A1项</b>：工作进展</p><ul><li>本周<ul><li>细节</li></ul></li></ul><ol start="3"><li>下一项</li></ol><div data-indent-level="2">补充</div><div><input type="checkbox" checked>完成</div>';
    const result = parse(pasteHtml(html));
    expect(result.querySelector("h2")?.textContent).toBe("本周汇报");
    expect(result.querySelector("hr")).not.toBeNull();
    expect(result.querySelector("p b")?.textContent).toBe("A1项");
    expect(result.querySelector("ul ul li")?.textContent).toBe("细节");
    expect(result.querySelector("ol")?.start).toBe(3);
    expect(result.querySelector('[data-indent-level="2"]')?.textContent).toBe("补充");
    expect(result.querySelector("input")?.checked).toBe(true);
  });

  it("preserves Chrome's style-only selected text without importing the editor background", () => {
    const result = parse(pasteHtml('<span style="font-weight:700;font-style:italic;text-decoration:underline line-through;background-color:rgb(29,32,37);color:red">重点</span><span style="background-color:rgb(159,181,50)">高亮</span>'));
    for (const tag of ["strong", "em", "u", "s"]) expect(result.querySelector(tag)?.textContent).toBe("重点");
    expect(result.querySelectorAll("[style]")).toHaveLength(1);
    expect(result.querySelector("[style]")?.textContent).toBe("高亮");
  });

  it("removes active HTML, external resources, handlers and pasted file controls", () => {
    const result = pasteHtml('<script>bad()</script><style>body{display:none}</style><iframe src="https://invalid.test"></iframe><svg onload="bad()"></svg><p onclick="bad()">正常</p><img src="https://invalid.test/pixel" onerror="bad()"><span data-inline-file-id="file" data-file-name="资料.pdf" data-file-size="1"><button data-delete-attachment-id="file">删除</button></span>');
    expect(result).toBe("<p>正常</p>资料.pdf");
  });

  it("preserves both highlight colors after saving, reopening and pasting", () => {
    const html = '<span style="background-color:#9fb532">黄色</span><span style="background-color:#5eb27d">绿色</span>';
    for (const saved of [sanitizeRichNoteHtml(html), pasteHtml(html), pasteHtml(sanitizeRichNoteHtml(html))]) {
      const spans = parse(sanitizeRichNoteHtml(saved)).querySelectorAll("span");
      expect(spans[0].style.backgroundColor).toBe("rgb(159, 181, 50)");
      expect(spans[1].style.backgroundColor).toBe("rgb(94, 178, 125)");
    }
  });

  it("does not turn removed highlights or a copied page background into a color", () => {
    const html = '<span style="background-color:transparent">清除</span><span style="background-color:rgba(0,0,0,0)">透明</span>';
    expect(parse(sanitizeRichNoteHtml(html)).querySelectorAll("[style]")).toHaveLength(0);
    expect(parse(pasteHtml(html + '<span style="background-color:rgb(29,32,37)">正文</span>')).querySelectorAll("[style]")).toHaveLength(0);
  });

  it("keeps highlighting when Chrome styles an existing bold or italic element", () => {
    for (const tag of ["b", "strong", "i", "em", "u", "s", "strike", "mark"]) {
      const html = `<${tag} style="background-color:rgb(94,178,125)">重点</${tag}>`;
      expect((parse(sanitizeRichNoteHtml(html)).firstElementChild as HTMLElement).style.backgroundColor).toBe("rgb(94, 178, 125)");
      expect((parse(pasteHtml(html)).firstElementChild as HTMLElement).style.backgroundColor).toBe("rgb(94, 178, 125)");
    }
  });
});
