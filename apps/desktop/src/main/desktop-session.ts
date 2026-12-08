import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { safeStorage } from 'electron'
import {
  DesktopStoredSessionSchema,
  type DesktopStoredSession,
} from '@syrnike13/platform'
import { Effect, Option, Schema } from 'effect'

const SESSION_FILE = 'session.json'
const FileNotFoundErrorSchema = Schema.Struct({
  code: Schema.Literal('ENOENT'),
})
const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
const DesktopStoredSessionJsonSchema = Schema.fromJsonString(
  DesktopStoredSessionSchema,
)
const EncryptedSessionEnvelopeSchema = Schema.Struct({
  version: Schema.Literal(2),
  encoding: Schema.Literal('safeStorage'),
  data: Schema.String.check(Schema.isMinLength(1)),
})
const EncryptedSessionEnvelopeJsonSchema = Schema.fromJsonString(
  EncryptedSessionEnvelopeSchema,
)

export type SessionCipher = {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

function defaultSessionCipher(): SessionCipher | null {
  if (
    typeof safeStorage === 'object' &&
    safeStorage !== null &&
    typeof safeStorage.isEncryptionAvailable === 'function' &&
    typeof safeStorage.encryptString === 'function' &&
    typeof safeStorage.decryptString === 'function'
  ) {
    return safeStorage
  }
  return null
}

export function desktopSessionPath(userDataPath: string) {
  return path.join(userDataPath, SESSION_FILE)
}

function decodeStoredSessionPayload(
  parsed: unknown,
  cipher: SessionCipher | null,
): DesktopStoredSession | null {
  const encrypted = Schema.decodeUnknownOption(EncryptedSessionEnvelopeSchema)(
    parsed,
  )
  if (Option.isSome(encrypted)) {
    if (!cipher || !cipher.isEncryptionAvailable()) {
      return null
    }
    try {
      const decrypted = cipher.decryptString(
        Buffer.from(encrypted.value.data, 'base64'),
      )
      const decoded = Schema.decodeUnknownOption(
        DesktopStoredSessionJsonSchema,
      )(decrypted)
      return Option.isSome(decoded) ? decoded.value : null
    } catch {
      return null
    }
  }

  // Legacy plaintext session file migration path.
  const plaintext = Schema.decodeUnknownOption(DesktopStoredSessionSchema)(
    parsed,
  )
  return Option.isSome(plaintext) ? plaintext.value : null
}

function encodeStoredSessionPayload(
  session: DesktopStoredSession,
  cipher: SessionCipher | null,
): string {
  const serialized = Schema.encodeSync(DesktopStoredSessionJsonSchema)(session)
  if (cipher && cipher.isEncryptionAvailable()) {
    const encrypted = cipher.encryptString(serialized)
    return Schema.encodeSync(EncryptedSessionEnvelopeJsonSchema)({
      version: 2,
      encoding: 'safeStorage',
      data: encrypted.toString('base64'),
    })
  }
  return serialized
}

const readDesktopSessionEffect = Effect.fn('desktopSession.read')(
  function*(filePath: string, cipher: SessionCipher | null = defaultSessionCipher()) {
    const raw = yield* Effect.tryPromise({
      try: () => readFile(filePath, 'utf8'),
      catch: (cause) => cause,
    })
    const parsed = yield* Schema.decodeUnknownEffect(UnknownJsonSchema)(raw)
    return decodeStoredSessionPayload(parsed, cipher)
  },
)

const writeFileAtomicallyEffect = Effect.fn('desktopSession.writeAtomically')(
  function*(filePath: string, content: string) {
    yield* Effect.tryPromise({
      try: () => mkdir(path.dirname(filePath), { recursive: true }),
      catch: (cause) => cause,
    })
    const temporaryPath = `${filePath}.tmp`
    yield* Effect.gen(function*() {
      yield* Effect.tryPromise({
        try: () => writeFile(temporaryPath, content, { encoding: 'utf8', mode: 0o600 }),
        catch: (cause) => cause,
      })
      yield* Effect.tryPromise({
        try: () => rename(temporaryPath, filePath),
        catch: (cause) => cause,
      })
    }).pipe(
      Effect.ensuring(
        Effect.tryPromise({
          try: () => rm(temporaryPath, { force: true }),
          catch: (cause) => cause,
        }).pipe(Effect.ignore),
      ),
    )
  },
)

export const saveDesktopSessionEffect = Effect.fn('desktopSession.save')(
  function*(
    filePath: string,
    session: DesktopStoredSession,
    cipher: SessionCipher | null = defaultSessionCipher(),
  ) {
    if (
      Option.isNone(
        Schema.decodeUnknownOption(DesktopStoredSessionSchema)(session),
      )
    ) {
      return yield* Effect.fail(new Error('Invalid desktop session payload'))
    }
    const payload = encodeStoredSessionPayload(session, cipher)
    yield* writeFileAtomicallyEffect(filePath, payload)
  },
)

export const clearDesktopSessionEffect = Effect.fn('desktopSession.clear')(
  function*(filePath: string) {
    yield* Effect.tryPromise({
      try: () => rm(filePath, { force: true }),
      catch: (cause) => cause,
    })
  },
)

function isFileNotFoundError(
  error: unknown,
): error is typeof FileNotFoundErrorSchema.Type {
  return Option.isSome(
    Schema.decodeUnknownOption(FileNotFoundErrorSchema)(error),
  )
}

export function loadDesktopSession(
  filePath: string,
  cipher: SessionCipher | null = defaultSessionCipher(),
) {
  return Effect.runPromise(loadDesktopSessionEffect(filePath, cipher))
}

export const loadDesktopSessionEffect = Effect.fn('desktopSession.load')(
  function*(filePath: string, cipher: SessionCipher | null = defaultSessionCipher()) {
    return yield* readDesktopSessionEffect(filePath, cipher).pipe(
      Effect.catchIf(isFileNotFoundError, () => Effect.succeed(null)),
    )
  },
)

export function saveDesktopSession(
  filePath: string,
  session: DesktopStoredSession,
  cipher: SessionCipher | null = defaultSessionCipher(),
) {
  return Effect.runPromise(saveDesktopSessionEffect(filePath, session, cipher))
}

export function clearDesktopSession(filePath: string) {
  return Effect.runPromise(clearDesktopSessionEffect(filePath))
}
