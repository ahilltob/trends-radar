"""Embed one JSON array of texts per line with pinned, runner-local model weights."""
import json
import os
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

root = Path(os.environ["RADAR_MODEL_DIR"])
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
model = ort.InferenceSession(str(root / "encoder.onnx"), options, providers=["CPUExecutionProvider"])
tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
tokenizer.enable_padding(pad_id=tokenizer.token_to_id("<pad>"), pad_token="<pad>")
tokenizer.enable_truncation(max_length=128)
names = {entry.name for entry in model.get_inputs()}


def embed(texts):
    result = []
    for start in range(0, len(texts), 12):
        items = tokenizer.encode_batch(texts[start:start + 12])
        features = {
            "input_ids": np.asarray([entry.ids for entry in items], dtype=np.int64),
            "attention_mask": np.asarray([entry.attention_mask for entry in items], dtype=np.int64),
            "token_type_ids": np.asarray([entry.type_ids for entry in items], dtype=np.int64),
        }
        tokens = model.run(None, {key: features[key] for key in names})[0]
        mask = features["attention_mask"][..., None].astype(np.float32)
        pooled = (tokens * mask).sum(axis=1) / mask.sum(axis=1).clip(min=1)
        vectors = pooled / np.linalg.norm(pooled, axis=1, keepdims=True).clip(min=1e-12)
        if vectors.shape != (len(items), 384) or not np.isfinite(vectors).all():
            raise ValueError("Invalid embedding dimensions or values.")
        result.extend(vectors.tolist())
    return result


for line in sys.stdin:
    print(json.dumps(embed(json.loads(line)), separators=(",", ":")), flush=True)
