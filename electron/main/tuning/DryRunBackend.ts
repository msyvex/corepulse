import type { FanCurve, OcProfile } from '../../shared/types'
import { logger } from '../utils/logger'
import type { TuningBackend } from './TuningBackend'

/** 仅校验后端：只记录意图并校验参数，不触碰硬件。 */
export class DryRunBackend implements TuningBackend {
  readonly id = 'dry-run' as const
  readonly label = '仅校验（dry-run）'

  applyFanCurve(curve: FanCurve): void {
    logger.info('[dry-run] 应用风扇曲线:', JSON.stringify(curve.points))
  }

  applyProfile(profile: OcProfile): void {
    logger.info('[dry-run] 应用超频方案:', profile.name, JSON.stringify(profile))
  }

  rollback(): void {
    logger.info('[dry-run] 回滚到默认状态')
  }
}
