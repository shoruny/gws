<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()

const title = computed(() => route.meta.title ?? '页面')
const step = computed(() => route.meta.step ?? '')
</script>

<template>
  <div class="page-container">
    <div class="page-header">
      <h2 class="page-header__title">{{ title }}</h2>
      <el-tag v-if="step" type="info" effect="plain">{{ step }}</el-tag>
    </div>

    <el-card shadow="never">
      <el-empty :description="`${title}页面将在后续步骤实现`" />
    </el-card>
  </div>
</template>
