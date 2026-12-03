import { afterEach, describe, expect, it } from 'vitest'
import { eyeUv, isProjection, loadProjection, saveProjection, sphereArc } from '../immersive'

describe('eyeUv', () => {
  it('maps side-by-side eyes to the left and right halves', () => {
    expect(eyeUv('side-by-side', 'left')).toEqual({ scaleU: 0.5, offsetU: 0, scaleV: 1, offsetV: 0 })
    expect(eyeUv('side-by-side', 'right')).toEqual({ scaleU: 0.5, offsetU: 0.5, scaleV: 1, offsetV: 0 })
  })

  it('maps top-bottom with the left eye on top (v = 1 is the top in three.js)', () => {
    expect(eyeUv('top-bottom', 'left')).toEqual({ scaleU: 1, offsetU: 0, scaleV: 0.5, offsetV: 0.5 })
    expect(eyeUv('top-bottom', 'right')).toEqual({ scaleU: 1, offsetU: 0, scaleV: 0.5, offsetV: 0 })
  })

  it('uses the whole frame for mono', () => {
    expect(eyeUv('mono', 'right')).toEqual({ scaleU: 1, offsetU: 0, scaleV: 1, offsetV: 0 })
  })
})

describe('sphereArc', () => {
  it('centres both spans on the same direction', () => {
    const full = sphereArc(360)
    const half = sphereArc(180)
    expect(full.phiStart + full.phiLength / 2).toBeCloseTo(half.phiStart + half.phiLength / 2)
    expect(half.phiLength).toBeCloseTo(Math.PI)
  })
})

describe('projection storage', () => {
  afterEach(() => localStorage.clear())

  it('keeps a per-version override until the saved default is picked again', () => {
    expect(loadProjection('v1')).toBeNull()
    saveProjection('v1', 'flat', '180-sbs')
    expect(loadProjection('v1')).toBe('flat')
    expect(loadProjection('v2')).toBeNull()
    saveProjection('v1', '180-sbs', '180-sbs')
    expect(loadProjection('v1')).toBeNull()
    expect(localStorage.length).toBe(0)
  })

  it('ignores an unknown stored value', () => {
    localStorage.setItem('ff:projection:v1', 'fisheye')
    expect(loadProjection('v1')).toBeNull()
    expect(isProjection('fisheye')).toBe(false)
  })
})
