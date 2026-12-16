---
name: lecture
description: Turn researched findings into a podcast-style audio lecture that teaches them, voiced locally with Kokoro.
disable-model-invocation: true
---

# Lecture

Teach the user what was researched, as audio they can listen to away from the screen. The output is a **lesson**, not a reading of the notes: it builds the background the findings assume, explains the core idea, walks through the tensions, and ends on what to take away.

The voice is Kokoro, a neural TTS model that runs on this Mac, so internal material in the lecture stays on the machine.

## Steps

1. **Gather the source.** The argument names it: a notebook note or topic, a ticket, or nothing, which means the findings already in this conversation. Resolve it through the notebook skill and read down the ladder: the topic page, then the notes it cites. When nothing has been researched yet, run the `research` skill first and lecture from its note. Done when every claim you mean to teach traces to a note or source you have read.

2. **Plan the lesson.** Name the one idea the listener must leave with. List the building blocks the findings take for granted, since a listener can't scroll back to look them up. Then outline the arc:
   1. the problem and why it exists;
   2. the building blocks;
   3. the thing itself;
   4. the tensions, open questions or debate;
   5. the narrator's take, labelled as opinion;
   6. a recap.

   Each section of the arc is a **chapter**: a podcast app lists it and lets the listener jump to it. Budget about 150 spoken words a minute. Aim for 12 to 15 minutes unless the user asks otherwise. Done when every chapter has a title of a few words and a word budget.

3. **Write for the ear.** Follow the rules under Script below. Done when:
   - every section has prose;
   - the total is within budget;
   - a read-aloud pass finds no symbol, path, bullet or table left.

4. **File the script** through the notebook skill: as `script.md` in an artifacts folder `<stamp>-lecture/` of the topic, or of `inbox/` when there is no topic. The audio is binary, so it goes in the matching `_bulk/<slug>/<stamp>-lecture/` folder. Name the audio `YYYY-MM-DD-<lecture-slug>.m4a`, with the date taken from `date +%F`, so episodes sort by date in a podcast app.

5. **Render**, from this skill's base directory:

   ```sh
   scripts/render-lecture SCRIPT.md OUT.m4a --paragraphs 2   # a sample: proves setup and voice in seconds
   scripts/render-lecture SCRIPT.md OUT.m4a                  # the full lecture; run it in the background
   ```

   The script is a `uv` script with its dependencies inline. The first run downloads the model, about 350 MB, into `~/.cache/kokoro-onnx`. On Apple Silicon a 13-minute lecture renders in about 2 minutes. `--voice` and `--speed` change the delivery (see Voices). Done when:
   - it prints the output path, the duration and the chapter count;
   - `ffprobe -v error -show_chapters OUT.m4a` lists one chapter per planned chapter, in order.

6. **Report**:
   - the audio's full path and its duration;
   - a play line: `! open "<path>"`;
   - the script's path.

   You haven't heard the audio, so say that names and jargon may be mispronounced, and offer a re-render with another voice or speed, or with a word respelled. Add a Sources line for the lecture to the topic page.

## Script

The renderer speaks one paragraph at a time and pauses between paragraphs.

- **Headings.**
  - The first line is `# <Title>`. It becomes the episode title in the file's metadata.
  - Each chapter opens with `## <Chapter title>`, such as `## The building blocks`. That paragraph is the chapter marker's title.
  - Both are spoken aloud, with longer pauses around them. Anything before the first `##` becomes an "Introduction" chapter.
- **Structure.**
  - Open cold, the way a podcast does: a scene, a question or the stakes, then at most one sentence on where the lesson is headed. The podcast app already lists the chapters, so each chapter introduces itself when it arrives, and the one idea lands in the recap.
  - Close with a recap chapter that restates the one idea.
- **Paragraphs.** One idea per paragraph, about 120 words at most. Short sentences. Signpost the turns: "here's the subtle part", "hold on to that, it matters later".
- **Speech, not text.** Describe code instead of reading it out:
  - Write "the single-preview endpoint", not its route.
  - Spell ids and symbols as words: "draft, colon, then a UUID".
  - Leave out file paths and line numbers.
  - Write numbers and dates as they are said: "January fourth".
  - Respell any name the voice is likely to trip on.
  - Write plain prose. Markdown lists, tables and parentheses read flat or get spoken literally.
- **Teaching.**
  - Use a concrete scenario before the abstraction.
  - Plant a callback early and pay it off later.
  - Say why each building block matters before using it.
  - Keep what the sources say apart from the narrator's take, and say which is which.

## Voices

| Voice | Sound |
|---|---|
| `af_heart` | US female, warm; the default |
| `af_bella` | US female, brighter |
| `am_michael` | US male |
| `am_fenrir` | US male, deeper |
| `bf_emma` | British female |
| `bm_george` | British male |

`--speed 1.1` tightens a long lecture without losing clarity.
