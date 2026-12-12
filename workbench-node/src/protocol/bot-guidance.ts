/** One unambiguous @member, or keep the active assistant when no one is named. */
export function guideRecipient(
  text: string,
  members: readonly { id: string; name: string }[],
  activeId: string,
  selectedId?: string,
): string | null {
  const targets = new Set<string>()
  if (selectedId) targets.add(selectedId)
  // Allow “交给@成员” without treating email addresses as assignments.
  for (const match of text.matchAll(/(?<![A-Za-z0-9._%+-])@/gu)) {
    const rest = text.slice(match.index + 1)
    const candidates = members.flatMap(({ id, name }) =>
      [id, name.trim()].filter(token => token && rest.startsWith(token) &&
        !/^[\p{L}\p{N}\p{M}_-]/u.test(rest.slice(token.length)))
        .map(token => ({ id, length: token.length })))
    if (!candidates.length) return null
    const longest = Math.max(...candidates.map(item => item.length))
    for (const candidate of candidates) if (candidate.length === longest) targets.add(candidate.id)
  }
  if (targets.size > 1) return null
  const target = targets.values().next().value ?? activeId
  return members.some(member => member.id === target) ? target : null
}
