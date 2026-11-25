<script setup lang="ts">
import { session } from '../session'
import { workspacePath } from '../staff-access'
</script>

<template>
  <main class="forbidden">
    <h1>无权访问</h1>
    <p>当前账号没有访问此页面的权限。</p>
    <RouterLink :to="workspacePath(session)">{{ session.state.profile ? '返回工作台' : '前往登录' }}</RouterLink>
  </main>
</template>

<style scoped>
.forbidden { margin: 4rem auto; max-width: 40rem; padding: 1.5rem; }
a { color: #215e49; }
</style>
