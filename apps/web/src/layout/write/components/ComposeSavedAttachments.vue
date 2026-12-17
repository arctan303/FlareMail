<template>
  <el-dialog top="10vh" width="560px" class="saved-attachments-dialog arc-card"
    :model-value="visible" :title="t('savedAttachments.title')" append-to-body
    @update:model-value="emit('update:visible', $event)">
    <div class="saved-attachments" v-loading="loading">
      <p v-if="isPreview" class="attachment-status">{{ t('savedAttachments.preview') }}</p>
      <p v-if="unavailableReason" role="status" class="attachment-status">
        {{ t(unavailableReason === 'upgrade' ? 'savedAttachments.upgradeRequired' : 'savedAttachments.r2Required') }}
      </p>
      <div v-else-if="available" class="upload-row">
        <input ref="fileInput" type="file" hidden @change="uploadFile" />
        <el-button :loading="uploading" :disabled="busy" @click="fileInput?.click()">
          <Icon icon="solar:add-circle-linear" width="16" height="16" />
          {{ t('savedAttachments.upload') }}
        </el-button>
      </div>
      <p v-if="failure" role="alert" class="attachment-error">
        {{ failure }}
      </p>
      <el-button v-if="loadFailed" :disabled="busy" @click="loadFiles(nextBefore)">{{ t('savedAttachments.retry') }}</el-button>
      <p v-if="available && !loading && !loadFailed && !files.length" class="attachment-status">
        {{ t('savedAttachments.empty') }}
      </p>
      <ul v-if="files.length" class="saved-list">
        <li v-for="file in files" :key="file.id" class="saved-file">
          <span class="file-info">
            <Icon v-bind="getIconByName(file.filename)" />
            <span class="file-name" :title="file.filename">{{ file.filename }}</span>
            <span class="file-size">{{ formatBytes(file.size) }}</span>
          </span>
          <span class="file-actions">
            <el-button :disabled="selectedIds.has(file.id) || busy" @click="add(file)">
              {{ t(selectedIds.has(file.id) ? 'savedAttachments.added' : 'savedAttachments.add') }}
            </el-button>
            <el-button text :disabled="selectedIds.has(file.id) || busy" @click="remove(file)">
              {{ t('savedAttachments.remove') }}
            </el-button>
          </span>
        </li>
      </ul>
      <el-button v-if="nextBefore && !loadFailed" :disabled="busy" @click="loadFiles(nextBefore)">
        {{ t('savedAttachments.loadMore') }}
      </el-button>
    </div>
    <template #footer>
      <el-button @click="emit('update:visible', false)">{{ t('mailRecovery.close') }}</el-button>
    </template>
  </el-dialog>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { ElMessage, ElMessageBox } from 'element-plus';
import { Icon } from '@iconify/vue';
import { useI18n } from 'vue-i18n';
import { listSavedAttachments, removeSavedAttachment, uploadSavedAttachment } from '@/request/saved-attachments.js';
import { fileToBase64, formatBytes } from '@/utils/file-utils.js';
import { getIconByName } from '@/utils/icon-utils.js';

const props = defineProps({ visible: Boolean, ownerId: [String, Number], attachments: Array });
const emit = defineEmits(['update:visible', 'add']);
const { t } = useI18n();
const isPreview = import.meta.env.MODE === 'pages';
const fileInput = ref(null);
const files = ref([]);
const available = ref(false);
const unavailableReason = ref('');
const nextBefore = ref(null);
const loading = ref(false);
const uploading = ref(false);
const removing = ref(false);
const loadFailed = ref(false);
const failure = ref('');
const busy = computed(() => loading.value || uploading.value || removing.value);
const selectedIds = computed(() => new Set(props.attachments.map(file => file.savedAttachmentId)));
let generation = 0;

watch(() => [props.visible, props.ownerId], ([visible, ownerId]) => {
  generation += 1;
  files.value = [];
  available.value = false;
  unavailableReason.value = '';
  nextBefore.value = null;
  loading.value = false;
  uploading.value = false;
  removing.value = false;
  loadFailed.value = false;
  failure.value = '';
  if (visible && ownerId) loadFiles();
}, { flush: 'sync' });

async function loadFiles(before) {
  const current = generation;
  const ownerId = props.ownerId;
  loading.value = true;
  loadFailed.value = false;
  failure.value = '';
  try {
    const result = await listSavedAttachments(ownerId, before);
    if (current !== generation) return;
    if (Number(result.userId) !== Number(ownerId)) throw new Error(t('savedAttachments.loadFailed'));
    available.value = result.available;
    unavailableReason.value = result.available ? '' : result.unavailableReason || 'r2';
    files.value = before ? [...files.value, ...result.items] : result.items;
    nextBefore.value = result.nextBefore;
  } catch (error) {
    if (current !== generation) return;
    loadFailed.value = true;
    failure.value = error?.message || t('savedAttachments.loadFailed');
  } finally {
    if (current === generation) loading.value = false;
  }
}

async function uploadFile(event) {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || !available.value || busy.value) return;
  failure.value = '';
  if (!file.size || file.size > 10 * 1024 * 1024) {
    failure.value = t('savedAttachments.invalidSize');
    return;
  }
  const current = generation;
  const ownerId = props.ownerId;
  uploading.value = true;
  try {
    const content = await fileToBase64(file);
    if (current !== generation) return;
    const saved = await uploadSavedAttachment({ ownerId, filename: file.name, contentType: file.type, content });
    if (current !== generation) return;
    files.value = [saved, ...files.value];
    ElMessage.success(t('savedAttachments.uploaded'));
  } catch (error) {
    if (current === generation) failure.value = error?.message || t('savedAttachments.uploadFailed');
  } finally {
    if (current === generation) uploading.value = false;
  }
}

function add(file) {
  if (!available.value || !props.visible || busy.value || selectedIds.value.has(file.id)) return;
  emit('add', { ...file, userId: props.ownerId });
}

async function remove(file) {
  if (busy.value || selectedIds.value.has(file.id)) return;
  const current = generation;
  try {
    await ElMessageBox.confirm(t('savedAttachments.removeConfirm', { name: file.filename }), t('savedAttachments.remove'), {
      type: 'warning', confirmButtonText: t('savedAttachments.remove'), cancelButtonText: t('cancel'),
    });
  } catch { return; }
  if (current !== generation) return;
  removing.value = true;
  failure.value = '';
  try {
    await removeSavedAttachment(file.id);
    if (current === generation) files.value = files.value.filter(item => item.id !== file.id);
  } catch (error) {
    if (current === generation) failure.value = error?.message || t('savedAttachments.removeFailed');
  } finally {
    if (current === generation) removing.value = false;
  }
}
</script>

<style scoped>
.saved-attachments { min-height: 72px; display: grid; gap: 12px; }
.upload-row { display: flex; }
.upload-row svg { margin-right: 6px; }
.attachment-status { color: var(--muted); margin: 0; }
.attachment-error { color: var(--danger); margin: 0; overflow-wrap: anywhere; }
.saved-list { margin: 0; padding: 0; list-style: none; }
.saved-file { min-width: 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--line); }
.file-info { flex: 1 1 170px; min-width: 0; display: flex; align-items: center; gap: 8px; }
.file-info svg, .file-size { flex: none; }
.file-size { color: var(--muted); font-size: 12px; }
.file-name { min-width: 0; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-actions { margin-left: auto; display: flex; }
:global(.saved-attachments-dialog) { max-width: calc(100vw - 24px); }
</style>
