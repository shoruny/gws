<script setup lang="ts">
import { ElMessage } from 'element-plus'
import { onMounted, reactive, ref } from 'vue'
import { AccountStatus, type ServiceBackendItem } from '@gws/shared'
import { listServiceBackends } from '@/api/service'
import { ApiError } from '@/api/http'
import CopyText from '@/components/CopyText.vue'

const loading = ref(false)
const rows = ref<ServiceBackendItem[]>([])
const total = ref(0)

const query = reactive({
  keyword: '',
  page: 1,
  pageSize: 20,
})

function toErrorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback
}

function statusLabel(status: AccountStatus): string {
  return status === AccountStatus.Active ? '正常' : '已禁用'
}

function statusTagType(status: AccountStatus): 'success' | 'danger' {
  return status === AccountStatus.Active ? 'success' : 'danger'
}

async function fetchList(): Promise<void> {
  loading.value = true
  try {
    const data = await listServiceBackends({
      keyword: query.keyword.trim() || undefined,
      page: query.page,
      page_size: query.pageSize,
    })
    rows.value = data.items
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

function handleReset(): void {
  query.keyword = ''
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

onMounted(() => {
  void fetchList()
})
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <div>
        <h2 class="page-header__title">后端账号列表</h2>
        <p class="page-header__desc">
          只读查看可接入的后端账号信息。密钥由后端账号自行管理，此页面不会展示任何密钥。
        </p>
      </div>
    </div>

    <el-card shadow="never" class="page-card">
      <div class="toolbar">
        <el-input
          v-model="query.keyword"
          class="toolbar__item toolbar__item--keyword"
          placeholder="搜索用户名或 Backend ID"
          clearable
          @keyup.enter="handleSearch"
          @clear="handleSearch"
        />
        <div class="toolbar__actions">
          <el-button type="primary" @click="handleSearch">查询</el-button>
          <el-button @click="handleReset">重置</el-button>
        </div>
      </div>

      <el-table v-loading="loading" :data="rows" stripe class="data-table">
        <el-table-column prop="username" label="用户名" min-width="160" show-overflow-tooltip />
        <el-table-column prop="backend_id" label="Backend ID" min-width="180">
          <template #default="{ row }">
            <CopyText :value="row.backend_id" />
          </template>
        </el-table-column>
        <el-table-column prop="notify_url" label="通知 URL" min-width="280" show-overflow-tooltip>
          <template #default="{ row }">
            <span>{{ row.notify_url || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="110" align="center">
          <template #default="{ row }">
            <el-tag :type="statusTagType(row.status)" size="small">
              {{ statusLabel(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <template #empty>
          <el-empty description="暂无后端账号" />
        </template>
      </el-table>

      <div class="pagination-wrap">
        <el-pagination
          :current-page="query.page"
          :page-size="query.pageSize"
          :page-sizes="[10, 20, 50, 100]"
          :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          background
          @current-change="handlePageChange"
          @size-change="handlePageSizeChange"
        />
      </div>
    </el-card>
  </div>
</template>

<style scoped lang="scss">
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;

  &__item {
    &--keyword {
      width: 280px;
    }
  }

  &__actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
}

.data-table {
  width: 100%;
}

.pagination-wrap {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

@media (max-width: 900px) {
  .toolbar {
    &__item--keyword {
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
