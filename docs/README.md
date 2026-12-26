# 当前文档

现役入口是 [README](../README.md)、[命令说明](cli-help.md)、[构建与安装](build-install.md)、[兼容范围](compatibility.md)、[技能操作](skills-discovery.md)、[脚手架](scaffold.md) 和 [个人 Spec 工作台](workbench.md)。

`template-release.json` 保留既有固定标签记录；本地 Bundle 生成器读取指定模板工作树的真实内容，不伪造该标签的新版发行状态。

[最近两个版本的发布说明与安装包](releases/README.md)。

## 架构设计与执行方案

[领域架构与审查结论](plans/2026-12-26-yss-cli-domain-design/README.md) 说明 Rust 工程安装与恢复、工作台轮次与验收、Vue 组件与草稿隔离的设计。[执行方案](plans/2026-12-26-yss-cli-domain-design/execution.md) 列出各项工作的前置关系、修改位置、验证场景和回退办法。设计已审查修订，尚未实施。

## 历史资料

以下目录保存历史资料，内部命令、证据合同、批准要求与脚本路径不适用于当前 CLI：

- [历史研究](research/README.md)
- [历史设计与计划](superpowers/README.md)
