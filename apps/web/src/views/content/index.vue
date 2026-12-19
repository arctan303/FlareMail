<template>
  <div class="email-detail-route-page">
    <div class="detail-route-card">
      <div v-if="loadingById" class="detail-loading-state">
        <Icon icon="solar:restart-linear" width="24" height="24" class="is-spinning" />
        <span>{{ $t('loading') }}</span>
      </div>
      <div v-else-if="notFound" class="detail-empty-state">
        <Icon icon="solar:letter-opened-linear" width="40" height="40" />
        <h3>{{ $t('mailNotFoundTitle') }}</h3>
        <el-button type="primary" plain @click="handleBack">{{ $t('back') }}</el-button>
      </div>
      <MailConversation
        v-else-if="email?.emailId"
        ref="conversationRef"
        :anchor="email"
        :del-type="emailStore.contentData.delType || 'logic'"
        :show-star="emailStore.contentData.showStar !== false"
        :show-reply="emailStore.contentData.showReply !== false"
        :show-unread="emailStore.contentData.showUnread !== false"
        @back="handleBack"
        @delete-success="handleDeleteSuccess"
        @star-change="handleStarChange"
        @unread-change="handleUnreadChange"
        @thread-read="handleThreadRead"
      />
      <div v-else class="detail-empty-state">
        <Icon icon="solar:letter-opened-linear" width="40" height="40" />
        <h3>{{ $t('selectMailTitle') }}</h3>
        <el-button type="primary" plain @click="handleBack">{{ $t('back') }}</el-button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Icon } from '@iconify/vue';
import { useEmailStore } from '@/store/email.js';
import { emailConversation } from '@/request/email.js';
import { registerShortcut, unregisterShortcut } from '@/utils/shortcuts.js';
import MailConversation from '@/components/mail-conversation/index.vue';

const route = useRoute();
const router = useRouter();
const emailStore = useEmailStore();
const conversationRef = ref(null);
const loadingById = ref(false);
const notFound = ref(false);
const email = computed(() => emailStore.contentData.email || {});

async function ensureMessageLoaded() {
  const paramId = Number(route.params.id);
  if (!paramId) {
    notFound.value = false;
    loadingById.value = false;
    return;
  }
  if (Number(emailStore.contentData.email?.emailId) === paramId) {
    notFound.value = false;
    return;
  }
  loadingById.value = true;
  notFound.value = false;
  try {
    const data = await emailConversation(paramId, 20);
    const anchor = data?.anchor || data?.messages?.find(m => Number(m.emailId) === paramId) || data?.messages?.at(-1);
    if (!anchor?.emailId) {
      notFound.value = true;
      return;
    }
    Object.assign(emailStore.contentData, {
      email: anchor,
      delType: 'logic',
      showStar: true,
      showReply: true,
      showUnread: true,
    });
  } catch {
    notFound.value = true;
  } finally {
    loadingById.value = false;
  }
}

watch(() => route.params.id, ensureMessageLoaded, { immediate: true });

onMounted(() => {
  registerShortcut('escape', () => handleBack());
  registerShortcut('r', () => conversationRef.value?.shortcutReply?.());
  registerShortcut('f', () => conversationRef.value?.shortcutForward?.());
  registerShortcut('s', () => conversationRef.value?.shortcutStar?.());
  registerShortcut('d', () => conversationRef.value?.shortcutDelete?.());
});

onBeforeUnmount(() => {
  ['escape', 'r', 'f', 's', 'd'].forEach(key => unregisterShortcut(key));
});

function handleBack() {
  if (window.history.length > 1 && window.history.state?.back) {
    router.back();
  } else {
    router.push('/inbox');
  }
}

function handleStarChange(target) {
  if (target.isStar) emailStore.starScroll?.addItem(target);
  else emailStore.starScroll?.deleteEmail([target.emailId]);
}

function handleDeleteSuccess(emailId, shouldLeave) {
  emailStore.deleteIds = [emailId];
  if (shouldLeave) handleBack();
}

function handleUnreadChange(message) {
  const read = Number(message?.unread) === 1;
  if (Number(email.value?.emailId) === Number(message?.emailId)) email.value.unread = message.unread;
  for (const list of [emailStore.emailScroll, emailStore.starScroll, emailStore.sendScroll]) {
    list?.applyReadState?.(message.emailId, read);
  }
}

function handleThreadRead(emailIds) {
  const ids = new Set((emailIds || []).map(Number));
  if (ids.has(Number(email.value?.emailId))) email.value.unread = 1;
  for (const id of ids) {
    for (const list of [emailStore.emailScroll, emailStore.starScroll, emailStore.sendScroll]) list?.applyReadState?.(id, true);
  }
}
</script>

<style scoped lang="scss">
.email-detail-route-page {
  height: 100%;
  width: 100%;
  overflow: hidden;
  padding: 0 16px 16px 8px;
  box-sizing: border-box;
  background-color: var(--paper);

  .detail-route-card {
    height: 100%;
    border-radius: 12px;
    border: none;
    background-color: var(--surface);
    overflow: hidden;
  }
}
.detail-loading-state,
.detail-empty-state {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  color: var(--muted);
  h3 {
    margin: 0;
    font-size: 16px;
    color: var(--text-strong);
  }
}
.is-spinning {
  animation: spin 1s linear infinite;
}
@keyframes spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
@media (max-width: 767px) { .email-detail-route-page { padding: 0; .detail-route-card { border-radius: 10px 10px 0 0; } } }
</style>
