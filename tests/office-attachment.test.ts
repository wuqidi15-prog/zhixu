import { describe, expect, it } from "vitest";
import { ATTACHMENT_LIMIT, taskAttachmentError, TASK_ATTACHMENT_ACCEPT } from "../src/client/attachment-utils";

describe("Office attachment validation", () => {
  it("unifies image and document validation in the same picker", () => {
    expect(TASK_ATTACHMENT_ACCEPT).toContain('.docx');
    expect(TASK_ATTACHMENT_ACCEPT).toContain('.xlsx');
    expect(TASK_ATTACHMENT_ACCEPT).toContain('image/png');
    expect(taskAttachmentError({ name: 'photo.png', type: 'image/png', size: 100 })).toBeNull();
    expect(taskAttachmentError({ name: 'report.docx', type: '', size: 100 })).toBeNull();
    expect(taskAttachmentError({ name: 'sheet.xlsx', type: 'application/octet-stream', size: 100 })).toBeNull();
    expect(taskAttachmentError({ name: 'photo.png', type: 'image/png', size: ATTACHMENT_LIMIT + 1 })).toContain('20 MB');
    expect(taskAttachmentError({ name: 'test.exe', type: '', size: 100 })).toContain('仅支持图片');
  });
  it.each(['报告.doc', '报告.DOCX', '预算.xls', '预算.XLSX', '档案.PDF'])("accepts %s even without a MIME type", name => {
    expect(taskAttachmentError({ name, type: '', size: 1024 })).toBeNull();
  });
  it.each(['report.doc.exe', 'word', '预算.xlsx.html', 'test.zip', '档案.pdf.exe'])("rejects unsupported %s", name => {
    expect(taskAttachmentError({ name, type: 'application/octet-stream', size: 1 })).toContain("仅支持");
  });
  it.each(['报告.docx', '报告.pdf'])("applies the 20 MB limit to %s", name => {
    expect(taskAttachmentError({ name, type: '', size: ATTACHMENT_LIMIT })).toBeNull();
    expect(taskAttachmentError({ name, type: '', size: ATTACHMENT_LIMIT + 1 })).toContain('20 MB');
  });
});
