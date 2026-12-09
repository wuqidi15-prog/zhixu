export function convertTypedOrderedListAtSelection(editor: HTMLElement, selection: Selection, nativeUndo = false): boolean {
  if (!selection.isCollapsed || !selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  if (closestInside(editor, selection, "li, [contenteditable=false]") || checklistRow(editor, selection)) return false;
  const ownerDocument = editor.ownerDocument;
  const caret = selection.getRangeAt(0).cloneRange();
  const block = closestInside(editor, selection, "div, p, h2") ?? editor;
  const line = ownerDocument.createRange();
  line.selectNodeContents(block);
  // Plain-text notes use BR separators; formatted notes can split the prefix
  // across multiple inline nodes. Find logical line boundaries, not text nodes.
  for (const boundary of block.querySelectorAll("br, div, p, h2, ol, ul, hr")) {
    const bounds = ownerDocument.createRange();
    bounds.selectNode(boundary);
    const end = bounds.cloneRange();
    end.collapse(false);
    bounds.collapse(true);
    if (end.compareBoundaryPoints(Range.START_TO_START, caret) <= 0) {
      line.setStartAfter(boundary);
    } else if (bounds.compareBoundaryPoints(Range.START_TO_START, caret) >= 0) {
      line.setEndBefore(boundary);
      break;
    }
  }
  const prefix = line.cloneRange();
  prefix.setEnd(caret.startContainer, caret.startOffset);
  if (prefix.cloneContents().querySelector("img, input, hr, [contenteditable=false]")) return false;
  const prefixMatch = prefix.toString().replace(/\u200b/g, "").match(/^(\d+)\.(?: |\u00a0)$/);
  if (!prefixMatch) return false;
  const listStart = Number.parseInt(prefixMatch[1], 10);
  if (!Number.isSafeInteger(listStart)) return false;
  const list = ownerDocument.createElement("ol");
  if (listStart !== 1) list.setAttribute("start", String(listStart));
  const item = ownerDocument.createElement("li");
  const tail = line.cloneRange();
  tail.setStart(caret.startContainer, caret.startOffset);
  item.append(tail.cloneContents());
  if (!item.textContent && !item.querySelector("img, input, hr")) item.replaceChildren(ownerDocument.createElement("br"));
  list.appendChild(item);

  // Include the terminating BR (the new list supplies the line break itself).
  const endNode = line.endContainer.childNodes[line.endOffset];
  if (endNode instanceof HTMLBRElement) line.setEndAfter(endNode);
  if (block !== editor && line.startContainer === block && line.startOffset === 0
    && line.endContainer === block && line.endOffset === block.childNodes.length) line.selectNode(block);
  const following = followingOrderedList(line);
  if (following) {
    if (nativeUndo && typeof ownerDocument.execCommand === "function") {
      return editRichNoteWithNativeUndo(editor, selection,
        (draft, draftSelection) => convertTypedOrderedListAtSelection(draft, draftSelection));
    }
    // One list owns the numbering: the existing first item becomes item two.
    for (const child of following.childNodes) list.appendChild(child.cloneNode(true));
    line.setEndAfter(following);
  }
  selection.removeAllRanges();
  selection.addRange(line);
  if (nativeUndo && typeof ownerDocument.execCommand === "function") {
    // One native edit keeps autoformat reversible with Ctrl+Z.
    if (!ownerDocument.execCommand("insertHTML", false, list.outerHTML)) {
      selection.removeAllRanges(); selection.addRange(caret);
      return false;
    }
    const insertedItem = closestInside(editor, selection, "li");
    if (insertedItem) setCaret(selection, insertedItem, 0);
  } else {
    line.deleteContents();
    line.insertNode(list);
    setCaret(selection, item.firstChild instanceof Text ? item.firstChild : item, 0);
  }
  return true;
}

function followingOrderedList(line: Range): HTMLOListElement | null {
  let next = line.endContainer.childNodes[line.endOffset] as ChildNode | undefined | null;
  // Ignore markup whitespace, but never jump across a blank paragraph or text.
  while (next?.nodeType === Node.TEXT_NODE && !next.textContent?.trim()) next = next.nextSibling;
  return next instanceof HTMLOListElement && !Number(next.dataset.indentLevel) ? next : null;
}

/** Start a numbered item immediately before an existing list, in one undo step. */
export function insertOrderedListBeforeFollowingAtSelection(editor: HTMLElement, selection: Selection, nativeUndo = false): boolean {
  if (!selection.isCollapsed || !selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  if (closestInside(editor, selection, "li, [contenteditable=false]") || checklistRow(editor, selection)) return false;
  const doc = editor.ownerDocument;
  const block = closestInside(editor, selection, "div, p, h2") ?? editor;
  if (Number((block as HTMLElement).dataset.indentLevel)) return false;
  const caret = selection.getRangeAt(0);
  const line = doc.createRange(); line.selectNodeContents(block);
  for (const boundary of block.querySelectorAll("br, div, p, h2, ol, ul, hr")) {
    const bounds = doc.createRange(); bounds.selectNode(boundary);
    const end = bounds.cloneRange(); end.collapse(false); bounds.collapse(true);
    if (end.compareBoundaryPoints(Range.START_TO_START, caret) <= 0) line.setStartAfter(boundary);
    else if (bounds.compareBoundaryPoints(Range.START_TO_START, caret) >= 0) { line.setEndBefore(boundary); break; }
  }
  const content = line.cloneContents();
  const endNode = line.endContainer.childNodes[line.endOffset];
  if (endNode instanceof HTMLBRElement) line.setEndAfter(endNode);
  if (block !== editor && line.startContainer === block && line.startOffset === 0
    && line.endContainer === block && line.endOffset === block.childNodes.length) line.selectNode(block);
  const following = followingOrderedList(line);
  if (!following) return false;
  if (nativeUndo && typeof doc.execCommand === "function") {
    return editRichNoteWithNativeUndo(editor, selection,
      (draft, draftSelection) => insertOrderedListBeforeFollowingAtSelection(draft, draftSelection));
  }
  const list = doc.createElement("ol");
  const item = doc.createElement("li"); item.append(content);
  if (!item.textContent && !item.querySelector("img, input, hr, [contenteditable=false]")) item.replaceChildren(doc.createElement("br"));
  list.append(item);
  for (const child of following.childNodes) list.append(child.cloneNode(true));
  line.setEndAfter(following);
  line.deleteContents(); line.insertNode(list);
  setCaret(selection, item, 0);
  return true;
}

/** Rebase adjacent chunks of the same numbered sequence, including old gaps. */
function renumberFollowingOrderedLists(list: Element): void {
  const itemCount = (node: Element) => Array.from(node.children).filter(child => child.tagName === "LI").length;
  const listIndent = Number(list.getAttribute("data-indent-level") ?? 0);
  const itemIndent = Number(list.lastElementChild?.getAttribute("data-indent-level") ?? 0);
  let oldNext = Number(list.getAttribute("start") ?? 1) + itemCount(list);
  let nextNumber = oldNext - 1; // The current item is becoming an ordinary paragraph.
  let next = list.nextSibling;
  while (next) {
    if (next.nodeType === Node.COMMENT_NODE || (next.nodeType === Node.TEXT_NODE && !next.textContent?.trim())) {
      next = next.nextSibling;
      continue;
    }
    if (!(next instanceof HTMLOListElement)) break;
    const previousStart = next.start;
    // A restart, another nesting level or intervening paragraph is a separate
    // sequence. Never renumber an unrelated section further down the document.
    if (previousStart < oldNext
      || Number(next.getAttribute("data-indent-level") ?? 0) !== listIndent
      || Number(next.firstElementChild?.getAttribute("data-indent-level") ?? 0) !== itemIndent) break;
    const count = itemCount(next);
    next.setAttribute("start", String(nextNumber));
    oldNext = previousStart + count;
    nextNumber += count;
    next = next.nextSibling;
  }
}

export function handleListBackspaceAtSelection(editor: HTMLElement, selection: Selection, nativeUndo = false, emptyOnly = false): boolean {
  if (!selection.isCollapsed || !selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  const item = closestInside(editor, selection, "li");
  const list = item?.parentElement;
  if (!item || !list || !["OL", "UL"].includes(list.tagName)) return false;
  const before = editor.ownerDocument.createRange();
  before.selectNodeContents(item);
  before.setEnd(selection.anchorNode, selection.anchorOffset);
  const contentSelector = "img, input, hr, ol, ul, [contenteditable=false]";
  const empty = !(item.textContent ?? "").replace(/\u200b/g, "") && !item.querySelector(contentSelector);
  // Forward Delete exits an empty item, but retains its normal text behavior.
  if (emptyOnly && !empty) return false;
  // Empty rows have several equivalent caret positions (before/after the
  // placeholder BR, or in a nested DIV). None should fall through to merging.
  const preceding = before.cloneContents();
  if (before.toString().replace(/\u200b/g, "") || preceding.querySelector(contentSelector)
    || (!empty && preceding.querySelector("br"))) return false;

  if (nativeUndo && typeof editor.ownerDocument.execCommand === "function") {
    return editRichNoteWithNativeUndo(editor, selection,
      (draft, draftSelection) => handleListBackspaceAtSelection(draft, draftSelection, false, emptyOnly));
  }

  const ownerDocument = editor.ownerDocument;
  const leading = list.cloneNode(false) as HTMLElement;
  const remaining = list.cloneNode(false) as HTMLElement;
  const index = Array.from(list.children).indexOf(item);
  // Removing a marker stops consuming a number even when its text is kept.
  if (list.tagName === "OL") {
    remaining.setAttribute("start", String(Number(list.getAttribute("start") ?? 1) + index));
    renumberFollowingOrderedLists(list);
  }
  let after = false;
  for (const child of list.childNodes) {
    if (child === item) { after = true; continue; }
    (after ? remaining : leading).appendChild(child.cloneNode(true));
  }
  const plain = ownerDocument.createElement("div");
  if (empty) plain.appendChild(ownerDocument.createElement("br"));
  else for (const child of item.childNodes) plain.appendChild(child.cloneNode(true));
  const indent = item.getAttribute("data-indent-level");
  if (indent) plain.setAttribute("data-indent-level", indent);
  const replacement = ownerDocument.createElement("div");
  if (leading.children.length) replacement.appendChild(leading);
  replacement.appendChild(plain);
  if (remaining.children.length) replacement.appendChild(remaining);
  list.replaceWith(...Array.from(replacement.childNodes));
  setCaret(selection, plain, 0);
  return true;
}

export type RichNoteListState = {
  checklist: boolean;
  unorderedList: boolean;
  orderedList: boolean;
};

function selectionElement(selection: Selection): Element | null {
  const node = selection.anchorNode;
  if (!node) return null;
  return node instanceof Element ? node : node.parentElement;
}

function closestInside(editor: HTMLElement, selection: Selection, selector: string): Element | null {
  const element = selectionElement(selection);
  if (!element) return null;
  const closest = element.closest(selector);
  return closest && closest !== editor && editor.contains(closest) ? closest : null;
}

function checklistRow(editor: HTMLElement, selection: Selection): HTMLDivElement | null {
  let element = selectionElement(selection);
  while (element && element !== editor) {
    if (element instanceof HTMLDivElement && element.firstElementChild instanceof HTMLInputElement && element.firstElementChild.type === "checkbox") {
      return element;
    }
    element = element.parentElement;
  }
  return null;
}

function setCaret(selection: Selection, node: Node, offset: number): void {
  const ownerDocument = node.ownerDocument ?? (node instanceof Document ? node : null);
  if (!ownerDocument) return;
  const range = ownerDocument.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function makeChecklistRow(ownerDocument: Document, content?: DocumentFragment): { row: HTMLDivElement; spacer: Text } {
  const row = ownerDocument.createElement("div");
  const checkbox = ownerDocument.createElement("input");
  checkbox.type = "checkbox";
  checkbox.setAttribute("contenteditable", "false");
  const spacer = ownerDocument.createTextNode("\u00a0");
  row.append(checkbox, spacer);
  if (content) row.append(content);
  return { row, spacer };
}

function directEditableBlock(editor: HTMLElement, selection: Selection): HTMLElement | null {
  let element = selectionElement(selection);
  while (element?.parentElement && element.parentElement !== editor) element = element.parentElement;
  return element instanceof HTMLElement && element.parentElement === editor && ["DIV", "P", "H2"].includes(element.tagName)
    ? element
    : null;
}

export function richNoteListStateAtSelection(editor: HTMLElement, selection: Selection): RichNoteListState {
  const list = closestInside(editor, selection, "ul, ol");
  return {
    checklist: Boolean(checklistRow(editor, selection)),
    unorderedList: list?.tagName === "UL",
    orderedList: list?.tagName === "OL"
  };
}

/** Turn a continuation paragraph into its own list, keeping the parent marker. */
export function insertListOnContinuationLineAtSelection(editor: HTMLElement, selection: Selection, kind: "ul" | "ol", nativeUndo = false): boolean {
  if (!selection.isCollapsed || !selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  if (closestInside(editor, selection, "[contenteditable=false]")) return false;
  const item = listItemAtSelection(editor, selection);
  if (!item) return false;
  const block = closestInside(editor, selection, "div, p, h2, li");
  if (!block || !item.contains(block)) return false;
  const doc = editor.ownerDocument;
  const caret = selection.getRangeAt(0);
  const line = doc.createRange();
  line.selectNodeContents(block);
  let precedingBreak: Element | null = null;
  for (const boundary of block.querySelectorAll("br, div, p, h2, ol, ul, hr")) {
    const bounds = doc.createRange(); bounds.selectNode(boundary);
    const end = bounds.cloneRange(); end.collapse(false); bounds.collapse(true);
    if (end.compareBoundaryPoints(Range.START_TO_START, caret) <= 0) {
      line.setStartAfter(boundary);
      precedingBreak = boundary.tagName === "BR" ? boundary : null;
    } else if (bounds.compareBoundaryPoints(Range.START_TO_START, caret) >= 0) {
      line.setEndBefore(boundary);
      break;
    }
  }
  const preceding = doc.createRange();
  preceding.selectNodeContents(item);
  preceding.setEnd(line.startContainer, line.startOffset);
  if (!preceding.toString().replace(/\u200b/g, "").trim()
    && !preceding.cloneContents().querySelector("img, input, hr, ol, ul, [contenteditable=false]")) return false;

  if (nativeUndo && typeof doc.execCommand === "function") {
    return editRichNoteWithNativeUndo(editor, selection,
      (draft, draftSelection) => insertListOnContinuationLineAtSelection(draft, draftSelection, kind));
  }
  const list = doc.createElement(kind);
  const newItem = doc.createElement("li");
  newItem.append(line.cloneContents());
  if (!newItem.textContent?.replace(/\u200b/g, "") && !newItem.querySelector("img, input, hr, [contenteditable=false]")) {
    newItem.replaceChildren(doc.createElement("br"));
  }
  list.append(newItem);
  // The new block supplies the line break; remove its old BR placeholder.
  const endNode = line.endContainer.childNodes[line.endOffset];
  if (endNode instanceof HTMLBRElement) line.setEndAfter(endNode);
  const emptyBlock = block !== item && !block.textContent?.replace(/\u200b/g, "").trim()
    && block.querySelectorAll("br").length <= 1
    && !block.querySelector("div, p, h2, ol, ul, img, input, hr, [contenteditable=false]");
  if (emptyBlock || (block !== item && line.startContainer === block && line.startOffset === 0
    && line.endContainer === block && line.endOffset === block.childNodes.length)) line.selectNode(block);
  else if (precedingBreak) line.setStartBefore(precedingBreak);
  line.deleteContents();
  line.insertNode(list);
  setCaret(selection, newItem, newItem.childNodes.length === 1 && newItem.firstChild instanceof HTMLBRElement ? 0 : newItem.childNodes.length);
  return true;
}

export function toggleChecklistAtSelection(editor: HTMLElement, selection: Selection): boolean {
  if (!selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  const existingRow = checklistRow(editor, selection);
  if (existingRow) {
    existingRow.firstElementChild?.remove();
    const firstText = existingRow.firstChild;
    if (firstText instanceof Text && firstText.data.startsWith("\u00a0")) firstText.deleteData(0, 1);
    if (!(existingRow.textContent ?? "").trim()) existingRow.replaceChildren(existingRow.ownerDocument.createElement("br"));
    setCaret(selection, existingRow, existingRow.childNodes.length);
    return true;
  }

  const ownerDocument = editor.ownerDocument;
  const block = directEditableBlock(editor, selection);
  if (block) {
    const content = ownerDocument.createDocumentFragment();
    while (block.firstChild) content.appendChild(block.firstChild);
    const { row, spacer } = makeChecklistRow(ownerDocument, content);
    block.replaceWith(row);
    setCaret(selection, row, row.childNodes.length || spacer.length);
    return true;
  }

  const range = selection.getRangeAt(0);
  const content = range.extractContents();
  const { row } = makeChecklistRow(ownerDocument, content);
  range.insertNode(row);
  setCaret(selection, row, row.childNodes.length);
  return true;
}

export function handleChecklistEnterAtSelection(editor: HTMLElement, selection: Selection): boolean {
  if (!selection.isCollapsed || !selection.rangeCount) return false;
  const row = checklistRow(editor, selection);
  if (!row) return false;

  const itemText = (row.textContent ?? "").replace(/^\u00a0/, "").trim();
  if (!itemText) {
    const plainLine = row.ownerDocument.createElement("div");
    plainLine.appendChild(row.ownerDocument.createElement("br"));
    row.replaceWith(plainLine);
    setCaret(selection, plainLine, 0);
    return true;
  }

  const range = selection.getRangeAt(0).cloneRange();
  const tail = range.cloneRange();
  tail.setEnd(row, row.childNodes.length);
  const trailingContent = tail.extractContents();
  const { row: nextRow } = makeChecklistRow(row.ownerDocument, trailingContent);
  row.after(nextRow);
  setCaret(selection, nextRow, Math.min(2, nextRow.childNodes.length));
  return true;
}

function listItemAtSelection(editor: HTMLElement, selection: Selection): HTMLLIElement | null {
  return closestInside(editor, selection, "li") as HTMLLIElement | null;
}

function isList(element: Element | null): element is HTMLOListElement | HTMLUListElement {
  return element instanceof HTMLOListElement || element instanceof HTMLUListElement;
}

/**
 * Moves the active list item one level deeper, or one level back out when
 * `outdent` is true. This avoids `document.execCommand`, which is unreliable
 * for nested lists in mobile WebKit.
 */
export function indentListItemAtSelection(editor: HTMLElement, selection: Selection, outdent = false): boolean {
  if (!selection.isCollapsed || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  const item = listItemAtSelection(editor, selection);
  const list: Element | null = item ? item.parentElement : null;
  if (!item || !isList(list)) return false;

  const caretNode = selection.anchorNode;
  const caretOffset = selection.anchorOffset;

  if (outdent) {
    const parentItem = list.parentElement;
    const outerList: Element | null = parentItem ? parentItem.parentElement : null;
    if (!(parentItem instanceof HTMLLIElement) || !isList(outerList)) return false;
    parentItem.after(item);
    if (!list.querySelector(":scope > li")) list.remove();
  } else {
    const previousItem = item.previousElementSibling;
    if (!(previousItem instanceof HTMLLIElement)) return false;
    const existingNestedList = Array.from(previousItem.children).find((child) => child.tagName === list.tagName) as HTMLOListElement | HTMLUListElement | undefined;
    const nestedList = existingNestedList ?? editor.ownerDocument.createElement(list.tagName.toLowerCase()) as HTMLOListElement | HTMLUListElement;
    if (!existingNestedList) previousItem.appendChild(nestedList);
    nestedList.appendChild(item);
  }

  if (item.contains(caretNode)) setCaret(selection, caretNode, caretOffset);
  else setCaret(selection, item, item.childNodes.length);
  return true;
}

const MAX_RICH_NOTE_INDENT = 6;

function currentParagraphRange(block: HTMLElement, caret: Range): Range {
  const doc = block.ownerDocument;
  const line = doc.createRange(); line.selectNodeContents(block);
  const boundarySelector = "br, div, p, h2, ol, ul, hr";
  for (const boundary of block.querySelectorAll(boundarySelector)) {
    // Only direct paragraph boundaries count, not descendants of earlier blocks.
    let parent = boundary.parentElement;
    while (parent && parent !== block && !parent.matches(boundarySelector)) parent = parent.parentElement;
    if (parent !== block) continue;
    const bounds = doc.createRange(); bounds.selectNode(boundary);
    const end = bounds.cloneRange(); end.collapse(false); bounds.collapse(true);
    if (end.compareBoundaryPoints(Range.START_TO_START, caret) <= 0) line.setStartAfter(boundary);
    else if (bounds.compareBoundaryPoints(Range.START_TO_START, caret) >= 0) {
      line.setEndBefore(boundary); break;
    }
  }
  return line;
}

/** The first paragraph owns the list marker; subsequent paragraphs indent alone. */
function listContinuationAtSelection(editor: HTMLElement, selection: Selection): HTMLElement | null {
  const item = listItemAtSelection(editor, selection);
  if (!item || closestInside(editor, selection, "[contenteditable=false]")) return null;
  const block = closestInside(editor, selection, "div, p, h2, li") as HTMLElement | null;
  if (!block || !item.contains(block)) return null;
  const line = currentParagraphRange(block, selection.getRangeAt(0));
  const preceding = editor.ownerDocument.createRange();
  preceding.selectNodeContents(item);
  preceding.setEnd(line.startContainer, line.startOffset);
  const content = preceding.cloneContents();
  return preceding.toString().replace(/\u200b/g, "").trim()
    || content.querySelector("img, input, hr, ol, ul, [contenteditable=false]")
    ? block : null;
}

function visualIndentTargetAtSelection(editor: HTMLElement, selection: Selection, outdent: boolean, continuation: HTMLElement | null = null): HTMLElement | null {
  const item = listItemAtSelection(editor, selection);
  if (item && !continuation) return item;
  if (closestInside(editor, selection, "[contenteditable=false]")) return null;
  const block = continuation ?? (closestInside(editor, selection, "div, p, h2") ?? editor) as HTMLElement;
  // A BR continuation inside LI gets a plain child DIV, never a new list item.
  const keepContainer = block === editor || block === item;
  const level = keepContainer ? 0 : Number(block.dataset.indentLevel) || 0;
  if (outdent ? level <= 0 : level >= MAX_RICH_NOTE_INDENT) return null;

  // A pasted note can have many paragraphs inside one outer DIV. Indent the
  // nearest paragraph, never that outer container. BR-separated text needs an
  // independent block for just the active logical line (not a soft-wrapped row).
  if (!keepContainer && !block.querySelector("br, div, p, h2, ol, ul, hr")) return block;
  const doc = editor.ownerDocument;
  const marker = doc.createElement("span");
  const markerId = crypto.randomUUID();
  marker.setAttribute("data-note-line-caret", markerId);
  selection.getRangeAt(0).cloneRange().insertNode(marker);
  const caret = doc.createRange(); caret.setStart(marker, 0); caret.collapse(true);
  const line = currentParagraphRange(block, caret);
  const before = doc.createRange(); before.selectNodeContents(block);
  before.setEnd(line.startContainer, line.startOffset);
  const after = doc.createRange(); after.selectNodeContents(block);
  after.setStart(line.endContainer, line.endOffset);
  const leading = before.cloneContents(), trailing = after.cloneContents();
  // The new block supplies the terminating break. Keep preceding BRs: they
  // may represent leading/interior empty rows, not just a separator.
  function removeSeparatingBreak(fragment: DocumentFragment, fromEnd: boolean) {
    let node: ChildNode | null = fromEnd ? fragment.lastChild : fragment.firstChild;
    while (node instanceof Element && node.tagName !== "BR" && !node.matches("div, p, h2, ol, ul, hr")) {
      node = fromEnd ? node.lastChild : node.firstChild;
    }
    if (node instanceof HTMLBRElement) node.remove();
  }
  removeSeparatingBreak(trailing, false);
  const hasContent = (fragment: DocumentFragment) => Boolean(fragment.textContent
    || fragment.querySelector("br, div, p, h2, ol, ul, hr, img, input, [contenteditable=false]"));
  const target = keepContainer ? doc.createElement("div") : block.cloneNode(false) as HTMLElement;
  target.append(line.cloneContents());
  const replacement = doc.createDocumentFragment();
  for (const fragment of [leading, target, trailing]) {
    if (fragment === target) { replacement.append(target); continue; }
    if (!hasContent(fragment as DocumentFragment)) continue;
    if (keepContainer) replacement.append(fragment);
    else {
      const sibling = block.cloneNode(false);
      sibling.appendChild(fragment);
      replacement.append(sibling);
    }
  }
  if (["P", "H2"].includes(block.tagName)) {
    // These remain lines of one original paragraph/heading. Repeating its
    // default margins would introduce gaps every time a BR is split.
    const parts = Array.from(replacement.children);
    const joined = (block.getAttribute("data-line-join") ?? "").split(" ");
    parts.forEach((part, index) => {
      const edges = [
        index > 0 || joined.includes("before") ? "before" : "",
        index < parts.length - 1 || joined.includes("after") ? "after" : ""
      ].filter(Boolean).join(" ");
      if (edges) part.setAttribute("data-line-join", edges);
      else part.removeAttribute("data-line-join");
    });
  }
  if (keepContainer) block.replaceChildren(replacement);
  else block.replaceWith(replacement);
  const restored = target.querySelector(`[data-note-line-caret="${markerId}"]`)!;
  const parent = restored.parentNode!;
  const previous = restored.previousSibling;
  const offset = Array.from(parent.childNodes).indexOf(restored);
  restored.remove();
  if (!target.textContent && !target.querySelector("br, img, input, [contenteditable=false]")) target.append(doc.createElement("br"));
  if (previous instanceof Text) setCaret(selection, previous, previous.length);
  else setCaret(selection, parent, offset);
  return target;
}

function selectedListItemsAtRange(editor: HTMLElement, range: Range): HTMLLIElement[] {
  const endpointItems = [range.startContainer, range.endContainer]
    .map((node) => node instanceof Element ? node.closest("li") : node.parentElement?.closest("li"))
    .filter((item): item is HTMLLIElement => item instanceof HTMLLIElement && editor.contains(item));
  const firstItem = endpointItems[0];
  const lastItem = endpointItems[1];
  if (!firstItem || !lastItem || firstItem.parentElement !== lastItem.parentElement || !isList(firstItem.parentElement)) return [];
  const list = firstItem.parentElement;
  return Array.from(list.children)
    .filter((child): child is HTMLLIElement => child instanceof HTMLLIElement)
    .filter((item) => {
      try { return range.intersectsNode(item); } catch { return false; }
    });
}

function selectedEditableBlocksAtRange(editor: HTMLElement, range: Range): HTMLElement[] {
  return Array.from(editor.children)
    .filter((child): child is HTMLElement => child instanceof HTMLElement && ["DIV", "P", "H2"].includes(child.tagName))
    .filter((block) => {
      try { return range.intersectsNode(block); } catch { return false; }
    });
}

function restoreExpandedSelection(selection: Selection, range: Range): void {
  try {
    selection.removeAllRanges();
    selection.addRange(range);
  } catch {
    // A browser may invalidate a range while moving list items. The edit is
    // still valid; leave the browser's best-effort selection in place.
  }
}

function indentSelectedListItems(editor: HTMLElement, selection: Selection, range: Range, outdent: boolean): boolean {
  const items = selectedListItemsAtRange(editor, range);
  if (!items.length) return false;
  const list = items[0].parentElement;
  if (!isList(list) || items.some((item) => item.parentElement !== list)) return false;

  if (outdent) {
    // Visual indentation is the innermost level; remove it before moving a
    // nested item out of its parent list.
    if (items.some(item => Number(item.dataset.indentLevel) > 0)) {
      for (const item of items) {
        const level = Math.max(0, (Number(item.dataset.indentLevel) || 0) - 1);
        if (level) item.dataset.indentLevel = String(level);
        else item.removeAttribute('data-indent-level');
      }
      return true;
    }
    let changed = false;
    let insertionPoint: HTMLLIElement | null = null;
    for (const item of items) {
      const parentItem = list.parentElement;
      const outerList = parentItem ? parentItem.parentElement : null;
      if (!(parentItem instanceof HTMLLIElement) || !isList(outerList)) continue;
      if (insertionPoint && insertionPoint.parentElement === outerList) insertionPoint.after(item);
      else parentItem.after(item);
      insertionPoint = item;
      changed = true;
    }
    if (!list.children.length) list.remove();
    if (changed) restoreExpandedSelection(selection, range);
    return changed;
  }

  const firstIndex = Array.from(list.children).indexOf(items[0]);
  const previous = firstIndex > 0 ? list.children[firstIndex - 1] : null;
  if (!(previous instanceof HTMLLIElement)) {
    let changed = false;
    for (const item of items) {
      const currentLevel = Number.parseInt(item.getAttribute("data-indent-level") ?? "0", 10) || 0;
      const nextLevel = Math.min(MAX_RICH_NOTE_INDENT, currentLevel + 1);
      if (nextLevel !== currentLevel) {
        item.setAttribute("data-indent-level", String(nextLevel));
        changed = true;
      }
    }
    if (changed) restoreExpandedSelection(selection, range);
    return changed;
  }

  const nestedList = Array.from(previous.children).find((child) => child.tagName === list.tagName) as HTMLOListElement | HTMLUListElement | undefined;
  const targetList = nestedList ?? editor.ownerDocument.createElement(list.tagName.toLowerCase()) as HTMLOListElement | HTMLUListElement;
  if (!nestedList) previous.appendChild(targetList);
  items.forEach((item) => targetList.appendChild(item));
  restoreExpandedSelection(selection, range);
  return true;
}

function indentSelectedEditableBlocks(editor: HTMLElement, selection: Selection, range: Range, outdent: boolean): boolean {
  const blocks = selectedEditableBlocksAtRange(editor, range);
  if (!blocks.length) return false;
  let changed = false;
  for (const block of blocks) {
    const currentLevel = Number.parseInt(block.getAttribute("data-indent-level") ?? "0", 10) || 0;
    const nextLevel = outdent
      ? Math.max(0, currentLevel - 1)
      : Math.min(MAX_RICH_NOTE_INDENT, currentLevel + 1);
    if (nextLevel === currentLevel) continue;
    if (nextLevel) block.setAttribute("data-indent-level", String(nextLevel));
    else block.removeAttribute("data-indent-level");
    changed = true;
  }
  if (changed) restoreExpandedSelection(selection, range);
  return changed;
}

/**
 * Handles Tab indentation for the whole rich-note editor. Real list items are
 * nested structurally whenever possible. A first list item or a normal text
 * block falls back to a persisted visual indent, so Tab never just moves focus
 * out of the document while the caret is inside editable text.
 */
export function indentRichNoteAtSelection(editor: HTMLElement, selection: Selection, outdent = false, nativeUndo = false): boolean {
  if (!selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  if (!editor.contains(selection.getRangeAt(0).endContainer)) return false;
  if (nativeUndo && typeof editor.ownerDocument.execCommand === 'function') {
    return editRichNoteWithNativeUndo(editor, selection,
      (draft, draftSelection) => indentRichNoteAtSelection(draft, draftSelection, outdent));
  }
  if (!selection.isCollapsed) {
    const range = selection.getRangeAt(0).cloneRange();
    const start = range.startContainer, end = range.endContainer;
    const startOffset = range.startOffset, endOffset = range.endOffset;
    const changed = indentSelectedListItems(editor, selection, range, outdent)
      || indentSelectedEditableBlocks(editor, selection, range, outdent);
    // Moving LI nodes invalidates live Range boundaries. Keep the original
    // endpoints so another click applies to the same selection.
    if (changed && editor.contains(start) && editor.contains(end)) {
      range.setStart(start, startOffset); range.setEnd(end, endOffset);
      restoreExpandedSelection(selection, range);
    }
    return changed;
  }
  const item = listItemAtSelection(editor, selection);
  const continuation = listContinuationAtSelection(editor, selection);
  if (!continuation && !(outdent && Number(item?.dataset.indentLevel) > 0) && indentListItemAtSelection(editor, selection, outdent)) return true;

  const target = visualIndentTargetAtSelection(editor, selection, outdent, continuation);
  if (!target) return false;
  const currentLevel = Number.parseInt(target.getAttribute("data-indent-level") ?? "0", 10) || 0;
  const nextLevel = outdent
    ? Math.max(0, currentLevel - 1)
    : Math.min(MAX_RICH_NOTE_INDENT, currentLevel + 1);
  if (nextLevel === currentLevel) return false;

  if (nextLevel) target.setAttribute("data-indent-level", String(nextLevel));
  else target.removeAttribute("data-indent-level");
  return true;
}

function editRichNoteWithNativeUndo(editor: HTMLElement, selection: Selection, edit: (draft: HTMLElement, draftSelection: Selection) => boolean): boolean {
  const doc = editor.ownerDocument;
  const original = selection.getRangeAt(0).cloneRange();
  const draft = editor.cloneNode(true) as HTMLElement;
  function cloneEndpoint(node: Node): Node {
    const path: number[] = [];
    while (node !== editor) {
      path.unshift(Array.from(node.parentNode!.childNodes).indexOf(node as ChildNode));
      node = node.parentNode!;
    }
    return path.reduce((parent, index) => parent.childNodes[index], draft as Node);
  }
  let draftRange = doc.createRange();
  draftRange.setStart(cloneEndpoint(original.startContainer), original.startOffset);
  draftRange.setEnd(cloneEndpoint(original.endContainer), original.endOffset);
  // A private range adapter lets us calculate the edit on a detached clone.
  // The live editor is changed only by one native, undoable insertHTML command.
  const draftSelection = {
    rangeCount: 1,
    get anchorNode() { return draftRange.startContainer; },
    get anchorOffset() { return draftRange.startOffset; },
    get isCollapsed() { return draftRange.collapsed; },
    getRangeAt() { return draftRange; },
    removeAllRanges() {},
    addRange(range: Range) { draftRange = range; }
  } as unknown as Selection;
  if (!edit(draft, draftSelection)) return false;
  function bookmark(node: Node, offset: number, attr: string) {
    const element = node instanceof Element ? node : node.parentElement!;
    const marker = crypto.randomUUID();
    element.setAttribute(attr, marker);
    return { marker, attr, root: element === draft, text: node.nodeType === Node.TEXT_NODE, index: Array.from(element.childNodes).indexOf(node as ChildNode), offset };
  }
  const start = bookmark(draftRange.startContainer, draftRange.startOffset, 'data-note-indent-start');
  const end = bookmark(draftRange.endContainer, draftRange.endOffset, 'data-note-indent-end');
  // Treat old top-level blocks as atoms during replacement. Otherwise Chromium
  // retains the leading OL and inserts the replacement inside it.
  for (const block of editor.children) {
    block.setAttribute('data-note-indent-locked', block.getAttribute('contenteditable') ?? 'unset');
    block.setAttribute('contenteditable', 'false');
  }
  for (const side of ['start', 'end']) {
    const guard = doc.createElement('span');
    guard.setAttribute('data-note-indent-guard', side);
    guard.textContent = '\u200b';
    if (side === 'start') editor.prepend(guard); else editor.append(guard);
  }
  const full = doc.createRange(); full.selectNodeContents(editor);
  selection.removeAllRanges(); selection.addRange(full);
  let executed = false;
  try { executed = doc.execCommand('insertHTML', false, draft.innerHTML); }
  finally { cleanupIndentTransaction(editor); }
  if (!executed) {
    restoreExpandedSelection(selection, original);
    return false;
  }
  function resolve(mark: typeof start): [Node, number] {
    const element = mark.root ? editor : editor.querySelector(`[${mark.attr}="${mark.marker}"]`) ?? editor;
    element.removeAttribute(mark.attr);
    const node = mark.text ? element.childNodes[mark.index] ?? element : element;
    return [node, Math.min(mark.offset, node.nodeType === Node.TEXT_NODE ? node.textContent!.length : node.childNodes.length)];
  }
  const restored = doc.createRange();
  restored.setStart(...resolve(start)); restored.setEnd(...resolve(end));
  restoreExpandedSelection(selection, restored);
  return true;
}

export function cleanupIndentTransaction(editor: HTMLElement): void {
  for (const guard of editor.querySelectorAll('[data-note-indent-guard]')) guard.remove();
  for (const block of editor.querySelectorAll('[data-note-indent-locked]')) {
    const previous = block.getAttribute('data-note-indent-locked');
    if (previous === 'unset') block.removeAttribute('contenteditable');
    else block.setAttribute('contenteditable', previous!);
    block.removeAttribute('data-note-indent-locked');
  }
}

export function toggleListAtSelection(editor: HTMLElement, selection: Selection, kind: "ul" | "ol"): boolean {
  if (!selection.rangeCount || !selection.anchorNode || !editor.contains(selection.anchorNode)) return false;
  const ownerDocument = editor.ownerDocument;
  const existingList = closestInside(editor, selection, "ul, ol") as HTMLOListElement | HTMLUListElement | null;
  if (existingList) {
    if (existingList.tagName.toLowerCase() !== kind) {
      const replacement = ownerDocument.createElement(kind);
      while (existingList.firstChild) replacement.appendChild(existingList.firstChild);
      existingList.replaceWith(replacement);
      const activeItem = replacement.querySelector("li:last-child") ?? replacement;
      setCaret(selection, activeItem, activeItem.childNodes.length);
      return true;
    }

    const fragment = ownerDocument.createDocumentFragment();
    const lines: HTMLDivElement[] = [];
    Array.from(existingList.children).forEach((child) => {
      if (!(child instanceof HTMLLIElement)) return;
      const line = ownerDocument.createElement("div");
      while (child.firstChild) line.appendChild(child.firstChild);
      if (!line.childNodes.length) line.appendChild(ownerDocument.createElement("br"));
      fragment.appendChild(line);
      lines.push(line);
    });
    existingList.replaceWith(fragment);
    const lastLine = lines.at(-1);
    if (lastLine) setCaret(selection, lastLine, lastLine.childNodes.length);
    return true;
  }

  const list = ownerDocument.createElement(kind);
  const item = ownerDocument.createElement("li");
  const block = directEditableBlock(editor, selection);
  if (block) {
    while (block.firstChild) item.appendChild(block.firstChild);
    if (!item.childNodes.length) item.appendChild(ownerDocument.createElement("br"));
    list.appendChild(item);
    block.replaceWith(list);
  } else {
    const range = selection.getRangeAt(0);
    const content = range.extractContents();
    item.appendChild(content);
    if (!item.childNodes.length) item.appendChild(ownerDocument.createElement("br"));
    list.appendChild(item);
    range.insertNode(list);
  }
  setCaret(selection, item, item.childNodes.length);
  return true;
}
