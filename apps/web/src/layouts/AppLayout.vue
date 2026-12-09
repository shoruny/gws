<script setup lang="ts">
import {
  Connection,
  Document,
  Key,
  Lock,
  SwitchButton,
  User,
} from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { computed, ref, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Role } from '@gws/shared'
import ChangePasswordDialog from '@/components/ChangePasswordDialog.vue'
import { useAuthStore } from '@/stores/auth'

interface MenuItem {
  path: string
  label: string
  icon: Component
}

const MENUS: Record<Role, MenuItem[]> = {
  [Role.Admin]: [
    { path: '/admin/backends', label: '后端账号管理', icon: Connection },
    { path: '/admin/services', label: '服务账号管理', icon: User },
    { path: '/audit-logs', label: '审计日志', icon: Document },
  ],
  [Role.Backend]: [
    { path: '/backend/profile', label: '我的凭证', icon: Key },
    { path: '/audit-logs', label: '审计日志', icon: Document },
  ],
  [Role.Service]: [
    { path: '/service/backends', label: '后端账号列表', icon: Connection },
    { path: '/audit-logs', label: '审计日志', icon: Document },
  ],
}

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

const auth = useAuthStore()
const route = useRoute()
const router = useRouter()

const menuItems = computed<MenuItem[]>(() =>
  auth.role ? MENUS[auth.role] : [],
)
const roleLabel = computed(() =>
  auth.role ? ROLE_LABELS[auth.role] : '未登录',
)
const roleTagType = computed(() =>
  auth.role ? ROLE_TAG_TYPES[auth.role] : 'success',
)
const pageTitle = computed(() => route.meta.title ?? '控制台')

const changePasswordVisible = ref(false)

async function handleLogout(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定要退出登录吗？', '退出登录', {
      type: 'warning',
      confirmButtonText: '退出',
      cancelButtonText: '取消',
    })
  } catch {
    return
  }

  auth.logout()
  ElMessage.success('已退出登录')
  await router.replace({ name: 'login' })
}
</script>

<template>
  <el-container class="app-layout">
    <el-aside class="app-layout__aside" :width="'var(--gws-sidebar-width)'">
      <div class="app-layout__brand">
        <el-icon :size="22"><Key /></el-icon>
        <span>GWS 管理后台</span>
      </div>

      <el-menu
        class="app-layout__menu"
        :default-active="route.path"
        router
      >
        <el-menu-item
          v-for="item in menuItems"
          :key="item.path"
          :index="item.path"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </el-menu-item>
      </el-menu>
    </el-aside>

    <el-container class="app-layout__body">
      <el-header class="app-layout__header">
        <div class="app-layout__title">{{ pageTitle }}</div>

        <div class="app-layout__user">
          <el-tag :type="roleTagType" effect="plain">{{ roleLabel }}</el-tag>
          <span class="app-layout__username">{{ auth.user?.username }}</span>
          <el-button text :icon="Lock" @click="changePasswordVisible = true">
            修改密码
          </el-button>
          <el-button text :icon="SwitchButton" @click="handleLogout">
            退出
          </el-button>
        </div>
      </el-header>

      <el-main class="app-layout__main">
        <router-view />
      </el-main>
    </el-container>

    <ChangePasswordDialog v-model="changePasswordVisible" />
  </el-container>
</template>

<style scoped lang="scss">
.app-layout {
  height: 100vh;
  background: var(--gws-bg-page);

  &__aside {
    display: flex;
    flex-direction: column;
    background: var(--gws-bg-card);
    border-right: 1px solid var(--gws-border-color);
  }

  &__brand {
    display: flex;
    flex-shrink: 0;
    align-items: center;
    gap: var(--gws-space-2);
    height: var(--gws-header-height);
    padding: 0 var(--gws-space-5);
    color: var(--gws-text-primary);
    font-size: 17px;
    font-weight: 600;
    border-bottom: 1px solid var(--gws-border-color);
  }

  &__menu {
    flex: 1;
    border-right: none;
    --el-menu-active-color: var(--gws-color-primary);
  }

  &__body {
    min-width: 0;
  }

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--gws-space-4);
    height: var(--gws-header-height);
    padding: 0 var(--gws-space-6);
    background: var(--gws-bg-header);
    border-bottom: 1px solid var(--gws-border-color);
  }

  &__title {
    font-size: 16px;
    font-weight: 600;
  }

  &__user {
    display: flex;
    align-items: center;
    gap: var(--gws-space-2);
  }

  &__username {
    color: var(--gws-text-regular);
    font-weight: 500;
  }

  &__main {
    padding: 0;
    overflow: auto;
    background: var(--gws-bg-page);
  }
}

@media (max-width: 768px) {
  .app-layout {
    &__header {
      padding: 0 var(--gws-space-4);
    }

    &__username {
      display: none;
    }
  }
}
</style>
