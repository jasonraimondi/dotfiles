# Agents run commands unattended and write bash idioms: a confirmation prompt
# hangs them, a refused overwrite leaves them reading a stale file, and an
# unmatched glob like `grep --include=*.ts` aborts the whole command. An
# `echo ====` separator expands as a lookup of command `===` and aborts the line.
# An alias breaks the definition of a function with its name, and without word
# splitting `$cli args` looks for one command named by the whole string.
if [[ -n $AI_AGENT || -n $CLAUDECODE || -n $ANTIGRAVITY_CONVERSATION_ID ]]; then
  unalias -a
  setopt clobber no_nomatch no_correct no_equals sh_word_split
fi
