<script setup lang="ts">
import { useId } from 'vue'
import type { BotAvatarChoice } from '@yss/protocol/bot-avatar'
import type { Face, Style } from '@yss/protocol/bot-interactions'
import BotPortrait from '@/components/bot-portrait/BotPortrait.vue'

defineProps<{ avatar: BotAvatarChoice; face: Face; variant: Style; moving: boolean; wink?: boolean }>()
const thread = 'felt-' + useId()

// Both materials use the same landmark space. The silhouette offsets below keep
// the eyes inside the narrow part of each shape, even at maximum gaze.
const brows: Partial<Record<Face, string>> = {
  focused: 'M23 31L39 35 M61 35L77 31',
  curious: 'M22 27Q30 20 40 26 M62 34L76 31',
  proud: 'M23 31L40 34 M60 34L77 31',
  confused: 'M23 36Q30 26 39 30 M61 22Q72 19 77 27',
  surprised: 'M23 28Q32 20 41 28 M59 28Q68 20 77 28',
  alert: 'M22 28L40 28 M60 28L78 28',
  sad: 'M23 37Q35 36 40 29 M60 29Q65 36 77 37',
  angry: 'M21 31L41 40 M59 40L79 31',
  afraid: 'M22 30L40 24 M60 24L78 30',
}
const eyes: Partial<Record<Face, string>> = {
  happy: 'M22 48Q32 29 42 48 M58 48Q68 29 78 48',
  laugh: 'M24 36L40 45L24 51 M76 36L60 45L76 51',
  proud: 'M23 43Q32 51 41 43 M59 43Q68 51 77 43',
  sleepy: 'M23 48Q32 56 41 48 M59 48Q68 56 77 48',
  excited: 'M32 31L35 41L44 44L35 47L32 57L29 47L20 44L29 41Z M68 31L71 41L80 44L71 47L68 57L65 47L56 44L65 41Z',
}
const mouths: Partial<Record<Face, string>> = {
  focused: 'M45 62H55', curious: 'M46 61Q50 64 56 59', smile: 'M39 59Q50 72 61 59',
  happy: 'M41 59Q50 70 59 59', proud: 'M42 63Q54 66 62 56', confused: 'M44 64L55 59',
  shy: 'M46 62Q50 67 54 62', sad: 'M40 67Q50 55 60 67', angry: 'M40 65L50 60L60 65',
  afraid: 'M37 65Q41 57 46 63T55 63T64 65', sleepy: 'M47 64H53',
}
</script>

<template>
  <span class="felt" :data-variant="variant" :data-shape="avatar.shape" :data-face="face" :class="{ moving }">
    <BotPortrait :avatar="avatar" :variant="variant" bare />
    <span class="face">
      <svg viewBox="0 0 100 100" fill="none" stroke-linejoin="round" stroke-linecap="round">
        <defs v-if="variant === 'plush'">
          <pattern :id="thread" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
            <rect width="3" height="3" fill="#fff2d7" />
            <path d="M1 0V3" stroke="#c98f51" stroke-width=".7" opacity=".22" />
          </pattern>
        </defs>
        <g class="aim"
          :stroke="variant === 'flat' ? 'white' : 'url(#' + thread + ')'" stroke-width="5">
          <path v-if="brows[face]" :d="brows[face]" stroke-width="4" />
          <g v-if="face === 'shy' || face === 'happy' || face === 'smile'" stroke="#ffaf99" opacity=".86" stroke-width="7">
            <path d="M18 58h8 M74 58h8" />
          </g>
          <path v-if="eyes[face]" :d="eyes[face]" :fill="face === 'excited' ? '#fff3bd' : 'none'" stroke-width="6" />
          <g v-else class="eyes">
            <g v-for="x in [32,68]" :key="x" :transform="'translate('+x+' 46)'">
              <path v-if="wink && x === 68" d="M7 -6L-6 0L7 5" />
              <g v-else stroke="none" :transform="face === 'curious' ? (x === 32 ? 'scale(1.22)' : 'scale(.8)') :
                face === 'surprised' || face === 'alert' || face === 'afraid' ? 'scale(1.25)' :
                face === 'shy' ? 'translate(0 4) scale(.76)' : face === 'angry' || face === 'focused' ? 'scale(1 .66)' : undefined">
                <rect x="-7" y="-10" width="14" height="20" rx="7" :fill="variant === 'flat' ? 'white' : 'url(#' + thread + ')'" />
                <template v-if="variant === 'plush'">
                  <ellipse rx="4.4" ry="6.3" fill="#a97551" />
                  <circle cx="-1.5" cy="-2.5" r="1.7" fill="white" />
                </template>
              </g>
            </g>
          </g>
          <path v-if="mouths[face]" :d="mouths[face]" stroke-width="4.2" />
          <path v-if="face === 'laugh' || face === 'excited'" d="M38 58Q50 61 62 58C60 76 40 76 38 58Z" fill="#d67a6b" stroke-width="3" />
          <ellipse v-if="face === 'surprised' || face === 'alert'" cx="50" cy="65" :rx="face === 'alert' ? 3 : 6" :ry="face === 'alert' ? 3 : 7" stroke-width="3.5" />
        </g>
      </svg>
    </span>
  </span>
</template>

<style scoped>
.felt, .face, svg { display: block; position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
[data-shape="updo"] .face { transform: translateY(11%) scale(.91); }
[data-shape="glasses"] .face { transform: scale(.88); }
[data-shape="stand-collar"] .face { transform: translateY(12%) scale(.81); }
[data-shape="side-part"] .face { transform: scale(.87); }
[data-variant="plush"] .aim { filter: drop-shadow(.3px 1.7px 1.2px #66412397); }
.aim { transform: translate(var(--look-x, 0%),var(--look-y, 0%)); }
.moving .aim { transition: transform 115ms ease-out; }
.moving .eyes { animation: blink 5.3s var(--blink-delay,0s) linear infinite; transform-origin: 50% 46%; }
@keyframes blink { 0%, 46%, 50%, 100% { transform: scaleY(1); } 48% { transform: scaleY(.12); } }
</style>
