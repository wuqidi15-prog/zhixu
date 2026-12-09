// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  convertTypedOrderedListAtSelection,
  handleChecklistEnterAtSelection,
  handleListBackspaceAtSelection,
  indentListItemAtSelection,
  indentRichNoteAtSelection,
  insertListOnContinuationLineAtSelection,
  insertOrderedListBeforeFollowingAtSelection,
  richNoteListStateAtSelection,
  toggleChecklistAtSelection,
  toggleListAtSelection
} from "../src/client/rich-note-input";

afterEach(() => {
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

function placeCaret(textNode: Text, offset: number): Selection {
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(textNode, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

function selectText(start: Text, startOffset: number, end: Text, endOffset: number): Selection {
  const selection = window.getSelection()!;
  const range = document.createRange();
  range.setStart(start, startOffset);
  range.setEnd(end, endOffset);
  selection.removeAllRanges();
  selection.addRange(range);
  return selection;
}

describe("rich note ordered-list shortcut", () => {
  it.each(['<div>1. </div>', '<p><b>1.</b> </p>', '1. <br>'])("joins a new prefix to the following numbered list: %s", line => {
    const editor = document.createElement('div');
    editor.innerHTML = `${line}<ol start="1"><li><b>A1项</b><ul><li>细节</li></ul></li><li>后续</li></ol>`;
    document.body.append(editor);
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let text: Text | null = null;
    while (walker.nextNode()) if (walker.currentNode.textContent?.endsWith(' ')) { text = walker.currentNode as Text; break; }
    const selection = placeCaret(text!, text!.length);
    expect(convertTypedOrderedListAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelectorAll('ol')).toHaveLength(1);
    expect(editor.querySelectorAll('ol > li')).toHaveLength(3);
    expect(editor.querySelector('ol')?.start).toBe(1);
    expect(editor.querySelector('ol > li:nth-child(2) b')?.textContent).toBe('A1项');
    expect(editor.querySelector('ul > li')?.textContent).toBe('细节');
    expect(selection.anchorNode).toBe(editor.querySelector('ol > li'));
  });
  it("leaves a deliberately separated list alone", () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<div>1. </div><div><br></div><ol start="1"><li>单独列表</li></ol>';
    document.body.append(editor);
    expect(convertTypedOrderedListAtSelection(editor, placeCaret(editor.firstElementChild!.firstChild as Text, 3))).toBe(true);
    expect(editor.querySelectorAll('ol')).toHaveLength(2);
  });
  it("uses the typed starting number when joining the next list", () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<div>5. </div><ol start="1"><li>后续</li></ol>';
    document.body.append(editor);
    expect(convertTypedOrderedListAtSelection(editor, placeCaret(editor.firstElementChild!.firstChild as Text, 3))).toBe(true);
    expect(editor.querySelectorAll('ol')).toHaveLength(1);
    expect(editor.querySelector('ol')?.start).toBe(5);
    expect(editor.querySelectorAll('ol > li')).toHaveLength(2);
  });
  it.each([
    '<div>1. <br></div>',
    '<p><b>1.</b><span> </span><br></p>',
    '标题<br>1. <br>下一行',
    '<div>标题<br><span>1. </span><br>下一行</div>'
  ])("converts logical lines with inline formatting and BR placeholders: %s", (html) => {
    const editor = document.createElement("div"); editor.innerHTML = html; document.body.append(editor);
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let text: Text | null = null;
    while (walker.nextNode()) if (walker.currentNode.textContent?.endsWith(" ")) { text = walker.currentNode as Text; break; }
    expect(convertTypedOrderedListAtSelection(editor, placeCaret(text!, text!.length))).toBe(true);
    expect(editor.querySelector("ol > li")?.innerHTML).toBe("<br>");
    expect(editor.textContent).toBe(html.includes("标题") ? "标题下一行" : "");
  });

  it("preserves inline formatting, attachments and surrounding blocks", () => {
    const editor = document.createElement("div");
    editor.innerHTML = '<div>前文</div><p><b>1.</b><span> </span><em>正文</em><img data-attachment-id="test"></p><div>后文</div>';
    document.body.append(editor);
    const text = editor.querySelector("span")!.firstChild as Text;
    expect(convertTypedOrderedListAtSelection(editor, placeCaret(text, 1))).toBe(true);
    expect(editor.querySelector("li em")?.textContent).toBe("正文");
    expect(editor.querySelector("li img")?.getAttribute("data-attachment-id")).toBe("test");
    expect(editor.textContent).toBe("前文正文后文");
    expect(editor.querySelector("p ol")).toBeNull();
  });

  it.each(['<ol><li>1. </li></ol>', '<div>前文<span>1. </span></div>', '<div><input type="checkbox">1. </div>', '<div><img>1. </div>', '<div>3.14 </div>'])("does not autoformat existing lists, checklists or body text: %s", html => {
    const editor = document.createElement("div"); editor.innerHTML = html; document.body.append(editor);
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let text: Text | null = null; while (walker.nextNode()) text = walker.currentNode as Text;
    expect(convertTypedOrderedListAtSelection(editor, placeCaret(text!, text!.length))).toBe(false);
    expect(editor.innerHTML).toBe(html);
  });
  it("turns a leading '1. ' into an ordered list", () => {
    const editor = document.createElement("div");
    const textNode = document.createTextNode("1. ");
    editor.appendChild(textNode);
    document.body.appendChild(editor);

    expect(convertTypedOrderedListAtSelection(editor, placeCaret(textNode, 3))).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li><br></li></ol>");
    expect((window.getSelection()?.anchorNode as HTMLElement)?.tagName).toBe("LI");
  });

  it("keeps text after the shortcut and places the caret before it", () => {
    const editor = document.createElement("div");
    const line = document.createElement("div");
    const textNode = document.createTextNode("1. 后续内容");
    line.appendChild(textNode);
    editor.appendChild(line);
    document.body.appendChild(editor);

    expect(convertTypedOrderedListAtSelection(editor, placeCaret(textNode, 3))).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li>后续内容</li></ol>");
    expect(window.getSelection()?.anchorOffset).toBe(0);
  });

  it("starts the blue ordered list from any typed number", () => {
    const editor = document.createElement("div");
    const textNode = document.createTextNode("10. ");
    editor.appendChild(textNode);
    document.body.appendChild(editor);

    expect(convertTypedOrderedListAtSelection(editor, placeCaret(textNode, 4))).toBe(true);
    expect(editor.innerHTML).toBe('<ol start="10"><li><br></li></ol>');
  });

  it("does not convert a number that is not at the start of the line", () => {
    const editor = document.createElement("div");
    const textNode = document.createTextNode("说明 1. ");
    editor.appendChild(textNode);
    document.body.appendChild(editor);

    expect(convertTypedOrderedListAtSelection(editor, placeCaret(textNode, textNode.length))).toBe(false);
    expect(editor.textContent).toBe("说明 1. ");
  });
});

describe("Backspace at a list marker", () => {
  it.each(['<br>', '<div><br></div>', '<span>\u200b</span>'])("leaves the empty first line unnumbered and restarts the following list: %s", placeholder => {
    const editor = document.createElement("div");
    editor.innerHTML = `<ol><li>${placeholder}</li><li><b>A1项：</b>正文</li></ol>`;
    document.body.append(editor);
    const item = editor.querySelector('li')!;
    const selection = window.getSelection()!;
    const range = document.createRange(); range.selectNodeContents(item); range.collapse(false);
    selection.removeAllRanges(); selection.addRange(range);
    expect(handleListBackspaceAtSelection(editor, selection)).toBe(true);
    expect(editor.innerHTML).toBe('<div><br></div><ol start="1"><li><b>A1项：</b>正文</li></ol>');
    expect(selection.anchorNode).toBe(editor.firstElementChild);
    expect(selection.anchorOffset).toBe(0);
  });
  it("renumbers following items after an empty item in a custom-start list", () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol start="5"><li>之前</li><li></li><li>之后</li></ol>';
    document.body.append(editor);
    const empty = document.createTextNode(''); editor.querySelectorAll('li')[1].append(empty);
    expect(handleListBackspaceAtSelection(editor, placeCaret(empty, 0))).toBe(true);
    expect(editor.innerHTML).toBe('<ol start="5"><li>之前</li></ol><div><br></div><ol start="6"><li>之后</li></ol>');
  });
  it("intercepts forward Delete only on empty items", () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol><li>正文</li><li><img src="test.png"></li><li></li></ol>';
    document.body.append(editor);
    const before = editor.innerHTML;
    expect(handleListBackspaceAtSelection(editor, placeCaret(editor.querySelector('li')!.firstChild as Text, 0), false, true)).toBe(false);
    const mediaCaret = document.createTextNode(''); editor.querySelectorAll('li')[1].prepend(mediaCaret);
    expect(handleListBackspaceAtSelection(editor, placeCaret(mediaCaret, 0), false, true)).toBe(false);
    expect(editor.innerHTML).toBe(before);
    const empty = document.createTextNode(''); editor.querySelectorAll('li')[2].append(empty);
    expect(handleListBackspaceAtSelection(editor, placeCaret(empty, 0), false, true)).toBe(true);
    expect(editor.querySelectorAll('li')).toHaveLength(2);
    expect(editor.lastElementChild?.outerHTML).toBe('<div><br></div>');
  });
  it("unlists an empty fourth item without merging into the third", () => {
    const editor = document.createElement("div"); editor.innerHTML = '<ol><li>一</li><li>二</li><li>三</li><li></li></ol><div>次要</div>';
    document.body.append(editor);
    const empty = document.createTextNode(""); editor.querySelectorAll("li")[3].append(empty);
    expect(handleListBackspaceAtSelection(editor, placeCaret(empty, 0))).toBe(true);
    expect(editor.querySelectorAll("li")).toHaveLength(3);
    expect(editor.children[1].tagName).toBe("DIV");
    expect(window.getSelection()?.anchorNode).toBe(editor.children[1]);
    expect(editor.lastElementChild?.textContent).toBe("次要");
  });
  it("splits the list at the current item, retaining its rich content and trailing items", () => {
    const editor = document.createElement("div"); editor.innerHTML = '<ol start="5"><li>之前</li><li><b>当前</b></li><li>之后</li></ol>';
    document.body.append(editor);
    expect(handleListBackspaceAtSelection(editor, placeCaret(editor.querySelector("b")!.firstChild as Text, 0))).toBe(true);
    expect(editor.innerHTML).toBe('<ol start="5"><li>之前</li></ol><div><b>当前</b></div><ol start="6"><li>之后</li></ol>');
  });
  it("continues at three after unlisting a paragraph before an adjacent list fixed at five", () => {
    const editor = document.createElement("div");
    editor.innerHTML = '<ol><li data-indent-level="1">准备</li><li data-indent-level="1">目录校对</li><li data-indent-level="1"><b>样稿</b></li></ol><!--EndFragment-->\n<ol start="5"><li data-indent-level="1">封面图</li><li data-indent-level="1"><span style="background-color:rgb(218,105,105)">进度</span></li><li data-indent-level="1">成果</li></ol><hr><ol start="10"><li>另一个列表</li></ol>';
    document.body.append(editor);
    expect(handleListBackspaceAtSelection(editor, placeCaret(editor.querySelector("b")!.firstChild as Text, 0))).toBe(true);
    expect(Array.from(editor.querySelectorAll("ol")).map(list => list.start)).toEqual([1, 3, 10]);
    expect(editor.querySelector("div")!.outerHTML).toBe('<div data-indent-level="1"><b>样稿</b></div>');
    expect(editor.querySelectorAll("li")).toHaveLength(6);
    expect(editor.querySelector("span")?.style.backgroundColor).toBe("rgb(218, 105, 105)");
    expect(window.getSelection()?.anchorNode).toBe(editor.querySelector("div"));
  });
  it("updates each adjacent continuation, counting only top-level items", () => {
    const editor = document.createElement("div");
    editor.innerHTML = '<ol start="5"><li>保留<ol><li>子项</li></ol></li><li>取消编号</li><li>后项</li></ol><ol start="9"><li>续一</li><li>续二</li></ol><ol start="11"><li>续三</li></ol>';
    document.body.append(editor);
    const item = editor.querySelectorAll(":scope > ol > li")[1];
    expect(handleListBackspaceAtSelection(editor, placeCaret(item.firstChild as Text, 0))).toBe(true);
    expect(Array.from(editor.querySelectorAll(":scope > ol")).map(list => list.start)).toEqual([5, 6, 7, 9]);
    expect(editor.querySelector("ol ol")?.getAttribute("start")).toBeNull();
  });
  it.each([
    '<p>另一节</p><ol start="5"><li>独立</li></ol>',
    '<hr><ol start="5"><li>独立</li></ol>',
    '<ul><li>圆点</li></ul><ol start="5"><li>独立</li></ol>',
    '<ol start="1"><li>重开</li></ol><ol start="5"><li>独立</li></ol>',
    '<ol data-indent-level="1" start="5"><li>独立</li></ol>'
  ])("does not renumber a separate section or nesting level: %s", tail => {
    const editor = document.createElement("div");
    editor.innerHTML = '<ol><li>保留</li><li>取消编号</li></ol>' + tail;
    document.body.append(editor);
    expect(handleListBackspaceAtSelection(editor, placeCaret(editor.querySelectorAll("li")[1].firstChild as Text, 0))).toBe(true);
    expect(editor.lastElementChild?.getAttribute("start")).toBe("5");
  });
  it("removes a nested item's own marker without moving its text into the parent line", () => {
    const editor = document.createElement("div"); editor.innerHTML = '<ul><li>父项<ul><li>子项</li></ul></li></ul>';
    document.body.append(editor);
    expect(handleListBackspaceAtSelection(editor, placeCaret(editor.querySelectorAll("li")[1].firstChild as Text, 0))).toBe(true);
    expect(editor.innerHTML).toBe('<ul><li>父项<div>子项</div></li></ul>');
  });
  it.each(['<br>', '<div><br></div>'])("keeps a paragraph when the caret follows the empty placeholder: %s", html => {
    const editor = document.createElement("div"); editor.innerHTML = `<ol><li>一</li><li>二</li><li>${html}</li></ol>`;
    document.body.append(editor);
    const item = editor.querySelectorAll("li")[2];
    const selection = window.getSelection()!;
    const range = document.createRange(); range.selectNodeContents(item); range.collapse(false);
    selection.removeAllRanges(); selection.addRange(range);
    expect(handleListBackspaceAtSelection(editor, selection)).toBe(true);
    expect(editor.innerHTML).toBe('<ol><li>一</li><li>二</li></ol><div><br></div>');
    expect(selection.anchorNode).toBe(editor.lastElementChild);
    expect(selection.anchorOffset).toBe(0);
  });
  it("does not intercept deletion within text or after a soft line break", () => {
    const editor = document.createElement("div"); editor.innerHTML = '<ol><li>文字<br>后行</li></ol>';
    document.body.append(editor);
    const item = editor.querySelector("li")!;
    expect(handleListBackspaceAtSelection(editor, placeCaret(item.firstChild as Text, 1))).toBe(false);
    expect(handleListBackspaceAtSelection(editor, placeCaret(item.lastChild as Text, 0))).toBe(false);
    expect(handleListBackspaceAtSelection(editor, selectText(item.firstChild as Text, 0, item.firstChild as Text, 1))).toBe(false);
  });
});

describe("rich note toolbar lists", () => {
  it("starts a new numbered item before a list without changing its contents", () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<div><br></div><ol start="1"><li><b>原第一条</b></li><li>原第二条</li></ol>';
    document.body.append(editor);
    const empty = document.createTextNode(''); editor.firstElementChild!.prepend(empty);
    const selection = placeCaret(empty, 0);
    expect(insertOrderedListBeforeFollowingAtSelection(editor, selection)).toBe(true);
    expect(editor.innerHTML).toBe('<ol><li><br></li><li><b>原第一条</b></li><li>原第二条</li></ol>');
    expect(selection.anchorNode).toBe(editor.querySelector('li'));
  });
  it.each(['<div><br></div><div>分隔内容</div><ol><li>列表</li></ol>', '<div><br></div><ul><li>圆点列表</li></ul>', '<div><br></div><ol data-indent-level="1"><li>缩进列表</li></ol>'])("does not join a separated or different list: %s", html => {
    const editor = document.createElement('div'); editor.innerHTML = html; document.body.append(editor);
    const empty = document.createTextNode(''); editor.firstElementChild!.prepend(empty);
    expect(insertOrderedListBeforeFollowingAtSelection(editor, placeCaret(empty, 0))).toBe(false);
    expect(editor.innerHTML).toBe(html);
  });
  it.each(['<div><br></div>', '<p><br></p>', '<div><span><br></span></div>'])("adds a bullet to a continuation without changing its parent number: %s", line => {
    const editor = document.createElement('div');
    editor.innerHTML = `<div>标题</div><div><ol start="5"><li>第一项${line}</li><li>第二项</li><li>第三项</li></ol></div>`;
    document.body.append(editor);
    const block = editor.querySelector('li > div, li > p')!;
    const selection = window.getSelection()!;
    const range = document.createRange(); range.setStart(block, 0); range.collapse(true);
    selection.removeAllRanges(); selection.addRange(range);
    expect(insertListOnContinuationLineAtSelection(editor, selection, 'ul')).toBe(true);
    expect(editor.querySelector('ol')?.getAttribute('start')).toBe('5');
    expect(editor.querySelectorAll('ol > li')).toHaveLength(3);
    expect(editor.querySelector('ol > li')?.innerHTML).toBe('第一项<ul><li><br></li></ul>');
    expect([...editor.querySelectorAll('ol > li')].slice(1).map(item => item.textContent)).toEqual(['第二项', '第三项']);
    expect(selection.anchorNode).toBe(editor.querySelector('ul > li'));
    expect(richNoteListStateAtSelection(editor, selection)).toEqual({ checklist: false, unorderedList: true, orderedList: false });
  });

  it('converts only the BR-delimited continuation and retains the following line', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol><li>第一项<br><b>补充</b><br>后续文字</li><li>第二项</li></ol>';
    document.body.append(editor);
    const selection = placeCaret(editor.querySelector('b')!.firstChild as Text, 1);
    expect(insertListOnContinuationLineAtSelection(editor, selection, 'ul')).toBe(true);
    expect(editor.innerHTML).toBe('<ol><li>第一项<ul><li><b>补充</b></li></ul>后续文字</li><li>第二项</li></ol>');
  });

  it('preserves rich text and an inline attachment on the continuation', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol><li>第一项<div><b>说明</b><span contenteditable="false" data-inline-file-id="file-1">报告.docx</span></div></li><li>第二项</li></ol>';
    document.body.append(editor);
    const selection = placeCaret(editor.querySelector('b')!.firstChild as Text, 0);
    expect(insertListOnContinuationLineAtSelection(editor, selection, 'ul')).toBe(true);
    expect(editor.querySelector('ul > li > b')?.textContent).toBe('说明');
    expect(editor.querySelector('ul [data-inline-file-id]')?.getAttribute('data-inline-file-id')).toBe('file-1');
    expect(editor.querySelectorAll('ol > li')).toHaveLength(2);
  });

  it('leaves first-line list toggles and noncollapsed selections to the existing command', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol><li><div>第一项</div><div>补充</div></li><li>第二项</li></ol>';
    document.body.append(editor);
    const before = editor.innerHTML;
    const lines = editor.querySelectorAll('li > div');
    expect(insertListOnContinuationLineAtSelection(editor, placeCaret(lines[0].firstChild as Text, 1), 'ul')).toBe(false);
    expect(insertListOnContinuationLineAtSelection(editor, selectText(lines[1].firstChild as Text, 0, lines[1].firstChild as Text, 2), 'ul')).toBe(false);
    expect(editor.innerHTML).toBe(before);
  });

  it("turns the current line into a persistent checklist row and toggles it off", () => {
    const editor = document.createElement("div");
    const line = document.createElement("div");
    const textNode = document.createTextNode("事项");
    line.appendChild(textNode);
    editor.appendChild(line);
    document.body.appendChild(editor);
    const selection = placeCaret(textNode, textNode.length);

    expect(toggleChecklistAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(editor.textContent?.trim()).toBe("事项");
    expect(richNoteListStateAtSelection(editor, selection).checklist).toBe(true);

    expect(toggleChecklistAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelector('input[type="checkbox"]')).toBeNull();
    expect(editor.textContent).toBe("事项");
  });

  it("continues a checklist with Enter and exits it from an empty row", () => {
    const editor = document.createElement("div");
    const line = document.createElement("div");
    const textNode = document.createTextNode("事项");
    line.appendChild(textNode);
    editor.appendChild(line);
    document.body.appendChild(editor);
    const selection = placeCaret(textNode, textNode.length);
    toggleChecklistAtSelection(editor, selection);

    expect(handleChecklistEnterAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(handleChecklistEnterAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
    expect(editor.lastElementChild?.innerHTML).toBe("<br>");
  });

  it("creates, identifies and removes a numbered list without execCommand", () => {
    const editor = document.createElement("div");
    const line = document.createElement("div");
    const textNode = document.createTextNode("条目");
    line.appendChild(textNode);
    editor.appendChild(line);
    document.body.appendChild(editor);
    const selection = placeCaret(textNode, textNode.length);

    expect(toggleListAtSelection(editor, selection, "ol")).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li>条目</li></ol>");
    expect(richNoteListStateAtSelection(editor, selection).orderedList).toBe(true);

    expect(toggleListAtSelection(editor, selection, "ol")).toBe(true);
    expect(editor.innerHTML).toBe("<div>条目</div>");
  });
});

describe("rich note list indentation", () => {
  it.each([
    '<li>下周：看50张图<div>待展板排版完成后，填写并复核。<b>补充说明</b></div></li>',
    '<li>下周：看50张图<div><div>待展板排版完成后，填写并复核。<b>补充说明</b></div></div></li>',
    '<li>下周：看50张图<br>待展板排版完成后，填写并复核。<b>补充说明</b></li>',
    '<li><p>下周：看50张图</p><p>待展板排版完成后，填写并复核。<b>补充说明</b></p></li>'
  ])("indents just a list continuation, preserving its parent marker: %s", middle => {
    const editor = document.createElement("div");
    editor.innerHTML = '<ul><li>本周事项</li>' + middle + '<li>下下周事项</li></ul>';
    document.body.append(editor);
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let text: Node | null;
    do { text = walker.nextNode(); } while (text && !text.textContent?.startsWith("待展板"));
    const selection = placeCaret(text as Text, 0);
    const originalText = editor.textContent;
    for (const level of [1, 2]) {
      expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
      expect(editor.querySelectorAll("ul")).toHaveLength(1);
      expect(editor.querySelectorAll("li")).toHaveLength(3);
      expect(editor.querySelectorAll("[data-indent-level]")).toHaveLength(1);
      const indented = editor.querySelector("[data-indent-level]")!;
      expect(indented.tagName).not.toBe("LI");
      expect(indented.textContent).toBe("待展板排版完成后，填写并复核。补充说明");
      expect(indented.getAttribute("data-indent-level")).toBe(String(level));
      expect(editor.textContent).toBe(originalText);
      expect(editor.querySelector("b")?.textContent).toBe("补充说明");
    }
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    const unindented = editor.innerHTML;
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(false);
    expect(editor.innerHTML).toBe(unindented);
    expect(editor.querySelectorAll("[data-indent-level]")).toHaveLength(0);
    expect(editor.textContent).toBe(originalText);
  });

  it("keeps normal list nesting when the caret is in a wrapped first paragraph", () => {
    const editor = document.createElement("div");
    editor.innerHTML = '<ul><li>前项</li><li><div><div>当前项目</div></div><div>续写说明</div></li></ul>';
    document.body.append(editor);
    const text = editor.querySelector("li:nth-child(2) div div")!.firstChild as Text;
    const selection = placeCaret(text, 0);
    expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelector("ul > li > ul > li")?.textContent).toBe("当前项目续写说明");
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(editor.querySelectorAll(":scope > ul > li")).toHaveLength(2);
  });

  it("indents the nearest paragraph inside a pasted section without moving later fields", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<div><div><div>本周：当前行</div></div><div>下一标题</div><div><ul><li>后续事项</li></ul></div></div>";
    document.body.append(editor);
    const current = editor.querySelector(":scope > div > div > div")!;
    const selection = placeCaret(current.firstChild as Text, 2);
    expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelectorAll("[data-indent-level]")).toHaveLength(1);
    expect(current.getAttribute("data-indent-level")).toBe("1");
    expect(editor.firstElementChild?.getAttribute("data-indent-level")).toBeNull();
    expect(selection.anchorNode).toBe(current.firstChild);
    expect(selection.anchorOffset).toBe(2);
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(editor.querySelectorAll("[data-indent-level]")).toHaveLength(0);
  });

  it.each([
    '<div>前文<br><b>当前行</b><br><b>下一标题</b><ul><li>后续事项</li></ul></div>',
    '前文<br><b>当前行</b><br><b>下一标题</b><ul><li>后续事项</li></ul>',
    '<div><span>前文<br><b>当前行</b><br>下一标题</span><ul><li>后续事项</li></ul></div>'
  ])("isolates the current BR-separated line and preserves the caret: %s", html => {
    const editor = document.createElement("div"); editor.innerHTML = html;
    document.body.append(editor);
    const selection = placeCaret(editor.querySelector("b")!.firstChild as Text, 1);
    const textBefore = editor.textContent;
    expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
    expect(editor.querySelectorAll("[data-indent-level]")).toHaveLength(1);
    expect(editor.querySelector("[data-indent-level]")?.textContent).toBe("当前行");
    expect(editor.querySelector("[data-indent-level] b")?.textContent).toBe("当前行");
    expect(editor.querySelector("[data-indent-level] ul")).toBeNull();
    expect(editor.textContent).toBe(textBefore);
    const prefix = document.createRange();
    prefix.selectNodeContents(editor.querySelector("[data-indent-level]")!);
    prefix.setEnd(selection.anchorNode!, selection.anchorOffset);
    expect(prefix.toString()).toBe("当");
    expect(editor.innerHTML).not.toContain("data-note-line");
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(editor.querySelectorAll("[data-indent-level]")).toHaveLength(0);
    expect(editor.textContent).toBe(textBefore);
  });

  it('keeps a multi-line selection for repeated increase and decrease', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol><li>前项</li><li>第一项</li><li>第二项</li></ol>';
    document.body.appendChild(editor);
    const before = editor.innerHTML;
    const items = editor.querySelectorAll('li');
    const selection = selectText(items[1].firstChild as Text, 0, items[2].firstChild as Text, 3);
    expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
    expect(selection.toString()).toBe('第一项第二项');
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(editor.innerHTML).toBe(before);
    expect(selection.toString()).toBe('第一项第二项');
  });

  it('reverses visual indentation on multiple first list items', () => {
    const editor = document.createElement('div');
    editor.innerHTML = '<ol><li>第一项</li><li>第二项</li></ol>';
    document.body.appendChild(editor);
    const before = editor.innerHTML;
    const items = editor.querySelectorAll('li');
    const selection = selectText(items[0].firstChild as Text, 0, items[1].firstChild as Text, 3);
    expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(editor.innerHTML).toBe(before);
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(false);
  });

  it('handles selected text within just one paragraph or list item', () => {
    for (const html of ['<div>第一段</div>', '<ol><li>第一项</li></ol>']) {
      const editor = document.createElement('div'); editor.innerHTML = html;
      document.body.appendChild(editor);
      const text = editor.querySelector('li')?.firstChild ?? editor.firstElementChild!.firstChild;
      const selection = selectText(text as Text, 0, text as Text, 2);
      expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
      expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
      expect(editor.innerHTML).toBe(html);
    }
  });

  it("indents all selected list items together", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<ol><li>前置项</li><li>第一项</li><li>第二项</li><li>后续项</li></ol>";
    document.body.appendChild(editor);
    const items = editor.querySelectorAll("li");
    const firstSelectedText = items[1].firstChild as Text;
    const secondSelectedText = items[2].firstChild as Text;

    expect(indentRichNoteAtSelection(editor, selectText(firstSelectedText, 0, secondSelectedText, secondSelectedText.length))).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li>前置项<ol><li>第一项</li><li>第二项</li></ol></li><li>后续项</li></ol>");
  });

  it("indents all selected normal blocks together", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<div>第一行</div><div>第二行</div><div>第三行</div>";
    document.body.appendChild(editor);
    const blocks = editor.querySelectorAll("div");

    expect(indentRichNoteAtSelection(editor, selectText(blocks[0].firstChild as Text, 0, blocks[1].firstChild as Text, 3))).toBe(true);
    expect(editor.innerHTML).toBe('<div data-indent-level="1">第一行</div><div data-indent-level="1">第二行</div><div>第三行</div>');
  });

  it("outdents all selected nested list items together", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<ol><li>前置项<ol><li>第一项</li><li>第二项</li></ol></li></ol>";
    document.body.appendChild(editor);
    const items = editor.querySelectorAll("ol > li > ol > li");
    const firstText = items[0].firstChild as Text;
    const secondText = items[1].firstChild as Text;

    expect(indentRichNoteAtSelection(editor, selectText(firstText, 0, secondText, secondText.length), true)).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li>前置项</li><li>第一项</li><li>第二项</li></ol>");
  });

  it("indents the current numbered item beneath its previous sibling", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<ol><li>第一项</li><li>第二项</li></ol>";
    document.body.appendChild(editor);
    const secondItemText = editor.querySelectorAll("li")[1].firstChild as Text;

    expect(indentListItemAtSelection(editor, placeCaret(secondItemText, 1))).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li>第一项<ol><li>第二项</li></ol></li></ol>");
    expect((window.getSelection()?.anchorNode as Text).data).toBe("第二项");
  });

  it("outdents a nested item back beside its parent", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<ol><li>第一项<ol><li>第二项</li></ol></li></ol>";
    document.body.appendChild(editor);
    const nestedItemText = editor.querySelectorAll("li")[1].firstChild as Text;

    expect(indentListItemAtSelection(editor, placeCaret(nestedItemText, 1), true)).toBe(true);
    expect(editor.innerHTML).toBe("<ol><li>第一项</li><li>第二项</li></ol>");
  });

  it("leaves a root list item in place when no indentation change is possible", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<ul><li>唯一项</li></ul>";
    document.body.appendChild(editor);
    const itemText = editor.querySelector("li")?.firstChild as Text;
    const selection = placeCaret(itemText, 1);

    expect(indentListItemAtSelection(editor, selection)).toBe(false);
    expect(indentListItemAtSelection(editor, selection, true)).toBe(false);
    expect(editor.innerHTML).toBe("<ul><li>唯一项</li></ul>");
  });

  it("visually indents and outdents a normal text block", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<div>普通段落</div>";
    document.body.appendChild(editor);
    const text = editor.querySelector("div")?.firstChild as Text;
    const selection = placeCaret(text, 2);

    expect(indentRichNoteAtSelection(editor, selection)).toBe(true);
    expect(editor.innerHTML).toBe('<div data-indent-level="1">普通段落</div>');
    expect(indentRichNoteAtSelection(editor, selection, true)).toBe(true);
    expect(editor.innerHTML).toBe("<div>普通段落</div>");
  });

  it("keeps Tab inside the document for a first list item", () => {
    const editor = document.createElement("div");
    editor.innerHTML = "<ol><li>第一项</li></ol>";
    document.body.appendChild(editor);
    const text = editor.querySelector("li")?.firstChild as Text;

    expect(indentRichNoteAtSelection(editor, placeCaret(text, 1))).toBe(true);
    expect(editor.innerHTML).toBe('<ol><li data-indent-level="1">第一项</li></ol>');
  });
});
