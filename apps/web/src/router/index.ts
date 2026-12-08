import { Role } from '@gws/shared'
import {
  createRouter,
  createWebHistory,
  type RouteRecordRaw,
} from 'vue-router'
import AppLayout from '@/layouts/AppLayout.vue'
import LoginView from '@/views/login/LoginView.vue'
import BackendsView from '@/views/admin/BackendsView.vue'
import ServicesView from '@/views/admin/ServicesView.vue'
import BackendProfileView from '@/views/backend/ProfileView.vue'
import ServiceBackendsView from '@/views/service/BackendsView.vue'
import AuditLogsView from '@/views/audit/AuditLogsView.vue'
import { useAuthStore } from '@/stores/auth'
import { decideNavigation, homePathForRole } from './guard'

declare module 'vue-router' {
  interface RouteMeta {
    /** 无需登录即可访问（目前仅 `/login`）。 */
    public?: boolean
    /** 允许访问的角色；不设置表示所有已登录角色均可访问。 */
    roles?: Role[]
    /** 浏览器标题与页头标题。 */
    title?: string
    /** 占位页面标注的后续实现步骤。 */
    step?: string
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/login',
    name: 'login',
    component: LoginView,
    meta: { public: true, title: '登录' },
  },
  {
    path: '/',
    component: AppLayout,
    children: [
      {
        path: '',
        name: 'home',
        redirect: () => homePathForRole(useAuthStore().role),
      },
      {
        path: 'admin/backends',
        name: 'admin-backends',
        component: BackendsView,
        meta: {
          title: '后端账号管理',
          roles: [Role.Admin],
        },
      },
      {
        path: 'admin/services',
        name: 'admin-services',
        component: ServicesView,
        meta: {
          title: '服务账号管理',
          roles: [Role.Admin],
        },
      },
      {
        path: 'backend/profile',
        name: 'backend-profile',
        component: BackendProfileView,
        meta: {
          title: '我的凭证',
          roles: [Role.Backend],
        },
      },
      {
        path: 'service/backends',
        name: 'service-backends',
        component: ServiceBackendsView,
        meta: {
          title: '后端账号列表',
          roles: [Role.Service],
        },
      },
      {
        path: 'audit-logs',
        name: 'audit-logs',
        component: AuditLogsView,
        meta: {
          title: '审计日志',
          roles: [Role.Admin, Role.Backend, Role.Service],
        },
      },
    ],
  },
  {
    path: '/:pathMatch(.*)*',
    name: 'not-found',
    redirect: '/',
  },
]

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes,
  scrollBehavior: () => ({ top: 0 }),
})

router.beforeEach(async (to) => {
  const auth = useAuthStore()

  // 刷新页面后只有 token 没有用户信息（或存储损坏）时，尝试用 /auth/me 恢复。
  if (auth.token && !auth.user) {
    try {
      await auth.refreshMe()
    } catch {
      auth.clearSession()
    }
  }

  const decision = decideNavigation({
    isAuthenticated: auth.isAuthenticated,
    role: auth.role,
    target: {
      name: typeof to.name === 'string' ? to.name : undefined,
      fullPath: to.fullPath,
      isPublic: to.meta.public === true,
      roles: to.meta.roles,
    },
  })

  if (decision.type === 'login') {
    return {
      name: 'login',
      query:
        decision.redirect && decision.redirect !== '/'
          ? { redirect: decision.redirect }
          : undefined,
    }
  }

  if (decision.type === 'home') {
    // 已是目标首页时放行，避免重定向自循环。
    if (to.path === decision.path) return true
    return { path: decision.path, replace: true }
  }

  return true
})

router.afterEach((to) => {
  const title = typeof to.meta.title === 'string' ? to.meta.title : ''
  document.title = title
    ? `${title} · GWS 后台账号与密钥管理系统`
    : 'GWS 后台账号与密钥管理系统'
})

export default router
