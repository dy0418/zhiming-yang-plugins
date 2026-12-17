# ootd-studio

OOTD photo studio for WeChat official accounts: picks the topic, generates the pictures, runs every picture and every line of copy through compliance gates, scores the pictures for eye appeal, and assembles the issue. It stops short of publishing on purpose.

Since 0.2.0 there are two profiles. The default **street** profile shoots in the poses and styling of mainstream street photography (high waistlines, fitted knits, short skirts with tights and boots, hands in pockets, looking back, leaning on a wall, waist-height camera, night streets). What the written rules actually forbid (cleavage, hip-length hems, close-ups of chest or hips, suggestive poses, swimwear, lingerie, see-through fabric, private rooms, minors) is refused in both profiles. The old high necklines, knee-length hems, standing poses and eye-level camera remain as the **modest** profile for an account that has been throttled.

## What it does

One skill, `ootd-studio`, backed by zero-dependency Node scripts:

| Step | Command | Output |
|---|---|---|
| Topic | `ootd.mjs pick` | Scores every candidate by season, weekday, festivals and what the account used recently; writes a brief and a shortlist. `--profile street\|modest` picks the profile |
| Persona | `ootd.mjs persona init / set-reference` | A fictional adult model and the prompt for its reference portrait, so every picture shows the same face |
| Shot plan | `ootd.mjs shots` | Prompts for eight shot kinds (six in the modest profile), three poses per kind rotated by issue, each checked by the prompt guard first |
| Image check | `ootd.mjs check` | Format, aspect ratio, resolution, decoding, exposure, and whether both AI labels are intact |
| Visual review and appeal | `ootd.mjs review` | Records the ten-point review and a 1–5 eye-appeal score; on failure returns a reinforced prompt, on a weak score `--vary` moves to the next pose |
| Copy guard | `ootd.mjs guard` | Titles, summaries, body text and hand-edited prompts; reminds about long or vague titles |
| Assembly | `ootd.mjs finish` | Byte-for-byte copies of the approved pictures, two cover previews, the article, a compliance report and a publish checklist |

Pictures are drawn by the `generate_image` tool of the image-generation plugin and reviewed one by one by the reading agent. Each picture costs one generation; a shot is generated at most three times.

## Layout

```text
.cursor-plugin/plugin.json
skills/ootd-studio/
  SKILL.md                 workflow
  references/              compliance sources, appeal within the rules, shots and prompts, review checklist and appeal score, topics, copy, publishing, persona, CLI manual, verification record
  assets/                  calendar.json (solar terms and lunar months 2026-2028), library.json (71 looks, 33 scenes, 24 angles), lexicon.json (blocked and cautioned terms of both profiles with their rule), label-mask.json (glyph of the AI label)
  scripts/ootd.mjs         CLI entry
  scripts/lib/             jpeg, image, guard, shots, topics, calendar, check, issue, cli, store, assets
test/                      unit, end-to-end and documentation-command tests, fixtures, mutation check
```

## Requirements

- Node.js 18 or later.
- The image-generation plugin, so that `generate_image` is available.
- The generator is expected to put a visible label in the bottom-right corner and a metadata label in the file; the image check is built around that.

## Tests

```shell
node test/summary.mjs            # the whole suite, failures only
node test/mutate.mjs --check     # mutation check: break each script in turn and confirm a test notices
node test/release-check.mjs      # manifest and marketplace entry agree
```

## Notes

- **Network**: the scripts never go online. Pictures come from the image-generation plugin. The calendar and the rule texts were read when the library was built; sources and dates are in `references/verification.md`.
- **Dependencies**: none. No npm package is installed or bundled.
- **Files written**: `<workspace>/ootd-studio/` (persona card, history, one directory per issue).
- **Commands run**: `node scripts/ootd.mjs <command>`.
- **Hooks and MCP**: none.
- **Side effects**: files under `ootd-studio/` only. It never publishes, uploads, crops or re-encodes a generated picture.
- **Data sources**: solar terms and lunar months from the Hong Kong Observatory conversion tables; rule texts from the CAC website and the WeChat platform operating rules. Topic weights and the appeal ratings of looks are editorial judgement, not statistics.

## What it deliberately does not do

- It does not publish, and it does not batch or schedule unattended publishing. Rule 3.27 of the WeChat platform operating rules forbids replacing the human creator with AI or scripts, so a person reviews the pictures and edits the copy for every issue.
- It does not crop, re-encode or remove AI labels. Published pictures are byte-for-byte copies.
- No swimwear, underwear or school-uniform looks, and no real public figure's face. The street profile stops hems at mid-thigh and refuses cleavage: the nearest line to borderline content that is still inside the written rules. Nothing shorter, lower or more revealing.
