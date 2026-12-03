import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { useReviewStore } from '@/stores/review-store'
import type { AssetVersion } from '@/types'

const api = vi.hoisted(() => ({ get: vi.fn(async () => ({ url: 'x.m3u8' })), put: vi.fn() }))
const review = vi.hoisted(() => ({ refetchVersions: vi.fn(async () => {}) }))
vi.mock('@/lib/api', () => ({ api }))
vi.mock('../review-provider', () => ({
  useReview: () => ({
    registerPauseHandler: () => {},
    registerTogglePlayHandler: () => () => {},
    refetchVersions: review.refetchVersions,
  }),
}))
vi.mock('../immersive-view', () => ({ ImmersiveView: () => <div data-testid="immersive" /> }))
vi.mock('@/hooks/use-video-player', () => ({
  useVideoPlayer: () => ({
    videoRef: { current: null }, hlsRef: { current: null },
    isPlaying: false, currentTime: 0, duration: 100, buffered: 0,
    volume: 1, isMuted: false, playbackRate: 1,
    qualityLevels: [], currentQuality: -1, selectedQuality: -1, isLoading: false, isFullscreen: false, error: null,
    pause: () => {}, togglePlay: () => {}, seek: () => {}, setPlaybackRate: () => {},
    setQuality: () => {}, setVolume: () => {}, toggleMute: () => {}, toggleFullscreen: () => {},
  }),
}))

import { VideoPlayer } from '../video-player'

vi.stubGlobal('matchMedia', (query: string) => ({
  matches: true, media: query, onchange: null,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
}))

const file = { id: 'f1', version_id: 'v1', file_type: 'video', projection: '180-sbs' }
const version = { id: 'v1', asset_id: 'a1', version_number: 1, files: [file] } as unknown as AssetVersion

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  useReviewStore.setState({ currentVersion: version })
})
afterEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

const projectionSelect = () => screen.getByLabelText('Projection') as HTMLSelectElement

describe('projection default', () => {
  it('opens in the projection saved on the version', () => {
    render(<VideoPlayer assetId="a1" canSetProjection />)
    expect(projectionSelect().value).toBe('180-sbs')
    expect(screen.getByTestId('immersive')).toBeTruthy()
    expect(screen.queryByText('Save as default')).toBeNull()
  })

  it('lets an editor save a different view as the default for everyone', async () => {
    api.put.mockResolvedValue({ ...file, projection: 'flat' })
    render(<VideoPlayer assetId="a1" canSetProjection />)

    fireEvent.change(projectionSelect(), { target: { value: 'flat' } })
    fireEvent.click(screen.getByText('Save as default'))

    await waitFor(() => expect(screen.queryByText('Save as default')).toBeNull())
    expect(api.put).toHaveBeenCalledWith('/assets/a1/versions/v1/projection', { projection: 'flat' })
    expect(useReviewStore.getState().currentVersion?.files?.[0].projection).toBe('flat')
    expect(review.refetchVersions).toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
  })

  it('keeps a viewer’s change to their own browser', () => {
    render(<VideoPlayer assetId="a1" />)
    fireEvent.change(projectionSelect(), { target: { value: 'flat' } })
    expect(projectionSelect().value).toBe('flat')
    expect(screen.queryByText('Save as default')).toBeNull()
    expect(localStorage.getItem('ff:projection:v1')).toBe('flat')
  })
})
