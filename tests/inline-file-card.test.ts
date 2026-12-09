// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { createInlineFileCard, inlineFileAttachmentIds, insertInlineFileAtRange } from "../src/client/inline-file-card";
import { richNoteHtmlHasPersistableContent, sanitizeRichNoteHtml } from "../src/client/App";
import { noteToPlainText } from "../src/shared/note";

describe("inline Office cards", () => {
  it("inserts at the chosen line without losing adjacent text", () => {
    const editor = document.createElement("div"); editor.innerHTML = '<div>上行</div><div>前文后文</div><div>下行</div>';
    const line = editor.children[1]; const range = document.createRange(); range.setStart(line.firstChild!, 2); range.collapse(true);
    const caret = insertInlineFileAtRange(range, { id: 'document-1', originalName: '资料.docx', size: 1000 });
    expect(line.querySelector('[data-inline-file-id]')).not.toBeNull();
    expect(line.firstChild?.textContent).toBe('前文');
    expect(line.lastChild?.textContent).toBe('后文');
    expect(caret.startContainer.previousSibling).toBe(line.querySelector('[data-inline-file-id]'));
    const saved = sanitizeRichNoteHtml(editor.innerHTML);
    expect(saved).toContain('download="资料.docx"');
    expect(inlineFileAttachmentIds('richhtml:' + saved)).toEqual(['document-1']);
    expect(sanitizeRichNoteHtml(saved)).toBe(saved);
  });
  it("rebuilds links and card content, removing injected markup", () => {
    const saved = sanitizeRichNoteHtml('<span data-inline-file-id="file-1" data-file-name="报告.docx" data-file-size="1024" onclick="evil()"><a href="javascript:evil()">evil</a><img src="https://evil/x"><script>evil()</script></span>');
    expect(saved).toContain('href="/api/v1/attachments/file-1"');
    expect(saved).not.toContain('evil');
    expect(saved).not.toContain('<script');
    expect(saved).toContain('contenteditable="false"');
  });
  it("upgrades an old PDF link to a named card while retaining its preview action", () => {
    const saved = sanitizeRichNoteHtml('<span data-inline-file-id="pdf-1" data-file-name="报告.PDF" data-file-size="2048"><a href="javascript:evil()">bad</a></span>');
    expect(saved).toContain('data-file-kind="pdf"');
    expect(saved).toContain('href="/?pdf=pdf-1"');
    const link = new DOMParser().parseFromString(saved, "text/html").querySelector("a")!;
    expect(link.title).toContain('报告.PDF');
    expect(link.querySelector('[data-file-card-name]')?.textContent).toBe('报告.PDF');
    expect(link.querySelector('[data-file-card-meta]')?.textContent).toBe('PDF · 2 KB');
    expect(link.target).toBe('_blank');
    expect(link.hasAttribute('download')).toBe(false);
    expect(noteToPlainText('richhtml:' + saved)).toContain('报告.PDF');
    expect(richNoteHtmlHasPersistableContent(saved)).toBe(true);
    expect(saved).toContain('data-delete-attachment-id="pdf-1"');
    expect(saved).toContain('data-file-card-icon');
    expect(saved).not.toContain('evil');
    expect(inlineFileAttachmentIds('richhtml:' + saved)).toEqual(['pdf-1']);
    expect(sanitizeRichNoteHtml(saved)).toBe(saved);
  });
  it("rejects unsafe ids and invalid metadata", () => {
    for (const attrs of ['data-inline-file-id="../x" data-file-size="10"', 'data-inline-file-id="x" data-file-size="-1"']) {
      expect(sanitizeRichNoteHtml(`<span ${attrs} data-file-name="文件.docx">bad</span>`)).toBe('');
    }
  });
  it("uses an Excel card and escapes a literal filename", () => {
    const card = createInlineFileCard(document, { id: 'excel-1', originalName: '<预算>.xlsx', size: 2048 });
    expect(card.dataset.fileKind).toBe('excel');
    expect(card.querySelector('[data-file-card-icon]')?.textContent).toBe('X');
    expect(card.querySelector('[data-file-card-name]')?.textContent).toBe('<预算>.xlsx');
    expect(card.querySelector('预算')).toBeNull();
  });
});
