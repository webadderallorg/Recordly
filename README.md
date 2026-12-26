English · [简体中文](./README.zh-CN.md)

<h1 align="center">
  <img width="168" alt="" src="./docs/media/recordly-app-fade.png" /><br>
  Recordly 2.0
</h1>

<p align="center">
  <a href="https://recordly.dev/downloads"><img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-111827?style=for-the-badge" alt="Download for macOS, Windows or Linux" /></a>
  <a href="./LICENSE.md"><img src="https://img.shields.io/badge/source-AGPLv3-2563eb?style=for-the-badge" alt="Source code licensed under GNU AGPLv3" /></a>
</p>

![](./docs/media/recordly-hero.gif)

Recordly is an opinionated screen recorder for making neat demos and walkthroughs. Each time you finish a recording, the app applies special effects to your video automatically so it looks like a clean demo.

You can get Recordly from our [official website](https://recordly.dev/downloads), or pick a download [here](https://github.com/webadderallorg/Recordly/releases).

## Example output

<a href="./docs/media/recordly-example.mp4?raw=true"><img src="./docs/media/recordly-example.png" width="100%" alt="Play the Recordly whiteboard walkthrough (MP4)" /></a>

## Main features

<table>
  <tr>
    <td width="61%" valign="top">
      <strong>Automatic zooms</strong><br><br>
      <img src="./docs/media/bento/01-automatic-zooms.gif" width="100%" alt="The recording zooms in on a menu selection and back out." />
    </td>
    <td width="39%" valign="top">
      <strong>Webcam overlays and backgrounds</strong><br>
<br>
      <img src="./docs/media/bento/02-webcam.gif" width="100%" alt="A circular webcam feed over a desktop background with a recording timer." />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="39%" valign="top">
      <strong>Captions and audio</strong><br><br>
      <img src="./docs/media/bento/03-captions.gif" width="100%" alt="Timed captions appear beneath the recorded window." />
    </td>
    <td width="61%" valign="top">
      <strong>Cursor effects</strong><br><br>
      <img src="./docs/media/bento/04-smooth-cursors.gif" width="100%" alt="The cursor moves smoothly between settings and highlights clicks." />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="61%" valign="top">
      <strong>Timeline editing</strong><br><br>
      <img src="./docs/media/bento/05-editor.gif" width="100%" alt="Recordly editor with scene settings, a webcam overlay and the zoom timeline." />
    </td>
    <td width="39%" valign="top">
      <strong>Share links</strong><br><br>
      <img src="./docs/media/bento/06-share-link.gif" width="100%" alt="Creating and copying a share link from the Publish menu." />
    </td>
  </tr>
</table>

### Supported by the community

<a href="https://coderabbit.link/recordly">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://www.coderabbit.ai/content/assets/white-typemark.svg" />
    <img src="https://www.coderabbit.ai/content/assets/orange-typemark.svg" width="248" alt="CodeRabbit" />
  </picture>
</a>

[CodeRabbit](https://coderabbit.link/recordly) continues to cover the costs of developing Recordly.

## All features

### Screen recording

Record a whole display, a single window or a selected area on supported platforms. Choose whether to include your webcam, microphone and system audio. You can also open an existing recording in the editor.

Set a countdown before you start, hide the recording controls and pause between takes. Choose a folder for your recordings so you can find the original files later.

### Automatic and manual zooms

Recordly uses cursor activity to suggest where to zoom in. Drag a zoom on the timeline to change when it starts, adjust the focus and magnification, or extend it to give viewers time to read a menu.

You can also mark a spot while recording. Point at it and press **⌘ + Option + Z** on macOS or **Ctrl + Alt + Z** on Windows and Linux.

### Cursor effects

Adjust the cursor’s size and smooth out shaky movements. The cursor keeps the same size on screen when the video zooms in; lower **Keep cursor size constant** in Advanced cursor settings if you’d rather it scale with the zoom. Add motion blur, a slight sway or a bounce on click. For looping GIFs, enable **Loop cursor** to bring the pointer back to its starting position at the end of the clip.

Choose a cursor style and preview movement presets. Highlight clicks with a ripple, spotlight, burst or pair of rings. Adjust the colour, size, opacity and duration of the effect, then fine-tune the strength and speed of the click bounce.

### Backgrounds and webcam

Choose a wallpaper, gradient, solid colour or your own image. Adjust the padding on each side, round the corners and add a shadow. Crop the recording and change the aspect ratio to turn a widescreen demo into a vertical clip.

If your webcam covers a button you’re demonstrating, drag it out of the way. You can also mirror the camera, have the overlay resize as the screen zooms, or replace the webcam footage after recording.

Create a custom gradient with your own colours and angle, or use a video as the background. Crop your webcam feed, choose a circle or rounded rectangle, and adjust the margins and shadow.

### Timeline and annotations

Trim out a false start, speed through a loading screen or slow down a quick gesture. Add text, arrows and images to point out details, or blur part of the screen. Save a `.recordly` project to pick up where you left off.

On macOS, **Redact** scans recordings on your device for email addresses, phone numbers, faces, or text. With a Desktop license or Cloud subscription, you can review what it finds and add masks. Applied masks stay aligned when you change the crop, but newly visible areas may need another scan. Check the entire export before sharing: automatic detection can miss details. Projects with tracked masks require a version of Recordly that supports Redact.

Drag several recordings from the Clips library onto one timeline. Right-click a timeline item, or focus it and press **Shift + F10**, to see the available edits and their shortcuts. Split a clip at the playhead, rearrange the pieces and undo or redo edits as you go.

For a callout, import a typeface from Google Fonts, point an arrow at the relevant control and adjust the blur strength over any distracting details.

### Captions and audio

Recordly downloads the speech model on first use and generates captions on your device. Select a caption on the timeline to correct a name or adjust its timing. You can also add audio clips and change their volume.

Choose a transcription model and language, then set the caption font, size and colour. Captions can fade in, rise into view or pop onto the screen.

Show a clip’s audio tracks on the timeline. When the microphone and system audio were recorded separately, you can turn down the app sounds without lowering your narration.

### Export and sharing

Save a walkthrough as an MP4 or export a short interaction as a GIF. For GIFs, choose the frame rate, output size and whether the animation loops.

To share a video, sign in and choose **Publish → Create share link**. Recordly renders and uploads the finished video, then gives you a link to copy. For a local file, choose **Save to device**.

Choose a quality setting and a resolution preset, or enter custom dimensions. For a smaller GIF, **Optimize size** reduces the colour count and resolution.

Enable comments on a shared video so signed-in viewers can leave feedback at a specific moment. You can find, open and delete shared videos in your library.

### Projects and preferences

Start a recording from the **Record new** tile, or use **Library options** to sort saved projects. Right-click a project or folder for its actions, or open the same menu with Shift+F10. Search original recordings, import clips from your device or reuse a recording from the library.

Customise keyboard shortcuts, change the interface language and choose a light or dark theme, or follow your system settings.

## Resizing the recording panel on Wayland

If a menu is cut off, quit Recordly and start it with `RECORDLY_WAYLAND_RESIZABLE_HUD=1` in the environment. You can then use your compositor to make the panel taller. If your window manager tiles the panel, switch it to floating mode first. Leave the variable unset to keep the default fixed size.

## Debian and Ubuntu packages

Releases include `.deb` packages for amd64 and arm64. Download a release package for your architecture from the [releases page](https://github.com/webadderallorg/Recordly/releases), verify its checksum against that release's `SHA256SUMS.txt`, and install it with `sudo apt install ./Recordly-linux-amd64.deb` or `sudo apt install ./Recordly-linux-arm64.deb`.

To download and verify the latest stable package automatically, run the repository's [download script](scripts/download-deb.sh):

```bash
curl -fsSL https://raw.githubusercontent.com/webadderallorg/Recordly/main/scripts/download-deb.sh -o download-deb.sh
sh download-deb.sh
```

The script detects the host architecture, checks the package against `SHA256SUMS.txt`, and prints the installation command. It requires `awk`, `curl`, `mktemp`, and `sha256sum`. Pass a release tag to download a specific version, for example `sh download-deb.sh v2.0.0`. A release must contain a package for your architecture and `SHA256SUMS.txt`. Remove or move an older download before downloading again.

## Is it free?
Recordly is free for personal use.


## Acknowledgements

This project was created by Young Yu Chen. You can contact me at youngchen3442@gmail.com. If it's about an app issue or similar, please email support@recordly.dev

Recordly is licensed under AGPL-3.0. You'll need to have a commercial license for the official app downloads, but you're free to use local dev builds however you see fit.
