import type { User } from '@syrnike13/api-types'
import { Effect } from 'effect'
import { toast } from 'sonner'

import {
  acceptFriendRequestEffect,
  blockUserEffect,
  removeFriendOrRequestEffect,
  sendFriendRequestEffect,
  unblockUserEffect,
} from '#/features/api/users-api'
import { appTranslator } from '#/features/i18n/module-translator'
import { syncStore } from '#/features/sync/sync-store'
import { apiErrorMessage } from '#/lib/api/error-message'

export type FriendActionDeps = {
  acceptFriendRequest: typeof acceptFriendRequestEffect
  removeFriendOrRequest: typeof removeFriendOrRequestEffect
  blockUser: typeof blockUserEffect
  sendFriendRequest: typeof sendFriendRequestEffect
  unblockUser: typeof unblockUserEffect
  upsertUser: (user: User) => void
  /** Error-only feedback sink; defaults to the global toast. */
  notifyError?: (message: string) => void
}

const defaultDeps: FriendActionDeps = {
  acceptFriendRequest: acceptFriendRequestEffect,
  removeFriendOrRequest: removeFriendOrRequestEffect,
  blockUser: blockUserEffect,
  sendFriendRequest: sendFriendRequestEffect,
  unblockUser: unblockUserEffect,
  upsertUser: syncStore.upsertUser,
  notifyError: (message) => {
    toast.error(message)
  },
}

function friendRequestUsername(user: User) {
  return user.username
}

const runFriendAction = Effect.fn('friends.runAction')(
  function*(
    request: () => Effect.Effect<User, unknown>,
    deps: FriendActionDeps,
    errorKey: string,
  ) {
    const action = Effect.gen(function*() {
      const updatedUser = yield* request()
      yield* Effect.try({
        try: () => {
          deps.upsertUser(updatedUser)
        },
        catch: (cause) => cause,
      })
      return updatedUser
    })

    return yield* action.pipe(
      // The failure still propagates; callers only close their busy state.
      Effect.tapError((error) =>
        Effect.sync(() => {
          const notifyError =
            deps.notifyError ??
            ((message: string) => {
              toast.error(message)
            })
          notifyError(
            apiErrorMessage(error, appTranslator('friends')(errorKey)),
          )
        }),
      ),
    )
  },
)

export function sendFriendRequestToUser(
  token: string,
  user: User,
  deps: FriendActionDeps = defaultDeps,
) {
  return sendFriendRequestByUsername(
    token,
    friendRequestUsername(user),
    deps,
  )
}

export function sendFriendRequestByUsername(
  token: string,
  username: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.sendFriendRequest(token, username),
    deps,
    'requestSendError',
  )
}

export function acceptIncomingFriendRequest(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.acceptFriendRequest(token, userId),
    deps,
    'requestAcceptError',
  )
}

export function declineIncomingFriendRequest(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.removeFriendOrRequest(token, userId),
    deps,
    'requestDeclineError',
  )
}

export function cancelOutgoingFriendRequest(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.removeFriendOrRequest(token, userId),
    deps,
    'requestCancelError',
  )
}

export function removeFriend(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.removeFriendOrRequest(token, userId),
    deps,
    'friendRemoveError',
  )
}

export function blockIncomingFriendRequest(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return blockUserRelationship(token, userId, deps)
}

export function blockUserRelationship(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.blockUser(token, userId),
    deps,
    'userBlockError',
  )
}

export function unblockBlockedUser(
  token: string,
  userId: string,
  deps: FriendActionDeps = defaultDeps,
) {
  return runFriendAction(
    () => deps.unblockUser(token, userId),
    deps,
    'userUnblockError',
  )
}
