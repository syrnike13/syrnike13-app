import { Link } from '@tanstack/react-router'
import type { Channel } from '@syrnike13/api-types'

import { HeadphonesIcon, UsersIcon } from '#/components/icons'
import {
  AvatarNotificationBadge,
  hasNotificationBadge,
  notificationBadgeText,
  UserAvatar,
} from '#/components/user/user-avatar'
import {
  resolveAvatarBadgeLayout,
} from '#/components/user/user-avatar-presence'
import { Avatar, AvatarFallback } from '@syrnike13/ui/primitives/avatar'
import type { CSSVars } from '#/lib/css-vars'
import { useAuth } from '#/features/auth/auth-context'
import { selectChannelNotificationBadge } from '#/features/notifications/notification-selectors'
import { useNotificationPreferences } from '#/features/notifications/notification-preferences'
import {
  getChannelLabel,
  getDmRecipientId,
} from '#/features/sync/channel-label'
import { listVisibleDmRailChannels } from '#/features/sync/selectors'
import { syncStore, useSyncStore } from '#/features/sync/sync-store'
import type { VoiceCallState } from '#/features/sync/voice-types'
import {
  isIncomingVoiceCall,
  isOutgoingVoiceCall,
  isVoiceCallRingingDismissed,
} from '#/features/sync/voice-call-utils'
import { useTranslations } from '@syrnike13/ui/i18n'

import { RailActiveIndicator } from '#/components/layout/rail-icon-button'
import {
  railAvatarClass,
  railIconItemRowClass,
} from '#/components/layout/shell-chrome'
import { cn } from '#/lib/utils'

type PeopleRailVariant = 'desktop' | 'mobile'

function voiceCallMarkerTitleForCall(
  voiceCall: VoiceCallState | undefined,
  dismissedVoiceCallKeys: Record<string, true>,
  currentUserId: string | undefined,
  t: (key: string) => string,
): string | null {
  if (voiceCall?.phase === 'active') {
    return t('activeCall')
  }
  if (
    !isVoiceCallRingingDismissed(voiceCall, dismissedVoiceCallKeys) &&
    isIncomingVoiceCall(voiceCall, currentUserId)
  ) {
    return t('incomingCall')
  }
  if (
    !isVoiceCallRingingDismissed(voiceCall, dismissedVoiceCallKeys) &&
    isOutgoingVoiceCall(voiceCall, currentUserId)
  ) {
    return t('outgoingCall')
  }
  return null
}

export function PeopleRailSection({
  variant,
  activeChannelId,
}: {
  variant: PeopleRailVariant
  activeChannelId?: string
}) {
  const auth = useAuth()
  const people = useSyncStore((s) =>
    listVisibleDmRailChannels(s, auth.user?._id),
  )

  if (people.length === 0) return null

  return (
    <>
      {people.map((channel) => (
        <li key={channel._id} className={railIconItemRowClass}>
          <PeopleRailButton
            channel={channel}
            variant={variant}
            activeChannelId={activeChannelId}
            currentUserId={auth.user?._id}
          />
        </li>
      ))}
    </>
  )
}

function PeopleRailButton({
  channel,
  variant,
  activeChannelId,
  currentUserId,
}: {
  channel: Channel
  variant: PeopleRailVariant
  activeChannelId?: string
  currentUserId?: string
}) {
  const t = useTranslations('layout.voice')
  const tChat = useTranslations('chat')
  const users = useSyncStore((s) => s.users)
  const notificationPreferences = useNotificationPreferences()
  const notificationBadge = useSyncStore((s) =>
    selectChannelNotificationBadge(s, channel, notificationPreferences),
  )
  const callTitle = useSyncStore((s) =>
    voiceCallMarkerTitleForCall(
      s.voiceCalls[channel._id],
      s.dismissedVoiceCallKeys,
      currentUserId,
      t,
    ),
  )

  const active = channel._id === activeChannelId
  const label = getChannelLabel(channel, users, currentUserId, tChat)
  const dmRecipientId = getDmRecipientId(channel, currentUserId)
  const dmUser = dmRecipientId ? users[dmRecipientId] : undefined
  const channelTo = variant === 'mobile' ? '/m/c/$channelId' : '/c/$channelId'
  const title = callTitle ? `${label} — ${callTitle}` : label
  const railNotificationBadge = active ? undefined : notificationBadge
  const railBadge = resolveAvatarBadgeLayout(40, {
    kind: 'count',
    label: railNotificationBadge ? notificationBadgeText(railNotificationBadge) : '',
  })

  return (
    <Link
      to={channelTo}
      params={{ channelId: channel._id }}
      search={{ m: undefined }}
      title={title}
      onClick={() => syncStore.setSelectedServerId(null)}
      className={cn(
        'group relative flex shrink-0 items-center justify-center overflow-visible p-0.5',
        'rounded-full outline-none transition-opacity hover:opacity-90',
        'focus-visible:ring-3 focus-visible:ring-ring/50',
      )}
    >
      <RailActiveIndicator active={active} />
      {dmUser ? (
        <UserAvatar
          user={dmUser}
          className="size-10"
          fallbackClassName="size-10 text-xs"
          showPresence={false}
          notificationBadge={railNotificationBadge}
          animated="never"
        />
      ) : channel.channel_type === 'Group' ? (
        <span
          className="relative shrink-0"
          style={
            {
              '--avatar-badge-size': `${railBadge.sizePx}px`,
              '--avatar-badge-width': `${railBadge.widthPx}px`,
              '--avatar-badge-gap': `${railBadge.gapPx}px`,
              '--avatar-badge-font': `${railBadge.fontPx ?? 0}px`,
            } as CSSVars
          }
        >
          {/* `lg` is the 40px rail avatar size (railAvatarClass). */}
          <Avatar
            size="lg"
            badgeCutout={hasNotificationBadge(railNotificationBadge)}
          >
            <AvatarFallback>
              <UsersIcon aria-hidden="true" className="size-5.5" />
            </AvatarFallback>
          </Avatar>
          {railNotificationBadge ? (
            <AvatarNotificationBadge badge={railNotificationBadge} />
          ) : null}
        </span>
      ) : (
        <span
          className={cn(
            'flex items-center justify-center rounded-full bg-muted text-xs font-semibold uppercase text-muted-foreground',
            railAvatarClass,
          )}
        >
          {label.trim().slice(0, 2) || '??'}
        </span>
      )}
      {callTitle ? (
        <span
          title={callTitle}
          className="absolute -bottom-0.5 -left-0.5 flex size-4.5 items-center justify-center rounded-full bg-success text-primary-foreground"
        >
          <HeadphonesIcon aria-hidden="true" className="size-2.5" />
        </span>
      ) : null}
    </Link>
  )
}
