import { useMatch, useRouterState } from '@tanstack/react-router'
import { useTranslations } from '@syrnike13/ui/i18n'
import {
  HashIcon,
  HomeIcon,
  MonitorUpIcon,
  Volume2BoldIcon,
} from '#/components/icons'
import type { Server, User } from '@syrnike13/api-types'
import { useState, type ReactNode } from 'react'

import { NotificationBadge } from '#/components/notifications/notification-badge'
import { ScrollArea } from '@syrnike13/ui/primitives/scroll-area'
import { Squircle } from '@syrnike13/ui/primitives/squircle'
import { CreateServerDialog } from '#/components/servers/create-server-dialog'
import { PeopleRailSection } from '#/components/layout/people-rail-section'
import { RailIconButton } from '#/components/layout/rail-icon-button'
import { useAuth } from '#/features/auth/auth-context'
import {
  selectHomeNotificationBadge,
  selectServerNotificationBadge,
} from '#/features/notifications/notification-selectors'
import { useNotificationPreferences } from '#/features/notifications/notification-preferences'
import { listServerChannels, listServers } from '#/features/sync/selectors'
import { syncStore, useSyncStore } from '#/features/sync/sync-store'
import { selectedServerIdForChannel } from '#/features/navigation/channel-server-context'
import { USER_PANEL_RESERVE_PX } from '#/components/layout/left-sidebar-stack'
import {
  railColumnInsetClass,
  railGlyphClass,
  railIconClass,
  railIconItemRowClass,
  railIconSquircleProps,
  railSeparatorClass,
  railServerScrollContentClass,
  shellNavSurface,
} from '#/components/layout/shell-chrome'
import type { CSSVars } from '#/lib/css-vars'
import { cn } from '#/lib/utils'
import { useMediaQuery } from '#/hooks/use-media-query'
import { UserAvatar } from '#/components/user/user-avatar'
import {
  ServerAvatar,
  type ServerActivityKind,
} from '#/components/servers/server-avatar'
import { getChannelVoiceParticipants } from '#/features/sync/voice-selectors'
import type { UserVoiceState } from '#/features/sync/voice-types'
import { isServerVoiceChannel } from '#/lib/channel-voice'

type ServerRailVariant = 'desktop' | 'mobile'
const MAX_TOOLTIP_AVATARS = 6

function ServerRailTooltipAvatarRow({
  kind,
  label,
  icon,
  participants,
  users,
  currentUser,
}: {
  kind: 'voice' | 'screen-share'
  label: string
  icon: ReactNode
  participants: readonly UserVoiceState[]
  users: Record<string, User | undefined>
  currentUser?: User | null
}) {
  const t = useTranslations('layout.rail')
  if (participants.length === 0) return null

  const visibleParticipants = participants.slice(0, MAX_TOOLTIP_AVATARS)
  const hiddenCount = participants.length - visibleParticipants.length

  return (
    <div
      data-slot="server-rail-tooltip-row"
      data-kind={kind}
      className="flex items-center gap-1.5"
      aria-label={label}
    >
      <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <ul className="flex -space-x-2.5">
        {visibleParticipants.map((participant) => {
          const user =
            users[participant.id] ??
            (participant.id === currentUser?._id
              ? (currentUser ?? undefined)
              : undefined)
          const name = user?.display_name ?? user?.username ?? participant.id

          return (
            <li key={participant.id} title={name}>
              <UserAvatar
                user={user}
                className="size-7 ring-2 ring-popover"
                fallbackClassName="size-7 text-xs"
                showPresence={false}
                animated="never"
              />
            </li>
          )
        })}
        {hiddenCount > 0 ? (
          <li
            aria-label={t('more', { count: hiddenCount })}
            className="relative flex size-7 items-center justify-center rounded-full bg-muted text-xs font-black text-muted-foreground ring-2 ring-popover"
          >
            +{hiddenCount}
          </li>
        ) : null}
      </ul>
    </div>
  )
}

function ServerRailTooltip({
  serverName,
  participants,
  users,
  currentUser,
}: {
  serverName: string
  participants: readonly UserVoiceState[]
  users: Record<string, User | undefined>
  currentUser?: User | null
}) {
  const t = useTranslations('layout.serverTooltip')
  const voiceParticipants = participants.filter(
    (participant) => !participant.screensharing,
  )
  const screenSharingParticipants = participants.filter(
    (participant) => participant.screensharing,
  )

  return (
    <div className="w-max max-w-52 space-y-2">
      <div className="truncate text-sm font-semibold">{serverName}</div>
      <ServerRailTooltipAvatarRow
        kind="voice"
        label={t('voiceParticipants')}
        icon={<Volume2BoldIcon aria-hidden="true" className="size-4" />}
        participants={voiceParticipants}
        users={users}
        currentUser={currentUser}
      />
      <ServerRailTooltipAvatarRow
        kind="screen-share"
        label={t('screenSharing')}
        icon={<MonitorUpIcon aria-hidden="true" className="size-4" />}
        participants={screenSharingParticipants}
        users={users}
        currentUser={currentUser}
      />
    </div>
  )
}

/**
 * Рельс серверов.
 *
 * `variant`:
 *  - `desktop` — клик по серверу ведёт в первый канал (`/c/$id`);
 *    активность определяется контекстным сервером активного канала.
 *  - `mobile` — клик по серверу ведёт на `/m` + устанавливает `selectedServerId`;
 *    активность определяется `selectedServerId` из syncStore.
 *
 * Различие только в навигации и формуле «активности», вёрстка общая.
 */
export function ServerRail({
  variant,
  reserveUserPanelSpace = true,
  userPanelReservePx = USER_PANEL_RESERVE_PX,
}: {
  variant: ServerRailVariant
  reserveUserPanelSpace?: boolean
  userPanelReservePx?: number
}) {
  const t = useTranslations('layout.rail')
  const auth = useAuth()
  const ready = useSyncStore((s) => s.ready)
  const servers = useSyncStore(listServers)
  const homeBadge = useSyncStore((s) =>
    selectHomeNotificationBadge(s, auth.user?._id),
  )

  const homeRouteId = variant === 'mobile' ? '/m/' : '/_app/'
  const channelRouteId =
    variant === 'mobile' ? '/m/c/$channelId' : '/_app/c/$channelId'
  const homeTo = variant === 'mobile' ? '/m' : '/'

  const homeMatch = useMatch({ from: homeRouteId, shouldThrow: false })
  const channelMatch = useMatch({ from: channelRouteId, shouldThrow: false })
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const feedbackPath = variant === 'mobile' ? '/m/feedback' : '/feedback'
  const isFeedbackPath =
    pathname === feedbackPath || pathname.startsWith(`${feedbackPath}/`)
  const activeChannelId =
    channelMatch && 'params' in channelMatch
      ? channelMatch.params.channelId
      : undefined
  const selectedServerId = useSyncStore((s) => s.selectedServerId)
  const prefersReducedMotion = useMediaQuery(
    '(prefers-reduced-motion: reduce)',
  )

  const homeActive =
    Boolean(homeMatch || isFeedbackPath) &&
    !channelMatch &&
    (variant === 'desktop' || !selectedServerId)

  const railBottomReserveStyle = reserveUserPanelSpace
    ? ({
        '--rail-bottom-reserve': `${userPanelReservePx}px`,
      } as CSSVars)
    : undefined

  if (!ready) {
    return (
        <div
          className={cn(
            'flex h-full w-18 shrink-0 flex-col items-center',
            reserveUserPanelSpace
              ? 'pb-(--rail-bottom-reserve)'
              : 'pb-3',
            shellNavSurface,
          )}
          style={railBottomReserveStyle}
        >
          <Squircle
            {...railIconSquircleProps}
            className={cn('size-10', 'animate-pulse bg-muted')}
          />
        </div>
    )
  }

  return (
    <nav
      aria-label={t('servers')}
      className={cn(
        'flex h-full w-18 shrink-0 flex-col',
        reserveUserPanelSpace ? 'pb-(--rail-bottom-reserve)' : 'pb-3',
        shellNavSurface,
      )}
      style={railBottomReserveStyle}
    >
      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col items-center gap-2',
          railColumnInsetClass,
        )}
      >
        <ul className="flex w-full flex-col items-center gap-2">
          <RailIconButton
            active={homeActive}
            title={t('home')}
            to={homeTo}
            search={{ tab: 'online' }}
            onClick={() => syncStore.setSelectedServerId(null)}
          >
            <span className="relative flex size-full items-center justify-center">
              <HomeIcon className={railGlyphClass} />
              <NotificationBadge
                badge={homeBadge}
                className="absolute -top-1 -right-1"
              />
            </span>
          </RailIconButton>

          <PeopleRailSection
            variant={variant}
            activeChannelId={activeChannelId}
          />
        </ul>

        <div aria-hidden="true" className={railSeparatorClass} />

        <ScrollArea
          className={cn('min-h-0 flex-1', '-ml-1 w-rail-overflow')}
        >
          <ul
            className={cn(
              'flex flex-col items-center gap-2',
              railServerScrollContentClass,
            )}
          >
            {servers.map((server) => (
              <ServerRailButton
                key={server._id}
                server={server}
                currentUserId={auth.user?._id}
                activeChannelId={activeChannelId}
                variant={variant}
                channelMatch={Boolean(channelMatch)}
                prefersReducedMotion={prefersReducedMotion}
              />
            ))}
            {servers.length === 0 ? (
              <li className={railIconItemRowClass}>
                <Squircle
                  {...railIconSquircleProps}
                  // eslint-disable-next-line shadcn/require-static-classes -- shared rail surface, same literals as RailIconButton
                  className={railIconClass(false)}
                  title={t('noServers')}
                >
                  <HashIcon className={railGlyphClass} />
                </Squircle>
              </li>
            ) : null}

            <li className={railIconItemRowClass}>
              <CreateServerDialog />
            </li>
          </ul>
        </ScrollArea>
      </div>
    </nav>
  )
}

function ServerRailButton({
  server,
  currentUserId,
  activeChannelId,
  variant,
  channelMatch,
  prefersReducedMotion,
}: {
  server: Server
  currentUserId?: string
  activeChannelId?: string
  variant: ServerRailVariant
  channelMatch: boolean
  prefersReducedMotion: boolean
}) {
  const selectedServerId = useSyncStore((s) => s.selectedServerId)
  const [iconInteractionActive, setIconInteractionActive] = useState(false)
  const users = useSyncStore((s) => s.users)
  const activeChannel = useSyncStore((s) =>
    activeChannelId ? s.channels[activeChannelId] : undefined,
  )
  const contextualServerId = activeChannelId
    ? selectedServerIdForChannel(activeChannel)
    : selectedServerId
  const notificationPreferences = useNotificationPreferences()
  const notificationBadge = useSyncStore((s) =>
    selectServerNotificationBadge(
      s,
      server._id,
      currentUserId,
      notificationPreferences,
    ),
  )
  const firstChannelId = useSyncStore((s) => {
    const channels = listServerChannels(s, server._id, currentUserId)
    const text = channels.find((c) => c.channel_type === 'TextChannel')
    return (text ?? channels[0])?._id
  })
  const voiceParticipants = useSyncStore((s) => {
    const seen = new Set<string>()
    return listServerChannels(s, server._id, currentUserId)
      .filter(isServerVoiceChannel)
      .flatMap((channel) =>
        getChannelVoiceParticipants(s, channel._id, currentUserId),
      )
      .filter((participant) => {
        if (seen.has(participant.id)) return false
        seen.add(participant.id)
        return true
      })
  })

  const active =
    variant === 'mobile'
      ? !channelMatch && selectedServerId === server._id
      : Boolean(channelMatch) && contextualServerId === server._id

  const activityKind: ServerActivityKind = voiceParticipants.some(
    (participant) => participant.screensharing,
  )
    ? 'screen-share'
    : voiceParticipants.length > 0
      ? 'voice'
      : null
  const currentUserConnected = Boolean(
    currentUserId &&
      voiceParticipants.some((participant) => participant.id === currentUserId),
  )

  const icon = (
    <ServerAvatar
      server={server}
      animated={iconInteractionActive && !prefersReducedMotion}
      activity={activityKind}
      connected={currentUserConnected}
    />
  )

  const channelTo = variant === 'mobile' ? '/m/c/$channelId' : '/c/$channelId'
  const homeTo = variant === 'mobile' ? '/m' : '/'
  const tooltipContent = (
    <ServerRailTooltip
      serverName={server.name}
      participants={voiceParticipants}
      users={users}
      currentUser={currentUserId ? users[currentUserId] : undefined}
    />
  )

  // Desktop: ведём сразу в первый канал сервера.
  // Mobile: ведём на home с установкой selectedServerId (sidebar каналов покажется рядом).
  if (firstChannelId && variant === 'desktop') {
    return (
      <RailIconButton
        active={active}
        unread={notificationBadge.hasUnread}
        title={server.name}
        tooltipContent={tooltipContent}
        to={channelTo}
        params={{ channelId: firstChannelId }}
        search={{ m: undefined }}
        onPointerEnter={() => setIconInteractionActive(true)}
        onPointerLeave={() => setIconInteractionActive(false)}
        onFocus={() => setIconInteractionActive(true)}
        onBlur={() => setIconInteractionActive(false)}
      >
        {icon}
      </RailIconButton>
    )
  }

  return (
    <RailIconButton
      active={active}
      unread={notificationBadge.hasUnread}
      title={server.name}
      tooltipContent={tooltipContent}
      to={homeTo}
      search={{ tab: 'online' }}
      replace={channelMatch}
      onClick={() => syncStore.setSelectedServerId(server._id)}
      onPointerEnter={() => setIconInteractionActive(true)}
      onPointerLeave={() => setIconInteractionActive(false)}
      onFocus={() => setIconInteractionActive(true)}
      onBlur={() => setIconInteractionActive(false)}
    >
      {icon}
    </RailIconButton>
  )
}
