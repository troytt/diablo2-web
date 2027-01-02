/** Isometric sub-tile viewport camera extracted from `CommandMapper`. */

import {
  getViewportProfile,
  getViewportProfileBySize,
  screenToSubTile,
  subTileToScreen,
  VIEWPORT_800x600,
  type ViewportProfile,
  type ViewportResolution,
} from '../../view/viewport-profile.ts'
import type { CameraLike } from './mapper-context.ts'

/**
 * Isometric sub-tile camera tracking the player center for any registered `ViewportProfile`.
 */
export class ViewportCamera implements CameraLike {
  subX = 0
  subY = 0
  panelShiftX = 0
  shakeOffsetX = 0
  shakeOffsetY = 0
  viewportProfile: ViewportProfile

  constructor(
    widthOrProfile: number | ViewportProfile | ViewportResolution = VIEWPORT_800x600,
    height?: number,
  ) {
    this.viewportProfile =
      typeof widthOrProfile === 'number'
        ? getViewportProfileBySize(widthOrProfile, height)
        : getViewportProfile(widthOrProfile)
  }

  setPanelShiftX(panelShiftX: number): void {
    this.panelShiftX = panelShiftX
  }

  setShakeOffset(shakeOffsetX: number, shakeOffsetY: number): void {
    this.shakeOffsetX = shakeOffsetX
    this.shakeOffsetY = shakeOffsetY
  }

  screenToSubtile(
    screenX: number,
    screenY: number,
    panelShiftX = this.panelShiftX,
  ): { readonly x: number; readonly y: number } {
    const raw = screenToSubTile(
      screenX,
      screenY,
      this.subX,
      this.subY,
      this.viewportProfile,
      panelShiftX,
      this.shakeOffsetX,
      this.shakeOffsetY,
    )
    return {
      x: Math.round(raw.x),
      y: Math.round(raw.y),
    }
  }

  subtileToScreen(
    subX: number,
    subY: number,
    panelShiftX = this.panelShiftX,
  ): { readonly x: number; readonly y: number } {
    return subTileToScreen(
      subX,
      subY,
      this.subX,
      this.subY,
      this.viewportProfile,
      panelShiftX,
      this.shakeOffsetX,
      this.shakeOffsetY,
    )
  }

  snapTo(subX: number, subY: number): void {
    this.subX = subX
    this.subY = subY
  }

  update(subX: number, subY: number): void {
    this.subX = subX
    this.subY = subY
  }

  resize(widthOrProfile: number | ViewportProfile | ViewportResolution, height?: number): void {
    this.viewportProfile =
      typeof widthOrProfile === 'number'
        ? getViewportProfileBySize(widthOrProfile, height)
        : getViewportProfile(widthOrProfile)
  }
}
