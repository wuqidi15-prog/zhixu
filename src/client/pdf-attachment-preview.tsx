import { useEffect, useState } from "react";
import { pdfNavigation } from "./pdf-navigation";

const messages: Record<string, string> = {
  missing: "附件不存在或已删除。",
  login: "请先登录知序，再打开此 PDF。",
  invalid: "此文件无法预览为 PDF。",
  read: "无法读取附件，请检查网络后重试。"
};

// A fresh browser session may open a saved link before the service worker controls it.
export function PdfAttachmentPreview({ id }: { id: string }) {
  const [error, setError] = useState("");
  useEffect(() => {
    document.title = "PDF · 知序";
    const url = new URL(window.location.href);
    const problem = url.searchParams.get("problem");
    if (problem || navigator.pdfViewerEnabled === false) {
      setError(problem ? messages[problem] ?? messages.read : "此浏览器不支持 PDF 预览。");
      return;
    }
    const controller = new AbortController();
    void (async () => {
      const response = await pdfNavigation({ url, request: new Request(url, { signal: controller.signal }) });
      if (controller.signal.aborted) return;
      const failureUrl = response.headers.get("Location");
      if (failureUrl) {
        setError(messages[new URL(failureUrl).searchParams.get("problem") ?? "read"] ?? messages.read);
        return;
      }
      const file = await response.blob();
      if (!controller.signal.aborted) {
        // The browser releases this URL when the creating page unloads.
        window.location.replace(URL.createObjectURL(file));
      }
    })().catch(() => { if (!controller.signal.aborted) setError(messages.read); });
    return () => controller.abort();
  }, [id]);

  return <p className="pdf-document-status" role="status">{error
    ? <>{error} <a href={`/api/v1/attachments/${encodeURIComponent(id)}`} download>下载原件</a></>
    : "正在打开 PDF…"}</p>;
}
