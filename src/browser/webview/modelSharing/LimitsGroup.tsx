/** Contract: the limits that hold for everyone together, each taking effect at once (F-47). */
import { useId } from 'react'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'

import type { SharerView } from '../../modelShare/sharer/sharerView'
import { PEOPLE_LIMIT_MAX, SPOT_HOLD_MS } from '../../modelShare/sharer/limits'
import { useLocale, useT } from '../i18n'
import { SettingsCard, SettingsRow, SettingsSection } from '../settings/SettingsSubpageLayout'
import { ActFailure, ChoiceSelect, LimitSelect, UseBar } from './parts'
import { clock, day, money } from './sharingFormat'
import { useSharingAct, type ModelSharingConnection } from './useModelSharing'

const DAILY_PRESETS = [5, 10, 25, 50]
const TOTAL_PRESETS = [25, 50, 100, 250]

const numbers = (max: number) => Array.from({ length: max }, (_, index) => ({ value: String(index + 1), label: String(index + 1) }))

export function LimitsGroup({
  sharing,
  on,
  conn,
  now,
  hasModelWithoutDefaultEffort,
}: {
  sharing: SharerView
  on: boolean
  conn: ModelSharingConnection
  now: number
  hasModelWithoutDefaultEffort: boolean
}) {
  const t = useT()
  const locale = useLocale()
  const { act, failed } = useSharingAct(conn, true)
  const effortId = useId()
  const { rules, today, cumulative, people, spotsInUse } = sharing
  const set = (rule: object): void => void act('setRules', rule)
  const showDaily = on && today.used > 0
  return (
    <SettingsSection title={t('modelSharing.limits.title')} className="mt-0" testId="model-sharing-limits">
      <SettingsCard>
        <SettingsRow
          bare
          stacked
          label={t('modelSharing.limits.overall')}
          description={t('modelSharing.limits.overallDescription')}
          control={
            <LimitSelect
              value={rules.totalDailyLimit}
              presets={DAILY_PRESETS}
              amountKey="modelSharing.allowance.amount"
              title={t('modelSharing.limits.overall')}
              customLabel={t('modelSharing.limits.customLabel')}
              onPick={totalDailyLimit => set({ totalDailyLimit })}
              testId="model-sharing-daily"
            />
          }
        >
          {rules.totalDailyLimit > rules.cumulativeLimit ? (
            <p className="text-warning text-xs">
              {t('modelSharing.limits.dailyOverTotal', { limit: money(rules.cumulativeLimit, locale) })}
            </p>
          ) : null}
          {showDaily ? (
            <>
              <UseBar
                used={today.used}
                limit={rules.totalDailyLimit}
                text={t('modelSharing.limits.usedToday', {
                  used: money(today.used, locale),
                  limit: money(rules.totalDailyLimit, locale),
                })}
              />
              <p className="text-muted-foreground text-xs">
                {t('modelSharing.limits.resetsAt', { time: clock(today.resetsAt, locale) })}
              </p>
            </>
          ) : null}
        </SettingsRow>
        <SettingsRow
          bare
          stacked
          label={t('modelSharing.limits.total')}
          description={t('modelSharing.limits.totalDescription')}
          control={
            <LimitSelect
              value={rules.cumulativeLimit}
              presets={TOTAL_PRESETS}
              amountKey="modelSharing.limits.totalAmount"
              title={t('modelSharing.limits.total')}
              customLabel={t('modelSharing.limits.totalCustomLabel')}
              onPick={cumulativeLimit => set({ cumulativeLimit })}
              testId="model-sharing-total"
            />
          }
        >
          {cumulative.used > 0 ? (
            <div className="flex flex-wrap items-center gap-3">
              <div className="min-w-40 flex-1">
                <UseBar
                  used={cumulative.used}
                  limit={rules.cumulativeLimit}
                  text={t('modelSharing.limits.totalUsed', {
                    used: money(cumulative.used, locale),
                    limit: money(rules.cumulativeLimit, locale),
                    date: day(cumulative.since, now, locale),
                  })}
                />
              </div>
              <Button variant="outline" size="sm" onClick={() => void act('restartCumulative')} data-testid="model-sharing-total-restart">
                {t('modelSharing.limits.totalReset')}
              </Button>
            </div>
          ) : null}
        </SettingsRow>
        <SettingsRow
          bare
          stacked
          label={t('modelSharing.limits.effortCap')}
          control={
            <Switch
              checked={rules.effortCapped}
              onCheckedChange={effortCapped => set({ effortCapped })}
              aria-label={t('modelSharing.limits.effortCap')}
              aria-describedby={effortId}
              data-testid="model-sharing-effort-cap"
            />
          }
        >
          <div id={effortId} className="flex flex-col gap-1 text-muted-foreground text-sm">
            <p>{t('modelSharing.limits.effortCapDescription')}</p>
            {hasModelWithoutDefaultEffort ? <p>{t('modelSharing.limits.effortCapNoRecommended')}</p> : null}
          </div>
        </SettingsRow>
        <SettingsRow
          bare
          stacked
          label={t('modelSharing.limits.people')}
          description={t('modelSharing.limits.peopleDescription', { max: PEOPLE_LIMIT_MAX })}
          control={
            <ChoiceSelect
              value={String(rules.peopleLimit)}
              choices={numbers(PEOPLE_LIMIT_MAX)}
              label={t('modelSharing.limits.people')}
              onChange={limit => set({ peopleLimit: Number(limit) })}
              testId="model-sharing-people-limit"
            />
          }
        >
          {people.count > rules.peopleLimit ? (
            <p className="text-warning text-xs">
              {t('modelSharing.limits.peopleOver', { count: people.count, limit: rules.peopleLimit })}
            </p>
          ) : null}
        </SettingsRow>
        <SettingsRow
          bare
          stacked
          label={t('modelSharing.limits.using')}
          description={t('modelSharing.limits.usingDescription', { minutes: SPOT_HOLD_MS / 60_000 })}
          control={
            <ChoiceSelect
              value={String(rules.spotCount)}
              choices={numbers(rules.peopleLimit)}
              label={t('modelSharing.limits.using')}
              onChange={count => set({ spotCount: Number(count) })}
              testId="model-sharing-spots"
            />
          }
        >
          <p className="text-muted-foreground text-xs">
            {t('modelSharing.limits.usingNow', { count: spotsInUse, limit: rules.spotCount })}
          </p>
        </SettingsRow>
      </SettingsCard>
      <ActFailure failed={failed} sharing={sharing} />
      <p className="text-muted-foreground text-xs">{t('modelSharing.limits.estimateNote')}</p>
    </SettingsSection>
  )
}
