/**
 * Plugin activation, deactivation, resource teardown, and scoped toolbar/settings/lang ports.
 */

import { getGameLang, onLangChange, type GameLang } from '../i18n/lang.ts'
import type {
  PluginHostLifecycleContext,
  PluginInstanceLike,
  PluginLifecycleRecordLike,
  PluginLifecycleValidators,
  PluginLocalizedText,
  PluginRecordBase,
  PluginToolbarContributionHandleLike,
  PluginToolbarContributionPatchLike,
  PluginToolbarContributionSpecLike,
  PluginToolbarSelectSpecLike,
} from './plugin-host-context.ts'

const KEBAB_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function createPluginToolbarPort(
  host: PluginHostLifecycleContext,
  record: PluginRecordBase,
  isDisposed: () => boolean,
  validators: PluginLifecycleValidators,
) {
  const pluginId = record.plugin.id
  const makeNoopHandle = (): PluginToolbarContributionHandleLike => {
    const noop = (): void => {}
    return Object.assign(noop, {
      dispose: noop,
      update: (): void => {},
    })
  }

  const bindContributionHandle = (
    rawHandle: PluginToolbarContributionHandleLike | (() => void) | undefined,
  ): PluginToolbarContributionHandleLike => {
    let removed = false
    const dispose = (): void => {
      if (removed) return
      removed = true
      record.disposers.delete(dispose)
      if (typeof rawHandle === 'function') {
        rawHandle()
      } else if (
        rawHandle &&
        typeof (rawHandle as { dispose?: () => void }).dispose === 'function'
      ) {
        ;(rawHandle as { dispose: () => void }).dispose()
      }
    }
    const update = (patch: PluginToolbarContributionPatchLike): void => {
      if (removed || isDisposed()) return
      if (patch.label !== undefined && !validators.isValidLocalizedText(patch.label)) {
        throw new Error(
          `[PluginHost] Plugin "${record.plugin.id}" toolbar update must provide non-empty localized label`,
        )
      }
      if (patch.tooltip !== undefined && !validators.isValidLocalizedText(patch.tooltip)) {
        throw new Error(
          `[PluginHost] Plugin "${record.plugin.id}" toolbar update must provide non-empty localized tooltip`,
        )
      }
      if (
        rawHandle &&
        typeof (rawHandle as PluginToolbarContributionHandleLike).update === 'function'
      ) {
        ;(rawHandle as PluginToolbarContributionHandleLike).update!(patch)
      }
    }
    const handle: PluginToolbarContributionHandleLike = Object.assign(dispose, {
      dispose,
      update,
    })
    record.disposers.add(dispose)
    return handle
  }

  const addLink = (spec: {
    id: string
    label: PluginLocalizedText
    tooltip?: PluginLocalizedText | undefined
    iconSvg?: string | undefined
    href: string
  }): PluginToolbarContributionHandleLike => {
    if (!spec || typeof spec.id !== 'string' || !KEBAB_ID_RE.test(spec.id)) {
      throw new Error(
        `[PluginHost] Toolbar link id "${String(spec?.id)}" on plugin "${pluginId}" must be kebab-case`,
      )
    }
    if (!validators.isValidLocalizedText(spec.label)) {
      throw new Error(
        `[PluginHost] Toolbar link "${spec.id}" on plugin "${pluginId}" must have localized label`,
      )
    }
    if (!validators.isRelativePluginHref(spec.href)) {
      throw new Error(
        `[PluginHost] Toolbar link "${spec.id}" on plugin "${pluginId}" href "${String(spec.href)}" must be relative`,
      )
    }
    if (isDisposed()) {
      return makeNoopHandle()
    }
    const domId = `d2-toolbar-plugin-${pluginId}-${spec.id}`
    const rawHandle = host.toolbar?.addContribution({
      domId,
      kind: 'link',
      label: spec.label,
      ...(spec.tooltip !== undefined ? { tooltip: spec.tooltip } : {}),
      ...(spec.iconSvg !== undefined ? { iconSvg: spec.iconSvg } : {}),
      href: spec.href,
    })
    return bindContributionHandle(rawHandle)
  }

  const addButton = (spec: {
    id: string
    label: PluginLocalizedText
    tooltip?: PluginLocalizedText | undefined
    iconSvg?: string | undefined
    onClick(): void
  }): PluginToolbarContributionHandleLike => {
    if (!spec || typeof spec.id !== 'string' || !KEBAB_ID_RE.test(spec.id)) {
      throw new Error(
        `[PluginHost] Toolbar button id "${String(spec?.id)}" on plugin "${pluginId}" must be kebab-case`,
      )
    }
    if (!validators.isValidLocalizedText(spec.label)) {
      throw new Error(
        `[PluginHost] Toolbar button "${spec.id}" on plugin "${pluginId}" must have localized label`,
      )
    }
    if (typeof spec.onClick !== 'function') {
      throw new Error(
        `[PluginHost] Toolbar button "${spec.id}" on plugin "${pluginId}" must provide onClick`,
      )
    }
    if (isDisposed()) {
      return makeNoopHandle()
    }
    const domId = `d2-toolbar-plugin-${pluginId}-${spec.id}`
    const rawHandle = host.toolbar?.addContribution({
      domId,
      kind: 'button',
      label: spec.label,
      ...(spec.tooltip !== undefined ? { tooltip: spec.tooltip } : {}),
      ...(spec.iconSvg !== undefined ? { iconSvg: spec.iconSvg } : {}),
      onClick: () => {
        try {
          spec.onClick()
        } catch (err) {
          host.recordPluginError(record, `toolbar button "${spec.id}"`, err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      },
    })
    return bindContributionHandle(rawHandle)
  }

  const addSelect = (spec: PluginToolbarSelectSpecLike): PluginToolbarContributionHandleLike => {
    if (!spec || typeof spec.id !== 'string' || !KEBAB_ID_RE.test(spec.id)) {
      throw new Error(
        `[PluginHost] Toolbar select id "${String(spec?.id)}" on plugin "${pluginId}" must be kebab-case`,
      )
    }
    if (!validators.isValidLocalizedText(spec.label)) {
      throw new Error(
        `[PluginHost] Toolbar select "${spec.id}" on plugin "${pluginId}" must have localized label`,
      )
    }
    if (!Array.isArray(spec.options) || spec.options.length === 0) {
      throw new Error(
        `[PluginHost] Toolbar select "${spec.id}" on plugin "${pluginId}" must have non-empty options`,
      )
    }
    for (const opt of spec.options) {
      if (
        !opt ||
        typeof opt.value !== 'string' ||
        opt.value.trim().length === 0 ||
        !validators.isValidLocalizedText(opt.label)
      ) {
        throw new Error(
          `[PluginHost] Toolbar select "${spec.id}" on plugin "${pluginId}" has an invalid option`,
        )
      }
    }
    if (typeof spec.getValue !== 'function' || typeof spec.onChange !== 'function') {
      throw new Error(
        `[PluginHost] Toolbar select "${spec.id}" on plugin "${pluginId}" must provide getValue and onChange`,
      )
    }
    if (isDisposed()) {
      return makeNoopHandle()
    }
    const domId = `d2-toolbar-plugin-${pluginId}-${spec.id}`
    const selectDomId =
      typeof spec.selectDomId === 'string' && spec.selectDomId.trim().length > 0
        ? spec.selectDomId.trim()
        : `${domId}-select`
    const rawHandle = host.toolbar?.addContribution({
      domId,
      selectDomId,
      kind: 'select',
      label: spec.label,
      options: spec.options,
      getValue: () => spec.getValue(),
      onChange: (value: string) => {
        try {
          spec.onChange(value)
        } catch (err) {
          host.recordPluginError(record, `toolbar select "${spec.id}"`, err)
          host.syncToolbarState()
          host.notifyListeners()
        }
      },
    })
    return bindContributionHandle(rawHandle)
  }

  const addContribution = (
    spec: PluginToolbarContributionSpecLike,
  ): PluginToolbarContributionHandleLike => {
    if (spec.kind === 'link' || (typeof spec.href === 'string' && !spec.onClick)) {
      return addLink({
        id: spec.id,
        label: spec.label,
        ...(spec.tooltip !== undefined ? { tooltip: spec.tooltip } : {}),
        href: spec.href ?? '',
      })
    }
    return addButton({
      id: spec.id,
      label: spec.label,
      ...(spec.tooltip !== undefined ? { tooltip: spec.tooltip } : {}),
      onClick: spec.onClick ?? (() => {}),
    })
  }

  return {
    addLink,
    addButton,
    addSelect,
    addContribution,
  }
}

export function createPluginSettingsPort(
  host: PluginHostLifecycleContext,
  record: PluginRecordBase,
  isDisposed: () => boolean,
) {
  const pluginId = record.plugin.id
  return {
    get: (key: string): boolean | string => {
      return host.configStore.getSetting(pluginId, key)
    },
    set: (key: string, value: boolean | string): void => {
      if (isDisposed()) return
      host.configStore.setSetting(pluginId, key, value)
    },
    subscribe: (fn: (key: string) => void): (() => void) => {
      if (isDisposed()) {
        return () => {}
      }
      record.settingSubscribers.add(fn)
      const remove = (): void => {
        record.settingSubscribers.delete(fn)
        record.disposers.delete(remove)
      }
      record.disposers.add(remove)
      return remove
    },
  }
}

export function createPluginLangPort(
  host: PluginHostLifecycleContext,
  record: PluginRecordBase,
  isDisposed: () => boolean,
) {
  const subscribe = (fn: (lang: GameLang) => void): (() => void) => {
    if (isDisposed()) {
      return () => {}
    }
    const unsub = onLangChange((lang) => {
      try {
        fn(lang)
      } catch (err) {
        host.recordPluginError(record, 'lang subscriber', err)
        host.syncToolbarState()
        host.notifyListeners()
      }
    })
    let removed = false
    const dispose = (): void => {
      if (removed) return
      removed = true
      record.disposers.delete(dispose)
      unsub()
    }
    record.disposers.add(dispose)
    return dispose
  }
  return {
    get: (): GameLang => getGameLang(),
    subscribe,
    onChange: subscribe,
  }
}

export async function activatePluginRecord<TContext, TInstance extends PluginInstanceLike>(
  host: PluginHostLifecycleContext,
  record: PluginLifecycleRecordLike<TContext, TInstance>,
  buildContext: (isDisposed: () => boolean) => TContext,
): Promise<void> {
  if (record.active) {
    return
  }
  record.error = null
  disposePluginRecordResources(record)

  let contextDisposed = false
  const ctx = buildContext(() => contextDisposed)

  record.disposers.add(() => {
    contextDisposed = true
  })

  try {
    const instance = await record.plugin.activate(ctx)
    record.ctx = ctx
    record.instance = instance
    record.active = true
    host.syncToolbarState()
    host.notifyListeners()
  } catch (err) {
    disposePluginRecordResources(record)
    record.ctx = null
    record.instance = null
    record.active = false
    host.recordPluginError(record, 'activate', err)
    host.syncToolbarState()
    host.notifyListeners()
  }
}

export async function deactivatePluginRecord<TContext, TInstance extends PluginInstanceLike>(
  host: PluginHostLifecycleContext,
  record: PluginLifecycleRecordLike<TContext, TInstance>,
): Promise<void> {
  const instance = record.instance
  record.instance = null
  record.ctx = null
  record.active = false

  let deactivateError: unknown = null
  if (instance && typeof instance.deactivate === 'function') {
    try {
      await instance.deactivate()
    } catch (err) {
      deactivateError = err
    }
  }

  disposePluginRecordResources(record)

  if (deactivateError !== null) {
    host.recordPluginError(record, 'deactivate', deactivateError)
  } else {
    record.error = null
  }

  host.syncToolbarState()
  host.notifyListeners()
}

export function disposePluginRecordResources(record: PluginRecordBase): void {
  record.settingSubscribers.clear()
  for (const dispose of [...record.disposers]) {
    try {
      dispose()
    } catch (err) {
      console.error(`[plugin:${record.plugin.id}] Error during resource cleanup:`, err)
    }
  }
  record.disposers.clear()
}

export function notifyPluginSettingSubscribers(
  host: PluginHostLifecycleContext,
  record: PluginRecordBase,
  key: string,
): void {
  for (const fn of [...record.settingSubscribers]) {
    try {
      fn(key)
    } catch (err) {
      host.recordPluginError(record, `setting subscriber (${key})`, err)
    }
  }
}

export function recordPluginHostError(
  record: PluginRecordBase,
  phase: string,
  err: unknown,
): void {
  const message = err instanceof Error ? err.message : String(err)
  record.error = message
  console.error(`[plugin:${record.plugin.id}] Error in ${phase}:`, err)
}
