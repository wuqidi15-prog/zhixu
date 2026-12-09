export const NOTE_HIGHLIGHTS = [
  { id: "yellow", label: "黄色", color: "rgb(159, 181, 50)" },
  { id: "green", label: "绿色", color: "rgb(94, 178, 125)" },
  { id: "red", label: "红色", color: "rgb(218, 105, 105)" }
] as const;

export type NoteHighlightColor = typeof NOTE_HIGHLIGHTS[number]["color"];

// Keep only the editor's palette. In particular, copied page backgrounds
// must not turn into highlighting when pasted into another task.
export function noteHighlightColor(background: string): NoteHighlightColor | null {
  const normalized = background.replace(/\s/g, "").toLowerCase();
  return NOTE_HIGHLIGHTS.find(item => item.color.replace(/\s/g, "") === normalized)?.color ?? null;
}
