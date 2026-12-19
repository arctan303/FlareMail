<template>
  <MailListLayout>
    <emailScroll :key="db.userId || 'no-user'" ref="scroll"
                 :allow-star="false"
                 :getEmailList="getEmailList"
                 :star-add="starAdd"
                 :star-cancel="starCancel"
                 @jump="jumpContent"
                 actionLeft="6px"
                 :show-account-icon="false"
                 :show-first-loading="false"
                 :showStar="false"
                 @delete-draft="deleteDraft"
                 :type="'draft'"
    >
      <template #name="props">
        <span class="send-email">{{ props.email.receiveEmail?.join(',') || '(' + $t('noRecipient') + ')' }}</span>
      </template>
      <template #subject="props">
        {{ props.email.subject || '(' + $t('noSubject') + ')' }}
      </template>
    </emailScroll>
  </MailListLayout>
</template>

<script setup>
import emailScroll from "@/components/email-scroll/index.vue"
import MailListLayout from "@/components/mail-list-layout/index.vue"
import {deleteLocalDrafts} from '@/db/draft-lifecycle.js';
import {ElMessage} from 'element-plus';
import {useI18n} from 'vue-i18n';
import {starAdd, starCancel} from "@/request/star.js";
import {defineOptions, ref, watch} from "vue";
import {useEmailStore} from "@/store/email.js";
import {useUiStore} from "@/store/ui.js";
import {userDraftStore} from "@/store/draft.js";
import db from "@/db/db.js"

defineOptions({
  name: 'draft'
})

const draftStore = userDraftStore();
const emailStore = useEmailStore();
const uiStore = useUiStore();
const scroll = ref({})
const {t} = useI18n();

watch(() => draftStore.refreshList, () => scroll.value?.refreshList());
watch(() => emailStore.searchKeyword, () => scroll.value?.refreshList());

async function getEmailList(_emailId, size = 50, page = 0) {
  const keyword = emailStore.searchKeyword.trim().toLowerCase();
  const database = db.value;
  if (!database.userId) return {list: [], total: 0};
  const drafts = await database.draft.orderBy('createTime').reverse().toArray();
  if (database !== db.value) return {list: [], total: 0};
  const filtered = keyword ? drafts.filter(item => [item.subject, item.text, item.content, ...(item.receiveEmail || [])]
    .some(value => String(value || '').toLowerCase().includes(keyword))) : drafts;
  return { list: filtered.slice(page * size, (page + 1) * size), total: filtered.length };
}

async function deleteDraft(draftIds) {
  try {
    await deleteLocalDrafts(db.value, draftIds);
    draftStore.refreshList++;
    ElMessage.success(t('delSuccessMsg'));
  } catch (error) {
    console.error('Draft deletion failed:', error);
    ElMessage.error(t('deleteFailedMsg'));
  }
}

async function jumpContent(email) {
  try {
    const database = db.value;
    const draft = await database.draft.get(email.draftId);
    if (!draft) return;
    const att = await database.att.get(email.draftId)
    if (database !== db.value) return;
    uiStore.writerRef.openDraft({...draft, attachments: att?.attachments || []});
  } catch (e) {
    console.error("Draft open error:", e)
  }
}
</script>

<style scoped lang="scss">
.send-email {
  font-weight: normal;
}
</style>
