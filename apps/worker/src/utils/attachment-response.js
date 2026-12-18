const safeInlineTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp']);

// RFC 6266 wants an ASCII fallback for clients that ignore filename*. Quotes,
// backslashes and control characters cannot appear in the quoted form.
export function asciiFilename(filename) {
	const cleaned = String(filename || '')
		.replace(/[^\x20-\x7e]/g, '_')
		.replace(/["\\\r\n\0]/g, '_')
		.trim();
	return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned.slice(0, 180) : 'attachment';
}

export function attachmentHeaders(filename, mimeType, { forceDownload = false } = {}) {
	const type = String(mimeType || 'application/octet-stream').toLowerCase();
	const inline = !forceDownload && safeInlineTypes.has(type);
	const name = String(filename || 'attachment');
	const wellFormed = typeof name.toWellFormed === 'function' ? name.toWellFormed() : name;
	const encoded = encodeURIComponent(wellFormed).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
	return {
		'Content-Type': inline ? type : 'application/octet-stream',
		'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${asciiFilename(name)}"; filename*=UTF-8''${encoded}`,
		'Cache-Control': 'private, no-store',
		'X-Content-Type-Options': 'nosniff',
	};
}
