<script setup lang="ts">
import { CopyDocument } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { ref } from 'vue'
import { copyToClipboard } from '@/utils/clipboard'

const props = withDefaults(
  defineProps<{
    /** 要展示并可复制的文本。 */
    value: string
    /** 复制成功提示。 */
    successMessage?: string
    /** 复制失败提示。 */
    errorMessage?: string
    /** 是否显示“复制”文字标签（默认仅显示图标）。 */
    showLabel?: boolean
  }>(),
  {
    successMessage: '复制成功',
    errorMessage: '复制失败，请手动复制',
    showLabel: false,
  },
)

const copying = ref(false)

async function handleCopy(): Promise<void> {
  if (copying.value) return
  copying.value = true
  try {
    const ok = await copyToClipboard(props.value)
    if (ok) {
      ElMessage.success(props.successMessage)
    } else {
      ElMessage.error(props.errorMessage)
    }
  } finally {
    copying.value = false
  }
}
</script>

<template>
  <span class="copy-text">
    <span class="copy-text__value" :title="value">{{ value || '-' }}</span>
    <el-tooltip content="复制" placement="top">
      <el-button
        class="copy-text__button"
        link
        type="primary"
        :icon="CopyDocument"
        :loading="copying"
        :disabled="!value"
        aria-label="复制"
        @click="handleCopy"
      >
        <span v-if="showLabel">复制</span>
      </el-button>
    </el-tooltip>
  </span>
</template>

<style scoped lang="scss">
.copy-text {
  display: inline-flex;
  align-items: center;
  gap: var(--gws-space-1);
  min-width: 0;
  max-width: 100%;
  vertical-align: middle;

  &__value {
    min-width: 0;
    overflow: hidden;
    color: var(--gws-text-regular);
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
      'Liberation Mono', 'Courier New', monospace;
    font-size: 13px;
  }

  &__button {
    flex: none;
    padding: 2px 4px;
  }
}
</style>
