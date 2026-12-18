import test from 'node:test'
import assert from 'node:assert/strict'
import { buildCliAgentPrompt } from '../src/utils/cli-agent-prompt.js'

test('the English agent prompt is the portable default', () => {
  const prompt = buildCliAgentPrompt('en', {
    brand: 'Acme Mail',
    apiBaseUrl: 'https://mail.example.com/api',
    docUrl: 'https://flaremail.arcinks.com/docs/en/cli?instance=https%3A%2F%2Fmail.example.com',
    token: '<TOKEN>',
  })
  assert.match(prompt, /You are a professional email management assistant/)
  assert.match(prompt, /Acme Mail CLI endpoints/)
  assert.match(prompt, /Authorization: Bearer <TOKEN>/)
  assert.doesNotMatch(prompt, /[\u4e00-\u9fff]/)
})

test('the Chinese prompt remains available as an explicit option', () => {
  const prompt = buildCliAgentPrompt('zh', { brand: '测试邮箱' })
  assert.match(prompt, /你是一个专业的邮件管理助手/)
  assert.match(prompt, /测试邮箱 CLI 接口/)
})

test('unknown prompt locales fall back to English', () => {
  const prompt = buildCliAgentPrompt('de', { brand: 'Acme Mail' })
  assert.match(prompt, /You are a professional email management assistant/)
  assert.doesNotMatch(prompt, /[\u4e00-\u9fff]/)
})

test('both prompts describe token scopes, 403 handling and the unread toggle', () => {
  const en = buildCliAgentPrompt('en', { token: '<TOKEN>' })
  const zh = buildCliAgentPrompt('zh', { token: '<TOKEN>' })
  for (const prompt of [en, zh]) {
    for (const scope of ['mail:read', 'mail:send', 'mail:modify', 'webhook:manage']) {
      assert.ok(prompt.includes(scope), scope)
    }
    assert.match(prompt, /403/)
    assert.match(prompt, /unread/)
  }
  assert.match(en, /403 means the token lacks the scope/)
  assert.match(zh, /403 表示当前 Token 缺少该接口所需的权限范围/)
})

test('both prompts cover the mailbox overview, filters and MCP endpoint', () => {
  const vars = { token: '<TOKEN>', apiBaseUrl: 'https://mail.example.com/api' }
  const en = buildCliAgentPrompt('en', vars)
  const zh = buildCliAgentPrompt('zh', vars)
  for (const prompt of [en, zh]) {
    for (const term of ['/cli/overview', 'defaultSendAccountId', 'hasAtt', 'https://mail.example.com/api/mcp', 'mailbox_overview', 'mark_email_read', '-32003', '/cli/attachments', 'attachmentId', 'upload_attachment', 'delete_email', 'download_attachment', 'html']) {
      assert.ok(prompt.includes(term), term)
    }
    assert.ok(!prompt.includes('/api/api/mcp'))
  }
})
