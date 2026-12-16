import {
  CircleX,
  ArrowLeftRight,
  Clock3,
  FileQuestion,
  CheckCircle2,
  CloudOff,
  FilePlus2,
  CircleMinus,
  CircleDashed,
} from "@lucide/vue";
export const states = [
  [
    "失败 / 退回",
    "#e35156",
    CircleX,
    3,
    "实际结果与预期不符，需回到验收记录核对。",
  ],
  [
    "归属待核",
    "#d77928",
    ArrowLeftRight,
    2,
    "当前证据与条款版本的对应关系需要核对。",
  ],
  ["待签 / 复核", "#d49a16", Clock3, 8, "已有实测记录，等待签收或复核。"],
  ["待补证", "#5379e9", FileQuestion, 4, "缺少可复核的实测记录。"],
  ["已通过", "#1da881", CheckCircle2, 82, "验收结果已通过。"],
  ["离线待核", "#9171d6", CloudOff, 4, "团队离线，恢复连接后核对。"],
  ["正文新增", "#459fc5", FilePlus2, 5, "该条款尚未纳入本轮采用版本。"],
  ["已排除", "#8492aa", CircleMinus, 5, "该条款已获授权排除。"],
  ["无实测", "#adb8cb", CircleDashed, 7, "尚无实测来源。"],
];
const groups = [
  [
    "客户中心",
    "联系人管理",
    "手机号重复校验",
    "新增联系人",
    "联系人归属变更",
    "批量导入",
    "历史记录查询",
  ],
  [
    "客户中心",
    "客户分配",
    "客户分配范围",
    "公海领取",
    "分配结果通知",
    "批量转移",
    "退回原因记录",
  ],
  [
    "服务中心",
    "跟进管理",
    "跟进记录保存",
    "下次跟进提醒",
    "附件上传",
    "跟进标签",
    "跟进时间校验",
  ],
  [
    "服务中心",
    "患者旅程",
    "旅程节点切换",
    "患者入组",
    "随访计划",
    "节点超时提醒",
    "旅程归档",
  ],
];
const number = (prefix, i) => prefix + "-" + String(i + 1).padStart(3, "0");
const aspects = [
  "正常提交",
  "异常提示",
  "权限校验",
  "重复操作",
  "数据回显",
  "历史追溯",
];
const expected = [
  "提交后，列表显示最新数据。",
  "输入不符合规则时，指出具体字段并保留已填内容。",
  "未授权成员无法执行该操作。",
  "连续提交两次只生成一条记录。",
  "重新打开页面时，显示上次保存的内容。",
  "操作记录包含时间、操作人和变更内容。",
];
const sequence = states.flatMap((s, i) => Array(s[3]).fill(i));
export const rules = groups.flatMap(([project, spec, ...topics], g) =>
  topics.flatMap((topic, t) =>
    ["业务规则", "操作权限", "异常处理"].map((type, k) => {
      const i = g * 15 + t * 3 + k;
      return {
        id: number("FR", i),
        project,
        spec,
        topic,
        title: topic + " · " + type,
        oq: i % 11 === 2,
        missing: i % 15 === 14,
        links: [],
        detail: topic + "应满足" + type + "要求，" + expected[[0, 2, 1][k]],
      };
    }),
  ),
);
export const rows = Array.from({ length: 120 }, (_, i) => {
  const g = i % 4,
    t = Math.floor(i / 4) % 5,
    a = Math.floor(i / 20),
    j = g * 15 + t * 3;
  const rule =
    rules[
      j + ([0, 2, 1, 0, 1, 2][a] === 2 && t === 4 ? 0 : [0, 2, 1, 0, 1, 2][a])
    ];
  const links = [rule, ...(a === 0 ? [rules[j + 1]] : [])];
  const bucket = sequence[(i * 47) % 120];
  const row = {
    id: number("AC", i),
    project: rule.project,
    spec: rule.spec,
    title: rule.topic + " · " + aspects[a],
    detail:
      i === 0
        ? "输入已有联系人的手机号并保存时，应提示号码重复，并阻止创建第二条联系人记录。"
        : rule.topic + "时，" + expected[a],
    links,
    bucket,
    source: [
      "团队轮次",
      "团队轮次",
      "本地归档",
      "Bot 实测",
      "团队轮次",
      "团队轮次",
      "正文",
      "团队轮次",
      "无来源",
    ][bucket],
    oq: links.some((r) => r.oq),
    diff: bucket === 6 || bucket === 1 || i % 13 === 0,
    reason:
      bucket === 0
        ? [
            "重复号码仍可保存，列表中出现两条相同联系人。",
            "实际结果与验收条件不一致。",
            "回归验证未通过。",
          ][i % 3]
        : states[bucket][4],
  };
  links.forEach((r) => r.links.push(row));
  return row;
});
export const rank = [0, 1, 2, 3, 8, 4, 5, 7, 6];
for (const r of rules) {
  r.bucket = r.missing
    ? -1
    : r.links.slice().sort((a, b) => rank[a.bucket] - rank[b.bucket])[0].bucket;
  r.diff = r.links.some((x) => x.diff);
}
