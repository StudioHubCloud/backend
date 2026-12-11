import { TypedConfigService } from '@app/infrastructure/config'
import { DatabaseService, StudioPayoutRuleSelectModel } from '@app/infrastructure/database'
import { RedisCacheService, StudioPayoutRuleCacheKey } from '@app/infrastructure/redis'
import { StudioPayoutRuleTypeEnum } from '@app/libs'
import { Injectable, NotFoundException } from '@nestjs/common'
import { PinoLogger } from 'nestjs-pino'

@Injectable()
export class StudioPayoutRuleService {
  constructor(
    private readonly logger: PinoLogger,
    private readonly databaseService: DatabaseService,
    private readonly configService: TypedConfigService,
    private readonly redisCacheService: RedisCacheService,
  ) {}

  async getStudioPayoutRules() {
    const studioId = this.configService.getStudioId();
    const cacheKey = StudioPayoutRuleCacheKey.allRulesByStudioId(studioId)

    const rulesCached = await this.redisCacheService.get<StudioPayoutRuleSelectModel[]>(cacheKey)

    if (rulesCached) {
      return rulesCached
    }

    const rulesFound = await this.databaseService.drizzle.query.studioPayoutRule.findMany({
      where: (studioPayoutRule, { eq, and }) => and(eq(studioPayoutRule.studioId, studioId), eq(studioPayoutRule.isActive, true)),
    })

    if (rulesFound) {
      this.redisCacheService.set(cacheKey, rulesFound)
    }

    return rulesFound
  }

  async getStaffmemberApplicablePayoutRules(staffMemberId: string) {
    const allRules = await this.getStudioPayoutRules()
    return this.getApplicableRules(allRules || [], staffMemberId)
  }

  private getApplicableRules(allRules: StudioPayoutRuleSelectModel[], staffMemberId: string) {
    // Group rules only price their group's trainings (see getGroupRules), never the trainer's other work
    const studioPayoutRules = allRules.filter((rule) => rule.groupId === null)
    if (!studioPayoutRules?.length) {
      this.logger.warn('No studio payout rules found')
      throw new NotFoundException('No studio payout rules found, cannot calculate staff payout salary')
    }

    // Use staff-specific rules if available, otherwise use general rules
    const trainerSpecificRules = studioPayoutRules.filter((rule) => rule.staffMemberId === staffMemberId)
    const applicableRules = trainerSpecificRules.length > 0 ? trainerSpecificRules : studioPayoutRules

    const fixedRule = applicableRules.find((rule) => rule.type === StudioPayoutRuleTypeEnum.FIXED)
    const perSignUpRule = applicableRules.find((rule) => rule.type === StudioPayoutRuleTypeEnum.PER_SIGNUP)

    // Share of an individual session's price; only required when the staff member has individual sessions
    const percentageRule = applicableRules.find((rule) => rule.type === StudioPayoutRuleTypeEnum.PERCENTAGE)
    // Optional: + amount when group trainings averaged min_signups+ confirmed people in the period
    const bonusRule = applicableRules.find((rule) => rule.type === StudioPayoutRuleTypeEnum.BONUS)

    if (!fixedRule || !perSignUpRule) {
      this.logger.warn('Missing required payout rules for staff member')
      throw new NotFoundException('No applicable payout rules found for staff member, cannot calculate staff payout salary')
    }

    return { fixedRule, perSignUpRule, percentageRule, bonusRule }
  }

  /**
   * Groups with their own FIXED + PER_SIGNUP pair (group_id set), keyed by group id: their trainings are paid by it
   * instead of the trainer's rules. A group with only one of the two rules is ignored (falls back to the trainer's).
   */
  async getGroupPayoutRules() {
    const groupRules = (await this.getStudioPayoutRules()).filter((rule) => rule.groupId !== null)
    const rulesByGroupId = new Map<number, { fixedRule: StudioPayoutRuleSelectModel; perSignUpRule: StudioPayoutRuleSelectModel }>()

    for (const groupId of new Set(groupRules.map((rule) => rule.groupId as number))) {
      const rules = groupRules.filter((rule) => rule.groupId === groupId)
      const fixedRule = rules.find((rule) => rule.type === StudioPayoutRuleTypeEnum.FIXED)
      const perSignUpRule = rules.find((rule) => rule.type === StudioPayoutRuleTypeEnum.PER_SIGNUP)
      if (fixedRule && perSignUpRule) {
        rulesByGroupId.set(groupId, { fixedRule, perSignUpRule })
      } else {
        this.logger.warn(`Group ${groupId} payout rules need both FIXED and PER_SIGNUP, using the trainer's rules`)
      }
    }

    return rulesByGroupId
  }
}
