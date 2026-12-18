import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  MAX_TOTAL_ATTACHMENT_BYTES,
  attachmentReferenceId,
  attachmentBytes,
  validateAttachmentAddition,
  composeAttachmentFromLibrary,
  savedAttachmentDownloadUrl,
  unmatchedAttachmentDownloadUrl,
} from '../src/utils/attachment-library.js';

test('attachment references accept the current and legacy id fields', () => {
  assert.equal(attachmentReferenceId({ attachmentId: 'a', savedAttachmentId: 'b' }), 'a');
  assert.equal(attachmentReferenceId({ savedAttachmentId: 'legacy' }), 'legacy');
  assert.equal(attachmentReferenceId({ filename: 'inline.txt' }), null);
  assert.equal(attachmentReferenceId(null), null);
});

test('attachment byte counts ignore missing or invalid sizes', () => {
  assert.equal(attachmentBytes({ size: 12 }), 12);
  assert.equal(attachmentBytes({ size: '7' }), 7);
  assert.equal(attachmentBytes({ size: 0 }), 0);
  assert.equal(attachmentBytes({ size: -1 }), 0);
  assert.equal(attachmentBytes({ size: 'nope' }), 0);
  assert.equal(attachmentBytes(undefined), 0);
});

test('validateAttachmentAddition enforces empty, single, count and total limits', () => {
  assert.deepEqual(validateAttachmentAddition([], []), { ok: false, reason: 'empty' });
  assert.deepEqual(validateAttachmentAddition([], [{ size: 0 }]), { ok: false, reason: 'empty' });
  assert.deepEqual(validateAttachmentAddition([], [{ size: MAX_ATTACHMENT_BYTES + 1 }]), { ok: false, reason: 'size' });
  assert.deepEqual(validateAttachmentAddition(
    Array.from({ length: MAX_ATTACHMENTS }, () => ({ size: 1 })),
    [{ size: 1 }],
  ), { ok: false, reason: 'count' });
  assert.deepEqual(validateAttachmentAddition(
    [{ size: MAX_TOTAL_ATTACHMENT_BYTES - 1 }],
    [{ size: 2 }],
  ), { ok: false, reason: 'total' });
  assert.deepEqual(validateAttachmentAddition(
    [{ size: MAX_TOTAL_ATTACHMENT_BYTES - 2 }],
    [{ size: 2 }],
  ), { ok: true });
  assert.deepEqual(validateAttachmentAddition(
    Array.from({ length: MAX_ATTACHMENTS - 1 }, () => ({ size: 1 })),
    [{ size: MAX_ATTACHMENT_BYTES }],
  ), { ok: true });
});

test('library files become reference-only compose attachments', () => {
  assert.deepEqual(composeAttachmentFromLibrary({ id: 'file-1', filename: 'a.txt', size: 5, contentType: 'text/plain', userId: 9 }), {
    attachmentId: 'file-1',
    filename: 'a.txt',
    size: 5,
    contentType: 'text/plain',
  });
});

test('download URLs encode ids and normalize the API base', () => {
  assert.equal(savedAttachmentDownloadUrl('a/b c'), '/api/my/saved-attachments/a%2Fb%20c/content');
  assert.equal(savedAttachmentDownloadUrl('id', 'https://mail.example.com/api/'), 'https://mail.example.com/api/my/saved-attachments/id/content');
  assert.equal(unmatchedAttachmentDownloadUrl(12, 'att/1', '/api'), '/api/unmatched/attachment?emailId=12&attachmentId=att%2F1');
  assert.equal(unmatchedAttachmentDownloadUrl(12, 'x', ''), '/api/unmatched/attachment?emailId=12&attachmentId=x');
});
