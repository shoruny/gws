<script setup lang="ts">
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import dayjs from 'dayjs'
import { onMounted, reactive, ref } from 'vue'
import {
  AccountStatus,
  Role,
  type AdminAccountItem,
  type CreateBackendRequest,
  type CreateBackendResponse,
  type ResetPasswordResponse,
} from '@gws/shared'
import {
  createBackend,
  listAccounts,
  resetAccountPassword,
  updateBackend,
} from '@/api/admin'
import { ApiError } from '@/api/http'
import CopyText from '@/components/CopyText.vue'
import OneTimeSecretDialog, {
  type OneTimeSecretItem,
} from '@/components/OneTimeSecretDialog.vue'

type BackendRow = AdminAccountItem & {
  backend_id: string
  notify_url: string
  jwt_key_mask: string
  push_key_mask: string
}

const loading = ref(false)
const rows = ref<BackendRow[]>([])
const total = ref(0)

const query = reactive({
  keyword: '',
  status: '' as '' | AccountStatus,
  page: 1,
  pageSize: 20,
})

function formatTime(value?: number): string {
  if (!value) return '-'
  return dayjs(value).format('YYYY-MM-DD HH:mm:ss')
}

function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

function normalizeNotifyUrl(value: string): string {
  return value.trim()
}

function isValidNotifyUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

async function fetchList(): Promise<void> {
  loading.value = true
  try {
    const data = await listAccounts({
      role: Role.Backend,
      keyword: query.keyword.trim() || undefined,
      status: query.status || undefined,
      page: query.page,
      page_size: query.pageSize,
    })
    rows.value = data.items as BackendRow[]
    total.value = data.total
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '加载后端账号列表失败'))
  } finally {
    loading.value = false
  }
}

function handleSearch(): void {
  query.page = 1
  void fetchList()
}

function handleResetFilters(): void {
  query.keyword = ''
  query.status = ''
  query.page = 1
  void fetchList()
}

function handlePageChange(page: number): void {
  query.page = page
  void fetchList()
}

function handlePageSizeChange(size: number): void {
  query.pageSize = size
  query.page = 1
  void fetchList()
}

// -------------------- 创建 --------------------
const createVisible = ref(false)
const createSubmitting = ref(false)
const createFormRef = ref<FormInstance>()
const createForm = reactive<CreateBackendRequest>({
  username: '',
  notify_url: '',
})

const urlValidator = (_rule: unknown, value: string, callback: (e?: Error) => void) => {
  const normalized = normalizeNotifyUrl(value)
  if (!normalized) {
    callback(new Error('请输入通知 URL'))
    return
  }
  if (!isValidNotifyUrl(normalized)) {
    callback(new Error('请输入合法的 http/https URL'))
    return
  }
  callback()
}

const createRules: FormRules<CreateBackendRequest> = {
  username: [
    { required: true, whitespace: true, message: '请输入用户名', trigger: 'blur' },
    { min: 2, max: 64, message: '用户名长度需在 2-64 个字符', trigger: 'blur' },
  ],
  notify_url: [
    { required: true, validator: urlValidator, trigger: 'blur' },
  ],
}

function openCreate(): void {
  createForm.username = ''
  createForm.notify_url = ''
  createVisible.value = true
  setTimeout(() => createFormRef.value?.clearValidate(), 0)
}

async function submitCreate(): Promise<void> {
  if (!createFormRef.value || createSubmitting.value) return
  const valid = await createFormRef.value.validate().catch(() => false)
  if (!valid) return

  createSubmitting.value = true
  try {
    const payload: CreateBackendRequest = {
      username: createForm.username.trim(),
      notify_url: normalizeNotifyUrl(createForm.notify_url),
    }
    const result = await createBackend(payload)
    createVisible.value = false
    openSecretDialog('后端账号创建成功（凭证仅显示一次）', [
      { label: '用户名', value: result.username },
      { label: 'Backend ID', value: result.backend_id },
      { label: '初始密码', value: result.initial_password },
      { label: 'JWT Key', value: result.jwt_key },
      { label: 'Push Key', value: result.push_key },
    ], result)
    await fetchList()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '创建后端账号失败'))
  } finally {
    createSubmitting.value = false
  }
}

// -------------------- 编辑 notify_url --------------------
const editVisible = ref(false)
const editSubmitting = ref(false)
const editFormRef = ref<FormInstance>()
const editingRow = ref<BackendRow | null>(null)
const editForm = reactive<{ notify_url: string }>({ notify_url: '' })

const editRules: FormRules<{ notify_url: string }> = {
  notify_url: [{ required: true, validator: urlValidator, trigger: 'blur' }],
}

function openEdit(row: BackendRow): void {
  editingRow.value = row
  editForm.notify_url = row.notify_url
  editVisible.value = true
  setTimeout(() => editFormRef.value?.clearValidate(), 0)
}

async function submitEdit(): Promise<void> {
  if (!editFormRef.value || !editingRow.value || editSubmitting.value) return
  const valid = await editFormRef.value.validate().catch(() => false)
  if (!valid) return

  const nextUrl = normalizeNotifyUrl(editForm.notify_url)
  if (nextUrl === editingRow.value.notify_url) {
    editVisible.value = false
    return
  }

  editSubmitting.value = true
  try {
    await updateBackend(editingRow.value.id, { notify_url: nextUrl })
    ElMessage.success('通知 URL 已更新')
    editVisible.value = false
    editingRow.value = null
    await fetchList()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '更新通知 URL 失败'))
  } finally {
    editSubmitting.value = false
  }
}

// -------------------- 状态切换 --------------------
const statusUpdatingId = ref<number | null>(null)

async function onSwitchChange(row: BackendRow, val: string | number | boolean): Promise<void> {
  const next = val === true || val === AccountStatus.Active ? AccountStatus.Active : AccountStatus.Disabled
  const actionText = next === AccountStatus.Disabled ? '禁用' : '启用'
  try {
    await ElMessageBox.confirm(
      `确定要${actionText}后端账号「${row.username}」吗？${next === AccountStatus.Disabled ? '禁用后该账号将无法登录。' : ''}`,
      `${actionText}确认`,
      {
        type: 'warning',
        confirmButtonText: `确认${actionText}`,
        cancelButtonText: '取消',
        autofocus: false,
      },
    )
  } catch {
    rows.value = [...rows.value] // 强制回滚 el-switch 视觉状态
    return
  }

  statusUpdatingId.value = row.id
  try {
    await updateBackend(row.id, { status: next })
    ElMessage.success(`账号已${actionText}`)
    await fetchList()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, `${actionText}账号失败`))
    rows.value = [...rows.value]
  } finally {
    statusUpdatingId.value = null
  }
}

// -------------------- 重置密码 --------------------
const resetSubmittingId = ref<number | null>(null)

async function handleResetPassword(row: BackendRow): Promise<void> {
  if (resetSubmittingId.value) return
  try {
    await ElMessageBox.confirm(
      `确定要重置后端账号「${row.username}」的登录密码吗？重置后旧密码将立即失效，并强制下次登录修改密码。`,
      '重置密码确认',
      {
        type: 'warning',
        confirmButtonText: '确认重置',
        cancelButtonText: '取消',
        autofocus: false,
      },
    )
  } catch {
    return
  }

  resetSubmittingId.value = row.id
  try {
    const result = await resetAccountPassword(row.id)
    openSecretDialog('密码重置成功（新密码仅显示一次）', [
      { label: '用户名', value: result.username },
      { label: '新密码', value: result.initial_password },
    ], result)
    await fetchList()
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '重置密码失败'))
  } finally {
    resetSubmittingId.value = null
  }
}

// -------------------- 一次性凭证弹窗 --------------------
const secretVisible = ref(false)
const secretTitle = ref('')
const secretItems = ref<OneTimeSecretItem[]>([])
let secretSource: CreateBackendResponse | ResetPasswordResponse | null = null

function openSecretDialog(
  title: string,
  items: OneTimeSecretItem[],
  source: CreateBackendResponse | ResetPasswordResponse,
): void {
  secretTitle.value = title
  secretItems.value = items
  secretSource = source
  secretVisible.value = true
}

function clearSecretDialog(): void {
  // 立即清空明文，避免内存残留（S23 约定）
  secretItems.value = []
  secretTitle.value = ''
  secretSource = null
}

function handleSecretAcknowledge(): void {
  clearSecretDialog()
}

onMounted(() => {
  void fetchList()
})
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h2 class="page-header__title">后端账号管理</h2>
        <p class="page-header__desc">管理后端账号、通知地址与密钥状态。密钥仅在创建/轮换时显示一次。</p>
      </div>
      <el-button type="primary" @click="openCreate">新建后端账号</el-button>
    </div>

    <el-card shadow="never" class="page-card">
      <div class="toolbar">
        <el-input
          v-model="query.keyword"
          class="toolbar__item toolbar__item--keyword"
          placeholder="搜索用户名 / Backend ID / URL"
          clearable
          @keyup.enter="handleSearch"
          @clear="handleSearch"
        />
        <el-select
          v-model="query.status"
          class="toolbar__item toolbar__item--status"
          placeholder="账号状态"
          clearable
          @change="handleSearch"
        >
          <el-option label="启用" :value="AccountStatus.Active" />
          <el-option label="禁用" :value="AccountStatus.Disabled" />
        </el-select>
        <el-button type="primary" @click="handleSearch">查询</el-button>
        <el-button @click="handleResetFilters">重置</el-button>
      </div>

      <el-table v-loading="loading" :data="rows" stripe table-layout="auto">
        <el-table-column prop="username" label="用户名" min-width="140" show-overflow-tooltip />
        <el-table-column label="Backend ID" min-width="240">
          <template #default="{ row }">
            <CopyText :value="(row as BackendRow).backend_id" />
          </template>
        </el-table-column>
        <el-table-column prop="notify_url" label="通知 URL" min-width="260" show-overflow-tooltip />
        <el-table-column label="状态" width="110" align="center">
          <template #default="{ row }">
            <el-switch
              :model-value="(row as BackendRow).status === AccountStatus.Active"
              :loading="statusUpdatingId === (row as BackendRow).id"
              :disabled="statusUpdatingId === (row as BackendRow).id"
              inline-prompt
              active-text="启用"
              inactive-text="禁用"
              @change="(val: string | number | boolean) => onSwitchChange(row as BackendRow, val)"
            />
          </template>
        </el-table-column>
        <el-table-column label="JWT Key" min-width="170">
          <template #default="{ row }">
            <span class="mono">{{ (row as BackendRow).jwt_key_mask || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="Push Key" min-width="170">
          <template #default="{ row }">
            <span class="mono">{{ (row as BackendRow).push_key_mask || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="更新时间" min-width="170">
          <template #default="{ row }">
            {{ formatTime((row as BackendRow).updated_at) }}
          </template>
        </el-table-column>
        <el-table-column label="操作" width="180" fixed="right">
          <template #default="{ row }">
            <el-button link type="primary" @click="openEdit(row as BackendRow)">编辑</el-button>
            <el-button
              link
              type="warning"
              :loading="resetSubmittingId === (row as BackendRow).id"
              :disabled="resetSubmittingId === (row as BackendRow).id"
              @click="handleResetPassword(row as BackendRow)"
            >
              重置密码
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="pagination-bar">
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.pageSize"
          :total="total"
          :page-sizes="[10, 20, 50]"
          layout="total, sizes, prev, pager, next, jumper"
          background
          @current-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </el-card>

    <!-- 创建弹窗 -->
    <el-dialog
      v-model="createVisible"
      title="新建后端账号"
      width="min(560px, calc(100vw - 32px))"
      :close-on-click-modal="false"
      destroy-on-close
      @closed="createFormRef?.clearValidate()"
    >
      <el-form
        ref="createFormRef"
        :model="createForm"
        :rules="createRules"
        label-width="96px"
        autocomplete="off"
      >
        <el-form-item label="用户名" prop="username">
          <el-input
            v-model="createForm.username"
            placeholder="请输入登录用户名"
            maxlength="64"
            clearable
          />
        </el-form-item>
        <el-form-item label="通知 URL" prop="notify_url">
          <el-input
            v-model="createForm.notify_url"
            placeholder="https://example.com/notify"
            maxlength="2048"
            clearable
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="createSubmitting" @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="createSubmitting" @click="submitCreate">
          创建
        </el-button>
      </template>
    </el-dialog>

    <!-- 编辑弹窗 -->
    <el-dialog
      v-model="editVisible"
      title="编辑通知 URL"
      width="min(560px, calc(100vw - 32px))"
      :close-on-click-modal="false"
      destroy-on-close
      @closed="editFormRef?.clearValidate()"
    >
      <el-form
        ref="editFormRef"
        :model="editForm"
        :rules="editRules"
        label-width="96px"
        autocomplete="off"
      >
        <el-form-item label="用户名">
          <span>{{ editingRow?.username || '-' }}</span>
        </el-form-item>
        <el-form-item label="通知 URL" prop="notify_url">
          <el-input
            v-model="editForm.notify_url"
            placeholder="https://example.com/notify"
            maxlength="2048"
            clearable
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="editSubmitting" @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editSubmitting" @click="submitEdit">
          保存
        </el-button>
      </template>
    </el-dialog>

    <OneTimeSecretDialog
      v-model="secretVisible"
      :title="secretTitle"
      :items="secretItems"
      @acknowledge="handleSecretAcknowledge"
      @update:model-value="(v: boolean) => { if (!v) clearSecretDialog() }"
    />
  </div>
</template>

<style scoped lang="scss">
.page-header {
  align-items: flex-start;

  &__desc {
    margin: var(--gws-space-2) 0 0;
    color: var(--gws-text-secondary);
    font-size: 13px;
  }
}

.toolbar {
  &__item {
    &--keyword {
      width: 320px;
      max-width: 100%;
    }

    &--status {
      width: 160px;
      max-width: 100%;
    }
  }
}

.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
    'Liberation Mono', 'Courier New', monospace;
  font-size: 12px;
  color: var(--gws-text-regular);
}
</style>
