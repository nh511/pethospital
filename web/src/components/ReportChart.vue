<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { init, use, type EChartsCoreOption, type EChartsType } from 'echarts/core'
import { BarChart, LineChart } from 'echarts/charts'
import { AriaComponent, GridComponent, LegendComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'

use([BarChart, LineChart, AriaComponent, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer])
const props = withDefaults(defineProps<{ title: string; definition: string; categories: string[]; series: Array<{ name: string; values: Array<number | null> }>; kind?: 'bar' | 'line'; unit?: string }>(), { kind: 'bar', unit: '数量' })
const element = ref<HTMLDivElement>()
const available = computed(() => props.categories.length > 0 && props.series.some(series => series.values.some(value => value !== null)))
let chart: EChartsType | undefined
let observer: ResizeObserver | undefined
function draw() {
  if (!element.value) return
  if (!available.value) { chart?.clear(); return }
  chart ??= init(element.value)
  const option: EChartsCoreOption = {
    color: ['#2d7257', '#b38642', '#527c9e'],
    aria: { enabled: true },
    animation: false,
    tooltip: { trigger: 'axis', renderMode: 'richText' },
    legend: { top: 0 },
    grid: { left: 65, right: 20, top: 45, bottom: 70 },
    xAxis: { type: 'category', data: props.categories, axisLabel: { hideOverlap: true } },
    yAxis: { type: 'value', name: props.unit },
    series: props.series.map(series => ({ name: series.name, type: props.kind, data: series.values, connectNulls: false })),
  }
  chart.setOption(option, { notMerge: true })
}
onMounted(() => {
  draw()
  observer = new ResizeObserver(() => chart?.resize())
  if (element.value) observer.observe(element.value)
})
watch(() => [props.categories, props.series, props.kind, props.unit], draw, { deep: true, flush: 'post' })
onUnmounted(() => { observer?.disconnect(); chart?.dispose() })
</script>

<template>
  <section class="report-chart">
    <h3>{{ title }}</h3>
    <p>{{ definition }}</p>
    <p v-if="!available">暂无数据。</p>
    <div v-show="available" ref="element" class="canvas" role="img" :aria-label="title" />
    <details v-if="available"><summary>查看{{ title }}数据</summary>
      <table><thead><tr><th>分类</th><th v-for="series in series" :key="series.name">{{ series.name }}</th></tr></thead>
        <tbody><tr v-for="(category, index) in categories" :key="index"><td>{{ category }}</td><td v-for="item in series" :key="item.name">{{ item.values[index] ?? '未知' }}</td></tr></tbody>
      </table>
    </details>
  </section>
</template>

<style scoped>
.report-chart { margin: 1.5rem 0; } .canvas { width: 100%; height: 340px; } p { color: #53665b; }
table { border-collapse: collapse; width: 100%; } th, td { text-align: left; border-bottom: 1px solid #d2ded6; padding: .5rem; }
</style>
