#!/usr/bin/env bash

# Asks TypeSafe's Jev whether each staged hunk mentions work or private life,
# the leaks gitleaks misses when they are paraphrased rather than a listed term.
# Reads a unified diff with -U0 on stdin; exits 1 when a hunk crosses the threshold.

set -euo pipefail

export JEV_LEAK_THRESHOLD="${JEV_LEAK_THRESHOLD:-0.75}"
max_lines_per_hunk=80

# Jev judges each hunk in a request of its own: hunks batched into one state
# all score alike, whatever they say.
hunks="$(jq -R -s -c --argjson max "$max_lines_per_hunk" '
  def flush: if .cur then .out += [.cur | {file, line, text: (.lines | join("\n"))}] | .cur = null else . end;
  split("\n")
  | reduce .[] as $l ({header: false, file: null, line: 0, cur: null, out: []};
      if ($l | startswith("diff --git ")) then flush | .header = true
      elif .header and ($l | startswith("+++ b/")) then .file = $l[6:]
      elif ($l | startswith("@@ ")) then flush | .header = false | .line = ($l | capture(" \\+(?<n>[0-9]+)").n | tonumber)
      elif (.header | not) and ($l | startswith("+")) then
        (if .cur == null or (.cur.lines | length) >= $max then flush | .cur = {file, line, lines: []} else . end)
        | .cur.lines += [$l[1:]] | .line += 1
      else . end)
  | flush | .out
')"

[ "$(jq 'length' <<< "$hunks")" -eq 0 ] && exit 0

if ! TYPESAFE_API_KEY="$(agent-secret TYPESAFE_API_KEY 2> /dev/null)"; then
  echo "jev-leak-check: skipped, agent-secret could not read TYPESAFE_API_KEY" >&2
  exit 0
fi
export TYPESAFE_API_KEY

judge() {
  local body response
  body="$(jq -c '{
    model: "jev-latest",
    state: {file, added_text: .text},
    questions: {leak: {
      type: "noul",
      instructions: "Would publishing this text reveal who the repository owner works for, or details of his job or personal life? Judge only what the text says about real organizations and people.",
      criteria: {
        true: "The text names or clearly points to a real employer, company the owner works with, coworker, customer, internal system, internal hostname, internal ticket, team, or work project; or it reveals private facts about him or people he knows (family, health, finances, home, schedule).",
        false: "The text only uses public tools, services, open-source projects and their authors, the owner'\''s own public name and handle, his personal accounts and domains, secret-handling code, or made-up placeholders such as INT-123, Alice, or <teammate-name>."
      }
    }}
  }' <<< "$1")"
  if ! response="$(curl -sS --fail-with-body --max-time 30 https://api.typesafe.ai/v1/systemone \
    -H "Authorization: Bearer $TYPESAFE_API_KEY" -H "Content-Type: application/json" -d "$body")"; then
    echo "jev-leak-check: TypeSafe request failed: ${response:0:200}" >&2
    return 0
  fi
  jq -c --argjson hunk "$1" --argjson th "$JEV_LEAK_THRESHOLD" \
    'select(.answers.leak.noul >= $th) | $hunk + {p: .answers.leak.noul}' <<< "$response"
}
export -f judge

flagged="$(jq -j '.[] | tojson, "\u0000"' <<< "$hunks" | xargs -0 -n 1 -P 8 bash -c 'judge "$1"' _ | jq -s -c 'sort_by(.file, .line)')"

[ "$(jq 'length' <<< "$flagged")" -eq 0 ] && exit 0

echo "jev-leak-check: these staged lines may mention work or private life:" >&2
jq -r '.[] | "\n\(.file):\(.line)  p=\(.p * 100 | round / 100)\n\(.text | split("\n") | map("  + " + .) | join("\n"))"' <<< "$flagged" >&2
echo -e "\nEdit them out, or commit with SKIP_JEV_LEAK_CHECK=1 if they are fine." >&2
exit 1
