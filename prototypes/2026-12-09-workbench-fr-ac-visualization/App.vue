<script setup>
import { ref, computed, watch, nextTick } from "vue";
import { useWindowSize, useLocalStorage } from "@vueuse/core";
import { Button as B } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Files,
  BookOpen,
  ShieldAlert,
  MessageCircleQuestion,
  ChartPie,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  RefreshCw,
  Search,
  SlidersHorizontal,
  ArrowDownWideNarrow,
  X,
  GitCompare,
  LockKeyhole,
  CloudOff,
  Layers,
  Info,
  FlaskConical,
  FolderOpen,
  FileText,
} from "@lucide/vue";
import Pick from "./Pick.vue";
import { rows, rules, states, rank } from "./data";
const scenarios = ["正常数据", "无规格", "无匹配", "团队离线"];
const scene = ref(scenarios[Number(location.hash.slice(1))] || scenarios[0]);
const project = ref(""),
  spec = ref(""),
  q = ref(""),
  source = ref(""),
  diff = ref(false),
  oq = ref(false),
  bucket = ref(null),
  fr = ref(false),
  sort = ref("异常优先"),
  limit = ref(20),
  missing = ref(false);
const clock = ref(""),
  busy = ref(false);
function refresh() {
  busy.value = true;
  setTimeout(() => {
    clock.value = new Date().toTimeString().slice(0, 5);
    busy.value = false;
  }, 400);
}
refresh();
const unique = (list, key) => ["", ...new Set(list.map((r) => r[key]))];
const closed = ref(false),
  inactive = ref(false);
function extra(index, spec, project) {
  const r = {
    ...rules[index],
    id: numberId("FR", index),
    spec,
    project,
    oq: false,
    diff: false,
    bucket: 4,
  };
  const x = {
    ...rows[4],
    id: numberId("AC", index),
    title: r.topic + " · 正常提交",
    detail: r.topic + "提交后显示最新数据。",
    links: [r],
    project,
    spec,
    bucket: 4,
    reason: states[4][4],
    source: "本地归档",
    oq: false,
    diff: false,
  };
  r.links = [x];
  return r;
}
function numberId(prefix, index) {
  return prefix + "-" + (201 + index);
}
const archived = extra(0, "历史联系人导入（已完成）", "客户中心");
const disabled = extra(3, "旧版联系人登记（停用）", "客户中心");
const available = computed(() =>
  scene.value === "无规格"
    ? []
    : [
        ...rules,
        ...(closed.value ? [archived] : []),
        ...(inactive.value ? [disabled] : []),
      ].filter((r) => !project.value || r.project === project.value),
);
const scoped = computed(() =>
  available.value.filter((r) => !spec.value || r.spec === spec.value),
);
const ac = computed(() =>
  [...rows, ...archived.links, ...disabled.links].filter((x) =>
    scoped.value.includes(x.links[0]),
  ),
);
const counts = computed(() =>
  states.map((_, i) => ac.value.filter((r) => r.bucket === i).length),
);
const hover = ref(null);
function arc(i) {
  const unit = 100 / ac.value.length;
  return {
    stroke: states[i][1],
    strokeDasharray: [Math.max(0, counts.value[i] * unit - 0.42), 100].join(
      " ",
    ),
    strokeDashoffset:
      -counts.value.slice(0, i).reduce((a, b) => a + b, 0) * unit,
  };
}
const filters = computed(() =>
  [
    [
      bucket.value !== null ? states[bucket.value][0] : "",
      () => (bucket.value = null),
    ],
    [missing.value ? "无 AC 覆盖" : "", () => (missing.value = false)],
    [source.value, () => (source.value = "")],
    [diff.value ? "版本差异" : "", () => (diff.value = false)],
    [oq.value ? "受待确认事项影响" : "", () => (oq.value = false)],
  ].filter((x) => x[0]),
);
const results = computed(() => {
  const list = (fr.value ? scoped.value : ac.value).filter(
    (r) =>
      (!missing.value || r.missing) &&
      (bucket.value === null || r.bucket === bucket.value) &&
      (!oq.value || r.oq) &&
      (!diff.value || r.diff) &&
      (!source.value ||
        r.source === source.value ||
        (fr.value && r.links.some((x) => x.source === source.value))) &&
      [r.title, r.id, r.spec, r.project, r.detail, ...r.links.map((x) => x.id)]
        .join(" ")
        .toLowerCase()
        .includes(q.value.trim().toLowerCase()),
  );
  return sort.value === "异常优先"
    ? list.sort((a, b) => (rank[a.bucket] ?? -1) - (rank[b.bucket] ?? -1))
    : list;
});
const scroll = ref();
watch(results, () => {
  limit.value = 20;
  if (scroll.value) scroll.value.scrollTop = 0;
});
watch(project, () => (spec.value = ""));
watch(
  available,
  (list) => {
    if (!list.some((r) => r.spec === spec.value)) spec.value = "";
  },
  { flush: "sync" },
);
function reset() {
  filters.value.forEach((f) => f[1]());
  q.value = "";
  if (scene.value === "无匹配") scene.value = "正常数据";
}
function dimension(isRule) {
  fr.value = isRule;
  bucket.value = null;
  missing.value = false;
}
function metric(i) {
  reset();
  dimension(i !== 3);
  missing.value = i === 1;
  oq.value = i === 2;
}
function choose(i) {
  const same = bucket.value === i;
  dimension(false);
  bucket.value = same ? null : i;
}
function setScene(s) {
  closed.value = inactive.value = false;
  hover.value = null;
  project.value = spec.value = "";
  reset();
  scene.value = s;
  dimension(false);
  if (s === "无匹配") q.value = "AC-999";
  location.hash = scenarios.indexOf(s);
}
setScene(scene.value);
const metrics = computed(() => [
  [BookOpen, "规则总数", scoped.value.length, "#3662df"],
  [
    ShieldAlert,
    "无 AC 覆盖",
    scoped.value.filter((r) => r.missing).length,
    "#db5056",
  ],
  [
    MessageCircleQuestion,
    "受待确认事项影响",
    scoped.value.filter((r) => r.oq).length,
    "#ca8112",
  ],
]);
const pos = ref(-1),
  linked = ref(null),
  mode = ref("详情"),
  trigger = ref();
const current = computed(() => linked.value || results.value[pos.value]);
function open(i, event, tab = "详情") {
  trigger.value = event.currentTarget;
  pos.value = i;
  mode.value = tab;
  linked.value = null;
}
function close() {
  pos.value = -1;
  linked.value = null;
  nextTick(() => trigger.value?.focus());
}
function move(i) {
  pos.value += i;
  linked.value = null;
  mode.value = "详情";
  limit.value = Math.max(limit.value, pos.value + 1);
}
const state = (r) => states[r.bucket] || ["未覆盖", "#db5056", ShieldAlert];
const { width: viewport } = useWindowSize();
const preferredWidth = useLocalStorage("yss.prototype.clauses.drawerWidth", 0);
const minWidth = 460;
const maxWidth = computed(() => Math.floor(viewport.value * 0.9));
const clamp = (w) =>
  Math.min(maxWidth.value, Math.max(minWidth, Math.round(w)));
const drawerWidth = computed(() =>
  viewport.value <= 680
    ? viewport.value
    : clamp(
        preferredWidth.value ||
          Math.max(640, Math.min(960, viewport.value * 0.48)),
      ),
);
const drag = ref(null);
function startResize(e) {
  if (e.button !== 0 || drag.value) return;
  e.currentTarget.setPointerCapture(e.pointerId);
  drag.value = { id: e.pointerId, start: e.clientX, width: drawerWidth.value };
}
function resize(e) {
  if (drag.value?.id !== e.pointerId) return;
  preferredWidth.value = clamp(drag.value.width + drag.value.start - e.clientX);
}
function resizeKey(e) {
  const widths = {
    ArrowLeft: drawerWidth.value + 24,
    ArrowRight: drawerWidth.value - 24,
    Home: minWidth,
    End: maxWidth.value,
    Enter: 0,
  };
  if (!Object.hasOwn(widths, e.key)) return;
  e.preventDefault();
  preferredWidth.value = widths[e.key] ? clamp(widths[e.key]) : 0;
}
watch([pos, viewport], () => {
  drag.value = null;
});
</script>
<template>
  <main>
    <header>
      <strong>工作台</strong><ChevronRight /><strong>规格管理</strong
      ><ChevronRight />
      <h2>FR / AC 索引与统计</h2>
      <div class="grow"></div>
      <Pick
        :model-value="scene"
        @update:model-value="setScene"
        :options="scenarios"
        ><FlaskConical />演示</Pick
      >
    </header>
    <div v-if="scene === '团队离线'" class="notice">
      <CloudOff />团队离线，当前显示上次缓存的验收记录。<B
        variant="link"
        @click="
          setScene('正常数据');
          refresh();
        "
        >模拟恢复连接</B
      >
    </div>
    <template v-if="scoped.length">
      <section class="overview panel">
        <div class="left">
          <h2>
            <Files />规则概览
            <small>{{ unique(scoped, "spec").length - 1 }} 篇 Spec</small
            ><Info class="info" tabindex="0"
              ><title>
                默认统计已启用、未关闭的规格，可在筛选中调整。未覆盖与待确认影响可能重叠。
              </title></Info
            >
          </h2>
          <div class="metrics">
            <B
              v-for="([ic, name, n, c], i) in metrics"
              variant="ghost"
              :key="name"
              :style="{ '--tone': c }"
              :class="{ on: (i === 1 && missing) || (i === 2 && oq && fr) }"
              @click="metric(i)"
              ><component :is="ic" /><b>{{ n }}</b
              >{{ name }}</B
            >
          </div>
        </div>
        <div class="right">
          <h2>
            <ChartPie />验收状态分布<span class="grow"></span
            ><B
              variant="ghost"
              class="refresh"
              @click="refresh"
              :disabled="busy"
              ><RefreshCw :class="{ spin: busy }" />{{
                busy ? "刷新中" : clock + " 更新"
              }}</B
            >
          </h2>
          <div class="distribution">
            <div class="donut" @mouseleave="hover = null">
              <svg viewBox="0 0 120 120">
                <circle
                  v-for="(n, i) in counts"
                  v-show="n"
                  :key="i"
                  cx="60"
                  cy="60"
                  r="50"
                  pathLength="100"
                  fill="none"
                  :style="arc(i)"
                  :class="{
                    dim: (hover ?? bucket) !== null && (hover ?? bucket) !== i,
                  }"
                  @mouseenter="hover = i"
                  @click="choose(i)"
                >
                  <title>{{ states[i][0] }} {{ n }}</title>
                </circle>
              </svg>
              <B variant="ghost" @mouseenter="hover = null" @click="metric(3)"
                ><b>{{ hover === null ? ac.length : counts[hover] }}</b
                >{{ hover === null ? "验收总数" : states[hover][0] }}</B
              >
            </div>
            <div class="legend">
              <B
                v-for="([label, c, ic, , tip], i) in states"
                :key="label"
                variant="ghost"
                :style="{ '--tone': c }"
                :title="tip"
                :aria-pressed="bucket === i"
                :class="{ on: bucket === i, zero: !counts[i] }"
                @mouseenter="hover = i"
                @mouseleave="hover = null"
                @click="choose(i)"
                ><i />{{ label }}<b>{{ counts[i] }}</b></B
              >
            </div>
          </div>
        </div>
      </section>
      <section class="panel list">
        <div class="bar">
          <div class="seg">
            <B
              v-for="(name, i) in ['验收项', '规则']"
              :key="name"
              variant="ghost"
              :aria-pressed="fr === !!i"
              @click="dimension(!!i)"
              >{{ name }} <small>{{ i ? scoped.length : ac.length }}</small></B
            >
          </div>
          <div class="search">
            <Search /><Input
              v-model="q"
              placeholder="搜索编号、标题或内容"
              aria-label="搜索条款"
            /><B v-if="q" variant="ghost" @click="q = ''" aria-label="清空搜索"
              ><X
            /></B>
          </div>
          <span class="grow"></span>
          <Pick
            v-model="project"
            label="全部工程"
            :options="unique(rules, 'project')"
          /><Pick
            v-model="spec"
            label="全部 Spec"
            :options="unique(available, 'spec')"
          />
          <Popover
            ><PopoverTrigger as-child
              ><B variant="outline" class="ctrl"
                ><SlidersHorizontal />筛选
                {{
                  filters.length + Number(closed) + Number(inactive) || ""
                }}</B
              ></PopoverTrigger
            >
            <PopoverContent align="end" class="filter"
              ><strong>统计范围</strong
              ><label><Checkbox v-model="closed" />包含已完成 / 已取消</label
              ><label><Checkbox v-model="inactive" />包含停用记录</label
              ><strong>验收来源</strong
              ><Pick
                v-model="source"
                label="全部来源"
                :options="unique(rows, 'source')"
              />
              <label><Checkbox v-model="diff" />存在版本差异</label
              ><label><Checkbox v-model="oq" />受待确认事项影响</label>
              <B variant="outline" @click="reset"
                >清除明细条件</B
              ></PopoverContent
            ></Popover
          >
          <Pick v-model="sort" :options="['异常优先', '编号顺序']"
            ><ArrowDownWideNarrow
          /></Pick>
        </div>
        <div v-if="filters.length || q || closed || inactive" class="chips">
          <B v-if="closed" variant="secondary" @click="closed = false"
            >含终态<X /></B
          ><B v-if="inactive" variant="secondary" @click="inactive = false"
            >含停用<X /></B
          ><B
            v-for="[label, remove] in filters"
            :key="label"
            variant="secondary"
            @click="remove"
            >{{ label }}<X /></B
          ><B
            variant="link"
            @click="
              reset();
              closed = inactive = false;
            "
            >清除条件</B
          ><span class="grow" />命中 {{ results.length }} 条
        </div>
        <div v-if="results.length" class="gridwrap" ref="scroll">
          <table>
            <thead>
              <tr>
                <th>{{ fr ? "规则" : "验收项" }}</th>
                <th>所属规格</th>
                <th>{{ fr ? "验收覆盖" : "关联规则" }}</th>
                <th>{{ fr ? "关联状态" : "验收状态" }}</th>
                <th>{{ fr ? "通过 / 适用" : "来源" }}</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(r, i) in results.slice(0, limit)"
                :key="r.id"
                @click="open(i, $event)"
                tabindex="0"
                @keydown.enter.self="open(i, $event)"
              >
                <td>
                  <div class="name">
                    <B
                      variant="link"
                      @click.stop="open(i, $event, '正文')"
                      title="定位正文"
                      >{{ r.id }}</B>{{ r.title
                    }}<GitCompare v-if="r.diff" class="warn"
                      ><title>存在版本差异</title></GitCompare
                    ><MessageCircleQuestion v-if="r.oq" class="warn"
                      ><title>受待确认事项影响</title></MessageCircleQuestion
                    >
                  </div>
                </td>
                <td :title="r.project">{{ r.spec }}</td>
                <td>
                  <div class="refs">
                    <template v-if="fr"
                      ><B
                        v-for="x in r.links"
                        :key="x.id"
                        :title="x.id + ' ' + state(x)[0]"
                        variant="ghost"
                        @click.stop="
                          open(i, $event);
                          linked = x;
                        "
                        ><i :style="{ '--tone': state(x)[1] }" /></B
                      ><span v-if="!r.links.length">—</span></template
                    >
                    <template v-else
                      ><B
                        variant="ghost"
                        v-for="x in r.links"
                        :key="x.id"
                        @click.stop="
                          open(i, $event);
                          linked = x;
                        "
                        >{{ x.id }}</B
                      ></template
                    >
                  </div>
                </td>
                <td>
                  <span class="status" :style="{ '--tone': state(r)[1] }"
                    ><component :is="state(r)[2]" />{{ state(r)[0] }}</span
                  >
                </td>
                <td>
                  {{
                    fr
                      ? r.missing
                        ? "—"
                        : r.links.filter((x) => x.bucket === 4).length +
                          " / " +
                          r.links.filter((x) => ![6, 7].includes(x.bucket))
                            .length
                      : r.source
                  }}
                </td>
                <td><ChevronRight /></td>
              </tr>
            </tbody>
          </table>
          <B
            v-if="limit < results.length"
            variant="ghost"
            class="more"
            @click="limit += 20"
            >加载更多 <ChevronDown
          /></B>
        </div>
        <div v-else class="empty">
          <Search />
          <h2>没有匹配的{{ fr ? "规则" : "验收项" }}</h2>
          <p>清除关键词和明细条件，保留当前工程和规格范围。</p>
          <B variant="outline" @click="reset">清除明细条件</B>
        </div>
        <footer>
          共 {{ results.length }} 条 · 已加载
          {{ Math.min(limit, results.length) }} 条<span
            class="grow"
          /><LockKeyhole />只读 · 模拟数据
        </footer>
      </section></template
    >
    <section v-else class="panel empty">
      <FolderOpen />
      <h2>当前范围暂无可统计的规格</h2>
      <p>选择有规格的工程，查看规则覆盖和验收状态。</p>
      <B @click="setScene('正常数据')">查看全部工程</B>
    </section>
  </main>
  <Sheet :open="pos >= 0" @update:open="(v) => !v && close()"
    ><SheetContent
      v-if="current"
      class="drawer"
      :style="{ width: drawerWidth + 'px' }"
      :class="{ resizing: drag }"
      @close-auto-focus.prevent="trigger?.focus()"
    >
      <div
        v-if="viewport > 680"
        class="splitter"
        role="separator"
        tabindex="0"
        aria-orientation="vertical"
        aria-label="调整详情宽度"
        :aria-valuemin="minWidth"
        :aria-valuemax="maxWidth"
        :aria-valuenow="drawerWidth"
        title="左右拖动调整宽度，双击恢复自动宽度"
        @pointerdown="startResize"
        @pointermove="resize"
        @lostpointercapture="drag = null"
        @dblclick="preferredWidth = 0"
        @keydown="resizeKey"
      />
      <div class="drawer-body">
        <SheetTitle
          ><B v-if="linked" variant="link" @click="move(0)"
            >返回 {{ results[pos].id }}</B
          ><template v-else>{{ fr ? "规则" : "验收" }}详情</template
          ><span class="grow" /><small
            >{{ pos + 1 }} / {{ results.length }}</small
          ><B
            variant="ghost"
            :disabled="!pos"
            aria-label="上一条"
            @click="move(-1)"
            ><ChevronUp /></B
          ><B
            variant="ghost"
            :disabled="pos === results.length - 1"
            aria-label="下一条"
            @click="move(1)"
            ><ChevronDown /></B
        ></SheetTitle>
        <SheetDescription
          >{{ current.project }} / {{ current.spec }} /
          {{ current.id }}</SheetDescription
        >
        <h1>{{ current.title }}</h1>
        <div>
          <span class="status" :style="{ '--tone': state(current)[1] }"
            ><component :is="state(current)[2]" />{{ state(current)[0] }}</span
          >
          {{ current.source }}
        </div>
        <div class="seg">
          <B
            v-for="tab in ['详情', '正文', '验收依据']"
            variant="ghost"
            :key="tab"
            :aria-pressed="mode === tab"
            @click="mode = tab"
            >{{ tab }}</B
          >
        </div>
        <article v-if="mode === '详情'">
          <p
            v-if="current.reason"
            class="reason"
            :style="{ '--tone': state(current)[1] }"
          >
            {{ current.reason }}
          </p>
          <h3>{{ current.source ? "验收标准" : "业务规则" }}</h3>
          <p>{{ current.detail }}</p>
          <h3>{{ current.source ? "关联规则" : "关联验收项" }}</h3>
          <B
            v-for="x in current.links"
            :key="x.id"
            variant="ghost"
            class="relation"
            @click="linked = x"
            >{{ x.id }}　{{ x.title }}<ChevronRight
          /></B>
          <p v-if="!current.links.length">暂无关联验收项</p>
          <p v-if="current.diff" class="hint">
            正文与采用版本存在差异，请核对原文。
          </p>
          <p v-if="current.oq" class="hint">待确认事项影响此条款的适用范围。</p>
        </article>
        <article v-else-if="mode === '正文'">
          <h3><FileText /> {{ current.spec }} · 正文节选</h3>
          <p class="quote">{{ current.id }}　{{ current.detail }}</p>
        </article>
        <article v-else>
          <h3>验收记录 · 模拟</h3>
          <p
            v-for="x in current.source ? [current] : current.links"
            :key="x.id"
          >
            {{ x.id }} · {{ x.source }} · {{ state(x)[0] }}<br />{{ x.reason }}
          </p>
          <p v-if="current.missing">尚无关联验收记录。</p>
        </article>
        <footer><LockKeyhole />只读 · 模拟数据</footer>
      </div></SheetContent
    ></Sheet
  >
</template>
