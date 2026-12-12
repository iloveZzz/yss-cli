<script setup lang="ts">
import { computed, ref, toRef } from 'vue'
import { ArrowRight, Pencil, FolderPlus, ChevronDown, FolderOpen, GitBranch, BookOpen } from '@lucide/vue'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import ProjectForm from '@/features/project-management/ui/ProjectForm.vue'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import PageHead from './PageHead.vue'
import SectionTabs from './SectionTabs.vue'
import SearchBox from './SearchBox.vue'
import SpecTable from './SpecTable.vue'
import Status from './Status.vue'
import { go, matches, filters, projects, projectRecords, specs, view, setTab } from './state'

const current = computed(() => projects[view.id])
const sections = ['关联 Spec', '工程维护', '受控验证器', '研发关联']
const group = toRef(filters, 'projectGroup')
const query = toRef(filters, 'projectSearch')
const visible = computed(() =>
  projects.filter(
    (p) => (group.value === '已归档' ? p.archived : !p.archived) && matches(p.name + p.root, query.value),
  ),
)
const open = ref(false)
const editing = ref(-1)
const record = computed(() => projectRecords.value[editing.value])
function begin(id = -1) {
  editing.value = id
  open.value = true
}
</script>
<template>
  <template v-if="current">
    <PageHead :title="current.name" :sub="current.root" back>
      <Button variant="outline" @click="go('wiki', current.id, '', current.id)"><BookOpen />知识库</Button>
      <Button @click="begin(current.id)"><Pencil />编辑项目</Button>
    </PageHead>
    <Card class="panel">
      <header>
        <img class="avatar" :src="current.icon" alt="" />
        <h2>{{ current.slug }}</h2>
        <Status :value="!current.active ? '已停用' : current.missing ? '目录缺失' : '目录正常'" /><span
          class="meta inline"
          ><GitBranch />{{ current.branch }}</span
        >
      </header>
      <SectionTabs
        :model-value="view.tab || sections[0]"
        :labels="sections"
        label="工程详情"
        @update:model-value="setTab"
      />
      <SpecTable
        v-if="!view.tab || view.tab === sections[0]"
        :items="specs.filter((s) => s.project === current.id)"
      />
      <div v-else class="body-pad">
        <h2>{{ view.tab }}</h2>
        <p v-if="view.tab === '工程维护'">本机目录　{{ current.root }}　·　分支　{{ current.branch }}</p>
        <p v-else-if="view.tab === '受控验证器'">尚未登记受控验证器。验证器由工程维护者配置。</p>
        <Button v-else variant="outline" @click="go('merge-requests', -1, '', current.id)"
          >查看工程 PR/MR <ArrowRight
        /></Button>
      </div>
    </Card>
  </template>
  <template v-else>
    <PageHead sub="产品 Home 与本机工程">
      <Button variant="outline" @click="go('settings', -1, '工程维护', -1)">初始化工程</Button>
      <Button @click="begin()"><FolderPlus />登记本机工程</Button>
    </PageHead>
    <Collapsible class="panel home-map">
      <div class="between">
        <CollapsibleTrigger as-child
          ><Button variant="ghost"
            ><ChevronDown />产品 Home <small>客户协作套件 · 3 个工程</small></Button
          ></CollapsibleTrigger
        >
        <Button variant="link" @click="go('wiki', 0, 'Home', -1)">打开 Home 知识库<ArrowRight /></Button>
      </div>
      <CollapsibleContent>
        <div v-for="p in [projects[0], projects[1], projects[2]]" :key="p.id" class="line">
          <img class="avatar" :src="p.icon" alt="" />{{ p.name }}<span class="meta">{{ p.root }}</span>
          <Button variant="outline" @click="begin(p.id)">编辑目录</Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
    <div class="between space">
      <h2>本机工程</h2>
      <SectionTabs v-model="group" :labels="['当前工程', '已归档']" label="工程状态" />
      <SearchBox v-model="query" placeholder="搜索工程或本机路径" />
    </div>
    <div class="tiles">
      <Card v-for="p in visible" :key="p.id" class="panel tile">
        <div class="tile-title">
          <img :src="p.icon" alt="" /><Button
            :id="'project-' + p.id"
            variant="link"
            class="text-link"
            @click="go('projects', p.id, '', p.id)"
            >{{ p.name }}</Button
          >
          <Button variant="ghost" :aria-label="'编辑' + p.name" @click="begin(p.id)"><Pencil /></Button>
        </div>
        <p class="meta inline"><FolderOpen />{{ p.root }}</p>
        <div class="between">
          <Status
            :value="p.archived ? '已归档' : !p.active ? '已停用' : p.missing ? '目录缺失' : '目录正常'"
          />
          <Button variant="link" @click="go('projects', p.id, '', p.id)"
            >{{ specs.filter((s) => s.project === p.id).length }} 个 Spec <ArrowRight
          /></Button>
        </div>
      </Card>
    </div>
    <div v-if="!visible.length" class="panel blank">
      没有匹配的工程 <Button variant="link" @click="query = ''">清空搜索</Button>
    </div>
  </template>
  <ProjectForm v-model="open" :project="record" :revision="1" />
</template>
