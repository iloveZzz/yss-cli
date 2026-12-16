// Shared by the editable preview and the authoritative confirmation path.
// A restriction may be tightened. A note or an edit cannot undo it.
export type HandoffPhoneRule = 'mask' | 'omit'

export function phoneRestriction(text: string): HandoffPhoneRule | undefined {
  const decision = text.replace(/[ \t]+/g, '')
  if (/(?:排除|(?:禁止|不得|不再|不)(?:导出|使用|包含|处理))(?:手机|电话)号|(?:手机|电话)号码?(?:不再|禁止|不得|不)(?:导出|使用|处理)/.test(decision)) return 'omit'
  if (/(?:手机|电话)号/.test(decision) && /(?<!不|免|取消|无需|不用|不必|不需要)脱敏|隐藏中间[四4]位|遮蔽|掩码/.test(decision))
    return 'mask'
}

// An edit may tighten a known restriction, but must keep it in the final decision.
export function checkPhoneDecision(source: HandoffPhoneRule | undefined, original: string, edited: string) {
  const before = phoneRestriction(original)
  const required = source === 'omit' || before === 'omit' ? 'omit' : source ?? before
  const rule = phoneRestriction(edited)
  const missing = !!required && (!rule || (required === 'omit' && rule !== 'omit'))
  return { rule, missing }
}

export function conflictsWithPhoneRule(value: string, rule?: HandoffPhoneRule) {
  if (!rule) return false
  // Retain the subject across a change of action, e.g. “手机号，改为明文”.
  const normalized = value.replace(/((?:手机|电话)号码?)\s*[，,]\s*(?=改为|改成|改用)/g, '$1')
  return normalized.split(/[，,。；;！!\n、]|但(?:是)?|然后/u).some(part => {
    const clause = part.replace(/\s+/g, '')
    if (!clause || /(?:禁止|不得|不能|不可|不允许|无需|不要|排除|不再|严禁|不应|不必|不)(?:再|要)?(?:对|将|把|以|按|使用)?(?:明文|原样|完整)?(?:导出|显示|保留|使用|处理|提供|展示|包含|恢复|取消|输出|手机号|电话号|明文)/.test(clause)) return false
    if (/取消脱敏|关闭脱敏|去掉脱敏/.test(clause)) return true
    if (!/(?:手机|电话)号/.test(clause)) return false
    if (/(?:不|不用|不必|不需要|无需)脱敏|明文|未脱敏|原样|完整(?:的)?(?:手机|电话)号|(?:手机|电话)号码?(?:全部|完整)(?:显示|导出|展示)/.test(clause)) return true
    return rule === 'omit' && /导出|显示|保留|使用|处理|提供|展示|包含|恢复|输出|隐藏中间|脱敏/.test(clause)
  })
}
