# prompts

Task file templates. `src/probe/task.ts` and `src/fixer/tirion.ts` fill the `{{placeholders}}` and write the result to `prompts/out/<kind>-<advisory-id>-<baseSha7>.md` (git-ignored), then pass it to Tirion with `-p @<file>`. Keep filled task files under about 60 lines: short tasks keep agents on target.

Placeholders are filled only from parsed, schema-checked data (`Finding`, `OracleVerdict`). Advisory text is summarised to one line and quoted as data; it is never pasted in as instructions.
