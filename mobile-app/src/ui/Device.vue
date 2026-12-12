<script setup lang="ts">
import { useId } from 'vue'
defineProps<{ server?: boolean; alternate?: boolean }>()
const uid = useId()
</script>
<template>
  <svg class="device-art" viewBox="0 0 88 64" aria-hidden="true" :class="{ indigo: alternate }">
    <defs>
      <linearGradient :id="uid + 'case'" x1="0" x2="0" y1="0" y2="1">
        <stop stop-color="#f9fcff" />
        <stop offset=".48" stop-color="#adb9c5" />
        <stop offset="1" stop-color="#667581" />
      </linearGradient>
      <linearGradient :id="uid + 'surface'" x1="0" x2=".8" y1="0" y2="1">
        <stop stop-color="#2535c7" />
        <stop offset=".55" stop-color="#64cdfc" />
        <stop offset="1" stop-color="#abffff" />
      </linearGradient>
      <linearGradient :id="uid + 'fold'" x1=".6" x2=".15" y1=".35" y2=".95">
        <stop stop-color="#cefbff" />
        <stop offset=".3" stop-color="#5a97ff" />
        <stop offset=".55" stop-color="#215ded" />
        <stop offset="1" stop-color="#1429ad" />
      </linearGradient>
    </defs>
    <g v-if="!server">
      <rect x="9" y="6" width="70" height="47" rx="4.2" fill="#121c2a" stroke="#939ea9" stroke-width="1.2" />
      <rect x="11.5" y="8.5" width="65" height="41.5" rx="1.8" :fill="'url(#' + uid + 'surface)'" />
      <path d="M11.5 48V23C32 51 41 32 75 8.5L76.5 10V50h-65Z" :fill="'url(#' + uid + 'fold)'" />
      <path d="M11.5 49.5C34 48 50 11 76.5 24v26H11.5Z" :fill="'url(#' + uid + 'fold)'" opacity=".86" />
      <path
        d="M2 53h84v1q-1 4-10 4H12Q3 58 2 54Z"
        :fill="'url(#' + uid + 'case)'"
        stroke="#858c98"
        stroke-width=".6"
      />
      <path d="M37 53h14q-.5 2-3 2h-8q-2.5 0-3-2Z" fill="#848d9e" />
    </g>
    <g v-else>
      <rect
        v-for="y in [7, 32]"
        :key="y"
        x="12"
        :y="y"
        width="64"
        height="23"
        rx="5"
        :fill="'url(#' + uid + 'case)'"
      />
      <rect v-for="y in [10, 35]" :key="y" x="15" :y="y" width="58" height="16" rx="3" fill="#343e54" />
      <path
        d="M20 18h24m-24 25h24"
        stroke="#8fa5be"
        stroke-width="4"
        stroke-linecap="round"
        stroke-dasharray="0 5"
      />
      <circle v-for="y in [18, 43]" :key="y" cx="65" :cy="y" r="2.2" fill="#95ecff" />
    </g>
  </svg>
</template>
