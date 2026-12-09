import type { Attachment } from "../shared/types";

const documentKinds = { doc: "word", docx: "word", xls: "excel", xlsx: "excel", pdf: "pdf" } as const;
export function documentAttachmentKind(name: string): "word" | "excel" | "pdf" | null {
  const extension = /\.([^.]+)$/.exec(name)?.[1].toLowerCase();
  return extension && Object.hasOwn(documentKinds, extension) ? documentKinds[extension as keyof typeof documentKinds] : null;
}
export const ATTACHMENT_LIMIT = 20 * 1024 * 1024;
export const TASK_ATTACHMENT_ACCEPT = [...Object.keys(documentKinds).map(ext => "." + ext), "application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/heic", "image/heif"].join(",");
export const pdfPreviewHref = (id: string) => `/?pdf=${encodeURIComponent(id)}`;

export function taskAttachmentError(file: Pick<File, "name" | "size" | "type">): string | null {
  if (isPreviewImageType(file.type)) return file.size > ATTACHMENT_LIMIT ? "图片不能超过 20 MB" : null;
  // Windows drag-and-drop may supply an empty or generic MIME type.
  if (!documentAttachmentKind(file.name)) return "仅支持图片、PDF、Word（doc、docx）和 Excel（xls、xlsx）文件";
  if (file.size > ATTACHMENT_LIMIT) return "附件不能超过 20 MB";
  return null;
}

const PREVIEW_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/heic",
  "image/heif"
]);

type ClipboardImageItem = {
  kind: string;
  type: string;
  getAsFile: () => File | null;
};

export function isPreviewImage(attachment: Pick<Attachment, "contentType">): boolean {
  return isPreviewImageType(attachment.contentType);
}

export function isPreviewImageType(contentType: string): boolean {
  return PREVIEW_IMAGE_TYPES.has(contentType.toLowerCase());
}

export function clipboardImageFile(items: ArrayLike<ClipboardImageItem>): File | null {
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (!item || item.kind !== "file") continue;
    const file = item.getAsFile();
    const contentType = (file?.type || item.type).toLowerCase();
    if (!file || !PREVIEW_IMAGE_TYPES.has(contentType)) continue;
    if (file.name.trim()) return file;
    const extension = ({
      "image/jpeg": "jpg",
      "image/png": "png",
      "image/gif": "gif",
      "image/webp": "webp",
      "image/avif": "avif",
      "image/heic": "heic",
      "image/heif": "heif"
    } as Record<string, string>)[contentType] ?? "png";
    return new File([file], `clipboard-image-${Date.now()}.${extension}`, {
      type: contentType,
      lastModified: file.lastModified || Date.now()
    });
  }
  return null;
}

export function attachmentSizeLabel(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.ceil(size / 1024)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
