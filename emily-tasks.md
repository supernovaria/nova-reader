# Emily's tasks

## Open

- [ ] **Test text-to-speech (TTS) in the installed extension** (v2.2.0+)

  Reload Nova Reader in `chrome://extensions`, open a long article or an arXiv paper, then:

  - [ ] Toggle read-aloud with `v` or the speaker button in the bottom bar; playback starts speaking
        from the current word.
  - [ ] Words stay in sync: the red word pill (Guided) / RSVP word follows the voice.
  - [ ] Pause / resume (Space or `.`) stops and resumes speech at the same spot.
  - [ ] Speed: `,` / `/` (or `s` / `d`) and the TTS rate setting change the speaking rate.
  - [ ] Voice choice in settings is used (and survives a reload).
  - [ ] Hidden citations (`c` / `[1]` on) are skipped in speech, not read out.
  - [ ] Figures / tables / code pause or are skipped per the media policy instead of being read.
  - [ ] Seeking (click a word, ↑/↓, progress bar, outline) restarts speech at the new spot.
  - [ ] Switching mode or closing the reader stops speech (no voice left talking).
  - [ ] Try it in the in-page overlay and in the reader tab.

  Note anything odd (lag, skipped sentences, wrong voice) here with the page URL.
