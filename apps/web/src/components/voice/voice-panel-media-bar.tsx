import { useState, type ReactNode } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { Effect } from 'effect'
import { useTranslations } from '@syrnike13/ui/i18n'
import {
  ActivityIcon,
  MonitorUpIcon,
  MonitorXIcon,
  SoundboardIcon,
  VideoIcon,
  VideoOffIcon,
} from '#/components/icons'

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@syrnike13/ui/primitives/popover'
import { Spinner } from '@syrnike13/ui/primitives/spinner'
import { TooltipProvider } from '@syrnike13/ui/primitives/tooltip'
import { VoiceControlTooltip } from '#/components/voice/voice-control-tooltip'
import { CameraDevicePickerAnchor } from '#/components/voice/voice-camera-split-control'
import {
  effectsSummaryLabel,
  isEffectsChainActive,
  VoiceEffectsQuickMenuContent,
} from '#/components/voice/voice-effects-quick-menu'
import { useAudioEffects } from '#/features/voice/use-audio-effects'
import { useVoiceMedia } from '#/features/voice/voice-media-context'
import { useVoiceSession } from '#/features/voice/voice-session-context'
import { useVoiceStage } from '#/features/voice/voice-stage-context'
import { voiceMediaControlState } from '#/features/voice/voice-media-availability'
import { isActivityStageItemId } from '#/features/activities/activity-stage'
import { useActivityInstance } from '#/features/activities/use-activities'
import { canUseActivities } from '#/features/authorization/authorization'
import { useSyncStore } from '#/features/sync/sync-store'
import { uiFeatureFlags } from '#/lib/ui-feature-flags'
import { useAppRoutePrefix } from '#/features/navigation/route-prefix'
import { cn } from '#/lib/utils'

const panelMediaButtonBaseClass =
  'relative flex h-8 w-full items-center justify-center rounded-md border text-secondary-foreground transition-colors'

const panelMediaButtonDisabledClass = 'cursor-not-allowed opacity-45'

const panelMediaButtonIdleClass =
  'border-secondary-foreground/5 bg-secondary-foreground/8 hover:border-secondary-foreground/5 hover:bg-secondary-foreground/12'

const panelMediaButtonActiveClass =
  'border-success/5 bg-success/20 hover:border-success/5 hover:bg-success/30'

const panelMediaButtonSoonClass =
  'cursor-not-allowed border-dashed border-secondary-foreground/5 bg-secondary-foreground/4 text-secondary-foreground/35'

function PanelMediaButton({
  title,
  active,
  disabled,
  onClick,
  children,
}: {
  title: string
  active?: boolean
  disabled?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  return (
    <VoiceControlTooltip title={title} wrapperClassName="flex min-w-0 flex-1">
      {/* eslint-disable-next-line design/no-lookalike -- voice panel media bar keeps its own segmented look */}
      <button
        type="button"
        aria-label={title}
        aria-pressed={active}
        aria-disabled={disabled}
        onClick={disabled ? undefined : onClick}
        className={cn(
          panelMediaButtonBaseClass,
          active ? panelMediaButtonActiveClass : panelMediaButtonIdleClass,
          disabled && panelMediaButtonDisabledClass,
        )}
      >
        {children}
      </button>
    </VoiceControlTooltip>
  )
}

function PanelMediaButtonSoon({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  const t = useTranslations('voice')

  return (
    <VoiceControlTooltip
      title={title}
      wrapperClassName="flex min-w-0 flex-1"
      content={
        <>
          <p className="font-medium">{title}</p>
          <p className="text-xs text-muted-foreground">{t('actions.soon')}</p>
        </>
      }
      contentClassName="text-center"
    >
      {/* eslint-disable-next-line design/no-lookalike -- voice panel media bar keeps its own segmented look */}
      <button
        type="button"
        aria-label={title}
        aria-disabled
        className={cn(panelMediaButtonBaseClass, panelMediaButtonSoonClass)}
      >
        {children}
      </button>
    </VoiceControlTooltip>
  )
}

function PanelMediaEffectsButton() {
  const t = useTranslations('voice')
  const effects = useAudioEffects({ pollStats: false, loadCatalog: false })
  const [open, setOpen] = useState(false)

  if (!uiFeatureFlags.microphoneEffects || !effects.available) {
    return (
      <PanelMediaButtonSoon title={t('actions.soundboard')}>
        <SoundboardIcon className="size-4.5" />
      </PanelMediaButtonSoon>
    )
  }

  const active = isEffectsChainActive(effects.state)
  const title = `${t('actions.effects')} (${effectsSummaryLabel(effects.state, t)})`

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <VoiceControlTooltip title={title} wrapperClassName="flex min-w-0 flex-1">
        <PopoverTrigger
          render={
            <button
              type="button"
              aria-label={t('actions.effects')}
              aria-pressed={active}
              className={cn(
                panelMediaButtonBaseClass,
                active
                  ? panelMediaButtonActiveClass
                  : panelMediaButtonIdleClass,
              )}
            />
          }
        >
          <SoundboardIcon className="size-4.5" />
        </PopoverTrigger>
      </VoiceControlTooltip>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={8}
        className="w-72"
      >
        <VoiceEffectsQuickMenuContent
          state={effects.state}
          onSetBypassed={effects.setBypassed}
          onUpdateSlot={effects.updateSlot}
          onOpenEditor={effects.openEditor}
          onApplyPreset={effects.applyPreset}
          onSavePreset={effects.savePreset}
          allowSavePreset
          onClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  )
}

export function VoicePanelMediaBar() {
  const t = useTranslations('voice')
  const navigate = useNavigate()
  const routePrefix = useAppRoutePrefix()
  const voiceSession = useVoiceSession()
  const voiceMedia = useVoiceMedia()
  const voiceStage = useVoiceStage()
  const connecting = voiceSession.status === 'connecting'
  const activityRunning =
    useActivityInstance(voiceSession.channelId) !== null
  // Subscribes to authorization snapshot changes for the voice channel.
  const activitiesAllowed = useSyncStore(() =>
    canUseActivities(voiceSession.channelId ?? undefined),
  )
  // A camera whose device failed keeps its "on" intent: the button turns it off.
  const cameraOn = voiceMedia.cameraEnabled || voiceMedia.cameraDeviceFailed
  const sharingScreen = voiceMedia.screenShareEnabled
  const screenShareStarting = voiceMedia.screenShareStarting
  const cameraControl = voiceMediaControlState({
    availability: voiceMedia.mediaAvailability.camera,
    active: cameraOn,
    connecting,
    activeTitle: t('actions.stopCamera'),
    inactiveTitle: t('actions.startCamera'),
  })
  const screenShareControl = voiceMediaControlState({
    availability: voiceMedia.mediaAvailability.screenShare,
    active: sharingScreen,
    connecting,
    busy: screenShareStarting,
    activeTitle: t('actions.stopScreenShare'),
    inactiveTitle: t('actions.startScreenShare'),
    busyTitle: t('actions.screenShareStarting'),
  })

  return (
    <TooltipProvider delay={300}>
      <div className="flex gap-1.5 px-2 pt-1 pb-2">
        <CameraDevicePickerAnchor className="flex min-w-0 flex-1">
          <PanelMediaButton
            title={cameraControl.title}
            active={cameraOn}
            disabled={cameraControl.disabled}
            onClick={voiceMedia.toggleCamera}
          >
            {cameraOn ? (
              <VideoIcon className="size-4.5" />
            ) : (
              <VideoOffIcon className="size-4.5" />
            )}
          </PanelMediaButton>
        </CameraDevicePickerAnchor>

        <PanelMediaButton
          title={screenShareControl.title}
          active={sharingScreen || screenShareStarting}
          disabled={screenShareControl.disabled}
          onClick={voiceMedia.toggleScreenShare}
        >
          {screenShareStarting ? (
            <Spinner className="size-4.5" />
          ) : sharingScreen ? (
            <MonitorXIcon className="size-4.5" />
          ) : (
            <MonitorUpIcon className="size-4.5" />
          )}
        </PanelMediaButton>

        {uiFeatureFlags.channelActivities ? (
          <PanelMediaButton
            title={
              activityRunning || activitiesAllowed
                ? t('actions.activities')
                : t('actions.activitiesNoPermission')
            }
            active={
              voiceStage.activityLauncherOpen ||
              isActivityStageItemId(voiceStage.focusedMediaId)
            }
            disabled={
              voiceSession.status !== 'connected' ||
              (!activityRunning && !activitiesAllowed)
            }
            onClick={() => {
              if (voiceStage.activityLauncherOpen) {
                voiceStage.setActivityLauncherOpen(false)
                return
              }
              const channelId = voiceSession.channelId
              if (!channelId) return
              Effect.runFork(
                Effect.tryPromise({
                  try: () =>
                    navigate({
                      to:
                        routePrefix === '/m'
                          ? '/m/c/$channelId'
                          : '/c/$channelId',
                      params: { channelId },
                      search: { m: undefined },
                    }),
                  catch: (cause) => cause,
                }).pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      voiceStage.setActivityLauncherOpen(true)
                    }),
                  ),
                  Effect.ignore,
                ),
              )
            }}
          >
            <ActivityIcon className="size-4.5" />
          </PanelMediaButton>
        ) : null}

        <PanelMediaEffectsButton />
      </div>
    </TooltipProvider>
  )
}
