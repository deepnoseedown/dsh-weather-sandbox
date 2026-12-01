"""qora-voca-zh 合成器 —— 插件内置版。

stdin:  一行 JSON  {"text": "...", "voice": "F2", "speed": 1.0}
stdout: WAV 原始字节
stderr: 出错说明

为什么是独立脚本而不是在 Node 里做：
  中文前端要 pypinyin + jieba（词级分词消歧），浏览器/Node 里没有等价物，
  自己用 JS 复刻音素映射风险太高。这里直接调原实现。

为什么不像原仓库那样 import tiny_voca：
  那样要装整个包（还带训练/标注/评测的一大堆依赖）。这里只需要两件事：
  文本 -> 音素，音素 -> ONNX。所以把 zh_text.py 和 text.py 直接放在同目录，
  用 sys.path 让 import 找到它们，其余一概不碰。

依赖（用户机器上需要）：
  onnxruntime, pypinyin, jieba, numpy
  不需要 torch —— 这一点很重要，torch 要几百 MB。
"""
import json
import struct
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ONNX = HERE / "model.onnx"
META = HERE / "model.json"

# 同目录放着 zh_text.py / text.py，直接当包导入
sys.path.insert(0, str(HERE))
from text import phonemize  # noqa: E402


def die(msg):
    sys.stderr.write(str(msg))
    sys.exit(2)


def wav_bytes(pcm, sr):
    data = pcm.tobytes()
    head = b"RIFF" + struct.pack("<I", 36 + len(data)) + b"WAVEfmt "
    head += struct.pack("<IHHIIHH", 16, 1, 1, sr, sr * 2, 2, 16)
    return head + b"data" + struct.pack("<I", len(data)) + data


def main():
    try:
        req = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except Exception as error:  # noqa: BLE001
        die("bad json: %s" % error)

    text = str(req.get("text", "")).strip()
    if not text:
        die("empty text")

    if not ONNX.exists():
        die("model.onnx not found: %s" % ONNX)

    meta = json.loads(META.read_text(encoding="utf-8"))
    voices = meta["voices"]
    voice = str(req.get("voice") or voices[0])
    if voice not in voices:
        voice = voices[0]
    speed = float(req.get("speed") or 1.0)

    try:
        ph = phonemize(text)
    except Exception as error:  # noqa: BLE001
        die("phonemize failed: %s" % error)

    # onnxruntime 在这里才导入：先让 phonemize 的错误（比如依赖缺失）
    # 以更清楚的形式先抛出来，而不是一上来就卡在 import 上。
    import onnxruntime as ort

    tok = np.array([list(ph.ids)], dtype=np.int64)
    sts = np.array([list(ph.stress)], dtype=np.int64)

    sess = ort.InferenceSession(str(ONNX), providers=["CPUExecutionProvider"])
    audio, _durations = sess.run(
        None,
        {
            "tokens": tok,
            "stress": sts,
            "voice": np.array([voices.index(voice)], dtype=np.int64),
            "speed": np.array([speed], dtype=np.float32),
            "pitch_shift": np.array([0.0], dtype=np.float32),
            "pitch_range": np.array([1.0], dtype=np.float32),
        },
    )

    wav = np.asarray(audio).reshape(-1)
    peak = float(np.max(np.abs(wav))) or 1.0
    wav = (wav / peak * 0.9).astype(np.float32)
    pcm = (wav * 32767).astype(np.int16)

    sys.stdout.buffer.write(wav_bytes(pcm, int(meta["sample_rate"])))
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    main()
