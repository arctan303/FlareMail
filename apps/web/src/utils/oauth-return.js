export function authenticatedLoginTarget(/* redirect, origin */) {
    return '/'
}

export function shouldProbeAuthenticatedSession({
    hasSessionHint,
    oauthJustLoggedIn,
}) {
    return hasSessionHint === true || oauthJustLoggedIn === true
}
