import {
  Fragment,
  memo,
  useMemo,
  useState,
  type ReactElement,
} from 'react'
import type {
  Channel,
  Emoji,
  Member,
  Message,
  Server,
  User,
} from '@syrnike13/api-types'
import { useTranslations } from '@syrnike13/ui/i18n'
import { PinIcon } from '#/components/icons'

import { InlineReplyQuote, messageAuthorName } from '#/components/chat/message-reply-preview'
import { useMessageActions } from '#/components/chat/message-actions'
import { MessageAttachments } from '#/components/chat/message-attachments'
import { MessageEmbeds, visibleEmbeds } from '#/components/chat/message-embeds'
import { MessageHoverToolbar } from '#/components/chat/message-hover-toolbar'
import { MessageReactions } from '#/components/chat/message-reactions'
import { MessageSystemRow } from '#/components/chat/message-system-row'
import { UserAvatar } from '#/components/user/user-avatar'
import { UserProfilePopover } from '#/components/user/user-profile-popover'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@syrnike13/ui/primitives/alert-dialog'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@syrnike13/ui/primitives/context-menu'
import {
  Message as MessagePrimitive,
  MessageAvatar,
  MessageContent,
  MessageHeader,
  MessageNote,
  MessageTimestamp,
} from '@syrnike13/ui/primitives/message'
import {
  memberRoleEntries,
  type MemberRoleEntry,
} from '#/features/sync/selectors'
import { useSyncStore } from '#/features/sync/sync-store'
import {
  isMessageMentioningUser,
  MESSAGE_ENTITY_RE,
} from '#/lib/mentions'
import { renderMessageContent } from '#/lib/message-markdown'
import { messageCreatedAt } from '#/lib/message-time'
import { useMessageTimeShort, useMessageTimestamp } from '#/lib/use-message-time'
import type { CSSVars } from '#/lib/css-vars'
import { cn } from '#/lib/utils'
import { Button } from '@syrnike13/ui/primitives/button'

export type MessageRowProps = {
  message: Message
  channelId: string
  users: Record<string, User>
  emojis: Record<string, Emoji>
  currentUserId?: string
  serverId?: string
  /** Продолжение группы от того же автора — без аватара и заголовка. */
  compact?: boolean
  /** Подсветка (ответ в композере, переход по ссылке). */
  highlighted?: boolean
  onJumpToMessage?: (messageId: string) => void
  onReply?: (message: Message) => void
  onEdit?: (message: Message) => void
  onDelete?: (message: Message) => void
  onBlock?: (message: Message) => void
  onPin?: (message: Message) => void
  onUnpin?: (message: Message) => void
  onToggleReaction?: (
    messageId: string,
    emoji: string,
    active: boolean,
  ) => void
}

const EMPTY_CHANNELS: Record<string, Channel> = {}
const EMPTY_MEMBERS: Record<string, Member> = {}
const EMPTY_MESSAGES_BY_ID: Record<string, Message> = {}
const EMPTY_IDS: readonly string[] = []

/**
 * Собственная копия шаблона entity-токенов: `matchAll` клонирует регулярное
 * выражение, а общий экземпляр из моста делит `lastIndex` с `.replace`.
 */
const ENTITY_TOKEN_RE = new RegExp(MESSAGE_ENTITY_RE.source, 'g')

/** Id каналов и пользователей, упомянутых в тексте сообщения. */
function referencedEntityIds(content: string | null | undefined): {
  channelIds: readonly string[]
  userIds: readonly string[]
} {
  if (!content) return { channelIds: EMPTY_IDS, userIds: EMPTY_IDS }

  let channelIds: string[] | null = null
  let userIds: string[] | null = null

  for (const match of content.matchAll(ENTITY_TOKEN_RE)) {
    const marker = match[1]
    const id = match[2]
    if (marker === '#') {
      channelIds ??= []
      if (!channelIds.includes(id)) channelIds.push(id)
    } else if (marker === '@') {
      userIds ??= []
      if (!userIds.includes(id)) userIds.push(id)
    }
  }

  return {
    channelIds: channelIds ?? EMPTY_IDS,
    userIds: userIds ?? EMPTY_IDS,
  }
}

function pickChannels(
  channels: Record<string, Channel>,
  ids: readonly string[],
): Record<string, Channel> {
  if (ids.length === 0) return EMPTY_CHANNELS

  const next: Record<string, Channel> = {}
  for (const id of ids) {
    const channel = channels[id]
    if (channel) next[id] = channel
  }
  return next
}

function pickMembers(
  members: Record<string, Member>,
  serverId: string | undefined,
  ids: readonly string[],
): Record<string, Member> {
  if (!serverId || ids.length === 0) return EMPTY_MEMBERS

  const next: Record<string, Member> = {}
  for (const id of ids) {
    const member = members[`${serverId}:${id}`]
    if (member) next[`${serverId}:${id}`] = member
  }
  return next
}

/**
 * Снимок `useSyncStore` обязан быть стабилен по ссылке: без этого строка
 * перерендеривается на любое изменение чужого канала или участника.
 */
function shallowRecordEqual<T>(
  previous: Record<string, T>,
  next: Record<string, T>,
): boolean {
  if (previous === next) return true

  const previousKeys = Object.keys(previous)
  const nextKeys = Object.keys(next)
  if (previousKeys.length !== nextKeys.length) return false
  return previousKeys.every((key) => previous[key] === next[key])
}

function memberDisplayColor(
  server: Server | undefined,
  member: Member | undefined,
): string | undefined {
  if (!server || !member) return undefined

  for (const role of memberRoleEntries(server, member)) {
    if (!role.colour) continue
    const colour = role.colour.trim()
    return colour.startsWith('#') ? colour : `#${colour}`
  }
  return undefined
}

function MessageAuthorProfileTrigger({
  user,
  serverId,
  serverName,
  roles,
  hideMessage,
  children,
}: {
  user: User
  serverId?: string
  serverName?: string
  roles?: MemberRoleEntry[]
  hideMessage?: boolean
  children: ReactElement
}) {
  return (
    <UserProfilePopover
      user={user}
      serverId={serverId}
      serverName={serverName}
      roles={roles}
      side="right"
      align="start"
      hideMessage={hideMessage}
    >
      {children}
    </UserProfilePopover>
  )
}

/**
 * Строка ленты мемоизирована: без `memo` любое изменение канала (например,
 * `last_message_id` у нового сообщения) перерисовывало бы все строки чата.
 */
export const MessageRow = memo(function MessageRow({
  message,
  channelId,
  users,
  emojis,
  currentUserId,
  serverId,
  compact = false,
  highlighted = false,
  onJumpToMessage,
  onReply,
  onEdit,
  onDelete,
  onBlock,
  onPin,
  onUnpin,
  onToggleReaction,
}: MessageRowProps) {
  const t = useTranslations('chat')
  const ts = useTranslations('chat.system')
  const formatTimestamp = useMessageTimestamp()
  const formatTimeShort = useMessageTimeShort()
  const [deleteOpen, setDeleteOpen] = useState(false)

  const server = useSyncStore((s) =>
    serverId ? s.servers[serverId] : undefined,
  )
  const member = useSyncStore((s) =>
    serverId ? s.members[`${serverId}:${message.author}`] : undefined,
  )
  const currentMember = useSyncStore((s) =>
    serverId && currentUserId
      ? s.members[`${serverId}:${currentUserId}`]
      : undefined,
  )

  /** Цель ответа читается из кэша канала, а не из карты всех сообщений ленты. */
  const replyId = message.replies?.[0]
  const replyMessage = useSyncStore((s) =>
    replyId ? s.messages[message.channel]?.[replyId] : undefined,
  )
  const replyMessagesById = useMemo(
    () =>
      replyId && replyMessage
        ? { [replyId]: replyMessage }
        : EMPTY_MESSAGES_BY_ID,
    [replyId, replyMessage],
  )

  /**
   * Подписка только на упомянутые в тексте каналы и участников: полные карты
   * `s.channels` / `s.members` перерисовывали каждую строку на любое событие.
   */
  const { channelIds, userIds } = useMemo(
    () => referencedEntityIds(message.content),
    [message.content],
  )
  const channels = useSyncStore(
    (s) => pickChannels(s.channels, channelIds),
    shallowRecordEqual,
  )
  const members = useSyncStore(
    (s) => pickMembers(s.members, serverId, userIds),
    shallowRecordEqual,
  )

  const name = messageAuthorName(message, users, ts('unknownUser'))
  const authorUser = message.user ?? users[message.author]
  const avatarOverride =
    message.masquerade?.avatar ?? message.webhook?.avatar ?? undefined
  const own = message.author === currentUserId
  const hasContent = Boolean(message.content?.trim())
  const hasAttachments = Boolean(message.attachments?.length)
  const embeds = useMemo(() => visibleEmbeds(message.embeds), [message.embeds])
  const hasEmbeds = embeds.length > 0
  /** Строку с embed не схлопываем, даже если лента пометила её продолжением группы. */
  const isCompact = compact && !hasEmbeds
  const showReplyQuote = Boolean(replyId && !isCompact)
  const edited = Boolean(message.edited)
  const createdAt = messageCreatedAt(message)
  const timestamp = formatTimestamp(createdAt)
  const shortTime = formatTimeShort(createdAt)
  const nameColor = memberDisplayColor(server, member)
  const authorRoles =
    server && member ? memberRoleEntries(server, member) : undefined
  const hideAuthorMessage = authorUser?._id === currentUserId
  const currentUser = currentUserId ? users[currentUserId] : undefined
  const mentionsCurrentUser = isMessageMentioningUser(message, currentUserId, {
    member: currentMember,
    currentUser,
  })

  const renderedContent = useMemo(
    () =>
      hasContent
        ? renderMessageContent(message.content!, users, emojis, {
            roles: server?.roles,
            channels,
            server,
            serverId,
            serverName: server?.name,
            members,
            currentUserId,
          })
        : null,
    [
      channels,
      currentUserId,
      emojis,
      hasContent,
      members,
      message.content,
      server,
      serverId,
      users,
    ],
  )

  const requestDelete = onDelete ? () => setDeleteOpen(true) : undefined
  const contextActions = useMessageActions({
    message,
    channelId,
    own,
    onReply: onReply ? () => onReply(message) : () => {},
    onEdit: onEdit ? () => onEdit(message) : undefined,
    onDelete: requestDelete,
    onBlock: onBlock && !own ? () => onBlock(message) : undefined,
    onPin: onPin ? () => onPin(message) : undefined,
    onUnpin: onUnpin ? () => onUnpin(message) : undefined,
  })

  if (message.system) {
    return (
      <MessageSystemRow
        message={message}
        users={users}
        serverId={serverId}
        currentUserId={currentUserId}
      />
    )
  }

  const authorButton = authorUser ? (
    <MessageAuthorProfileTrigger
      user={authorUser}
      serverId={serverId}
      serverName={server?.name}
      roles={authorRoles}
      hideMessage={hideAuthorMessage}
    >
      <Button
        type="button"
        variant="plain"
        size="inline"
        className={cn(
          'min-w-0 truncate',
          nameColor && 'text-(--author-name-color)',
        )}
        style={
          nameColor
            ? ({ '--author-name-color': nameColor } as CSSVars)
            : undefined
        }
      >
        {name}
      </Button>
    </MessageAuthorProfileTrigger>
  ) : (
    <span className="min-w-0 truncate">{name}</span>
  )

  const avatar = (
    <UserAvatar
      user={authorUser}
      imageSrc={avatarOverride}
      className="size-10"
      fallbackClassName="size-10"
      showPresence={false}
    />
  )

  const row = (
    <MessagePrimitive
      data-message-id={message._id}
      groupStart={!isCompact}
      highlighted={highlighted}
      mentioned={mentionsCurrentUser && !highlighted}
    >
      {isCompact ? (
        <MessageTimestamp
          placement="gutter"
          dateTime={createdAt.toISOString()}
          title={timestamp}
        >
          {shortTime}
        </MessageTimestamp>
      ) : (
        <MessageAvatar>
          {authorUser ? (
            <MessageAuthorProfileTrigger
              user={authorUser}
              serverId={serverId}
              serverName={server?.name}
              roles={authorRoles}
              hideMessage={hideAuthorMessage}
            >
              {/* eslint-disable-next-line design/no-lookalike -- avatar opens the author profile; hidden from the tab order */}
              <button
                type="button"
                tabIndex={-1}
                aria-hidden
                className="rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {avatar}
              </button>
            </MessageAuthorProfileTrigger>
          ) : (
            avatar
          )}
        </MessageAvatar>
      )}

      <MessageContent>
        {showReplyQuote && replyId ? (
          <InlineReplyQuote
            replyId={replyId}
            messagesById={replyMessagesById}
            users={users}
            serverId={serverId}
            onJump={onJumpToMessage}
          />
        ) : null}

        {!isCompact ? (
          <MessageHeader>
            {authorButton}
            <MessageTimestamp dateTime={createdAt.toISOString()}>
              {timestamp}
            </MessageTimestamp>
            {message.pinned ? (
              <PinIcon
                className="size-3 shrink-0 self-center text-muted-foreground"
                aria-label={ts('pinned')}
              />
            ) : null}
          </MessageHeader>
        ) : (
          <span className="sr-only">
            {name}, {timestamp}
          </span>
        )}

        {hasContent ? (
          <div className="select-text">
            {renderedContent}
            {edited ? <MessageNote>{ts('edited')}</MessageNote> : null}
          </div>
        ) : null}

        {hasAttachments || hasEmbeds ? (
          <div className="flex flex-col gap-1 py-0.5">
            {hasAttachments ? (
              <MessageAttachments
                attachments={message.attachments!}
                author={{
                  user: authorUser,
                  name,
                  nameColor,
                  createdAt,
                }}
              />
            ) : null}
            {hasEmbeds ? <MessageEmbeds embeds={embeds} /> : null}
          </div>
        ) : null}

        {!hasContent && !hasAttachments && !hasEmbeds ? (
          <p className="text-muted-foreground italic">{ts('systemMessage')}</p>
        ) : null}

        {onToggleReaction ? (
          <MessageReactions
            message={message}
            users={users}
            currentUserId={currentUserId}
            serverId={serverId}
            onToggle={(emoji, active) =>
              onToggleReaction(message._id, emoji, active)
            }
          />
        ) : null}
      </MessageContent>

      {onReply && onToggleReaction ? (
        <MessageHoverToolbar
          message={message}
          channelId={channelId}
          own={own}
          serverId={serverId}
          currentUserId={currentUserId}
          onReply={() => onReply(message)}
          onEdit={onEdit ? () => onEdit(message) : undefined}
          onDelete={requestDelete}
          onBlock={onBlock && !own ? () => onBlock(message) : undefined}
          onPin={onPin ? () => onPin(message) : undefined}
          onUnpin={onUnpin ? () => onUnpin(message) : undefined}
          onToggleReaction={(emoji, active) =>
            onToggleReaction(message._id, emoji, active)
          }
        />
      ) : null}
    </MessagePrimitive>
  )

  const deleteDialog = onDelete ? (
    <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('delete')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('deleteMessageConfirm')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => onDelete(message)}
          >
            {t('delete')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  ) : null

  if (!onReply) {
    return (
      <>
        {row}
        {deleteDialog}
      </>
    )
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger render={row} />
        <ContextMenuContent className="w-52">
          {contextActions.map((action) => (
            <Fragment key={action.key}>
              {action.separatorBefore ? <ContextMenuSeparator /> : null}
              <ContextMenuItem
                variant={action.destructive ? 'destructive' : 'default'}
                onClick={action.onSelect}
              >
                {action.icon}
                {action.label}
              </ContextMenuItem>
            </Fragment>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      {deleteDialog}
    </>
  )
})
