[English](./README.md) · 简体中文

<h1 align="center">
  <img width="168" alt="" src="./docs/media/recordly-app-fade.png" /><br>
  Recordly 2.0
</h1>

<p align="center">
  <a href="https://recordly.dev/downloads"><img src="https://img.shields.io/badge/macOS%20%7C%20Windows%20%7C%20Linux-111827?style=for-the-badge" alt="下载 macOS、Windows 或 Linux 版" /></a>
  <a href="./LICENSE.md"><img src="https://img.shields.io/badge/source-AGPLv3-2563eb?style=for-the-badge" alt="源代码采用 GNU AGPLv3 许可证" /></a>
</p>

![](./docs/media/recordly-hero.gif)

Recordly 是一款有自己设计主张的录屏工具，适合制作简洁美观的演示视频和操作教程。每次录制结束后，Recordly 都会自动为视频添加动效，让演示画面更干净利落。

你可以从[官网](https://recordly.dev/downloads)下载 Recordly，也可以在[这里](https://github.com/webadderallorg/Recordly/releases)选择适合你的版本。个人使用免费。

## 成片示例

<a href="./docs/media/recordly-example.mp4?raw=true"><img src="./docs/media/recordly-example.png" width="100%" alt="播放 Recordly 白板演示（MP4）" /></a>

## 主要功能

<table>
  <tr>
    <td width="61%" valign="top">
      <strong>自动缩放</strong><br><br>
      <img src="./docs/media/bento/01-automatic-zooms.gif" width="100%" alt="画面放大到选中的菜单项，再缩回原来的大小。" />
    </td>
    <td width="39%" valign="top">
      <strong>摄像头画面与背景</strong><br>
<br>
      <img src="./docs/media/bento/02-webcam.gif" width="100%" alt="桌面背景上叠加了圆形摄像头画面和录制计时器。" />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="39%" valign="top">
      <strong>字幕与音频</strong><br><br>
      <img src="./docs/media/bento/03-captions.gif" width="100%" alt="字幕随语音同步显示在录制窗口下方。" />
    </td>
    <td width="61%" valign="top">
      <strong>光标动效</strong><br><br>
      <img src="./docs/media/bento/04-smooth-cursors.gif" width="100%" alt="光标在设置项之间平滑移动，点击时会出现高亮效果。" />
    </td>
  </tr>
</table>

<table>
  <tr>
    <td width="61%" valign="top">
      <strong>时间轴编辑</strong><br><br>
      <img src="./docs/media/bento/05-editor.gif" width="100%" alt="Recordly 编辑器中的场景设置、摄像头画面和缩放时间轴。" />
    </td>
    <td width="39%" valign="top">
      <strong>链接分享</strong><br><br>
      <img src="./docs/media/bento/06-share-link.gif" width="100%" alt="在“发布”菜单中创建并复制分享链接。" />
    </td>
  </tr>
</table>

### 社区支持

<a href="https://coderabbit.link/recordly">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://www.coderabbit.ai/content/assets/white-typemark.svg" />
    <img src="https://www.coderabbit.ai/content/assets/orange-typemark.svg" width="248" alt="CodeRabbit" />
  </picture>
</a>

[CodeRabbit](https://coderabbit.link/recordly) 一直在为 Recordly 承担开发费用。

## 全部功能

### 屏幕录制

你可以录制整个屏幕或单个窗口，在支持区域录制的平台上还可以框选录制范围。录制前，可以分别选择是否开启摄像头、麦克风和系统音频。已有的录屏也能直接在编辑器中打开。

开始前可以设置倒计时、隐藏录制控件，并指定录屏文件的保存位置。录制过程中可以随时暂停，准备好后再继续。

### 自动与手动缩放

Recordly 会根据光标的活动轨迹推荐放大位置。你可以在时间轴上拖动缩放片段来更改开始时间，调整焦点和放大倍数，或延长画面放大的时间，让观众看清菜单里的选项。

录制时也可以手动标记需要放大的位置。将光标移到目标位置，在 macOS 上按 **⌘ + Option + Z**，在 Windows 或 Linux 上按 **Ctrl + Alt + Z**。

### 光标动效

调整光标大小，让移动轨迹更平滑。你还可以添加运动模糊、轻微摆动或点击回弹效果。制作循环 GIF 时，开启光标循环功能，光标就会在片尾回到起始位置。

选择光标样式并预览不同的光标动效预设。点击时可以显示涟漪、聚光灯、放射线或双环。你可以调整效果的颜色、大小、透明度和持续时间，还能单独设置点击回弹的力度和速度。

### 背景与摄像头画面

选择壁纸、渐变色、纯色或自己的图片作为背景。你可以分别调整四边的留白，设置圆角和阴影，也可以裁剪画面、调整宽高比，把横屏演示改成竖屏短片。

如果摄像头画面挡住了正在演示的按钮，直接拖动它就能换个位置。你也可以镜像翻转摄像头画面，让它随屏幕缩放自动调整大小，或在录制结束后替换摄像头素材。

你可以自定义渐变的颜色和角度，也可以用视频作为背景。摄像头画面支持裁剪，可以设为圆形或圆角矩形，还能调整边距和阴影。

### 时间轴与标注

剪掉开头的失误，加速播放等待加载的片段，或放慢一闪而过的操作。你可以用文字、箭头和图片标出重点，也可以模糊处理画面中的某个区域。将项目保存为 `.recordly` 文件，方便下次继续编辑。

从素材库中拖入多段录屏，在同一条时间轴上拼接。你可以在播放头所在位置拆分片段，重新排列片段顺序，也可以撤销或重做编辑。

制作标注时，可以从 Google Fonts 导入字体，用箭头指向需要讲解的控件，并调整局部模糊的强度。

### 字幕与音频

首次使用字幕功能时，Recordly 会下载语音识别模型，随后在你的设备上生成字幕。选中时间轴上的字幕，就能修正人名或调整显示时间。你还可以添加音频片段并调整音量。

选择语音识别模型和语言，再设置字幕的字体、字号和颜色。字幕可以淡入、上移或弹出。

在时间轴上展开片段的音轨。如果麦克风和系统声音分轨录制，就能单独调低应用音量，保持解说音量不变。

### 导出与分享

你可以将操作教程保存为 MP4，也可以把一小段操作导出为 GIF。导出 GIF 时，可以设置帧率、输出尺寸和是否循环播放。

如需分享视频，请登录后选择 **发布 → 创建分享链接**。Recordly 会渲染并上传成片，完成后即可复制链接。如果只想在本地导出，请选择 **保存到设备**。

选择画质和分辨率预设，也可以自定义输出尺寸。导出 GIF 时，勾选 **优化大小** 可以通过减少颜色数量和降低分辨率来缩小文件。

为分享的视频开启评论后，已登录的观众可以在具体的时间点留言。你可以在资料库中查找、打开或删除已分享的视频。

### 项目管理与偏好设置

你可以搜索原始录屏，对已保存的项目进行排序，并用文件夹整理项目。还可以从设备导入片段，或重复使用资料库中的录屏。

你可以自定义快捷键、切换界面语言，并选择浅色或深色主题，也可以让主题跟随系统设置。

## 免费吗？
Recordly 供个人免费使用。

## 致谢

本项目由 Young Yu Chen 创建。你可以通过 youngchen3442@gmail.com 联系我。如果你在使用应用时遇到问题，请发邮件至 support@recordly.dev。

本项目最初是从 OpenScreen 分叉而来的（约 10%）。需要说明的是，你看到的自动缩放和其他所有视觉效果均由 Recordly 开发。

Recordly 采用 AGPL-3.0 许可证。使用官方下载的应用需要商业许可证，自行在本地构建的开发版则可按需使用。
