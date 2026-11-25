<script setup lang="ts">
import { medicalTextFields } from '../api/medical-records'
import type { MedicalRecordView } from '../generated/api-types'

defineProps<{ record: MedicalRecordView }>()
</script>

<template>
  <dl class="snapshot">
    <template v-for="field in medicalTextFields" :key="field.key">
      <dt>{{ field.label }}</dt><dd>{{ record[field.key] || '未填写' }}</dd>
    </template>
    <dt>药物</dt>
    <dd>
      <ul v-if="record.medications.length">
        <li v-for="(medicine, index) in record.medications" :key="index">
          {{ medicine.name }} · {{ medicine.dosage }} · {{ medicine.frequency }} · {{ medicine.duration }}
        </li>
      </ul>
      <span v-else>无</span>
    </dd>
    <dt>过敏史</dt><dd>{{ record.allergies.join('、') || '未填写' }}</dd>
    <dt>慢性病史</dt><dd>{{ record.chronicConditions.join('、') || '未填写' }}</dd>
    <dt>随访建议</dt><dd>{{ record.followupAdvice || '未填写' }}</dd>
    <template v-if="record.followupAt">
      <dt>随访时间</dt><dd>{{ new Date(record.followupAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}</dd>
    </template>
  </dl>
</template>

<style scoped>
.snapshot { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: .5rem .8rem; margin: 0; }
dt { font-weight: 600; }
dd { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
ul { margin: 0; padding-inline-start: 1.05rem; }
</style>
