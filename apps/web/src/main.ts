import {
  Connection,
  CopyDocument,
  Delete,
  Document,
  Edit,
  Key,
  Lock,
  Plus,
  Refresh,
  Search,
  Setting,
  SwitchButton,
  User,
} from '@element-plus/icons-vue'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import { createPinia } from 'pinia'
import { createApp } from 'vue'
import App from './App.vue'
import { setUnauthorizedHandler } from './api/http'
import router from './router'
import { useAuthStore } from './stores/auth'

import 'element-plus/dist/index.css'
import './styles/variables.scss'
import './styles/layout.scss'

const app = createApp(App)

// 通用图标按需注册；后续页面可直接使用，避免全量引入图标包。
const icons = {
  Connection,
  CopyDocument,
  Delete,
  Document,
  Edit,
  Key,
  Lock,
  Plus,
  Refresh,
  Search,
  Setting,
  SwitchButton,
  User,
}

for (const [name, component] of Object.entries(icons)) {
  app.component(name, component)
}

app.use(ElementPlus, { locale: zhCn })
app.use(createPinia())

// 登录态失效（40101）时由 http 层通知这里：清空 Pinia 并跳到登录页。
setUnauthorizedHandler(() => {
  useAuthStore().clearSession()

  const current = router.currentRoute.value
  if (current.name !== 'login') {
    void router
      .replace({
        name: 'login',
        query:
          current.fullPath && current.fullPath !== '/'
            ? { redirect: current.fullPath }
            : undefined,
      })
      .catch(() => undefined)
  }
})

app.use(router)
app.mount('#app')
