<script setup lang="ts">
defineProps<{ compact?: boolean }>()
</script>

<template>
  <span class="bot-workspace-icon" :class="{ 'is-compact': compact }" aria-hidden="true"></span>
</template>

<style scoped>
.bot-workspace-icon {
  --bot-icon-antenna: #754db9;
  --bot-icon-face-light: #8a63d1;
  --bot-icon-face-dark: #6740a9;
  --bot-icon-eyes: #fff;
  position: relative;
  display: inline-block;
  flex: none;
  inline-size: 1em;
  block-size: 1em;
  font-size: 35px;
  border-radius: .32em;
  background: linear-gradient(145deg, #f8f3ff, #e5d7fb);
  box-shadow: inset 0 0 0 1px #7455ad29, inset 0 1px 1px #ffffffe0, 0 2px 4px #4f34781a;
  pointer-events: none;
}

.bot-workspace-icon.is-compact {
  --bot-icon-antenna: #eadbff;
  --bot-icon-face-light: #fcf5ff;
  --bot-icon-face-dark: #d6b9ff;
  --bot-icon-eyes: #35216b;
  font-size: var(--workbench-rail-icon-size, 20px);
  background: transparent;
  box-shadow: none;
}

.bot-workspace-icon::before,
.bot-workspace-icon::after {
  content: '';
  position: absolute;
  inset-inline: 0;
  margin-inline: auto;
}

.bot-workspace-icon::before {
  inset-block-start: .2em;
  inline-size: .14em;
  block-size: .25em;
  background:
    radial-gradient(circle at 50% .064em, var(--bot-icon-antenna) .053em, transparent .063em),
    linear-gradient(var(--bot-icon-antenna), var(--bot-icon-antenna)) center bottom / .052em .19em no-repeat;
}

.bot-workspace-icon::after {
  inset-block-start: .4em;
  inline-size: .6em;
  block-size: .39em;
  border-radius: .15em;
  background:
    radial-gradient(circle at 32% 49%, var(--bot-icon-eyes) .038em, transparent .048em),
    radial-gradient(circle at 68% 49%, var(--bot-icon-eyes) .038em, transparent .048em),
    linear-gradient(150deg, var(--bot-icon-face-light), var(--bot-icon-face-dark));
  box-shadow: inset 0 1px 0 #ffffff65, 0 .04em .08em #45217855;
}

@media (width < 600px) {
  .bot-workspace-icon:not(.is-compact) { font-size: 32px; }
}

@media (forced-colors: active) {
  .bot-workspace-icon,
  .bot-workspace-icon.is-compact {
    --bot-icon-antenna: CanvasText;
    --bot-icon-face-light: CanvasText;
    --bot-icon-face-dark: CanvasText;
    --bot-icon-eyes: Canvas;
    background: Canvas;
    box-shadow: inset 0 0 0 1px CanvasText;
    forced-color-adjust: none;
  }

  .bot-workspace-icon.is-compact {
    background: transparent;
    box-shadow: none;
  }
  .bot-workspace-icon::after { box-shadow: none; }
}
</style>
