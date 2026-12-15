<script setup lang="ts">
import { CircleHelp, X } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
</script>

<template>
  <Dialog>
    <DialogTrigger as-child>
      <Button type="button" variant="ghost" size="icon" class="help-icon text-muted-foreground" aria-label="生命周期帮助" title="生命周期帮助">
        <CircleHelp :size="18" aria-hidden="true" />
      </Button>
    </DialogTrigger>
    <DialogContent class="workbench-dialog" :show-close-button="false">
      <DialogHeader class="dialog-header">
        <div class="grid min-w-0 gap-2">
          <DialogTitle as="h2">生命周期帮助</DialogTitle>
          <DialogDescription>「已确认」表示规格内容已经确认。生命周期进度按本轮目标和实际凭据更新。</DialogDescription>
        </div>
        <DialogClose as-child>
          <Button type="button" variant="ghost" size="icon" class="help-icon" aria-label="关闭对话框">
            <X aria-hidden="true" />
          </Button>
        </DialogClose>
      </DialogHeader>
      <div class="space-y-4 text-sm leading-relaxed">
        <section class="space-y-2">
          <h3>采用与开轮</h3>
          <p>已采用的规则和验收条件是开轮依据。团队管理员可核对建议步骤、依赖和验收方式，再启动本轮。磁盘上的新改动和个人草稿不会自动纳入。</p>
        </section>
        <section class="space-y-2">
          <h3>查看进展</h3>
          <p>团队成员按步骤上报实际成果和凭据。个人阶段备忘与历史记录单独展示。离线时保留最近可核对的结果，恢复连接后再办理事项。</p>
        </section>
        <section class="space-y-2">
          <h3>核对验收与结案</h3>
          <p>客观条件按实测结果判断。包含体验判断的条款，实测通过后还需有权人签收。结案前检查剩余条件、阻塞和交付终点。</p>
        </section>
      </div>
    </DialogContent>
  </Dialog>
</template>

<style scoped>
.help-icon[data-slot='button'] {
  min-inline-size: var(--yss-control-min-height);
  padding: 0;
}
</style>
