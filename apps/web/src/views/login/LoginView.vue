<script setup lang="ts">
import { Key, Lock, User } from '@element-plus/icons-vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import { reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { LoginRequest } from '@gws/shared'
import { ApiError } from '@/api/http'
import { useAuthStore } from '@/stores/auth'
import { resolveLoginRedirect } from './redirect'

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()

const formRef = ref<FormInstance>()
const form = reactive<LoginRequest>({
  username: '',
  password: '',
})

const rules: FormRules = {
  username: [
    { required: true, whitespace: true, message: '请输入用户名', trigger: 'blur' },
  ],
  password: [{ required: true, message: '请输入登录密码', trigger: 'blur' }],
}

const submitting = ref(false)
const errorMessage = ref('')

/**
 * 登录成功后再拉一次 `/auth/me`，用于判断是否仍在使用初始密码。
 * 该请求失败不应阻塞登录（登录态失效由 http 层统一处理）。
 */
async function notifyMustChangePassword(): Promise<void> {
  try {
    const me = await auth.refreshMe()
    if (me?.must_change_password) {
      ElMessage.warning({
        message: '当前账号仍在使用初始密码，请点击右上角「修改密码」尽快修改登录密码。',
        duration: 8000,
        showClose: true,
      })
    }
  } catch {
    // 忽略：登录结果已经成功，`/auth/me` 偶发失败不影响进入系统。
  }
}

async function handleSubmit(): Promise<void> {
  if (submitting.value) return

  errorMessage.value = ''
  if (!formRef.value) return

  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return

  submitting.value = true
  try {
    const result = await auth.login({
      username: form.username.trim(),
      password: form.password,
    })

    await notifyMustChangePassword()

    // refreshMe 若因登录态失效触发了统一登出，则停留在当前页，避免带着无效会话跳转。
    if (!auth.isAuthenticated) return

    const role = auth.role ?? result.user.role
    await router.replace(resolveLoginRedirect(route.query.redirect, role))
  } catch (error) {
    errorMessage.value =
      error instanceof ApiError ? error.message : '登录失败，请稍后重试'
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <el-card class="login-card" shadow="always">
      <div class="login-card__brand">
        <div class="login-card__logo">
          <el-icon :size="26"><Key /></el-icon>
        </div>
        <h1 class="login-card__title">GWS 管理后台</h1>
        <p class="login-card__subtitle">后台账号与密钥管理系统</p>
      </div>

      <el-alert
        v-if="errorMessage"
        class="login-card__error"
        type="error"
        :title="errorMessage"
        :closable="false"
        show-icon
      />

      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        label-position="top"
        size="large"
        @submit.prevent="handleSubmit"
      >
        <el-form-item label="用户名" prop="username">
          <el-input
            v-model="form.username"
            :prefix-icon="User"
            placeholder="请输入用户名"
            autocomplete="username"
            clearable
            autofocus
          />
        </el-form-item>

        <el-form-item label="密码" prop="password">
          <el-input
            v-model="form.password"
            :prefix-icon="Lock"
            type="password"
            placeholder="请输入登录密码"
            autocomplete="current-password"
            show-password
          />
        </el-form-item>

        <el-button
          class="login-card__submit"
          type="primary"
          native-type="submit"
          :loading="submitting"
        >
          {{ submitting ? '登录中…' : '登 录' }}
        </el-button>
      </el-form>
    </el-card>

    <p class="login-page__footer">
      密钥与初始密码仅显示一次，请妥善保管
    </p>
  </div>
</template>

<style scoped lang="scss">
.login-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100vh;
  padding: var(--gws-space-6);
  background:
    radial-gradient(circle at 15% 15%, rgb(47 111 237 / 12%), transparent 45%),
    radial-gradient(circle at 85% 85%, rgb(24 160 88 / 10%), transparent 40%),
    var(--gws-bg-page);

  &__footer {
    margin: var(--gws-space-6) 0 0;
    color: var(--gws-text-secondary);
    font-size: 13px;
  }
}

.login-card {
  width: 100%;
  max-width: 420px;
  border: none;
  border-radius: var(--gws-radius-lg);
  box-shadow: 0 18px 48px rgb(31 39 51 / 12%);

  :deep(.el-card__body) {
    padding: var(--gws-space-8);
  }

  &__brand {
    margin-bottom: var(--gws-space-6);
    text-align: center;
  }

  &__logo {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 52px;
    height: 52px;
    margin-bottom: var(--gws-space-3);
    color: #fff;
    background: var(--gws-color-primary);
    border-radius: var(--gws-radius-md);
  }

  &__title {
    margin: 0;
    color: var(--gws-text-primary);
    font-size: 22px;
    font-weight: 600;
    letter-spacing: 1px;
  }

  &__subtitle {
    margin: var(--gws-space-2) 0 0;
    color: var(--gws-text-secondary);
    font-size: 13px;
  }

  &__error {
    margin-bottom: var(--gws-space-4);
  }

  &__submit {
    width: 100%;
    margin-top: var(--gws-space-2);
    letter-spacing: 2px;
  }
}
</style>
