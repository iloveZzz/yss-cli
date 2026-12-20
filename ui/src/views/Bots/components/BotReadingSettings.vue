<script setup lang="ts">
import { SlidersHorizontal } from '@lucide/vue'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Label } from '@/components/ui/label'
import BotAvatar from './BotAvatar.vue'
import { reading, readingModes } from '../hooks/useBotReading'
</script>

<template>
  <Dialog>
    <DialogTrigger as-child>
      <Button type="button" size="icon-sm" variant="ghost" class="bot-topbar-icon-btn topbar-no-drag" aria-label="对话设置" title="对话设置">
        <SlidersHorizontal aria-hidden="true" />
      </Button>
    </DialogTrigger>
    <DialogContent :data-reading="reading" class="max-h-[88dvh] overflow-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>对话设置</DialogTitle>
        <DialogDescription class="sr-only">选择对话排版并实时预览</DialogDescription>
      </DialogHeader>
      <section class="reading-settings" aria-labelledby="reading-heading">
                      <div class="reading-head">
                        <h3 id="reading-heading">对话排版</h3>
                        <span>字号 / 行高（px）</span>
                      </div>
                      <RadioGroup
                        v-model="reading"
                        class="reading-options"
                        orientation="horizontal"
                        aria-labelledby="reading-heading"
                      >
                        <Label
      v-for="mode in readingModes"
      :key="mode.id"
      :for="'reading-' + mode.id"
      class="reading-choice"
      :data-checked="reading === mode.id"
                        >
      <RadioGroupItem
        :id="'reading-' + mode.id"
        :value="mode.id"
        :aria-label="mode.name"
        @focus="
          (event: FocusEvent) => {
            if ((event.currentTarget as HTMLElement).matches(':focus-visible')) reading = mode.id
          }
        "
      />
      <span>{{ mode.name }}</span>
      <small>{{ mode.size }} / {{ mode.line }}</small>
                        </Label>
                      </RadioGroup>
                      <div class="reading-sample" aria-label="排版预览">
                        <div class="sample-who">
      <BotAvatar identity="reading-sample" :size="22" /><strong>Spec 需求与规格助手</strong><span>19:35</span>
                        </div>
                        <p>
      上一条「确认」按<strong>只读澄清</strong>处理，未写入文件。核对
      <code>wiki/scope.md</code> 后可以继续。
                        </p>
                      </div>
                      <p class="reading-note">单聊、频道和文档预览同步生效。左栏列表密度单独设置。</p>
            </section>
    </DialogContent>
  </Dialog>
</template>
