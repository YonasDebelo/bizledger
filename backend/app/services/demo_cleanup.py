"""Standalone bounded cleanup command for expired demo workspaces.

Usage:
    python -m app.services.demo_cleanup
"""

from __future__ import annotations

import logging
import sys

from app.core.config import get_settings
from app.core.database import SessionLocal
from app.services.demo_service import cleanup_expired_demo_workspaces


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    logger = logging.getLogger("bizledger.demo_cleanup")
    settings = get_settings()
    if not settings.DEMO_MODE:
        logger.info("DEMO_MODE is disabled; skipping demo cleanup.")
        return 0

    total_deleted = 0
    max_batches = 20
    with SessionLocal() as db:
        for _ in range(max_batches):
            deleted = cleanup_expired_demo_workspaces(
                db,
                batch_size=settings.DEMO_CLEANUP_BATCH_SIZE,
            )
            total_deleted += deleted
            if deleted < settings.DEMO_CLEANUP_BATCH_SIZE:
                break

    logger.info("Expired demo workspace cleanup complete (deleted=%d).", total_deleted)
    return 0


if __name__ == "__main__":
    sys.exit(main())
