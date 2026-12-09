<script setup lang="ts">
import { Lock } from '@element-plus/icons-vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { reactive, ref } from 'vue'
import { changePassword } from '@/api/auth'
import { ApiError } from '@/api/http'

defineProps<{
  /** 是否显示弹窗（由父组件控制）。 */
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  /** 修改成功；父组件通常无需处理，弹窗已自行关闭并提示。 */
  success: []
}>()

interface ChangePasswordForm {
  old_password: string
  new_password: string
  confirm_password: string
}

const formRef = ref<FormInstance>()
const submitting = ref(false)
const form = reactive<ChangePasswordForm>({
  old_password: '',
  new_password: '',
  confirm_password: '',
})

const newPasswordValidator = (
  _rule: unknown,
  value: string,
  callback: (e?: Error) => void,
) => {
  if (value && value === form.old_password) {
    callback(new Error('新密码不能与原密码相同'))
    return
  }
  callback()
}

const confirmPasswordValidator = (
  _rule: unknown,
  value: string,
  callback: (e?: Error) => void,
) => {
  if (value && value !== form.new_password) {
    callback(new Error('两次输入的新密码不一致'))
    return
  }
  callback()
}

// 与后端 `POST /auth/change-password` 的 Zod 策略保持一致：新密码 ≥ 12 位。
const rules: FormRules<ChangePasswordForm> = {
  old_password: [{ required: true, message: '请输入原密码', trigger: 'blur' }],
  new_password: [
    { required: true, message: '请输入新密码', trigger: 'blur' },
    { min: 12, message: '新密码至少 12 位', trigger: 'blur' },
    { validator: newPasswordValidator, trigger: 'blur' },
  ],
  confirm_password: [
    { required: true, message: '请再次输入新密码', trigger: 'blur' },
    { validator: confirmPasswordValidator, trigger: 'blur' },
  ],
}

function resetForm(): void {
  // 关闭后立即清空明文，避免密码残留在响应式状态中。
  form.old_password = ''
  form.new_password = ''
  form.confirm_password = ''
  formRef.value?.clearValidate()
}

function handleVisibilityChange(value: boolean): void {
  if (submitting.value) return
  emit('update:modelValue', value)
}

async function handleSubmit(): Promise<void> {
  if (!formRef.value || submitting.value) return

  // 先同步置位，防止校验期间重复点击/回车触发两次请求。
  submitting.value = true
  try {
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid) return

    await changePassword({
      old_password: form.old_password,
      new_password: form.new_password,
    })
    ElMessage.success('密码修改成功，下次登录请使用新密码')
    emit('success')
    emit('update:modelValue', false)
  } catch (error) {
    ElMessage.error(
      error instanceof ApiError ? error.message : '修改密码失败，请稍后重试',
    )
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="修改登录密码"
    width="min(480px, calc(100vw - 32px))"
    :close-on-click-modal="false"
    :show-close="!submitting"
    destroy-on-close
    @update:model-value="handleVisibilityChange"
    @closed="resetForm"
  >
    <el-alert
      class="change-password-dialog__hint"
      type="info"
      title="新密码至少 12 位，且不能与原密码相同。修改成功后旧密码立即失效。"
      :closable="false"
      show-icon
    />

    <el-form
      ref="formRef"
      :model="form"
      :rules="rules"
      label-width="96px"
      autocomplete="off"
      @submit.prevent="handleSubmit"
    >
      <el-form-item label="原密码" prop="old_password">
        <el-input
          v-model="form.old_password"
          :prefix-icon="Lock"
          type="password"
          placeholder="请输入当前登录密码"
          autocomplete="current-password"
          show-password
        />
      </el-form-item>

      <el-form-item label="新密码" prop="new_password">
        <el-input
          v-model="form.new_password"
          :prefix-icon="Lock"
          type="password"
          placeholder="至少 12 位的新密码"
          autocomplete="new-password"
          show-password
        />
      </el-form-item>

      <el-form-item label="确认新密码" prop="confirm_password">
        <el-input
          v-model="form.confirm_password"
          :prefix-icon="Lock"
          type="password"
          placeholder="请再次输入新密码"
          autocomplete="new-password"
          show-password
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button :disabled="submitting" @click="handleVisibilityChange(false)">
        取消
      </el-button>
      <el-button type="primary" :loading="submitting" @click="handleSubmit">
        确认修改
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped lang="scss">
.change-password-dialog__hint {
  margin-bottom: var(--gws-space-5);
}
</style>
