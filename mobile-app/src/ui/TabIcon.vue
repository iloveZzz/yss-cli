<script setup lang="ts">
defineProps<{ index: number; active?: boolean }>()
</script>
<template>
  <svg
    class="nav-glyph"
    viewBox="0 0 28 28"
    aria-hidden="true"
    stroke="currentColor"
    stroke-width="1.95"
    fill="none"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <g v-if="index === 0">
      <path d="M3.1 14.6 7.3 5.9q.6-1.2 2.3-1.2h8.8q1.7 0 2.3 1.2l4.2 8.7" />
      <path
        d="M3 14h6.7c.5 2.3 1.8 3.6 4.3 3.6s3.8-1.3 4.3-3.6H25v6.2a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3Z"
        :fill="active ? 'currentColor' : 'none'"
      />
      <path d="M10.8 9.4h6.4" />
    </g>
    <g v-else-if="index === 1">
      <path
        d="M3.7 11.3C3.7 6.8 6.4 4.5 11 4.5h6c4.7 0 7.3 2.3 7.3 6.8v4.3c0 4.6-2.6 6.8-7.3 6.8h-5.9l-5.6 2.3.6-4.2q-2.4-1.6-2.4-5Z"
        :fill="active ? 'currentColor' : 'none'"
      />
      <path
        d="M10.5 12v2.9m7-2.9v2.9"
        :stroke="active ? 'var(--inverse)' : 'currentColor'"
        stroke-width="2.8"
      />
    </g>
    <g v-else-if="index === 2">
      <circle cx="14" cy="14" r="10.7" :fill="active ? 'currentColor' : 'none'" />
      <path
        d="m19.8 8.2-3.6 8-8 3.6 3.6-8Z"
        stroke-width="1.2"
        :stroke="active ? 'var(--inverse)' : 'currentColor'"
        :fill="active ? 'var(--inverse)' : 'currentColor'"
      />
      <circle cx="14" cy="14" r="1.2" stroke="none" :fill="active ? 'currentColor' : 'var(--inverse)'" />
    </g>
    <g v-else>
      <path
        d="M14 20H5.8A2.8 2.8 0 0 1 3 17.2V7.8A2.8 2.8 0 0 1 5.8 5H22a2.8 2.8 0 0 1 2.8 2.8v3.8M11 20v3M8 23h6"
      />
      <path
        d="M21.3 13.2 26 15v3.9q0 3.2-4.7 5.8-4.8-2.6-4.8-5.8V15Z"
        stroke-width="1.85"
        :fill="active ? 'currentColor' : 'none'"
      />
      <path v-if="active" d="m19.4 18.8 1.4 1.4 2.5-3" stroke="var(--inverse)" stroke-width="1.55" />
    </g>
  </svg>
</template>
