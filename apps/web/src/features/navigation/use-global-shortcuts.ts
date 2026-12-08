import { useEffect } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { Effect } from 'effect'

import { ackChannelEffect, ackServerEffect } from '#/features/api/sync-api'
import { useAuth } from '#/features/auth/auth-context'
import {
  getChannelLastMessageId,
  listDmChannels,
  listServerTextChannelIds,
} from '#/features/sync/selectors'
import { syncStore } from '#/features/sync/sync-store'
import { serverChannelServerId } from '#/lib/channel-voice'

import { channelSearchRequest } from './channel-search-request'
import { useAppRoutePrefix } from './route-prefix'

/** Open overlays own Escape; the read shortcuts must not fire behind them. */
const OVERLAY_SELECTOR = [
  '[data-slot="dialog-content"]',
  '[data-slot="alert-dialog-content"]',
  '[data-slot="sheet-content"]',
  '[data-slot="popover-content"]',
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="context-menu-content"]',
  '[data-slot="select-content"]',
].join(',')

function hasOpenOverlay() {
  return document.querySelector(OVERLAY_SELECTOR) !== null
}

function channelIdFromPath(pathname: string) {
  return pathname.match(/\/c\/([^/]+)/)?.[1] ?? null
}

function editableElement(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement
  ) {
    return target
  }
  if (target.isContentEditable) return target
  const editable = target.closest('[contenteditable="true"]')
  return editable instanceof HTMLElement ? editable : null
}

/** Escape must not discard what the user is typing. */
function hasUnsavedText(target: EventTarget | null) {
  const element = editableElement(target)
  if (!element) return false
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  ) {
    return element.value.trim().length > 0
  }
  return (element.textContent ?? '').trim().length > 0
}

/**
 * Web keyboard shortcuts that do not depend on the desktop hotkey bridge:
 * Shift+Escape marks a server read, Escape marks the open channel read,
 * Alt+Up/Down steps between channels, Ctrl/Cmd+F opens the channel search.
 */
export function useGlobalShortcuts() {
  const auth = useAuth()
  const navigate = useNavigate()
  const prefix = useAppRoutePrefix()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const token = auth.session?.token
  const currentUserId = auth.user?._id

  useEffect(() => {
    const channelId = channelIdFromPath(pathname)

    function activeServerId() {
      const state = syncStore.getState()
      const channel = channelId ? state.channels[channelId] : undefined
      return (
        (channel ? serverChannelServerId(channel) : undefined) ??
        state.selectedServerId
      )
    }

    function markServerRead() {
      if (hasOpenOverlay()) return
      const serverId = activeServerId()
      if (!serverId) return
      syncStore.markServerChannelsRead(serverId)
      if (!token) return
      Effect.runFork(ackServerEffect(token, serverId).pipe(Effect.ignore))
    }

    function markChannelRead(target: EventTarget | null) {
      if (hasOpenOverlay()) return
      if (hasUnsavedText(target)) return
      if (!channelId) return
      const channel = syncStore.getState().channels[channelId]
      if (!channel) return
      const lastMessageId = getChannelLastMessageId(channel)
      syncStore.setChannelLastRead(channelId, lastMessageId)
      if (!token || !lastMessageId) return
      Effect.runFork(
        ackChannelEffect(token, channelId, lastMessageId).pipe(Effect.ignore),
      )
    }

    function stepChannel(direction: -1 | 1) {
      const state = syncStore.getState()
      const serverId = activeServerId()
      const channelIds = serverId
        ? listServerTextChannelIds(state, serverId, currentUserId)
        : listDmChannels(state, currentUserId).map((channel) => channel._id)
      if (channelIds.length === 0) return

      const index = channelId ? channelIds.indexOf(channelId) : -1
      const nextIndex =
        index === -1
          ? direction < 0
            ? channelIds.length - 1
            : 0
          : index + direction
      const nextChannelId = channelIds[nextIndex]
      if (!nextChannelId || nextChannelId === channelId) return

      if (serverId) syncStore.setSelectedServerId(serverId)
      void navigate({
        to: `${prefix}/c/$channelId`,
        params: { channelId: nextChannelId },
        search: { m: undefined },
      })
    }

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        if (event.shiftKey) markServerRead()
        else markChannelRead(event.target)
        return
      }
      if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
        event.preventDefault()
        stepChannel(event.key === 'ArrowUp' ? -1 : 1)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        if (!channelId) return
        event.preventDefault()
        channelSearchRequest.request()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [currentUserId, navigate, pathname, prefix, token])
}
