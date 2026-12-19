import app from '../hono/hono';
import accountService from '../service/account-service';
import result from '../model/result';
import userContext from '../security/user-context';
import securityService from '../service/security-service';

app.get('/account/list', async (c) => {
	const list = await accountService.list(c, c.req.query(), userContext.getUserId(c));
	return c.json(result.ok(list));
});

app.post('/account/add', async (c) => {
	const account = await accountService.add(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok(account));
});

app.delete('/account/delete', async (c) => {
	await accountService.delete(c, c.req.query(), userContext.getUserId(c));
	return c.json(result.ok());
});

app.put('/account/setName', async (c) => {
	await accountService.setName(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok());
});

app.put('/account/setAllReceive', async (c) => {
	await accountService.setAllReceive(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok());
});

app.put('/account/setForward', async (c) => {
	await accountService.setForward(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok());
});

app.put('/account/setAsTop', async (c) => {
	await accountService.setAsTop(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok());
});

app.put('/account/setDefaultSend', async (c) => {
	await accountService.setDefaultSend(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok());
});

app.get('/account/getDefaultSend', async (c) => {
	const defaultSend = await accountService.getDefaultSendAccount(c, userContext.getUserId(c));
	return c.json(result.ok(defaultSend));
});

app.put('/account/signature', async (c) => {
	await securityService.rateLimit(c, 'API_RATE_LIMITER', 'account-signature', 30);
	const saved = await accountService.setSignature(c, await c.req.json(), userContext.getUserId(c));
	return c.json(result.ok(saved));
});
