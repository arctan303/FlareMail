<template>
  <div class="setting-card arc-card">
    <!-- 卡片头部：标题与功能描述 -->
    <div class="card-header">
      <div class="header-left">
        <div class="header-icon">
          <Icon icon="solar:code-square-linear" width="20" height="20" />
        </div>
        <div>
          <h3 class="card-title arc-serif-title">{{ $t('cliAccessTitle') }}</h3>
          <p class="card-desc">{{ $t('cliAccessDesc') }}</p>
        </div>
      </div>
      <div class="header-actions">
        <el-button plain class="sub-action-btn" tag="a" :href="docUrl" target="_blank" rel="noopener noreferrer">
          <Icon icon="solar:book-linear" width="16" height="16" class="btn-icon" />
          {{ $t('cliDocsBtn') }}
        </el-button>
        <el-button
          v-if="!upgradeRequired && loaded && !loadError"
          type="primary"
          class="arc-btn primary-action"
          :disabled="atLimit || loading"
          @click="openCreateDialog"
        >
          <Icon icon="solar:add-circle-linear" width="16" height="16" class="btn-icon" />
          {{ $t('cliTokenCreate') }}
        </el-button>
      </div>
    </div>

    <!-- 卡片主体 -->
    <div class="card-body">
      <!-- 旧库回落：未应用 330 时保留单 Token 操作 -->
      <template v-if="upgradeRequired">
        <el-alert type="info" :closable="false" show-icon :title="$t('cliTokenUpgradeRequired')" />

        <div v-if="!userStore.user.hasCliToken && !legacyToken" class="action-row">
          <el-button type="primary" class="arc-btn primary-action" :loading="legacyBusy" @click="doLegacyGenerate">
            {{ $t('cliGenToken') }}
          </el-button>
        </div>

        <div v-else-if="legacyToken" class="cli-result-block">
          <el-alert type="success" :closable="false" show-icon :title="$t('cliTokenGeneratedAlert')" style="margin-bottom: 14px;" />
          <div class="inline-form">
            <el-input v-model="legacyToken" readonly style="max-width: 360px;" />
            <el-button type="primary" class="arc-btn primary-action" @click="doCopyLegacyToken">
              {{ $t('cliCopyToken') }}
            </el-button>
            <el-button plain class="sub-action-btn" tag="a" :href="docUrl" target="_blank" rel="noopener noreferrer">
              <Icon icon="solar:book-linear" width="16" height="16" class="btn-icon" />
              {{ $t('cliViewDocs') }}
            </el-button>
          </div>
        </div>

        <div v-else class="cli-status-block">
          <p class="cli-token-placeholder">{{ $t('cliTokenActive') }}</p>
          <div class="action-row">
            <el-button type="danger" plain class="arc-btn" :loading="legacyBusy" @click="doLegacyRotate">
              {{ $t('cliRotateToken') }}
            </el-button>
            <el-button text type="danger" :loading="legacyBusy" @click="doLegacyRevoke">
              {{ $t('cliRevokeOnly') }}
            </el-button>
          </div>
        </div>
      </template>

      <!-- 多 Token 管理 -->
      <template v-else>
        <p v-if="!loaded && loading" class="cli-token-placeholder">{{ $t('loading') }}</p>

        <div v-else-if="loadError" class="cli-empty">
          <p class="cli-token-placeholder">{{ loadError }}</p>
          <el-button plain class="sub-action-btn" @click="loadTokens">{{ $t('cliTokenReload') }}</el-button>
        </div>

        <div v-else-if="!tokens.length" class="cli-empty">
          <p class="cli-token-placeholder">{{ $t('cliTokenEmpty') }}</p>
          <el-button type="primary" class="arc-btn primary-action" @click="openCreateDialog">
            <Icon icon="solar:add-circle-linear" width="16" height="16" class="btn-icon" />
            {{ $t('cliTokenCreate') }}
          </el-button>
        </div>

        <template v-else>
          <div class="token-list">
            <div v-for="item in tokens" :key="item.id" class="token-row">
              <div class="token-main">
                <div class="token-title-line">
                  <span class="token-name">{{ item.name }}</span>
                  <el-tag v-if="isExpired(item)" type="danger" size="small" disable-transitions>
                    {{ $t('cliTokenExpired') }}
                  </el-tag>
                </div>
                <div class="token-scopes">
                  <el-tooltip v-for="scope in item.scopes" :key="scope" :content="scopeDesc(scope)" placement="top">
                    <el-tag size="small" type="info" disable-transitions class="scope-tag">{{ scope }}</el-tag>
                  </el-tooltip>
                </div>
                <div class="token-meta">
                  <span>{{ $t('cliTokenCreatedAt', { time: formatTime(item.createdAt) }) }}</span>
                  <span>{{ item.lastUsedAt ? $t('cliTokenLastUsed', { time: formatTime(item.lastUsedAt) }) : $t('cliTokenNeverUsed') }}</span>
                  <span>{{ item.expiresAt ? $t('cliTokenExpiresAt', { time: formatTime(item.expiresAt) }) : $t('cliTokenNeverExpires') }}</span>
                </div>
              </div>
              <el-button
                text
                type="danger"
                :loading="revokingId === item.id"
                :disabled="!!revokingId"
                @click="doRevoke(item)"
              >
                {{ $t('cliTokenRevoke') }}
              </el-button>
            </div>
          </div>
          <p v-if="atLimit" class="cli-limit-hint">{{ $t('cliTokenLimitReached', { limit }) }}</p>
        </template>
      </template>
    </div>

    <!-- 新建 Token 弹窗 -->
    <el-dialog
      v-model="createVisible"
      :title="$t('cliTokenCreateTitle')"
      width="520px"
      class="arc-card cli-token-dialog"
      :close-on-click-modal="false"
    >
      <div class="create-form">
        <div class="field-item">
          <label class="field-label" for="cli-token-name">{{ $t('cliTokenName') }}</label>
          <el-input
            id="cli-token-name"
            v-model="form.name"
            :placeholder="$t('cliTokenNamePlaceholder')"
            maxlength="64"
            show-word-limit
            @keyup.enter="submitCreate"
          />
        </div>

        <div class="field-item">
          <label class="field-label">{{ $t('cliTokenScopes') }}</label>
          <div class="preset-row">
            <span class="preset-label">{{ $t('cliTokenPresets') }}</span>
            <el-button
              v-for="preset in PRESETS"
              :key="preset.key"
              size="small"
              :type="activePreset === preset.key ? 'primary' : ''"
              :plain="activePreset !== preset.key"
              @click="applyPreset(preset)"
            >
              {{ $t(preset.labelKey) }}
            </el-button>
          </div>
          <el-checkbox-group v-model="form.scopes" class="scope-group">
            <el-checkbox v-for="scope in SCOPES" :key="scope" :value="scope" class="scope-check">
              <span class="scope-code">{{ scope }}</span>
              <span class="scope-desc">{{ scopeDesc(scope) }}</span>
            </el-checkbox>
          </el-checkbox-group>
        </div>

        <div class="field-item">
          <label class="field-label" for="cli-token-expiry">{{ $t('cliTokenExpiry') }}</label>
          <el-select id="cli-token-expiry" v-model="form.expiry" class="expiry-select">
            <el-option value="never" :label="$t('cliTokenExpiryNever')" />
            <el-option value="30" :label="$t('cliTokenExpiry30')" />
            <el-option value="90" :label="$t('cliTokenExpiry90')" />
            <el-option value="365" :label="$t('cliTokenExpiry365')" />
          </el-select>
        </div>
      </div>

      <template #footer>
        <el-button @click="createVisible = false">{{ $t('cancel') }}</el-button>
        <el-button type="primary" class="arc-btn" :loading="submitting" @click="submitCreate">
          {{ $t('cliTokenCreateBtn') }}
        </el-button>
      </template>
    </el-dialog>

    <!-- 新建成功：一次性展示明文 -->
    <el-dialog
      v-model="createdVisible"
      :title="$t('cliTokenCreateTitle')"
      width="560px"
      class="arc-card cli-token-dialog"
      :close-on-click-modal="false"
      @closed="clearCreatedToken"
    >
      <div class="created-block">
        <el-alert type="success" :closable="false" show-icon :title="$t('cliTokenGeneratedAlert')" />
        <p class="created-name">{{ $t('cliTokenCreatedFor', { name: createdName }) }}</p>
        <div class="inline-form">
          <el-input :model-value="createdToken" readonly class="token-value-input" />
          <el-button type="primary" class="arc-btn primary-action" @click="doCopyCreatedToken">
            {{ $t('cliCopyToken') }}
          </el-button>
        </div>
      </div>

      <template #footer>
        <el-button plain class="sub-action-btn" tag="a" :href="docUrl" target="_blank" rel="noopener noreferrer">
          <Icon icon="solar:book-linear" width="16" height="16" class="btn-icon" />
          {{ $t('cliViewDocs') }}
        </el-button>
        <el-button type="primary" class="arc-btn" @click="createdVisible = false">{{ $t('close') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import dayjs from 'dayjs'
import { Icon } from "@iconify/vue"
import { useUserStore } from "@/store/user.js"
import { genCliToken, revokeCliToken, cliTokenList, createCliToken, revokeCliTokenById } from "@/request/my.js"
import { ElMessage, ElMessageBox } from 'element-plus'
import { runConfirmedAction } from '@/utils/recent-auth.js'
import { useSettingStore } from '@/store/setting.js'
import { cliDocsUrl } from '@/utils/cli-docs.js'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const props = defineProps({
  runSensitive: { type: Function, required: true }
})

const SCOPES = ['mail:read', 'mail:send', 'mail:modify', 'webhook:manage']
const SCOPE_LABEL_KEYS = {
  'mail:read': 'cliTokenScopeMailRead',
  'mail:send': 'cliTokenScopeMailSend',
  'mail:modify': 'cliTokenScopeMailModify',
  'webhook:manage': 'cliTokenScopeWebhookManage',
}
const PRESETS = [
  { key: 'read', scopes: ['mail:read'], labelKey: 'cliTokenPresetRead' },
  { key: 'mail', scopes: ['mail:read', 'mail:send', 'mail:modify'], labelKey: 'cliTokenPresetMail' },
  { key: 'all', scopes: [...SCOPES], labelKey: 'cliTokenPresetAll' },
]
const DEFAULT_LIMIT = 10

const userStore = useUserStore()
const settingStore = useSettingStore()

const loaded = ref(false)
const loading = ref(false)
const loadError = ref('')
const upgradeRequired = ref(false)
const tokens = ref([])
const limit = ref(DEFAULT_LIMIT)

const createVisible = ref(false)
const submitting = ref(false)
const form = reactive({ name: '', scopes: ['mail:read'], expiry: 'never' })

const createdVisible = ref(false)
const createdToken = ref('')
const createdName = ref('')

const revokingId = ref('')

const legacyToken = ref('')
const legacyBusy = ref(false)

const docUrl = computed(() => cliDocsUrl(window.location.origin, settingStore.lang))
const atLimit = computed(() => tokens.value.length >= limit.value)
const activePreset = computed(() => {
  const key = [...form.scopes].sort().join(',')
  const preset = PRESETS.find(item => [...item.scopes].sort().join(',') === key)
  return preset?.key || ''
})

function showActionError(error, fallback) {
  if (Number(error?.code) === 401) return
  ElMessage({
    message: Number(error?.code) === 428
      ? t('authStateExpiredMsg')
      : (error?.message || fallback),
    type: 'error',
    plain: true
  })
}

function formatTime(ms) {
  if (!ms) return ''
  return dayjs(Number(ms)).format('YYYY-MM-DD HH:mm')
}

function isExpired(item) {
  return !!item.expiresAt && Number(item.expiresAt) <= Date.now()
}

function scopeDesc(scope) {
  const key = SCOPE_LABEL_KEYS[scope]
  return key ? t(key) : scope
}

function applyPreset(preset) {
  form.scopes = [...preset.scopes]
}

async function loadTokens() {
  if (loading.value) return
  loading.value = true
  loadError.value = ''
  try {
    const res = await cliTokenList({ noMsg: true })
    upgradeRequired.value = res?.upgradeRequired === true
    limit.value = Number(res?.limit) > 0 ? Number(res.limit) : DEFAULT_LIMIT
    if (upgradeRequired.value) {
      tokens.value = []
    } else {
      tokens.value = Array.isArray(res?.tokens) ? res.tokens : []
      userStore.user.hasCliToken = tokens.value.length > 0
    }
  } catch (error) {
    const code = Number(error?.code)
    if (code !== 401) {
      loadError.value = code ? (error?.message || t('cliTokenLoadFailed')) : t('cliTokenLoadFailed')
    }
  } finally {
    loading.value = false
    loaded.value = true
  }
}

function openCreateDialog() {
  if (atLimit.value || loading.value) return
  form.name = ''
  form.scopes = ['mail:read']
  form.expiry = 'never'
  createVisible.value = true
}

function expiryToMs(expiry) {
  if (!expiry || expiry === 'never') return null
  const days = Number(expiry)
  if (!Number.isFinite(days) || days <= 0) return null
  return Date.now() + days * 24 * 60 * 60 * 1000
}

async function submitCreate() {
  if (submitting.value) return
  const name = form.name.trim()
  if (!name) {
    ElMessage({ message: t('cliTokenNameInvalid'), type: 'error', plain: true })
    return
  }
  if (!form.scopes.length) {
    ElMessage({ message: t('cliTokenScopesRequired'), type: 'error', plain: true })
    return
  }

  submitting.value = true
  try {
    const payload = { name, scopes: [...form.scopes], expiresAt: expiryToMs(form.expiry) }
    const result = await props.runSensitive(
      t('cliTokenCreateTitle'),
      () => createCliToken(payload, { noMsg: true })
    )
    if (result?.status !== 'completed') return

    const created = result.value
    if (!created?.token) throw new Error(t('cliNoTokenReturned'))

    if (created.item) {
      tokens.value = [created.item, ...tokens.value.filter(item => item.id !== created.item.id)]
      userStore.user.hasCliToken = tokens.value.length > 0
    } else {
      await loadTokens()
    }
    createVisible.value = false
    createdToken.value = created.token
    createdName.value = created.item?.name || name
    createdVisible.value = true
  } catch (error) {
    showActionError(error, t('cliGenFailedMsg'))
  } finally {
    submitting.value = false
  }
}

function clearCreatedToken() {
  createdToken.value = ''
  createdName.value = ''
}

async function doRevoke(item) {
  if (revokingId.value) return
  try {
    await runConfirmedAction(
      () => ElMessageBox.confirm(
        t('cliTokenRevokeConfirmMsg', { name: item.name }),
        t('cliTokenRevokeConfirmTitle'),
        { confirmButtonText: t('cliRevokeConfirmBtn'), cancelButtonText: t('cancel'), type: 'warning' }
      ),
      async () => {
        revokingId.value = item.id
        await revokeCliTokenById(item.id, { noMsg: true })
        tokens.value = tokens.value.filter(token => token.id !== item.id)
        userStore.user.hasCliToken = tokens.value.length > 0
        ElMessage({ message: t('cliRevokedMsg'), type: 'success', plain: true })
      }
    )
  } catch (error) {
    showActionError(error, t('cliRevokeFailedMsg'))
  } finally {
    revokingId.value = ''
  }
}

async function generateLegacyToken() {
  const res = await genCliToken({ noMsg: true })
  if (!res?.token) throw new Error(t('cliNoTokenReturned'))
  legacyToken.value = res.token
  userStore.user.hasCliToken = true
}

async function doLegacyGenerate() {
  if (legacyBusy.value) return
  legacyBusy.value = true
  try {
    await props.runSensitive(t('cliGenToken'), () => generateLegacyToken())
  } catch (error) {
    showActionError(error, t('cliGenFailedMsg'))
  } finally {
    legacyBusy.value = false
  }
}

async function doLegacyRotate() {
  if (legacyBusy.value) return
  legacyBusy.value = true
  try {
    await props.runSensitive(t('cliRotateTokenTitle'), () => runConfirmedAction(
      () => ElMessageBox.confirm(
        t('cliRotateConfirm'),
        t('cliRotateTokenTitle'),
        { confirmButtonText: t('cliRotateConfirmBtn'), cancelButtonText: t('cancel'), type: 'warning' }
      ),
      generateLegacyToken
    ))
  } catch (error) {
    showActionError(error, t('cliRotateFailedMsg'))
  } finally {
    legacyBusy.value = false
  }
}

async function doLegacyRevoke() {
  if (legacyBusy.value) return
  legacyBusy.value = true
  try {
    await runConfirmedAction(
      () => ElMessageBox.confirm(
        t('cliRevokeConfirm'),
        t('cliRevokeTitle'),
        { confirmButtonText: t('cliRevokeConfirmBtn'), cancelButtonText: t('cancel'), type: 'warning' }
      ),
      async () => {
        await revokeCliToken({ noMsg: true })
        legacyToken.value = ''
        userStore.user.hasCliToken = false
        ElMessage({ message: t('cliRevokedMsg'), type: 'success', plain: true })
      }
    )
  } catch (error) {
    showActionError(error, t('cliRevokeFailedMsg'))
  } finally {
    legacyBusy.value = false
  }
}

async function copyText(text, successMsg = t('copiedToClipboard')) {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage({ message: successMsg, type: 'success', plain: true })
  } catch {
    ElMessage({ message: t('copyFailedManualMsg'), type: 'warning', plain: true })
  }
}

async function doCopyCreatedToken() {
  await copyText(createdToken.value, t('cliTokenCopied'))
}

async function doCopyLegacyToken() {
  await copyText(legacyToken.value, t('cliTokenCopied'))
}

onMounted(loadTokens)
</script>

<style scoped lang="scss">
.setting-card {
  padding: 24px 28px;
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 14px;

  .card-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--line);

    .header-left {
      display: flex;
      align-items: center;
      gap: 12px;

      .header-icon {
        width: 36px;
        height: 36px;
        border-radius: 9px;
        background: color-mix(in srgb, var(--accent) 12%, transparent);
        color: var(--accent);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }

      .card-title {
        font-size: 16.5px;
        font-weight: 600;
        color: var(--text-strong);
        margin: 0 0 2px 0;
      }

      .card-desc {
        font-size: 12.5px;
        color: var(--muted);
        margin: 0;
      }
    }

    .header-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
  }

  .card-body {
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding-top: 18px;
  }
}

.action-row {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
}

.inline-form {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.sub-action-btn {
  color: var(--muted);
  border-color: var(--line);
  background: transparent;
  font-size: 13px;
  font-weight: 400;

  &:hover {
    color: var(--accent);
    border-color: color-mix(in srgb, var(--accent) 40%, var(--line));
    background: color-mix(in srgb, var(--accent) 6%, transparent);
  }
}

.cli-token-placeholder {
  font-size: 13.5px;
  color: var(--text-muted);
  margin: 0 0 14px;
}

.cli-empty {
  display: flex;
  flex-direction: column;
  align-items: flex-start;

  .cli-token-placeholder {
    margin-bottom: 12px;
  }
}

.cli-limit-hint {
  margin: 0;
  font-size: 12.5px;
  color: var(--muted);
}

.token-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
}

.token-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;

  & + .token-row {
    border-top: 1px solid var(--line);
  }

  .token-main {
    display: flex;
    flex-direction: column;
    gap: 8px;
    min-width: 0;
  }

  .token-title-line {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }

  .token-name {
    font-size: 14px;
    font-weight: 600;
    color: var(--text-strong);
    overflow-wrap: anywhere;
  }

  .token-scopes {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
  }

  .scope-tag {
    font-family: var(--font-mono);
  }

  .token-meta {
    display: flex;
    align-items: center;
    gap: 14px;
    flex-wrap: wrap;
    font-size: 12.5px;
    color: var(--muted);
  }
}

.create-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 4px 0;

  .field-item {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .field-label {
    font-size: 13px;
    font-weight: 500;
    color: var(--text-strong);
  }
}

.preset-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;

  .preset-label {
    font-size: 12.5px;
    color: var(--muted);
    margin-right: 2px;
  }
}

.scope-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.scope-check {
  height: auto;
  margin-right: 0;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  align-items: flex-start;

  :deep(.el-checkbox__input) {
    margin-top: 2px;
  }

  :deep(.el-checkbox__label) {
    display: flex;
    flex-direction: column;
    gap: 2px;
    white-space: normal;
    line-height: 1.4;
  }

  .scope-code {
    font-family: var(--font-mono);
    font-size: 12.5px;
    color: var(--text-strong);
  }

  .scope-desc {
    font-size: 12px;
    color: var(--muted);
  }
}

.expiry-select {
  width: 100%;
}

.created-block {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 0;

  .created-name {
    margin: 0;
    font-size: 13px;
    color: var(--text);
  }

  .token-value-input {
    flex: 1;
    min-width: 240px;
  }
}

.btn-icon {
  margin-right: 4px;
  flex-shrink: 0;
}

:global(.cli-token-dialog) {
  max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px);
  overflow-y: auto;
}

@media (max-width: 767px) {
  .token-row {
    flex-direction: column;
    align-items: flex-start;

    > .el-button {
      align-self: flex-end;
    }
  }
}
</style>
