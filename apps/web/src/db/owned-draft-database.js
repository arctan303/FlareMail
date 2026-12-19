const DATABASE_PREFIX = 'flaremail-drafts-user-'

export function normalizeDraftUserId(value) {
  const id = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function draftDatabaseName(userId) {
  const owner = normalizeDraftUserId(userId)
  if (!owner) throw new Error('Draft owner is unavailable')
  return `${DATABASE_PREFIX}${owner}`
}

export function requireDraftDatabaseOwner(database, userId = database?.userId) {
  const owner = normalizeDraftUserId(userId)
  if (!owner || normalizeDraftUserId(database?.userId) !== owner) {
    throw new Error('Draft owner does not match the current account')
  }
  database.assertActive?.()
  return owner
}

function belongsTo(row, owner) {
  return row && normalizeDraftUserId(row.userId) === owner
}

async function removeOwnedRows(raw, owner) {
  const rows = (await raw.draft.toArray()).filter(row => belongsTo(row, owner))
  for (const row of rows) {
    if (belongsTo(await raw.att.get(row.draftId), owner)) await raw.att.delete(row.draftId)
    await raw.draft.delete(row.draftId)
  }
  for (const attachment of await raw.att.toArray()) {
    if (!belongsTo(attachment, owner)) continue
    const parent = await raw.draft.get(attachment.draftId)
    if (!parent || belongsTo(parent, owner)) await raw.att.delete(attachment.draftId)
  }
}

// This facade is also used by the Pages memory adapter. No caller receives an
// unfiltered table: attachment access always checks the owning draft as well.
export function createDraftDatabaseAccess(raw, userId, { ready = Promise.resolve() } = {}) {
  const owner = normalizeDraftUserId(userId)
  let active = Boolean(owner)
  const assertActive = () => {
    if (!active) throw new Error('Draft account changed or is unavailable')
  }
  async function checked(operation) {
    await ready
    assertActive()
    const result = await operation()
    assertActive()
    return result
  }
  function transaction(operation) {
    if (typeof raw.transaction === 'function') {
      return raw.transaction('rw', raw.draft, raw.att, async () => {
        assertActive()
        const result = await operation()
        assertActive()
        return result
      })
    }
    return operation()
  }
  async function ownedDraft(id) {
    const row = await raw.draft.get(id)
    return belongsTo(row, owner) ? row : undefined
  }
  async function deleteOwnedAttachment(id) {
    if (belongsTo(await raw.att.get(id), owner)) await raw.att.delete(id)
  }
  const ownedValue = value => {
    if (!belongsTo(value, owner)) throw new Error('Draft belongs to another account')
    return { ...value, userId: owner }
  }
  const access = {
    userId: owner,
    ready,
    assertActive,
    invalidate() {
      active = false
      raw.close?.()
    },
    captureExplicitLogoutCleanup() {
      assertActive()
      return async () => {
        if (typeof raw.transaction === 'function') {
          return raw.transaction('rw', raw.draft, raw.att, () => removeOwnedRows(raw, owner))
        }
        return removeOwnedRows(raw, owner)
      }
    },
    async transaction(_mode, ...args) {
      const operation = args.at(-1)
      return checked(() => transaction(operation))
    },
  }
  access.draft = {
    get: id => checked(() => ownedDraft(id)),
    toArray: () => checked(async () => (await raw.draft.toArray()).filter(row => belongsTo(row, owner))),
    orderBy(field) {
      let reverse = false
      const query = {
        reverse() { reverse = !reverse; return query },
        async toArray() {
          const rows = await access.draft.toArray()
          return rows.sort((a, b) => reverse ? b[field] - a[field] : a[field] - b[field])
        },
      }
      return query
    },
    add: value => checked(() => transaction(() => raw.draft.add(ownedValue(value)))),
    put: value => checked(() => transaction(async () => {
      const row = ownedValue(value)
      if (row.draftId != null) {
        const previous = await raw.draft.get(row.draftId)
        if (previous && !belongsTo(previous, owner)) throw new Error('Draft belongs to another account')
      }
      return raw.draft.put(row)
    })),
    update: (id, value) => checked(() => transaction(async () => {
      const previous = await raw.draft.get(id)
      if (!previous) return 0
      if (!belongsTo(previous, owner)) throw new Error('Draft belongs to another account')
      if (value.draftId !== undefined && value.draftId !== id) throw new Error('Draft ID cannot change')
      if (value.userId !== undefined && normalizeDraftUserId(value.userId) !== owner) {
        throw new Error('Draft belongs to another account')
      }
      return raw.draft.update(id, { ...value, userId: owner })
    })),
    delete: id => checked(() => transaction(async () => {
      if (!await ownedDraft(id)) return
      await deleteOwnedAttachment(id)
      await raw.draft.delete(id)
    })),
    bulkDelete: ids => checked(() => transaction(async () => {
      for (const id of ids) {
        if (!await ownedDraft(id)) continue
        await deleteOwnedAttachment(id)
        await raw.draft.delete(id)
      }
    })),
    clear: () => checked(() => transaction(async () => {
      const rows = (await raw.draft.toArray()).filter(row => belongsTo(row, owner))
      for (const row of rows) {
        await deleteOwnedAttachment(row.draftId)
        await raw.draft.delete(row.draftId)
      }
    })),
  }
  access.att = {
    get: id => checked(async () => {
      if (!await ownedDraft(id)) return undefined
      const row = await raw.att.get(id)
      return belongsTo(row, owner) ? row : undefined
    }),
    put: value => checked(() => transaction(async () => {
      if (!await ownedDraft(value.draftId)) throw new Error('Attachment draft belongs to another account or is missing')
      if (value.userId !== undefined && normalizeDraftUserId(value.userId) !== owner) {
        throw new Error('Attachments belong to another account')
      }
      const previous = await raw.att.get(value.draftId)
      if (previous && !belongsTo(previous, owner)) throw new Error('Attachments belong to another account')
      return raw.att.put({ ...value, userId: owner })
    })),
    update: (id, value) => checked(() => transaction(async () => {
      if (!await ownedDraft(id)) throw new Error('Attachment draft belongs to another account or is missing')
      if ((value.userId !== undefined && normalizeDraftUserId(value.userId) !== owner) ||
          (value.draftId !== undefined && value.draftId !== id)) {
        throw new Error('Attachments belong to another account')
      }
      const previous = await raw.att.get(id)
      if (previous && !belongsTo(previous, owner)) throw new Error('Attachments belong to another account')
      await raw.att.put({...previous, ...value, draftId: id, userId: owner})
      return 1
    })),
    delete: id => checked(() => transaction(async () => {
      if (await ownedDraft(id)) await deleteOwnedAttachment(id)
    })),
    bulkDelete: ids => checked(() => transaction(async () => {
      for (const id of ids) if (await ownedDraft(id)) await deleteOwnedAttachment(id)
    })),
    clear: () => checked(() => transaction(async () => {
      for (const row of await raw.att.toArray()) {
        if (belongsTo(row, owner)) {
          const parent = await raw.draft.get(row.draftId)
          if (!parent || belongsTo(parent, owner)) await raw.att.delete(row.draftId)
        }
      }
    })),
  }
  return access
}

export function createOwnedDraftDatabase(Dexie, userId) {
  const owner = normalizeDraftUserId(userId)
  if (!owner) return createDraftDatabaseAccess({}, null)
  const raw = new Dexie(draftDatabaseName(owner))
  raw.version(1).stores({ draft: '++draftId,createTime,userId', att: 'draftId,userId', migration: 'key' })
  let access
  const ensureActive = () => access.assertActive()
  const ready = Promise.resolve().then(async () => {
    try {
      ensureActive()
      await raw.open()
      ensureActive()
    } catch (error) {
      raw.close()
      throw error
    }
  })
  access = createDraftDatabaseAccess(raw, owner, { ready })
  // Avoid an unhandled rejection while the user is still loading a page; each
  // operation awaits the original promise and reports the actual storage error.
  ready.catch(() => {})
  access.captureExplicitLogoutCleanup = () => {
    ensureActive()
    return async () => {
      const cleanup = new Dexie(draftDatabaseName(owner))
      cleanup.version(1).stores({ draft: '++draftId,createTime,userId', att: 'draftId,userId', migration: 'key' })
      try {
        await cleanup.open()
        await cleanup.transaction('rw', cleanup.draft, cleanup.att, async () => {
          await removeOwnedRows(cleanup, owner)
        })
      } finally { cleanup.close() }
    }
  }
  return access
}
