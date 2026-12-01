<script setup lang="ts">
defineProps<{ label: string; description?: string }>()
const model = defineModel<boolean>({ required: true })
</script>

<template>
  <div class="switch-row">
    <button type="button" class="switch" :class="{ on: model }" role="switch" :aria-checked="model" :aria-label="label" @click="model = !model" />
    <div>
      <div class="label">{{ label }}</div>
      <p v-if="description" class="desc">{{ description }}</p>
    </div>
  </div>
</template>
