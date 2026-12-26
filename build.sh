set -euo pipefail
npm ci
mkdir -p media
ffmpeg -version | head -1
B=https://upload.wikimedia.org/wikipedia/commons/transcoded/1/10/Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm/Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm.1080p.vp9.webm
curl -fsSL --retry 3 -A "clip-cut-test/1.0" -o media/src.webm "$B"
# four 80 s stretches in the shapes the live cutter gets from YouTube: 720 lines (normal) and 1080 lines (HD)
i=0; for at in 60 190 330 480; do
  ffmpeg -v error -nostdin -y -ss $at -i media/src.webm -t 80 -vf "crop=1526:858,scale=1920:1080,fps=30" -c:v libx264 -preset veryfast -b:v 5M -maxrate 7M -bufsize 10M -c:a aac -b:a 128k media/s${i}_1080.mp4
  ffmpeg -v error -nostdin -y -i media/s${i}_1080.mp4 -vf scale=1280:720 -c:v libx264 -preset veryfast -b:v 2500k -maxrate 4M -bufsize 5M -c:a copy media/s${i}_720.mp4
  i=$((i+1)); done
rm media/src.webm; ls -la media
