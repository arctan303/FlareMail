<template>
  <div class="runtime-groups">
    <p v-if="loadError" class="feedback" role="alert">{{ loadError }} <el-button link :loading="loading" @click="load">{{ $t('sysReload') }}</el-button></p>
    <section class="setting-card">
      <div class="card-header">
        <div class="header-left-group">
          <div class="header-icon"><Icon icon="solar:shield-check-linear" width="20" height="20" /></div>
          <h3 class="card-title">{{ $t('sysTurnstileTitle') }}</h3>
        </div>
        <el-switch
          :model-value="draft.turnstile.enabled"
          :aria-label="$t('sysTurnstileTitle')"
          :disabled="!loaded || working"
          @update:model-value="val => draft.turnstile.enabled = val"
        />
      </div>
      <div class="card-body" :inert="!loaded || working ? '' : null">
        <div class="field-item"><label class="field-label" for="turnstile-site-key">{{ $t('sysTurnstileSiteKey') }}</label><el-input id="turnstile-site-key" v-model="draft.turnstile.siteKey" name="turnstile-site-key" autocomplete="off" placeholder="0x4AAAA..." /></div>
        <div class="field-item"><label class="field-label" for="turnstile-secret">{{ $t('sysTurnstileSecretKey') }}</label><el-input id="turnstile-secret" v-model="draft.turnstile.secretInput" type="password" name="turnstile-secret" autocomplete="new-password" show-password :placeholder="runtime.turnstile.secretConfigured ? $t('sysKeepExistingSecret') : $t('sysTurnstileSecretPlaceholder')" @input="draft.turnstile.secretAction = 'keep'" /><p class="field-hint">{{ $t('sysTurnstileHint') }}</p></div>
        <div v-if="draft.turnstile.enabled" class="field-item">
          <label class="field-label" for="turnstile-threshold">{{ $t('sysTurnstileThresholdLabel') }}</label>
          <el-input-number id="turnstile-threshold" v-model="draft.turnstile.failureThreshold" :min="1" :max="20" :step="1" :precision="0" :disabled="working" class="threshold-number" />
          <p class="field-hint">{{ $t('sysTurnstileThresholdHint') }}</p>
        </div>
      </div>
      <SettingsSaveBar :dirty="dirty.turnstile" :saving="saving === 'turnstile'" :disabled="!loaded || working" :error="errors.turnstile" :label="$t('sysTurnstileSave')" @save="saveGroup('turnstile')" @reset="resetGroup('turnstile')" />
    </section>
    <section class="setting-card">
      <details class="advanced-origins">
        <summary class="advanced-heading"><span>{{ $t('sysOriginsTitle') }}</span><span class="advanced-summary">{{ dirty.origins ? $t('sysOriginsDirty') : runtime.allowedOrigins.length ? $t('sysOriginsCount', { count: runtime.allowedOrigins.length }) : $t('sysOriginsDefault') }}</span></summary>
        <div class="card-body" :inert="!loaded || working ? '' : null"><div class="field-item"><label class="field-label" for="extra-origins">{{ $t('sysOriginsLabel') }}</label><el-input id="extra-origins" v-model="allowedOriginsText" name="extra-cors-origins" autocomplete="off" type="textarea" :rows="4" placeholder="https://app.example.com" /><p class="field-hint">{{ $t('sysOriginsHint') }}</p></div></div>
        <SettingsSaveBar :dirty="dirty.origins" :saving="saving === 'origins'" :disabled="!loaded || working" :error="errors.origins" :label="$t('sysOriginsSave')" @save="saveGroup('origins')" @reset="resetGroup('origins')" />
      </details>
    </section>
    <div class="refresh-row"><el-button text :disabled="anyDirty || working" :loading="loading" @click="load">{{ $t('sysRefreshStatus') }}</el-button></div>
  </div>
</template>
<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'
import { runtimeConfigQuery, runtimeConfigSet } from '@/request/setting.js'
import { buildRuntimePatch, normalizeRuntimeConfig } from '@/utils/runtime-config.js'
import SettingsSaveBar from './SettingsSaveBar.vue'
const props = defineProps({ runSensitive: { type: Function, required: true } })
const emit = defineEmits(['dirty-change', 'busy'])
const { t } = useI18n()
const SAVE_LABELS = { turnstile: 'sysTurnstileSave', origins: 'sysOriginsSave' }
const runtime = reactive({ revision: 0, allowedOrigins: [], turnstile: { enabled: false, siteKey: '', secretConfigured: false, failureThreshold: 3 } })
const draft = reactive({ turnstile: { enabled: false, siteKey: '', secretInput: '', secretAction: 'keep', failureThreshold: 3 } })
const baseline = ref(null)
const allowedOriginsText = ref('')
const loading = ref(false)
const saving = ref('')
const loaded = ref(false)
const loadError = ref('')
const errors = reactive({ turnstile: '', origins: '' })
const working = computed(() => Boolean(saving.value || loading.value))
const clone = value => JSON.parse(JSON.stringify(value))
function patchFor(group) {
  if (!baseline.value) return null
  const candidate = {
    allowedOrigins: group === 'origins' ? allowedOriginsText.value : baseline.value.allowedOrigins,
    turnstile: group === 'turnstile'
      ? draft.turnstile
      : {
          enabled: baseline.value.turnstile.enabled,
          siteKey: baseline.value.turnstile.siteKey,
          failureThreshold: baseline.value.turnstile.failureThreshold,
        },
  }
  return buildRuntimePatch(candidate, baseline.value)
}
function isDirty(group) { try { return Boolean(patchFor(group)) } catch { return true } }
const dirty = computed(() => ({ turnstile: isDirty('turnstile'), origins: isDirty('origins') }))
const anyDirty = computed(() => Object.values(dirty.value).some(Boolean))
watch(anyDirty, value => emit('dirty-change', value), { immediate: true })
watch(working, value => emit('busy', value))
function resetGroup(group) {
  if (!baseline.value || saving.value) return
  if (group === 'origins') allowedOriginsText.value = baseline.value.allowedOrigins.join('\n')
  else Object.assign(draft.turnstile, {
    enabled: baseline.value.turnstile.enabled,
    siteKey: baseline.value.turnstile.siteKey,
    secretInput: '',
    secretAction: 'keep',
    failureThreshold: baseline.value.turnstile.failureThreshold,
  })
  errors[group] = ''
}
function applyConfig(value, group = null) {
  const next = normalizeRuntimeConfig(value)
  if (!next) throw new Error(t('sysInvalidConfigResponse'))
  const preserve = group ? Object.keys(dirty.value).filter(key => key !== group && dirty.value[key]) : []
  Object.assign(runtime, clone(next)); baseline.value = clone(next)
  const previousSaving = saving.value; saving.value = ''
  for (const key of ['turnstile', 'origins']) if (!preserve.includes(key)) resetGroup(key)
  saving.value = previousSaving
  loaded.value = true; loadError.value = ''
}
async function load() {
  if (working.value || anyDirty.value) return
  loading.value = true
  try { applyConfig(await runtimeConfigQuery()) }
  catch (error) { loaded.value = false; loadError.value = error?.message || t('sysConfigLoadFailed') }
  finally { loading.value = false }
}
async function saveGroup(group) {
  if (!loaded.value || saving.value) return { status: 'busy' }
  errors[group] = ''
  try {
    const payload = patchFor(group)
    if (!payload) return { status: 'completed' }
    saving.value = group
    const result = await props.runSensitive(t(SAVE_LABELS[group]), () => runtimeConfigSet(payload))
    if (result?.status === 'cancelled' || result?.status === 'busy') return result
    applyConfig(result?.value ?? result, group)
    return { status: 'completed' }
  } catch (error) {
    errors[group] = Number(error?.code) === 409 ? t('sysConfigConflict') : error?.message || t('sysSaveFailedKept')
    return { status: 'failed', message: errors[group] }
  } finally { saving.value = '' }
}
onMounted(load)
</script>
<style scoped lang="scss">
@use './card' as *;
.runtime-groups { display:flex; flex-direction:column; gap:20px; min-width:0; }
.threshold-number { width: 160px; max-width: 100%; }
.advanced-heading { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding:20px 24px; cursor:pointer; color:var(--text-strong); font-size:14px; font-weight:500; }
.advanced-summary { font-size:12px; font-weight:400; color:var(--muted); }
.advanced-origins[open] > summary { border-bottom:1px solid var(--line); }
.refresh-row { display:flex; align-items:center; justify-content:flex-end; flex-wrap:wrap; gap:8px; font-size:12px; color:var(--muted); }
@media(max-width:640px) { .advanced-heading { padding:16px; } }
</style>
