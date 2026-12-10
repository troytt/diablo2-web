/**
 * Pure runtime VA execution tracer for 1.13c D2Game.dll and D2Common.dll kernel functions.
 *
 * Zero host imports, zero wall-clock access, and near-zero inactive fast path (`if (!active) return`).
 *
 * Hit state lives in module-private typed arrays indexed by image offset. Recording a hit is an
 * integer-indexed store plus arithmetic on primitives: it performs no method call and no global or
 * prototype lookup, so replacing shared builtin methods after this module has been evaluated cannot
 * add, drop, or alter a recorded address during recording.
 *
 * `endVaTrace113c()` hands the result back as a `Set<string>`. It uses zero uncaptured globals at
 * run time, formats addresses with primitive string indexing only, fills the set through
 * load-time-captured primitives, cross-checks result cardinality, and verifies via own-descriptor
 * checks the post-load identity and prototype chains of the `Set`, `%SetIteratorPrototype%`, `Map`,
 * `%MapIteratorPrototype%`, `Array`, `%ArrayIteratorPrototype%`, `%IteratorPrototype%`, `Number`,
 * `String`, `Boolean`, `parseInt`, `Error`, `Buffer`, `JSON`, and `Object` bindings and prototype
 * methods used by trace consumers; any post-load tampering (including stateful accessor getters or
 * `Object.prototype.toJSON` / `Array[Symbol.species]` overrides) throws loudly instead of returning
 * a forged or silently altered set.
 */

/** Both DLL images are mapped inside `0x6FC00000..0x6FDFFFFF`; other values are not image addresses. */
const VA_BASE = 0x6fc00000
const VA_SPAN = 0x200000
/** First-hit order is kept for up to this many distinct addresses per module (the manifest binds 4,810). */
const ORDER_CAPACITY = 0x10000
const HEX_DIGITS = '0123456789ABCDEF'

const globalObj = globalThis
const ObjectCtor = Object
const objectProto = ObjectCtor.prototype
const getOwnPropDesc = ObjectCtor.getOwnPropertyDescriptor
const getProtoOf = ObjectCtor.getPrototypeOf
const objKeys = ObjectCtor.keys
const objValues = ObjectCtor.values
const objEntries = ObjectCtor.entries
const objHasOwn = objectProto.hasOwnProperty
const objToString = objectProto.toString
const reflectApply = Reflect.apply
const ErrorCtor = Error
const errorProto = ErrorCtor.prototype
const BooleanCtor = Boolean
const boolProto = BooleanCtor.prototype
const parseIntFn = parseInt
const symIterator: typeof Symbol.iterator = Symbol.iterator
const symSpecies: typeof Symbol.species = Symbol.species

const SetCtor = Set
const setProto = SetCtor.prototype
const setAdd = setProto.add
const setDelete = setProto.delete
const setClear = setProto.clear
const setHas = setProto.has
const setValues = setProto.values
const setKeys = setProto.keys
const setEntries = setProto.entries
const setForEach = setProto.forEach
const setIterator = setProto[symIterator]
const setSizeGetter = getOwnPropDesc(setProto, 'size')!.get!

const MapCtor = Map
const mapProto = MapCtor.prototype
const mapGet = mapProto.get
const mapSet = mapProto.set
const mapHas = mapProto.has
const mapDelete = mapProto.delete
const mapClear = mapProto.clear
const mapValues = mapProto.values
const mapKeys = mapProto.keys
const mapEntries = mapProto.entries
const mapIter = mapProto[symIterator]

const ArrayCtor = Array
const arrProto = ArrayCtor.prototype
const arrIsArray = ArrayCtor.isArray
const arrFrom = ArrayCtor.from
const arrOf = ArrayCtor.of
const arrSpeciesGetter = getOwnPropDesc(ArrayCtor, symSpecies)!.get!
const arrSort = arrProto.sort
const arrIter = arrProto[symIterator]
const arrPush = arrProto.push
const arrIncludes = arrProto.includes
const arrFilter = arrProto.filter
const arrMap = arrProto.map
const arrJoin = arrProto.join
const arrSlice = arrProto.slice
const arrSome = arrProto.some
const arrEvery = arrProto.every
const arrForEach = arrProto.forEach
const arrIndexOf = arrProto.indexOf
const arrConcat = arrProto.concat

const NumberCtor = Number
const numProto = NumberCtor.prototype
const numToString = numProto.toString

const StringCtor = String
const strProto = StringCtor.prototype
const strToUpper = strProto.toUpperCase
const strToLower = strProto.toLowerCase
const strPadStart = strProto.padStart
const strStartsWith = strProto.startsWith
const strEndsWith = strProto.endsWith
const strSplit = strProto.split
const strTrim = strProto.trim
const strSlice = strProto.slice
const strReplace = strProto.replace

const jsonObj = JSON
const jsonParse = jsonObj.parse
const jsonStringify = jsonObj.stringify

const uint8Proto = Uint8Array.prototype
const rawBufDesc = getOwnPropDesc(globalObj, 'Buffer')
const rawBufGetter =
  rawBufDesc !== undefined && reflectApply(objHasOwn, rawBufDesc, ['get']) ? rawBufDesc.get : undefined
const rawBufSetter =
  rawBufDesc !== undefined && reflectApply(objHasOwn, rawBufDesc, ['set']) ? rawBufDesc.set : undefined
const rawBufVal =
  rawBufGetter !== undefined
    ? reflectApply(rawBufGetter, globalObj, [])
    : rawBufDesc !== undefined && reflectApply(objHasOwn, rawBufDesc, ['value'])
      ? rawBufDesc.value
      : undefined
const BufferCtor =
  typeof rawBufVal === 'function' ? (rawBufVal as { prototype?: { toString?: unknown } }) : undefined
const bufferProto =
  BufferCtor !== undefined && BufferCtor.prototype !== undefined && typeof BufferCtor.prototype === 'object'
    ? (BufferCtor.prototype as object & { toString?: unknown })
    : undefined
const bufferToString = bufferProto !== undefined ? bufferProto.toString : undefined

function isUnchangedBufferGlobal(): boolean {
  if (BufferCtor === undefined) return true
  if (rawBufGetter !== undefined) {
    const d = getOwnPropDesc(globalObj, 'Buffer')
    return (
      d !== undefined &&
      reflectApply(objHasOwn, d, ['get']) &&
      !reflectApply(objHasOwn, d, ['value']) &&
      d.get === rawBufGetter &&
      d.set === rawBufSetter &&
      reflectApply(rawBufGetter, globalObj, []) === BufferCtor
    )
  }
  return isUnchangedDataProp(globalObj, 'Buffer', BufferCtor)
}

const setIterProto = getProtoOf(reflectApply(setValues, new SetCtor<string>(), [])) as object | null
const setIterNext = setIterProto ? getOwnPropDesc(setIterProto, 'next')?.value : undefined
const arrIterProto = getProtoOf(reflectApply(arrIter, [], [])) as object | null
const arrIterNext = arrIterProto ? getOwnPropDesc(arrIterProto, 'next')?.value : undefined
const mapIterProto = getProtoOf(reflectApply(mapValues, new MapCtor<string, unknown>(), [])) as object | null
const mapIterNext = mapIterProto ? getOwnPropDesc(mapIterProto, 'next')?.value : undefined
const iterProto = setIterProto ? (getProtoOf(setIterProto) as object | null) : null
const iterSelf = iterProto ? getOwnPropDesc(iterProto, symIterator)?.value : undefined

function isUnchangedDataProp(obj: object, key: PropertyKey, expected: unknown): boolean {
  const d = getOwnPropDesc(obj, key)
  return (
    d !== undefined &&
    reflectApply(objHasOwn, d, ['value']) &&
    !reflectApply(objHasOwn, d, ['get']) &&
    d.value === expected
  )
}

function isUnchangedGetterProp(obj: object, key: PropertyKey, expectedGetter: unknown): boolean {
  const d = getOwnPropDesc(obj, key)
  return (
    d !== undefined &&
    reflectApply(objHasOwn, d, ['get']) &&
    !reflectApply(objHasOwn, d, ['value']) &&
    d.get === expectedGetter &&
    d.set === undefined
  )
}

let active = false

const d2GameSeen = new Uint8Array(VA_SPAN)
const d2GameOrder = new Uint32Array(ORDER_CAPACITY)
let d2GameCount = 0
let d2GameOverflow = false

const d2CommonSeen = new Uint8Array(VA_SPAN)
const d2CommonOrder = new Uint32Array(ORDER_CAPACITY)
let d2CommonCount = 0
let d2CommonOverflow = false

function formatHexVa32(va: number): string {
  return (
    '0x' +
    HEX_DIGITS[(va >>> 28) & 15] +
    HEX_DIGITS[(va >>> 24) & 15] +
    HEX_DIGITS[(va >>> 20) & 15] +
    HEX_DIGITS[(va >>> 16) & 15] +
    HEX_DIGITS[(va >>> 12) & 15] +
    HEX_DIGITS[(va >>> 8) & 15] +
    HEX_DIGITS[(va >>> 4) & 15] +
    HEX_DIGITS[va & 15]
  )
}

function clearSeen(seen: Uint8Array, order: Uint32Array, count: number, overflow: boolean): void {
  if (overflow) {
    for (let i = 0; i < VA_SPAN; i++) seen[i] = 0
    return
  }
  for (let i = 0; i < count; i++) seen[order[i]!] = 0
}

function resetHits(): void {
  clearSeen(d2GameSeen, d2GameOrder, d2GameCount, d2GameOverflow)
  d2GameCount = 0
  d2GameOverflow = false
  clearSeen(d2CommonSeen, d2CommonOrder, d2CommonCount, d2CommonOverflow)
  d2CommonCount = 0
  d2CommonOverflow = false
}

/** Appends `prefix + address` for every recorded offset (first-hit order) and returns how many were added. */
function appendHits(
  out: Set<string>,
  prefix: string,
  seen: Uint8Array,
  order: Uint32Array,
  count: number,
  overflow: boolean,
): number {
  let added = 0
  if (overflow) {
    for (let i = 0; i < VA_SPAN; i++) {
      if (seen[i] !== 0) {
        reflectApply(setAdd, out, [prefix + formatHexVa32(VA_BASE + i)])
        added++
      }
    }
    return added
  }
  for (let i = 0; i < count; i++) {
    reflectApply(setAdd, out, [prefix + formatHexVa32(VA_BASE + order[i]!)])
    added++
  }
  return added
}

export function beginVaTrace113c(): void {
  resetHits()
  active = true
}

export function endVaTrace113c(): Set<string> {
  active = false
  const out = new SetCtor<string>()
  let expected = 0
  expected += appendHits(out, 'D2Common:', d2CommonSeen, d2CommonOrder, d2CommonCount, d2CommonOverflow)
  expected += appendHits(out, 'D2Game:', d2GameSeen, d2GameOrder, d2GameCount, d2GameOverflow)
  resetHits()
  if (reflectApply(setSizeGetter, out, []) !== expected) {
    throw new ErrorCtor('va-trace-113c: the result set was modified while it was being built')
  }
  if (
    !isUnchangedDataProp(globalObj, 'Set', SetCtor) ||
    !isUnchangedDataProp(globalObj, 'Map', MapCtor) ||
    !isUnchangedDataProp(globalObj, 'Array', ArrayCtor) ||
    !isUnchangedDataProp(globalObj, 'JSON', jsonObj) ||
    !isUnchangedDataProp(globalObj, 'Object', ObjectCtor) ||
    !isUnchangedDataProp(globalObj, 'Number', NumberCtor) ||
    !isUnchangedDataProp(globalObj, 'String', StringCtor) ||
    !isUnchangedDataProp(globalObj, 'Boolean', BooleanCtor) ||
    !isUnchangedDataProp(globalObj, 'parseInt', parseIntFn) ||
    !isUnchangedDataProp(globalObj, 'Error', ErrorCtor) ||
    !isUnchangedDataProp(SetCtor, 'prototype', setProto) ||
    !isUnchangedDataProp(MapCtor, 'prototype', mapProto) ||
    !isUnchangedDataProp(ArrayCtor, 'prototype', arrProto) ||
    !isUnchangedDataProp(NumberCtor, 'prototype', numProto) ||
    !isUnchangedDataProp(StringCtor, 'prototype', strProto) ||
    !isUnchangedDataProp(BooleanCtor, 'prototype', boolProto) ||
    !isUnchangedDataProp(ErrorCtor, 'prototype', errorProto) ||
    getProtoOf(out) !== setProto ||
    getProtoOf(setProto) !== objectProto ||
    getProtoOf(mapProto) !== objectProto ||
    getProtoOf(arrProto) !== objectProto ||
    getProtoOf(numProto) !== objectProto ||
    getProtoOf(strProto) !== objectProto ||
    getProtoOf(boolProto) !== objectProto ||
    getProtoOf(errorProto) !== objectProto ||
    getProtoOf(objectProto) !== null ||
    getOwnPropDesc(objectProto, 'toJSON') !== undefined ||
    getOwnPropDesc(setProto, 'toJSON') !== undefined ||
    getOwnPropDesc(arrProto, 'toJSON') !== undefined ||
    getOwnPropDesc(strProto, 'toJSON') !== undefined ||
    getOwnPropDesc(numProto, 'toJSON') !== undefined ||
    !isUnchangedDataProp(objectProto, 'hasOwnProperty', objHasOwn) ||
    !isUnchangedDataProp(objectProto, 'toString', objToString) ||
    !isUnchangedDataProp(setProto, 'add', setAdd) ||
    !isUnchangedDataProp(setProto, 'delete', setDelete) ||
    !isUnchangedDataProp(setProto, 'clear', setClear) ||
    !isUnchangedDataProp(setProto, symIterator, setIterator) ||
    !isUnchangedDataProp(setProto, 'values', setValues) ||
    !isUnchangedDataProp(setProto, 'keys', setKeys) ||
    !isUnchangedDataProp(setProto, 'entries', setEntries) ||
    !isUnchangedDataProp(setProto, 'has', setHas) ||
    !isUnchangedDataProp(setProto, 'forEach', setForEach) ||
    !isUnchangedGetterProp(setProto, 'size', setSizeGetter) ||
    !iterProto ||
    getProtoOf(iterProto) !== objectProto ||
    getOwnPropDesc(iterProto, 'next') !== undefined ||
    !isUnchangedDataProp(iterProto, symIterator, iterSelf) ||
    !setIterProto ||
    getProtoOf(setIterProto) !== iterProto ||
    getOwnPropDesc(setIterProto, symIterator) !== undefined ||
    !isUnchangedDataProp(setIterProto, 'next', setIterNext) ||
    !arrIterProto ||
    getProtoOf(arrIterProto) !== iterProto ||
    getOwnPropDesc(arrIterProto, symIterator) !== undefined ||
    !isUnchangedDataProp(arrIterProto, 'next', arrIterNext) ||
    !mapIterProto ||
    getProtoOf(mapIterProto) !== iterProto ||
    getOwnPropDesc(mapIterProto, symIterator) !== undefined ||
    !isUnchangedDataProp(mapIterProto, 'next', mapIterNext) ||
    !isUnchangedDataProp(mapProto, 'get', mapGet) ||
    !isUnchangedDataProp(mapProto, 'set', mapSet) ||
    !isUnchangedDataProp(mapProto, 'has', mapHas) ||
    !isUnchangedDataProp(mapProto, 'delete', mapDelete) ||
    !isUnchangedDataProp(mapProto, 'clear', mapClear) ||
    !isUnchangedDataProp(mapProto, 'values', mapValues) ||
    !isUnchangedDataProp(mapProto, 'keys', mapKeys) ||
    !isUnchangedDataProp(mapProto, 'entries', mapEntries) ||
    !isUnchangedDataProp(mapProto, symIterator, mapIter) ||
    !isUnchangedDataProp(ArrayCtor, 'isArray', arrIsArray) ||
    !isUnchangedDataProp(ArrayCtor, 'from', arrFrom) ||
    !isUnchangedDataProp(ArrayCtor, 'of', arrOf) ||
    !isUnchangedGetterProp(ArrayCtor, symSpecies, arrSpeciesGetter) ||
    !isUnchangedDataProp(arrProto, 'sort', arrSort) ||
    !isUnchangedDataProp(arrProto, symIterator, arrIter) ||
    !isUnchangedDataProp(arrProto, 'push', arrPush) ||
    !isUnchangedDataProp(arrProto, 'includes', arrIncludes) ||
    !isUnchangedDataProp(arrProto, 'filter', arrFilter) ||
    !isUnchangedDataProp(arrProto, 'map', arrMap) ||
    !isUnchangedDataProp(arrProto, 'join', arrJoin) ||
    !isUnchangedDataProp(arrProto, 'slice', arrSlice) ||
    !isUnchangedDataProp(arrProto, 'some', arrSome) ||
    !isUnchangedDataProp(arrProto, 'every', arrEvery) ||
    !isUnchangedDataProp(arrProto, 'forEach', arrForEach) ||
    !isUnchangedDataProp(arrProto, 'indexOf', arrIndexOf) ||
    !isUnchangedDataProp(arrProto, 'concat', arrConcat) ||
    !isUnchangedDataProp(numProto, 'toString', numToString) ||
    !isUnchangedDataProp(strProto, 'toUpperCase', strToUpper) ||
    !isUnchangedDataProp(strProto, 'toLowerCase', strToLower) ||
    !isUnchangedDataProp(strProto, 'padStart', strPadStart) ||
    !isUnchangedDataProp(strProto, 'startsWith', strStartsWith) ||
    !isUnchangedDataProp(strProto, 'endsWith', strEndsWith) ||
    !isUnchangedDataProp(strProto, 'split', strSplit) ||
    !isUnchangedDataProp(strProto, 'trim', strTrim) ||
    !isUnchangedDataProp(strProto, 'slice', strSlice) ||
    !isUnchangedDataProp(strProto, 'replace', strReplace) ||
    !isUnchangedDataProp(jsonObj, 'parse', jsonParse) ||
    !isUnchangedDataProp(jsonObj, 'stringify', jsonStringify) ||
    !isUnchangedDataProp(ObjectCtor, 'keys', objKeys) ||
    !isUnchangedDataProp(ObjectCtor, 'values', objValues) ||
    !isUnchangedDataProp(ObjectCtor, 'entries', objEntries) ||
    !isUnchangedDataProp(ObjectCtor, 'getOwnPropertyDescriptor', getOwnPropDesc) ||
    !isUnchangedDataProp(ObjectCtor, 'getPrototypeOf', getProtoOf) ||
    (BufferCtor !== undefined &&
      (bufferProto === undefined ||
        !isUnchangedBufferGlobal() ||
        !isUnchangedDataProp(BufferCtor, 'prototype', bufferProto) ||
        getProtoOf(bufferProto) !== uint8Proto ||
        !isUnchangedDataProp(bufferProto, 'toString', bufferToString)))
  ) {
    throw new ErrorCtor('va-trace-113c: shared builtin methods were modified')
  }
  return out
}

export function isVaTraceActive113c(): boolean {
  return active
}

export function hitD2GameVa113c(va: number): void {
  if (!active) return
  const u = va >>> 0
  if (u < VA_BASE || u >= VA_BASE + VA_SPAN) return
  const i = u - VA_BASE
  if (d2GameSeen[i] !== 0) return
  d2GameSeen[i] = 1
  if (d2GameCount < ORDER_CAPACITY) d2GameOrder[d2GameCount++] = i
  else d2GameOverflow = true
}

export function hitD2CommonVa113c(va: number): void {
  if (!active) return
  const u = va >>> 0
  if (u < VA_BASE || u >= VA_BASE + VA_SPAN) return
  const i = u - VA_BASE
  if (d2CommonSeen[i] !== 0) return
  d2CommonSeen[i] = 1
  if (d2CommonCount < ORDER_CAPACITY) d2CommonOrder[d2CommonCount++] = i
  else d2CommonOverflow = true
}
