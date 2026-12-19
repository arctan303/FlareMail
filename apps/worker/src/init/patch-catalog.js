export const SCHEMA_PATCH_CATALOG = [
	{ version: 1200, label: 'v1.2.0', descKey: 'schemaPatch1200' },
];

export const LATEST_SCHEMA_VERSION = 1200;
export const MIN_UPGRADE_SCHEMA_VERSION = 332;

export function getPatchMeta(version) {
	const numeric = Number(version);
	const match = SCHEMA_PATCH_CATALOG.find(p => p.version === numeric);
	if (match) return match;
	return {
		version: numeric,
		label: `v${numeric}`,
		descKey: 'schemaPatchGeneric',
	};
}
