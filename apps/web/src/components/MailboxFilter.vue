<template>
  <el-select
    v-if="hasPerm('account:query')"
    ref="selectRef"
    v-model="accountStore.mailboxFilterId"
    class="mailbox-filter"
    popper-class="mailbox-filter-menu"
    :aria-label="$t('mailboxFilter')"
    :title="$t('mailboxFilter')"
    :fit-input-width="false"
    :show-arrow="false"
    @visible-change="handleVisibleChange"
  >
    <template #prefix>
      <Icon
        icon="solar:alt-arrow-down-linear"
        class="filter-arrow"
        :class="{ 'is-open': isOpen }"
        width="14"
        height="14"
      />
    </template>
    <el-option :value="0" :label="$t('allMailboxes')" />
    <el-option
      v-for="account in accounts"
      :key="account.accountId"
      :value="account.accountId"
      :label="account.email"
      :title="account.email"
    >
      <div class="mailbox-option-row">
        <div class="mailbox-option-meta">
          <span class="mailbox-option-email">{{ account.email }}</span>
          <span v-if="account.name" class="mailbox-option-name">{{ account.name }}</span>
        </div>
        <button
          type="button"
          class="mailbox-option-copy"
          :title="$t('copyMailbox')"
          :aria-label="$t('copyMailbox')"
          @click.stop="copyAddress(account.email)"
        >
          <Icon icon="solar:copy-linear" width="14" height="14" />
        </button>
      </div>
    </el-option>
    <template v-if="hasPerm('account:add') && domainList.length" #footer>
      <div class="mailbox-filter-footer" @click.stop>
        <div v-if="!creating" class="footer-trigger" @click="startCreate">
          <Icon icon="solar:add-circle-linear" width="15" height="15" />
          <span>{{ $t('addAlias') }}</span>
        </div>
        <div v-else class="footer-create-form">
          <el-input
            ref="localPartRef"
            v-model="newLocalPart"
            size="small"
            :placeholder="$t('aliasPrefixPlaceholder')"
            @keyup.enter="submitCreate"
            @keyup.esc="creating = false"
          >
            <template #append>
              <el-select v-model="newSuffix" size="small" style="width: 118px">
                <el-option v-for="item in domainList" :key="item" :label="item" :value="item" />
              </el-select>
            </template>
          </el-input>
          <div class="footer-create-actions">
            <el-button size="small" text @click="creating = false">{{ $t('cancel') }}</el-button>
            <el-button size="small" type="primary" :loading="createBusy" @click="submitCreate">{{ $t('add') }}</el-button>
          </div>
        </div>
      </div>
    </template>
  </el-select>
</template>
<script setup>
import { computed, nextTick, onMounted, ref } from 'vue';
import { Icon } from '@iconify/vue';
import { ElMessage } from 'element-plus';
import { useI18n } from 'vue-i18n';
import { useAccountStore } from '@/store/account.js';
import { useUserStore } from '@/store/user.js';
import { useSettingStore } from '@/store/setting.js';
import { accountAdd, accountList } from '@/request/account.js';
import { isEmail } from '@/utils/verify-utils.js';
import { hasPerm } from '@/perm/perm.js';

const { t } = useI18n();
const accountStore = useAccountStore();
const userStore = useUserStore();
const settingStore = useSettingStore();

const selectRef = ref(null);
const localPartRef = ref(null);
const loading = ref(false);
const isOpen = ref(false);
const creating = ref(false);
const createBusy = ref(false);
const newLocalPart = ref('');
const newSuffix = ref('');

const domainList = computed(() => settingStore.domainList || settingStore.settings?.domainList || []);
const accounts = computed(() => [...new Map([userStore.user.account, ...accountStore.accountList].filter(Boolean).map(a => [a.accountId, a])).values()]);

function handleVisibleChange(visible) {
  isOpen.value = visible;
  if (visible) {
    load();
    if (!newSuffix.value && domainList.value.length) newSuffix.value = domainList.value[0];
  } else {
    creating.value = false;
  }
}

function startCreate() {
  if (!newSuffix.value && domainList.value.length) newSuffix.value = domainList.value[0];
  creating.value = true;
  nextTick(() => localPartRef.value?.focus?.());
}

async function copyAddress(email) {
  try {
    await navigator.clipboard.writeText(email);
    ElMessage({ message: t('copiedToClipboard'), type: 'success', plain: true });
  } catch {
    ElMessage({ message: t('copyFailedManualMsg'), type: 'warning', plain: true });
  }
}

async function submitCreate() {
  const local = newLocalPart.value.trim();
  const suffix = newSuffix.value || domainList.value[0] || '';
  const fullEmail = local + suffix;
  if (!local || !isEmail(fullEmail)) {
    ElMessage({ message: t('notEmailMsg'), type: 'error', plain: true });
    return;
  }
  createBusy.value = true;
  try {
    const added = await accountAdd(fullEmail, '');
    newLocalPart.value = '';
    creating.value = false;
    await load();
    if (added?.accountId) {
      accountStore.mailboxFilterId = added.accountId;
    }
    ElMessage({ message: t('addSuccessMsg'), type: 'success', plain: true });
  } catch (err) {
    console.error(err);
  } finally {
    createBusy.value = false;
  }
}

async function load() {
  if (loading.value || !hasPerm('account:query')) return;
  loading.value = true;
  try {
    const list = [];
    let cursor = 0, lastSort;
    while (true) {
      const page = await accountList(cursor, 100, lastSort);
      list.push(...page);
      if (page.length < 100) break;
      const last = page.at(-1);
      if (last.accountId === cursor && last.sort === lastSort) break;
      cursor = last.accountId;
      lastSort = last.sort;
    }
    accountStore.accountList = list;
    if (accountStore.mailboxFilterId && !list.some(a => a.accountId === accountStore.mailboxFilterId)) accountStore.mailboxFilterId = 0;
  } catch {
    /* The request layer reports errors; reopening retries loading. */
  } finally {
    loading.value = false;
  }
}
onMounted(load);
</script>
<style scoped>
.mailbox-filter {
  width: 170px;
  max-width: 100%;
}
.mailbox-filter :deep(.el-select__wrapper) {
  min-height: 32px;
  padding: 4px 8px 4px 6px;
  border-radius: 8px;
  background: transparent;
  box-shadow: none !important;
  border: none !important;
  font-size: 13px;
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}
.mailbox-filter :deep(.el-select__wrapper:hover),
.mailbox-filter :deep(.el-select__wrapper.is-hovering) {
  background: var(--paper-soft);
  box-shadow: none !important;
}
.mailbox-filter :deep(.el-select__wrapper.is-focused) {
  background: var(--paper-soft);
  box-shadow: none !important;
}
.mailbox-filter :deep(.el-select__prefix) {
  margin-right: 4px;
  display: inline-flex;
  align-items: center;
}
.mailbox-filter :deep(.el-select__suffix) {
  display: none !important;
}
.mailbox-filter :deep(.el-select__selected-item) {
  color: var(--text-strong);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.filter-arrow {
  color: var(--muted);
  transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1), color 0.15s ease;
  flex-shrink: 0;
}
.filter-arrow.is-open {
  transform: rotate(180deg);
  color: var(--text-strong);
}
@media (max-width: 767px) {
  .mailbox-filter {
    width: auto;
    min-width: 75px;
    max-width: 120px;
    flex-shrink: 1;
  }
}
</style>
<style>
.mailbox-filter-menu.el-popper{border:1px solid var(--line);border-radius:12px;background:var(--surface-elevated);box-shadow:0 8px 24px rgb(0 0 0 / .12);overflow:hidden;}
.mailbox-filter-menu .el-select-dropdown{min-width:min(280px,calc(100vw - 32px)) !important;max-width:min(380px,calc(100vw - 32px));}
.mailbox-filter-menu .el-select-dropdown__list{padding:6px;}
.mailbox-filter-menu .el-select-dropdown__item{height:auto;min-height:36px;line-height:1.35;padding:6px 10px;border-radius:7px;color:var(--text);font-size:13px;}
.mailbox-filter-menu .el-select-dropdown__item.is-hovering{background:var(--paper-soft);}
.mailbox-filter-menu .el-select-dropdown__item.is-selected{background:var(--accent-light);color:var(--accent);font-weight:600;}
.mailbox-option-row{display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;}
.mailbox-option-meta{min-width:0;display:flex;flex-direction:column;}
.mailbox-option-email{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mailbox-option-name{font-size:11px;color:var(--muted);font-weight:400;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.mailbox-option-copy{border:0;background:transparent;color:var(--muted);padding:4px;border-radius:6px;cursor:pointer;display:inline-flex;align-items:center;flex-shrink:0;}
.mailbox-option-copy:hover{background:var(--base-fill);color:var(--accent);}
.mailbox-filter-footer{padding:6px 8px;border-top:1px solid var(--line);}
.mailbox-filter-footer .footer-trigger{display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:7px;font-size:13px;color:var(--accent);cursor:pointer;}
.mailbox-filter-footer .footer-trigger:hover{background:var(--paper-soft);}
.mailbox-filter-footer .footer-create-form{display:flex;flex-direction:column;gap:6px;}
.mailbox-filter-footer .footer-create-actions{display:flex;justify-content:flex-end;gap:4px;}
</style>
