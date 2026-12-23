<p align="center">
  <img src="app_icon.png" alt="Subtitle Sync Studio icon" width="128">
</p>

<h1 align="center">Subtitle Sync Studio</h1>

<p align="center">
  <b>A sleek, modern desktop app to synchronize, extract, generate (Whisper AI), and translate subtitles with reference audio.</b>
</p>

<p align="center">
  <a href="https://github.com/DH-0216/Subtitle-Sync/releases"><img src="https://img.shields.io/github/downloads/DH-0216/Subtitle-Sync/total?color=2ea44f&logo=github" alt="Total Downloads"></a>
  <a href="https://github.com/DH-0216/Subtitle-Sync/releases"><img src="https://img.shields.io/github/v/release/DH-0216/Subtitle-Sync?logo=github" alt="Latest Release"></a>
  <img src="https://img.shields.io/badge/Framework-Electron--Vite-2563EB?logo=electron&logoColor=white" alt="Electron">
  <img src="https://img.shields.io/badge/UI-React_18_%2B_Tailwind-06B6D4?logo=react&logoColor=white" alt="React 18 + Tailwind">
  <img src="https://img.shields.io/badge/Engines-FFmpeg_%7C_ffsubsync_%7C_Whisper-6C5CE7" alt="Engines">
  <a href="https://github.com/DH-0216/Subtitle-Sync/releases"><img src="https://img.shields.io/badge/Platform-Windows-0078D6?logo=windows&logoColor=white" alt="Windows"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-GPLv3-blue.svg" alt="License: GPL v3"></a>
</p>

<br>

<p align="center">
  <a href="https://github.com/DH-0216/Subtitle-Sync/releases/latest/download/SubtitleSync-Setup.exe">
    <img src="https://img.shields.io/badge/⬇️%20Download-Windows%20Installer-blue?style=for-the-badge&logo=windows" alt="Download Windows Installer">
  </a>
  &nbsp;&nbsp;
  <a href="https://github.com/DH-0216/Subtitle-Sync/releases/latest/download/SubtitleSync-Portable.exe">
    <img src="https://img.shields.io/badge/⬇️%20Download-Portable%20(.exe)-6C5CE7?style=for-the-badge&logo=windows" alt="Download Portable">
  </a>
</p>

<p align="center">
  <img src="app_preview.png" alt="Subtitle Sync Studio Interface" width="800">
</p>

> [!IMPORTANT]
> **100% Free & Open Source:** Subtitle Sync Studio is completely free. If you paid or were charged money for this software on any marketplace (e.g. Microsoft Store, Gumroad, eBay, Etsy), you were scammed. Please request an immediate refund and download the official version for free from [GitHub](https://github.com/DH-0216/Subtitle-Sync).

---

## 🚀 Quick Start (Download)

Download the latest version directly or pick your package from the [**GitHub Releases**](https://github.com/DH-0216/Subtitle-Sync/releases/latest) page:

| Package | File | Direct Download | Description |
| :--- | :--- | :--- | :--- |
| **Windows Installer** *(Recommended)* | **`SubtitleSync-Setup.exe`** | [**Download Setup**](https://github.com/DH-0216/Subtitle-Sync/releases/latest/download/SubtitleSync-Setup.exe) | Standard setup wizard. Installs to Program Files, adds Start Menu & Desktop shortcuts, includes standard uninstaller, and sets up FFmpeg offline. |
| **Portable Version** | **`SubtitleSync-Portable.exe`** | [**Download Portable**](https://github.com/DH-0216/Subtitle-Sync/releases/latest/download/SubtitleSync-Portable.exe) | Standalone single `.exe`. Zero installation required. If FFmpeg is missing, prompts with an in-app 1-click auto-setup button. |

---

## ✨ Features

- **⚡ Automated Batch Processing Queue**:
  - Multi-task queue pipeline supporting **Synchronize**, **Extract Subtitles**, **Generate (Whisper AI)**, and **Translate (Gemini AI)** in sequence.
  - Intelligent drag-and-drop auto-pairing for TV series episodes (e.g., matching `Chernobyl.S01E04.mkv` with `Chernobyl.S01E04.srt`).
  - Seamless mode switching between standalone `.srt` files and embedded MKV/MP4 tracks.
  - Real-time queue progress indicators and live console execution logger.
- **3 Powerful Sync Modes**:
  - **Standard**: Fast 1-pass alignment for matching video and subtitle cuts.
  - **Smart**: 4-pass scoring algorithm (wide $\pm$15 min search, frame-rate drift fix with `--gss`, and alternate `auditok` speech detector) to fix subtitles that slowly drift (e.g. 23.976 vs 25 fps).
  - **Split sync**: Slices subtitles and audio into 2-minute parts to align different video cuts (WEBRip vs HDTV with commercial ads or recaps added/removed).
- **🎙️ Offline AI Subtitle Generation (Whisper.cpp)**: Automatically transcribe speech from videos into synchronized `.srt` subtitles completely offline using local Whisper models (Tiny, Base, Small, Medium, Large-v3-Turbo) — 100% private with no cloud uploads required.
- **🌐 AI Subtitle Translation**: Translate subtitles into any target language with one click using Google Gemini or OpenAI API keys.
- **📦 Embedded Subtitle Track Extractor**: Easily extract existing embedded subtitle streams (SRT, ASS, VTT, etc.) directly from multi-track MKV/MP4 files with interactive clickable track cards, format/SDH badges, and residual formatting tag cleaning.
- **Audio Track Picker**: Detects multi-track video streams via FFmpeg and allows picking the exact audio track (language, codec, channels) matching your subtitle.
- **Guided Step-by-Step Workflow**: Clear 3-step interface with intelligent lock states until video and subtitle files are loaded.
- **🔄 Smart In-App Auto-Updater**: Instant notification when a new release is available with changelog viewer, lightweight differential delta downloads (~15–20 MB), and silent in-place installation.
- **🎨 Modern UI, Themes & Dark Mode**: Sleek cards, clean typography, dynamic status indicators, and one-click switching between Dark, Light, and **Glassmorphism (Frosted Glass)** themes.
- **Embedded Activity Console**: View speech alignment and transcription progress in real time with detailed exit reports.
- **Direct Output Access**: Quickly open the destination folder containing your output subtitles with one click.
- **Standalone Portable App**: Available as a single double-clickable Windows `.exe` with zero installation required.

---

## 🛠️ Prerequisites

### For General Users (Downloading Releases)
> [!NOTE]
> **No prerequisites required!** If you download **`SubtitleSync-Setup.exe`** or **`SubtitleSync-Portable.exe`**, all engines (`ffmpeg.exe`, `ffsubsync.exe`, and Whisper AI speech engine) are bundled inside. You do not need to install Python, Node.js, or FFmpeg.

---

### For Developers (Cloning & Building from Source)
If you want to clone this repository and build the executables yourself, your machine needs:

1. **[Node.js](https://nodejs.org/)** (v18 or higher) & **npm**:
   - Required for the Electron framework, React frontend, and packaging.
2. **[Python](https://www.python.org/downloads/)** (v3.10 or higher) with pip:
   - Required by `build.bat` to compile the standalone `bin/ffsubsync.exe` (~43 MB) on the fly.
   - > [!IMPORTANT]
     > During Python installation on Windows, ensure you check the box: **"Add python.exe to PATH"**.
3. **Internet Connection** (on initial build):
   - To install npm dependencies, fetch Python build packages, and automatically download the official FFmpeg release.

---

## 💻 Running in Development Mode

```bash
# 1. Clone the repository
git clone https://github.com/DH-0216/Subtitle-Sync.git
cd Subtitle-Sync

# 2. Install dependencies
npm install

# 3. Ensure engine binaries exist in bin/ (optional, build.bat does this too)
# Place or allow build.bat to generate bin/ffmpeg.exe and bin/ffsubsync.exe

# 4. Launch the app in development mode
npm run dev
```

---

## 📦 Building the Executable & Installer

You can build both the standalone portable `.exe` and the standard Windows setup installer using the included 1-click builder:

1. Double-click **`build.bat`** (or run `.\build.bat` in terminal).
2. It will automatically:
   - Check Node.js and Python environments on your PATH.
   - Install required frontend dependencies (`npm install`).
   - Automatically download official `ffmpeg.exe` into `bin/` if missing.
   - Automatically compile the self-contained standalone `bin/ffsubsync.exe` (~43 MB) using PyInstaller if missing.
   - Bundle frontend assets with Vite & Electron.
   - Package the portable **`dist/SubtitleSync-Portable.exe`** and installer **`dist/SubtitleSync-Setup.exe`** with Electron Builder.
   - Create/update the double-click desktop shortcut (`Subtitle Sync.lnk`).

### 🛠️ Offline vs. Automated Engine Setup:
The application bundles FFmpeg and FFSubSync in `bin/` so end users have zero external dependencies:
- **Automated Setup (Default):** If either binary is missing in `bin/`, `build.bat` fetches `ffmpeg.exe` and compiles standalone `ffsubsync.exe` automatically. You can also run `build.bat --binaries` to only prepare engine binaries.
- **100% Offline Build:** If you already have `ffmpeg.exe` and a standalone `ffsubsync.exe`, simply place them in the `bin/` folder before running `build.bat`. It will detect them and skip downloads/compilation.

Or package manually via npm:

```bash
npm run package
```

---

## 📂 File Structure

```text
├── src/                     # Electron + React source code
│   ├── main/                # Electron main process (IPC, engines, window & updater management)
│   ├── preload/             # Electron preload context bridge
│   ├── shared/              # Shared AI model definitions, links, version & error utils
│   └── renderer/            # React 18 + Tailwind CSS frontend UI
│       ├── assets/          # App icons and media assets
│       ├── components/      # Modals, ActivityConsole, cards & navigation
│       ├── views/           # Modular workflow views (Sync, Extract, Translate, Generate, Batch)
│       ├── hooks/           # Modular workflow logic hooks
│       ├── store/           # Zustand state management stores
│       ├── theme/           # Theme registry, CSS definitions & styles
│       └── App.tsx          # Main React application shell
├── electron.vite.config.ts  # Vite configuration for main, preload and renderer
├── package.json             # App manifest, dependencies & electron-builder targets
├── app_icon.ico             # Windows multi-resolution icon
├── app_icon.png             # High-resolution icon preview
├── app_preview.png          # Desktop application preview screenshot
├── LICENSE                  # GNU General Public License v3.0
├── build.bat                # All-in-One builder (Electron Builder + engine binary management)
├── bin/                     # Standalone engine binaries (ffmpeg.exe, ffsubsync.exe, whisper.cpp & DLLs)
├── dist/                    # Compiled distribution output folder
│   ├── SubtitleSync-Setup.exe            # Standard Windows Setup Installer
│   └── SubtitleSync-Portable.exe         # Standalone portable application
└── README.md                # Project documentation
```

---

## 📄 Output Files

Output subtitle files are automatically saved in the same directory as the original video or subtitle files:
- **Synchronized Subtitles**: `Movie.Title.synced.srt`
- **AI Generated Subtitles**: `Movie.Title.generated.srt`
- **AI Translated Subtitles**: `Movie.Title.translated.si.srt`
- **Extracted Subtitle Tracks**: `Movie.Title.track1.eng.srt`

---

## 🙏 Credits & Third-Party Notices

Subtitle Sync Studio relies on the following open-source projects:

- **[FFmpeg](https://ffmpeg.org/)**: Multimedia framework used to extract, probe, and analyze audio and subtitle streams from video files. FFmpeg is licensed under the [GNU LGPL / GPL](https://ffmpeg.org/legal.html). Its source code can be downloaded from [ffmpeg.org/download.html](https://ffmpeg.org/download.html).
- **[ffsubsync](https://github.com/smacke/ffsubsync)**: Speech-to-subtitle alignment engine powered by [ffsubsync](https://github.com/smacke/ffsubsync) (MIT License).
- **[whisper.cpp](https://github.com/ggerganov/whisper.cpp)**: High-performance C/C++ port of OpenAI's Whisper model by Georgi Gerganov for offline speech recognition (MIT License).
- **[Electron](https://www.electronjs.org/)** & **[React](https://react.dev/)**: Desktop application shell and modern reactive user interface (MIT License).
- **[Google Gemini](https://ai.google.dev/) & [OpenAI](https://openai.com/)**: Large Language Model APIs powering intelligent, context-aware subtitle translation.

---

## 📜 License

This project is licensed under the **GNU General Public License v3.0 (GPLv3)** — see the [LICENSE](LICENSE) file for the full text.

- **Freedom to Use & Modify**: You are free to run, study, modify, and share this software.
- **Copyleft Protection**: Any redistributed copies or derivative works must also be open source under the exact same GPLv3 license and provide complete source code.
- **No Warranty**: Provided as-is without warranties of any kind.
