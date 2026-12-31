"""Run on a disposable Windows runner. Nothing is uploaded."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

app = Path("portable/Recordly.exe").resolve(strict=True)
unpacked = app.parent / "resources/app.asar.unpacked"
ffmpeg = unpacked / "node_modules/ffmpeg-static/ffmpeg.exe"


def video(*args):
    return subprocess.check_output([ffmpeg, "-v", "error", "-xerror", *args], timeout=45)


def check_movie(movie):
    # Verify both colour changes at the centre, allowing for encoder rounding.
    pixels = video("-i", movie, "-vf", "fps=10,scale=32:18,crop=2:2:16:8",
                   "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1")
    samples = [tuple(pixels[i:i+3]) for i in range(0, len(pixels), 12)]
    red = sum(r > 150 and g < 100 for r, g, b in samples)
    green = sum(g > 150 and r < 100 for r, g, b in samples)
    print(movie.name, "10 Hz samples:", len(samples), "red:", red, "green:", green)
    if len(samples) < 15 or min(red, green) < 4:
        raise ValueError("Missing or incorrect video frames")


def capture(root):
    import tkinter as tk
    window = tk.Tk()
    window.overrideredirect(True)
    window.geometry("640x400+0+0")
    window.attributes("-topmost", True)
    window.configure(bg="red")
    window.update()
    movie = root / "capture.mp4"
    config = dict(outputPath=movie.as_posix(), displayX=0, displayY=0, fps=30,
                  regionX=80, regionY=64, regionWidth=480, regionHeight=270)
    helper = unpacked / "electron/native/bin/win32-x64/wgc-capture.exe"
    with subprocess.Popen([helper, json.dumps(config)], stdin=subprocess.PIPE,
                          stdout=subprocess.PIPE, text=True) as proc:
        try:
            for i in range(50):
                if proc.poll() is not None:
                    break
                window.configure(bg="red" if i % 10 < 5 else "#00ff00")
                window.update()
                time.sleep(0.1)
            output, _ = proc.communicate("stop\n", timeout=20)
            print(output)
            if proc.returncode or "CAPTURE_SIZE:480x270" not in output or "Recording stopped" not in output:
                raise RuntimeError(f"Native capture failed ({proc.returncode})")
        finally:
            if proc.poll() is None:
                proc.kill()
            window.destroy()
    check_movie(movie)
    export(root, movie)


def export(root, movie):
    project = root / "test.recordly"
    project.write_text(json.dumps(dict(version=1, videoPath=movie.name, editor={})), encoding="utf8")
    out = root / "export.mp4"
    subprocess.run([app, "--render", project, "--out", out, "--fps", "30", "--quality", "medium"],
                   check=True, timeout=165)
    check_movie(out)


with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    if sys.argv[1] == "capture":
        capture(root)
    else:
        movie = root / "fixture.mp4"
        video("-f", "lavfi", "-i", "color=red:s=640x360:d=1:r=30",
              "-f", "lavfi", "-i", "color=lime:s=640x360:d=1:r=30",
              "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-c:v", "libx264", movie)
        check_movie(movie)
        export(root, movie)
