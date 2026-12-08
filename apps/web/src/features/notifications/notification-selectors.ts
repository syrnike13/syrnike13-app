import type { Channel } from '@syrnike13/api-types'

import {
  channelUnreadMentionCount,
  isChannelUnread,
  listServerChannels,
  listUsersByRelationship,
} from '#/features/sync/selectors'
import type { SyncState } from '#/features/sync/types'
import {
  notificationPreferencesStore,
  shouldShowMentionBadgeForChannel,
  shouldShowUnreadDotForChannel,
  type NotificationPreferences,
} from './notification-preferences'

export type NotificationBadgeState = {
  count: number
  hasUnread: boolean
  urgent: boolean
}

export const EMPTY_NOTIFICATION_BADGE: NotificationBadgeState = {
  count: 0,
  hasUnread: false,
  urgent: false,
}

function badge(count: number, urgent = false): NotificationBadgeState {
  return {
    count,
    hasUnread: count > 0,
    urgent,
  }
}

function isUnreadChannel(
  state: SyncState,
  channel: Channel,
  preferences: NotificationPreferences,
) {
  if (!shouldShowUnreadDotForChannel(preferences, channel)) return false
  return isChannelUnread(channel, state.unreads[channel._id])
}

function visibleMentionCount(
  state: SyncState,
  channel: Channel,
  preferences: NotificationPreferences,
) {
  if (!shouldShowMentionBadgeForChannel(preferences, channel)) return 0
  return channelUnreadMentionCount(state.unreads[channel._id])
}

export function selectFriendRequestNotificationBadge(
  state: SyncState,
  currentUserId?: string,
): NotificationBadgeState {
  return badge(
    listUsersByRelationship(state, 'Incoming', currentUserId).length,
  )
}

export function selectHomeNotificationBadge(
  state: SyncState,
  currentUserId?: string,
): NotificationBadgeState {
  // Unread DM/Group показываются аватарами в ServerRail (PeopleRailSection),
  // на Home остаётся только счётчик входящих заявок в друзья.
  return selectFriendRequestNotificationBadge(state, currentUserId)
}

export function selectServerNotificationBadge(
  state: SyncState,
  serverId: string,
  _currentUserId?: string,
  preferences: NotificationPreferences = notificationPreferencesStore.getState(),
): NotificationBadgeState {
  const channels = listServerChannels(state, serverId, _currentUserId)
  const mentionCount = channels.reduce(
    (count, channel) => count + visibleMentionCount(state, channel, preferences),
    0,
  )

  if (mentionCount > 0) return badge(mentionCount, true)
  const unreadCount = channels.filter((channel) =>
    isUnreadChannel(state, channel, preferences),
  ).length
  return badge(unreadCount)
}

export function selectChannelNotificationBadge(
  state: SyncState,
  channel: Channel,
  preferences: NotificationPreferences = notificationPreferencesStore.getState(),
): NotificationBadgeState {
  const mentionCount = visibleMentionCount(state, channel, preferences)
  if (mentionCount > 0) return badge(mentionCount, true)
  return isUnreadChannel(state, channel, preferences)
    ? badge(1)
    : EMPTY_NOTIFICATION_BADGE
}
