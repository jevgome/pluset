# Pluset

A browser extension that collects each class's material (zyBooks sections, slides, notes)
and turns it into practice problems, study notes, cheat sheets and answers to your questions,
using only that material.

Collected content stays on your computer (extension storage). Nothing is sent anywhere
except to the sites it collects from and to the AI provider you choose.

## Status

- [x] Milestone 1: capture sections from zyBooks and view what was captured
- [x] Milestone 2: new versions of challenge activities from the book's generator code
- [x] Milestone 3: practice sessions across sections, with progress tracking
- [x] Milestone 4: AI-generated problems (Claude), with a book-only grounding check
- [x] Milestone 5: classes with pluggable sources (zyBooks, file upload, custom)
- [x] Milestone 6: markdown folder source (Obsidian vaults too), synced automatically
- [x] Milestone 7: HuskyCT (Blackboard) course files, synced automatically
- [x] Milestone 8: OneNote sections (handwriting included), synced from the OneNote app on Windows

## Build

Requires Node 22 (`nvm use`).

```sh
npm install
npm run build      # outputs dist/
npm test
```

## Install in Chrome / Edge

1. Go to `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
2. Click **Load unpacked** and select the `dist/` folder.
3. Click the Pluset icon in the toolbar to open the app.

After rebuilding, click the reload icon on the extension card.

While working on Pluset, `node scripts/dev-deploy.mjs` rebuilds only if the code changed, installs
the Obsidian plugin, and marks the build so the extension and the plugin reload themselves (a
Claude Code hook in `.claude/settings.local.json` runs it at the end of each turn). A plain
`npm run build` never reloads itself.

## Use

Everything is organized by **class**. Each class has its own sources, library, generated
problems, summaries, cheat sheets and practice history.

1. Click **New class**, name it, and choose **how its notes are stored**. Pick every place it
   uses:
   - **zyBooks**: enter the book code (or fill it in from your open zyBooks tab). **Sync**
     captures the whole book, from its table of contents, with your zyBooks login: in Chrome, an
     open zyBooks tab's. In Obsidian on a computer, click **Sign in to zyBooks** once: a zyBooks
     window opens; sign in and open your book there (its code fills in), and Pluset keeps that
     login for later syncs.
   - **Folder of markdown files**: **Choose folder** and pick the folder with your `.md` notes
     (your whole Obsidian vault is fine; Pluset only reads it). Then type the class's **index
     note**: the note that links to all of this class's notes. Only the notes it links to come
     in, in the order they're linked. PDFs, PowerPoints and Word files it links to (`[[Lecture
     4.pdf]]`, `![[Week 5.pptx]]`) come in too, the same way **Add files** imports them, and so
     do the ones embedded in the class's notes (each right after the note that embeds it). If the index has headings (e.g. "Exam 1", "Exam 2"), untick
     the ones that aren't part of the class, and a link to a heading (`[[Pumps#Pump curves]]`)
     brings in just that part of the note. (Or choose **Every note in the folder** for a folder
     that holds only this class.) Each note becomes an item, with the pictures it uses as figures; Obsidian `![[embeds]]`, `[[links]]` and
     `%%comments%%` are understood, and hidden folders such as `.obsidian` are skipped. **Sync**
     brings in new and edited notes and drops ones that are deleted or no longer linked. If Chrome is allowed to keep access
     ("Allow on every visit"), this also happens on its own when you open the class or come back
     to the tab.
   - **HuskyCT**: in Chrome, log into HuskyCT in a tab, open the course, and click **Fill in
     from my open HuskyCT tab** (or paste the course's link, or **Choose from my courses**). In
     Obsidian on a computer, click **Sign in to HuskyCT** once: a HuskyCT window opens, and it
     closes by itself once you're signed in. Pluset keeps that login in Obsidian (a week at a
     time, signing in again without asking when the university still remembers you), then
     **Choose from my courses**. **Load course contents** lists the course's
     folders; untick the ones that aren't lecture material (assignments, exams). **Sync**
     downloads the PDF, PowerPoint (.pptx) and Word (.docx) files in the ticked folders with your
     HuskyCT login (also the ones inside .zip files: each becomes its own item, and a zip is
     downloaded again only when the instructor changes it), re-imports files the instructor changed and drops ones they removed. Other
     files (old .ppt, videos) are listed as skipped. Pluset only reads from HuskyCT. It also checks
     on its own when you open the class (at most every 30 minutes), and about every hour (see
     below).
   - **OneNote**: syncs on your Windows computer, from the OneNote desktop app (the one in
     Microsoft 365, or OneNote 2016) with the class's notebook open in it: in Obsidian there, or
     in Chrome through the Pluset helper (it reaches the OneNote app from WSL too; Obsidian on a
     Mac or a phone shows what was synced). Settings list
     the open notebooks; tick the sections with the class's notes. **Sync** has OneNote export
     each page as a PDF, so handwriting and drawings come in exactly as OneNote shows them (each
     page becomes one item: a picture of every printed page plus its typed text). Later syncs
     redo only the pages you changed and drop the ones you deleted; Pluset also checks on its
     own when you open the class (at most every 10 minutes), and about every hour. Pluset never changes your notebooks.
     Handwriting isn't turned into text: the AI reads it from the page pictures.

   **Either app, one place.** HuskyCT and OneNote can be set up and synced from Chrome or from
   Obsidian. Both check them about every hour (Chrome while it's open, Obsidian on a computer),
   and each leaves alone a source the other synced in the last 50 minutes: the sync time is kept
   with the class in the vault. When HuskyCT's login runs out, Chrome shows a **!** on Pluset's
   icon and Obsidian a notice; sign in again in the source's settings.
   - **Something else**: describe where the notes live (saved with the class, so automatic
     collection can be added for it later) and add them with **Add files**.
2. **Add files** takes PDF, PowerPoint (.pptx), Word (.docx), markdown, text and image files,
   or pasted notes. Each file becomes one item: PDFs keep each page's text plus an image of the
   page, and PowerPoints keep each slide's text, pictures and speaker notes. Adding a file with
   the same name again replaces it.

   To see PowerPoint slides as they look in PowerPoint, set up the helper (below) and install
   LibreOffice where it runs: `sudo apt install libreoffice-impress fonts-crosextra-carlito
   fonts-crosextra-caladea` on Ubuntu/WSL, or the installer from libreoffice.org on Windows and
   macOS. The helper turns each deck into images of its
   slides, with the slide text tucked under each one. Synced slides already imported as text are
   redrawn on the next sync.
3. Pick an item in the library to view it. The library is a tree: each source, then its
   folders (HuskyCT's folders, the vault's folders or the index note's headings, OneNote's
   sections with subpages nested, zyBooks chapters), in the source's own order. Click a source
   or folder's name or arrow to fold it. Its checkbox ticks everything in it; press an item's
   checkbox and drag up or down to tick (or untick) a run of items. Point at an item, folder or source and
   click its eye button to hide it from the library; the eye button at the top of the library
   lists what's hidden and shows it again. Switch classes with the
   selector at the top; the **Sources** panel syncs, edits or removes a class's sources.

Data saved before classes existed is moved into one class per zyBooks book automatically.

The library viewer doesn't show answers to the book's own activities; for those, use
the Show answer buttons on the zyBooks page (below) when you want them.

Each challenge activity has a **Practice a new version** button. It runs the book's own
generator code (in Python, inside the browser via Pyodide) with fresh random values, checks
your answers using the book's tolerances, and shows the worked solution once you've tried.
The first problem takes a few seconds while Python loads.

To practice several items at once, tick them in the library, choose an order
(weakest first, shuffled, or book order) and click **Practice**. A session deals one new
version of every challenge level in those sections and ends with a summary. Results are
saved locally per book, and "weakest first" uses them to bring back what you missed.

## AI-generated problems

Open **AI settings** at the bottom of the sidebar and choose a provider:

- **Claude Code (your Claude plan)** — no API key. Uses your Claude subscription through
  Claude Code on this computer:
  1. Load Pluset at `chrome://extensions` (above), then in the project folder run
     `npm run helper:install` once. It registers the helper with Chrome (and Edge, Brave or
     Chromium, wherever Pluset is loaded).
  2. Reload Pluset at `chrome://extensions` and click **Test connection**.

  From then on the browser starts the helper whenever Pluset needs it and stops it when it
  closes: nothing to start, no token to paste. This works on Windows, Windows with WSL (Chrome on
  Windows, the project in WSL), macOS and Linux. Run `npm run helper:install` again only if you
  move the project folder or load Pluset from somewhere else (with a new ID it can't find,
  `npm run helper:install -- --id <id from chrome://extensions>`). `npm run helper:status` shows
  what's registered and the end of the helper's log (`~/.cache/pluset/helper.log`);
  `npm run helper:uninstall` removes it.

  You can also run the helper in a terminal instead (`npm run helper`) and paste the token it
  prints into **Helper token**.

  The helper listens only on this computer, accepts only requests with the token, refuses
  requests from web pages, and runs Claude Code with no tools (it can only return text).
  Usage counts toward your plan's limits. Figure images, PDFs and screenshots are passed to Claude
  Code too. After updating Pluset, reload it at `chrome://extensions` so the helper restarts with
  the new code.
- **Claude API (API key)** — pay-as-you-go API access, billed separately from subscriptions.
  The key is stored only in this browser and sent only to Anthropic.
- **None** — no AI. Generated problems, summaries, cheat sheets and Ask are hidden (on zyBooks
  and HuskyCT pages too); everything else works as usual. The helper is still worth setting up
  for PowerPoint slides, which only need LibreOffice.

**Test connection** also says if the helper can't find Claude Code on this computer. Install it
from claude.com/claude-code (it needs a Claude Pro or Max plan) and sign in by running `claude`
once, or use an API key or None instead.

Two more settings trade thoroughness and speed:

- **Effort**: how long the model thinks before answering. *Default* keeps each task's own level
  (high for writing, medium for reviewing); *Medium* or *Low* is faster and uses less of your plan
  or budget, but may miss details.
- **Sections at once**: how many section summaries are written at the same time (1 to 3). Total
  usage is the same; the batch just finishes sooner, with a higher chance of hitting a rate limit.
  With Claude Code, the helper needs to be from the same update (reload Pluset to restart it).

Then either open a section and use **Generate with AI** at the end of it, or tick several
sections in the library and click **Generate AI problems**. Each run:

1. Sends the captured sections (text, tables, figure descriptions and images, the book's
   activities and one worked instance of each challenge level) as the only allowed source.
2. Asks the generator model for multiple-choice, short-answer and numeric problems in the
   book's style. Numeric problems come with Python that randomizes values and computes the
   answers, so the answer key is computed, not guessed, and every practice gets new numbers.
3. Checks each problem locally: structure, its code runs and produces numbers for every
   answer, and its quoted supporting passage really appears in the book.
4. Asks the reviewer model to reject anything that uses outside knowledge, has a wrong
   answer, or is unclear. Only problems that pass are saved.

Saved problems appear under each section and in practice sessions. The result panel shows
what was rejected and why, plus token usage and an estimated cost.

## Section summaries

Tick items in the library and click **Summarize N items**. The model chosen in AI settings
rewrites each section as study notes: shorter and easier to read, but complete. Every definition,
every equation with its symbols, units, assumptions, conditions and special cases, every Note box,
and the details that sharpen a concept (exceptions, common mistakes, insights from the activities'
explanations) are kept. The book's own figures are shown where they help, above all graphs, charts and
diagrams, each with a note on what to notice; animations are described in words, and tables of values
are reproduced. Each section is one request, run in book order, and
saved, so opening the same sections again is instant; **Regenerate** redoes one section (or all).
**Download PDF** (print dialog) and **Download HTML** save the notes as one document.

The **Detail** slider picks how thorough the notes are, from *Essentials* (the main concepts and
equations with the assumptions that decide when they apply; each section reads in under 5
minutes) through *Brief*, *Standard* and *Detailed* to *Complete* (everything above). Each level is
saved separately, so switching back to one you already made is instant; moving the slider never
starts generating by itself, it offers a **Summarize N sections** button for the ones not made
yet. Each section shows its estimated reading time.

With "Send figure images and PDFs" on in AI settings, the model sees the figure images when
choosing and explaining them (with either provider).
Downloads embed the images, so the files work offline. Summaries made before figures were added
show figures as text only until you regenerate them.

## Cheat sheets

Click **Make a cheat sheet** in the sidebar. Choose your study guide (PDF, Word .docx, text,
Markdown/LaTeX, or an image) and/or tick sections in the library, optionally say what to cover
("Exam 2 topics only"), and click **Make cheat sheet**. The model chosen in AI settings writes a
sheet that is mostly equations, each with the assumptions and conditions for using it and its
special-case forms, plus the key definitions and concepts. It uses only your study guide and the
ticked sections. The study guide sets the main topics (for a practice exam: every equation its
problems need), and the sections supply the book's equations and conditions, plus other important
ones when there's room. **Instructions** takes anything else you want, and wins over these defaults. When the model reads images (and **Send figure images and PDFs** is on in AI
settings), it also gets the sections' pictures: figures, slides and pages of notes, so equations
written by hand in OneNote or on scanned pages make it onto the sheet. Pages with the least text
(handwriting, scans, diagrams) go first, up to 60 pictures per sheet.

The sheet is laid out on at most two pages (choose 1 to 6 under **Max pages**; Letter or A4, 3 to 5
columns) at the largest font that fits, never below 6 pt. Long equations wrap instead of shrinking.
If it still doesn't fit, the extra pages are marked and left out of downloads, unless you tick
**Include pages past the limit**; hover over any item and click × to remove
it, and the rest re-flows. **Download PDF** opens the print dialog (choose "Save as PDF");
**Download HTML** saves a self-contained file that works offline. Sheets are saved locally and
can be reopened from **Saved cheat sheets**.

To change a sheet, open **Ask for a change** above it and say what you want ("add the energy
equation with head loss", "cover everything in this practice exam"). The model revises the sheet
from what it was made from (its sections, and its study guide, which is kept with the sheet), plus
any items you tick in the library or files you add. The revision is saved as a new sheet, so the
one before stays.

The model reads PDF and image study guides directly (with either provider), so scanned pages work
too. Turn off "Send figure images and PDFs" in AI settings to send only the file's text.

## Grade target

For a class with a HuskyCT source, the target button next to the class's name opens **Grade
target**: what you need on an exam for the grade you want.

1. **Find and read the syllabus** looks for the syllabus in the course on HuskyCT (or reads a file
   you pick) and has the model chosen in AI settings pull out the grading breakdown: each part's
   weight, extra credit, dropped scores and the letter scale. Check it: every part, weight and
   cutoff can be edited, and parts can be added (with AI off, enter the breakdown yourself). With
   no letter scale in the syllabus, the standard one (A ≥ 93, A- ≥ 90, B+ ≥ 87…) is assumed.
2. Your scores are read from your HuskyCT gradebook each time it opens (nothing is sent anywhere
   else). Each item is placed in a part of the grade; work the syllabus lists that HuskyCT doesn't
   have yet (often the final) shows as an upcoming item.
3. Pick the **exam** and the **grade wanted** (a letter, or a percentage). For other work without a
   score, choose **Assume 100%**, **Assume a score**, or **Not done yet**: then the answer is the
   average you need on it and the exam together.

Within a part, scores are combined by points unless you choose **Each equal**. Extra credit is
added on top: your share of its points times its weight (e.g. full quiz marks with "3 extra
credits" add 3 percentage points). The breakdown and your choices are saved in the class's
`grades.json`.

## Ask about a selection

On zyBooks pages, HuskyCT pages and in the Pluset app (sections, summaries, cheat sheets, practice
problems and their solutions), click the **Ask** button in the bottom-right corner, or press
**Alt+Shift+Q**. Then either drag a box around anything you have a question about, or just start
typing to ask about the whole page, or press Enter to have the whole page explained right away. A
small window opens: finish your question and press Enter (Enter with no question asks for an
explanation of what you selected). The
answer comes from the model chosen in AI settings, and you can keep asking follow-ups. Drag the
window by its title bar (it opens where you last left it, on every site); the select icon in it
starts a new selection.

On any other website, press **Alt+Shift+Q** (there's no button there). It works the same way,
with the page's text and a screenshot, but doesn't look for attached files. Pages no extension can
touch (`chrome://` pages, the Chrome Web Store, PDFs open in Chrome's viewer) don't get it.

What the AI gets: the text and formulas inside your box (read from the page, so formulas arrive as
their LaTeX), the text around it for context, and, when you start with **Alt+Shift+Q**, a screenshot
of the box. For the whole page, it gets all of the page's text, a screenshot of what's on screen,
and the text of the files attached to or linked from the page (on HuskyCT: the item's attachments
and the PDF, PowerPoint and Word files it links to, up to 8, downloaded with your HuskyCT login).

The switch under the question box turns all of that off and sends only the screenshot (of your box,
or of the screen for the whole page). Pluset remembers where you left it. Without a screenshot (the
on-page button) it stays on, since the text is all there is to send.

Chrome only lets extensions screenshot a tab after their own shortcut or toolbar action, so the
on-page button sends text only. To change the shortcut, go to `chrome://extensions/shortcuts`. (It
used to be Alt+Shift+A, which Chrome keeps for itself, so it never worked.)

## Assistant

In the Pluset app, click the round chat button at the bottom right of the reading pane and tell
Pluset what you want, in your own words: "what do I need on the final for a B?", "open 8.4 and 8.5
side by side", "play the second animation in 3.2", "make a 1-page cheat sheet of chapters 4–6",
"which lecture covers Bernoulli?", "make 5 practice problems from what I have ticked". It looks
things up (lists and searches the class's items, reads up to 6 at a time, checks your HuskyCT
grades) and works the screen for you (switches class, opens items or shows them next to each other,
ticks items, plays animations, opens the grade calculator, reads or opens your saved cheat sheets
("what's on my exam 2 sheet about pumps?", "show my last cheat sheet"), starts a new cheat sheet, summaries,
generated problems or practice). It shows each thing it does as it goes, and answers with math and
figures like Ask. The Stop button cancels it, and New chat starts over.

It uses **Model for the assistant (chat)** in AI settings (Sonnet by default: quick enough to steer
the screen; pick Opus for harder questions). Each step is one request to the model: a question that
needs no tools takes one step, and one that searches, reads and then acts usually takes two or
three. With Claude Code, each step starts its own `claude -p`, which adds a few seconds per step.
The chat lasts until you close Pluset. Earlier turns are sent as their answers and a list of what was
done, not everything that was read.

## Show answer buttons on zyBooks pages

On any section page at learn.zybooks.com, each question of a participation activity gets
its own **Show answer** button (definition-matching activities get one for the whole
activity). Clicking it reveals the book's answer and explanation for just that question.
The section is captured into your library first if it isn't there yet.

Challenge activities are randomized per student, so their **Show answer** button works
differently: it reads the numbers your page shows, reruns the book's own generator code
(Python, in the extension) with random choices steered until it produces exactly the
problem on your page, and then shows that version's answers and the book's worked
solution. It also lists the values it read ("Your values: x = 4, y = 1") so you can check
them, and warns when the page doesn't pin your version down or only a close match was
found. Click it again after moving to another level or starting a new attempt. The first
time loads Python, which takes a few seconds.

Nothing is typed into or submitted on the page. After reloading the extension, reload the
zyBooks tab so the buttons reconnect.

## Tests with real data

Saved zyBooks responses (`5.json`, `activity_data.json`, `participation_data.json`, or
files in `samples/`) are picked up by the tests when present. They are gitignored:
the content is copyrighted, so don't commit it.
