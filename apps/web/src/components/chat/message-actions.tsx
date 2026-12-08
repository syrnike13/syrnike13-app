import type { Message } from '@syrnike13/api-types'
import { useTranslations } from '@syrnike13/ui/i18n'
import { Effect } from 'effect'
import {
  BanIcon,
  CopyIcon,
  LinkIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  ReplyIcon,
  Trash2Icon,
} from '#/components/icons'

import {
  canManageMessages,
  canPinMessages,
} from '#/features/authorization/authorization'
import { useSyncStore } from '#/features/sync/sync-store'
import { messageDeepLink } from '#/lib/message-link'
import { writeClipboardTextEffect } from '#/lib/clipboard'
import type { ReactNode } from 'react'

export type MessageActionItem = {
  key: string
  label: string
  icon: ReactNode
  destructive?: boolean
  separatorBefore?: boolean
  onSelect: () => void
}

async function copyText(value: string) {
  try {
    await Effect.runPromise(writeClipboardTextEffect(value))
  } catch {
  }
}

type UseMessageActionsOptions = {
  message: Message
  channelId: string
  own: boolean
  onReply: () => void
  onEdit?: () => void
  onDelete?: () => void
  onBlock?: () => void
  onPin?: () => void
  onUnpin?: () => void
}

/** Один набор действий для hover-меню и контекстного меню. */
export function useMessageActions({
  message,
  channelId,
  own,
  onReply,
  onEdit,
  onDelete,
  onBlock,
  onPin,
  onUnpin,
}: UseMessageActionsOptions): MessageActionItem[] {
  const t = useTranslations('chat')
  const channel = useSyncStore((state) => state.channels[channelId])
  const server = useSyncStore((state) =>
    channel?.channel_type === 'TextChannel'
      ? state.servers[channel.server]
      : undefined,
  )
  // Subscribed so a fresh permission snapshot re-evaluates the menu.
  useSyncStore((state) => state.authorization)
  // The backend snapshot is already scoped to the current user, so the member
  // and user arguments of the helpers stay unused here.
  const canModerate = canManageMessages(server, channel, undefined, undefined)
  const canPin = canPinMessages(server, channel, undefined, undefined)
  /** Own messages stay editable without text: attachments are kept as they are. */
  const canEdit = own && !message.system
  const canDelete = own || canModerate
  const hasText = Boolean(message.content?.trim())
  const pinned = Boolean(message.pinned)
  const actions: MessageActionItem[] = [
    {
      key: 'reply',
      label: t('reply'),
      icon: <ReplyIcon className="size-4" />,
      onSelect: onReply,
    },
  ]

  if (hasText) {
    actions.push({
      key: 'copy-text',
      label: t('copyText'),
      icon: <CopyIcon className="size-4" />,
      onSelect: () =>
        void copyText(message.content!),
    })
  }

  actions.push({
    key: 'copy-id',
    label: t('copyId'),
    icon: <CopyIcon className="size-4" />,
    onSelect: () =>
      void copyText(message._id),
  })

  actions.push({
    key: 'copy-link',
    label: t('copyLink'),
    icon: <LinkIcon className="size-4" />,
    onSelect: () =>
      void copyText(messageDeepLink(channelId, message._id)),
  })

  if (canPin && pinned && onUnpin) {
    actions.push({
      key: 'unpin',
      label: t('unpin'),
      icon: <PinOffIcon className="size-4" />,
      separatorBefore: true,
      onSelect: onUnpin,
    })
  } else if (canPin && !pinned && onPin) {
    actions.push({
      key: 'pin',
      label: t('pin'),
      icon: <PinIcon className="size-4" />,
      separatorBefore: true,
      onSelect: onPin,
    })
  }

  if (canEdit && onEdit) {
    actions.push({
      key: 'edit',
      label: t('edit'),
      icon: <PencilIcon className="size-4" />,
      separatorBefore: true,
      onSelect: onEdit,
    })
  }

  if (canDelete && onDelete) {
    actions.push({
      key: 'delete',
      label: t('delete'),
      icon: <Trash2Icon className="size-4" />,
      destructive: true,
      separatorBefore: true,
      onSelect: onDelete,
    })
  }

  if (!own && onBlock) {
    actions.push({
      key: 'block',
      label: t('block'),
      icon: <BanIcon className="size-4" />,
      destructive: true,
      separatorBefore: true,
      onSelect: onBlock,
    })
  }

  return actions
}
