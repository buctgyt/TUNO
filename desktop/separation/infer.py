"""Offline inference for the single audited UVR vocal checkpoint. No network I/O."""
import hashlib
import json
import os
import subprocess
import sys
import time
import wave
from contextlib import ExitStack
from pathlib import Path

import numpy as np
import onnxruntime as ort

MODEL = json.loads(Path(__file__).with_name("model.json").read_text(encoding="utf8"))
N, H, F, T = (MODEL[k] for k in ("nfft", "hop", "bins", "frames"))
LENGTH = H * (T - 1)
TRIM = N // 2
STRIDE = LENGTH - 2 * TRIM
WINDOW = np.hanning(N + 1)[:-1].astype("float32")
RATE = MODEL["rate"]


def predict(session, audio):
    padded = np.pad(audio, ((0, 0), (TRIM, TRIM)), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, N, axis=1)[:, ::H]
    spectrum = np.fft.rfft(frames * WINDOW, axis=-1)[:, :, :F].transpose(0, 2, 1)
    features = np.stack((spectrum.real, spectrum.imag), axis=1).reshape(1, 4, F, T)
    features[:, :, :3] = 0
    out = session.run(None, {"input": np.ascontiguousarray(features, dtype=np.float32)})[0]
    spec = (out[0, ::2] + 1j * out[0, 1::2]).transpose(0, 2, 1)
    frames = np.fft.irfft(spec, n=N, axis=-1) * WINDOW
    result = np.zeros((2, LENGTH + N), dtype=np.float32)
    norm = np.zeros(LENGTH + N, dtype=np.float32)
    for i in range(T):
        span = slice(i * H, i * H + N)
        result[:, span] += frames[:, i]
        norm[span] += WINDOW ** 2
    center = slice(2 * TRIM, LENGTH)
    return result[:, center] / norm[center] * MODEL["compensate"]


def separate(original, dest, weights):
    started = time.perf_counter()
    with weights.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != MODEL["sha256"]:
            raise ValueError("Model SHA-256 mismatch")
    options = ort.SessionOptions()
    options.intra_op_num_threads = min(4, os.cpu_count() or 1)
    session = ort.InferenceSession(str(weights), options, providers=["CPUExecutionProvider"])
    raw = dest / "decode.f32"
    try:
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-protocol_whitelist", "file",
                        "-i", str(original), "-map", "0:a:0", "-vn", "-ac", "2", "-ar", str(RATE),
                        "-f", "f32le", "-n", str(raw)], check=True)
        samples = raw.stat().st_size // 8
        if not 0 < samples <= (0xffffffff - 36) // 4:
            raise ValueError("Empty input or stereo WAV size limit exceeded")
        clipped = [0, 0]
        with raw.open("rb") as source, ExitStack() as stack:
            writers = [stack.enter_context(wave.open(str(dest / name), "wb"))
                       for name in ("Vocals.wav", "Instrumental.wav")]
            for w in writers:
                w.setparams((2, 2, RATE, 0, "NONE", ""))
            for start in range(0, samples, STRIDE):
                left = max(0, start - TRIM)
                offset = max(0, TRIM - start)
                source.seek(8 * left)
                block = np.zeros((2, LENGTH), dtype="float32")
                data = np.frombuffer(source.read(8 * min(samples-left, LENGTH-offset)),
                                     dtype="<f4").reshape(-1, 2).T
                block[:, offset:offset+data.shape[1]] = data
                count = min(STRIDE, samples - start)
                vocal = predict(session, block)[:, :count]
                for i, track in enumerate((vocal, block[:, TRIM:TRIM+count] - vocal)):
                    if not np.isfinite(track).all():
                        raise ValueError("Nonfinite model output")
                    clipped[i] += int(np.count_nonzero(np.abs(track) >= 1))
                    writers[i].writeframesraw(np.clip(np.rint(track.T * 32768), -32768, 32767).astype("<i2").tobytes())
                print(json.dumps({"fraction": (start+count)/samples}), flush=True)
        return dict(model=MODEL, provider="CPUExecutionProvider", ort=ort.__version__,
                    numpy=np.__version__, threads=options.intra_op_num_threads, samples=samples,
                    rate=RATE, stride=STRIDE, contextSamples=TRIM, clippedChannelSamples=clipped,
                    seconds=time.perf_counter()-started)
    finally:
        raw.unlink(missing_ok=True)


if __name__ == "__main__":
    src, folder, model = map(Path, sys.argv[1:])
    info = separate(src, folder, model)
    (folder / "inference.json").write_text(json.dumps(info, indent=2), encoding="utf8")
