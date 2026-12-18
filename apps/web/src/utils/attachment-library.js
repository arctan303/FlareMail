export const MAX_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 20 * 1024 * 1024;

// References (attachment library files) and inline uploads share one budget per message.
export function attachmentReferenceId(attachment) {
  if (!attachment || typeof attachment !== 'object') return null;
  if (typeof attachment.attachmentId === 'string' && attachment.attachmentId) return attachment.attachmentId;
  if (typeof attachment.savedAttachmentId === 'string' && attachment.savedAttachmentId) return attachment.savedAttachmentId;
  return null;
}

export function attachmentBytes(attachment) {
  const size = Number(attachment?.size);
  return Number.isFinite(size) && size > 0 ? size : 0;
}

export function validateAttachmentAddition(existing = [], incoming = []) {
  if (!incoming.length) return { ok: false, reason: 'empty' };
  for (const file of incoming) {
    const size = Number(file?.size);
    if (!Number.isFinite(size) || size <= 0) return { ok: false, reason: 'empty' };
    if (size > MAX_ATTACHMENT_BYTES) return { ok: false, reason: 'size' };
  }
  if (existing.length + incoming.length > MAX_ATTACHMENTS) return { ok: false, reason: 'count' };
  const total = existing.reduce((sum, item) => sum + attachmentBytes(item), 0)
    + incoming.reduce((sum, item) => sum + attachmentBytes(item), 0);
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) return { ok: false, reason: 'total' };
  return { ok: true };
}

export function composeAttachmentFromLibrary(file) {
  return {
    attachmentId: file.id,
    filename: file.filename,
    size: file.size,
    contentType: file.contentType,
  };
}

export function savedAttachmentDownloadUrl(id, baseUrl = '/api') {
  return `${String(baseUrl || '/api').replace(/\/$/, '')}/my/saved-attachments/${encodeURIComponent(id)}/content`;
}

export function unmatchedAttachmentDownloadUrl(emailId, attachmentId, baseUrl = '/api') {
  const query = `emailId=${encodeURIComponent(emailId)}&attachmentId=${encodeURIComponent(attachmentId)}`;
  return `${String(baseUrl || '/api').replace(/\/$/, '')}/unmatched/attachment?${query}`;
}
