import BizError from '../error/biz-error';
import emailService from './email-service';
import accountService from './account-service';
import userService from './user-service';
import managedDomainService from './managed-domain-service';
import emailUtils from '../utils/email-utils';
import orm from '../entity/orm';
import email from '../entity/email';
import account from '../entity/account';
import { att } from '../entity/att';
import { and, eq, desc, asc, gt, count, or, like, inArray, sql } from 'drizzle-orm';
import { emailConst, isDel, attConst } from '../const/entity-const';
import { readableMailBody } from '../utils/mail-text';
import { ownedMailIdentities, replyRecipientLists } from '../utils/mail-recipients';
import { sendLimits } from '../utils/send-validator';

function textToHtml(text) {
	return String(text || '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;')
		.replace(/\n/g, '<br>');
}

function optionalBoolean(value, name) {
	if (value === undefined) return undefined;
	if (typeof value === 'boolean') return value;
	if (value === 'true') return true;
	if (value === 'false') return false;
	throw new BizError(`${name} must be true or false.`, 400);
}

function parseListQuery(input = {}) {
	const q = input || {};
	const page = q.page === undefined ? 1 : Number(q.page);
	const size = q.size === undefined ? 20 : Number(q.size);
	if (!Number.isInteger(page) || page < 1) throw new BizError('Invalid page number.');
	if (!Number.isInteger(size) || size < 1 || size > 50) throw new BizError('Invalid page size.');
	const accountId = q.accountId === undefined || q.accountId === '' ? null : Number(q.accountId);
	const type = q.type !== undefined ? Number(q.type) : 0;
	if (q.q !== undefined && typeof q.q !== 'string') throw new BizError('Search keyword must be a string.');
	const keyword = (q.q || '').trim();
	const afterId = q.afterId === undefined ? null : Number(q.afterId);
	if (afterId !== null && (!Number.isSafeInteger(afterId) || afterId < 0)) throw new BizError('Invalid afterId.');
	if (afterId !== null && page !== 1) throw new BizError('Incremental scans require page=1.');
	const unread = optionalBoolean(q.unread, 'unread');
	const hasAtt = optionalBoolean(q.hasAtt, 'hasAtt');
	if (accountId !== null && (!Number.isInteger(accountId) || accountId <= 0)) throw new BizError('Invalid account ID.');
	if (![0, 1].includes(type)) throw new BizError('Invalid email type.');
	if (new TextEncoder().encode(keyword).length > 48) throw new BizError('Search keyword is too long.');
	return {
		page,
		size,
		offset: (page - 1) * size,
		accountId,
		type,
		keyword,
		afterId,
		unread,
		hasAtt
	};
}

async function selectOwnedEmail(c, userId, emailId) {
	const id = Number(emailId);
	if (!Number.isInteger(id) || id <= 0) return null;
	return emailService.selectById(c, id, userId);
}

async function resolveCliSender(c, userId, requestId, replyAccountId) {
	// Keep the effective sender of an existing request when the default or reply alias changes.
	const receipt = await c.env.db.prepare(`SELECT e.account_id AS accountId
		FROM send_request AS r JOIN email AS e ON e.email_id = r.email_id AND e.user_id = r.user_id
		WHERE r.user_id = ? AND r.request_id = ?`).bind(userId, String(requestId).trim()).first();
	return receipt?.accountId || replyAccountId || (await accountService.getDefaultSendAccount(c, userId))?.accountId;
}

async function sendCliMail(c, userId, params) {
	const { attachments: input = [] } = params;
	if (!Array.isArray(input)) throw new BizError('Attachments must be an array.', 400);
	if (input.length > sendLimits.maxAttachments) {
		throw new BizError(`A message can have at most ${sendLimits.maxAttachments} attachments.`, 400);
	}
	const attachments = input.map(attachment => ({
		filename: typeof attachment?.filename === 'string' ? attachment.filename : '',
		content: attachment?.content,
		type: attachment?.contentType,
	}));
	const delivery = await emailService.send(c, { ...params, attachments }, userId, { requirePayloadHash: attachments.length > 0 });
	const sent = Array.isArray(delivery) ? delivery[0] : delivery;
	return {
		id: sent.emailId,
		status: sent.status,
		requestId: sent.requestId || params.requestId,
		warning: sent.deliveryWarning || null
	};
}

const cliService = {
	async overview(c, userId) {
		const userRow = await userService.selectById(c, userId);
		if (!userRow) throw new BizError('User not found', 404);
		const [defaultSend, domainState, unreadMap, accountRows] = await Promise.all([
			accountService.getDefaultSendAccount(c, userId),
			managedDomainService.get(c),
			emailService.unReadCount(c, userId),
			c.env.db.prepare(`SELECT account_id AS id, email, name FROM account
				WHERE user_id = ? AND is_del = 0 ORDER BY sort DESC, account_id ASC`).bind(userId).all()
		]);
		const enabledDomains = new Set((domainState.entries || [])
			.filter(entry => entry.enabled)
			.map(entry => String(entry.domain || '').toLowerCase()));
		const defaultSendAccountId = defaultSend?.accountId ?? null;
		const primaryEmail = String(userRow.email || '').toLowerCase();
		return {
			email: userRow.email,
			sendCount: Number(userRow.sendCount) || 0,
			sendLimit: Number(userRow.sendLimit) || 0,
			defaultSendAccountId,
			accounts: (accountRows.results || []).map(row => ({
				id: row.id,
				email: row.email,
				name: row.name || '',
				isDefaultSend: row.id === defaultSendAccountId,
				isPrimary: String(row.email || '').toLowerCase() === primaryEmail,
				domainEnabled: enabledDomains.has(emailUtils.getDomain(row.email).toLowerCase()),
				unreadCount: Number(unreadMap[row.id] || 0)
			}))
		};
	},

	async listEmails(c, userId, query) {
		const { page, size, offset, accountId, type, keyword, afterId, unread, hasAtt } = parseListQuery(query);
		const conditions = [
			eq(email.userId, userId),
			eq(email.type, type),
			eq(email.isDel, isDel.NORMAL)
		];
		if (afterId !== null) conditions.push(gt(email.emailId, afterId));
		if (unread !== undefined) {
			conditions.push(eq(email.unread, unread ? emailConst.unread.UNREAD : emailConst.unread.READ));
		}
		if (hasAtt === true) {
			conditions.push(sql`EXISTS (
				SELECT 1 FROM attachments a WHERE a.email_id = ${email.emailId}
				AND a.user_id = ${userId} AND a.type = 0 AND a.status = 0
			)`);
		} else if (hasAtt === false) {
			conditions.push(sql`NOT EXISTS (
				SELECT 1 FROM attachments a WHERE a.email_id = ${email.emailId}
				AND a.user_id = ${userId} AND a.type = 0 AND a.status = 0
			)`);
		}
		if (accountId) conditions.push(eq(email.accountId, accountId));
		if (keyword) {
			conditions.push(or(
				like(email.subject, `%${keyword}%`),
				like(email.sendEmail, `%${keyword}%`),
				like(email.toEmail, `%${keyword}%`),
				like(email.name, `%${keyword}%`),
				like(email.text, `%${keyword}%`),
				like(email.content, `%${keyword}%`)
			));
		}

		const [list, totalRow] = await Promise.all([
			// Compute the visibility barrier in the same SELECT snapshot as the rows.
			// An earlier ID may still be saving attachments while later IDs are ready.
			orm(c).select({
				...email,
				mailbox: account.email,
				scanPendingId: afterId === null ? sql`NULL` : sql`(
					SELECT MIN(p.email_id) FROM email p WHERE p.user_id=${userId} AND p.type=${type}
					AND p.status=6 AND p.is_del=1 AND p.email_id>${afterId}
					${accountId ? sql`AND p.account_id=${accountId}` : sql``})`
			}).from(email)
				.leftJoin(account, and(eq(account.accountId, email.accountId), eq(account.userId, userId)))
				.where(and(...conditions))
				.orderBy(afterId === null ? desc(email.emailId) : asc(email.emailId))
				.limit(size)
				.offset(offset)
				.all(),
			orm(c).select({ total: count() }).from(email)
				.where(and(...conditions))
				.get()
		]);
		await emailService.emailAddReplyTo(c, list);

		const emailIds = list.map(item => item.emailId);
		const attachmentRows = emailIds.length > 0
			? await orm(c).select({ emailId: att.emailId }).from(att)
				.where(and(inArray(att.emailId, emailIds), eq(att.userId, userId), eq(att.type, 0), eq(att.status, 0)))
				.groupBy(att.emailId)
				.all()
			: [];
		const attachmentEmailIds = new Set(attachmentRows.map(item => item.emailId));
		const items = list.map(e => ({
			id: e.emailId,
			accountId: e.accountId,
			mailbox: e.mailbox || null,
			from: `${e.name || ''} <${e.sendEmail || ''}>`.trim(),
			to: e.toEmail,
			cc: e.cc,
			replyTo: e.replyTo,
			subject: e.subject,
			date: e.createTime,
			unread: e.unread === emailConst.unread.UNREAD,
			hasAtt: attachmentEmailIds.has(e.emailId)
		}));

		const pendingId = list[0]?.scanPendingId;
		const maximumId = items.length ? Math.max(...items.map(item => item.id)) : afterId;
		return {
			total: totalRow.total,
			page,
			size,
			list: items,
			nextAfterId: pendingId == null ? maximumId : Math.min(maximumId, pendingId - 1),
			scanPending: pendingId != null
		};
	},

	async getEmail(c, userId, emailId) {
		const emailRow = await selectOwnedEmail(c, userId, emailId);
		if (!emailRow) throw new BizError('邮件不存在', 404);
		const [accountRow, attList] = await Promise.all([
			c.env.db.prepare('SELECT email FROM account WHERE account_id = ? AND user_id = ?')
				.bind(emailRow.accountId, userId).first(),
			orm(c).select().from(att)
				.where(and(
					eq(att.emailId, emailRow.emailId),
					eq(att.userId, userId),
					eq(att.type, attConst.type.ATT),
					eq(att.status, attConst.status.NORMAL)
				))
				.all()
		]);
		const readable = readableMailBody(emailRow);
		return {
			id: emailRow.emailId,
			accountId: emailRow.accountId,
			mailbox: accountRow?.email || null,
			from: `${emailRow.name || ''} <${emailRow.sendEmail || ''}>`.trim(),
			to: emailRow.toEmail,
			replyTo: emailRow.replyTo,
			cc: emailRow.cc,
			bcc: emailRow.bcc,
			subject: emailRow.subject,
			date: emailRow.createTime,
			...readable,
			attachments: attList.map(a => ({
				filename: a.filename,
				size: a.size,
				mimeType: a.mimeType,
				url: `/api/cli/attachments/${a.key.split('/').map(encodeURIComponent).join('/')}`
			}))
		};
	},

	async sendEmail(c, userId, input) {
		const params = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
		if (!params.requestId) throw new BizError('requestId is required for idempotent CLI sending.');
		const { to, subject, body, cc, bcc, accountId } = params;
		if (!to || !subject) throw new BizError('to and subject are required');
		const useAccountId = accountId || await resolveCliSender(c, userId, params.requestId);
		if (!useAccountId) throw new BizError('No email account available');
		return await sendCliMail(c, userId, {
			accountId: useAccountId,
			receiveEmail: typeof to === 'string' ? [to] : to,
			subject,
			text: body || '',
			content: textToHtml(body),
			cc: cc ?? [],
			bcc: bcc ?? [],
			attachments: params.attachments,
			sendType: 'new',
			requestId: params.requestId,
		});
	},

	async replyEmail(c, userId, emailId, input) {
		const params = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
		if (!params.requestId) throw new BizError('requestId is required for idempotent CLI sending.');
		const original = await selectOwnedEmail(c, userId, emailId);
		if (!original) throw new BizError('邮件不存在', 404);
		if (params.replyAll !== undefined && typeof params.replyAll !== 'boolean') {
			throw new BizError('replyAll must be a boolean.', 400);
		}
		if (params.cc !== undefined && params.cc !== '' && !Array.isArray(params.cc)) {
			throw new BizError('Cc recipients must be an array.', 400);
		}
		// Include every mailbox, including deleted aliases, when excluding our own
		// identities. A paginated mailbox picker is not an identity authority.
		const reply = replyRecipientLists(original, await ownedMailIdentities(c, userId), params.replyAll === true);
		const replyRecipients = reply.receiveEmail;
		if (replyRecipients.length === 0) throw new BizError('No reply recipient is available for this message.', 400);
		const baseSubject = String(original.subject || '').replace(/^(?:(?:re|回复)\s*[:：]\s*)+/i, '');
		const replySubject = `Re: ${baseSubject}`;
		const quoteHeader = `\n\n--- Original message ---\nFrom: ${original.name || original.sendEmail}\nDate: ${original.createTime}\nSubject: ${original.subject}\n\n`;
		const originalBody = readableMailBody(original).body;
		const body = (params.body || '') + quoteHeader + (originalBody ? `> ${originalBody.split('\n').join('\n> ')}` : '');
		const originalAccount = await accountService.selectOwnedById(c, original.accountId, userId);
		const replyAccountId = await resolveCliSender(c, userId, params.requestId, originalAccount?.accountId);
		if (!replyAccountId) throw new BizError('No email account available');
		return await sendCliMail(c, userId, {
			accountId: replyAccountId,
			receiveEmail: replyRecipients,
			subject: replySubject,
			text: body,
			content: textToHtml(body),
			cc: [...reply.cc, ...(Array.isArray(params.cc) ? params.cc : [])],
			bcc: params.bcc ?? [],
			attachments: params.attachments,
			sendType: 'reply',
			emailId: original.emailId,
			requestId: params.requestId,
		});
	},

	async markEmailRead(c, userId, emailId, params) {
		const id = Number(emailId);
		if (!await selectOwnedEmail(c, userId, id)) throw new BizError('邮件不存在', 404);
		if (params?.unread === true) {
			await emailService.setUnread(c, { emailIds: [id] }, userId);
		} else {
			await emailService.read(c, { emailIds: [id] }, userId);
		}
	},

	async deleteEmail(c, userId, emailId) {
		const id = Number(emailId);
		if (!await selectOwnedEmail(c, userId, id)) throw new BizError('邮件不存在', 404);
		await emailService.delete(c, { emailIds: String(id) }, userId);
	}
};

export default cliService;
