export const SCHEMA_PATCH_CATALOG = [
	{ version: 1200, label: 'v1.2.0', descKey: 'schemaPatch1200' },
	{ version: 1201, label: 'v1.2.1', descKey: 'schemaPatch1201' },
	{ version: 1202, label: 'v1.2.2', descKey: 'schemaPatch1202' },
];

export const LATEST_SCHEMA_VERSION = 1202;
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
