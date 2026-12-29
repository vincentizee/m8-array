# m8-array

A companion for a [Dirtywave M8](https://dirtywave.com/) connected by USB. It shows **all 8 tracks side by side**, with the previous phrases above and the next ones below, while you keep editing on the real M8.

![Typing notes into a phrase](gifs/typing.gif)

This is an attempt to make writing and editing on the M8 as frictionless and intuitive as possible, by faking quality-of-life changes, layouts from other trackers, and ideas I've had over several years with the regular single-screen M8 and LSDj. The most obvious one is seeing all 8 tracks at once, for clarity and a better perspective. There are also shortcuts you can customize, and macros that do the moving around for you.

Unofficial: not made, endorsed or supported by Dirtywave.

> **DISCLAIMER!** I am not a programmer. This was made entirely with code from an AI coding agent, which I can't pretend to understand. I'm hoping that you will see this more as a proof of concept or stand-in, until a seasoned programmer steps in and creates something similar.
>
> I still hope it can be useful for composers who want a more frictionless experience writing music with the M8 but struggle with the one-screen workflow. I can only vouch for my personal opinion, which is that the added features work greatly to improve my own workflow with the wonderful Dirtywave M8. I wish you a good experience writing many cool new songs, regardless of whether you're using m8-array, m8c or the regular M8.

## What it does

- Shows the song as 8 aligned tracks, with a map of the whole song in the corner or, in full height, on the side. The tracks always keep their size: when the map or Corner view takes room, they scroll sideways and follow your cursor. **Hide FX** shows only notes, velocities and instruments, and remembers its own setting for the map and Corner view. **Ctrl + F** sets how many effects are left. With one or two, all tracks keep showing them, if the window is wide enough, and Right jumps to the next track after them. With three they stay hidden, and open only where your cursor is.

  ![Hiding the effects, then keeping the first one on all tracks](gifs/hide-effects.gif)

- The phrase you are editing is the M8's own screen, live, in its place in the grid. When you go to another screen on the M8, such as Song or Instrument, it opens large on top of the grid.

  ![Changing the panning of a whole phrase](gifs/selection.gif)

  ![The Instrument, Table and Mixer screens open on top of the grid](gifs/screens.gif)

  ![Going to another place in the song from the Song screen](gifs/song-screen.gif)

- Shows how many places in the song an edit changes, and can make a phrase unique with one key.

  ![A note shows up in three tracks. After J, only in one](gifs/unique.gif)

- Shows playheads for all tracks, can start from a point you set, and can give each note its own colour.

  ![Setting a start point and playing from it](gifs/markers.gif)

- Highlights every second row across all tracks, in a shade of your theme, so rhythms are easier to see. **Rows** sets it to another number, or off.

  ![Highlighting every 4th, 7th or 12th row, or none](gifs/rows.gif)

- Remembers what it has read from the M8 in small `.m8a` files, so a song is remembered between sessions.

The buttons at the top switch note colours, Corner view, Follow playback and the map.

![Note colours, Corner view, Follow playback and the map](gifs/buttons.gif)

There is no M8 audio in the app. To hear it through your PC, turn on **Listen to this device** for the M8 in the Windows sound settings.

## Before you start

**Back up your songs.** The app presses real buttons on your M8 to move around, and does what you tell it with the keys. It never saves on the M8 by itself, and never changes `.m8s` files on your computer.

You need:

- Windows 10 or 11, 64-bit
- The [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/), which most Windows PCs already have
- An M8 on USB. Only tested with a headless M8 (Teensy 4.1) on firmware 6.5.2

## Getting started

1. Download the zip from [Releases](https://github.com/vincentizee/m8-array/releases) and unpack it in a folder of your own, not in Program Files.
2. Close m8c or anything else that uses the M8. Only one program can hold it.
3. Start `m8-array.exe` and click **Connect M8**. The app looks up the name of the song, which takes less than a second.
4. If it has not seen the song before, you can choose **Read it**, or let it fill in while you edit. Reading it once is better: otherwise you will see `???` in places, and the app cannot tell everywhere an edit reaches. It takes about a minute for a large song, and Esc stops it.

Windows may warn about an unknown publisher, because the program is not signed.

Optionally, put copies of your `.m8s` files in the `Songs` folder. The app then recognizes a song by them and needs to read less.

## Keys

| Key | |
|---|---|
| Arrows | move |
| Tab / Shift + Tab | next / previous track, at the same step |
| Z / X | Option / Edit |
| Shift | Shift |
| Space | Start |
| Delete | Option + Edit |
| Ctrl + Space | play from the start point |
| Ctrl | hold it to see more of the map in the corner |
| Shift + wheel | scroll the tracks sideways, when they do not all fit |
| Ctrl + F | with the effects hidden: keep none, one or two on all tracks, or open all three at the cursor |
| Ctrl + arrows | move over the map. Let go of Ctrl to move the M8 there, or press Esc to stay |
| M | set or remove the start point |
| Q W E R T Y U I O P, 2 3 5 6 7 9 0 | notes, like the white and black keys of a piano |
| . and / | octave of the note keys down and up |
| K | step on or off |
| Alt + 0 to 9 | set the step, 0 for off |
| [ and ] | previous and next marker |
| J | make this phrase unique |
| G | read the selection again, or the chain at the cursor |
| A / S / 1 | mute / solo this track / clear all mutes and solos |
| F1 to F8 | mute track 1 to 8, with Shift solo |
| V / B / F / H / C | follow playback / map (corner, side or off) / effects / duplicates / note colours |
| Click, then Enter | mark a spot, then move the M8 there |
| F11 | full screen |

All of these can be changed under **Keys**, except F1 to F8, F11, Alt with a number and the M8's own buttons. Ctrl + F goes along with the key for the effects. For the note keys, **Set all note keys in a row** asks for one after the other. Keys go by their place on a US keyboard, so the notes lie the same on every layout. **Keys** shows what they are on yours.

Moving over the map with Ctrl and the arrows takes the M8 to another place in the song.

![Moving over the map with Ctrl and the arrows](gifs/map-travel.gif)

### Typing notes

- With the cursor in the note column, a note goes straight into the phrase, also while the M8 plays. In other columns you only hear it.
- Typing over a note keeps its velocity, instrument and effects. A new note gets the last velocity, and the M8 gives it the last instrument.
- The cursor stays where it is. **Step** makes it go down a number of rows after each note, for example 4 for quarter notes. Up and Down then move that many rows too, in every column.

  ![With step 2, moving and deleting every second row](gifs/step.gif)

### Macros

Longer button presses on one key, tried on firmware 6.5.2. They have no key until you choose one under **Keys**.

- **Copy the whole page** or **cut the whole page**, on the Phrase and Chain screens. To paste, press Shift + Edit at the top of a phrase or chain: the M8 pastes from the cursor down.
- **Clone the chain and its phrases**, on the Song screen.

## Good to know

- When you connect a song it knows, the app asks whether it is still as you left it. It is not if you edited it without the app, or if the M8 was turned off before you saved.
- **No, find the changes** reads the song rows and everything that is new. A change inside an older phrase only shows when you open that phrase or read it again.
- To read a part again, select it on the M8: chains on the Song screen or phrases on the Chain screen. Then press G or **Read selection**. The M8 copies the selection when that is done, as always.
- The other places in view with the phrase your cursor is on are marked, because an edit changes them all. **Duplicate tint** switches between a tint, a frame and off.
- When tracks have chains of different length, a shorter one goes round again on the M8. If such a track plays out of sight, an arrow in the gap shows where, for example `↑ 08.01`.
- `???` means that the app has not seen that phrase or chain yet. `---` is empty.
- A cloned chain is filled in right away. Its notes are certain, but the phrase numbers are worked out, so they carry a `?` until the M8 has shown the chain. Chains the app has never seen can make them different.
- *Clear unused phrases* on the M8 also merges duplicates, including a fresh clone that has not been changed yet. The app follows this behaviour.
- F1 to F8 go over MIDI and follow **CC MAP CHAN** in the MIDI settings of the song on the M8. Tried with ALL. If they do nothing, set it to that. While a solo is on, mutes wait, as on the M8.
- Do not close or disconnect while the M8 is asking *OK / CANCEL*. It can get stuck.
- When you save on the M8, the app remembers the song as it is at that moment. When you load that file again, its notes go back to that as well, without reading anything.
- If you load another version of the song, such as a backup with the same name, the app offers to check the song rows, and says why. That takes about 5 seconds, and nothing happens until you click **Check for changes**. The chains and phrases may be different too: **Read full song** brings everything up to date.
- If the M8 is back at your last save without a load, for example because it was turned off, the app offers to go back too when it can see it. Otherwise choose **No, find the changes**.
- The app recognizes a song by the name on the Project screen. Renaming it there keeps its notes: they are copied to a file with the new name.
- **Known limitation:** avoid a dash at the very end of a song name, such as `SONG-`. The M8 fills up short names with dashes, so if the cursor is on that last dash when the app connects, the app may take the song for `SONG`. Dashes elsewhere in the name and all other characters are fine.
- **Always use this for NAME** ties a file to the song on the M8. If there are other `.m8a` files for that song, or leftovers of songs without a name, the app offers to move them to the Recycle Bin. **Remove unused files** next to it does the same later.
- Before a clear, a full read or going back to the last save, the app keeps one spare copy of its notes, `Learned/NAME.m8a.old`. To go back, close the app, delete `NAME.m8a` and remove `.old` from the backup.

## When something looks odd

**Debug** opens a console under the grid. It shows what you press, what the M8 shows, and what the app does and why: when it reads, moves the M8, or works something out by itself. **Smaller** makes it one line high, so it can stay on while you work.

When something odd happens, write what you saw and what you expected, and press **Save log**. The log goes into the `Logs` folder, with everything from the last ten minutes or so, so the moment can be played back. It includes the notes of your song, so only share it with someone who may have those.

## Privacy and safety

The app runs a small server that only your own computer can reach, and refuses requests from other websites. It sends nothing to the internet. The WebView2 Runtime is Microsoft's and may contact Microsoft by itself. The program itself talks to the M8.

## From source

Nothing has to be installed: the compiler is a part of Windows. This makes `m8-array.exe`:

    powershell -ExecutionPolicy Bypass -File app\build.ps1

### What is where

| File | What it does |
| --- | --- |
| `public/index.html` | the page and its styles |
| `public/app.js` | the app itself: the grid, the map, the keys, and what it reads and remembers |
| `public/m8screen.js` | turns what the M8 sends into its picture and into text |
| `public/m8remote.js` | knows where the M8 is in the song, and moves it by pressing its buttons |
| `public/m8song.js` | reads `.m8s` files |
| `public/m8play.js` | the playheads |
| `public/m8log.js` | the debug console |
| `public/m8clear.js`, `public/m8clone.js` | what two functions of the M8 do to a song |
| `app/window.cs` | the window, and where it was last |
| `app/server.cs` | the small server the page talks to |
| `app/link.cs` | USB and MIDI: everything that is sent to the M8 |
| `app/library.cs` | the `.m8a` and `.m8s` files: everything about your songs that is saved or deleted. Logs are saved in `server.cs` |
| `app/json.cs` | reads and writes JSON |
| `app/webview2` | Microsoft's, not part of this project, see [THIRD-PARTY.md](THIRD-PARTY.md) |

After a change in `public`, restart the app. After a change in a `.cs` file, build it again. The JavaScript is laid out with [Prettier](https://prettier.io/), with the settings in `.prettierrc`.

## How it was made

The code was written by Claude, Anthropic's AI, under the direction of the author of this project, who also designed it and tested it on a real M8.

## Thanks

To [m8c](https://github.com/laamaa/m8c) for showing how to talk to the M8, and to [m8-file-parser](https://github.com/Twinside/m8-file-parser) for the song file format. See [THIRD-PARTY.md](THIRD-PARTY.md).
To [trash80](https://github.com/trash80) for creating the wonderful hardware.
The DirtyWave community for encouraging experimentation and being an all round awesome place.

## Licence

[MIT](LICENSE)
