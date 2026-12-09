export const RICH_NOTE_PREFIX = "richhtml:";

export type MarkdownBoldPart = {
  text: string;
  strong: boolean;
};

export function splitMarkdownBoldText(value: string): MarkdownBoldPart[] {
  const parts: MarkdownBoldPart[] = [];
  const pattern = /\*\*([^*\r\n]+?)\*\*/g;
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(value)) !== null) {
    if (match.index > cursor) parts.push({ text: value.slice(cursor, match.index), strong: false });
    parts.push({ text: match[1], strong: true });
    cursor = match.index + match[0].length;
  }

  if (cursor < value.length) parts.push({ text: value.slice(cursor), strong: false });
  return parts.length > 0 ? parts : [{ text: value, strong: false }];
}

export function noteToPlainText(note: string): string {
  if (!note.startsWith(RICH_NOTE_PREFIX)) return note;
  return note
    .slice(RICH_NOTE_PREFIX.length)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<hr\s*\/?>/gi, "\n")
    .replace(/<li(?:\s[^>]*)?>/gi, "• ")
    .replace(/<\/(?:div|h[1-6]|li|ol|p|ul)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
