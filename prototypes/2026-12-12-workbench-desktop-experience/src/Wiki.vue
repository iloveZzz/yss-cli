<script setup lang="ts">
import { computed, ref } from 'vue'
import { BookOpen, FileText, ArrowUpRight, Library, RefreshCw } from '@lucide/vue'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { go, projects, specs, view, refresh, busy, matches, setTab } from './state'
import SearchBox from './SearchBox.vue'
import PageHead from './PageHead.vue'
const home = computed(() => view.tab.startsWith('Home'))
const p = computed(() => projects[view.id])
const query = ref('')
const libraryQuery = ref('')
const pages = computed(() => specs.filter((s) => (home.value ? s.project < 3 : s.project === view.id)))
const selected = computed(
  () => pages.value.find((s) => String(s.id) === view.tab.replace('Home', '')) ?? pages.value[0],
)
function locate(i: number) {
  document.querySelectorAll('article h2')[i]?.scrollIntoView({ block: 'center' })
}
function read(id: number) {
  setTab((home.value ? 'Home' : '') + id)
}
</script>
<template>
  <template v-if="!p">
    <PageHead sub="选择知识库"><SearchBox v-model="libraryQuery" placeholder="搜索知识库" /></PageHead>
    <div class="tiles">
      <Card v-if="matches('客户协作套件 Home', libraryQuery)" class="panel tile">
        <div class="tile-title">
          <Library />
          <h2>客户协作套件</h2>
        </div>
        <p class="meta">产品 Home　·　3 个关联工程</p>
        <Button variant="outline" @click="go('wiki', 0, 'Home')">打开 Home 知识库<ArrowUpRight /></Button>
      </Card>
      <Card
        v-for="pr in projects.filter((pr) => !pr.archived && matches(pr.name, libraryQuery))"
        :key="pr.id"
        class="panel tile"
      >
        <div class="tile-title">
          <img :src="pr.icon" alt="" />
          <h2>{{ pr.name }}</h2>
        </div>
        <p class="meta">{{ pr.root }}/wiki/</p>
        <Button variant="outline" @click="go('wiki', pr.id, '', pr.id)"><BookOpen />打开工程知识库</Button>
      </Card>
    </div>
    <div
      v-if="
        libraryQuery &&
        !matches('客户协作套件 Home', libraryQuery) &&
        !projects.some((pr) => !pr.archived && matches(pr.name, libraryQuery))
      "
      class="panel blank"
    >
      没有匹配的知识库
    </div>
  </template>
  <template v-else>
    <PageHead
      :title="home ? '客户协作套件' : p.name"
      :sub="home ? '产品 Home · 知识库' : p.root + '/wiki/'"
      back
    >
      <Button variant="outline" :disabled="busy" @click="refresh"
        ><RefreshCw :class="{ spin: busy }" />重新读取</Button
      >
      <Button v-if="selected && !p.missing" @click="go('specs', selected.id, '', selected.project)"
        >在规格中打开<ArrowUpRight
      /></Button>
    </PageHead>
    <Card v-if="p.missing" class="panel body-pad">
      <h2>工程目录不可用</h2>
      <p>无法读取 {{ p.root }}/wiki/，请核对本机路径。</p>
      <Button variant="outline" @click="go('projects', p.id, '', p.id)">查看工程</Button>
    </Card>
    <Card v-else-if="selected" class="panel library">
      <aside>
        <h3>页面目录</h3>
        <SearchBox v-model="query" placeholder="筛选页面" />
        <Button
          v-for="item in pages.filter((s) => matches(s.title, query))"
          :key="item.id"
          variant="ghost"
          :aria-pressed="item === selected"
          @click="read(item.id)"
          ><FileText />{{ item.title }}</Button
        >
        <p v-if="!pages.some((s) => matches(s.title, query))" class="meta">没有匹配的页面</p>
      </aside>
      <article class="article" :key="selected.id">
        <div class="meta">{{ projects[selected.project].name }}　/　业务规则</div>
        <h1>{{ selected.title }}</h1>
        <p>{{ selected.goal }}</p>
        <h2>适用范围</h2>
        <p>
          本文记录{{ projects[selected.project].name }}中「{{
            selected.title
          }}」的使用场景、处理范围与待核实事项。当前记录更新于{{ selected.time }}。
        </p>
        <h2>处理规则</h2>
        <p>
          {{
            selected.id === 0
              ? '管理员在列表里勾选联系人，选择新的负责人。提交前核对已选范围，并将不允许分配的联系人单独列出。'
              : '先核对当前工程与数据范围，再从关联规格中查看处理规则。不同工程的结果独立记录。'
          }}
        </p>
        <h2>核对事项</h2>
        <div class="callout">{{ selected.question }}</div>
        <p v-if="selected.answer">{{ selected.answer }}</p>
      </article>
      <aside>
        <h3>目录与引用</h3>
        <Button
          v-for="(title, i) in ['适用范围', '处理规则', '核对事项']"
          :key="title"
          variant="ghost"
          @click="locate(i)"
          >{{ title }}</Button
        >
        <h3>关联规格</h3>
        <Button variant="link" @click="go('specs', selected.id, '', selected.project)"
          >{{ selected.title }}<ArrowUpRight
        /></Button>
      </aside>
    </Card>
    <Card v-else class="panel blank">当前工程暂无可读页面</Card>
  </template>
</template>
