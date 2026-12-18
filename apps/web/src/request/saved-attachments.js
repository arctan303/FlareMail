import http from '@/axios/index.js';

const path = '/my/saved-attachments';

export function listSavedAttachments(ownerId, before, q) {
  const params = { ownerId, before };
  if (q !== undefined && q !== null && String(q).trim() !== '') params.q = String(q).trim();
  return http.get(path, { params, noMsg: true });
}

export function uploadSavedAttachment(file) {
  return http.post(path, file, { noMsg: true });
}

export function renameSavedAttachment(id, filename, ownerId) {
  return http.patch(`${path}/${id}`, { filename, ...(ownerId === undefined ? {} : { ownerId }) }, { noMsg: true });
}

export function removeSavedAttachment(id) {
  return http.delete(`${path}/${id}`, { noMsg: true });
}
