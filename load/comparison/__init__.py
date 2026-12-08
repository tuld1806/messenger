"""Comparison-v1 load harness primitives and public reporting helpers."""

from .report import build_report, compare_runs, export_public_zip

try:  # runner is supplied by the measurement worker; reports stay importable alone.
    from .schedule import build_schedule, select_cohorts
    from .files import build_file_fixture
except ImportError:  # pragma: no cover - clean report-only installs
    build_schedule = select_cohorts = build_file_fixture = None

try:
    from .runner import run_measurement
except ImportError:  # pragma: no cover - worker may be absent in report-only runs
    run_measurement = None

__all__ = ["build_schedule", "select_cohorts", "build_file_fixture", "run_measurement", "build_report", "compare_runs", "export_public_zip"]
