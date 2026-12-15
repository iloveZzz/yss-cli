<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { AlertTriangle, ArrowRight, ShieldAlert } from '@lucide/vue'
import ControlTooltip from '@/components/ControlTooltip.vue'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { facilityAlertRoute, type HomeFacilityAlert } from '@/services/workbench-home'

const props = defineProps<{
  alerts: readonly HomeFacilityAlert[]
}>()

const router = useRouter()

const hasError = computed(() => props.alerts.some((item) => item.severity === 'error'))
const primaryAlert = computed(() => props.alerts[0])

function openAlert(alert: HomeFacilityAlert) {
  void router.push(facilityAlertRoute(alert))
}
</script>

<template>
  <template v-if="alerts.length === 1 && primaryAlert">
    <ControlTooltip :label="`${primaryAlert.label}：${primaryAlert.detail}`" side="bottom">
      <button
        type="button"
        class="facility-pill topbar-no-drag"
        :data-severity="primaryAlert.severity"
        :aria-label="`${primaryAlert.label}，前往本机设置处理`"
        @click="openAlert(primaryAlert)"
      >
        <ShieldAlert v-if="primaryAlert.severity === 'error'" :size="12" aria-hidden="true" />
        <AlertTriangle v-else :size="12" aria-hidden="true" />
        <span class="facility-pill-label">{{ primaryAlert.label }}</span>
      </button>
    </ControlTooltip>
  </template>

  <DropdownMenu v-else-if="alerts.length > 1" :modal="false">
    <DropdownMenuTrigger as-child>
      <button
        type="button"
        class="facility-pill topbar-no-drag"
        :data-severity="hasError ? 'error' : 'warning'"
        :aria-label="`${alerts.length} 项本机设施异常，点击查看详情`"
      >
        <ShieldAlert v-if="hasError" :size="12" aria-hidden="true" />
        <AlertTriangle v-else :size="12" aria-hidden="true" />
        <span class="facility-pill-label">{{ alerts.length }} 项设施异常</span>
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent class="facility-menu" align="end" :side-offset="6" :collision-padding="8">
      <DropdownMenuLabel class="facility-menu-label">本机设施与运行态告警</DropdownMenuLabel>
      <DropdownMenuSeparator />
      <DropdownMenuItem
        v-for="alert in alerts"
        :key="alert.id"
        class="facility-menu-item"
        @select="openAlert(alert)"
      >
        <span class="facility-menu-icon" :data-severity="alert.severity" aria-hidden="true">
          <ShieldAlert v-if="alert.severity === 'error'" class="text-current size-3.5" />
          <AlertTriangle v-else class="text-current size-3.5" />
        </span>
        <span class="facility-menu-copy">
          <span class="facility-menu-title">{{ alert.label }}</span>
          <span class="facility-menu-detail">{{ alert.detail }}</span>
        </span>
        <ArrowRight class="text-current size-3.5 facility-menu-arrow" aria-hidden="true" />
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
</template>

<style scoped>
.facility-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-inline-size: 168px;
  block-size: 24px;
  padding-inline: 8px;
  border: 1px solid color-mix(in srgb, var(--workbench-warning, #85531b) 32%, var(--yss-colors-border));
  border-radius: 999px;
  background: color-mix(in srgb, var(--workbench-warning-bg, #fff5e4) 80%, var(--brand-color-bg-container));
  color: var(--workbench-warning, #85531b);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.facility-pill[data-severity='error'] {
  border-color: color-mix(in srgb, var(--workbench-danger, #a12830) 34%, var(--yss-colors-border));
  background: color-mix(in srgb, var(--workbench-danger-bg, #fff0f1) 82%, var(--brand-color-bg-container));
  color: var(--workbench-danger, #a12830);
}
.facility-pill:hover,
.facility-pill:focus-visible {
  filter: brightness(0.96);
}
.facility-pill:focus-visible {
  outline: 2px solid var(--yss-color-primary-control-active);
  outline-offset: 1px;
}
.facility-pill-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
:global(.facility-menu) {
  min-inline-size: min(280px, calc(100vw - 16px));
  max-inline-size: min(360px, calc(100vw - 16px));
}
.facility-menu-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.facility-menu-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: start;
  gap: 8px;
  padding-block: 7px;
  cursor: pointer;
}
.facility-menu-icon {
  display: inline-flex;
  align-items: center;
  margin-block-start: 2px;
  color: var(--workbench-warning, #85531b);
}
.facility-menu-icon[data-severity='error'] {
  color: var(--workbench-danger, #a12830);
}
.facility-menu-copy {
  display: grid;
  gap: 2px;
  min-inline-size: 0;
}
.facility-menu-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--yss-colors-text-title);
}
.facility-menu-detail {
  font-size: 11px;
  color: var(--brand-color-text-secondary);
  white-space: normal;
  line-height: 1.4;
}
.facility-menu-arrow {
  margin-block-start: 2px;
  color: var(--brand-color-text-secondary);
}
@media (width < 1080px) {
  .facility-pill {
    padding-inline: 6px;
  }
  .facility-pill-label {
    display: none;
  }
}
@media (width < 720px), (pointer: coarse) {
  .facility-pill {
    block-size: 32px;
    min-inline-size: 32px;
    justify-content: center;
  }
  .facility-menu-item {
    min-block-size: var(--yss-control-min-height, 44px);
  }
}
@media (forced-colors: active) {
  .facility-pill {
    border-color: ButtonBorder;
    color: ButtonText;
    background: ButtonFace;
  }
}
</style>
