"""parse_probe_metadata (#124): fps fraction handling, 0/0 guard, duration fallback."""
from packages.transcoder.ffmpeg_transcoder import parse_probe_metadata


def test_fractional_ntsc_rate():
    meta = parse_probe_metadata({
        "streams": [{"r_frame_rate": "30000/1001", "width": 1920, "height": 1080, "duration": "10.5"}],
        "format": {"duration": "10.5"},
    })
    assert abs(meta.fps - 29.97002997) < 1e-6
    assert meta.width == 1920 and meta.height == 1080
    assert meta.duration_seconds == 10.5


def test_zero_denominator_rate_is_guarded():
    meta = parse_probe_metadata({"streams": [{"r_frame_rate": "0/0", "width": 640, "height": 480}]})
    assert meta.fps == 0.0


def test_missing_stream_duration_falls_back_to_format():
    meta = parse_probe_metadata({
        "streams": [{"r_frame_rate": "25/1", "width": 1280, "height": 720}],
        "format": {"duration": "42.25"},
    })
    assert meta.duration_seconds == 42.25


def test_no_video_stream_returns_none():
    assert parse_probe_metadata({"streams": [], "format": {"duration": "5"}}) is None


def test_missing_rate_yields_zero_fps_not_fabricated_30():
    meta = parse_probe_metadata({"streams": [{"width": 10, "height": 10, "duration": "1"}]})
    assert meta.fps == 0.0


# -- projection (spherical metadata) ------------------------------------------

def _spherical(width, height, stereo=None, **mapping):
    side = [{"side_data_type": "Spherical Mapping", "projection": "equirectangular", **mapping}]
    if stereo:
        side.append({"side_data_type": "Stereo 3D", "type": stereo})
    return {"streams": [{"r_frame_rate": "50/1", "width": width, "height": height, "side_data_list": side}]}


def test_resolve_180_sbs_without_bounds_is_read_from_the_eye_shape():
    # DaVinci Resolve's V1 XML says equirectangular + left-right and nothing about coverage.
    assert parse_probe_metadata(_spherical(8192, 4096, "side by side")).projection == "180-sbs"


def test_360_layouts():
    assert parse_probe_metadata(_spherical(3840, 1920)).projection == "360"
    assert parse_probe_metadata(_spherical(3840, 3840, "top and bottom")).projection == "360-tb"
    assert parse_probe_metadata(_spherical(7680, 1920, "side by side")).projection == "360-sbs"


def test_vr180_bounds_win_over_the_eye_shape():
    quarter = 2**30
    meta = parse_probe_metadata(_spherical(
        5760, 2880, "side by side", projection="tiled equirectangular",
        bound_left=quarter, bound_right=quarter, bound_top=0, bound_bottom=0,
    ))
    assert meta.projection == "180-sbs"


def test_half_equirectangular_is_180():
    assert parse_probe_metadata(_spherical(4096, 4096, projection="half equirectangular")).projection == "180"


def test_flat_video_and_cubemaps_have_no_projection():
    plain = {"streams": [{"r_frame_rate": "25/1", "width": 1920, "height": 1080}]}
    assert parse_probe_metadata(plain).projection is None
    assert parse_probe_metadata(_spherical(3072, 2048, projection="cubemap")).projection is None
