<script setup lang="ts">
import { computed } from 'vue'
import {
  Layers,
  FolderTree,
  ArrowRight,
  ChevronRight,
  ChevronDown,
  BookOpen,
  Boxes,
  Monitor,
  CircleCheck,
  CircleAlert,
  RotateCcw,
  Folder,
  GitBranch,
  Waypoints,
  FileText,
  FolderGit2,
  LockKeyhole,
  Check,
  MessagesSquare,
  ShieldCheck,
  ArrowLeft,
  PlusCircle,
} from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from '@/components/ui/collapsible'
import Pick from './Pick.vue'
import ChangePreview from './ChangePreview.vue'
import FieldError from './FieldError.vue'
import {
  example,
  cases,
  legacy,
  product,
  code,
  parent,
  base,
  group,
  version,
  choices,
  modes,
  skills,
  details,
  labels,
  active,
  names,
  repoName,
  paths,
  custom,
  validation,
  step,
  stage,
  paused,
  issue,
  items,
  viewing,
  scope,
  domain,
  team,
  commits,
  toCommit,
  advanced,
  extras,
  problems,
  locateIssue,
  followsParent,
  updatePath,
  mapKeys,
  checkedAt,
  deferred,
  preview,
  previewSettling,
  unknown,
  verifyReceipt,
  newRepos,
  isNewJava,
  ddd,
  reuse,
  skip,
  reset,
  start,
  go,
} from './model'
const icons = [BookOpen, Boxes, Monitor, FolderTree, Waypoints, ShieldCheck, GitBranch]
const steps = ['配置工程', '预览变更', '准备工程', '频道分工', '项目概览']
const title = computed(() =>
  step.value === 0
    ? legacy.value
      ? '补齐项目资料'
      : '新建研发项目'
    : step.value === 2 && paused.value
      ? unknown.value
        ? '等待核对'
        : '部分完成'
      : steps[step.value],
)
const visible = computed(() => (viewing.value === '仅本仓可见' ? [0] : active.value))
const registered = computed(() => viewing.value === '只见登记')
const tasks = computed(() =>
  ['频道协调员', 'Spec 需求与规格助手', 'Java 后端开发助手', '前端开发助手', '测试验收助手'].map((name, i) => {
    const id = [0, 0, 1, 2, 0][i]
    return {
      name,
      assigned: active.value.includes(id) ? repoName(id) : '未分配',
      note: ['协调', '主工程', '后端', '前端', '跟随主工程'][i],
    }
  }),
)
function showEnd(el: HTMLInputElement) {
  if (el !== document.activeElement) el.scrollLeft = el.scrollWidth
}
const vFolderEnd = { mounted: showEnd, updated: showEnd }
function field(id: string) {
  return {
    id,
    'aria-invalid': problems.value[id] ? ('true' as const) : undefined,
    'aria-describedby': problems.value[id] ? id + '-error' : undefined,
  }
}
const docs = computed(() =>
  choices.value[0] === reuse
    ? legacy.value
      ? ['REPOSITORIES.md', 'wiki/scope.md · 主规格', 'wiki/index.md', 'CONTEXT.md']
      : ['核对已有地图，保留原有资料']
    : [
        'README.md',
        'yss-project.yaml',
        'REPOSITORIES.md',
        'wiki/index.md',
        scope.value.trim() ? 'wiki/scope.md · 已填写' : 'wiki/scope.md · 待定义',
        'CONTEXT.md',
      ],
)
// Adjacent steps share button coordinates. A second click must not trigger the next action.
function guardRepeat(event: MouseEvent) {
  if (event.detail <= 1) return
  event.preventDefault()
  event.stopPropagation()
}
function setDeferred(value: boolean) {
  deferred.value = value
  go(3)
}
function overview(i: number) {
  if (choices.value[i] === reuse) {
    if (!legacy.value) return '复用已有工程，交付状态未核对'
    return [
      '已保留原范围主规格 wiki/scope.md 和 REPOSITORIES.md',
      '初始 MVC，当前七模块 DDD',
      '沿用已有 Vue 应用',
    ][i]
  }
  if (i === 0)
    return (
      'REPOSITORIES.md 和 Wiki 已生成。' +
      (scope.value.trim() ? '已填写范围，暂无正式业务规格' : '范围待定义，暂无正式业务规格')
    )
  return choices.value[i] + (choices.value[i] === ddd ? ' · 权限骨架已生成，业务权限未实现' : '')
}
const perRepo = (i: number) =>
  choices.value[i] === reuse
    ? '沿用原有 Git 历史 · 工作区、技能和构建未核实'
    : '本地仓，无远程 · ' + (commits.value[i] ? '模拟提交完成 · 仅本地' : '首次空提交 · 生成文件未提交')
</script>

<template>
  <header class="bar">
    <span class="brand">
      <Layers />
      YSS 工作台
    </span>
    <ChevronRight class="crumb" />
    <span class="crumb">研发协作频道</span>
    <div class="tools">
      <span>原型演练</span>
      <Pick title="演练场景" v-model="example" :options="cases" />
      <Button variant="ghost" aria-label="重置演练" title="重置演练" @click="reset()"><RotateCcw /></Button>
    </div>
  </header>
  <main>
    <div class="frame">
      <nav aria-label="创建进度">
        <div
          v-for="(s, i) in steps"
          :key="s"
          :class="{ current: i === step, passed: i < step }"
          :aria-current="step === i ? 'step' : undefined"
        >
          <b>
            <Check v-if="i < step" />
            <template v-else>{{ i + 1 }}</template>
          </b>
          {{ s }}
        </div>
      </nav>
      <div class="split" :class="{ 'preview-layout': step === 1 || step === 2 }">
        <ChangePreview v-if="step === 1 || step === 2" :key="step" :title="title" :docs="docs" />
        <template v-else>
          <article>
            <div class="intro">
              <h1 tabindex="-1" id="title">{{ title }}</h1>
              <p v-if="step === 0">
                {{
                  legacy
                    ? '复用现有工程，仅预览缺少的个人绑定。'
                    : 'Spec 兼任产品 Home。按需新建、复用或暂不接入应用。'
                }}
              </p>
              <p v-else-if="step === 3">工程已准备。以下为创建频道时采用的分工，成员权限保持只读。</p>
              <p v-else>频道已创建。调整可见范围，比较同一问题的答复。</p>
            </div>
            <template v-if="step === 0">
              <div class="fields">
                <div>
                  <Label for="product">产品名称</Label>
                  <Input v-bind="field('product')" v-model="product" maxlength="96" :disabled="legacy" />
                  <FieldError field="product" />
                </div>
                <div>
                  <Label for="code">项目标识</Label>
                  <Input v-bind="field('code')" v-model="code" :disabled="legacy" maxlength="96" />
                  <FieldError field="code" />
                </div>
                <div>
                  <Label for="parent">存放目录</Label>
                  <Input
                    v-folder-end
                    :title="parent"
                    v-bind="field('parent')"
                    v-model="parent"
                    :disabled="!followsParent"
                    @blur="showEnd($event.target)"
                  />
                  <FieldError field="parent" />
                </div>
              </div>
              <Collapsible v-if="choices[0] !== reuse" v-model:open="extras">
                <CollapsibleTrigger as-child>
                  <Button variant="ghost" class="expander">
                    <ChevronDown v-if="extras" />
                    <ChevronRight v-else />
                    补充产品资料（选填）
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <div class="fields java">
                    <div>
                      <Label for="domain">业务领域</Label>
                      <Input id="domain" v-model="domain" placeholder="待补充" />
                    </div>
                    <div>
                      <Label for="team">团队规模</Label>
                      <Input id="team" v-model="team" placeholder="待补充" />
                    </div>
                  </div>
                  <Label for="scope" class="scope">产品范围</Label>
                  <Input id="scope" v-model="scope" placeholder="没有范围说明时，Wiki 将标记为待定义" />
                </CollapsibleContent>
              </Collapsible>
              <div v-else-if="!legacy" class="fields maps">
                <div v-for="i in active" :key="i">
                  <Label :for="'map' + i">{{ labels[i] }} 地图标识</Label>
                  <Input v-bind="field('map' + i)" v-model="mapKeys[i]" maxlength="100" />
                  <FieldError :field="'map' + i" />
                </div>
              </div>
              <div class="sectionhead">
                <h2>工程配置</h2>
                <span>{{ active.length }} 个工程 · 1 个 Home</span>
              </div>
              <div class="repo" v-for="(r, i) in labels" :key="r">
                <div class="rhead">
                  <component :is="icons[i]" class="roleicon" />
                  <strong>{{ r }}</strong>
                  <span v-if="i === 1 && choices[i] === ddd" class="tagged">推荐</span>
                  <span v-if="legacy" class="pass">已识别 · 复用</span>
                  <Pick
                    v-else
                    v-bind="i === 1 ? field('recipe') : {}"
                    :title="r + '选型'"
                    v-model="choices[i]"
                    :options="modes[i]"
                  />
                </div>
                <FieldError v-if="i === 1" field="recipe" />
                <template v-if="choices[i] !== skip">
                  <div class="target" v-if="!legacy">
                    <Folder />
                    <Input
                      v-folder-end
                      v-bind="field('path' + i)"
                      :aria-label="r + '目标目录'"
                      :title="paths[i]"
                      :model-value="paths[i]"
                      @blur="showEnd($event.target)"
                      @update:model-value="updatePath(i, $event)"
                    />
                    <Button
                      variant="link"
                      v-if="choices[i] !== reuse && custom[i] !== undefined"
                      @click="delete custom[i]"
                    >
                      恢复自动
                    </Button>
                  </div>
                  <p v-else class="sub">{{ paths[i] }} · {{ items[i].note }}</p>
                  <FieldError :field="'path' + i" />
                  <p v-if="!legacy && choices[i] === reuse" class="sub">核对已有检出，仅登记和绑定。</p>
                  <div class="options" v-if="!legacy && i > 0 && choices[i] !== reuse">
                    <Label>
                      <Checkbox v-model="skills[i]" />
                      安装{{ i === 1 ? '后端' : '前端' }}工程技能
                    </Label>
                    <span v-if="i === 2">TypeScript · Vite</span>
                  </div>
                  <template v-if="i === 1 && isNewJava">
                    <div class="fields java">
                      <div>
                        <Label for="group">Group ID</Label>
                        <Input v-bind="field('group')" v-model="group" />
                        <FieldError field="group" />
                      </div>
                      <div>
                        <Label for="base">基础包名</Label>
                        <Input v-bind="field('base')" v-model="base" />
                        <FieldError field="base" />
                      </div>
                    </div>
                    <Collapsible v-model:open="advanced">
                      <CollapsibleTrigger as-child>
                        <Button
                          variant="ghost"
                          class="expander"
                          :aria-invalid="problems.version && !advanced ? 'true' : undefined"
                          :aria-describedby="problems.version && !advanced ? 'version-error' : undefined"
                        >
                          <ChevronDown v-if="advanced" />
                          <ChevronRight v-else />
                          Java 17 · Boot 4.2.0 · 工程版本
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent>
                        <Input v-bind="field('version')" aria-label="工程版本" v-model="version" />
                      </CollapsibleContent>
                    </Collapsible>
                    <FieldError field="version" />
                  </template>
                </template>
                <p v-else class="sub">岗位暂不分配工程，仅使用本次材料。</p>
              </div>
            </template>
            <template v-if="step === 3">
              <div class="banner">
                <CircleCheck />
                {{ active.length }} 个工程已核验 · Home 与本机绑定已核对 ·
                {{ validation ? '模拟构建通过' : '本次未构建' }}
              </div>
              <p v-if="deferred" role="status" class="warn">
                <CircleAlert />
                频道尚未创建，已准备的工程和分工已保留。
              </p>
              <div v-for="m in tasks" :key="m.name" class="line assignment">
                <FolderGit2 />
                <div>
                  <strong>{{ m.name }}</strong>
                  <p>{{ m.note }} · 只读</p>
                </div>
                <strong>{{ m.assigned }}</strong>
              </div>
            </template>
            <template v-if="step === 4">
              <div class="audience">
                <strong>本轮可见范围</strong>
                <Pick
                  title="本轮可见范围"
                  v-model="viewing"
                  :options="['工程摘要可见', '只见登记', '仅本仓可见']"
                />
              </div>
              <div class="bubble">当前项目工程都是什么状态了</div>
              <div class="answer">
                <MessagesSquare />
                <strong>Spec 需求与规格助手</strong>
                <span>只读 · 模拟答复</span>
              </div>
              <p>
                {{
                  viewing === '仅本仓可见'
                    ? '本轮仅核对 Spec 工程。'
                    : product.trim() + ' · 本次核对的 ' + visible.length + ' 个工程已登记。'
                }}
              </p>
              <div v-for="i in visible" :key="i" class="line">
                <component :is="icons[i]" class="roleicon" />
                <div>
                  <strong>{{ names[i] }}</strong>
                  · {{ i === 0 ? 'Spec / Home' : labels[i] }}
                  <p v-if="registered">已登记，源码及验证结果未核实。</p>
                  <template v-else>
                    <p>{{ overview(i) }}</p>
                    <small>
                      {{ perRepo(i) }}{{ !i && choices[0] !== reuse ? ' · Spec 技能已安装' : ''
                      }}{{
                        i && choices[i] !== reuse
                          ? (skills[i] ? ' · 技能已安装' : ' · 未选技能') +
                            (validation ? ' · 模拟构建通过' : ' · 未执行构建')
                          : ''
                      }}
                    </small>
                  </template>
                </div>
              </div>
              <p class="sub">
                依据本次模拟登记{{ registered ? '' : '及可见工程核验结果' }} · 核对时间 {{ checkedAt }}。{{
                  registered ? '' : '本轮未执行启动或联调。'
                }}
              </p>
            </template>
          </article>
          <aside v-if="step < 4">
            <div class="eyebrow">
              <FolderTree />
              {{ legacy ? '已有项目' : '项目结构' }}
            </div>
            <h2>{{ product.trim() || '未填写名称' }}</h2>
            <div class="node" v-for="i in active" :key="i">
              <strong>
                <FolderGit2 />
                {{ repoName(i) }}
              </strong>
              <p class="tree" v-for="d in i === 0 ? docs : []" :key="d">
                <FileText />
                {{ d }}
              </p>
              <p v-if="i > 0">{{ legacy ? (i === 1 ? 'MVC → 七模块 DDD' : '沿用已有应用') : choices[i] }}</p>
            </div>
            <div v-if="details" class="summary">
              <h3>{{ choices[1] }} · 模块范围</h3>
              <p>{{ details }}</p>
            </div>
            <div class="summary">
              <h3>
                <GitBranch />
                Git 与本机信息
              </h3>
              <p>
                {{ choices.includes(reuse) ? '已有仓库保留 Git 历史。' : ''
                }}{{ newRepos.length ? '新仓建立首次空提交，本地仓无远程。' : ''
                }}{{
                  toCommit.length
                    ? '本次另选 ' + toCommit.length + ' 个仓提交生成文件。'
                    : newRepos.length
                      ? '生成文件暂不提交。'
                      : ''
                }}
              </p>
              <p v-if="newRepos.length > toCommit.length">隔离检出看不到未提交的生成文件。</p>
              <p>本机路径仅存本地，不写入共享地图。</p>
            </div>
          </aside>
          <aside v-else>
            <div class="eyebrow">
              <LockKeyhole />
              可见范围
            </div>
            <h2>{{ viewing }}</h2>
            <p>展示范围不会改变助手已有的文件读写权限。</p>
            <div class="summary">
              <h3>状态依据</h3>
              <p>登记、源码、构建和业务验收分别核对。当前没有执行真实命令。</p>
            </div>
          </aside>
        </template>
      </div>
      <footer @mousedown.capture="guardRepeat" @click.capture="guardRepeat">
        <Button v-if="step === 0 && issue" variant="link" class="locate" @click="locateIssue">
          <CircleAlert />
          定位首个问题
        </Button>
        <span v-else aria-live="polite">
          <LockKeyhole v-if="step === 1" aria-hidden="true" />
          {{
            step === 0
              ? '仅演练，不写入真实工程'
              : step === 1
                ? '尚未写入 · 不推送、不部署'
                : step === 2
                  ? stage + ' / ' + items.length + ' 项已完成'
                  : step === 3
                    ? '保留当前成员权限'
                    : '仅展示模拟数据'
          }}
        </span>
        <Button v-if="step === 0" variant="outline" @click="reset()">还原示例</Button>
        <Button v-if="step === 0" :disabled="!!issue" @click="preview">
          预览工程变更
          <ArrowRight />
        </Button>
        <template v-if="step === 1">
          <Button variant="outline" @click="go(0)">
            <ArrowLeft />
            返回修改
          </Button>
          <Button :disabled="previewSettling" @click="start()">
            {{ legacy ? '确认补齐' : '确认准备工程' }}
            <ArrowRight />
          </Button>
        </template>
        <Button v-if="step === 2 && unknown" @click="verifyReceipt">
          核对结果
          <ArrowRight />
        </Button>
        <Button v-else-if="step === 2 && paused" @click="start(true)">
          继续未完成项
          <ArrowRight />
        </Button>
        <template v-if="step === 3">
          <Button v-if="deferred" @click="setDeferred(false)">
            继续创建频道
            <ArrowRight />
          </Button>
          <template v-else>
            <Button variant="outline" @click="setDeferred(true)">暂不创建</Button>
            <Button @click="go(4)">
              创建并打开
              <ArrowRight />
            </Button>
          </template>
        </template>
        <Button v-if="step === 4" @click="reset()">
          <PlusCircle />
          重新演练
        </Button>
      </footer>
    </div>
  </main>
</template>
