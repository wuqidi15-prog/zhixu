import type { Tag, TaskList } from "../shared/types";

const CANONICAL_LIST_COLORS: Record<string, string> = {
  "收集箱": "#4772fa",
  "方向": "#8c5efa",
  "人脉": "#4772fa",
  "桃子": "#34d17b",
  "投资": "#ef4444"
};

const CANONICAL_TAG_COLORS: Record<string, string> = {
  "企业": "#ffac38",
  "安全": "#6e75f4",
  "政务": "#4ca1ff"
};

export function displayListColor(list?: Pick<TaskList, "name" | "color"> | null): string {
  if (!list) return "#8c5efa";
  return CANONICAL_LIST_COLORS[list.name.trim()] ?? list.color;
}

export function displayTagColor(tag: Pick<Tag, "name" | "color">): string {
  return CANONICAL_TAG_COLORS[tag.name.trim()] ?? tag.color;
}
