import { createApp, h } from 'vue'
import { createPinia } from 'pinia'
import { RouterView } from 'vue-router'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import './style.css'
import { router } from './router'

createApp({ render: () => h(RouterView) }).use(createPinia()).use(ElementPlus).use(router).mount('#app')
