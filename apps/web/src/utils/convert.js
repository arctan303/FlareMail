export function cvtR2Url(key) {
    if (!key) {
        return ''
    }

    if (key.startsWith('https://')) {
        return key
    }

    return key
}

export function toOssDomain(domain) {

    if (!domain) {
        return ''
    }

    if (!domain.startsWith('http')) {
        return 'https://' + domain
    }

    if (domain.endsWith("/")) {
        domain = domain.slice(0, -1);
    }

    return domain
}

export function toPrivateAttachmentUrl(key) {
    if (!key) return ''
    if (key.startsWith('/api/attachment/')) return key
    const normalized = key.replace(/^\/+/, '')
    return '/api/attachment/' + normalized
        .split('/')
        .map(segment => encodeURIComponent(segment))
        .join('/')
}
