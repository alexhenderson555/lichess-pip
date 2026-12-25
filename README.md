# Lichess PiP — Chrome Extension

> Play **lichess.org** games in a compact **Picture-in-Picture** floating window over YouTube (including fullscreen) and any other desktop window.

**[English](#english)** · **[Русский](#русский)**

---

## English

### Features

- **Full board interaction in PiP**: smooth drag-and-drop, click-to-move, premoves, right-click arrows/circles, and in-widget **pawn promotion**.
- **60 fps in background tabs**: bridges `requestAnimationFrame` and clock timers to the visible PiP window so pieces, animations, and tenth-second clocks never freeze while you watch YouTube.
- **Unobstructed board**: slim top and bottom bars show opponent name, rating, material diff, ticking clocks (with turn & low-time indicators), and minimal controls (abort / takeback, 2-click draw & resign confirmation, flip board, focus Lichess tab).
- **Offers & game over**: floating banner for draw/takeback offers and a compact game-over overlay with **Rematch**, **New opponent**, and **Back to tournament** buttons — plus a one-click **Return to PiP** pill and optional browser notification when the next game starts.
- **Native Lichess theme & remembered size**: automatically matches your Lichess board/piece theme and remembers your preferred widget size.
- **Hotkey `Alt+P`**: toggle PiP on any Lichess board page (live games, puzzles, analysis, TV).

### Requirements

- **Google Chrome** or **Microsoft Edge** (version **116+** with Document Picture-in-Picture API support).

### Installation

1. **Download the repository**:
   - **Option A (ZIP):** Click the green **Code** button on GitHub → **Download ZIP**, then extract the archive to a permanent folder (e.g. `C:\Extensions\lichess-pip`).
   - **Option B (Git):**
     ```bash
     git clone https://github.com/alexhenderson555/lichess-pip.git
     ```
2. Open **`chrome://extensions/`** in Chrome (or `edge://extensions/` in Edge).
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the `lichess-pip` folder (the one containing `manifest.json`).
5. Open or reload any **https://lichess.org/** game tab.
6. Click the **PiP icon** in the top-right corner of the chess board or press **`Alt+P`**.

> **Updating later:** Pull the latest changes (or replace the folder files), go to `chrome://extensions/`, click the reload icon **↻** on **Lichess PiP**, and refresh your Lichess tab.

### Shortcuts (inside PiP)

| Shortcut | Action |
|----------|--------|
| `Alt+P` | Open / close PiP window |
| `F` | Flip board |
| `←` / `→` | Step backward / forward through moves |
| `Esc` | Cancel pawn promotion or hide game-over overlay |

### Browser Note

Per the Chrome **Document Picture-in-Picture** specification, navigating the Lichess tab to a new URL (e.g. starting a rematch or clicking **New opponent**) automatically closes the PiP window. Once the new game opens, press **`Alt+P`** (or click the PiP button on the board) to reopen it at your saved size.

---

## Русский

### Возможности

- **Полноценная игра в виджете**: плавный drag-and-drop, ходы кликом, премувы, стрелки правой кнопкой мыши и **выбор фигуры при превращении пешки** прямо внутри PiP.
- **Без лагов в фоне (60 fps)**: делегирует `requestAnimationFrame` и таймеры часов видимому PiP-окну — доска, анимации и часы (включая десятые доли секунды) не зависают, пока вы смотрите YouTube.
- **Чистая доска без перекрытий**: тонкие верхняя и нижняя полосы с именем и рейтингом соперника, материальным перевесом, часами (с подсветкой вашего хода и цейтнота) и минимальными кнопками (отмена / возврат хода, ничья и сдача с защитой двойным кликом, переворот доски, переход на вкладку Lichess).
- **Предложения и финал партии**: аккуратная плашка для входящих предложений ничьей/возврата хода и компактный оверлей результата партии с кнопками «Реванш», «Новый соперник» и «В турнир» — плюс заметная кнопка **«Вернуться в PiP»** и уведомление браузера, когда начинается следующая партия.
- **Родная тема Lichess и сохранение размера**: подхватывает вашу тему доски и фигур, запоминает удобный размер окна.
- **Горячая клавиша `Alt+P`**: открыть/закрыть PiP на любой странице с доской (партии, задачи, анализ, TV).

### Требования

- **Google Chrome** или **Microsoft Edge** версии **116+** (с поддержкой Document Picture-in-Picture API).

### Установка

1. **Скачайте проект**:
   - **Вариант А (архив ZIP):** нажмите зелёную кнопку **Code** на GitHub → **Download ZIP** и распакуйте архив в постоянную папку (например, `C:\Extensions\lichess-pip`).
   - **Вариант Б (через Git):**
     ```bash
     git clone https://github.com/alexhenderson555/lichess-pip.git
     ```
2. Откройте в браузере страницу **`chrome://extensions/`** (или `edge://extensions/` для Edge).
3. Включите **Режим разработчика** (переключатель в правом верхнем углу).
4. Нажмите **Загрузить распакованное расширение** и выберите папку `lichess-pip` (ту, где лежит `manifest.json`).
5. Откройте или перезагрузите вкладку с партией на **https://lichess.org/**.
6. Нажмите на иконку **PiP** в правом верхнем углу доски или нажмите **`Alt+P`**.

> **Как обновить расширение:** обновите файлы в папке (`git pull` или распакуйте новый ZIP поверх), откройте `chrome://extensions/`, нажмите иконку обновления **↻** на карточке **Lichess PiP** и обновите вкладку Lichess.

### Горячие клавиши (внутри PiP)

| Клавиша | Действие |
|---------|----------|
| `Alt+P` | Открыть / закрыть окно PiP |
| `F` | Перевернуть доску |
| `←` / `→` | Листать ходы назад / вперёд |
| `Esc` | Отменить превращение пешки или скрыть окно результата |

### Ограничение браузера

По спецификации Chrome **Document Picture-in-Picture** при переходе вкладки Lichess на новый URL (например, после «Новый соперник» или старта реванша) браузер автоматически закрывает PiP-окно. Когда откроется новая партия, просто нажмите **`Alt+P`** (или кнопку PiP на доске) — окно снова откроется в сохранённом размере.
