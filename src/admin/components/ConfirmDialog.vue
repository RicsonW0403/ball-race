<script setup lang="ts">
defineProps<{ title: string; message: string; confirmLabel?: string; danger?: boolean; busy?: boolean }>()
const emit = defineEmits<{ cancel: []; confirm: [] }>()
</script>

<template>
  <Teleport to="body">
    <div class="overlay" @click="!busy && emit('cancel')" />
    <div class="dialog" role="alertdialog" aria-modal="true" :aria-label="title">
      <div class="body">
        <h2>{{ title }}</h2>
        <p class="desc">{{ message }}</p>
      </div>
      <footer>
        <button class="btn" :disabled="busy" @click="emit('cancel')">Cancel</button>
        <button class="btn" :class="danger ? 'danger' : 'primary'" :disabled="busy" @click="emit('confirm')">
          {{ confirmLabel ?? 'Continue' }}
        </button>
      </footer>
    </div>
  </Teleport>
</template>
