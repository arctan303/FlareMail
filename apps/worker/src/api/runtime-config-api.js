import app from '../hono/hono';
import result from '../model/result';
import BizError from '../error/biz-error';
import { isAdmin } from '../security/admin-identity';
import recentAuthService from '../service/recent-auth-service';
import runtimeConfigService from '../service/runtime-config-service';
import {
	readLimitedJsonObject,
	requireSameOrigin,
	requireSameOriginRead,
} from '../utils/request-guard';

function requireAdministrator(c) {
	if (!isAdmin(c.get('user'))) throw new BizError('Administrator access required', 403);
}

app.get('/setting/runtime', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOriginRead(c);
	return c.json(result.ok(await runtimeConfigService.get(c)));
});

app.put('/setting/runtime', async c => {
	c.header('Cache-Control', 'no-store');
	requireAdministrator(c);
	requireSameOrigin(c);
	await recentAuthService.requireSettings(c);
	return c.json(result.ok(await runtimeConfigService.update(c, await readLimitedJsonObject(c))));
});
