<script setup lang="ts">
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import dayjs from 'dayjs'
import { onMounted, reactive, ref } from 'vue'
import { AccountStatus, type BackendMeResponse } from '@gws/shared'
import { ApiError } from '@/api/http'
import {
  fetchBackendMe,
  revealOwnJwtKey,
  revealOwnPushKey,
  rotateOwnJwtKey,
  rotateOwnPushKey,
  updateOwnNotifyUrl,
} from '@/api/backend'
import { normalizeNotifyUrl, notifyUrlPlaceholder, validateNotifyUrl } from '@/utils/url'
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue'
import CopyText from '@/components/CopyText.vue'
import OneTimeSecretDialog, {
  type OneTimeSecretItem,
} from '@/components/OneTimeSecretDialog.vue'

const loading = ref(false)
const profile = ref<BackendMeResponse | null>(null)
const rotatingJwt = ref(false)
const rotatingPush = ref(false)
const revealingJwt = ref(false)
const revealingPush = ref(false)
const changePasswordVisible = ref(false)
const notifyUrlVisible = ref(false)
const notifyUrlSubmitting = ref(false)
const notifyUrlFormRef = ref<FormInstance>()
const notifyUrlForm = reactive<{ notify_url: string }>({ notify_url: '' })

const secretVisible = ref(false)
const secretTitle = ref('')
const secretItems = ref<OneTimeSecretItem[]>([])
const secretWarningText = ref(
  '请立即复制并妥善保存以下凭证。关闭后将无法再次查看，且系统不会保存明文。',
)

function formatTime(value?: number): string {
  if (!value) return '-'
  return dayjs(value).format('YYYY-MM-DD HH:mm:ss')
}

function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

async function loadProfile(): Promise<void> {
  loading.value = true
  try {
    profile.value = await fetchBackendMe()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '加载我的凭证信息失败'))
  } finally {
    loading.value = false
  }
}

// -------------------- 修改通知 URL --------------------
// 校验口径与服务端共享配置联动（见 @/utils/url，禁止内网/环回/http 与否由共享策略决定）。
const notifyUrlValidator = (_rule: unknown, value: string, callback: (e?: Error) => void) => {
  const message = validateNotifyUrl(normalizeNotifyUrl(value))
  if (message) {
    callback(new Error(message))
    return
  }
  callback()
}

const notifyUrlRules: FormRules<{ notify_url: string }> = {
  notify_url: [{ required: true, validator: notifyUrlValidator, trigger: 'blur' }],
}

function openNotifyUrlEdit(): void {
  if (!profile.value) return
  notifyUrlForm.notify_url = profile.value.notify_url
  notifyUrlVisible.value = true
  setTimeout(() => notifyUrlFormRef.value?.clearValidate(), 0)
}

async function submitNotifyUrlEdit(): Promise<void> {
  if (!notifyUrlFormRef.value || !profile.value || notifyUrlSubmitting.value) return
  const valid = await notifyUrlFormRef.value.validate().catch(() => false)
  if (!valid) return

  const nextUrl = normalizeNotifyUrl(notifyUrlForm.notify_url)
  if (nextUrl === profile.value.notify_url) {
    notifyUrlVisible.value = false
    return
  }

  notifyUrlSubmitting.value = true
  try {
    profile.value = await updateOwnNotifyUrl({ notify_url: nextUrl })
    ElMessage.success('通知 URL 已更新')
    notifyUrlVisible.value = false
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '更新通知 URL 失败'))
  } finally {
    notifyUrlSubmitting.value = false
  }
}

const ROTATE_WARNING_TEXT =
  '请立即复制并妥善保存以下凭证。关闭后将无法再次查看，且系统不会保存明文。'
const REVEAL_WARNING_TEXT =
  '该密钥可再次查看，但每次查看都会记入审计日志。请立即复制并妥善保存，关闭后窗口中的明文将被清空。'

function openSecretDialog(
  title: string,
  items: OneTimeSecretItem[],
  warningText: string = ROTATE_WARNING_TEXT,
): void {
  secretTitle.value = title
  secretItems.value = items
  secretWarningText.value = warningText
  secretVisible.value = true
}

function clearSecretDialog(): void {
  // 立即清空明文，避免内存残留（S23 约定）
  secretItems.value = []
  secretTitle.value = ''
}

function handleSecretAcknowledge(): void {
  clearSecretDialog()
}

async function handleRotateJwt(): Promise<void> {
  if (rotatingJwt.value || !profile.value) return
  try {
    await ElMessageBox.confirm(
      '确定要轮换 JWT Key 吗？轮换后旧密钥立即失效，请同步更新调用方。',
      '轮换 JWT Key 确认',
      {
        type: 'warning',
        confirmButtonText: '确认轮换',
        cancelButtonText: '取消',
        autofocus: false,
      },
    )
  } catch {
    return
  }

  rotatingJwt.value = true
  try {
    const result = await rotateOwnJwtKey()
    openSecretDialog('JWT Key 轮换成功（新密钥仅显示一次）', [
      { label: 'JWT Key', value: result.jwt_key },
    ])
    await loadProfile()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '轮换 JWT Key 失败'))
  } finally {
    rotatingJwt.value = false
  }
}

async function handleRotatePush(): Promise<void> {
  if (rotatingPush.value || !profile.value) return
  try {
    await ElMessageBox.confirm(
      '确定要轮换 Push Key 吗？轮换后旧密钥立即失效，请同步更新调用方。',
      '轮换 Push Key 确认',
      {
        type: 'warning',
        confirmButtonText: '确认轮换',
        cancelButtonText: '取消',
        autofocus: false,
      },
    )
  } catch {
    return
  }

  rotatingPush.value = true
  try {
    const result = await rotateOwnPushKey()
    openSecretDialog('Push Key 轮换成功（新密钥仅显示一次）', [
      { label: 'Push Key', value: result.push_key },
    ])
    await loadProfile()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '轮换 Push Key 失败'))
  } finally {
    rotatingPush.value = false
  }
}

async function handleRevealJwt(): Promise<void> {
  if (revealingJwt.value || !profile.value) return
  revealingJwt.value = true
  try {
    const result = await revealOwnJwtKey()
    openSecretDialog(
      '查看 JWT Key（当前密钥）',
      [{ label: 'JWT Key', value: result.jwt_key }],
      REVEAL_WARNING_TEXT,
    )
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '查看 JWT Key 失败'))
  } finally {
    revealingJwt.value = false
  }
}

async function handleRevealPush(): Promise<void> {
  if (revealingPush.value || !profile.value) return
  revealingPush.value = true
  try {
    const result = await revealOwnPushKey()
    openSecretDialog(
      '查看 Push Key（当前密钥）',
      [{ label: 'Push Key', value: result.push_key }],
      REVEAL_WARNING_TEXT,
    )
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '查看 Push Key 失败'))
  } finally {
    revealingPush.value = false
  }
}

onMounted(() => {
  void loadProfile()
})
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h2 class="page-header__title">我的凭证</h2>
        <p class="page-header__desc">查看当前后端账号信息，修改登录密码与通知 URL，并查看或轮换自己的密钥。查看当前密钥明文会记入审计日志。</p>
      </div>
      <el-button :loading="loading" @click="loadProfile">刷新</el-button>
    </div>

    <el-card v-loading="loading" shadow="never" class="page-card profile-card">
      <template #header>
        <div class="card-header">
          <span class="card-header__title">账号信息</span>
        </div>
      </template>

      <el-descriptions v-if="profile" :column="1" border label-width="140px">
        <el-descriptions-item label="用户名">
          {{ profile.username }}
        </el-descriptions-item>
        <el-descriptions-item label="Backend ID">
          <CopyText :value="profile.backend_id" />
        </el-descriptions-item>
        <el-descriptions-item label="通知 URL">
          <div class="secret-row">
            <span class="mono">{{ profile.notify_url }}</span>
            <el-button type="primary" plain @click="openNotifyUrlEdit">修改通知 URL</el-button>
          </div>
        </el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="profile.status === AccountStatus.Active ? 'success' : 'info'">
            {{ profile.status === AccountStatus.Active ? '启用' : '禁用' }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="登录密码">
          <div class="secret-row">
            <span class="text-muted">定期更换登录密码，修改成功后旧密码立即失效</span>
            <el-button type="primary" plain @click="changePasswordVisible = true">
              修改密码
            </el-button>
          </div>
        </el-descriptions-item>
      </el-descriptions>
      <el-empty v-else-if="!loading" description="暂无账号信息" />
    </el-card>

    <el-card v-loading="loading" shadow="never" class="page-card">
      <template #header>
        <div class="card-header">
          <span class="card-header__title">密钥管理</span>
          <span class="card-header__hint">可查看当前密钥（查看行为记入审计）；轮换后旧密钥立即失效</span>
        </div>
      </template>

      <el-descriptions v-if="profile" :column="1" border label-width="140px">
        <el-descriptions-item label="JWT Key">
          <div class="secret-row">
            <div class="secret-row__main">
              <span class="mono">{{ profile.jwt_key_mask || '-' }}</span>
              <span class="secret-row__time text-muted">
                最近更新时间：{{ formatTime(profile.jwt_key_updated_at) }}
              </span>
            </div>
            <div class="secret-row__actions">
              <el-button
                plain
                :loading="revealingJwt"
                :disabled="rotatingJwt || rotatingPush || revealingPush"
                @click="handleRevealJwt"
              >
                查看 JWT Key
              </el-button>
              <el-button
                type="warning"
                :loading="rotatingJwt"
                :disabled="rotatingPush || revealingJwt || revealingPush"
                @click="handleRotateJwt"
              >
                更换 JWT Key
              </el-button>
            </div>
          </div>
        </el-descriptions-item>
        <el-descriptions-item label="Push Key">
          <div class="secret-row">
            <div class="secret-row__main">
              <span class="mono">{{ profile.push_key_mask || '-' }}</span>
              <span class="secret-row__time text-muted">
                最近更新时间：{{ formatTime(profile.push_key_updated_at) }}
              </span>
            </div>
            <div class="secret-row__actions">
              <el-button
                plain
                :loading="revealingPush"
                :disabled="rotatingJwt || rotatingPush || revealingJwt"
                @click="handleRevealPush"
              >
                查看 Push Key
              </el-button>
              <el-button
                type="warning"
                :loading="rotatingPush"
                :disabled="rotatingJwt || revealingJwt || revealingPush"
                @click="handleRotatePush"
              >
                更换 Push Key
              </el-button>
            </div>
          </div>
        </el-descriptions-item>
      </el-descriptions>
      <el-empty v-else-if="!loading" description="暂无密钥信息" />
    </el-card>

    <!-- 修改通知 URL 弹窗 -->
    <el-dialog
      v-model="notifyUrlVisible"
      title="修改通知 URL"
      width="min(560px, calc(100vw - 32px))"
      :close-on-click-modal="false"
      destroy-on-close
      @closed="notifyUrlFormRef?.clearValidate()"
    >
      <el-form
        ref="notifyUrlFormRef"
        :model="notifyUrlForm"
        :rules="notifyUrlRules"
        label-width="96px"
        autocomplete="off"
      >
        <el-form-item label="通知 URL" prop="notify_url">
          <el-input
            v-model="notifyUrlForm.notify_url"
            :placeholder="notifyUrlPlaceholder"
            maxlength="2048"
            clearable
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="notifyUrlSubmitting" @click="notifyUrlVisible = false">取消</el-button>
        <el-button type="primary" :loading="notifyUrlSubmitting" @click="submitNotifyUrlEdit">
          保存
        </el-button>
      </template>
    </el-dialog>

    <ChangePasswordDialog v-model="changePasswordVisible" />

    <OneTimeSecretDialog
      v-model="secretVisible"
      :title="secretTitle"
      :items="secretItems"
      :warning-text="secretWarningText"
      @acknowledge="handleSecretAcknowledge"
      @update:model-value="(val: boolean) => { if (!val) clearSecretDialog() }"
    />
  </div>
</template>

<style scoped lang="scss">
.page-header__desc {
  margin: 6px 0 0;
  color: var(--gws-text-secondary);
  font-size: 13px;
}

.page-card + .page-card {
  margin-top: var(--gws-space-4);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--gws-space-3);

  &__title {
    font-weight: 600;
    color: var(--gws-text-primary);
  }

  &__hint {
    color: var(--gws-text-secondary);
    font-size: 12px;
  }
}

.secret-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--gws-space-4);

  &__main {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--gws-space-2);
    min-width: 0;
    word-break: break-all;
  }

  &__time {
    font-size: 12px;
  }

  &__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gws-space-2);
  }
}

@media (max-width: 768px) {
  .secret-row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
