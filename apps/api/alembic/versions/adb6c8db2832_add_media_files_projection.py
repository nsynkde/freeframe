"""add media_files projection

Revision ID: adb6c8db2832
Revises: e5f6a7b8c9d0
Create Date: 2026-12-03 12:23:38.668781

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'adb6c8db2832'
down_revision: Union[str, Sequence[str], None] = 'e5f6a7b8c9d0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('media_files', sa.Column('projection', sa.String(length=16), nullable=True))


def downgrade() -> None:
    op.drop_column('media_files', 'projection')
