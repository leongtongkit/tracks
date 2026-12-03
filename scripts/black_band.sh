#!/bin/zsh
# Out-of-page black: a zoom that frames past the page's edge leaves the bottom of the picture pure black.
# 2 samples a second; a sample is black when the brightest pixel of its bottom 30% is under 30 (of 255).
# The video fails when more than 2% of samples are; the poster fails when it is.
# Usage: black_band.sh <video.mp4> [poster.jpg]
set -u
mp4=$1 poster=${2:-} fail=0
band=$(ffmpeg -hide_banner -nostats -i "$mp4" -an -vf "fps=2,crop=iw:ih*0.3:0:ih*0.7,signalstats,metadata=print:key=lavfi.signalstats.YMAX" -f null - 2>&1 \
  | python3 -c 'import re,sys; v=[float(x) for x in re.findall(r"YMAX=([0-9.]+)", sys.stdin.read())]; b=sum(x<30 for x in v); print(b, len(v), f"{100*b/max(1,len(v)):.1f}")')
read -r bb bn bp <<< "$band"
echo "bottom 30% pure black: $bb of $bn samples ($bp%)"
python3 -c "import sys; sys.exit(0 if $bn>0 and $bb<=0.02*$bn else 1)" || { echo "FAIL bottom 30% pure black in more than 2% of samples"; fail=1; }
if [ -n "$poster" ]; then
  pband=$(ffmpeg -hide_banner -nostats -i "$poster" -vf "crop=iw:ih*0.3:0:ih*0.7,signalstats,metadata=print:key=lavfi.signalstats.YMAX" -f null - 2>&1 | grep -o 'YMAX=[0-9.]*' | head -1 | cut -d= -f2)
  echo "poster bottom 30% brightest: $pband"
  python3 -c "import sys; sys.exit(0 if float('${pband:-0}')>=30 else 1)" || { echo "FAIL poster bottom 30% pure black"; fail=1; }
fi
exit $fail
