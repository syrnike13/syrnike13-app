import { memo } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import type { Channel } from '@syrnike13/api-types'
import { useTranslations } from '@syrnike13/ui/i18n'
import { Effect } from 'effect'
import { toast } from 'sonner'
import {
  BellOffIcon,
  CheckCheckIcon,
  HashIcon,
  HeadphonesIcon,
  UsersIcon,
  XIcon,
} from '#/components/icons'

import { NotificationBadge } from '#/components/notifications/notification-badge'
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@syrnike13/ui/primitives/context-menu'
import {
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@syrnike13/ui/primitives/sidebar'
import { UserAvatar } from '#/components/user/user-avatar'
import { deleteChannelEffect } from '#/features/api/channels-api'
import { ackChannelEffect } from '#/features/api/sync-api'
import { useAuth } from '#/features/auth/auth-context'
import { useAppRoutePrefix } from '#/features/navigation/route-prefix'
import { selectChannelNotificationBadge } from '#/features/notifications/notification-selectors'
import {
  isChannelDirectlyMuted,
  notificationPreferencesStore,
  useNotificationPreferences,
} from '#/features/notifications/notification-preferences'
import { getChannelLabel, getDmRecipientId } from '#/features/sync/channel-label'
import { getChannelLastMessageId, listDmChannels } from '#/features/sync/selectors'
import { syncStore, useSyncStore } from '#/features/sync/sync-store'
import {
  isIncomingVoiceCall,
  isVoiceCallRingingDismissed,
} from '#/features/sync/voice-call-utils'
import { attachmentPreviewUrl } from '#/lib/media'
import { cn } from '#/lib/utils'
import { Empty, EmptyDescription } from '@syrnike13/ui/primitives/empty'

type DmChannelListProps = {
  activeChannelId?: string
  className?: string
}

const DmChannelRow = memo(function DmChannelRow({
  channel,
  active,
  currentUserId,
  prefix,
  token,
  onCloseDirectMessage,
}: {
  channel: Channel
  active: boolean
  currentUserId?: string
  prefix: ReturnType<typeof useAppRoutePrefix>
  token?: string
  onCloseDirectMessage: (channelId: string) => void
}) {
  const t = useTranslations('home.dm')
  const tVoice = useTranslations('layout.voice')
  const tChannel = useTranslations('channels.channelItem')
  const tChat = useTranslations('chat')

  const users = useSyncStore((s) => s.users)
  const notificationPreferences = useNotificationPreferences()
  const channelMuted = isChannelDirectlyMuted(
    notificationPreferences,
    channel._id,
  )
  const notificationBadge = useSyncStore((s) =>
    selectChannelNotificationBadge(s, channel, notificationPreferences),
  )
  const voiceCall = useSyncStore((s) => s.voiceCalls[channel._id])
  const voiceCallRingingDismissed = useSyncStore((s) =>
    isVoiceCallRingingDismissed(voiceCall, s.dismissedVoiceCallKeys),
  )

  const label = getChannelLabel(channel, users, currentUserId, tChat)
  const dmRecipientId = getDmRecipientId(channel, currentUserId)
  const dmUser = dmRecipientId ? users[dmRecipientId] : undefined
  const incomingVoiceCall =
    !voiceCallRingingDismissed && isIncomingVoiceCall(voiceCall, currentUserId)
  const voiceCallMarkerTitle =
    voiceCall?.phase === 'active'
      ? tVoice('activeCall')
      : incomingVoiceCall
        ? tVoice('incomingCall')
        : null

  async function markRead() {
    if (!token) return
    const lastId = getChannelLastMessageId(channel)
    if (!lastId) return
    syncStore.setChannelLastRead(channel._id, lastId)
    await Effect.runPromise(
      ackChannelEffect(token, channel._id, lastId).pipe(
        Effect.matchEffect({
          onFailure: () =>
            Effect.sync(() => {
              toast.error(tChannel('markReadError'))
            }),
          onSuccess: () => Effect.void,
        }),
      ),
    )
  }

  const item = (
    <SidebarMenuItem>
      <SidebarMenuButton
        size="lg"
        isActive={active}
        data-avatar-hover-scope=""
        className={cn(channelMuted && !active && 'text-muted-foreground opacity-70')}
        render={
          <Link
            to={`${prefix}/c/$channelId`}
            params={{ channelId: channel._id }}
            search={{ m: undefined }}
          />
        }
      >
        {dmUser ? (
          <UserAvatar
            user={dmUser}
            className="size-8"
            fallbackClassName="size-8 text-xs"
            hoverScope="parent"
          />
        ) : channel.channel_type === 'Group' ? (
          channel.icon ? (
            <img
              src={attachmentPreviewUrl(channel.icon)}
              alt=""
              className="size-8 shrink-0 rounded-md object-cover"
            />
          ) : (
            <span
              title={tChannel('groupChat')}
              className="flex size-8 shrink-0 items-center justify-center text-muted-foreground"
            >
              <UsersIcon aria-hidden="true" className="size-5" />
            </span>
          )
        ) : (
          <HashIcon className="size-5 shrink-0 text-muted-foreground" />
        )}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {channelMuted ? (
          <span
            title={tChannel('muted')}
            className="flex shrink-0 items-center justify-center text-muted-foreground"
          >
            <BellOffIcon aria-hidden="true" className="size-3.5" />
          </span>
        ) : null}
        {voiceCallMarkerTitle ? (
          <span
            title={voiceCallMarkerTitle}
            className="flex size-6 shrink-0 items-center justify-center rounded-full bg-success/15 text-success"
          >
            <HeadphonesIcon aria-hidden="true" className="size-4" />
          </span>
        ) : null}
        {!active ? (
          <NotificationBadge
            badge={notificationBadge}
            mode={notificationBadge.urgent ? 'count' : 'dot'}
          />
        ) : null}
      </SidebarMenuButton>
      {channel.channel_type === 'DirectMessage' ? (
        <SidebarMenuAction
          showOnHover
          aria-label={t('close')}
          title={t('close')}
          onClick={() => onCloseDirectMessage(channel._id)}
        >
          <XIcon aria-hidden="true" />
        </SidebarMenuAction>
      ) : null}
    </SidebarMenuItem>
  )

  return (
    <ContextMenu>
      <ContextMenuTrigger render={item} />
      <ContextMenuContent className="w-52">
        <ContextMenuItem onClick={() => void markRead()}>
          <CheckCheckIcon />
          {tChannel('markRead')}
        </ContextMenuItem>
        <ContextMenuCheckboxItem
          checked={channelMuted}
          closeOnClick={false}
          onCheckedChange={(checked) =>
            notificationPreferencesStore.setChannelMuted(channel._id, checked)
          }
        >
          <BellOffIcon />
          {tChannel('muteChannel')}
        </ContextMenuCheckboxItem>
        {channel.channel_type === 'DirectMessage' ? (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              variant="destructive"
              onClick={() => onCloseDirectMessage(channel._id)}
            >
              <XIcon />
              {t('close')}
            </ContextMenuItem>
          </>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  )
})

export function DmChannelList({ activeChannelId, className }: DmChannelListProps) {
  const t = useTranslations('home.dm')
  const tSidebar = useTranslations('home.sidebar')
  const auth = useAuth()
  const prefix = useAppRoutePrefix()
  const navigate = useNavigate()
  const ready = useSyncStore((s) => s.ready)
  const dmChannels = useSyncStore((s) => listDmChannels(s, auth.user?._id))
  const token = auth.session?.token

  function closeDirectMessage(channelId: string) {
    if (!token) return

    void Effect.runPromise(
      Effect.gen(function*() {
        yield* deleteChannelEffect(token, channelId)
        yield* Effect.sync(() => syncStore.removeChannel(channelId))
        if (channelId !== activeChannelId) return
        yield* Effect.tryPromise({
          try: () => navigate({ to: prefix || '/', search: { tab: 'online' } }),
          catch: (cause) => cause,
        })
      }).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            console.error('[dm-list] close failed', error)
            toast.error(t('closeError'))
          }),
        ),
      ),
    )
  }

  if (!ready) {
    return (
      <p className={cn('px-2 py-2 text-xs text-muted-foreground', className)}>
        {t('syncing')}
      </p>
    )
  }

  if (dmChannels.length === 0) {
    return (
      <Empty size="sm" className={className}>
        <EmptyDescription>{t('empty')}</EmptyDescription>
      </Empty>
    )
  }

  return (
    <nav aria-label={tSidebar('directMessages')} className={className}>
      <SidebarMenu>
        {dmChannels.map((channel) => (
          <DmChannelRow
            key={channel._id}
            channel={channel}
            active={channel._id === activeChannelId}
            currentUserId={auth.user?._id}
            prefix={prefix}
            token={token}
            onCloseDirectMessage={closeDirectMessage}
          />
        ))}
      </SidebarMenu>
    </nav>
  )
}
