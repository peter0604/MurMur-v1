"""Where things live. MURMUR_HOME and MURMUR_MODELS can point elsewhere (used by the tests)."""
import os
import sys
from pathlib import Path


def library():
    """Your recordings and transcripts."""
    return Path(os.environ.get("MURMUR_HOME") or Path.home() / "Murmur")


def support():
    """The program's own files; safe to delete, the installer brings them back."""
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Murmur"
    return Path.home() / ".local" / "share" / "murmur"


def models():
    return Path(os.environ.get("MURMUR_MODELS") or support() / "models")
