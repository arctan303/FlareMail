<template>
  <section class="setting-card">
    <div class="card-header">
      <div class="header-left-group">
        <div class="header-icon"><Icon icon="solar:global-linear" width="20" height="20" /></div>
        <h3 class="card-title">{{ $t('sysBridgeTitle') }}</h3>
        <el-tag size="small" type="warning" effect="plain">Beta</el-tag>
      </div>
      <el-switch
        v-model="draft.enabled"
        :aria-label="$t('sysBridgeTitle')"
        :disabled="!loaded || state.upgradeRequired || working"
      />
    </div>

    <div class="card-body">
      <p class="card-desc">{{ $t('sysBridgeDesc') }}</p>

      <p v-if="loadError" class="feedback feedback-error" role="alert">
        {{ loadError }}
        <el-button link :loading="loading" @click="load">{{ $t('sysReload') }}</el-button>
      </p>

      <el-alert
        v-else-if="state.upgradeRequired"
        type="info"
        :closable="false"
        show-icon
        :title="$t('sysBridgeUpgradeRequired')"
      />

      <template v-else-if="loaded">
        <div class="field-item" :inert="working ? '' : null">
          <label class="field-label" for="bridge-domain">{{ $t('sysBridgeDomainLabel') }}</label>
          <el-input
            id="bridge-domain"
            v-model="draft.domain"
            name="bridge-domain"
            autocomplete="off"
            :placeholder="$t('sysBridgeDomainPlaceholder')"
          />
          <p class="field-hint">{{ $t('sysBridgeDomainHint') }}</p>
        </div>

        <div class="field-item" :inert="working ? '' : null">
          <label class="field-label" for="bridge-notify-port">{{ $t('sysBridgeNotifyPortLabel') }}</label>
          <el-input-number
            id="bridge-notify-port"
            v-model="draft.notifyPort"
            :min="1"
            :max="65535"
            :step="1"
            :precision="0"
            class="port-number"
          />
          <p class="field-hint">{{ $t('sysBridgeNotifyPortHint') }}</p>
        </div>

        <div class="field-item">
          <label class="field-label">{{ $t('sysBridgeSecretLabel') }}</label>
          <div class="secret-row">
            <code class="secret-preview">{{ displayedSecret }}</code>
            <div class="secret-actions">
              <el-button
                v-if="state.hasSecret && !revealedSecret"
                size="default"
                :loading="revealing"
                :disabled="working"
                @click="onReveal"
              >
                <Icon icon="solar:eye-linear" width="16" height="16" class="btn-icon" />
                <span>{{ $t('sysBridgeReveal') }}</span>
              </el-button>
              <el-button
                v-if="state.hasSecret"
                size="default"
                :loading="rotating"
                :disabled="working"
                @click="onRotate"
              >
                <Icon icon="solar:refresh-linear" width="16" height="16" class="btn-icon" />
                <span>{{ $t('sysBridgeRotate') }}</span>
              </el-button>
            </div>
          </div>
        </div>

        <div v-if="state.hasSecret && effectiveDomain" class="deploy-block">
          <div class="deploy-head">
            <span class="field-label">{{ $t('sysBridgeDeployTitle') }}</span>
            <div class="deploy-head-actions">
              <el-radio-group v-model="commandMode" size="small">
                <el-radio-button value="docker">docker run</el-radio-button>
                <el-radio-button value="compose">docker-compose</el-radio-button>
              </el-radio-group>
              <el-button size="small" @click="copyCommand">
                <Icon icon="solar:copy-linear" width="15" height="15" class="btn-icon" />
                <span>{{ $t('sysBridgeCopyCommand') }}</span>
              </el-button>
            </div>
          </div>
          <p class="field-hint">{{ $t('sysBridgeDeployHint') }}</p>
          <p v-if="!revealedSecret" class="field-hint reveal-tip">{{ $t('sysBridgeRevealToFill') }}</p>
          <pre class="command-pre"><code>{{ deployCommand }}</code></pre>

          <details class="ports-note">
            <summary>{{ $t('sysBridgePortsNoteTitle') }}</summary>
            <p class="field-hint">{{ $t('sysBridgePortsNoteBody') }}</p>
          </details>
        </div>

        <div v-if="state.hasSecret && effectiveDomain" class="test-row">
          <el-button
            :loading="testing"
            :disabled="working || dirty"
            @click="onTest"
          >
            <Icon icon="solar:check-read-linear" width="16" height="16" class="btn-icon" />
            <span>{{ $t('sysBridgeTest') }}</span>
          </el-button>
          <span v-if="testResult" :class="['test-feedback', testResult.ok ? 'is-ok' : 'is-err']" role="status">
            {{ testMessage }}
          </span>
        </div>
      </template>
    </div>

    <SettingsSaveBar
      v-if="!state.upgradeRequired"
      :dirty="dirty"
      :saving="saving"
      :disabled="!loaded || working"
      :error="saveError"
      :message="saveMessage"
      :label="$t('sysBridgeSave')"
      @save="onSave"
      @reset="resetDraft"
    />
  </section>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  bridgeConfigQuery,
  bridgeConfigSet,
  bridgeConfigRotate,
  bridgeConfigReveal,
  bridgeConfigTest,
} from '@/request/setting.js'
import SettingsSaveBar from './SettingsSaveBar.vue'

const props = defineProps({
  runSensitive: { type: Function, required: true },
})
const emit = defineEmits(['dirty-change', 'busy'])
const { t } = useI18n()

const state = reactive({
  enabled: false,
  domain: '',
  notifyPort: 443,
  hasSecret: false,
  secretMasked: '',
  revision: 0,
  upgradeRequired: false,
})
const draft = reactive({
  enabled: false,
  domain: '',
  notifyPort: 443,
})

const loaded = ref(false)
const loading = ref(false)
const loadError = ref('')
const saving = ref(false)
const saveError = ref('')
const saveMessage = ref('')
const revealing = ref(false)
const rotating = ref(false)
const testing = ref(false)
const revealedSecret = ref('')
const commandMode = ref('docker')
const testResult = ref(null)

const working = computed(() => Boolean(loading.value || saving.value || revealing.value || rotating.value || testing.value))
const dirty = computed(() => {
  if (!loaded.value || state.upgradeRequired) return false
  return Boolean(draft.enabled) !== Boolean(state.enabled)
    || String(draft.domain || '').trim().toLowerCase() !== String(state.domain || '').trim().toLowerCase()
    || Number(draft.notifyPort || 443) !== Number(state.notifyPort || 443)
})
const effectiveDomain = computed(() => String(draft.domain || state.domain || '').trim().toLowerCase())
const displayedSecret = computed(() => {
  if (revealedSecret.value) return revealedSecret.value
  if (state.hasSecret) return state.secretMasked || '••••••••'
  return t('sysBridgeSecretEmpty')
})
const instanceOrigin = computed(() => (typeof window !== 'undefined' && window.location?.origin) || 'https://mail.example.com')

const deployCommand = computed(() => {
  const domain = effectiveDomain.value || 'bridge.example.com'
  const secretValue = revealedSecret.value || '<YOUR_BRIDGE_SECRET>'
  const notifyPort = Number(draft.notifyPort || state.notifyPort || 443)
  const portLine = notifyPort === 443 ? '443:443' : `${notifyPort}:443`
  if (commandMode.value === 'compose') {
    return [
      'services:',
      '  flaremail-bridge:',
      '    image: ghcr.io/arctan303/flaremail-bridge:latest',
      '    restart: unless-stopped',
      '    ports:',
      '      - "80:80"',
      `      - "${portLine}"`,
      '      - "993:993"',
      '      - "465:465"',
      '      - "587:587"',
      '    environment:',
      `      FLAREMAIL_URL: "${instanceOrigin.value}"`,
      `      BRIDGE_DOMAIN: "${domain}"`,
      `      BRIDGE_SECRET: "${secretValue}"`,
      '    volumes:',
      '      - ./bridge-data:/data',
    ].join('\n')
  }
  return [
    'docker run -d --name flaremail-bridge --restart unless-stopped \\',
    `  -p 80:80 -p ${portLine} -p 993:993 -p 465:465 -p 587:587 \\`,
    `  -e FLAREMAIL_URL="${instanceOrigin.value}" \\`,
    `  -e BRIDGE_DOMAIN="${domain}" \\`,
    `  -e BRIDGE_SECRET="${secretValue}" \\`,
    '  -v flaremail-bridge-data:/data \\',
    '  ghcr.io/arctan303/flaremail-bridge:latest',
  ].join('\n')
})

const testMessage = computed(() => {
  if (!testResult.value) return ''
  if (testResult.value.ok) {
    return testResult.value.version
      ? t('sysBridgeTestOkVersion', { version: testResult.value.version, ms: testResult.value.latencyMs ?? 0 })
      : t('sysBridgeTestOk', { ms: testResult.value.latencyMs ?? 0 })
  }
  return testResult.value.error || t('sysSaveFailedKept')
})

watch(dirty, value => emit('dirty-change', value), { immediate: true })
watch(working, value => emit('busy', value))

function applyData(data) {
  if (!data || typeof data !== 'object') return
  state.enabled = Boolean(data.enabled)
  state.domain = String(data.domain || '')
  state.notifyPort = Number(data.notifyPort) || 443
  state.hasSecret = Boolean(data.hasSecret)
  state.secretMasked = String(data.secretMasked || '')
  state.revision = Number(data.revision) || 0
  state.upgradeRequired = Boolean(data.upgradeRequired)
  if (data.secret) {
    revealedSecret.value = String(data.secret)
  }
  resetDraft()
  loaded.value = true
  loadError.value = ''
}

function resetDraft() {
  draft.enabled = state.enabled
  draft.domain = state.domain
  draft.notifyPort = state.notifyPort
  saveError.value = ''
  saveMessage.value = ''
}

async function load() {
  if (loading.value) return
  loading.value = true
  try {
    applyData(await bridgeConfigQuery())
  } catch (error) {
    loaded.value = false
    loadError.value = error?.message || t('sysConfigLoadFailed')
  } finally {
    loading.value = false
  }
}

async function onSave() {
  if (!loaded.value || saving.value) return
  saveError.value = ''
  saveMessage.value = ''
  testResult.value = null
  try {
    saving.value = true
    const payload = {
      enabled: Boolean(draft.enabled),
      domain: String(draft.domain || '').trim(),
      notifyPort: Number(draft.notifyPort) || 443,
    }
    const result = await props.runSensitive(t('sysBridgeSave'), () => bridgeConfigSet(payload))
    if (result?.status === 'cancelled' || result?.status === 'busy') return
    applyData(result?.value ?? result)
    saveMessage.value = t('sysBridgeSaved')
  } catch (error) {
    saveError.value = error?.message || t('sysSaveFailedKept')
  } finally {
    saving.value = false
  }
}

async function onReveal() {
  if (revealing.value) return
  try {
    revealing.value = true
    const result = await props.runSensitive(t('sysBridgeReveal'), () => bridgeConfigReveal())
    if (result?.status === 'cancelled' || result?.status === 'busy') return
    const payload = result?.value ?? result
    if (payload?.secret) revealedSecret.value = String(payload.secret)
  } catch (error) {
    ElMessage.error(error?.message || t('sysSaveFailedKept'))
  } finally {
    revealing.value = false
  }
}

async function onRotate() {
  if (rotating.value) return
  try {
    await ElMessageBox.confirm(t('sysBridgeRotateConfirm'), t('sysBridgeRotate'), { type: 'warning' })
  } catch {
    return
  }
  try {
    rotating.value = true
    const result = await props.runSensitive(t('sysBridgeRotate'), () => bridgeConfigRotate())
    if (result?.status === 'cancelled' || result?.status === 'busy') return
    applyData(result?.value ?? result)
    ElMessage.success(t('sysBridgeRotated'))
  } catch (error) {
    ElMessage.error(error?.message || t('sysSaveFailedKept'))
  } finally {
    rotating.value = false
  }
}

async function onTest() {
  if (testing.value) return
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await bridgeConfigTest({})
  } catch (error) {
    testResult.value = { ok: false, error: error?.message || t('sysSaveFailedKept') }
  } finally {
    testing.value = false
  }
}

async function copyCommand() {
  try {
    await navigator.clipboard.writeText(deployCommand.value)
    ElMessage.success(t('sysBridgeCopied'))
  } catch {
    ElMessage.warning(t('sysBridgeCopyFailed'))
  }
}

onMounted(load)
</script>

<style scoped lang="scss">
@use './card';

.card-desc {
  margin: 0 0 14px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}

.port-number {
  width: 160px;
}

.secret-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.secret-preview {
  display: inline-block;
  padding: 6px 10px;
  border-radius: 6px;
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  font-size: 12.5px;
  word-break: break-all;
}

.secret-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.btn-icon {
  margin-right: 4px;
}

.deploy-block {
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--el-border-color-lighter);
}

.deploy-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.deploy-head-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.reveal-tip {
  color: var(--el-color-warning-dark-2);
}

.command-pre {
  margin: 8px 0 0;
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  font-size: 12.5px;
  line-height: 1.55;
  overflow-x: auto;
  white-space: pre;
}

.ports-note {
  margin-top: 10px;
  font-size: 13px;

  summary {
    cursor: pointer;
    color: var(--el-text-color-regular);
    font-weight: 500;
  }
}

.test-row {
  margin-top: 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}

.test-feedback {
  font-size: 13px;

  &.is-ok {
    color: var(--el-color-success-dark-2);
  }

  &.is-err {
    color: var(--el-color-danger);
  }
}

.feedback-error {
  margin: 0 0 12px;
  font-size: 13px;
  color: var(--el-color-danger);
}
</style>
