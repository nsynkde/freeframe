"""PUT /assets/{id}/versions/{vid}/projection: editors set how a video version is displayed."""
import uuid
from unittest.mock import MagicMock, patch

from fastapi import HTTPException


def _media_file(version_id):
    mf = MagicMock()
    mf.configure_mock(
        id=uuid.uuid4(), version_id=version_id, file_type="video", original_filename="a.mp4",
        mime_type="video/mp4", file_size_bytes=1, s3_key_raw="raw/a.mp4", s3_key_processed=None,
        s3_key_thumbnail=None, width=8192, height=4096, duration_seconds=1.0, fps=50.0,
        projection="180-sbs", sequence_order=None,
    )
    return mf


def _url(asset_id, version_id):
    return f"/assets/{asset_id}/versions/{version_id}/projection"


def test_editor_sets_projection(client, mock_db, auth_headers):
    asset_id, version_id = uuid.uuid4(), uuid.uuid4()
    mf = _media_file(version_id)
    mock_db.join.return_value = mock_db
    mock_db.first.side_effect = [MagicMock(project_id=uuid.uuid4()), mf]
    with patch("apps.api.routers.assets.require_project_role") as require:
        r = client.put(_url(asset_id, version_id), json={"projection": "360"}, headers=auth_headers)
    assert r.status_code == 200
    assert mf.projection == "360"
    assert require.call_args.args[3].value == "editor"
    mock_db.commit.assert_called_once()


def test_clearing_returns_to_metadata_default(client, mock_db, auth_headers):
    mf = _media_file(uuid.uuid4())
    mock_db.join.return_value = mock_db
    mock_db.first.side_effect = [MagicMock(project_id=uuid.uuid4()), mf]
    with patch("apps.api.routers.assets.require_project_role"):
        r = client.put(_url(uuid.uuid4(), mf.version_id), json={"projection": None}, headers=auth_headers)
    assert r.status_code == 200
    assert mf.projection is None


def test_unknown_projection_is_rejected(client, mock_db, auth_headers):
    r = client.put(_url(uuid.uuid4(), uuid.uuid4()), json={"projection": "fisheye"}, headers=auth_headers)
    assert r.status_code == 422


def test_viewer_cannot_set_projection(client, mock_db, auth_headers):
    mock_db.first.side_effect = [MagicMock(project_id=uuid.uuid4())]
    with patch("apps.api.routers.assets.require_project_role", side_effect=HTTPException(403)):
        r = client.put(_url(uuid.uuid4(), uuid.uuid4()), json={"projection": "360"}, headers=auth_headers)
    assert r.status_code == 403
    mock_db.commit.assert_not_called()


def test_missing_video_version_is_404(client, mock_db, auth_headers):
    mock_db.join.return_value = mock_db
    mock_db.first.side_effect = [MagicMock(project_id=uuid.uuid4()), None]
    with patch("apps.api.routers.assets.require_project_role"):
        r = client.put(_url(uuid.uuid4(), uuid.uuid4()), json={"projection": "360"}, headers=auth_headers)
    assert r.status_code == 404
