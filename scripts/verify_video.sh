#!/bin/zsh
# Conductor-side check of a finished how-to video: format, size, length, streams, captions, audio level per caption,
# and no pure-black band where a zoom framed past the page (video and poster).
# Usage: verify_video.sh <video.mp4> <captions.vtt> <poster.jpg> [cues, default 10] [longest seconds, default 75]
set -u
mp4=$1 vtt=$2 poster=$3 cues=${4:-10} longest=${5:-75}; fail=0
preview=${mp4:h}/preview-captioned.mp4
size=$(stat -f %z "$mp4"); psize=$(stat -f %z "$poster")
dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$mp4")
v=$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt -of csv=p=0 "$mp4")
a=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,sample_rate -of csv=p=0 "$mp4")
tags=$(ffprobe -v error -show_entries format_tags -of compact "$mp4")
echo "size=$size bytes, poster=$psize bytes, duration=${dur}s, video=$v, audio=$a"
echo "format tags: $tags"
[ $size -lt 4000000 ] || { echo "FAIL size >= 4 MB"; fail=1; }
[ $psize -lt 153600 ] || { echo "FAIL poster >= 150 KB"; fail=1; }
python3 -c "import sys; d=float('$dur'); sys.exit(0 if 45<=d<=$longest else 1)" || { echo "FAIL duration outside 45-$longest s"; fail=1; }
[[ $v == h264,1280,720,yuv420p || $v == h264,1920,1080,yuv420p ]] || { echo "FAIL video stream"; fail=1; }
[[ $a == aac,* ]] || { echo "FAIL audio stream"; fail=1; }
for file in "$mp4" ${preview:+$( [ -e "$preview" ] && echo "$preview" )}; do
  test -f "$file" || { echo "FAIL missing $file"; fail=1; continue; }
  bytes=$(stat -f %z "$file")
  length=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$file")
  video=$(ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,pix_fmt -of csv=p=0 "$file")
  audio=$(ffprobe -v error -select_streams a:0 -show_entries stream=codec_name,sample_rate -of csv=p=0 "$file")
  echo "$file: size=$bytes duration=$length video=$video audio=$audio"
  [ "$bytes" -lt 4000000 ] || { echo "FAIL size"; fail=1; }
  [[ $video == h264,1280,720,yuv420p ]] || { echo "FAIL video stream"; fail=1; }
  [[ $audio == aac,* ]] || { echo "FAIL audio stream"; fail=1; }
  python3 -c 'import sys; sys.exit(0 if abs(float(sys.argv[1])-float(sys.argv[2])) <= .1 else 1)' "$dur" "$length" || { echo "FAIL duration mismatch"; fail=1; }
done
head -1 "$vtt" | grep -q '^WEBVTT' || { echo "FAIL vtt header"; fail=1; }
python3 - "$vtt" "$cues" <<'PYVTT' || { echo "FAIL expected $cues cues with 2 text lines each"; fail=1; }
import re, sys
text = open(sys.argv[1], encoding='utf-8').read().strip()
blocks = re.split(r'\n\s*\n', text)[1:]
if len(blocks) != int(sys.argv[2]) or any(len(block.splitlines()) != 3 or ' --> ' not in block.splitlines()[0] or not re.fullmatch(r'<b>.+</b>', block.splitlines()[1]) for block in blocks):
    sys.exit(1)
PYVTT
grep -E '^[0-9:.]+ --> [0-9:.]+' "$vtt" | while read -r s _ e; do
  cue=$(grep -A1 -F "$s --> $e" "$vtt" | tail -1)
  ss=$(python3 -c "p='$s'.split(':'); print(sum(float(x)*60**i for i,x in enumerate(reversed(p))))")
  ee=$(python3 -c "p='$e'.split(':'); print(sum(float(x)*60**i for i,x in enumerate(reversed(p))))")
  lvl=$(ffmpeg -hide_banner -nostats -ss $ss -to $ee -i "$mp4" -vn -af volumedetect -f null - 2>&1 | grep -o 'mean_volume: [-0-9.]* dB')
  echo "cue $s-$e  \"$cue\"  $lvl"
done
zsh "${0:A:h}/black_band.sh" "$mp4" "$poster" || fail=1
# the edge-strip average check (wi-6bd975b5): no edge may average near black in any frame
python3 -I "${0:A:h}/edge_check.py" "$mp4" || fail=1
exit $fail
