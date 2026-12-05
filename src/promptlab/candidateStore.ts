/**
 * #195: 候補ペインの保存先（Tauri コマンド `prompt_units`）。
 *
 * #133 の localStorage モックを置き換えるための薄いアダプタ。
 * `useCandidateBoard` からだけを使い、画面側は `PromptCandidate` のまま扱える
 * ように、DB の行（i64 の id、`usage_count` など）を画面の型へ写す。
 *
 * - 一覧・検索（FTS5 trigram）・作成・更新（版追加）・論理削除・復元
 * - コレクションの CRUD と並び替え
 *
 * ブラウザ単体（`npm run dev`）では呼ばれない（`useCandidateBoard` が
 * `isTauri()` で切り替える）。テストはこのインターフェースを差し替える。
 */
import { invoke } from '@tauri-apps/api/core'
import {
  CANDIDATE_KINDS,
  CANDIDATE_LANGUAGES,
  CANDIDATE_ROLES,
  inferRole,
  type CandidateKind,
  type CandidateLanguage,
  type CandidateRole,
  type PromptCandidate,
} from './candidateModel'

/** Rust 側 `PromptUnit` と対応する行。 */
export type PromptUnitRow = {
  id: number
  kind: string
  text: string
  lang: string
  role: string
  tags: string[]
  favorite: boolean
  usage_count: number
  created_at: number
  deleted_at: number | null
}

/** Rust 側 `PromptUnitPage`。 */
export type PromptUnitPageRow = {
  units: PromptUnitRow[]
  total: number
}

/** Rust 側 `PromptUnitVersion`。 */
export type PromptUnitVersionRow = {
  id: number
  unit_id: number
  text: string
  created_at: number
}

/** Rust 側 `Collection`。 */
export type CollectionRow = {
  id: number
  name: string
  created_at: number
  deleted_at: number | null
  item_count: number
}

/** 画面用のコレクション。 */
export type CandidateCollection = {
  id: number
  name: string
  createdAt: number
  deletedAt: number | null
  itemCount: number
}

/** 一覧 / 検索の絞り込み。未指定はすべて。 */
export type CandidateQuery = {
  kind?: CandidateKind | null
  role?: CandidateRole | null
  language?: CandidateLanguage | null
  favorite?: boolean | null
  unused?: boolean
  includeDeleted?: boolean
  limit?: number
  offset?: number
}

/** 1 ページ分の候補。 */
export type CandidatePage = {
  candidates: PromptCandidate[]
  total: number
}

/** 作成時の入力（画面の型から推定済みの値を渡す）。 */
export type NewCandidateRecord = {
  kind: CandidateKind
  text: string
  language: CandidateLanguage
  role: CandidateRole
  tags?: string[]
  favorite?: boolean
}

/** 更新時の入力。指定した項目だけ変える（本文を変えたときだけ版が増える）。 */
export type CandidatePatch = {
  kind?: CandidateKind
  text?: string
  language?: CandidateLanguage
  role?: CandidateRole
  tags?: string[]
  favorite?: boolean
}

/** 画面と DB の境目。テストではメモリ実装へ差し替える。 */
export type CandidateStore = {
  list(query?: CandidateQuery): Promise<CandidatePage>
  search(query: string, filter?: CandidateQuery): Promise<CandidatePage>
  create(input: NewCandidateRecord): Promise<PromptCandidate>
  update(id: number, patch: CandidatePatch): Promise<PromptCandidate>
  softDelete(id: number): Promise<PromptCandidate>
  restore(id: number): Promise<PromptCandidate>
  recordUse(id: number): Promise<PromptCandidate>
  versions(id: number): Promise<PromptUnitVersionRow[]>

  listCollections(includeDeleted?: boolean): Promise<CandidateCollection[]>
  createCollection(name: string): Promise<CandidateCollection>
  renameCollection(id: number, name: string): Promise<CandidateCollection>
  deleteCollection(id: number): Promise<CandidateCollection>
  restoreCollection(id: number): Promise<CandidateCollection>
  listCollectionUnits(id: number, includeDeleted?: boolean): Promise<PromptCandidate[]>
  addCollectionItem(collectionId: number, unitId: number): Promise<void>
  removeCollectionItem(collectionId: number, unitId: number): Promise<void>
  reorderCollectionItems(collectionId: number, unitIds: number[]): Promise<void>
}

/** 画面で扱う粒度。DB の `block` は「文」として見せる。 */
export function candidateKindFromUnit(kind: string): CandidateKind {
  if (kind === 'block') return 'sentence'
  return (CANDIDATE_KINDS as readonly string[]).includes(kind)
    ? (kind as CandidateKind)
    : 'word'
}

/** DB に保存する粒度。画面の 3 種類はそのまま。 */
export function unitKindFromCandidate(kind: CandidateKind): string {
  return kind
}

export function candidateRoleFromUnit(role: string, text = ''): CandidateRole {
  return (CANDIDATE_ROLES as readonly string[]).includes(role)
    ? (role as CandidateRole)
    : inferRole(text)
}

export function candidateLanguageFromUnit(lang: string): CandidateLanguage {
  return (CANDIDATE_LANGUAGES as readonly string[]).includes(lang)
    ? (lang as CandidateLanguage)
    : 'other'
}

/** DB の行を画面の候補へ写す。id は文字列（ドラッグのキーに使う）。 */
export function candidateFromUnit(unit: PromptUnitRow): PromptCandidate {
  return {
    id: String(unit.id),
    text: unit.text,
    role: candidateRoleFromUnit(unit.role, unit.text),
    kind: candidateKindFromUnit(unit.kind),
    language: candidateLanguageFromUnit(unit.lang),
    favorite: unit.favorite,
    usage: unit.usage_count,
    createdAt: unit.created_at,
    // DB は作成日時だけを持つ。更新後も並びが暴れないよう同じ値を使う。
    updatedAt: unit.created_at,
    deletedAt: unit.deleted_at,
  }
}

export function candidateCollectionFromRow(row: CollectionRow): CandidateCollection {
  return {
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
    itemCount: row.item_count,
  }
}

function queryArgs(query: CandidateQuery = {}) {
  return {
    kind: query.kind ?? null,
    role: query.role ?? null,
    lang: query.language ?? null,
    favorite: query.favorite ?? null,
    unused: query.unused ?? false,
    includeDeleted: query.includeDeleted ?? false,
    limit: query.limit ?? 1000,
    offset: query.offset ?? 0,
  }
}

function patchArgs(patch: CandidatePatch) {
  return {
    kind: patch.kind ? unitKindFromCandidate(patch.kind) : null,
    text: patch.text ?? null,
    lang: patch.language ?? null,
    role: patch.role ?? null,
    tags: patch.tags ?? null,
    favorite: patch.favorite ?? null,
  }
}

/**
 * Tauri コマンドへ委譲する実装。
 *
 * 引数は Tauri の既定（camelCase → snake_case）に合わせる。
 */
export function createCandidateStore(): CandidateStore {
  return {
    async list(query = {}) {
      const page = await invoke<PromptUnitPageRow>('list_prompt_units', queryArgs(query))
      return { candidates: page.units.map(candidateFromUnit), total: page.total }
    },
    async search(query, filter = {}) {
      const page = await invoke<PromptUnitPageRow>('search_prompt_units', {
        query,
        ...queryArgs(filter),
      })
      return { candidates: page.units.map(candidateFromUnit), total: page.total }
    },
    async create(input) {
      const row = await invoke<PromptUnitRow>('create_prompt_unit', {
        kind: unitKindFromCandidate(input.kind),
        text: input.text,
        lang: input.language,
        role: input.role,
        tags: input.tags ?? null,
        favorite: input.favorite ?? null,
      })
      return candidateFromUnit(row)
    },
    async update(id, patch) {
      const row = await invoke<PromptUnitRow>('update_prompt_unit', {
        id,
        ...patchArgs(patch),
      })
      return candidateFromUnit(row)
    },
    async softDelete(id) {
      return candidateFromUnit(await invoke<PromptUnitRow>('delete_prompt_unit', { id }))
    },
    async restore(id) {
      return candidateFromUnit(await invoke<PromptUnitRow>('restore_prompt_unit', { id }))
    },
    async recordUse(id) {
      return candidateFromUnit(await invoke<PromptUnitRow>('record_prompt_unit_use', { id }))
    },
    async versions(id) {
      return invoke<PromptUnitVersionRow[]>('list_prompt_unit_versions', { unitId: id })
    },

    async listCollections(includeDeleted = false) {
      const rows = await invoke<CollectionRow[]>('list_collections', { includeDeleted })
      return rows.map(candidateCollectionFromRow)
    },
    async createCollection(name) {
      return candidateCollectionFromRow(await invoke<CollectionRow>('create_collection', { name }))
    },
    async renameCollection(id, name) {
      return candidateCollectionFromRow(
        await invoke<CollectionRow>('rename_collection', { id, name }),
      )
    },
    async deleteCollection(id) {
      return candidateCollectionFromRow(
        await invoke<CollectionRow>('delete_collection', { id }),
      )
    },
    async restoreCollection(id) {
      return candidateCollectionFromRow(
        await invoke<CollectionRow>('restore_collection', { id }),
      )
    },
    async listCollectionUnits(id, includeDeleted = false) {
      const rows = await invoke<PromptUnitRow[]>('list_collection_units', {
        collectionId: id,
        includeDeleted,
      })
      return rows.map(candidateFromUnit)
    },
    async addCollectionItem(collectionId, unitId) {
      await invoke('add_collection_item', { collectionId, unitId })
    },
    async removeCollectionItem(collectionId, unitId) {
      await invoke('remove_collection_item', { collectionId, unitId })
    },
    async reorderCollectionItems(collectionId, unitIds) {
      await invoke('reorder_collection_items', { collectionId, unitIds })
    },
  }
}
