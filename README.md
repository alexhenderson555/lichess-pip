# Lichess PiP (Chrome extension)

Runs Lichess games in a **Picture-in-Picture** floating window (board and clocks). Content script runs on `https://lichess.org/*`.

## Load unpacked

1. Open `chrome://extensions/`.
2. Enable **Developer mode**.
3. **Load unpacked** → select this folder (`lichess-pip`).

## Notes

- PiP support depends on Chrome and the page; if something breaks after a Lichess update, check `content.js` selectors.
