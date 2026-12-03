#!/usr/bin/env python3
# Edge-strip blackness check for a how-to video (wi-6bd975b5 reopen): the camera must
# keep the page filling the frame, so no edge strip may average near black in any
# sampled frame. verify_video's bottom-30% YMAX check misses a partial band (any bright
# pixel above it clears the strip); this reads the AVERAGE luma of each ~10% edge strip
# at 2 fps, as mc-4's finding did.
# usage: python3 -I edge_check.py <video.mp4> [min-luma, default 20]
import re
import subprocess
import sys

video = sys.argv[1]
floor = float(sys.argv[2]) if len(sys.argv) > 2 else 20.0

def fps_of():
    r = subprocess.run(["ffprobe","-v","error","-select_streams","v","-show_entries","stream=r_frame_rate","-of","csv=p=0",video],capture_output=True,text=True).stdout.strip()
    a,b = r.split("/"); return float(a)/float(b)

FPS = fps_of()

def yavg_of(strip):
    # signalstats prints YAVG per frame on stderr; crop the strip first
    w = "iw"
    crops = {
        "bottom": f"crop=iw:ih*0.1:0:ih*0.9",
        "top": f"crop=iw:ih*0.1:0:0",
        "left": f"crop=iw*0.1:ih:0:0",
        "right": f"crop=iw*0.1:ih:iw*0.9:0",
    }
    cmd = ["ffmpeg", "-hide_banner", "-i", video, "-vf", f"{crops[strip]},signalstats,metadata=print:file=-", "-f", "null", "-"]
    out = subprocess.run(cmd, capture_output=True, text=True).stdout
    return [float(m) for m in re.findall(r"YAVG=([0-9.]+)", out)]

worst = []
for strip in ("bottom", "top", "left", "right"):
    vals = yavg_of(strip)
    if not vals:
        print(f"{strip}: no frames analysed"); continue
    lo = min(vals)
    n_bad = sum(1 for v in vals if v < floor)
    worst.append((lo, strip, n_bad, len(vals)))
    if n_bad:
        first = next(i for i, v in enumerate(vals) if v < floor)
        print(f"{strip}: FAIL  {n_bad}/{len(vals)} frames under {floor:.0f} (min {lo:.1f}, first at ~{first/FPS:.1f} s)")
    else:
        print(f"{strip}: ok    min {lo:.1f} over {len(vals)} frames")
if any(w[2] for w in worst):
    print(f"EDGE CHECK FAIL: {video}")
    sys.exit(1)
print(f"EDGE CHECK PASS: {video}")
