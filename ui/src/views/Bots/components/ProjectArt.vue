<script setup lang="ts">
defineProps<{ roleIndex: number }>()
</script>

<template>
  <!-- Static art only. Project names, roles and links are rendered from the active proposal. -->
  <svg class="repo-art" width="108" height="80" viewBox="0 0 108 80" fill="none" aria-hidden="true">
    <g v-if="roleIndex === 0">
      <defs>
        <linearGradient id="home-back" x1="30%" y1="0%" x2="65%" y2="100%">
          <stop stop-color="#92b9ff" />
          <stop offset="1" stop-color="#375bcc" />
        </linearGradient>
        <linearGradient id="home-front" x1="5%" y1="15%" x2="45%" y2="100%">
          <stop stop-color="#79b8ff" />
          <stop offset="1" stop-color="#3964e8" />
        </linearGradient>
      </defs>
      <ellipse cx="54" cy="71" rx="43" ry="5" fill="#3054b0" opacity=".12" />
      <path
        d="M13 23a6 6 0 0 1 6-6h20l8 7h40a6 6 0 0 1 6 6v34a6 6 0 0 1-6 6H19a6 6 0 0 1-6-6Z"
        fill="url(#home-back)"
        stroke="#4776df"
      />
      <rect
        x="23"
        y="13"
        width="54"
        height="46"
        rx="3"
        transform="rotate(-8 23 13)"
        fill="#d3e5ff"
        stroke="#7b9ddc"
      />
      <g transform="rotate(6 60 33)">
        <rect x="32" y="9" width="52" height="49" rx="4" fill="#fff" stroke="#99b2eb" />
        <rect x="39" y="16" width="11" height="10" rx="2" fill="#b2ceff" />
        <path d="M55 18h20M55 23h13M39 31h34" stroke="#8cafe7" stroke-width="2.6" stroke-linecap="round" />
      </g>
      <path
        d="M13 36a4 4 0 0 1 4-4h27l6 6h42a4 4 0 0 1 4 5l-4 21a7 7 0 0 1-7 6H20a6 6 0 0 1-6-6Z"
        fill="url(#home-front)"
        stroke="#3768db"
      />
      <path d="M15 35h27l7 6h45" stroke="#c1e0ff" stroke-width="1.8" stroke-linecap="round" />
      <path
        d="m44 53 9-7 9 7M46 52v9h5v-6h4v6h5v-9"
        stroke="white"
        stroke-width="2.6"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
    </g>
    <g v-else-if="roleIndex === 1" stroke-linejoin="round">
      <defs>
        <linearGradient id="server-front" x1="0%" y1="0%" x2="90%" y2="100%">
          <stop stop-color="#9d8af3" />
          <stop offset="1" stop-color="#6f52da" />
        </linearGradient>
      </defs>
      <ellipse cx="54" cy="70" rx="43" ry="6" fill="#6542bf" opacity=".13" />
      <g v-for="offset in [23, 0]" :key="offset" :transform="'translate(0 ' + offset + ')'">
        <path d="M15 23 37 9l54 7-21 15Z" fill="#dcd6ff" stroke="#9480e8" stroke-width="1.6" />
        <path d="M70 31 91 16v16L70 47Z" fill="#553ab8" stroke="#5236ae" stroke-width="1.6" />
        <path d="M15 23 70 31v16l-55-8Z" fill="url(#server-front)" stroke="#634ac6" stroke-width="1.6" />
        <path d="M16 24 69 32l21-15" stroke="#edeaff" stroke-width="1.5" />
        <path d="M23 32 40 34.5" stroke="#f6f4ff" stroke-width="3.5" stroke-linecap="round" />
        <circle cx="56" cy="37" r="2" fill="#bfffe3" />
        <circle cx="62" cy="38" r="2" fill="white" />
        <path d="m77 31 8-6m-8 11 8-6" stroke="#bdb5ff" stroke-width="1.5" stroke-linecap="round" />
      </g>
    </g>
    <g v-else>
      <defs>
        <linearGradient id="ui-screen" x1="15%" y1="0%" x2="85%" y2="100%">
          <stop stop-color="#62d9c4" />
          <stop offset="1" stop-color="#1b9c95" />
        </linearGradient>
      </defs>
      <ellipse cx="54" cy="71" rx="44" ry="5" fill="#0e877c" opacity=".14" />
      <path d="M45 55h18l2 12H43Z" fill="#81d0c8" stroke="#328e88" stroke-width="1.4" />
      <rect x="33" y="66" width="42" height="5" rx="2.5" fill="#d8fff8" stroke="#328e88" stroke-width="1.6" />
      <rect
        x="13"
        y="8"
        width="82"
        height="52"
        rx="6"
        fill="url(#ui-screen)"
        stroke="#167e78"
        stroke-width="1.8"
      />
      <rect x="18" y="13" width="72" height="41" rx="3" fill="#ebfffa" />
      <path d="M18 22h72" stroke="#a1ddda" stroke-width="1.5" />
      <circle v-for="x in [24, 29, 34]" :key="x" :cx="x" cy="18" r="1.6" fill="#50b9b2" />
      <path
        d="m44 31-8 7 8 7m20-14 8 7-8 7M57 29l-6 18"
        stroke="#188a82"
        stroke-width="3.6"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </g>
  </svg>
</template>
