export type Projection = 'flat' | '360' | '360-tb' | '360-sbs' | '180' | '180-tb' | '180-sbs'
export type Eye = 'left' | 'right'

export interface ProjectionInfo {
  label: string
  /** Horizontal coverage in degrees. */
  span: 180 | 360
  layout: 'mono' | 'top-bottom' | 'side-by-side'
}

export const PROJECTIONS: Record<Exclude<Projection, 'flat'>, ProjectionInfo> = {
  '360': { label: '360° mono', span: 360, layout: 'mono' },
  '360-tb': { label: '360° stereo (top/bottom)', span: 360, layout: 'top-bottom' },
  '360-sbs': { label: '360° stereo (side by side)', span: 360, layout: 'side-by-side' },
  '180': { label: '180° mono', span: 180, layout: 'mono' },
  '180-tb': { label: '180° stereo (top/bottom)', span: 180, layout: 'top-bottom' },
  '180-sbs': { label: '180° stereo (side by side)', span: 180, layout: 'side-by-side' },
}

export function isProjection(value: unknown): value is Projection {
  return value === 'flat' || (typeof value === 'string' && value in PROJECTIONS)
}

/** UV transform for one eye's part of the frame: u' = u * scaleU + offsetU. three.js puts v = 1 at the top. */
export function eyeUv(layout: ProjectionInfo['layout'], eye: Eye) {
  if (layout === 'side-by-side') {
    return { scaleU: 0.5, offsetU: eye === 'left' ? 0 : 0.5, scaleV: 1, offsetV: 0 }
  }
  if (layout === 'top-bottom') {
    return { scaleU: 1, offsetU: 0, scaleV: 0.5, offsetV: eye === 'left' ? 0.5 : 0 }
  }
  return { scaleU: 1, offsetU: 0, scaleV: 1, offsetV: 0 }
}

/** SphereGeometry phiStart/phiLength so the frame's centre column lands straight ahead after the mesh's -90° yaw. */
export function sphereArc(span: ProjectionInfo['span']) {
  return span === 360
    ? { phiStart: 0, phiLength: 2 * Math.PI }
    : { phiStart: Math.PI / 2, phiLength: Math.PI }
}

const STORAGE_PREFIX = 'ff:projection:'

/** This browser's own view choice for a version, or null to follow the saved default. */
export function loadProjection(key: string | undefined): Projection | null {
  if (!key) return null
  try {
    const value = localStorage.getItem(STORAGE_PREFIX + key)
    return isProjection(value) ? value : null
  } catch {
    return null
  }
}

/** Remembers a view choice; picking the saved default again forgets it. */
export function saveProjection(key: string | undefined, projection: Projection, savedDefault: Projection) {
  if (!key) return
  try {
    if (projection === savedDefault) localStorage.removeItem(STORAGE_PREFIX + key)
    else localStorage.setItem(STORAGE_PREFIX + key, projection)
  } catch {
    /* storage unavailable: the choice lasts for this view only */
  }
}
