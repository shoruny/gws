<script setup lang="ts">
import { ElMessage, ElMessageBox } from 'element-plus'
import dayjs from 'dayjs'
import { onMounted, ref } from 'vue'
import { AccountStatus, type BackendMeResponse } from '@gws/shared'
import { ApiError } from '@/api/http'
import { fetchBackendMe, rotateOwnJwtKey, rotateOwnPushKey } from '@/api/backend'
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue'
import CopyText from '@/components/CopyText.vue'
import OneTimeSecretDialog, {
  type OneTimeSecretItem,
} from '@/components/OneTimeSecretDialog.vue'

const loading = ref(false)
const profile = ref<BackendMeResponse | null>(null)
const rotatingJwt = ref(false)
const rotatingPush = ref(false)
const changePasswordVisible = ref(false)

const secretVisible = ref(false)
const secretTitle = ref('')
const secretItems = ref<OneTimeSecretItem[]>([])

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

function openSecretDialog(title: string, items: OneTimeSecretItem[]): void {
  secretTitle.value = title
  secretItems.value = items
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

onMounted(() => {
  void loadProfile()
})
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h2 class="page-header__title">我的凭证</h2>
        <p class="page-header__desc">查看当前后端账号信息，修改登录密码，并在需要时轮换密钥。密钥明文仅在轮换成功时显示一次。</p>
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
          <span class="mono">{{ profile.notify_url }}</span>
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
          <span class="card-header__hint">轮换后旧密钥立即失效，新密钥仅显示一次</span>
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
            <el-button
              type="warning"
              :loading="rotatingJwt"
              :disabled="rotatingPush"
              @click="handleRotateJwt"
            >
              更换 JWT Key
            </el-button>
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
            <el-button
              type="warning"
              :loading="rotatingPush"
              :disabled="rotatingJwt"
              @click="handleRotatePush"
            >
              更换 Push Key
            </el-button>
          </div>
        </el-descriptions-item>
      </el-descriptions>
      <el-empty v-else-if="!loading" description="暂无密钥信息" />
    </el-card>

    <ChangePasswordDialog v-model="changePasswordVisible" />

    <OneTimeSecretDialog
      v-model="secretVisible"
      :title="secretTitle"
      :items="secretItems"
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
}

@media (max-width: 768px) {
  .secret-row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
