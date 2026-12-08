// @vitest-environment jsdom

import type { Channel } from '@syrnike13/api-types'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'

import { ChannelSidebarItem } from '#/components/channels/channel-sidebar-item'
import { syncStore } from '#/features/sync/sync-store'
import { ChannelPermission } from '#/features/authorization/authorization'
import { grantAllAuthorizationForTest } from '#/features/authorization/authorization-test-utils'
import * as voiceChannelChatIntent from '#/features/voice/voice-channel-chat-intent'

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  join: vi.fn(async () => {}),
  openVoiceChannelDrawer: vi.fn(),
  deleteChannel: vi.fn((_token: string, _channelId: string) => Effect.void),
  pathname: '/',
  voice: {
    channelId: 'voice-main' as string | null,
    status: 'connected' as 'idle' | 'connecting' | 'connected',
    join: vi.fn(async () => {}),
  },
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    params,
    search: _search,
    to: _to,
    ...props
  }: {
    children: ReactNode
    params: { channelId: string }
    search?: unknown
    to?: string
  } & React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={`/c/${params.channelId}`} {...props}>
      {children}
    </a>
  ),
  useNavigate: () => mocks.navigate,
  useMatch: () => null,
  useRouterState: ({ select }: { select: (state: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: mocks.pathname } }),
}))

vi.mock('#/features/auth/auth-context', () => ({
  useAuth: () => ({
    session: { token: 'session-token' },
    user: { _id: 'user-1', username: 'alice' },
  }),
}))

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}))

vi.mock('#/features/api/channels-api', () => ({
  deleteChannelEffect: (...args: [string, string]) =>
    mocks.deleteChannel(...args),
}))

vi.mock('#/features/api/sync-api', () => ({
  ackChannelEffect: vi.fn(() => Effect.void),
}))

vi.mock('#/features/api/invites-api', () => ({
  createChannelInviteEffect: vi.fn(() => Effect.succeed({ _id: 'invite-1' })),
}))

vi.mock('#/lib/clipboard', () => ({
  writeClipboardTextEffect: vi.fn(() => Effect.void),
}))

vi.mock('#/features/voice/voice-session-context', () => ({
  useVoiceSession: () => mocks.voice,
}))

vi.mock('#/features/navigation/mobile-voice-channel-drawer-context', () => ({
  useOptionalMobileVoiceChannelDrawer: () => ({
    openVoiceChannelDrawer: mocks.openVoiceChannelDrawer,
    closeVoiceChannelDrawer: vi.fn(),
    channelId: null,
  }),
}))

vi.mock('#/components/channels/channel-settings-dialog', () => ({
  ChannelSettingsDialog: () => null,
}))

vi.mock('#/components/voice/voice-channel-preview', () => ({
  VoiceChannelPreview: () => null,
}))

vi.mock('@syrnike13/ui/primitives/context-menu', () => ({
  ContextMenu: ({ children }: { children: ReactNode }) => <>{children}</>,
  ContextMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  ContextMenuItem: ({
    children,
    onClick,
  }: {
    children: ReactNode
    onClick?: () => void
    variant?: string
  }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  ContextMenuCheckboxItem: ({
    children,
    checked,
    onCheckedChange,
  }: {
    children: ReactNode
    checked?: boolean
    closeOnClick?: boolean
    onCheckedChange?: (checked: boolean) => void
  }) => (
    <div aria-checked={Boolean(checked)} onClick={() => onCheckedChange?.(!checked)}>
      {children}
    </div>
  ),
  ContextMenuRadioGroup: ({
    children,
  }: {
    children: ReactNode
    value?: string
    onValueChange?: (value: string) => void
  }) => <div role="group">{children}</div>,
  ContextMenuRadioItem: ({
    children,
  }: {
    children: ReactNode
    value?: string
    closeOnClick?: boolean
  }) => <div>{children}</div>,
  ContextMenuSeparator: () => null,
  ContextMenuSub: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ContextMenuSubContent: ({ children }: { children: ReactNode; className?: string }) => (
    <div>{children}</div>
  ),
  ContextMenuSubTrigger: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({
    children,
    render,
  }: {
    children?: ReactNode
    render?: ReactNode
  }) => <>{render ?? children}</>,
}))

vi.mock('@syrnike13/ui/primitives/dialog', () => ({
  Dialog: ({
    children,
    open,
  }: {
    children: ReactNode
    open?: boolean
  }) => (open ? <>{children}</> : null),
  DialogContent: ({ children }: { children: ReactNode }) => (
    <div role="dialog">{children}</div>
  ),
  DialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  DialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}))

const voiceChannel = {
  _id: 'voice-main',
  channel_type: 'TextChannel',
  server: 'server-1',
  name: 'main',
  voice: { max_users: null },
} as Channel

const textServerChannel = {
  _id: 'text-general',
  channel_type: 'TextChannel',
  server: 'server-1',
  name: 'general',
  description: null,
  nsfw: false,
  slowmode: 0,
  default_permissions: null,
} satisfies Extract<Channel, { channel_type: 'TextChannel' }>

const directMessageChannel = {
  _id: 'dm-call',
  channel_type: 'DirectMessage',
  active: true,
  recipients: ['user-1', 'caller-user'],
} as Channel

const groupChannel = {
  _id: 'group-call',
  channel_type: 'Group',
  active: true,
  name: 'Команда',
  owner: 'user-1',
  recipients: ['user-1', 'caller-user', 'friend-user'],
} as Channel

function renderVoiceItem(activeChannelId = 'text-general') {
  render(
    <ChannelSidebarItem
      channel={voiceChannel}
      activeChannelId={activeChannelId}
      users={{}}
      currentUserId="user-1"
      unreads={{}}
    />,
  )
}

function upsertTextServerChannel(channel = textServerChannel) {
  syncStore.upsertServer({
    _id: 'server-1',
    name: 'Server',
    owner: 'user-1',
    channels: [channel._id],
    default_permissions: 0,
  } as never)
  syncStore.upsertMembers([
    {
      _id: { server: 'server-1', user: 'user-1' },
      joined_at: '2024-01-01T00:00:00Z',
    } as never,
  ])
  syncStore.upsertChannel(channel)
}

describe('ChannelSidebarItem voice navigation', () => {
  beforeEach(() => {
    syncStore.reset()
    grantAllAuthorizationForTest({
      serverIds: ['server-1'],
      channelIds: ['voice-main', 'text-general', 'text-private'],
    })
    mocks.navigate.mockClear()
    mocks.join.mockClear()
    mocks.openVoiceChannelDrawer.mockClear()
    mocks.deleteChannel.mockReturnValue(Effect.void)
    mocks.deleteChannel.mockClear()
    mocks.pathname = '/'
    mocks.voice.channelId = 'voice-main'
    mocks.voice.status = 'connected'
    mocks.voice.join = mocks.join
  })

  afterEach(() => {
    cleanup()
    syncStore.reset()
    vi.restoreAllMocks()
  })

  it('reasserts the selected intent when opening the connected channel', () => {
    renderVoiceItem('text-general')

    fireEvent.click(screen.getByRole('link', { name: 'main' }))

    expect(mocks.join).toHaveBeenCalledWith('voice-main')
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/c/$channelId',
      params: { channelId: 'voice-main' },
      search: { m: undefined },
    })
  })

  it('keeps regular channel names muted until hover or selection', () => {
    mocks.voice.channelId = null
    mocks.voice.status = 'idle'
    renderVoiceItem('text-general')

    const link = screen.getByRole('link', { name: 'main' })
    const row = link

    expect(row?.className).toContain('text-muted-foreground')
    expect(row?.className).toContain('hover:text-sidebar-accent-foreground')
    expect(row?.className).toContain('font-normal')
    expect(row?.getAttribute('data-active')).toBeNull()
  })

  it('uses the medium weight only for the active channel', () => {
    mocks.voice.channelId = null
    mocks.voice.status = 'idle'
    renderVoiceItem('voice-main')

    const row = screen.getByRole('link', { name: 'main' })

    expect(row?.className).toContain('data-active:font-medium')
    expect(row?.hasAttribute('data-active')).toBe(true)
  })

  it('renders the connected voice channel name in foreground', () => {
    mocks.voice.channelId = 'voice-main'
    mocks.voice.status = 'connected'
    renderVoiceItem('text-general')

    const row = screen.getByRole('link', { name: 'main' })

    expect(row?.className).toContain('text-foreground')
    expect(row?.className).not.toContain('text-muted-foreground')
    expect(row?.className).toContain('font-normal')
    expect(row?.getAttribute('data-active')).toBeNull()
  })

  it('reasserts the selected intent when reopening its voice screen', () => {
    renderVoiceItem('voice-main')

    fireEvent.click(screen.getByRole('link', { name: 'main' }))

    expect(mocks.join).toHaveBeenCalledWith('voice-main')
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/c/$channelId',
      params: { channelId: 'voice-main' },
      search: { m: undefined },
    })
  })

  it('joins the voice channel without opening the voice screen', () => {
    mocks.voice.channelId = null
    mocks.voice.status = 'idle'
    renderVoiceItem('text-general')

    fireEvent.click(screen.getByRole('link', { name: 'main' }))

    expect(mocks.join).toHaveBeenCalledWith('voice-main')
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('opens mobile voice drawer instead of navigating on mobile route', () => {
    mocks.pathname = '/m/'
    mocks.voice.channelId = null
    mocks.voice.status = 'idle'
    renderVoiceItem('text-general')

    fireEvent.click(screen.getByRole('link', { name: 'main' }))

    expect(mocks.openVoiceChannelDrawer).toHaveBeenCalledWith('voice-main')
    expect(mocks.navigate).not.toHaveBeenCalled()
    expect(mocks.join).not.toHaveBeenCalled()
  })

  it('opens voice channel chat from the sidebar action button', () => {
    const requestOpen = vi.spyOn(
      voiceChannelChatIntent,
      'requestVoiceChannelChatOpen',
    )

    renderVoiceItem('text-general')

    fireEvent.click(screen.getByRole('button', { name: 'Открыть чат' }))

    expect(requestOpen).toHaveBeenCalledWith('voice-main')
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: '/c/$channelId',
      params: { channelId: 'voice-main' },
      search: { m: undefined },
    })
    expect(mocks.join).not.toHaveBeenCalled()

    requestOpen.mockRestore()
  })

  it('opens voice channel chat without navigating when already active', () => {
    const requestOpen = vi.spyOn(
      voiceChannelChatIntent,
      'requestVoiceChannelChatOpen',
    )

    renderVoiceItem('voice-main')

    fireEvent.click(screen.getByRole('button', { name: 'Открыть чат' }))

    expect(requestOpen).toHaveBeenCalledWith('voice-main')
    expect(mocks.navigate).not.toHaveBeenCalled()

    requestOpen.mockRestore()
  })

  it('keeps modifier-click navigation native', () => {
    renderVoiceItem('text-general')
    const link = screen.getByRole('link', { name: 'main' })
    link.addEventListener('click', (event) => event.preventDefault())

    fireEvent.click(link, {
      ctrlKey: true,
    })

    expect(mocks.join).not.toHaveBeenCalled()
    expect(mocks.navigate).not.toHaveBeenCalled()
  })

  it('marks incoming direct calls in the channel row', () => {
    const call = {
      channelId: 'dm-call',
      initiatorId: 'caller-user',
      phase: 'ringing' as const,
      startedAt: '2026-06-12T10:00:00.000Z',
      recipients: ['user-1'],
      declinedRecipients: [],
    }
    syncStore.setVoiceCall(call)

    render(
      <ChannelSidebarItem
        channel={directMessageChannel}
        activeChannelId="text-general"
        users={{
          'caller-user': {
            _id: 'caller-user',
            username: 'test_isa',
            discriminator: '0002',
            relationship: 'Friend',
            online: true,
          },
        }}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(screen.getByTitle('Входящий звонок')).toBeTruthy()
  })

  it('does not mark dismissed incoming direct calls in the channel row', () => {
    const call = {
      channelId: 'dm-call',
      initiatorId: 'caller-user',
      phase: 'ringing' as const,
      startedAt: '2026-06-12T10:00:00.000Z',
      recipients: ['user-1'],
      declinedRecipients: [],
    }
    syncStore.setVoiceCall(call)
    syncStore.dismissVoiceCall(call)

    render(
      <ChannelSidebarItem
        channel={directMessageChannel}
        activeChannelId="text-general"
        users={{
          'caller-user': {
            _id: 'caller-user',
            username: 'test_isa',
            discriminator: '0002',
            relationship: 'Friend',
            online: true,
          },
        }}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(screen.queryByTitle('Входящий звонок')).toBeNull()
  })

  it('marks active direct calls in the channel row', () => {
    syncStore.setVoiceCall({
      channelId: 'dm-call',
      initiatorId: 'caller-user',
      phase: 'active',
      startedAt: '2026-06-12T10:00:00.000Z',
      recipients: [],
      declinedRecipients: [],
    })

    render(
      <ChannelSidebarItem
        channel={directMessageChannel}
        activeChannelId="text-general"
        users={{
          'caller-user': {
            _id: 'caller-user',
            username: 'test_isa',
            discriminator: '0002',
            relationship: 'Friend',
            online: true,
          },
        }}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(screen.getByTitle('Идёт звонок')).toBeTruthy()
  })

  it('marks active calls after hiding the same ringing phase', () => {
    const ringingCall = {
      channelId: 'dm-call',
      initiatorId: 'caller-user',
      phase: 'ringing' as const,
      startedAt: '2026-06-12T10:00:00.000Z',
      recipients: ['user-1'],
      declinedRecipients: [],
    }
    syncStore.dismissVoiceCall(ringingCall)
    syncStore.setVoiceCall({
      ...ringingCall,
      phase: 'active',
      recipients: [],
    })

    render(
      <ChannelSidebarItem
        channel={directMessageChannel}
        activeChannelId="text-general"
        users={{
          'caller-user': {
            _id: 'caller-user',
            username: 'test_isa',
            discriminator: '0002',
            relationship: 'Friend',
            online: true,
          },
        }}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(screen.getByTitle('Идёт звонок')).toBeTruthy()
  })

  it('renders group direct messages with a group icon in the channel row', () => {
    render(
      <ChannelSidebarItem
        channel={groupChannel}
        activeChannelId="group-call"
        users={{}}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(screen.getByRole('link', { name: 'Команда' })).toBeTruthy()
    expect(screen.getByTitle('Групповой чат')).toBeTruthy()
  })

  it('marks restricted text channels with a locked text icon', () => {
    const channel = {
      ...textServerChannel,
      _id: 'text-private',
      name: 'private',
      default_permissions: {
        a: 0,
        d: ChannelPermission.ViewChannel,
      },
    } satisfies Extract<Channel, { channel_type: 'TextChannel' }>

    syncStore.upsertServer({
      _id: 'server-1',
      name: 'Server',
      owner: 'other-user',
      channels: [channel._id],
      default_permissions: ChannelPermission.ViewChannel,
    } as never)
    syncStore.upsertMembers([
      {
        _id: { server: 'server-1', user: 'user-1' },
        joined_at: '2024-01-01T00:00:00Z',
      } as never,
    ])
    syncStore.upsertChannel(channel)

    render(
      <ChannelSidebarItem
        channel={channel}
        activeChannelId="other-channel"
        users={{}}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(screen.getByRole('link', { name: 'private' })).toBeTruthy()
    expect(screen.getByTitle('Закрытый текстовый канал')).toBeTruthy()
  })

  it('shows mentions with the unread indicator and without a count badge', () => {
    const channel = {
      ...textServerChannel,
      last_message_id: 'message-3',
    } satisfies Extract<Channel, { channel_type: 'TextChannel' }>

    upsertTextServerChannel(channel)
    syncStore.setUnreads([
      {
        _id: { channel: channel._id, user: 'user-1' },
        last_id: 'message-3',
        mentions: ['message-2', 'message-3'],
      },
    ])

    render(
      <ChannelSidebarItem
        channel={channel}
        activeChannelId="other-channel"
        users={{}}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    const item = document.querySelector('[data-channel-sidebar-item]')

    expect(screen.queryByText('2')).toBeNull()
    expect(
      item
        ?.querySelector('[data-slot="rail-indicator"]')
        ?.hasAttribute('data-unread'),
    ).toBe(true)
    expect(item?.querySelector('[data-slot="badge"]')).toBeNull()
  })

  it.each([
    ['text', textServerChannel],
    ['voice', voiceChannel],
  ])(
    'shows unread %s channels with a static rail indicator instead of a dot',
    (_, baseChannel) => {
      const channel = {
        ...baseChannel,
        last_message_id: 'message-2',
      } as Channel

      upsertTextServerChannel(channel as typeof textServerChannel)
      syncStore.setUnreads([
        {
          _id: { channel: channel._id, user: 'user-1' },
          last_id: 'message-1',
          mentions: [],
        },
      ])

      render(
        <ChannelSidebarItem
          channel={channel}
          activeChannelId="other-channel"
          users={{}}
          currentUserId="user-1"
          unreads={{}}
        />,
      )

      const item = document.querySelector('[data-channel-sidebar-item]')
      const indicator = item?.querySelector('[data-slot="rail-indicator"]')

      expect(indicator?.hasAttribute('data-unread')).toBe(true)
      expect(indicator?.className).toContain('h-2')
      expect(indicator?.className).toContain('opacity-100')
      expect(indicator?.className).toContain('-left-2')
      expect(indicator?.className).not.toContain('-left-1')
      expect(indicator?.className).not.toContain('group-hover:')
      expect(item?.querySelector('[data-slot="badge"]')).toBeNull()
    },
  )

  it('does not show the unread indicator on the selected channel', () => {
    const channel = {
      ...textServerChannel,
      last_message_id: 'message-2',
    } satisfies Extract<Channel, { channel_type: 'TextChannel' }>

    upsertTextServerChannel(channel)
    syncStore.setUnreads([
      {
        _id: { channel: channel._id, user: 'user-1' },
        last_id: 'message-1',
        mentions: [],
      },
    ])

    render(
      <ChannelSidebarItem
        channel={channel}
        activeChannelId={channel._id}
        users={{}}
        currentUserId="user-1"
        unreads={{}}
      />,
    )

    expect(document.querySelector('[data-slot="rail-indicator"]')).toBeNull()
  })

  it('opens a delete confirmation dialog from the channel context menu', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    upsertTextServerChannel()

    render(
      <ChannelSidebarItem
        channel={textServerChannel}
        activeChannelId="other-channel"
        users={{}}
        currentUserId="user-1"
        unreads={{}}
        canManage
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Удалить канал' }))

    expect(confirmSpy).not.toHaveBeenCalled()
    expect(mocks.deleteChannel).not.toHaveBeenCalled()

    const dialog = screen.getByRole('dialog')
    expect(dialog.textContent).toContain('general')

    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Удалить канал' }),
    )

    await waitFor(() => {
      expect(mocks.deleteChannel).toHaveBeenCalledWith(
        'session-token',
        'text-general',
      )
    })
    expect(syncStore.getState().channels['text-general']).toBeUndefined()
  })
})
