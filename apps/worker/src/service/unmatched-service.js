import BizError from '../error/biz-error';
import { assertObjectDeleteQueue } from '../utils/delete-queue-utils';
import emailService from './email-service';
import r2Service from './r2-service';
import accountService from './account-service';
import managedDomainService from './managed-domain-service';
import emailUtils from '../utils/email-utils';

const UNMATCHED_USER_ID = 0;
const UNMATCHED_ACCOUNT_ID = 0;

const unmatchedService = {
	async list(c, params) {
		let { page, size } = params;
		page = Math.max(1, Number(page) || 1);
		size = Math.min(50, Math.max(1, Number(size) || 20));
		const offset = (page - 1) * size;

		const list = await c.env.db.prepare(`
			SELECT email_id AS emailId, send_email AS sendEmail, name, to_email AS toEmail,
				subject, status, create_time AS createTime, unread
			FROM email
			WHERE user_id = ? AND account_id = ? AND is_del = 0
			ORDER BY email_id DESC
			LIMIT ? OFFSET ?
		`).bind(UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID, size, offset).all();

		const { total } = await c.env.db.prepare(`
			SELECT COUNT(*) AS total FROM email
			WHERE user_id = ? AND account_id = ? AND is_del = 0
		`).bind(UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).first();

		const rows = list.results || [];
		await emailService.emailAddReplyTo(c, rows);
		return {
			list: rows,
			total: total || 0,
			page,
			size
		};
	},

	async getDetail(c, emailId) {
		const id = Number(emailId);
		if (!Number.isInteger(id) || id <= 0) throw new BizError('Invalid email ID');

		const detail = await c.env.db.prepare(`
			SELECT email_id AS emailId, send_email AS sendEmail, name, to_email AS toEmail,
				subject, content, text, type, status, unread, create_time AS createTime,
				recipient, cc, bcc
			FROM email
			WHERE email_id = ? AND user_id = ? AND account_id = ? AND is_del = 0
		`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).first();

		if (!detail) throw new BizError('Unmatched email not found', 404);
		await emailService.emailAddReplyTo(c, [detail]);

		const attachments = await c.env.db.prepare(`
			SELECT att_id AS attachmentId, key, filename AS name, size, type
			FROM attachments
			WHERE email_id = ? AND user_id = ? AND account_id = ?
			  AND type = 0 AND status = 0
		`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).all();

		detail.attachments = attachments.results || [];
		return detail;
	},

	async getAttachment(c, emailId, attachmentId) {
		const id = Number(emailId);
		const attachment = Number(attachmentId);
		if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(attachment) || attachment <= 0) {
			throw new BizError('Attachment not found', 404);
		}
		const row = await c.env.db.prepare(`
			SELECT a.key, a.filename, a.mime_type AS mimeType
			FROM attachments a
			JOIN email e ON e.email_id = a.email_id
			WHERE e.email_id = ? AND e.user_id = ? AND e.account_id = ? AND e.is_del = 0
			  AND a.att_id = ? AND a.email_id = ? AND a.user_id = ? AND a.account_id = ?
			  AND a.type = 0 AND a.status = 0
		`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID, attachment, id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).first();
		if (!row) throw new BizError('Attachment not found', 404);
		const object = await r2Service.getObj(c, row.key);
		if (!object) throw new BizError('Attachment not found', 404);
		return { filename: row.filename, mimeType: row.mimeType, body: object.body };
	},

	async delete(c, emailId) {
		const id = Number(emailId);
		if (!Number.isInteger(id) || id <= 0) throw new BizError('Invalid email ID');

		const target = await c.env.db.prepare(`
			SELECT email_id FROM email
			WHERE email_id = ? AND user_id = ? AND account_id = ? AND is_del = 0
		`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).first();

		if (!target) throw new BizError('Unmatched email not found', 404);

		await assertObjectDeleteQueue(c);
		const colStmt = c.env.db.prepare(`PRAGMA table_info('email')`);
		const emailCols = typeof colStmt?.all === 'function' ? await colStmt.all() : { results: [] };
		const hasRawKey = (emailCols?.results || []).some(col => col.name === 'raw_key');
		const statements = [
			c.env.db.prepare(`
				INSERT OR REPLACE INTO object_delete_queue(key)
				SELECT DISTINCT key FROM attachments WHERE email_id = ? AND user_id = ? AND account_id = ?
			`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID),
		];
		if (hasRawKey) {
			statements.push(
				c.env.db.prepare(`
					INSERT OR IGNORE INTO object_delete_queue(key)
					SELECT DISTINCT raw_key FROM email WHERE email_id = ? AND user_id = ? AND account_id = ? AND raw_key <> ''
				`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID)
			);
		}
		statements.push(
			c.env.db.prepare(`DELETE FROM attachments WHERE email_id = ? AND user_id = ? AND account_id = ?`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID),
			c.env.db.prepare(`DELETE FROM email WHERE email_id = ? AND user_id = ? AND account_id = ?`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID),
		);
		await c.env.db.batch(statements);
	},

	async getPolicy(c, adminUserId) {
		const row = await c.env.db.prepare(`
			SELECT unmatched_policy FROM user WHERE user_id = ?
		`).bind(adminUserId).first();
		return row?.unmatched_policy || 'reject';
	},

	async setPolicy(c, policy, adminUserId) {
		const validPolicies = ['reject', 'drop', 'quarantine'];
		if (!validPolicies.includes(policy)) {
			throw new BizError('Invalid unmatched policy mode. Must be reject, drop, or quarantine.');
		}
		await c.env.db.prepare(`
			UPDATE user SET unmatched_policy = ? WHERE user_id = ?
		`).bind(policy, adminUserId).run();
		return { policy };
	},

	async cleanExpired(c) {
		await assertObjectDeleteQueue(c);
		const expiredRows = await c.env.db.prepare(`
			SELECT email_id FROM email
			WHERE user_id = ? AND account_id = ?
			  AND create_time < datetime('now', '-30 days')
		`).bind(UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).all();

		const expiredIds = (expiredRows.results || []).map(r => r.email_id);
		if (expiredIds.length === 0) return { cleanedCount: 0 };

		const colStmt = c.env.db.prepare(`PRAGMA table_info('email')`);
		const emailCols = typeof colStmt?.all === 'function' ? await colStmt.all() : { results: [] };
		const hasRawKey = (emailCols?.results || []).some(col => col.name === 'raw_key');
		for (const id of expiredIds) {
			const statements = [
				c.env.db.prepare(`
					INSERT OR REPLACE INTO object_delete_queue(key)
					SELECT DISTINCT key FROM attachments WHERE email_id = ? AND user_id = ? AND account_id = ?
				`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID),
			];
			if (hasRawKey) {
				statements.push(
					c.env.db.prepare(`
						INSERT OR IGNORE INTO object_delete_queue(key)
						SELECT DISTINCT raw_key FROM email WHERE email_id = ? AND user_id = ? AND account_id = ? AND raw_key <> ''
					`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID)
				);
			}
			statements.push(
				c.env.db.prepare(`DELETE FROM attachments WHERE email_id = ? AND user_id = ? AND account_id = ?`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID),
				c.env.db.prepare(`DELETE FROM email WHERE email_id = ? AND user_id = ? AND account_id = ?`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID),
			);
			await c.env.db.batch(statements);
		}
		return { cleanedCount: expiredIds.length };
	},

	async promote(c, unmatchedId, adminUserId) {
		const id = Number(unmatchedId);
		if (!Number.isSafeInteger(id) || id <= 0) {
			throw new BizError('Invalid unmatched email ID.', 400);
		}
		const row = await c.env.db.prepare(`
			SELECT email_id AS emailId, to_email AS toEmail
			FROM email
			WHERE email_id = ? AND user_id = ? AND account_id = ? AND is_del = 0
		`).bind(id, UNMATCHED_USER_ID, UNMATCHED_ACCOUNT_ID).first();
		if (!row) throw new BizError('Unmatched email not found.', 404);

		const address = String(row.toEmail || '').trim().toLowerCase();
		if (!address || !address.includes('@')) {
			throw new BizError('Invalid recipient address on quarantined email.', 400);
		}
		const domain = emailUtils.getDomain(address).toLowerCase();
		const domainState = await managedDomainService.get(c);
		const isEnabledDomain = (domainState.entries || []).some(
			entry => entry.enabled && String(entry.domain).toLowerCase() === domain
		);
		if (!isEnabledDomain) {
			throw new BizError('Recipient domain is disabled or not managed.', 403);
		}

		const existing = await accountService.selectByEmailIncludeDel(c, address);
		if (existing) {
			throw new BizError('An alias with this email address already exists.', 409);
		}

		const name = emailUtils.getName(address);
		let inserted;
		try {
			inserted = await c.env.db.prepare(`
				INSERT INTO account (email, name, user_id, status, is_del, all_receive, sort, forward_status, is_default_send, signature)
				VALUES (?, ?, ?, 0, 0, 0, 0, 0, 0, '')
				RETURNING account_id AS accountId, email, name, user_id AS userId, status, is_del AS isDel,
					all_receive AS allReceive, sort, forward_status AS forwardStatus, is_default_send AS isDefaultSend,
					signature, create_time AS createTime
			`).bind(address, name, adminUserId).first();
		} catch (error) {
			if (/UNIQUE constraint failed/i.test(String(error?.message || ''))) {
				throw new BizError('An alias with this email address already exists.', 409);
			}
			throw error;
		}
		return { account: inserted, created: true };
	}
};

export default unmatchedService;
