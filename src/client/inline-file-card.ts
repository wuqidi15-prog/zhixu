import type { Attachment } from "../shared/types";
import { attachmentSizeLabel, documentAttachmentKind, pdfPreviewHref } from "./attachment-utils";

const VALID_ID = /^[a-zA-Z0-9-]+$/;
type CardAttachment = Pick<Attachment, "id" | "originalName" | "size">;

export function createInlineFileCard(doc: Document, attachment: CardAttachment): HTMLSpanElement {
  const card = doc.createElement("span");
  card.setAttribute("data-inline-file-id", attachment.id);
  card.setAttribute("data-file-name", attachment.originalName);
  card.setAttribute("data-file-size", String(attachment.size));
  card.setAttribute("contenteditable", "false");
  const kind = documentAttachmentKind(attachment.originalName) ?? "file";
  const label = { excel: "Excel", word: "Word", pdf: "PDF", file: "文件" }[kind];
  card.setAttribute("data-file-kind", kind);
  const link = doc.createElement("a");
  if (kind === "pdf") {
    link.href = pdfPreviewHref(attachment.id);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = `打开 PDF：${attachment.originalName}`;
    link.setAttribute("aria-label", attachment.originalName);
  } else {
    link.href = `/api/v1/attachments/${attachment.id}`;
    link.setAttribute("download", attachment.originalName);
    link.title = `用 ${label} 打开 ${attachment.originalName}`;
  }
  const icon = doc.createElement("span");
  icon.setAttribute("data-file-card-icon", "");
  icon.setAttribute("aria-hidden", "true");
  icon.textContent = { excel: "X", word: "W", pdf: "", file: "F" }[kind];
  const text = doc.createElement("span");
  text.setAttribute("data-file-card-text", "");
  const name = doc.createElement("span");
  name.setAttribute("data-file-card-name", "");
  name.textContent = attachment.originalName;
  const meta = doc.createElement("span");
  meta.setAttribute("data-file-card-meta", "");
  meta.textContent = `${label} · ${attachmentSizeLabel(attachment.size)}`;
  text.append(name, meta);
  link.append(icon, text);
  const remove = doc.createElement("button");
  remove.type = "button";
  remove.setAttribute("data-delete-attachment-id", attachment.id);
  remove.setAttribute("aria-label", `删除附件 ${attachment.originalName}`);
  remove.title = "删除附件";
  card.append(link, remove);
  return card;
}

// Rebuild from bounded metadata, never trust stored links, styles or markup.
export function sanitizeInlineFileCard(element: Element): HTMLSpanElement | null {
  const id = element.getAttribute("data-inline-file-id") ?? "";
  const originalName = (element.getAttribute("data-file-name") ?? "").slice(0, 240);
  const size = Number(element.getAttribute("data-file-size"));
  if (!VALID_ID.test(id) || !documentAttachmentKind(originalName) || !Number.isSafeInteger(size) || size < 0) return null;
  return createInlineFileCard(element.ownerDocument, { id, originalName, size });
}

export function inlineFileAttachmentIds(note: string): string[] {
  if (!note.startsWith("richhtml:")) return [];
  const parsed = new DOMParser().parseFromString(note.slice(9), "text/html");
  return [...new Set(Array.from(parsed.body.querySelectorAll("span[data-inline-file-id]"))
    .filter(element => sanitizeInlineFileCard(element))
    .map(element => element.getAttribute("data-inline-file-id")!))];
}

export function insertInlineFileAtRange(range: Range, attachment: CardAttachment): Range {
  const doc = range.startContainer.ownerDocument ?? document;
  range.deleteContents();
  const card = createInlineFileCard(doc, attachment);
  range.insertNode(card);
  const caret = doc.createTextNode("\u200b");
  card.after(caret);
  const next = doc.createRange(); next.setStart(caret, 1); next.collapse(true);
  return next;
}
