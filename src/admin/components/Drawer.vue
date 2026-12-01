<script setup lang="ts">
// Right-hand edit drawer (Medusa's "Edit" focus pattern). Esc and the overlay close it.
import { onBeforeUnmount, onMounted } from 'vue'
import Icon from './Icon.vue'

const props = defineProps<{ title: string; saving?: boolean; saveLabel?: string; disabled?: boolean }>()
const emit = defineEmits<{ close: []; save: [] }>()

function onKey(e: KeyboardEvent) {
  if (e.key === 'Escape' && !props.saving) emit('close')
}
onMounted(() => window.addEventListener('keydown', onKey))
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <div class="overlay" @click="!saving && emit('close')" />
    <form class="drawer" role="dialog" aria-modal="true" :aria-label="title" @submit.prevent="emit('save')">
      <header>
        <h2>{{ title }}</h2>
        <button type="button" class="btn transparent icon" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
      </header>
      <div class="body"><slot /></div>
      <footer>
        <div class="left"><slot name="footer-left" /></div>
        <button type="button" class="btn" :disabled="saving" @click="emit('close')">Cancel</button>
        <button type="submit" class="btn primary" :disabled="saving || disabled">
          <span v-if="saving" class="spinner" style="width: 12px; height: 12px" />{{ saveLabel ?? 'Save' }}
        </button>
      </footer>
    </form>
  </Teleport>
</template>
