// Route-level permission check. An empty or missing permKeys list means the
// login payload has not been loaded yet; navigation is allowed and the API
// remains the authority (it rejects unauthorized requests with 403).
export function canAccessRoute(meta, permKeys) {
  const required = meta?.perm;
  if (!required) return true;
  if (!Array.isArray(permKeys) || permKeys.length === 0) return true;
  const list = Array.isArray(required) ? required : [required];
  return permKeys.includes('*') || list.some(key => permKeys.includes(key));
}
