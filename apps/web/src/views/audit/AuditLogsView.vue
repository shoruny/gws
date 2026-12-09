<script setup lang="ts">
import { ElMessage } from 'element-plus'
import dayjs from 'dayjs'
import { computed, onMounted, reactive, ref } from 'vue'
import {
  AuditAction,
  Role,
  type AdminAccountItem,
  type AuditLogItem,
} from '@gws/shared'
import { listAccounts } from '@/api/admin'
import { listAuditLogs } from '@/api/audit'
import { ApiError } from '@/api/http'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()

const isAdmin = computed(() => auth.role === Role.Admin)
const isBackend = computed(() => auth.role === Role.Backend)

const pageTitle = computed(() => (isBackend.value ? '与我相关的记录' : '审计日志'))
const pageDescription = computed(() => {
  if (isAdmin.value) {
    return '查看全部审计记录，可按时间范围与账号筛选。详情中的敏感字段已由后端脱敏。'
  }
  if (isBackend.value) {
    return '仅展示与当前账号相关的审计记录，可按时间范围筛选。'
  }
  return '查看全部审计记录，可按时间范围筛选。'
})

const ROLE_LABELS: Record<Role, string> = {
  [Role.Admin]: '管理员',
  [Role.Backend]: '后端账号',
  [Role.Service]: '服务账号',
}

const ROLE_TAG_TYPES: Record<Role, 'danger' | 'warning' | 'success'> = {
  [Role.Admin]: 'danger',
  [Role.Backend]: 'warning',
  [Role.Service]: 'success',
}

const ACTION_LABELS: Record<AuditAction, string> = {
  [AuditAction.CreateBackend]: '创建后端账号',
  [AuditAction.CreateService]: '创建服务账号',
  [AuditAction.UpdateNotifyUrl]: '修改通知 URL',
  [AuditAction.UpdateStatus]: '修改账号状态',
  [AuditAction.ResetPassword]: '重置密码',
  [AuditAction.ChangePassword]: '修改密码',
  [AuditAction.RotateJwtKey]: '更换 JWT Key',
  [AuditAction.RotatePushKey]: '更换 Push Key',
  [AuditAction.ViewJwtKey]: '查看 JWT Key',
  [AuditAction.ViewPushKey]: '查看 Push Key',
}

const loading = ref(false)
const rows = ref<AuditLogItem[]>([])
const total = ref(0)

const dateRange = ref<[Date, Date] | null>(null)
const accountId = ref<number | undefined>()

const query = reactive({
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

function roleLabel(role: Role): string {
  return ROLE_LABELS[role] ?? role
}

function roleTagType(role: Role): 'danger' | 'warning' | 'success' {
  return ROLE_TAG_TYPES[role] ?? 'success'
}

function actionLabel(action: AuditAction): string {
  return ACTION_LABELS[action] ?? action
}

function targetLabel(row: AuditLogItem): string {
  if (row.target_username) return row.target_username
  if (row.target_account_id != null) return `#${row.target_account_id}`
  return '-'
}

function hasDetail(row: AuditLogItem): boolean {
  return row.detail !== null && Object.keys(row.detail).length > 0
}

async function fetchList(): Promise<void> {
  loading.value = true
  try {
    const range = dateRange.value
    const data = await listAuditLogs({
      start_time: range?.[0] ? dayjs(range[0]).valueOf() : undefined,
      end_time: range?.[1] ? dayjs(range[1]).valueOf() : undefined,
      account_id: isAdmin.value ? accountId.value : undefined,
      page: query.page,
      page_size: query.pageSize,
    })
    rows.value = data.items
    total.value = data.total
  } catch (error) {
    ElMessage.error(toErrorMessage(error, '加载审计日志失败'))
  } finally {
    loading.value = false
  }
}

function handleSearch(): void {
  query.page = 1
  void fetchList()
}

function handleReset(): void {
  dateRange.value = null
  accountId.value = undefined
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

// -------------------- 管理员：账号筛选 --------------------
const accountOptions = ref<AdminAccountItem[]>([])
const accountLoading = ref(false)
let accountRequestSeq = 0

function accountOptionLabel(item: AdminAccountItem): string {
  return `${item.username}（${roleLabel(item.role)}）`
}

async function searchAccounts(keyword: string): Promise<void> {
  if (!isAdmin.value) return

  const seq = ++accountRequestSeq
  accountLoading.value = true
  try {
    const data = await listAccounts({
      keyword: keyword.trim() || undefined,
      page: 1,
      page_size: 50,
    })
    if (seq !== accountRequestSeq) return
    accountOptions.value = data.items
  } catch (error) {
    if (seq !== accountRequestSeq) return
    ElMessage.error(toErrorMessage(error, '加载账号列表失败'))
  } finally {
    if (seq === accountRequestSeq) {
      accountLoading.value = false
    }
  }
}

// -------------------- 详情弹窗 --------------------
const detailVisible = ref(false)
const detailTitle = ref('')
const detailText = ref('')

function openDetail(row: AuditLogItem): void {
  detailTitle.value = `${actionLabel(row.action)} · ${row.actor_username}`
  detailText.value = row.detail ? JSON.stringify(row.detail, null, 2) : '无详情'
  detailVisible.value = true
}

function clearDetail(): void {
  detailText.value = ''
  detailTitle.value = ''
}

onMounted(() => {
  void fetchList()
  if (isAdmin.value) {
    void searchAccounts('')
  }
})
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h2 class="page-header__title">{{ pageTitle }}</h2>
        <p class="page-header__desc">{{ pageDescription }}</p>
      </div>
    </div>

    <el-card shadow="never" class="page-card">
      <div class="toolbar">
        <el-date-picker
          v-model="dateRange"
          class="toolbar__item toolbar__item--range"
          type="datetimerange"
          range-separator="至"
          start-placeholder="开始时间"
          end-placeholder="结束时间"
          unlink-panels
        />
        <el-select
          v-if="isAdmin"
          v-model="accountId"
          class="toolbar__item toolbar__item--account"
          placeholder="按账号筛选（操作人或目标账号）"
          filterable
          remote
          clearable
          :remote-method="searchAccounts"
          :loading="accountLoading"
          @change="handleSearch"
        >
          <el-option
            v-for="item in accountOptions"
            :key="item.id"
            :label="accountOptionLabel(item)"
            :value="item.id"
          />
        </el-select>
        <div class="toolbar__actions">
          <el-button type="primary" @click="handleSearch">查询</el-button>
          <el-button @click="handleReset">重置</el-button>
        </div>
      </div>

      <el-table v-loading="loading" :data="rows" stripe class="data-table">
        <el-table-column label="时间" min-width="170">
          <template #default="{ row }">
            {{ formatTime((row as AuditLogItem).created_at) }}
          </template>
        </el-table-column>
        <el-table-column label="操作人" min-width="190">
          <template #default="{ row }">
            <div class="actor">
              <span class="actor__name">{{ (row as AuditLogItem).actor_username }}</span>
              <el-tag
                :type="roleTagType((row as AuditLogItem).actor_role)"
                size="small"
                effect="plain"
              >
                {{ roleLabel((row as AuditLogItem).actor_role) }}
              </el-tag>
            </div>
          </template>
        </el-table-column>
        <el-table-column label="操作类型" min-width="160">
          <template #default="{ row }">
            {{ actionLabel((row as AuditLogItem).action) }}
          </template>
        </el-table-column>
        <el-table-column label="目标账号" min-width="170" show-overflow-tooltip>
          <template #default="{ row }">
            {{ targetLabel(row as AuditLogItem) }}
          </template>
        </el-table-column>
        <el-table-column label="详情" width="110" align="center">
          <template #default="{ row }">
            <el-button
              link
              type="primary"
              :disabled="!hasDetail(row as AuditLogItem)"
              @click="openDetail(row as AuditLogItem)"
            >
              查看详情
            </el-button>
          </template>
        </el-table-column>
        <el-table-column label="IP" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">
            {{ (row as AuditLogItem).ip || '-' }}
          </template>
        </el-table-column>
        <template #empty>
          <el-empty description="暂无审计记录" />
        </template>
      </el-table>

      <div class="pagination-bar">
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.pageSize"
          :total="total"
          :page-sizes="[10, 20, 50, 100]"
          layout="total, sizes, prev, pager, next, jumper"
          background
          @current-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </el-card>

    <el-dialog
      v-model="detailVisible"
      :title="detailTitle || '审计详情'"
      width="min(680px, calc(100vw - 32px))"
      destroy-on-close
      @closed="clearDetail"
    >
      <el-alert
        type="info"
        :closable="false"
        show-icon
        title="以下内容来自审计日志接口，敏感字段已由后端脱敏。"
      />
      <pre class="json-view">{{ detailText }}</pre>
    </el-dialog>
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
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;

  &__item {
    &--range {
      width: 380px;
      max-width: 100%;
    }

    &--account {
      width: 300px;
      max-width: 100%;
    }
  }

  &__actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
}

.actor {
  display: flex;
  align-items: center;
  gap: 8px;

  &__name {
    color: var(--gws-text-primary);
    font-weight: 500;
  }
}

.data-table {
  width: 100%;
}

.pagination-bar {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.json-view {
  max-height: 50vh;
  margin: var(--gws-space-4) 0 0;
  padding: var(--gws-space-4);
  overflow: auto;
  color: var(--gws-text-regular);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas,
    'Liberation Mono', 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--gws-bg-page);
  border: 1px solid var(--gws-border-color);
  border-radius: var(--gws-radius-md);
}

@media (max-width: 900px) {
  .toolbar {
    &__item--range,
    &__item--account {
      width: 100%;
    }

    &__actions {
      width: 100%;
      margin-left: 0;
      justify-content: flex-end;
    }
  }
}
</style>
