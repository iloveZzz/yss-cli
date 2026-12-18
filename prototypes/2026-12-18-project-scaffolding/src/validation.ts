// Mirrors the visible CLI 4.4.0 scaffold constraints. No filesystem checks in this prototype.
const reserved = new Set(
  (
    'class interface package public private protected abstract final static void int long short byte char float double boolean new return null true false ' +
    'if else switch case default try catch finally throws throw import this super extends implements enum assert synchronized volatile transient native ' +
    'strictfp const goto do while for break continue instanceof record sealed permits yield var'
  ).split(' '),
)

export const projectKey = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/
export const coordinate = /^[a-zA-Z0-9_.-]{1,256}$/
export const validVersion = (value: string) =>
  coordinate.test(value) && /^\d+\.\d+\.\d+(-[a-zA-Z0-9].*)?$/.test(value)
export const validPackage = (value: string) =>
  value.length <= 256 && value.split('.').every((s) => /^[a-z][a-z0-9]*$/.test(s) && !reserved.has(s))
export const normalized = (path: string) => path.trim().replace(/\/+$/, '')
export function pathError(value: string) {
  const path = normalized(value)
  if (
    !path.startsWith('/') ||
    path.length > 4096 ||
    path
      .split('/')
      .slice(1)
      .some((part) => !part.trim() || part === '.' || part === '..')
  )
    return '请填写完整的工程绝对路径，不使用相对目录。'
  return ''
}
