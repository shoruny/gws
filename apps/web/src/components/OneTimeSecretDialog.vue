<script setup lang="ts">
import { CopyDocument, WarningFilled } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { ref } from 'vue'
import { copyToClipboard } from '@/utils/clipboard'

export interface OneTimeSecretItem {
  /** 字段展示名，如“初始密码 / JWT Key”。 */
  label: string
  /** 本次弹窗展示的明文值。 */
  value: string
}

withDefaults(
  defineProps<{
    /** 是否显示弹窗（由父组件控制）。 */
    modelValue: boolean
    /** 标题。 */
    title?: string
    /** 凭证项列表。 */
    items?: OneTimeSecretItem[]
    /** 提示文案。 */
    warningText?: string
  }>(),
  {
    title: '凭证信息（仅显示一次）',
    items: () => [],
    warningText:
      '请立即复制并妥善保存以下凭证。关闭后将无法再次查看，且系统不会保存明文。',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  /** 用户确认已保存并关闭；父组件应在此时清空凭证数据。 */
  acknowledge: []
}>()

const copyingLabel = ref<string | null>(null)

async function handleCopy(item: OneTimeSecretItem): Promise<void> {
  if (copyingLabel.value) return
  copyingLabel.value = item.label
  try {
    const ok = await copyToClipboard(item.value)
    if (ok) {
      ElMessage.success(`${item.label}已复制`)
    } else {
      ElMessage.error('复制失败，请手动复制')
    }
  } finally {
    copyingLabel.value = null
  }
}

function handleAcknowledge(): void {
  emit('acknowledge')
  emit('update:modelValue', false)
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="title"
    width="min(640px, calc(100vw - 32px))"
    :close-on-click-modal="false"
    :close-on-press-escape="false"
    :show-close="false"
    :draggable="false"
    align-center
    class="one-time-secret-dialog"
    @update:model-value="() => {}"
  >
    <el-alert
      class="one-time-secret-dialog__warning"
      type="warning"
      :title="warningText"
      :closable="false"
      show-icon
    >
      <template #icon>
        <el-icon><WarningFilled /></el-icon>
      </template>
    </el-alert>

    <div class="one-time-secret-dialog__items">
      <div
        v-for="item in items"
        :key="item.label"
        class="one-time-secret-dialog__item"
      >
        <div class="one-time-secret-dialog__label">{{ item.label }}</div>
        <div class="one-time-secret-dialog__field">
          <el-input
            :model-value="item.value"
            readonly
            class="one-time-secret-dialog__input"
          >
            <template #append>
              <el-button
                :icon="CopyDocument"
                :loading="copyingLabel === item.label"
                @click="handleCopy(item)"
              >
                复制
              </el-button>
            </template>
          </el-input>
        </div>
      </div>
    </div>

    <template #footer>
      <el-button type="primary" @click="handleAcknowledge">
        我已保存，关闭窗口
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.one-time-secret-dialog {
  :deep(.el-dialog__header) {
    margin-right: 0;
    padding-bottom: var(--gws-space-2);
  }

  :deep(.el-dialog__title) {
    color: var(--gws-color-danger);
    font-weight: 600;
  }

  :deep(.el-dialog__body) {
    padding-top: var(--gws-space-3);
  }

  &__warning {
    margin-bottom: var(--gws-space-5);
  }

  &__items {
    display: flex;
    flex-direction: column;
    gap: var(--gws-space-4);
  }

  &__label {
    margin-bottom: var(--gws-space-2);
    color: var(--gws-text-primary);
    font-size: 13px;
    font-weight: 500;
  }

  &__input {
    :deep(.el-input__inner) {
      color: var(--gws-text-primary);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
        'Liberation Mono', 'Courier New', monospace;
      font-size: 13px;
      letter-spacing: 0.2px;
    }
  }
}
</style>
