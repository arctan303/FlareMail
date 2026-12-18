import BizError from '../error/biz-error';
import { readLimitedBytes } from './req-utils';

const MAX_BODY_BYTES = 64 * 1024;

export async function readLimitedJsonObject(c) {
	const bytes = await readLimitedBytes(c, MAX_BODY_BYTES, 'Request body is too large.');
	let value;
	try {
		value = JSON.parse(new TextDecoder().decode(bytes));
	} catch {
		throw new BizError('Invalid request body.');
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new BizError('Invalid request body.');
	}
	return value;
}

export function requireSameOrigin(c) {
	const origin = c.req.header('Origin');
	if (!origin || origin !== new URL(c.req.url).origin) {
		throw new BizError('Same-origin request required.', 403);
	}
}

export function requireSameOriginRead(c) {
	const origin = c.req.header('Origin');
	const fetchSite = String(c.req.header('Sec-Fetch-Site') || '').toLowerCase();
	if ((origin && origin !== new URL(c.req.url).origin)
		|| (fetchSite && !['same-origin', 'none'].includes(fetchSite))) {
		throw new BizError('Same-origin request required.', 403);
	}
}
