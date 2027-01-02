/**
 * In-page D2-styled modal dialog for managing built-in and locally imported `.d2skin.zip`
 * character skin packages.
 */

import { PLAYER_CLASS_TOKENS, type PlayerClassToken } from '../../common/units/char-appearance.ts'
import { getGameLang, type GameLang } from '../i18n/lang.ts'
import {
  getGlobalCharacterSkinService,
  type CharacterSkinService,
} from '../render/character-skin-cache.ts'
import { closeModalDomOverlay, openModalDomOverlay } from './dom-overlay.ts'

const CLASS_DISPLAY_NAMES: Readonly<Record<PlayerClassToken, { readonly zh: string; readonly en: string }>> = {
  am: { zh: '亚马逊 (Amazon)', en: 'Amazon' },
  so: { zh: '法师 (Sorceress)', en: 'Sorceress' },
  ne: { zh: '死灵法师 (Necromancer)', en: 'Necromancer' },
  pa: { zh: '圣骑士 (Paladin)', en: 'Paladin' },
  ba: { zh: '野蛮人 (Barbarian)', en: 'Barbarian' },
  dz: { zh: '德鲁伊 (Druid)', en: 'Druid' },
  ai: { zh: '刺客 (Assassin)', en: 'Assassin' },
}

const MODAL_OVERLAY_ID = 'd2-skin-manager-modal-overlay'
let activeModalCleanup: (() => void) | null = null

export function closeCharacterSkinManagerModal(): void {
  if (activeModalCleanup !== null) {
    const fn = activeModalCleanup
    activeModalCleanup = null
    fn()
  }
}

/**
 * Opens an in-page D2-styled modal dialog allowing users to drag-and-drop / select
 * `.d2skin.zip` custom skin packages, assign skins to any of the 7 playable classes,
 * preview thumbnails, and delete custom packages stored in IndexedDB.
 */
export function openCharacterSkinManagerModal(
  service: CharacterSkinService = getGlobalCharacterSkinService(),
  onStatusToast?: (msg: { readonly zh: string; readonly en: string }, isError?: boolean) => void,
): void {
  if (typeof document === 'undefined' || !document.body) return
  closeCharacterSkinManagerModal()
  const existing = document.getElementById(MODAL_OVERLAY_ID)
  if (existing) existing.remove()

  const lang: GameLang = getGameLang()
  const t = (zh: string, en: string): string => (lang === 'en' ? en : zh)

  const overlay = document.createElement('div')
  overlay.id = MODAL_OVERLAY_ID
  overlay.setAttribute('data-d2-modal-overlay', 'skin-manager')
  overlay.style.cssText = [
    'position:fixed',
    'inset:0',
    'z-index:10050',
    'background:rgba(0,0,0,0.78)',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'padding:16px',
    'font-family:"D2Formal436",sans-serif',
    'color:#d8ceb8',
  ].join(';')

  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  dialog.style.cssText = [
    'width:min(640px,96vw)',
    'max-height:86vh',
    'display:flex',
    'flex-direction:column',
    'background:#110f0c',
    'border:1px solid #6f5a38',
    'box-shadow:0 16px 48px rgba(0,0,0,0.92),inset 0 0 0 1px rgba(199,166,107,0.18)',
    'border-radius:4px',
    'overflow:hidden',
  ].join(';')

  const header = document.createElement('div')
  header.style.cssText =
    'display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid #3a2f1d;background:#191510;'
  const titleEl = document.createElement('h3')
  titleEl.style.cssText = 'margin:0;font-family:"D2Exocet",serif;font-size:16px;color:#c7b377;letter-spacing:0.5px;'
  titleEl.textContent = t('职业皮肤管理与本地导入 (.d2skin.zip)', 'Character Skins & Local Import (.d2skin.zip)')
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.textContent = t('关闭', 'Close')
  closeBtn.style.cssText =
    'background:#261f16;color:#d8ceb8;border:1px solid #6f5a38;padding:4px 12px;cursor:pointer;border-radius:2px;font-size:12px;'
  header.append(titleEl, closeBtn)

  const body = document.createElement('div')
  body.style.cssText = 'padding:16px;overflow-y:auto;display:flex;flex-direction:column;gap:14px;'

  const dropZone = document.createElement('label')
  dropZone.style.cssText = [
    'display:flex',
    'flex-direction:column',
    'align-items:center',
    'justify-content:center',
    'gap:6px',
    'padding:16px',
    'border:1px dashed #8a7046',
    'border-radius:4px',
    'background:#17130e',
    'cursor:pointer',
    'text-align:center',
  ].join(';')
  const dropTitle = document.createElement('div')
  dropTitle.style.cssText = 'color:#e2cf96;font-size:14px;font-weight:600;'
  dropTitle.textContent = t(
    '点击选择或将 .d2skin.zip 皮肤压缩包拖放到此处导入',
    'Click to choose or drag & drop a .d2skin.zip package here',
  )
  const dropHint = document.createElement('div')
  dropHint.style.cssText = 'color:#998c74;font-size:12px;'
  dropHint.textContent = t(
    '仅保存在本地浏览器 IndexedDB，不上传服务器；关闭插件立即恢复 1.13c 原版外观',
    'Saved locally in browser IndexedDB only (never uploaded). Disabling the plugin restores 1.13c vanilla.',
  )
  const fileInput = document.createElement('input')
  fileInput.type = 'file'
  fileInput.accept = '.zip,.d2skin'
  fileInput.style.display = 'none'
  dropZone.append(dropTitle, dropHint, fileInput)

  const feedbackEl = document.createElement('div')
  feedbackEl.style.cssText = 'font-size:12px;min-height:16px;color:#8ad88a;'

  const classSection = document.createElement('div')
  classSection.style.cssText = 'display:flex;flex-direction:column;gap:8px;'

  const customListSection = document.createElement('div')
  customListSection.style.cssText = 'display:flex;flex-direction:column;gap:8px;'

  const renderContent = (): void => {
    classSection.innerHTML = ''
    customListSection.innerHTML = ''
    const secTitle = document.createElement('div')
    secTitle.style.cssText = 'color:#c7b377;font-size:13px;font-weight:600;border-bottom:1px solid #2d2417;padding-bottom:4px;'
    secTitle.textContent = t('各职业当前激活皮肤', 'Active Skin per Class')
    classSection.appendChild(secTitle)

    for (const cls of PLAYER_CLASS_TOKENS) {
      const options = service.getCatalogForClass(cls)
      const current = service.getConfig().selectedByClass[cls] ?? null
      const row = document.createElement('div')
      row.style.cssText =
        'display:flex;align-items:center;justify-content:space-between;gap:12px;padding:6px 8px;background:#16120d;border:1px solid #2b2318;border-radius:3px;'
      const label = document.createElement('span')
      label.style.cssText = 'font-size:13px;color:#d8ceb8;'
      label.textContent = lang === 'en' ? CLASS_DISPLAY_NAMES[cls].en : CLASS_DISPLAY_NAMES[cls].zh

      const rightWrap = document.createElement('div')
      rightWrap.style.cssText = 'display:flex;align-items:center;gap:8px;'
      if (current) {
        const prevUrl = service.getPreviewUrl(current)
        if (prevUrl) {
          const thumb = document.createElement('img')
          thumb.src = prevUrl
          thumb.alt = current
          thumb.style.cssText =
            'width:28px;height:28px;object-fit:contain;background:#0b0907;border:1px solid #4a3b25;border-radius:2px;image-rendering:pixelated;'
          rightWrap.appendChild(thumb)
        }
      }

      const select = document.createElement('select')
      select.setAttribute('data-skin-class-select', cls)
      select.style.cssText =
        'background:#211b13;color:#e6dcc6;border:1px solid #5a482d;padding:4px 8px;border-radius:2px;font-size:12px;min-width:210px;'
      const noneOpt = document.createElement('option')
      noneOpt.value = ''
      noneOpt.textContent = t('原版 1.13c 外观 (Vanilla)', 'Vanilla 1.13c')
      select.appendChild(noneOpt)

      for (const opt of options) {
        const elOpt = document.createElement('option')
        elOpt.value = opt.id
        const tag = opt.source === 'custom' ? t(' [本地导入]', ' [Custom]') : ''
        elOpt.textContent = `${lang === 'en' ? opt.name.en : opt.name.zh}${tag}`
        select.appendChild(elOpt)
      }
      select.value = current ?? ''
      select.addEventListener('change', () => {
        service.setClassSkin(cls, select.value || null)
      })
      rightWrap.appendChild(select)
      row.append(label, rightWrap)
      classSection.appendChild(row)
    }

    const customEntries = service.getCatalog().filter((e) => e.source === 'custom')
    if (customEntries.length > 0) {
      const custTitle = document.createElement('div')
      custTitle.style.cssText =
        'color:#c7b377;font-size:13px;font-weight:600;border-bottom:1px solid #2d2417;padding-bottom:4px;margin-top:4px;'
      custTitle.textContent = t('已导入的本地皮肤包', 'Imported Local Skin Packages')
      customListSection.appendChild(custTitle)

      for (const entry of customEntries) {
        const row = document.createElement('div')
        row.style.cssText =
          'display:flex;align-items:center;justify-content:space-between;padding:6px 8px;background:#16120d;border:1px solid #2b2318;border-radius:3px;'
        const info = document.createElement('span')
        info.style.cssText = 'font-size:12px;color:#d8ceb8;'
        info.textContent = `${lang === 'en' ? entry.name.en : entry.name.zh} (${entry.id} · ${entry.targetClass.toUpperCase()})`
        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.textContent = t('移除', 'Remove')
        delBtn.style.cssText =
          'background:#3a1818;color:#f2b8b8;border:1px solid #7a3333;padding:2px 10px;cursor:pointer;border-radius:2px;font-size:12px;'
        delBtn.addEventListener('click', () => {
          void service.removeCustomSkin(entry.id)
        })
        row.append(info, delBtn)
        customListSection.appendChild(row)
      }
    }
  }

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file) return
    feedbackEl.style.color = '#d8ceb8'
    feedbackEl.textContent = t(`正在解析 ${file.name}...`, `Importing ${file.name}...`)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      const entry = await service.importSkinZip(bytes, { activateForClass: true })
      const okZh = `导入成功：${entry.name.zh} (${entry.targetClass.toUpperCase()}) 已立即启用`
      const okEn = `Imported & activated: ${entry.name.en} (${entry.targetClass.toUpperCase()})`
      feedbackEl.style.color = '#8ad88a'
      feedbackEl.textContent = lang === 'en' ? okEn : okZh
      onStatusToast?.({ zh: okZh, en: okEn }, false)
    } catch (err) {
      const errMsg = (err as Error).message
      const failZh = `导入失败：${errMsg}`
      const failEn = `Import failed: ${errMsg}`
      feedbackEl.style.color = '#ff8a8a'
      feedbackEl.textContent = lang === 'en' ? failEn : failZh
      onStatusToast?.({ zh: failZh, en: failEn }, true)
    }
  }

  fileInput.addEventListener('change', () => {
    void handleFile(fileInput.files?.[0])
    fileInput.value = ''
  })
  dropZone.addEventListener('dragover', (e) => {
    e.preventDefault()
    dropZone.style.borderColor = '#e2cf96'
  })
  dropZone.addEventListener('dragleave', () => {
    dropZone.style.borderColor = '#8a7046'
  })
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault()
    dropZone.style.borderColor = '#8a7046'
    void handleFile(e.dataTransfer?.files?.[0])
  })

  const unsub = service.subscribe(() => renderContent())
  const cleanup = (): void => {
    if (activeModalCleanup === cleanup) {
      activeModalCleanup = null
    }
    unsub()
    window.removeEventListener('keydown', onKeyDown, true)
    closeModalDomOverlay(overlay)
    overlay.remove()
  }
  activeModalCleanup = cleanup
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopImmediatePropagation()
      cleanup()
    }
  }
  closeBtn.addEventListener('click', cleanup)
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) cleanup()
  })
  window.addEventListener('keydown', onKeyDown, true)

  body.append(dropZone, feedbackEl, classSection, customListSection)
  dialog.append(header, body)
  overlay.appendChild(dialog)
  document.body.appendChild(overlay)
  openModalDomOverlay(overlay)

  void service.ensureCatalogLoaded().then(() => renderContent())
  renderContent()
}
