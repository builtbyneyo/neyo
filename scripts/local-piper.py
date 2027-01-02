"""Cross-platform Piper speech synthesis for a Hermes command provider."""
import sys
import wave
from pathlib import Path

from piper import PiperVoice


def main():
    if len(sys.argv) != 4:
        raise SystemExit("usage: local-piper.py MODEL.onnx INPUT.txt OUTPUT.wav")
    model, source, target = sys.argv[1:]
    text = Path(source).read_text(encoding="utf-8").strip()
    if not text:
        raise SystemExit("No text to speak")
    voice = PiperVoice.load(model)
    with wave.open(target, "wb") as output:
        voice.synthesize_wav(text, output)


if __name__ == "__main__":
    main()
