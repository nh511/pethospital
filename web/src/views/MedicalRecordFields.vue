<script setup lang="ts">
import { medicalTextFields } from '../api/medical-records'
import type { MedicalMedication, MedicalRecordInput } from '../generated/api-types'

const record = defineModel<MedicalRecordInput>({ required: true })
const medicationFields = [
  { key: 'name', label: '药名' }, { key: 'dosage', label: '剂量' },
  { key: 'frequency', label: '频次' }, { key: 'duration', label: '疗程' },
] as const satisfies readonly { key: keyof MedicalMedication; label: string }[]

function addMedication() {
  const current = record.value.medications ?? []
  if (current.length < 50) {
    record.value.medications = [...current, { name: '', dosage: '', frequency: '', duration: '' }]
  }
}
</script>

<template>
  <div class="clinical-fields">
    <label v-for="field in medicalTextFields" :key="field.key">
      {{ field.label }}<textarea v-model="record[field.key]" required maxlength="10000" rows="3" />
    </label>
    <fieldset class="medications">
      <legend>药物</legend>
      <div v-for="(medication, index) in record.medications" :key="index" class="medication">
        <label v-for="field in medicationFields" :key="field.key">
          {{ field.label }}<input v-model="medication[field.key]" required maxlength="128">
        </label>
        <button type="button" :aria-label="`移除第 ${index + 1} 项药物`" @click="record.medications?.splice(index, 1)">移除</button>
      </div>
      <button type="button" :disabled="(record.medications?.length ?? 0) >= 50" @click="addMedication">添加药物</button>
    </fieldset>
    <label>随访建议<textarea v-model="record.followupAdvice" maxlength="10000" rows="2" /></label>
  </div>
</template>

<style scoped>
.clinical-fields, label, .medications { display: grid; gap: .5rem; }
.medication { display: flex; flex-wrap: wrap; gap: .5rem; align-items: end; margin-bottom: .55rem; }
.medication input { width: min(9rem, 100%); }
input, textarea, button { font: inherit; padding: .4rem .65rem; border: 1px solid #a5b5ac; border-radius: .4rem; background: white; color: #173d30; }
fieldset { margin: 0; min-width: 0; border: 1px solid #dce6df; border-radius: .4rem; }
button { justify-self: start; cursor: pointer; }
</style>
