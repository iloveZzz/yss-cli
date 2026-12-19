import { scaffoldRequest } from '../../../../protocol/contracts/bot-scaffold.js'
import { randomUUID } from 'node:crypto'
import type { MatterCheck, MatterScope } from '../../../../protocol/contracts/bot-matter.js'
import type { MatterRecord } from '../../infrastructure/bot-cognition-repositories.js'
import { explicitReadOnly, instructionText, phasedRepair, possibleUpgrade, requiresRepair } from './matter-selection.js'

export function addCheck(m: MatterRecord, expected: string, purpose?: MatterCheck['purpose']) {
  if (m.specSource || m.checks.some(c => c.expected === expected || (purpose && c.purpose === purpose))) return
  m.checks.push({ id: randomUUID(), expected, purpose, status: 'pending', evidenceId: null, reason: null })
}

export function repairScope(s: MatterScope) {
  return s.purpose === 'repair' || (!s.purpose && /修复|修正|修好|修补/.test(s.impact))
}

function retire(m: MatterRecord, at: string, reason: string, all: boolean) {
  for (const s of m.scopes) {
    if (s.withdrawnAt || (!all && repairScope(s))) continue
    s.status = s.status === 'approved' ? 'revoked' : 'rejected'
    s.decidedAt ??= at
    s.withdrawnAt = at
    s.withdrawal = reason
  }
}

export function upgrade(m: MatterRecord, text: string, at: string, phased = false) {
  if (m.needsRepair && m.objective === 'conflict') retire(m, at, '解除只读后重新申请', true)
  if (!m.needsRepair || phased) {
    if (m.signoff === 'automatic' && m.goal !== text) m.signoff = 'default'
    retire(m, at, '目标升级，旧许可不适用于本次修复', phased)
    m.repairFiles = []
  }
  if (m.goal !== text) {
    m.originalGoal ??= m.goal
    m.goal += '；' + text
  }
  m.proposedGoal = undefined
  m.objective = phased ? 'phased' : 'repair'
  m.readOnly = phased
  m.needsRepair = true
  if (phased) addCheck(m, '定位故障原因并提出修复方案', 'diagnosis')
  const feature = !!scaffoldRequest(text) || /实现|开发|落地|\bimplement\b/i.test(text) && !/修复|缺陷|故障|复现|修正|\b(?:fix|bug)\b/i.test(text)
  if (scaffoldRequest(text)) {
    addCheck(m, '核对各端生成的工程目录和实际文件，保留既有文件', 'repair')
    addCheck(m, '核对各端可运行的构建或启动结果及未验证部分', 'retest')
  } else {
    addCheck(m, feature ? '核对目标功能的实现及实际修改范围' : '完成目标缺陷的实际修复并核对修改范围', 'repair')
    addCheck(m, feature ? '按需求验收条件验证功能结果' : '按原复现步骤复验修复结果', 'retest')
  }
  m.history.push({ at, action: 'upgrade', message: (feature ? '追加实现和验证要求。' : '保留有效定位证据，追加修复和复验要求。') + text })
}

export function evolve(m: MatterRecord, prompt: string, at: string) {
  const text = instructionText(prompt)
  if ((m.needsRepair || m.objective === 'conflict') && /只要原因|不修了|取消修复|只需定位/.test(text)) {
    if (m.objective === 'conflict') return
    m.objective = 'narrowing'
    m.proposedGoal = text
  } else if (!m.needsRepair && !m.proposedGoal && possibleUpgrade(text)) {
    m.proposedGoal = text
    m.objective = 'clarifying'
  } else if (requiresRepair(text)) {
    if (m.readOnly && m.objective !== 'phased') {
      m.objective = 'conflict'
      m.proposedGoal = text
    } else if (!m.needsRepair || phasedRepair(text)) upgrade(m, text, at, phasedRepair(text))
    else if (/复验|再验|重测/.test(text)) requestRetest(m, text)
  } else if (explicitReadOnly(text)) {
    m.readOnly = true
    retire(m, at, '用户限定只读', true)
    if (m.needsRepair) {
      m.proposedGoal = '解除只读限制后继续原修复'
      m.objective = 'conflict'
    }
  } else if (/复验|再验|重测/.test(text)) requestRetest(m, text)
  if (m.proposedGoal) m.history.push({ at, action: 'proposal', message: '待用户决定：' + text })
}

function requestRetest(m: MatterRecord, text: string) {
  if (m.specSource) {
    for (const check of m.checks.filter(c => c.evidenceId)) {
      check.status = 'returned'
      check.reason = '用户要求按确认版重新复验。'
    }
    return
  }
  const previous = m.checks.find(c => c.purpose === 'retest')
  if (!previous) addCheck(m, '按追加要求复验：' + text, 'retest')
  else if (previous.evidenceId) {
    previous.status = 'returned'
    previous.reason = '用户要求重新复验。'
  }
}

export function narrow(m: MatterRecord, at: string) {
  m.originalGoal ??= m.goal
  const removed = m.checks.filter(c => c.purpose === 'repair' || c.purpose === 'retest' || /修复|修好|复验|回归/.test(c.expected))
  m.checks = m.checks.filter(c => !removed.includes(c))
  if (!m.checks.some(c => /定位|原因|查因|根因|排查/.test(c.expected))) addCheck(m, '定位并说明故障原因', 'diagnosis')
  retire(m, at, '已确认仅保留定位目标', true)
  m.history.push({ at, action: 'narrowGoal', message: '原目标：' + m.goal + '。取消要求：' + removed.map(c => c.expected).join('、') })
  m.goal = '仅定位原因：' + m.originalGoal
  m.needsRepair = false
  m.objective = 'diagnosis'
  m.proposedGoal = undefined
  m.readOnly = true
}
