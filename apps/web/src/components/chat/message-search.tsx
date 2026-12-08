import { useNavigate } from '@tanstack/react-router'
import { useTranslations } from '@syrnike13/ui/i18n'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Message, User } from '@syrnike13/api-types'
import { Effect, Fiber } from 'effect'
import { toast } from 'sonner'

import { SearchIcon } from '#/components/icons'
import { Button } from '@syrnike13/ui/primitives/button'
import { Empty, EmptyDescription } from '@syrnike13/ui/primitives/empty'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@syrnike13/ui/primitives/input-group'
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemOverlay,
  ItemTitle,
} from '@syrnike13/ui/primitives/item'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@syrnike13/ui/primitives/popover'
import { ScrollArea } from '@syrnike13/ui/primitives/scroll-area'
import { useAuth } from '#/features/auth/auth-context'
import { searchChannelMessagesEffect } from '#/features/api/messages-api'
import { useAppRoutePrefix } from '#/features/navigation/route-prefix'
import {
  hasSearchPredicate,
  oldestMessageId,
  parseSearchQuery,
  searchServerMessages,
  type ParsedSearchQuery,
} from '#/features/search/server-message-search'
import { splitHighlightedText } from '#/features/search/search-highlight'
import { syncStore, useSyncStore } from '#/features/sync/sync-store'
import { renderMessageContent } from '#/lib/message-markdown'
import { serverChannelServerId } from '#/lib/channel-voice'

/** Where the search looks: one channel (DM, group) or every text channel of a server. */
export type MessageSearchScope =
  | { kind: 'channel'; channelId: string }
  | { kind: 'server'; serverId: string }

type SearchHit = { channelId: string; channelLabel?: string; message: Message }

const MIN_QUERY_LENGTH = 2
const PAGE_SIZE = 25

function hitKey(hit: SearchHit) {
  return `${hit.channelId}:${hit.message._id}`
}

function mergeHits(current: SearchHit[], next: SearchHit[]) {
  const seen = new Set(current.map(hitKey))
  return [...current, ...next.filter((hit) => !seen.has(hitKey(hit)))]
}

function useMessageSearch(
  scope: MessageSearchScope,
  token: string,
  query: string,
  active: boolean,
) {
  const t = useTranslations('chat')
  const auth = useAuth()
  const channels = useSyncStore((s) => s.channels)
  const storeUsers = useSyncStore((s) => s.users)
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [page, setPage] = useState<{
    query: string
    scopeKey: string
    before?: string
  } | null>(null)

  const scopeKey = scope.kind === 'channel' ? scope.channelId : scope.serverId
  const serverId = scope.kind === 'server' ? scope.serverId : undefined

  const parsed = useMemo(
    () =>
      parseSearchQuery(query, {
        scope: scope.kind,
        serverId,
        channels,
        users: storeUsers,
      }),
    [channels, query, scope.kind, serverId, storeUsers],
  )

  // A cursor only belongs to the query and scope it was fetched for.
  const before =
    page && page.query === query && page.scopeKey === scopeKey
      ? page.before
      : undefined
  const ready =
    query.trim().length >= MIN_QUERY_LENGTH && hasSearchPredicate(parsed)

  useEffect(() => {
    if (!active || !ready) {
      setHits([])
      setSearching(false)
      setLoadingMore(false)
      setFailed(false)
      setHasMore(false)
      return
    }

    const search =
      scope.kind === 'channel'
        ? searchChannelMessagesEffect(token, scope.channelId, {
            query: parsed.query,
            has_attachment: parsed.hasAttachment || undefined,
            has_link: parsed.hasLink || undefined,
            limit: PAGE_SIZE,
            before,
          }).pipe(
            Effect.map(({ messages, users }) => ({
              users: [...users],
              hits: messages
                // The channel endpoint has no author filter, so it is applied here.
                .filter(
                  (message) =>
                    !parsed.author || message.author === parsed.author,
                )
                .map((message) => ({ channelId: scope.channelId, message })),
              hasMore: messages.length >= PAGE_SIZE,
            })),
          )
        : searchServerMessages(
            token,
            syncStore.getState(),
            scope.serverId,
            parsed,
            auth.user?._id,
            { limit: PAGE_SIZE, before },
            t,
          )

    const fiber = Effect.runFork(
      Effect.sync(() => {
        if (before) {
          setLoadingMore(true)
          return
        }
        setHits([])
        setHasMore(false)
        setFailed(false)
        setSearching(true)
      }).pipe(
        Effect.andThen(Effect.sleep(250)),
        Effect.andThen(search),
        Effect.matchEffect({
          onFailure: () =>
            Effect.sync(() => {
              setSearching(false)
              setLoadingMore(false)
              setFailed(true)
              setHasMore(false)
              toast.error(t('searchFailed'))
            }),
          onSuccess: (result) =>
            Effect.sync(() => {
              syncStore.upsertUsers(result.users)
              setHits((current) =>
                before ? mergeHits(current, result.hits) : result.hits,
              )
              setHasMore(result.hasMore)
              setSearching(false)
              setLoadingMore(false)
              setFailed(false)
            }),
        }),
      ),
    )
    return () => {
      Effect.runFork(Fiber.interrupt(fiber))
    }
    // `scope` is identified by `scopeKey`.
  }, [
    active,
    auth.user?._id,
    before,
    parsed,
    ready,
    scopeKey,
    t,
    token,
  ])

  function loadMore() {
    const oldest = oldestMessageId(hits.map((hit) => hit.message))
    if (!oldest) return
    setPage({ query, scopeKey, before: oldest })
  }

  return { hits, searching, loadingMore, failed, hasMore, parsed, loadMore }
}

function HighlightedText({
  text,
  terms,
}: {
  text: string
  terms: readonly string[]
}) {
  return (
    <>
      {splitHighlightedText(text, terms).map((segment, index) =>
        segment.match ? (
          <mark
            key={index}
            className="rounded-xs bg-primary/20 px-0.5 text-foreground"
          >
            {segment.text}
          </mark>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  )
}

function SearchResults({
  query,
  hint,
  parsed,
  hits,
  searching,
  loadingMore,
  failed,
  hasMore,
  users,
  onOpen,
  onLoadMore,
}: {
  query: string
  hint: string
  parsed: ParsedSearchQuery
  hits: SearchHit[]
  searching: boolean
  loadingMore: boolean
  failed: boolean
  hasMore: boolean
  users: Record<string, User>
  onOpen: (hit: SearchHit) => void
  onLoadMore: () => void
}) {
  const t = useTranslations('chat')
  const emojis = useSyncStore((s) => s.emojis)
  const channels = useSyncStore((s) => s.channels)
  const servers = useSyncStore((s) => s.servers)
  const typed = query.trim().length >= MIN_QUERY_LENGTH
  const ready = typed && hasSearchPredicate(parsed)

  const state = !typed
    ? t('minChars')
    : !ready
      ? t('searchNoCriteria')
      : failed
        ? t('searchFailed')
        : searching
          ? t('searching')
          : hits.length === 0
            ? t('nothingFound')
            : null

  return (
    <>
      <p className="px-1 pb-1 text-xs text-muted-foreground">{hint}</p>
      {state ? (
        <Empty size="sm">
          <EmptyDescription>{state}</EmptyDescription>
        </Empty>
      ) : (
        <>
          <ScrollArea className="max-h-96">
            <ul className="flex flex-col gap-0.5">
              {hits.map((hit) => {
                const author = hit.message.user ?? users[hit.message.author]
                const name =
                  author?.display_name ?? author?.username ?? t('unknownAuthor')
                const serverId = serverChannelServerId(channels[hit.channelId])
                return (
                  <Item
                    key={hitKey(hit)}
                    size="sm"
                    render={<li />}
                  >
                    <ItemOverlay aria-label={name} onClick={() => onOpen(hit)} />
                    <ItemContent>
                      <ItemTitle>
                        {hit.channelLabel ? `${hit.channelLabel} · ${name}` : name}
                      </ItemTitle>
                      <ItemDescription>
                        {hit.message.content ? (
                          parsed.terms.length > 0 ? (
                            <HighlightedText
                              text={hit.message.content}
                              terms={parsed.terms}
                            />
                          ) : (
                            renderMessageContent(
                              hit.message.content,
                              users,
                              emojis,
                              {
                                channels,
                                roles: serverId
                                  ? servers[serverId]?.roles
                                  : undefined,
                              },
                            )
                          )
                        ) : (
                          t('noText')
                        )}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                )
              })}
            </ul>
          </ScrollArea>
          {hasMore ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 w-full"
              disabled={loadingMore}
              onClick={onLoadMore}
            >
              {loadingMore ? t('searchLoadingMore') : t('searchLoadMore')}
            </Button>
          ) : null}
        </>
      )}
    </>
  )
}

/**
 * Message search. `field` is the Discord header field: typing in it opens the
 * results under it. `icon` is a compact button that opens the same panel with
 * the field inside (mobile and voice-stage headers).
 */
export function MessageSearch({
  scope,
  token,
  users,
  variant = 'field',
  triggerVariant = 'ghost',
}: {
  scope: MessageSearchScope
  token: string
  users: Record<string, User>
  variant?: 'field' | 'icon'
  /** `media` on the voice stage header. */
  triggerVariant?: 'ghost' | 'media'
}) {
  const t = useTranslations('chat')
  const navigate = useNavigate()
  const prefix = useAppRoutePrefix()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const fieldRef = useRef<HTMLDivElement>(null)
  const resultsId = useId()
  const {
    hits,
    searching,
    loadingMore,
    failed,
    hasMore,
    parsed,
    loadMore,
  } = useMessageSearch(scope, token, query, open)
  const placeholder =
    scope.kind === 'server' ? t('searchServerPlaceholder') : t('searchMessagesPlaceholder')
  const hint =
    scope.kind === 'server' ? t('searchFiltersServer') : t('searchFiltersChannel')

  function close() {
    setOpen(false)
    setQuery('')
  }

  function openHit(hit: SearchHit) {
    close()
    if (scope.kind === 'server') syncStore.setSelectedServerId(scope.serverId)
    void navigate({
      to: `${prefix}/c/$channelId`,
      params: { channelId: hit.channelId },
      search: { m: hit.message._id },
    })
  }

  const field = (
    <InputGroup ref={fieldRef} size="sm">
      <InputGroupInput
        type="search"
        value={query}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-controls={open ? resultsId : undefined}
        autoFocus={variant === 'icon'}
        onFocus={() => setOpen(true)}
        onChange={(event) => {
          setQuery(event.target.value)
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') close()
        }}
      />
      <InputGroupAddon align="inline-end">
        <SearchIcon />
      </InputGroupAddon>
    </InputGroup>
  )

  const results = (
    <SearchResults
      query={query}
      hint={hint}
      parsed={parsed}
      hits={hits}
      searching={searching}
      loadingMore={loadingMore}
      failed={failed}
      hasMore={hasMore}
      users={users}
      onOpen={openHit}
      onLoadMore={loadMore}
    />
  )

  if (variant === 'icon') {
    return (
      <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              variant={triggerVariant}
              size="icon"
              title={t('searchMessages')}
              aria-label={t('searchMessages')}
            />
          }
        >
          <SearchIcon />
        </PopoverTrigger>
        <PopoverContent id={resultsId} align="end" className="w-80">
          {field}
          {results}
        </PopoverContent>
      </Popover>
    )
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        // Pressing the field itself must not close the panel it controls.
        const target = details.event?.target
        if (!next && target instanceof Node && fieldRef.current?.contains(target)) return
        if (next) setOpen(true)
        else close()
      }}
    >
      {field}
      <PopoverContent
        id={resultsId}
        anchor={fieldRef}
        align="end"
        className="w-80"
        initialFocus={false}
        finalFocus={false}
      >
        {results}
      </PopoverContent>
    </Popover>
  )
}
