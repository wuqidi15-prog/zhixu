// Workbox serializes this handler into the service worker, so keep it self-contained.
export async function pdfNavigation({ url, request }: { url: URL; request: Request }): Promise<Response> {
  const id = url.searchParams.get("pdf")!;
  const path = `/api/v1/attachments/${encodeURIComponent(id)}`;
  const failed = (reason: string) => {
    const retry = new URL("/", url);
    retry.searchParams.set("pdf", id);
    retry.searchParams.set("problem", reason);
    return Response.redirect(retry.href, 302);
  };
  try {
    const response = await fetch(new URL(path, url), {
      credentials: "same-origin", cache: "no-store", signal: request.signal
    });
    if (!response.ok) return failed(response.status === 404 ? "missing" : response.status === 401 ? "login" : "read");
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const file = await response.blob();
    if (!/\.pdf$/i.test(disposition) || !(await file.slice(0, 1024).text()).includes("%PDF-")) return failed("invalid");
    const headers = new Headers(response.headers);
    headers.delete("Content-Encoding");
    headers.set("Content-Length", String(file.size));
    headers.set("Content-Type", "application/pdf");
    headers.set("Content-Disposition", disposition.replace(/^attachment/i, "inline"));
    headers.set("Cache-Control", "private, no-store");
    return new Response(file, { headers });
  } catch {
    return failed("read");
  }
}
