<script setup lang="ts">
// Number input bound to a string so an empty field can mean "use the default".
defineProps<{
  label: string
  hint?: string
  placeholder?: string | number
  prefix?: string
  suffix?: string
  step?: string
  min?: number
  max?: number
}>()
const model = defineModel<string | number>({ required: true })
</script>

<template>
  <div class="field">
    <label>{{ label }}</label>
    <div class="input-affix">
      <span v-if="prefix" class="prefix">{{ prefix }}</span>
      <input
        v-model="model"
        class="input"
        :class="{ 'has-prefix': prefix, 'has-suffix': suffix }"
        type="number"
        inputmode="decimal"
        :step="step ?? 'any'"
        :min="min"
        :max="max"
        :placeholder="placeholder === undefined ? undefined : String(placeholder)"
      />
      <span v-if="suffix" class="suffix">{{ suffix }}</span>
    </div>
    <span v-if="hint" class="hint">{{ hint }}</span>
  </div>
</template>
