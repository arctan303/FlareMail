import BizError from '../error/biz-error';
import constant from '../const/constant';
import { attConst } from '../const/entity-const';
import { t } from '../i18n/i18n';
import fileUtils from '../utils/file-utils';
import r2Service from './r2-service';
import { normalizeAttachment, sendLimits, validatePreparedAttachments } from '../utils/send-validator';

const savedType = attConst.type.SAVED;
const mailType = attConst.type.ATT;
const pageSize = 30;
const projection = 'key, filename, size, mime_type AS contentType';
const libraryScope = `user_id=? AND type=${savedType} AND email_id=0 AND account_id=0`;
const availableScope = `${libraryScope} AND status=${attConst.status.NORMAL}`;
// The library accepts every non-embedded attachment the user owns: library uploads
// and attachments already stored on the user's messages. Inline body images stay
// excluded so they cannot be re-attached accidentally.
const referenceableScope = `user_id=? AND status=${attConst.status.NORMAL} AND ((type=${savedType} AND email_id=0 AND account_id=0) OR (type=${mailType} AND email_id>0))`;
const activeUser = 'EXISTS (SELECT 1 FROM user WHERE user_id=? AND is_del=0 AND status=0)';
// Prefer the mutable library row (renames apply there) over older sent copies.
const preferredRow = 'CASE WHEN type=2 AND email_id=0 THEN 0 ELSE 1 END';
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// fileUtils.createAttachmentKey produces `<32 hex hash>-<32 hex unique><optional .ext>`.
const legacyKeyPattern = /^[0-9a-f]{32}-[0-9a-f]{32}(?:\.[A-Za-z0-9]+)?$/;
// 65 key characters plus the longest allowed filename extension (255).
const maxFileIdLength = 320;

function positiveCursor(value) {
	const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
	if (!Number.isSafeInteger(id) || id <= 0) throw new BizError(t('savedAttachmentInvalid'), 400);
	return id;
}

function fileId(value) {
	if (typeof value !== 'string' || value.length > maxFileIdLength || !(uuidPattern.test(value) || legacyKeyPattern.test(value))) {
		throw new BizError(t('savedAttachmentInvalid'), 400);
	}
	return value;
}

function objectKey(id) {
	return `${constant.ATTACHMENT_PREFIX}${id}`;
}

function catalogItem({ key, filename, size, contentType }) {
	return { id: key.slice(constant.ATTACHMENT_PREFIX.length), filename, size, contentType };
}

export function attachmentIdFromKey(key) {
	if (typeof key !== 'string' || !key.startsWith(constant.ATTACHMENT_PREFIX)) return null;
	const id = key.slice(constant.ATTACHMENT_PREFIX.length);
	return id.length <= maxFileIdLength && (uuidPattern.test(id) || legacyKeyPattern.test(id)) ? id : null;
}

function verifyOwner(userId, ownerId) {
	if (ownerId !== undefined && String(ownerId) !== String(userId)) {
		throw new BizError(t('savedAttachmentOwnerChanged'), 409);
	}
}

function likePattern(value) {
	return `%${value.replace(/[\\%_]/g, '\\$&')}%`;
}

async function unavailableReason(c) {
	if (!c.env.r2) return 'r2';
	const ready = await c.env.db.prepare(`SELECT 1 AS ready
		WHERE EXISTS (SELECT 1 FROM schema_migrations WHERE version=329)
		AND EXISTS (SELECT 1 FROM pragma_table_info('send_request') WHERE name='payload_hash')
		AND (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('object_delete_queue','installation_guard'))=2`).first();
	return ready ? null : 'upgrade';
}

async function requireAvailable(c) {
	const reason = await unavailableReason(c);
	if (reason) throw new BizError(t(reason === 'r2' ? 'savedAttachmentNeedsR2' : 'savedAttachmentNeedsUpgrade'), 503);
}

function notFound() {
	return new BizError(t('savedAttachmentNotFound'), 404);
}

function hasReference(item) {
	return Boolean(item) && typeof item === 'object'
		&& (Object.hasOwn(item, 'attachmentId') || Object.hasOwn(item, 'savedAttachmentId'));
}

function referenceId(item) {
	const hasCurrent = Object.hasOwn(item, 'attachmentId');
	const hasLegacy = Object.hasOwn(item, 'savedAttachmentId');
	if (hasCurrent && hasLegacy && item.attachmentId !== item.savedAttachmentId) {
		throw new BizError(t('savedAttachmentInvalid'), 400);
	}
	return fileId(hasCurrent ? item.attachmentId : item.savedAttachmentId);
}

export function splitSavedAttachments(attachments) {
	if (!Array.isArray(attachments)) return null;
	if (!attachments.some(hasReference)) return null;
	if (attachments.length > sendLimits.maxAttachments) throw new BizError(t('attLimit'), 400);
	const uploaded = [];
	const references = new Map();
	const seen = new Set();
	for (const [index, item] of attachments.entries()) {
		if (!hasReference(item)) {
			uploaded.push(item);
			continue;
		}
		const id = referenceId(item);
		if (seen.has(id)) throw new BizError(t('savedAttachmentInvalid'), 400);
		seen.add(id);
		references.set(index, id);
	}
	return { uploaded, references };
}

function validateUploadInput(input) {
	if (typeof input?.filename !== 'string' || typeof input?.content !== 'string'
		|| (input.contentType != null && typeof input.contentType !== 'string')) {
		throw new BizError(t('savedAttachmentInvalid'), 400);
	}
	const attachment = normalizeAttachment({ filename: input.filename, content: input.content, contentType: input.contentType });
	if (!attachment.filename.isWellFormed()) throw new BizError(t('savedAttachmentInvalid'), 400);
	return attachment;
}

async function storeUpload(c, userId, attachment) {
	const bytes = fileUtils.base64ToUint8Array(attachment.content);
	const key = objectKey(crypto.randomUUID());
	// Queue the unique key before R2 I/O. If the upload or database commit
	// is interrupted, the cleanup job can collect it after the grace period.
	await c.env.db.prepare('INSERT INTO object_delete_queue(key) VALUES (?)').bind(key).run();
	await c.env.r2.put(key, bytes, { httpMetadata: { contentType: attachment.type } });
	const [catalog] = await c.env.db.batch([
		c.env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size,type)
			SELECT ?,0,0,?,?,?,?,? WHERE ${activeUser} RETURNING ${projection}`)
			.bind(userId, key, attachment.filename, attachment.type, bytes.byteLength, savedType, userId),
		c.env.db.prepare(`DELETE FROM object_delete_queue WHERE key=?
			AND EXISTS (SELECT 1 FROM attachments WHERE key=? AND ${availableScope})`).bind(key, key, userId),
	]);
	if (!catalog.results.length) throw new BizError(t('authExpired'), 401);
	return catalogItem(catalog.results[0]);
}

export const savedAttachmentService = {
	async list(c, userId, { before, ownerId, q } = {}) {
		verifyOwner(userId, ownerId);
		const reason = await unavailableReason(c);
		if (reason) return { userId, available: false, unavailableReason: reason, items: [], nextBefore: null };
		const cursor = before === undefined || before === null || before === '' ? null : positiveCursor(before);
		if (q !== undefined && typeof q !== 'string') throw new BizError(t('savedAttachmentInvalid'), 400);
		const keyword = typeof q === 'string' ? q.trim() : '';
		if (new TextEncoder().encode(keyword).length > 128) throw new BizError(t('savedAttachmentInvalid'), 400);
		const rows = (await c.env.db.prepare(`SELECT att_id AS cursor, ${projection} FROM attachments
			WHERE ${availableScope}${cursor === null ? '' : ' AND att_id<?'}${keyword ? " AND filename LIKE ? ESCAPE '\\'" : ''}
			ORDER BY att_id DESC LIMIT ?`)
			.bind(userId, ...(cursor === null ? [] : [cursor]), ...(keyword ? [likePattern(keyword)] : []), pageSize + 1).all()).results;
		const page = rows.slice(0, pageSize);
		return { userId, available: true, items: page.map(catalogItem), nextBefore: rows.length > pageSize ? page.at(-1).cursor : null };
	},

	async upload(c, userId, input) {
		verifyOwner(userId, input?.ownerId);
		await requireAvailable(c);
		const attachment = validateUploadInput(input);
		validatePreparedAttachments([attachment]);
		return await storeUpload(c, userId, attachment);
	},

	async uploadMany(c, userId, inputs, ownerId) {
		verifyOwner(userId, ownerId);
		await requireAvailable(c);
		if (!Array.isArray(inputs) || inputs.length === 0) throw new BizError(t('savedAttachmentInvalid'), 400);
		if (inputs.length > sendLimits.maxAttachments) throw new BizError(t('attLimit'), 400);
		const prepared = inputs.map(validateUploadInput);
		validatePreparedAttachments(prepared);
		const items = [];
		for (const attachment of prepared) items.push(await storeUpload(c, userId, attachment));
		return items;
	},

	async rename(c, userId, value, input) {
		const key = objectKey(fileId(value));
		verifyOwner(userId, input?.ownerId);
		await requireAvailable(c);
		const filename = typeof input?.filename === 'string' ? input.filename.trim() : '';
		if (!filename || filename.length > 255 || /[\r\n\0]/.test(filename) || !filename.isWellFormed()) {
			throw new BizError(t('savedAttachmentInvalid'), 400);
		}
		const row = await c.env.db.prepare(`UPDATE attachments SET filename=? WHERE key=? AND ${availableScope}
			RETURNING ${projection}`).bind(filename, key, userId).first();
		if (!row) throw notFound();
		return catalogItem(row);
	},

	async remove(c, userId, value) {
		const key = objectKey(fileId(value));
		await requireAvailable(c);
		const statements = await c.env.db.batch([
			c.env.db.prepare(`INSERT OR IGNORE INTO object_delete_queue(key) SELECT key FROM attachments
				WHERE key=? AND ${availableScope}`).bind(key, userId),
			c.env.db.prepare(`DELETE FROM attachments WHERE key=? AND ${availableScope} RETURNING key`).bind(key, userId),
		]);
		if (!statements[1].results.length) throw notFound();
	},

	async open(c, userId, value) {
		const key = objectKey(fileId(value));
		if (!c.env.r2) throw new BizError(t('savedAttachmentNeedsR2'), 503);
		const row = await c.env.db.prepare(`SELECT ${projection} FROM attachments WHERE ${referenceableScope}
			AND key=? ORDER BY ${preferredRow}, att_id DESC LIMIT 1`).bind(userId, key).first();
		if (!row) throw notFound();
		const object = await r2Service.getObj(c, key);
		if (!object || !object.body || object.size !== row.size) throw notFound();
		return { ...catalogItem(row), body: object.body };
	},

	async resolve(c, userId, references, uploaded, otherAttachments) {
		await requireAvailable(c);
		const ids = [...references.values()];
		const keys = ids.map(objectKey);
		const rows = (await c.env.db.prepare(`SELECT ${projection} FROM attachments WHERE ${referenceableScope}
			AND key IN (${keys.map(() => '?').join(',')}) ORDER BY ${preferredRow}, att_id DESC`).bind(userId, ...keys).all()).results;
		const byKey = new Map();
		for (const row of rows) if (!byKey.has(row.key)) byKey.set(row.key, row);
		if (byKey.size !== ids.length) throw notFound();
		validatePreparedAttachments(otherAttachments, [...byKey.values()]);
		const attachments = [];
		let uploadIndex = 0;
		for (let index = 0; index < uploaded.length + references.size; index++) {
			if (!references.has(index)) {
				attachments.push(uploaded[uploadIndex++]);
				continue;
			}
			const row = byKey.get(objectKey(references.get(index)));
			if (!row) throw notFound();
			const object = await r2Service.getObj(c, row.key);
			if (!object || object.size !== row.size) throw notFound();
			const content = new Uint8Array(await object.arrayBuffer());
			attachments.push({ filename: row.filename, type: row.contentType, content });
		}
		return { attachments, ids };
	},

	async attachToEmail(c, userId, accountId, emailId, ids) {
		const keys = ids.map(objectKey);
		const selected = `${referenceableScope} AND key IN (${keys.map(() => '?').join(',')})`;
		try {
			await c.env.db.batch([
				c.env.db.prepare('DELETE FROM installation_guard'),
				c.env.db.prepare(`INSERT INTO installation_guard(valid) SELECT CASE WHEN
					(SELECT COUNT(DISTINCT key) FROM attachments WHERE ${selected})=? AND ${activeUser} THEN 1 ELSE 0 END`)
					.bind(userId, ...keys, keys.length, userId),
				c.env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size)
					SELECT user_id,?,?,key,filename,mime_type,size FROM (
						SELECT user_id,key,filename,mime_type,size,
							ROW_NUMBER() OVER (PARTITION BY key ORDER BY ${preferredRow}, att_id DESC) AS position
						FROM attachments WHERE ${selected}
					) WHERE position=1`)
					.bind(emailId, accountId, userId, ...keys),
				c.env.db.prepare('DELETE FROM installation_guard'),
			]);
		} catch (error) {
			if (/CHECK constraint failed|constraint.*valid/i.test(String(error?.message || ''))) throw notFound();
			throw error;
		}
	},
};

export { referenceableScope, libraryScope, availableScope };
