import type { Channel, Message, User } from '@syrnike13/api-types'
import { Effect } from 'effect'

import {
  searchChannelMessagesEffect,
  searchServerMessagesEffect,
  type ServerMessageSearchOptions,
} from '#/features/api/messages-api'
import type { Translator } from '@syrnike13/ui/i18n'

import { channelLabelForMessage } from '#/features/command-palette/build-command-items'
import { listServerTextChannelIds } from '#/features/sync/selectors'
import type { SyncState } from '#/features/sync/types'
import { ApiError } from '#/lib/api/client'

export type ServerMessageSearchHit = {
  message: Message
  channelId: string
  channelLabel: string
}

export type SearchQueryContext = {
  /** Only a server scope can resolve `in:#channel`; a channel scope has one channel. */
  scope: 'server' | 'channel'
  serverId?: string
  channels?: Record<string, Channel>
  users?: Record<string, User>
}

export type ParsedSearchQuery = {
  /** Free text left after the filter tokens were removed. */
  query?: string
  /** User id resolved from `from:`. */
  author?: string
  /** Channel id resolved from `in:`. */
  channel?: string
  hasAttachment: boolean
  hasLink: boolean
  /** Free-text words, used to highlight matches in result snippets. */
  terms: string[]
}

/** The API rejects longer queries, so the free text is clamped instead. */
const MAX_QUERY_LENGTH = 64

const ATTACHMENT_KINDS = new Set(['file', 'files', 'attachment', 'attachments'])
const LINK_KINDS = new Set(['link', 'links'])

function resolveAuthor(
  value: string,
  users: Record<string, User> | undefined,
): string | undefined {
  if (!users) return undefined
  const needle = value.toLowerCase()
  for (const user of Object.values(users)) {
    if (user.username?.toLowerCase() === needle) return user._id
    if (user.display_name?.toLowerCase() === needle) return user._id
  }
  return undefined
}

function resolveChannel(
  value: string,
  channels: Record<string, Channel> | undefined,
  serverId: string | undefined,
): string | undefined {
  if (!channels || !serverId) return undefined
  const needle = value.toLowerCase()
  for (const channel of Object.values(channels)) {
    if (channel.channel_type !== 'TextChannel') continue
    if (channel.server !== serverId) continue
    if (channel.name.toLowerCase() === needle) return channel._id
  }
  return undefined
}

/**
 * Splits a raw search input into API filters and free text.
 *
 * Recognised tokens are `from:username` / `from:@username`, `in:#channel`
 * (server scope only) and `has:file` / `has:attachment` / `has:link`.
 * A token whose value cannot be resolved stays plain text, so an unknown
 * `from:` never silently hides results.
 */
export function parseSearchQuery(
  raw: string,
  context: SearchQueryContext,
): ParsedSearchQuery {
  const parsed: ParsedSearchQuery = {
    hasAttachment: false,
    hasLink: false,
    terms: [],
  }
  const words: string[] = []

  for (const token of raw.trim().split(/\s+/)) {
    if (!token) continue
    const separator = token.indexOf(':')
    const key = separator > 0 ? token.slice(0, separator).toLowerCase() : ''
    const value = separator > 0 ? token.slice(separator + 1) : ''

    if (key === 'from' && value) {
      const author = resolveAuthor(value.replace(/^@/, ''), context.users)
      if (author) {
        parsed.author = author
        continue
      }
    } else if (key === 'in' && value && context.scope === 'server') {
      const channel = resolveChannel(
        value.replace(/^#/, ''),
        context.channels,
        context.serverId,
      )
      if (channel) {
        parsed.channel = channel
        continue
      }
    } else if (key === 'has' && value) {
      const kind = value.toLowerCase()
      if (ATTACHMENT_KINDS.has(kind)) {
        parsed.hasAttachment = true
        continue
      }
      if (LINK_KINDS.has(kind)) {
        parsed.hasLink = true
        continue
      }
    }

    words.push(token)
  }

  const query = words.join(' ').slice(0, MAX_QUERY_LENGTH)
  if (query) parsed.query = query

  const seen = new Set<string>()
  for (const word of words) {
    const lower = word.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    parsed.terms.push(word)
  }

  return parsed
}

/** The server endpoint refuses a search without any predicate. */
export function hasSearchPredicate(parsed: ParsedSearchQuery): boolean {
  return Boolean(
    parsed.query ||
      parsed.author ||
      parsed.hasAttachment ||
      parsed.hasLink,
  )
}

type SearchServerMessagesOptions = {
  limit?: number
  /** Oldest message id of the previous page. */
  before?: string
  /** Only used by the per-channel fallback of an older server. */
  limitPerChannel?: number
  /** Only used by the per-channel fallback of an older server. */
  maxChannels?: number
}

const DEFAULT_LIMIT = 25

/**
 * An older backend has no `POST /servers/<id>/search`; it answers 404 or 405,
 * and only then is the per-channel fan-out worth its cost.
 */
function isServerSearchUnavailable(error: unknown): boolean {
  return (
    error instanceof ApiError && (error.status === 404 || error.status === 405)
  )
}

function labelForChannel(
  state: SyncState,
  channelId: string,
  currentUserId: string | undefined,
  t: Translator,
): string {
  const channel = state.channels[channelId]
  return channel
    ? channelLabelForMessage(channel, state, currentUserId, t)
    : t('channelFallback')
}

function serverSearchRequest(
  parsed: ParsedSearchQuery,
  options: SearchServerMessagesOptions,
): ServerMessageSearchOptions {
  const request: ServerMessageSearchOptions = {
    limit: options.limit ?? DEFAULT_LIMIT,
  }
  if (parsed.query) request.query = parsed.query
  if (parsed.author) request.author = parsed.author
  if (parsed.channel) request.channel = parsed.channel
  if (parsed.hasAttachment) request.has_attachment = true
  if (parsed.hasLink) request.has_link = true
  if (options.before) request.before = options.before
  return request
}

/** Oldest id of a page: the cursor of the next one. */
export function oldestMessageId(messages: readonly Message[]): string | undefined {
  let oldest: string | undefined
  for (const message of messages) {
    if (oldest === undefined || message._id < oldest) oldest = message._id
  }
  return oldest
}

export const searchServerMessages = Effect.fn('messages.searchServer')(
  function*(
    token: string,
    state: SyncState,
    serverId: string,
    parsed: ParsedSearchQuery,
    currentUserId: string | undefined,
    options: SearchServerMessagesOptions,
    t: Translator,
  ) {
    const limit = options.limit ?? DEFAULT_LIMIT

    if (!hasSearchPredicate(parsed)) {
      return { hits: [], users: [], hasMore: false }
    }

    const fromServerEndpoint = searchServerMessagesEffect(
      token,
      serverId,
      serverSearchRequest(parsed, options),
    ).pipe(
      Effect.map(({ messages, users }) => ({
        hits: messages.map((message) => ({
          message,
          channelId: message.channel,
          channelLabel: labelForChannel(
            state,
            message.channel,
            currentUserId,
            t,
          ),
        })),
        users: [...users],
        hasMore: messages.length >= limit,
      })),
    )

    const fromChannels = Effect.gen(function*() {
      const limitPerChannel = options.limitPerChannel ?? 8
      const maxChannels = options.maxChannels ?? 24
      const channelIds = listServerTextChannelIds(state, serverId)
        .filter((channelId) => !parsed.channel || channelId === parsed.channel)
        .slice(0, maxChannels)

      if (channelIds.length === 0) {
        return { hits: [], users: [], hasMore: false }
      }

      const batches = yield* Effect.all(
        channelIds.map((channelId) =>
          searchChannelMessagesEffect(token, channelId, {
            query: parsed.query,
            has_attachment: parsed.hasAttachment || undefined,
            has_link: parsed.hasLink || undefined,
            limit: limitPerChannel,
          }).pipe(
            Effect.map(({ messages, users }) => ({
              users: [...users],
              hits: messages
                .filter(
                  (message) =>
                    !parsed.author || message.author === parsed.author,
                )
                .map((message) => ({
                  message,
                  channelId,
                  channelLabel: labelForChannel(
                    state,
                    channelId,
                    currentUserId,
                    t,
                  ),
                })),
            })),
            Effect.catch(() => Effect.succeed({ users: [], hits: [] })),
          ),
        ),
        { concurrency: 'unbounded' },
      )

      const usersById = new Map<string, User>()
      const hits: ServerMessageSearchHit[] = []

      for (const batch of batches) {
        for (const user of batch.users) usersById.set(user._id, user)
        hits.push(...batch.hits)
      }

      hits.sort((a, b) => b.message._id.localeCompare(a.message._id))

      return {
        hits: hits.slice(0, 50),
        users: [...usersById.values()],
        hasMore: false,
      }
    })

    return yield* fromServerEndpoint.pipe(
      Effect.catch((error) =>
        isServerSearchUnavailable(error) ? fromChannels : Effect.fail(error),
      ),
    )
  },
)
