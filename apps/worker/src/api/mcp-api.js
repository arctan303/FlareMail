import app from '../hono/hono';
import cliService from '../service/cli-service';
import securityService from '../service/security-service';
import userContext from '../security/user-context';
import BizError from '../error/biz-error';
import { readLimitedJson } from '../utils/req-utils';

const MAX_MCP_BODY_BYTES = 32 * 1024 * 1024;
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-06-18', '2025-03-26', '2024-11-05']);
const SERVER_INFO = { name: 'FlareMail', version: '1.0.0' };

class McpError extends Error {
	constructor(code, message) {
		super(message);
		this.code = code;
	}
}

const attachmentSchema = {
	type: 'array',
	description: 'Optional attachments. Each item needs a filename and Base64-encoded content.',
	items: {
		type: 'object',
		properties: {
			filename: { type: 'string', minLength: 1 },
			content: { type: 'string', description: 'Base64-encoded file content.' },
			contentType: { type: 'string', description: 'Optional MIME type; defaults to application/octet-stream.' }
		},
		required: ['filename', 'content'],
		additionalProperties: false
	}
};

const requestIdSchema = {
	type: 'string',
	minLength: 16,
	maxLength: 128,
	pattern: '^[A-Za-z0-9_-]{16,128}$',
	description: 'Optional idempotency key (16-128 letters, digits, underscore or hyphen). Generated when omitted; reuse the returned value when retrying.'
};

const TOOLS = [
	{
		name: 'mailbox_overview',
		scope: 'mail:read',
		description: 'Get the token owner\'s mailbox summary: login email, send quota usage (sendCount/sendLimit), effective default sender account ID, and every active mailbox with isDefaultSend, isPrimary, domainEnabled and inbox unreadCount.',
		inputSchema: { type: 'object', properties: {}, additionalProperties: false },
		handler: async (c) => {
			await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-overview', 60);
			return await cliService.overview(c, userContext.getUserId(c));
		}
	},
	{
		name: 'list_emails',
		scope: 'mail:read',
		description: 'List messages across all of your mailboxes or one mailbox. Returns pagination metadata, message ownership (accountId, mailbox), unread and attachment flags. Use afterId for incremental scans; afterId requires page=1.',
		inputSchema: {
			type: 'object',
			properties: {
				accountId: { type: 'integer', minimum: 1, description: 'Filter by one of your mailbox IDs. Omit to query all mailboxes.' },
				type: { type: 'integer', enum: [0, 1], description: '0 for received/inbox mail (default), 1 for sent mail.' },
				unread: { type: 'boolean', description: 'true returns unread mail only; false returns read mail only; omit for both.' },
				q: { type: 'string', description: 'Search subject, sender, recipient, sender name, text body and HTML source; at most 48 UTF-8 bytes.' },
				afterId: { type: 'integer', minimum: 0, description: 'Incremental scan cursor: return messages with ID greater than this value in ascending order. Requires page=1.' },
				page: { type: 'integer', minimum: 1, description: 'Page number, default 1.' },
				size: { type: 'integer', minimum: 1, maximum: 50, description: 'Page size from 1 to 50, default 20.' },
				hasAtt: { type: 'boolean', description: 'true returns messages with attachments only; false returns messages without attachments only; omit for both.' }
			},
			additionalProperties: false
		},
		handler: async (c, args) => {
			await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-emails', 60);
			return await cliService.listEmails(c, userContext.getUserId(c), args);
		}
	},
	{
		name: 'read_email',
		scope: 'mail:read',
		description: 'Read one message by ID: readable body, original plain text, attachment metadata and owning mailbox. Does not change the read/unread state; use mark_email_read for that.',
		inputSchema: {
			type: 'object',
			properties: {
				emailId: { type: 'integer', minimum: 1, description: 'Message ID.' }
			},
			required: ['emailId'],
			additionalProperties: false
		},
		handler: async (c, args) => {
			await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-email-detail', 60);
			return await cliService.getEmail(c, userContext.getUserId(c), args.emailId);
		}
	},
	{
		name: 'mark_email_read',
		scope: 'mail:modify',
		description: 'Mark one message as read, or as unread when unread=true.',
		inputSchema: {
			type: 'object',
			properties: {
				emailId: { type: 'integer', minimum: 1, description: 'Message ID.' },
				unread: { type: 'boolean', description: 'Set true to mark the message unread; omit or false to mark it read.' }
			},
			required: ['emailId'],
			additionalProperties: false
		},
		handler: async (c, args) => {
			await securityService.rateLimit(c, 'EMAIL_RATE_LIMITER', 'cli-email-read', 30);
			const userId = userContext.getUserId(c);
			await cliService.markEmailRead(c, userId, args.emailId, { unread: args.unread === true });
			return { id: args.emailId, unread: args.unread === true };
		}
	},
	{
		name: 'send_email',
		scope: 'mail:send',
		description: 'Send a plain-text email, optionally with Base64 attachments. accountId selects the sender mailbox; omit it to use the effective default sender. requestId is generated automatically when omitted; pass the returned value back on retries.',
		inputSchema: {
			type: 'object',
			properties: {
				to: {
					oneOf: [
						{ type: 'string' },
						{ type: 'array', items: { type: 'string' }, minItems: 1 }
					],
					description: 'Recipient address or array of addresses.'
				},
				subject: { type: 'string', minLength: 1, description: 'Subject line.' },
				body: { type: 'string', description: 'Plain-text message body.' },
				cc: { type: 'array', items: { type: 'string' }, description: 'Optional Cc addresses.' },
				bcc: { type: 'array', items: { type: 'string' }, description: 'Optional Bcc addresses.' },
				accountId: { type: 'integer', minimum: 1, description: 'Sender mailbox ID. Omit to use the effective default sender.' },
				requestId: requestIdSchema,
				attachments: attachmentSchema
			},
			required: ['to', 'subject', 'body'],
			additionalProperties: false
		},
		handler: async (c, args) => {
			await securityService.rateLimit(c, 'SEND_RATE_LIMITER', 'cli-email-send', 10);
			const requestId = args.requestId || crypto.randomUUID();
			return await cliService.sendEmail(c, userContext.getUserId(c), { ...args, requestId });
		}
	},
	{
		name: 'reply_email',
		scope: 'mail:send',
		description: 'Reply to one message, quoting the original. Uses the original message\'s mailbox, falling back to the effective default sender if that mailbox was deleted. requestId is generated automatically when omitted.',
		inputSchema: {
			type: 'object',
			properties: {
				emailId: { type: 'integer', minimum: 1, description: 'Message ID to reply to.' },
				body: { type: 'string', description: 'Reply text prepended above the quoted original.' },
				replyAll: { type: 'boolean', description: 'Reply to all original participants while excluding your own addresses.' },
				cc: { type: 'array', items: { type: 'string' }, description: 'Optional additional Cc addresses.' },
				bcc: { type: 'array', items: { type: 'string' }, description: 'Optional Bcc addresses.' },
				requestId: requestIdSchema,
				attachments: attachmentSchema
			},
			required: ['emailId'],
			additionalProperties: false
		},
		handler: async (c, args) => {
			await securityService.rateLimit(c, 'SEND_RATE_LIMITER', 'cli-email-reply', 10);
			const requestId = args.requestId || crypto.randomUUID();
			const { emailId, ...rest } = args;
			return await cliService.replyEmail(c, userContext.getUserId(c), emailId, { ...rest, requestId });
		}
	}
];

function validateSchema(schema, value, path = 'arguments') {
	if (!schema) return value;
	if (schema.oneOf) {
		for (const option of schema.oneOf) {
			try {
				return validateSchema(option, value, path);
			} catch (error) {
				if (!(error instanceof McpError)) throw error;
			}
		}
		throw new McpError(-32602, `${path} has an invalid type.`);
	}
	if (schema.enum && !schema.enum.includes(value)) {
		throw new McpError(-32602, `${path} must be one of: ${schema.enum.join(', ')}.`);
	}
	if (schema.type === 'object') {
		if (!value || typeof value !== 'object' || Array.isArray(value)) {
			throw new McpError(-32602, `${path} must be an object.`);
		}
		const properties = schema.properties || {};
		if (Array.isArray(schema.required)) {
			for (const key of schema.required) {
				if (!Object.hasOwn(value, key) || value[key] === undefined) {
					throw new McpError(-32602, `Missing required argument: ${path === 'arguments' ? key : `${path}.${key}`}`);
				}
			}
		}
		for (const [key, item] of Object.entries(value)) {
			const childPath = path === 'arguments' ? key : `${path}.${key}`;
			if (!Object.hasOwn(properties, key)) {
				if (schema.additionalProperties === false) {
					throw new McpError(-32602, `Unknown argument: ${childPath}`);
				}
				continue;
			}
			validateSchema(properties[key], item, childPath);
		}
		return value;
	}
	if (schema.type === 'array') {
		if (!Array.isArray(value)) throw new McpError(-32602, `${path} must be an array.`);
		if (schema.minItems !== undefined && value.length < schema.minItems) {
			throw new McpError(-32602, `${path} must have at least ${schema.minItems} item(s).`);
		}
		if (schema.items) {
			value.forEach((item, index) => validateSchema(schema.items, item, `${path}[${index}]`));
		}
		return value;
	}
	if (schema.type === 'string') {
		if (typeof value !== 'string') throw new McpError(-32602, `${path} must be a string.`);
		if (schema.minLength !== undefined && value.length < schema.minLength) {
			throw new McpError(-32602, `${path} must be at least ${schema.minLength} character(s).`);
		}
		if (schema.maxLength !== undefined && value.length > schema.maxLength) {
			throw new McpError(-32602, `${path} must be at most ${schema.maxLength} character(s).`);
		}
		if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
			throw new McpError(-32602, `${path} has an invalid format.`);
		}
		return value;
	}
	if (schema.type === 'integer') {
		if (!Number.isInteger(value)) throw new McpError(-32602, `${path} must be an integer.`);
		if (schema.minimum !== undefined && value < schema.minimum) {
			throw new McpError(-32602, `${path} must be >= ${schema.minimum}.`);
		}
		if (schema.maximum !== undefined && value > schema.maximum) {
			throw new McpError(-32602, `${path} must be <= ${schema.maximum}.`);
		}
		return value;
	}
	if (schema.type === 'boolean') {
		if (typeof value !== 'boolean') throw new McpError(-32602, `${path} must be a boolean.`);
		return value;
	}
	return value;
}

function rpcResult(id, result) {
	return { jsonrpc: '2.0', id, result };
}

function rpcError(id, code, message) {
	return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

async function dispatch(c, method, params) {
	if (method === 'initialize') {
		const requested = params && typeof params === 'object' ? params.protocolVersion : undefined;
		return {
			protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION,
			capabilities: { tools: { listChanged: false } },
			serverInfo: SERVER_INFO,
			instructions: 'FlareMail MCP server. Tools follow the scopes of the CLI token used for authentication. Start with mailbox_overview to discover mailboxes, then list_emails/read_email; send_email can select a mailbox with accountId, while reply_email always uses the original message\'s mailbox.'
		};
	}
	if (method === 'ping') return {};
	if (method === 'tools/list') {
		const scopes = new Set(c.get('cliToken')?.scopes || []);
		return {
			tools: TOOLS.filter(tool => scopes.has(tool.scope)).map(tool => ({
				name: tool.name,
				description: tool.description,
				inputSchema: tool.inputSchema
			}))
		};
	}
	if (method === 'tools/call') {
		if (!params || typeof params !== 'object' || Array.isArray(params)) {
			throw new McpError(-32602, 'Invalid params.');
		}
		if (typeof params.name !== 'string' || !params.name) {
			throw new McpError(-32602, 'Tool name is required.');
		}
		const tool = TOOLS.find(item => item.name === params.name);
		if (!tool) throw new McpError(-32602, `Unknown tool: ${params.name}`);
		const scopes = new Set(c.get('cliToken')?.scopes || []);
		if (!scopes.has(tool.scope)) {
			throw new McpError(-32003, `Missing required scope: ${tool.scope}`);
		}
		const args = validateSchema(tool.inputSchema, params.arguments === undefined ? {} : params.arguments);
		try {
			const data = await tool.handler(c, args);
			return { content: [{ type: 'text', text: JSON.stringify(data) }] };
		} catch (error) {
			if (error instanceof BizError) {
				return {
					content: [{ type: 'text', text: JSON.stringify({ error: error.message, status: error.code }) }],
					isError: true
				};
			}
			throw error;
		}
	}
	throw new McpError(-32601, `Method not found: ${method}`);
}

app.all('/mcp', async (c) => {
	c.header('Cache-Control', 'no-store');
	if (c.req.method !== 'POST') {
		c.header('Allow', 'POST');
		return c.json(rpcError(null, -32000, 'Method not allowed. Use POST for MCP JSON-RPC requests.'), 405);
	}

	let payload;
	try {
		payload = await readLimitedJson(c, MAX_MCP_BODY_BYTES, {
			tooLargeMessage: 'Request body is too large.',
			invalidMessage: 'Invalid JSON request body.'
		});
	} catch (error) {
		if (error instanceof BizError) {
			const code = error.code === 413 ? -32600 : -32700;
			return c.json(rpcError(null, code, error.message), error.code);
		}
		throw error;
	}

	if (Array.isArray(payload)) {
		return c.json(rpcError(null, -32600, 'Batch requests are not supported.'), 400);
	}
	if (!payload || typeof payload !== 'object') {
		return c.json(rpcError(null, -32600, 'Invalid Request'), 400);
	}
	const hasId = Object.prototype.hasOwnProperty.call(payload, 'id');
	const id = hasId ? payload.id : null;
	if (payload.jsonrpc !== '2.0' || typeof payload.method !== 'string' || !payload.method) {
		return c.json(rpcError(id, -32600, 'Invalid Request'), 400);
	}
	if (!hasId) {
		return c.body(null, 202);
	}

	try {
		const result = await dispatch(c, payload.method, payload.params);
		return c.json(rpcResult(id, result));
	} catch (error) {
		if (error instanceof McpError) {
			return c.json(rpcError(id, error.code, error.message));
		}
		if (error instanceof BizError) {
			return c.json(rpcError(id, -32603, error.message));
		}
		console.error(error);
		return c.json(rpcError(id, -32603, 'Internal error'));
	}
});
