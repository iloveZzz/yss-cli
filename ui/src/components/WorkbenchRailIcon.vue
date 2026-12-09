<script setup lang="ts">
import {
  Bot, CircleDot, CircleUserRound, FileCheck, Folders, GitMerge, LibraryBig,
  MonitorCog, PanelLeftClose, PanelLeftOpen, PanelsTopLeft, Settings, Terminal,
} from '@lucide/vue'

// Each entry addresses one centered cutout in the four-column felt sheet.
const artwork = {
  workbench: { col: 0, row: 0, tint: '#8acbff', fallback: PanelsTopLeft },
  projects: { col: 1, row: 0, tint: '#86dfcf', fallback: Folders },
  specs: { col: 2, row: 0, tint: '#b5c9f1', fallback: FileCheck },
  wiki: { col: 3, row: 0, tint: '#ffd389', fallback: LibraryBig },
  changes: { col: 0, row: 1, tint: '#bcc0ff', fallback: GitMerge },
  issues: { col: 1, row: 1, tint: '#ffa9af', fallback: CircleDot },
  bot: { col: 2, row: 1, tint: '#d5acf9', fallback: Bot },
  settings: { col: 3, row: 1, tint: '#b2c4d7', fallback: Settings },
  profile: { col: 0, row: 2, tint: '#e5c8e6', fallback: CircleUserRound },
  open: { col: 1, row: 2, tint: '#a7ceef', fallback: PanelLeftOpen },
  terminal: { col: 2, row: 2, tint: '#aaaeda', fallback: Terminal },
  desktop: { col: 3, row: 2, tint: '#a3d9f8', fallback: MonitorCog },
  close: { col: 0, row: 3, tint: '#a7ceef', fallback: PanelLeftClose },
} as const

defineProps<{ name: keyof typeof artwork }>()
</script>

<template>
  <span
    class="rail-icon"
    :data-icon="name"
    :style="{ '--column': artwork[name].col, '--row': artwork[name].row, '--tint': artwork[name].tint }"
    aria-hidden="true"
  >
    <span class="rail-glyph" />
    <component :is="artwork[name].fallback" class="rail-symbol" />
  </span>
</template>

<style scoped>
.rail-icon {
  display: inline-grid;
  flex: none;
  place-items: center;
  inline-size: 1em;
  block-size: 1em;
  font-size: var(--workbench-rail-icon-size, 26px);
  border-radius: .285em;
  background-color: var(--tint);
  background-image: linear-gradient(145deg, #ffffffa8, #ffffff32 55%, #ffffff05);
  box-shadow: inset 0 1px 0 #ffffffc2, inset 0 -1px 1px #28415b19, 0 1px 3px #2d43572a;
  pointer-events: none;
}
@supports (background-color: color-mix(in srgb, red, transparent)) {
  .rail-icon {
    background-color: color-mix(in srgb, var(--tint) 64%, transparent);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
  }
}
.rail-glyph {
  inline-size: var(--workbench-rail-glyph-size, .82em);
  aspect-ratio: 1;
  background: url('../assets/rail-felt-glyphs.webp') no-repeat;
  background-size: 400% 400%;
  background-position: calc(var(--column) * 100% / 3) calc(var(--row) * 100% / 3);
  filter: drop-shadow(0 .035em .028em #29354e36);
}
.rail-symbol { display: none; }

@media (prefers-reduced-transparency: reduce) {
  .rail-icon {
    background-color: var(--tint);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}

@media (forced-colors: active) {
  .rail-icon {
    color: CanvasText;
    background: Canvas;
    border: 1px solid currentColor;
    box-shadow: none;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
  .rail-glyph { display: none; }
  .rail-symbol { display: block; inline-size: .74em; block-size: .74em; }
}
</style>
