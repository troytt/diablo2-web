/**
 * IndexedDB storage repository for locally imported `.d2skin.zip` custom character skin packages.
 */

import {
  validateCharacterSkinManifest,
  type CharacterSkinManifest,
} from '../../common/units/character-skin.ts'

export interface StoredCustomSkinPackage {
  readonly id: string
  readonly manifest: CharacterSkinManifest
  readonly files: Readonly<Record<string, Uint8Array>>
}

const IDB_NAME = 'd2web_character_skins_v1'
const IDB_STORE = 'custom_skins'

export class CustomSkinIdbRepository {
  private readonly disabled: boolean
  private dbPromise: Promise<IDBDatabase | null> | null = null

  constructor(disabled = false) {
    this.disabled = disabled
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (this.disabled || typeof indexedDB === 'undefined') {
      return Promise.resolve(null)
    }
    if (this.dbPromise !== null) return this.dbPromise
    this.dbPromise = new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(IDB_NAME, 1)
        req.onupgradeneeded = () => {
          const db = req.result
          if (!db.objectStoreNames.contains(IDB_STORE)) {
            db.createObjectStore(IDB_STORE, { keyPath: 'id' })
          }
        }
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
    return this.dbPromise
  }

  async loadAll(): Promise<StoredCustomSkinPackage[]> {
    const db = await this.openDb()
    if (!db) return []
    return new Promise<StoredCustomSkinPackage[]>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly')
        const store = tx.objectStore(IDB_STORE)
        const req = store.getAll()
        req.onsuccess = () => {
          const rawList = Array.isArray(req.result) ? req.result : []
          const valid: StoredCustomSkinPackage[] = []
          for (const item of rawList) {
            try {
              if (!item || typeof item !== 'object') continue
              const rec = item as { id?: unknown; manifest?: unknown; files?: Record<string, unknown> }
              const manifest = validateCharacterSkinManifest(rec.manifest)
              const files: Record<string, Uint8Array> = {}
              if (rec.files && typeof rec.files === 'object') {
                for (const [k, v] of Object.entries(rec.files)) {
                  if (v instanceof Uint8Array) {
                    files[k] = v
                  } else if (v instanceof ArrayBuffer) {
                    files[k] = new Uint8Array(v)
                  }
                }
              }
              valid.push({ id: manifest.id, manifest, files })
            } catch {
              // Skip corrupted record
            }
          }
          resolve(valid)
        }
        req.onerror = () => resolve([])
      } catch {
        resolve([])
      }
    })
  }

  async put(pkg: StoredCustomSkinPackage): Promise<void> {
    const db = await this.openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite')
        tx.objectStore(IDB_STORE).put(pkg)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }

  async delete(id: string): Promise<void> {
    const db = await this.openDb()
    if (!db) return
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite')
        tx.objectStore(IDB_STORE).delete(id)
        tx.oncomplete = () => resolve()
        tx.onerror = () => resolve()
      } catch {
        resolve()
      }
    })
  }
}
