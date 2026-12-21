"""The speech model: NVIDIA Parakeet, run by ONNX Runtime on the processor. Same model and code on every Mac."""
import os

import onnx_asr
import onnxruntime as ort

from .words import join_pieces


def session_options(threads=None):
    o = ort.SessionOptions()
    o.intra_op_num_threads = threads or default_threads()
    o.log_severity_level = 3
    return o


def default_threads():
    """Fast cores only: on a Mac the slow (efficiency) cores hold the others back."""
    try:
        import subprocess

        n = subprocess.run(["sysctl", "-n", "hw.perflevel0.physicalcpu"], capture_output=True, text=True, timeout=5).stdout
        return max(2, int(n))
    except (OSError, ValueError, subprocess.SubprocessError):
        return max(2, min(8, (os.cpu_count() or 4)))


class Parakeet:
    LONGEST = 30.0  # seconds per piece

    def __init__(self, folder, threads=None):
        self.model = onnx_asr.load_model(
            "nemo-conformer-tdt", str(folder), quantization="int8", sess_options=session_options(threads), providers=["CPUExecutionProvider"]
        ).with_timestamps()

    def words(self, sound, offset=0.0):
        """Words in a piece of sound (floats at 16 kHz); times in seconds, shifted by offset."""
        r = self.model.recognize(sound)
        return join_pieces(r.tokens or [], r.timestamps or [], r.end_timestamps or [], offset)
