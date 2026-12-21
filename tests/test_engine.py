"""The real engine, where the speech models are installed (skipped elsewhere; the installer runs the same sample)."""
import pytest

from murmur.engine import models
from murmur.engine.pipeline import Engine


@pytest.mark.skipif(bool(models.missing()), reason="the speech models are not on this computer")
def test_the_sample_is_heard():
    assert Engine().try_out()
