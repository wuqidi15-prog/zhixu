import { noteHighlightColor } from "./note-highlight";

/**
 * Normalize browser clipboard markup before passing it to the note sanitizer.
 * Chrome includes computed styles on copied text, including the page background.
 * Keep supported text formatting without carrying the source page's theme.
 */
export function normalizeNoteClipboardHtml(html: string): string {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  parsed.querySelectorAll("script, style, link, meta, iframe, object, embed, template, svg, math").forEach(node => node.remove());

  // Attachments belong to their original task. Preserve their names as text;
  // copying a note must not create a second delete control for the same file.
  parsed.querySelectorAll("[data-inline-file-id], [data-inline-attachment-id]").forEach(node => {
    const name = node.getAttribute("data-file-name") || node.querySelector("img")?.getAttribute("alt") || "";
    node.replaceWith(parsed.createTextNode(name));
  });
  parsed.querySelectorAll("img").forEach(node => node.replaceWith(parsed.createTextNode(node.alt)));
  parsed.querySelectorAll("button").forEach(node => node.remove());

  for (const node of parsed.body.querySelectorAll<HTMLElement>("span, font")) {
    const style = node.style;
    const weight = style.fontWeight;
    const decoration = style.textDecorationLine || style.textDecoration;
    const wrappers = [
      weight === "bold" || weight === "bolder" || Number(weight) >= 600 ? "strong" : "",
      /^(italic|oblique)/.test(style.fontStyle) ? "em" : "",
      decoration.includes("underline") ? "u" : "",
      decoration.includes("line-through") ? "s" : ""
    ].filter(Boolean);
    for (const tag of wrappers) {
      const wrapper = parsed.createElement(tag);
      wrapper.append(...Array.from(node.childNodes));
      node.append(wrapper);
    }
    const highlight = noteHighlightColor(style.backgroundColor);
    node.removeAttribute("style");
    if (highlight) node.style.backgroundColor = highlight;
  }
  for (const node of parsed.body.querySelectorAll<HTMLElement>("b, strong, i, em, u, s, strike, mark")) {
    const highlight = noteHighlightColor(node.style.backgroundColor);
    node.removeAttribute("style");
    if (highlight) node.style.backgroundColor = highlight;
  }
  return parsed.body.innerHTML;
}
