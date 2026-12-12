import { detectSystemProfile } from '../electron/main/hardware/SystemProfiler'
import { LhmWmiProvider } from '../electron/main/hardware/providers/LhmWmiProvider'
import { NativeProvider } from '../electron/main/hardware/providers/NativeProvider'

async function main(): Promise<void> {
  const profile = await detectSystemProfile()
  console.log('建议数据源:', profile.recommendedSource)
  console.log('依据:', profile.reason)
  console.log('后端:')
  for (const b of profile.backends) console.log(`  - ${b.id} ${b.available ? '可用' : '不可用'} | ${b.reason}`)
  console.log('提示:')
  for (const h of profile.hints) console.log('  *', h)

  const lhm = new LhmWmiProvider()
  try {
    await lhm.start()
    const snap = await lhm.read()
    console.log('LHM start 成功（意外）', snap.values)
  } catch (error) {
    console.log('LHM start 抛错:', (error as Error).message)
  }

  const native = new NativeProvider()
  await native.start()
  await new Promise((r) => setTimeout(r, 600))
  const s1 = await native.read()
  await new Promise((r) => setTimeout(r, 700))
  const s2 = await native.read()
  console.log('本机系统读数:', s2.values)
  console.log('本机系统指标数:', Object.keys(s2.values).length, '| 首帧:', Object.keys(s1.values).length)
  await native.stop()
}

void main()
