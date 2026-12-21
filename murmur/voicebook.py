"""Remembered voices, one book per course folder: name a lecturer once and later lectures get the name by themselves."""
import base64

import numpy as np

MATCH, MARGIN = 0.75, 0.05  # tested: same person on another day 0.85-0.97, different people at most 0.71
KEEP = 6  # lectures remembered per person


def encode(v):
    v = np.asarray(v, np.float32)
    return base64.b64encode(np.round(v * 127 / (np.abs(v).max() or 1)).astype(np.int8).tobytes()).decode()


def decode(s):
    v = np.frombuffer(base64.b64decode(s), np.int8).astype(np.float32)
    return v / (np.linalg.norm(v) or 1)


def recognise(file, folder):
    """Name the speakers of `file` that sound like someone in the folder's book. Never overrides a name. True if any."""
    known = []
    for person in (folder or {}).get("voices") or []:
        if person["prints"]:
            c = np.mean([decode(p["v"]) for p in person["prints"]], axis=0)
            known.append((person["name"], c / (np.linalg.norm(c) or 1)))
    changed = False
    for k, print_ in (file.get("voices") or {}).items():
        if not known or file["speakerNames"].get(k):
            continue
        v = decode(print_)
        best = sorted(((float(v @ c), name) for name, c in known), reverse=True)
        if best[0][0] < MATCH or (len(best) > 1 and best[0][0] - best[1][0] < MARGIN):
            continue
        file["speakerNames"][k] = best[0][1]
        file["autoNames"][k] = 1
        changed = True
    return changed


def learn(file, k, name, folder):
    """Remember that speaker `k` of `file` is `name` ("" forgets). Returns False if there is no voice to remember."""
    if folder is None or k not in (file.get("voices") or {}):
        return False
    book = [{**p, "prints": [x for x in p["prints"] if not (x["file"] == file["id"] and x["spk"] == k)]} for p in folder.get("voices") or []]
    if name:
        person = next((p for p in book if p["name"].lower() == name.lower()), None)
        if person is None:
            person = {"name": name, "prints": []}
            book.append(person)
        person["name"] = name
        person["prints"] = [*person["prints"], {"file": file["id"], "spk": k, "v": file["voices"][k]}][-KEEP:]
    folder["voices"] = [p for p in book if p["prints"]]
    return True
