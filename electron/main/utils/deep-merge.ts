/** 深度合并配置：对象递归合并，数组与其他类型直接以 patch 为准 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return patch as T
  }
  if (!base || typeof base !== 'object' || Array.isArray(base)) {
    return patch as T
  }
  const result: Record<string, unknown> = { ...(base as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
    if (value === undefined) continue
    const existing = result[key]
    result[key] =
      value && typeof value === 'object' && !Array.isArray(value) && existing && typeof existing === 'object' && !Array.isArray(existing)
        ? deepMerge(existing, value)
        : value
  }
  return result as T
}

export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
