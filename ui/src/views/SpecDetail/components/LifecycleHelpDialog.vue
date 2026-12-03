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
          <h3>开始或继续推进</h3>
          <p>首次共享前，在 Spec 所属工程配置 GitHub 或 GitLab tracker。点击「开始本轮推进」，在 Pi 中选入可编辑或执行的工程，再勾选「本次通过项目工单共享推进」并发送。Pi 优先接手唯一匹配的主工单，确认没有匹配时创建本轮工单。</p>
          <p>已有主工单时点「继续本轮推进」。只在本机跟踪时，使用「录入交付目标」。</p>
        </section>
        <section class="space-y-2">
          <h3>补录已有成果</h3>
          <p>用「记录进展」补录已有工作，关联实际提交、测试、CI 或环境验收结果。看到「待核实」或「需复核」时，核对采用的 Spec、工程版本和对应凭据。</p>
        </section>
        <section class="space-y-2">
          <h3>核对状态与结案</h3>
          <p>工单显示「待核对」时，点击「刷新」读回平台状态。出现「核对上次提交」时，先恢复该次操作。</p>
          <p>完成终点待明确时，仍可推进范围内的独立步骤。补录实际终点后，YSS 根据本轮凭据核对是否满足结案条件。</p>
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
