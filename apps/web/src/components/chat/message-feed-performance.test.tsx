// @vitest-environment jsdom

import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { Message, User } from '@syrnike13/api-types'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MessageList } from '#/components/chat/message-list'
import { MessageRow } from '#/components/chat/message-row'
import { syncStore } from '#/features/sync/sync-store'

/**
 * `MessageReactions` рендерится внутри `MessageRow`, поэтому счётчик его
 * рендеров показывает, перерисовалась ли строка на событие стора.
 */
const probes = vi.hoisted(() => ({ reactionRenders: { count: 0 } }))

vi.mock('#/components/chat/message-reactions', () => ({
  MessageReactions: () => {
    probes.reactionRenders.count += 1
    return null
  },
}))

const CHANNEL_ID = '01KT7DEM3B0T4B0BXGBXWDJ700'
const USER_ID = '01KT7DEM3B0T4B0BXGBXWDJ701'
const SERVER_ID = '01KT7DEM3B0T4B0BXGBXWDJ703'
const MESSAGE_ID = '01KT7DEM3B0T4B0BXGBXWDJ704'
const REFERENCED_CHANNEL_ID = '01KT7DEM3B0T4B0BXGBXWDJ705'
const REFERENCED_USER_ID = '01KT7DEM3B0T4B0BXGBXWDJ706'
const UNRELATED_CHANNEL_ID = '01KT7DEM3B0T4B0BXGBXWDJ710'
const UNRELATED_USER_ID = '01KT7DEM3B0T4B0BXGBXWDJ711'

const user: User = {
  _id: USER_ID,
  username: 'alice',
  discriminator: '0001',
  relationship: 'None',
  online: true,
}

function textMessage(content: string): Message {
  return {
    _id: MESSAGE_ID,
    channel: CHANNEL_ID,
    author: USER_ID,
    content,
    user,
  }
}

function renderRow(message: Message) {
  return render(
    <MessageRow
      message={message}
      channelId={CHANNEL_ID}
      users={{ [USER_ID]: user }}
      emojis={{}}
      currentUserId={USER_ID}
      serverId={SERVER_ID}
      onReply={vi.fn()}
      onToggleReaction={vi.fn()}
    />,
  )
}

function textChannel(id: string, name: string) {
  return {
    _id: id,
    channel_type: 'TextChannel' as const,
    server: SERVER_ID,
    name,
  }
}

function memberEvent(userId: string, nickname: string) {
  return {
    type: 'ServerMemberJoin' as const,
    id: SERVER_ID,
    user: userId,
    member: {
      _id: { server: SERVER_ID, user: userId },
      joined_at: '2026-06-16T12:00:00.000Z',
      nickname,
    },
  }
}

function nextAnimationFrame() {
  return act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve())
    })
  })
}

describe('MessageRow store subscriptions', () => {
  beforeEach(() => {
    syncStore.reset()
    probes.reactionRenders.count = 0
  })

  afterEach(() => {
    cleanup()
  })

  it('ignores changes to channels the message does not reference', () => {
    renderRow(textMessage('hello'))
    const before = probes.reactionRenders.count

    act(() => {
      syncStore.upsertChannel(textChannel(UNRELATED_CHANNEL_ID, 'other'))
    })

    expect(probes.reactionRenders.count).toBe(before)
  })

  it('ignores changes to members the message does not reference', () => {
    renderRow(textMessage('hello'))
    const before = probes.reactionRenders.count

    act(() => {
      syncStore.handleGatewayEvent(memberEvent(UNRELATED_USER_ID, 'Other'))
    })

    expect(probes.reactionRenders.count).toBe(before)
  })

  it('re-renders when a referenced channel changes', () => {
    syncStore.upsertChannel(textChannel(REFERENCED_CHANNEL_ID, 'general'))
    renderRow(textMessage(`see <#${REFERENCED_CHANNEL_ID}>`))
    const before = probes.reactionRenders.count

    act(() => {
      syncStore.upsertChannel(textChannel(REFERENCED_CHANNEL_ID, 'renamed'))
    })

    expect(probes.reactionRenders.count).toBeGreaterThan(before)
  })

  it('re-renders when a referenced member changes', () => {
    syncStore.handleGatewayEvent(memberEvent(REFERENCED_USER_ID, 'Ava'))
    renderRow(textMessage(`ping <@${REFERENCED_USER_ID}>`))
    const before = probes.reactionRenders.count

    act(() => {
      syncStore.handleGatewayEvent(memberEvent(REFERENCED_USER_ID, 'Ava 2'))
    })

    expect(probes.reactionRenders.count).toBeGreaterThan(before)
  })
})

describe('MessageList accessibility', () => {
  beforeEach(() => {
    syncStore.reset()
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe = vi.fn()
        disconnect = vi.fn()
        unobserve = vi.fn()
      },
    )
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe = vi.fn()
        disconnect = vi.fn()
        unobserve = vi.fn()
        takeRecords = vi.fn(() => [])
      },
    )
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  function renderList() {
    return render(
      <MessageList
        channelId={CHANNEL_ID}
        messages={[textMessage('hello')]}
        users={{ [USER_ID]: user }}
      />,
    )
  }

  it('announces new messages politely', () => {
    const view = renderList()
    const viewport = view.container.querySelector(
      '[data-slot="message-scroller-viewport"]',
    )

    expect(viewport?.getAttribute('role')).toBe('log')
    expect(viewport?.getAttribute('aria-live')).toBe('polite')
    expect(viewport?.getAttribute('aria-relevant')).toBe('additions')
    expect(viewport?.getAttribute('aria-label')).toBeTruthy()
  })

  it('positions the overlay thumb through the DOM', async () => {
    const view = renderList()
    const viewport = view.container.querySelector(
      '[data-slot="message-scroller-viewport"]',
    ) as HTMLDivElement
    const track = view.container.querySelector(
      '[data-slot="chat-scrollbar-track"]',
    ) as HTMLDivElement
    const thumb = view.container.querySelector(
      '[data-slot="chat-scrollbar-thumb"]',
    ) as HTMLDivElement

    expect(track.hidden).toBe(true)

    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, value: 400 },
      scrollHeight: { configurable: true, value: 1_000 },
    })

    await act(async () => {
      viewport.scrollTop = 300
      fireEvent.scroll(viewport)
    })
    await nextAnimationFrame()

    expect(track.hidden).toBe(false)
    expect(thumb.style.height).toBe('160px')
    expect(thumb.style.transform).toContain('translate3d')
    expect(track.style.opacity).toBe('1')
  })
})
