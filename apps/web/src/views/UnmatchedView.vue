<template>
  <el-scrollbar class="page-scroll">
    <main class="quarantine-page" v-loading="loading">
      <header class="page-header">
        <div>
          <h2 class="arc-serif-title">{{ t('unmatchedTitle') }}</h2>
          <p>{{ t('unmatchedListDesc', { total }) }}</p>
        </div>
        <el-button :loading="loading" @click="loadList">
          <Icon icon="solar:restart-linear" aria-hidden="true" />
          {{ t('refreshList') }}
        </el-button>
      </header>

      <ul v-if="messages.length" class="message-list">
        <li v-for="row in messages" :key="row.emailId" class="message-row">
          <div class="message-summary">
            <strong>{{ row.subject || t('noSubjectParens') }}</strong>
            <span>{{ t('senderLabel') }} {{ row.name ? row.name + ' <' + row.sendEmail + '>' : row.sendEmail }}</span>
            <span>{{ t('recipientLabel') }} {{ row.toEmail }}</span>
          </div>
          <time>{{ row.createTime }}</time>
          <el-button class="view-button" :loading="opening === row.emailId" :disabled="opening !== null && opening !== row.emailId" @click="viewDetail(row)">
            {{ t('viewContent') }}
          </el-button>
        </li>
      </ul>
      <el-empty v-else-if="!loading" :description="t('noData')" />
      <el-pagination v-if="total > pageSize" class="pagination" v-model:current-page="page"
        :page-size="pageSize" :total="total" :pager-count="5" layout="prev, pager, next" @current-change="loadList" />

      <el-dialog v-model="detailVisible" :title="detail?.subject || t('noSubjectParens')" width="min(680px, calc(100% - 24px))"
        append-to-body align-center class="quarantine-dialog">
        <template v-if="detail">
          <dl class="detail-meta">
            <dt>{{ t('senderLabel') }}</dt><dd>{{ detail.name ? detail.name + ' <' + detail.sendEmail + '>' : detail.sendEmail }}</dd>
            <dt>{{ t('recipientLabel') }}</dt><dd>{{ detail.toEmail }}</dd>
            <dt>{{ t('receivedAtLabel') }}</dt><dd>{{ detail.createTime }}</dd>
          </dl>
          <section class="mail-body">
            <ShadowHtml v-if="detail.content" :key="detail.emailId" :html="detail.content" />
            <pre v-else>{{ detail.text }}</pre>
          </section>
          <div v-if="detail.attachments?.length" class="attachments">
            <strong>{{ t('mailAttachments') }}</strong>
            <ul>
              <li v-for="item in detail.attachments" :key="item.attachmentId">
                <span>{{ item.name || '#' + item.attachmentId }}</span>
                <el-button size="small" text tag="a" :href="attachmentUrl(item)" :download="item.name || 'attachment'">
                  {{ t('downloadAttachment') }}
                </el-button>
              </li>
            </ul>
          </div>
        </template>
        <template #footer>
          <div class="detail-actions">
            <el-button text type="danger" :disabled="deleting" @click="confirmDelete">{{ t('deletePermanently') }}</el-button>
            <el-button @click="detailVisible = false">{{ t('close') }}</el-button>
          </div>
        </template>
      </el-dialog>
    </main>
  </el-scrollbar>
</template>

<script setup>
import { onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import ShadowHtml from '@/components/shadow-html/index.vue'
import { unmatchedList, unmatchedDetail, unmatchedDelete } from '@/request/unmatched.js'
import { unmatchedAttachmentDownloadUrl } from '@/utils/attachment-library.js'

const { t } = useI18n()
const messages = ref([])
const page = ref(1)
const pageSize = 15
const total = ref(0)
const loading = ref(false)
const opening = ref(null)
const detail = ref(null)
const detailVisible = ref(false)
const deleting = ref(false)
const attachmentBase = import.meta.env.VITE_BASE_URL || '/api'
let latestRequest = 0

function attachmentUrl(item) {
  return unmatchedAttachmentDownloadUrl(detail.value?.emailId, item.attachmentId, attachmentBase)
}

async function loadList() {
  const request = ++latestRequest
  loading.value = true
  try {
    const result = await unmatchedList(page.value, pageSize)
    if (request !== latestRequest) return
    messages.value = result.list
    total.value = result.total
  } catch (error) {
    if (request === latestRequest) ElMessage.error(error.message || t('unmatchedLoadFailedMsg'))
  } finally {
    if (request === latestRequest) loading.value = false
  }
}

async function viewDetail(row) {
  if (opening.value !== null) return
  opening.value = row.emailId
  try {
    detail.value = await unmatchedDetail(row.emailId)
    detailVisible.value = true
  } catch (error) {
    ElMessage.error(error.message || t('detailLoadFailedMsg'))
  } finally {
    opening.value = null
  }
}

async function confirmDelete() {
  const id = detail.value?.emailId
  if (!id || deleting.value) return
  try {
    await ElMessageBox.confirm(t('unmatchedDeleteConfirm'), t('deleteConfirmTitle'), {
      confirmButtonText: t('confirmDelete'), cancelButtonText: t('cancel'), type: 'warning'
    })
  } catch { return }
  deleting.value = true
  try {
    await unmatchedDelete(id)
    detailVisible.value = false
    ElMessage.success(t('unmatchedDeletedMsg'))
    if (messages.value.length === 1 && page.value > 1) page.value--
    await loadList()
  } catch (error) {
    ElMessage.error(error.message || t('deleteFailedMsg'))
  } finally {
    deleting.value = false
  }
}

onMounted(loadList)
</script>

<style scoped>
.page-scroll { height: 100%; width: 100%; background: var(--bg); }
.quarantine-page { max-width: 960px; margin: 0 auto; padding: clamp(16px, 4vw, 40px); color: var(--text-strong); }
.page-header, .detail-actions { display: flex; justify-content: space-between; align-items: center; gap: 16px; }
.page-header { flex-wrap: wrap; margin-bottom: 24px; }
.page-header h2 { font-size: 22px; margin: 0 0 6px; }
.page-header p, .message-summary span, time, .detail-meta dt { color: var(--muted); font-size: 13px; }
.page-header p { margin: 0; }
.page-header button svg { margin-inline-end: 6px; }
.message-list { margin: 0; padding: 0; list-style: none; border: 1px solid var(--line); border-radius: 12px; background: var(--surface); }
.message-row { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 12px 24px; padding: 16px 20px; }
.message-row + .message-row { border-top: 1px solid var(--line); }
.message-summary { display: grid; gap: 4px; overflow-wrap: anywhere; }
.message-summary strong { font-size: 15px; margin-bottom: 2px; }
.message-row time { font-variant-numeric: tabular-nums; }
.view-button { justify-self: end; }
.pagination { margin-top: 16px; justify-content: flex-end; }
.detail-meta { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 6px 12px; margin: 0; }
.detail-meta dd { margin: 0; overflow-wrap: anywhere; }
.mail-body { padding: 16px 0 4px; margin-top: 16px; border-top: 1px solid var(--line); overflow-x: auto; }
.mail-body pre { white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; margin: 0; }
.attachments { margin-top: 16px; overflow-wrap: anywhere; }
.attachments ul { padding-inline-start: 20px; }
:global(.quarantine-dialog .el-dialog__title) { overflow-wrap: anywhere; }
:global(.quarantine-dialog .el-dialog__body) { max-height: 58dvh; overflow: auto; }
@media (max-width: 760px) {
  .message-row { grid-template-columns: minmax(0, 1fr) auto; gap: 12px; padding: 14px; }
  .message-summary { grid-column: 1 / -1; }
  .message-row time { font-size: 12px; }
}
</style>
