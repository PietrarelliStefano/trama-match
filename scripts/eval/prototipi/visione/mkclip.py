import sys
exec(open("/tmp/claude-0/vis/scripts/calib.py").read().split("cv2.imwrite(\"/tmp/claude-0/vis/calib0.jpg\"")[0])
import subprocess
pos, vel = synth.players(22, 3); n = 150
p = subprocess.Popen(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", "1280x720", "-r", "5", "-i", "pipe:0",
                      "-vf", "scale=1920:1080", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "/tmp/claude-0/vis/synth.mp4"], stdin=subprocess.PIPE)
for i in range(n):
    ph = i / n * 2 * np.pi
    G = synth.camera_G(26 * np.sin(ph), 1.15 + 0.25 * np.sin(2.3 * ph), 17)
    img, _ = frame(G, np.clip(pos + vel * 0.2 * i * 0.3, [2, 2], [103, 66]), i)
    p.stdin.write(img.tobytes())
p.stdin.close(); p.wait(); print("ok")
