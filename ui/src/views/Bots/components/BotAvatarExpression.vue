<script setup lang="ts">
import { computed, useId } from 'vue'
import type { BotAvatarChoice } from '@/services/workbench-bots'
import type { AvatarExpression } from '../schemas/avatar-activity'
import { renderPortrait } from '../schemas/portrait'

const props = defineProps<{ avatar: BotAvatarChoice; expression: AvatarExpression; moving: boolean }>()
const portrait = computed(() => renderPortrait(props.avatar))
// Favorites, directory entries and the collaboration graph may display the same Bot.
const id = useId()
const thread = 'felt-thread-' + id
const blush = 'felt-blush-' + id
function eyeScale(x: number) {
  if (props.expression === 'waiting') return 'scale(1.38)'
  if (props.expression === 'thinking' && x === 68) return 'scale(.95 .65)'
  if (props.expression === 'running') return 'scale(.93 .84)'
}
</script>

<template>
  <span class="felt" :data-shape="avatar.shape" :data-mood="expression" :data-fur="avatar.color" :class="{ moving }"
    :style="{ '--fur': 'url(' + portrait.src + ')', '--tint': portrait.filter }">
    <span class="pose">
      <span class="breathe">
        <span class="plush"><span class="patch" /></span>
        <span class="face">
          <span class="aim">
            <svg class="features" viewBox="0 0 100 100" fill="none" stroke-linejoin="round" stroke-linecap="round">
              <defs>
                <pattern :id="thread" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(32)">
                  <rect width="3" height="3" fill="currentColor" />
                  <path d="M1 0V3" stroke="#d49a55" stroke-width=".75" opacity=".18" />
                </pattern>
                <radialGradient :id="blush">
                  <stop stop-color="#ffb4a9" stop-opacity=".86" />
                  <stop offset=".45" stop-color="#ffa79e" stop-opacity=".56" />
                  <stop offset="1" stop-color="#ffa59b" stop-opacity="0" />
                </radialGradient>
              </defs>
              <ellipse v-for="x in [23,77]" :key="x" :cx="x" :cy="expression === 'waiting' ? 61 : 59" :rx="expression === 'completed' ? 11 : 9" ry="5.8" :fill="'url(#' + blush + ')'" />
              <g class="stitches" :stroke="'url(#' + thread + ')'">
                <g v-if="expression === 'idle'">
                  <path d="M26 46 Q32 52 38 46 M62 46 Q68 52 74 46" />
                  <path d="M44 56 Q50 62 56 56" />
                </g>
                <g v-else-if="expression === 'completed'">
                  <path d="M24 48 Q32 32 40 48 M60 48 Q68 32 76 48" stroke-width="5" />
                  <path d="M37 54 Q50 57 63 54 C62 74 38 74 37 54Z" fill="#c37e60" stroke-width="2.8" />
                  <path d="M41 61 Q50 57 59 61 Q50 72 41 61" fill="#ffb6a1" stroke="none" />
                </g>
                <g v-else-if="expression === 'blocked'">
                  <path d="M25 36 Q31 41 39 44 Q31 46 25 50 M75 36 Q69 41 61 44 Q69 46 75 50" stroke-width="5" />
                  <path d="M39 61 Q42 53 47 58 Q50 62 54 58 Q59 53 62 61" />
                </g>
                <g v-else>
                  <path v-if="expression === 'thinking'" class="brow" d="M25 31 Q29 26 35 28 M63 34 Q68 35 73 31" />
                  <path v-if="expression === 'running'" class="brow" d="M28 32 Q33 31 38 34 M62 34 Q67 31 72 32" />
                  <g class="eyes">
                    <g v-for="x in [32,68]" :key="x" :transform="'translate('+x+' 45)'">
                      <path v-if="expression === 'wink' && x === 68" d="M6 -6 Q0 -1 -7 0 Q0 1 6 5" stroke-width="5" />
                      <g v-else :transform="eyeScale(x)" stroke="none">
                        <ellipse rx="7.6" ry="9.1" :fill="'url(#' + thread + ')'" />
                        <ellipse cy=".3" rx="5" ry="6.35" fill="#b5774e" />
                        <path d="M-2.25 -2 L-1.1 -3" stroke="#fff4d6" stroke-width="2.25" opacity=".82" />
                      </g>
                    </g>
                  </g>
                  <path v-if="expression !== 'wink'" class="lids" d="M25 45 Q32 51 39 45 M61 45 Q68 51 75 45" />
                  <path v-if="expression === 'thinking'" d="M45 58 Q51 61 57 56" />
                  <path v-if="expression === 'running'" d="M43 56 Q49 64 58 54" />
                  <ellipse v-if="expression === 'waiting'" cx="50" cy="63" rx="4.4" ry="5.3" fill="#c37e60" stroke-width="2.7" />
                  <path v-if="expression === 'wink'" d="M41 55 Q49 69 60 54" />
                </g>
              </g>
            </svg>
          </span>
        </span>
      </span>
    </span>
    <svg class="accents" viewBox="0 0 100 100" fill="none">
      <g v-if="expression === 'thinking'" class="dots" fill="#fff0cc" stroke="#bd9062" stroke-width=".9">
        <circle cx="79" cy="23" r="3" />
        <circle cx="88" cy="14" r="4.6" />
        <circle cx="99" cy="2" r="6.4" />
      </g>
      <g v-if="expression === 'waiting'" class="query" stroke-linecap="round">
        <path v-for="(c, i) in ['#fff0cc','#be7344']" :key="c" d="M82 7 C82 -5 101 -5 101 6 C101 13 92 13 92 19 M92 28 v.3" :stroke-width="i ? 6 : 10" :stroke="c" transform="rotate(14 92 10)" />
      </g>
      <g v-if="expression === 'completed' || expression === 'wink'" fill="#f6bf66" stroke="#fff0cc" stroke-width="1.6" stroke-linejoin="round">
        <path class="shine" d="M92 -5 Q94 8 105 10 Q94 12 92 26 Q90 12 79 10 Q90 8 92 -5Z" />
        <path class="shine" d="M5 8 Q6 18 15 20 Q6 22 5 32 Q4 22 -5 20 Q4 18 5 8Z" />
      </g>
      <g v-if="expression === 'blocked'" class="drop">
        <path d="M89 5 Q75 20 78 26 C84 40 102 33 99 23 Q97 16 89 5" stroke="#fff0cc" stroke-width="1.8" fill="#96ced7" />
      </g>
    </svg>
  </span>
</template>

<style scoped>
.felt {
  --pace: 3.2s;
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.pose, .breathe, .plush, .patch, .patch::after, .face, .aim,
.felt .features, .felt .accents {
  display: block;
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
}
.pose {
  transform-origin: 50% 64%;
  filter: drop-shadow(0 1px 1px #3923131c) drop-shadow(0 2px 2px #6a461c10);
}
.breathe { transform-origin: 50% 89%; }
.plush { filter: var(--tint); }
.plush, .patch::after { background: var(--fur) center / contain no-repeat; }
/* Cover the baked-in eyes with nearby fibres from the same WebP. Tint only
   the fur so the embroidery stays consistent across all eight palettes. */
.patch { mask-image: radial-gradient(ellipse var(--eye-area), #000 76%, transparent); }
.patch::after { content: ''; transform: var(--sample); }
[data-shape="crop"] { --eye-area: 26% 13% at 33.2% 49%; --sample: translateY(-23%); }
[data-shape="side-part"] { --eye-area: 26% 13% at 52% 44%; --sample: translateY(-23%) scaleX(1.2); }
[data-shape="updo"] { --eye-area: 25% 16% at 53% 58.5%; --sample: translateY(31%) scaleX(1.4); }
[data-shape="shoulder-length"] { --eye-area: 23% 16% at 62% 48%; --sample: translateY(-24%) scaleX(1.2); }
[data-shape="glasses"] { --eye-area: 27% 20% at 39% 49.5%; --sample: translateX(-136%) scale(2.3,1.4); }
[data-shape="glasses"] .patch::after { transform-origin: 0 50%; }
[data-shape="stand-collar"] { --eye-area: 26% 15% at 51% 65%; --sample: translateY(26%) scaleX(1.7); }
[data-shape="updo"] .face { transform: translateY(11%) scale(.92); }
[data-shape="glasses"] .face { transform: scale(.89); }
[data-shape="stand-collar"] .face { transform: translateY(13%) scale(.82); }
[data-shape="side-part"] .face { transform: scale(.88); }
.features { color: #fff0cc; }
.stitches { stroke-width: 4.3; filter: drop-shadow(.3px 1.4px .9px #69401f80); }
[data-fur="gold"] .stitches, [data-fur="rust"] .stitches {
  filter: drop-shadow(0 1.5px 1.4px #83401ece);
}
.brow { stroke-width: 2.65; }
.lids { opacity: 0; --open: 0; --shut: 1; --fold: 1; }
.accents { filter: drop-shadow(0 .65px .8px #67462133); }
.moving .pose { transition: transform .32s cubic-bezier(.22,1.45,.35,1); }
[data-mood="thinking"] .pose { transform: rotate(-5deg); }
[data-mood="waiting"] .pose { transform: rotate(10deg) translateY(-2%); }
[data-mood="blocked"] .pose { transform: translateY(3%) scale(1,.94); }
[data-mood="wink"] .pose { transform: rotate(-6deg); }
[data-mood="thinking"] .aim { transform: translate(2%,-3%); }
.moving[data-mood="idle"] .breathe { animation: sleep var(--pace) ease-in-out infinite; }
.moving[data-mood="thinking"] .aim { animation: consider var(--pace) ease-in-out infinite; }
.moving[data-mood="thinking"] .brow { animation: lift var(--pace) ease-in-out infinite; }
.moving[data-mood="running"] .aim { animation: reading calc(var(--pace) * .73) ease-in-out infinite; }
.moving[data-mood="running"] .breathe { animation: focus calc(var(--pace) * .73) ease-in-out infinite; }
.moving[data-mood="waiting"] .breathe { animation: head var(--pace) ease-in-out infinite; }
/* At the bottom of a blink the cream stitch replaces the pupil. */
.moving:is([data-mood="waiting"], [data-mood="thinking"], [data-mood="running"]) :is(.eyes, .lids) {
  animation: blink var(--pace) var(--blink-delay, 0s) linear infinite;
  transform-origin: 50% 45%;
}
.moving[data-mood="waiting"] :is(.eyes, .lids) { animation-name: double-blink; }
.moving .query { animation: ask var(--pace) ease-in-out infinite; transform-origin: 92% 30%; }
.moving .shine { animation: gold 1.05s cubic-bezier(.28,.65,.3,1) both; transform-box: fill-box; transform-origin: center; }
.moving .shine:nth-child(2) { animation-delay: 110ms; }
.moving .dots circle { transform-box: fill-box; transform-origin: center; animation: dot calc(var(--pace) * .85) ease-in-out infinite; }
.moving .dots circle:nth-child(2) { animation-delay: .28s; }
.moving .dots circle:nth-child(3) { animation-delay: .56s; }
.moving .drop { animation: sweat 1.1s cubic-bezier(.3,.1,.25,1) both; }
.moving[data-mood="completed"] .aim,.moving[data-mood="wink"] .aim { animation: laugh .72s ease-out; }
@keyframes sleep { 50% { transform: scale(1.026,.946); } }
@keyframes consider {
 0%,13%,100% { transform: translate(3%,-4%) rotate(-1deg); }
 21%,44% { transform: translate(-6%,-1%) rotate(-5deg); }
 52%,72% { transform: translate(1%,4%) rotate(2deg); }
 80%,94% { transform: translate(6%,-5%) rotate(2deg); }
}
@keyframes lift { 26%,50% { transform: translateY(1%); } 72%,88% { transform: translateY(-4%); } }
@keyframes blink {
  0%,42%,48%,100% { transform: scaleY(1); }
  0%,43%,47%,100% { opacity: var(--open, 1); }
  44%,46% { opacity: var(--shut, 0); transform: scaleY(var(--fold, .18)); }
}
@keyframes reading {
 0%,10% { transform: translate(-7%,1%); }
 23%,33% { transform: translate(1%,2%); }
 47%,55% { transform: translate(7%,1%); }
 62%,68% { transform: translate(-6%,5%); }
 83%,91% { transform: translate(5%,5%); }
 100% { transform: translate(-7%,1%); }
}
@keyframes focus { 0%,45%,100% { transform: none; } 56% { transform: scale(1.029,.94) rotate(1.8deg); } 70% { transform: rotate(-1.9deg); } }
@keyframes head { 0%,55%,100% { transform: none; } 29%,40% { transform: rotate(-4deg) translateY(-2%); } }
@keyframes ask { 0%,18%,43%,100% { transform: none; } 25% { transform: translateY(-5%) rotate(-14deg) scale(1.09); } 33% { transform: rotate(6deg); } }
@keyframes double-blink {
  0%,56%,62%,69%,75%,100% { transform: scaleY(1); }
  0%,57%,61%,70%,74%,100% { opacity: var(--open, 1); }
  58%,60%,71%,73% { opacity: var(--shut, 0); transform: scaleY(var(--fold, .18)); }
}
@keyframes gold { 0% { opacity: 0; transform: translateY(8%) scale(.1); } 38% { opacity: 1; transform: scale(1.24) rotate(28deg); } 68% { opacity: 1; transform: scale(.95) rotate(-12deg); } 100% { opacity: 0; transform: translateY(-11%) scale(.15); } }
@keyframes laugh { 20%,65% { transform: translateY(4%); } 40%,85% { transform: translateY(-4%); } }
@keyframes dot { 0%,49%,100% { opacity: .36; transform: scale(.7); } 22% { opacity: 1; transform: translateY(-3%) scale(1.18); } }
@keyframes sweat { 0% { opacity: 0; transform: translateY(-10%); } 28%,64% { opacity: 1; transform: none; } 100% { opacity: .97; transform: translateY(8%); } }
@media (prefers-reduced-motion: reduce) {
  .felt * { animation: none !important; transition: none !important; }
}
</style>
