import http from '@/axios/index.js';

const path = '/my/saved-attachments';

export function listSavedAttachments(ownerId, before) {
  return http.get(path, { params: { ownerId, before }, noMsg: true });
}

export function uploadSavedAttachment(file) {
  return http.post(path, file, { noMsg: true });
}

export function removeSavedAttachment(id) {
  return http.delete(`${path}/${id}`, { noMsg: true });
}
