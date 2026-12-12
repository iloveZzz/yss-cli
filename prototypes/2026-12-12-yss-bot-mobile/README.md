# YSS Bot 移动端高保真可操作原型

- **对应主规格**：[docs/spec/2026-12-12-yss-bot-mobile/2026-12-12-yss-bot-mobile-spec.md](../../docs/spec/2026-12-12-yss-bot-mobile/2026-12-12-yss-bot-mobile-spec.md)
- **对应交互说明**：[docs/spec/2026-12-12-yss-bot-mobile/2026-12-12-yss-bot-mobile-interaction.md](../../docs/spec/2026-12-12-yss-bot-mobile/2026-12-12-yss-bot-mobile-interaction.md)
- **组件来源与许可**：`shadcn-vue` 固定快照（上游提交 `67c9a3926dc0a854507b325c6337ff2210d16379`，来自 `yss-design-ui` 锁定资产），许可保留于同目录 [SHADCN-LICENSE.txt](SHADCN-LICENSE.txt)。图标使用 `@lucide/vue@1.28.0`。
- **视觉基线**：延续 `ui/DESIGN.md` 浅色毛玻璃（`#F5F5F6` 铺底、`#3E6AE1` 主色、`#171A20` 标题、`#25272B` 正文、`#62666C` 次要文本、`#E4E6EB` 边框、44px 触控热区、16px 文本输入）。

## 本地运行与构建

```bash
pnpm install
pnpm dev          # 本地开发预览
pnpm typecheck    # TypeScript 类型检查 (vue-tsc --noEmit)
pnpm build        # 构建自包含单文件产物 dist/index.html
pnpm preview      # 本地预览已构建的 dist/index.html
```

## 模拟边界

本原型仅用前端内存状态表达已确认业务规则、状态流转与异常恢复（包括 E2EE 配对、生物识别 L2/L3 核验、Pi/DSH 三态引导、零明文推送、轻量截图帧投影与桌面联动事件），不连接真实后端服务，也不构成生产 API 或物理表契约。
