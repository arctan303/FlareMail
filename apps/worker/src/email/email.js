import PostalMime from 'postal-mime';
import emailService from '../service/email-service';
import accountService from '../service/account-service';
import settingService from '../service/setting-service';
import attService from '../service/att-service';
import constant from '../const/constant';
import fileUtils from '../utils/file-utils';
import { emailConst, isDel, settingConst } from '../const/entity-const';
import emailUtils from '../utils/email-utils';

import userService from '../service/user-service';
import sanitizeEmailHtml from '../utils/html-sanitizer';
import codeExtractor from '../utils/code-extractor';
import { selectPersistedAdmin } from '../security/admin-identity';
import { inboundAttachmentLimitReason, inboundRawLimitReason } from '../utils/inbound-mail-limits';
import managedDomainService from '../service/managed-domain-service';
import bridgeService from '../service/bridge-service';
import { markExternalIngress } from '../utils/mail-ingress';

const RAW_HEADER_ALLOWLIST = new Map([
	['received', 'Received'],
	['received-spf', 'Received-SPF'],
	['authentication-results', 'Authentication-Results'],
	['dkim-signature', 'DKIM-Signature'],
	['return-path', 'Return-Path'],
	['message-id', 'Message-ID'],
	['date', 'Date'],
	['from', 'From'],
	['to', 'To'],
	['cc', 'Cc'],
	['reply-to', 'Reply-To'],
	['subject', 'Subject'],
	['list-unsubscribe', 'List-Unsubscribe'],
]);
const MAX_RAW_HEADERS_BYTES = 16 * 1024;

function captureRawHeaders(parsedHeaders = []) {
	const encoder = new TextEncoder();
	const lines = [];
	let bytes = 0;
	for (const header of parsedHeaders || []) {
		const rawKey = String(header?.key || '').trim();
		const canonicalKey = RAW_HEADER_ALLOWLIST.get(rawKey.toLowerCase());
		if (!canonicalKey) continue;
		const value = String(header?.value ?? '').replace(/[\r\n]+/g, ' ').trim();
		const line = `${canonicalKey}: ${value}`;
		const lineBytes = encoder.encode(lines.length > 0 ? `\r\n${line}` : line).byteLength;
		if (bytes + lineBytes > MAX_RAW_HEADERS_BYTES) break;
		lines.push(line);
		bytes += lineBytes;
	}
	return lines.join('\r\n');
}

export async function email(message, env, ctx) {
	try {
		const rawLimitReason = inboundRawLimitReason(Number(message.rawSize));
		if (rawLimitReason) {
			message.setReject(rawLimitReason);
			return;
		}

		const {
			receive,
			blackSubject,
			blackContent,
			blackFrom
		} = await settingService.query({ env }, { populateCache: false });

		if (receive === settingConst.receive.CLOSE) {
			message.setReject('Service suspended');
			return;
		}
		if (!await managedDomainService.containsEmail({ env }, message.to)) {
			message.setReject('Recipient mail domain is disabled or not configured');
			return;
		}

		const rawMessage = await new Response(message.raw).arrayBuffer();
		const bufferedRawLimitReason = inboundRawLimitReason(rawMessage.byteLength);
		if (bufferedRawLimitReason) {
			message.setReject(bufferedRawLimitReason);
			return;
		}
		const parsedEmail = await PostalMime.parse(rawMessage);
		const parsedAttachments = parsedEmail.attachments || [];
		const attachmentLimitReason = inboundAttachmentLimitReason(parsedAttachments);
		if (attachmentLimitReason) {
			message.setReject(attachmentLimitReason);
			return;
		}
		if (checkBlock(blackSubject, blackContent, blackFrom, parsedEmail)) {
			message.setReject('Message rejected');
			return;
		}

		let account = await accountService.selectByEmail({ env }, message.to);
		let userRow = null;
		if (account) {
			userRow = await userService.selectByIdIncludeDel({ env }, account.userId);
			if (!userRow || userRow.isDel !== isDel.NORMAL) {
				account = null;
				userRow = null;
			}
		}
		if (!account) {
			const adminRow = await selectPersistedAdmin({ env });
			const policy = adminRow?.unmatchedPolicy || 'reject';

			if (policy === 'drop') {
				return;
			}
			if (policy !== 'quarantine') {
				message.setReject('Recipient not found');
				return;
			}
		}



		if (!parsedEmail.to) {
			parsedEmail.to = [{ address: message.to, name: emailUtils.getName(message.to) }];
		}

		const toName = parsedEmail.to.find(item => item.address === message.to)?.name || '';
		const code = codeExtractor.extract({
			subject: parsedEmail.subject,
			text: parsedEmail.text,
			html: parsedEmail.html
		});

		const params = {
			toEmail: message.to,
			toName,
			sendEmail: parsedEmail.from.address,
			name: parsedEmail.from.name || emailUtils.getName(parsedEmail.from.address),
			subject: parsedEmail.subject,
			code,
			content: sanitizeEmailHtml(parsedEmail.html),
			text: parsedEmail.text,
			cc: parsedEmail.cc ? JSON.stringify(parsedEmail.cc) : '[]',
			bcc: parsedEmail.bcc ? JSON.stringify(parsedEmail.bcc) : '[]',
			recipient: JSON.stringify(parsedEmail.to),
			inReplyTo: parsedEmail.inReplyTo,
			relation: parsedEmail.references,
			messageId: parsedEmail.messageId,
			replyTo: parsedEmail.replyTo || [],
			userId: account ? account.userId : 0,
			accountId: account ? account.accountId : 0,
			isDel: isDel.DELETE,
			status: emailConst.status.SAVING,
			rawHeaders: captureRawHeaders(parsedEmail.headers),
		};

		const attachments = [];
		const cidAttachments = [];
		for (const item of parsedAttachments) {
			const attachment = { ...item };
			attachment.key = constant.ATTACHMENT_PREFIX
				+ await fileUtils.createAttachmentKey(attachment.content, item.filename);
			attachment.size = item.content.length ?? item.content.byteLength;
			attachments.push(attachment);
			if (attachment.contentId) {
				cidAttachments.push(attachment);
			}
		}

		if (!await managedDomainService.containsEmail({ env }, message.to)) {
			message.setReject('Recipient mail domain is disabled or not configured');
			return;
		}
		let emailRow = await emailService.receive({ env }, params, cidAttachments);
		await markExternalIngress({env},emailRow.emailId);
		if (env.r2) {
			try {
				const emailCols = await env.db.prepare(`PRAGMA table_info('email')`).all();
				const hasRawCols = (emailCols.results || []).some(col => col.name === 'raw_key');
				if (hasRawCols) {
					const rawKey = `raw/${emailRow.emailId}.eml`;
					await env.r2.put(rawKey, rawMessage, {
						httpMetadata: { contentType: 'message/rfc822' },
					});
					await env.db.prepare(`UPDATE email SET raw_key = ?, raw_size = ? WHERE email_id = ?`)
						.bind(rawKey, rawMessage.byteLength, emailRow.emailId)
						.run();
				}
			} catch (rawErr) {
				console.warn('Failed to archive raw inbound EML to R2', rawErr?.message || rawErr?.name || 'unknown error');
			}
		}
		attachments.forEach(attachment => {
			attachment.emailId = emailRow.emailId;
			attachment.userId = emailRow.userId;
			attachment.accountId = emailRow.accountId;
		});

		let attachmentSaveFailed = false;
		try {
			if (attachments.length > 0) {
				await attService.addAtt({ env }, attachments);
			}
		} catch (error) {
			attachmentSaveFailed = true;
			console.error('Failed to save attachments', error?.message || error?.name || 'unknown error');
		}
		if (attachmentSaveFailed) {
			await env.db.prepare(`
				UPDATE email
				SET is_del = ?, status = ?, message = ?
				WHERE email_id = ?
			`).bind(
				isDel.NORMAL,
				emailConst.status.FAILED,
				JSON.stringify({ message: 'One or more attachments could not be stored; forwarding was skipped.' }),
				emailRow.emailId,
			).run();
			return;
		}

		emailRow = await emailService.completeReceive(
			{ env },
			account ? emailConst.status.RECEIVE : emailConst.status.NOONE,
			emailRow.emailId
		);

		if (account && account.userId) {
			await bridgeService.recordChange(
				{ env, executionCtx: ctx },
				account.userId,
				emailRow.emailId,
				'upsert',
				'new_mail'
			);
		}

		const forwardTarget = String(userRow?.forwardEmail || '').trim().toLowerCase();
		const envelopeFrom = String(message.from || '').trim().toLowerCase();
		const headerFrom = String(parsedEmail.from?.address || '').trim().toLowerCase();
		const isSelfForward = Boolean(forwardTarget) && (envelopeFrom === forwardTarget || headerFrom === forwardTarget);

		if (
			!isSelfForward &&
			!(parsedEmail.headers || []).some(header => String(header.key).toLowerCase() === 'x-flaremail-forwarded' && String(header.value).trim() === '1') &&
			userRow &&
			userRow.isDel === isDel.NORMAL &&
			userRow.status === 0 &&
			userRow.forwardStatus === settingConst.forwardStatus.OPEN &&
			userRow.forwardEmail
		) {
			const isPrimary = !account || account.email.toLowerCase() === userRow.email.toLowerCase();
			const isForwardingAllowed = isPrimary ? userRow.mainForwardStatus === 0 : account.forwardStatus === 0;
			if (isForwardingAllowed) {
				try {
					await message.forward(userRow.forwardEmail);
				} catch (error) {
					console.error('Failed to forward received email', error?.message || error?.name || 'unknown error');
				}
			}
		}

	} catch (error) {
		if (/Managed domain is inactive\./i.test(String(error?.cause?.cause?.message || error?.cause?.message || error?.message || ''))) {
			message.setReject('Recipient mail domain is disabled or not configured');
			return;
		}
		console.error('Failed to receive email', error?.message || error?.name || 'unknown error');
		throw error;
	}
}

function checkBlock(blackSubjectStr, blackContentStr, blackFromStr, parsedEmail) {
	const blackFromList = blackFromStr ? blackFromStr.split(',').filter(item => item) : [];
	const blackContentList = blackContentStr ? blackContentStr.split(',').filter(item => item) : [];
	const blackSubjectList = blackSubjectStr ? blackSubjectStr.split(',').filter(item => item) : [];

	for (const blackSubject of blackSubjectList) {
		if (parsedEmail.subject?.includes(blackSubject)) {
			return true;
		}
	}

	for (const blackContent of blackContentList) {
		if (parsedEmail.html?.includes(blackContent) || parsedEmail.text?.includes(blackContent)) {
			return true;
		}
	}

	for (const blackFrom of blackFromList) {
		if (
			parsedEmail.from.address === blackFrom ||
			emailUtils.getDomain(parsedEmail.from.address) === blackFrom
		) {
			return true;
		}
	}

	return false;
}
