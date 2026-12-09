import BizError from '../error/biz-error';
import constant from '../const/constant';
import { attConst } from '../const/entity-const';
import { t } from '../i18n/i18n';
import fileUtils from '../utils/file-utils';
import { normalizeAttachment, sendLimits, validatePreparedAttachments } from '../utils/send-validator';

const savedType = attConst.type.SAVED;
const pageSize = 30;
const projection = 'key, filename, size, mime_type AS contentType';
const savedScope = `user_id=? AND type=${savedType} AND email_id=0 AND account_id=0`;
const availableScope = `${savedScope} AND status=${attConst.status.NORMAL}`;
const activeUser = 'EXISTS (SELECT 1 FROM user WHERE user_id=? AND is_del=0 AND status=0)';

function positiveCursor(value) {
	const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
	if (!Number.isSafeInteger(id) || id <= 0) throw new BizError(t('savedAttachmentInvalid'), 400);
	return id;
}

function fileId(value) {
	if (typeof value !== 'string' || value.length !== 36 || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)) {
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

function verifyOwner(userId, ownerId) {
	if (ownerId !== undefined && String(ownerId) !== String(userId)) {
		throw new BizError(t('savedAttachmentOwnerChanged'), 409);
	}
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

export function splitSavedAttachments(attachments) {
	if (!Array.isArray(attachments)) return null;
	if (!attachments.some(item => item && Object.hasOwn(item, 'savedAttachmentId'))) return null;
	if (attachments.length > sendLimits.maxAttachments) throw new BizError(t('attLimit'), 400);
	const uploaded = [];
	const references = new Map();
	const seen = new Set();
	for (const [index, item] of attachments.entries()) {
		if (!item || !Object.hasOwn(item, 'savedAttachmentId')) {
			uploaded.push(item);
			continue;
		}
		const id = fileId(item.savedAttachmentId);
		if (seen.has(id)) throw new BizError(t('savedAttachmentInvalid'), 400);
		seen.add(id);
		references.set(index, id);
	}
	return { uploaded, references };
}

export const savedAttachmentService = {
	async list(c, userId, { before, ownerId }) {
		verifyOwner(userId, ownerId);
		const reason = await unavailableReason(c);
		if (reason) return { userId, available: false, unavailableReason: reason, items: [], nextBefore: null };
		const cursor = before === undefined ? null : positiveCursor(before);
		const rows = (await c.env.db.prepare(`SELECT att_id AS cursor, ${projection} FROM attachments
			WHERE ${availableScope}${cursor === null ? '' : ' AND att_id<?'} ORDER BY att_id DESC LIMIT ?`)
			.bind(userId, ...(cursor === null ? [] : [cursor]), pageSize + 1).all()).results;
		const page = rows.slice(0, pageSize);
		return { userId, available: true, items: page.map(catalogItem), nextBefore: rows.length > pageSize ? page.at(-1).cursor : null };
	},

	async upload(c, userId, input) {
		verifyOwner(userId, input?.ownerId);
		await requireAvailable(c);
		if (typeof input?.filename !== 'string' || typeof input?.content !== 'string'
			|| (input.contentType != null && typeof input.contentType !== 'string')) throw new BizError(t('savedAttachmentInvalid'), 400);
		const attachment = normalizeAttachment({ filename: input.filename, content: input.content, contentType: input.contentType });
		if (!attachment.filename.isWellFormed()) throw new BizError(t('savedAttachmentInvalid'), 400);
		validatePreparedAttachments([attachment]);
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

	async resolve(c, userId, references, uploaded, otherAttachments) {
		await requireAvailable(c);
		const ids = [...references.values()];
		const keys = ids.map(objectKey);
		const rows = (await c.env.db.prepare(`SELECT ${projection} FROM attachments WHERE ${availableScope}
			AND key IN (${keys.map(() => '?').join(',')})`).bind(userId, ...keys).all()).results;
		if (rows.length !== ids.length) throw notFound();
		validatePreparedAttachments(otherAttachments, rows);
		const byKey = new Map(rows.map(row => [row.key, row]));
		const attachments = [];
		let uploadIndex = 0;
		for (let index = 0; index < uploaded.length + references.size; index++) {
			if (!references.has(index)) {
				attachments.push(uploaded[uploadIndex++]);
				continue;
			}
			const row = byKey.get(objectKey(references.get(index)));
			if (!row) throw notFound();
			const object = await c.env.r2.get(row.key);
			if (!object || object.size !== row.size) throw notFound();
			const content = new Uint8Array(await object.arrayBuffer());
			attachments.push({ filename: row.filename, type: row.contentType, content });
		}
		return { attachments, ids };
	},

	async attachToEmail(c, userId, accountId, emailId, ids) {
		const keys = ids.map(objectKey);
		const selected = `${availableScope} AND key IN (${keys.map(() => '?').join(',')})`;
		try {
			await c.env.db.batch([
				c.env.db.prepare('DELETE FROM installation_guard'),
				c.env.db.prepare(`INSERT INTO installation_guard(valid) SELECT CASE WHEN
					(SELECT COUNT(*) FROM attachments WHERE ${selected})=? AND ${activeUser} THEN 1 ELSE 0 END`)
					.bind(userId, ...keys, keys.length, userId),
				c.env.db.prepare(`INSERT INTO attachments(user_id,email_id,account_id,key,filename,mime_type,size)
					SELECT user_id,?,?,key,filename,mime_type,size FROM attachments WHERE ${selected}`)
					.bind(emailId, accountId, userId, ...keys),
				c.env.db.prepare('DELETE FROM installation_guard'),
			]);
		} catch (error) {
			if (/CHECK constraint failed|constraint.*valid/i.test(String(error?.message || ''))) throw notFound();
			throw error;
		}
	},
};
